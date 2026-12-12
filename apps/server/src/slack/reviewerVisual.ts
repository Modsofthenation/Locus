/**
 * Visual check (`visualCheck`): find the PR's preview deployment, screenshot the routes its UI
 * files touch (and the same routes on the base deployment), post the before | after images in the
 * review thread, and with `inspect` ask the review's model to point out visible layout breaks.
 * Started beside the model call, awaited when the findings settle. Never fails the review: every
 * problem becomes a trace note and a word in the usage line.
 *
 * The browser only opens public http(s) URLs: requests to this machine, private networks and
 * other schemes are aborted, service workers and downloads are off, and each page has 20 s.
 */
import { randomUUID } from "node:crypto";
import {
  buildSlackVisualInspectMessage,
  estimateUsd,
  parseSlackVisualInspectResult,
  pickSlackVisualDeploymentUrl,
  resolveUsageRates,
  slackVisualPreviewFromTemplate,
  slackVisualRouteUrl,
  slackVisualRoutes,
  slackVisualUiFiles,
  slackVisualUrlProblem,
  SLACK_VISUAL_INSPECT_SYSTEM,
  type AiProvider,
  type GitForgeAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type SlackA11yPageScan,
  type SlackReviewA11yRecord,
  type SlackReviewComment,
  type SlackReviewer,
  type SlackReviewVisualCheck,
  type SlackReviewVisualRecord,
  type SlackVisualDeployment,
  type SlackVisualInspectImage,
  type SlackVisualShotRecord,
  type TokenUsage,
} from "@locus/shared";
import { PNG } from "pngjs";
import { apiRoot, githubAuthHeaders, gitlabAuthHeaders, gitlabProject } from "../git/forgeHttp.js";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import { accessibilityFindings, axePageScanner, type A11yPage } from "./reviewerAccessibility.js";
import type { SlackReviewerComplete, SlackReviewerDeps } from "./reviewerDeps.js";
import { addUsage, errorText } from "./reviewerHelpers.js";

/** Whole capture (every route, width and side), so a slow preview can't hold the review. */
export const VISUAL_CAPTURE_BUDGET_MS = 90_000;
/** One page load and screenshot. */
export const VISUAL_PAGE_TIMEOUT_MS = 20_000;
/** Images posted in the thread and sent to the inspect call. */
export const VISUAL_MAX_IMAGES = 8;
const INSPECT_TIMEOUT_MS = 120_000;
const INSPECT_MAX_TOKENS = 1_500;
const GAP = 8;

/** A browser that screenshots one URL at one viewport width. Tests swap it. */
export interface VisualBrowser {
  /** `onPage` runs on the loaded page after the screenshot (the accessibility scan); it never throws. */
  shoot(url: string, width: number, onPage?: (page: A11yPage) => Promise<void>): Promise<Buffer>;
  close(): Promise<void>;
}
export type VisualBrowserLauncher = () => Promise<VisualBrowser>;

/** Viewport height for a width: a phone's for narrow widths, a laptop's otherwise. */
export function visualViewportHeight(width: number): number {
  return width < 768 ? 844 : 900;
}

/** Chromium through playwright-core, with this machine's Chrome. */
export const launchVisualBrowser: VisualBrowserLauncher = async () => {
  const [{ chromium }, { resolveHostChromeBin }] = await Promise.all([
    import("playwright-core"),
    import("@locus/guest-agent"),
  ]);
  const executablePath = resolveHostChromeBin();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    chromiumSandbox: true,
    timeout: 15_000,
  });
  return {
    async shoot(url, width, onPage) {
      const context = await browser.newContext({
        viewport: { width, height: visualViewportHeight(width) },
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
        serviceWorkers: "block",
        acceptDownloads: false,
        ...(width < 768 ? { isMobile: true, hasTouch: true } : {}),
      });
      try {
        await context.route("**/*", (route) =>
          slackVisualUrlProblem(route.request().url()) ? route.abort() : route.continue(),
        );
        await context.routeWebSocket(/.*/, (socket) => {
          if (slackVisualUrlProblem(socket.url().replace(/^ws/, "http"))) void socket.close();
          else socket.connectToServer();
        });
        const page = await context.newPage();
        const response = await page.goto(url, {
          waitUntil: "load",
          timeout: VISUAL_PAGE_TIMEOUT_MS,
        });
        if (response && !response.ok()) throw new Error(`HTTP ${response.status()}`);
        // Let client-side rendering settle, but never wait long on a chatty page.
        await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
        const png = await page.screenshot({
          animations: "disabled",
          caret: "hide",
          timeout: 8_000,
        });
        if (onPage) await onPage(page);
        return png;
      } finally {
        await context.close().catch(() => undefined);
      }
    },
    close: () => browser.close(),
  };
};

/** Before and after side by side on a grey ground, or the after alone. */
export function composeVisualPair(after: Buffer, before?: Buffer): Buffer {
  if (!before) return after;
  const a = PNG.sync.read(before);
  const b = PNG.sync.read(after);
  const out = new PNG({ width: a.width + GAP + b.width, height: Math.max(a.height, b.height) });
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 200;
    out.data[i + 1] = 200;
    out.data[i + 2] = 200;
    out.data[i + 3] = 255;
  }
  PNG.bitblt(a, out, 0, 0, a.width, a.height, 0, 0);
  PNG.bitblt(b, out, 0, 0, b.width, b.height, a.width + GAP, 0);
  return PNG.sync.write(out);
}

/** The preview URL from the template or the forge's deployments of the head, with why not. */
export async function findVisualPreviewUrl(input: {
  check: SlackReviewVisualCheck;
  account: GitForgeAccount;
  pr: Pick<ParsedPullUrl, "owner" | "repo" | "number">;
  headSha?: string;
  headRef?: string;
  fetch?: typeof fetch;
}): Promise<{ url?: string; why?: string }> {
  const { check, account, pr } = input;
  if (check.previewUrl !== "deployments") {
    const url = slackVisualPreviewFromTemplate(check.previewUrl, {
      number: pr.number,
      ...(input.headRef ? { branch: input.headRef } : {}),
      ...(input.headSha ? { sha: input.headSha } : {}),
    });
    return url ? { url } : { why: "the preview URL template gave no public URL" };
  }
  if (!input.headSha) return { why: "the head commit is unknown" };
  const fetchFn = input.fetch ?? fetch;
  const get = async (url: string, headers: Record<string, string>) => {
    const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as unknown;
  };
  const root = apiRoot(account);
  let deployments: SlackVisualDeployment[] = [];
  try {
    if (account.kind === "github") {
      const headers = githubAuthHeaders(account);
      const base = `${root}/repos/${pr.owner}/${pr.repo}/deployments`;
      const rows = (await get(
        `${base}?sha=${encodeURIComponent(input.headSha)}&per_page=10`,
        headers,
      )) as Array<Record<string, unknown>>;
      deployments = await Promise.all(
        (Array.isArray(rows) ? rows : []).slice(0, 5).map(async (row) => {
          const statuses = (await get(
            `${base}/${String(row.id)}/statuses?per_page=10`,
            headers,
          ).catch(() => [])) as Array<Record<string, unknown>>;
          return {
            id: String(row.id),
            sha: String(row.sha ?? ""),
            environment: String(row.environment ?? ""),
            createdAt: String(row.created_at ?? ""),
            statuses: (Array.isArray(statuses) ? statuses : []).map((s) => ({
              state: String(s.state ?? ""),
              environmentUrl: String(s.environment_url ?? ""),
              targetUrl: String(s.target_url ?? ""),
              createdAt: String(s.created_at ?? ""),
            })),
          };
        }),
      );
    } else if (account.kind === "gitlab") {
      const rows = (await get(
        `${root}/projects/${gitlabProject(pr.owner, pr.repo)}/deployments?order_by=created_at&sort=desc&per_page=50&status=success`,
        gitlabAuthHeaders(account),
      )) as Array<Record<string, unknown>>;
      deployments = (Array.isArray(rows) ? rows : []).map((row) => {
        const env = (row.environment ?? {}) as Record<string, unknown>;
        return {
          id: String(row.id),
          sha: String(row.sha ?? ""),
          environment: String(env.name ?? ""),
          createdAt: String(row.created_at ?? ""),
          statuses: [
            {
              state: String(row.status ?? ""),
              environmentUrl: String(env.external_url ?? ""),
              createdAt: String(row.updated_at ?? row.created_at ?? ""),
            },
          ],
        };
      });
    } else {
      return { why: `deployments aren't read from ${account.kind}; set a preview URL template` };
    }
  } catch (err) {
    return { why: `couldn't read deployments (${errorText(err).slice(0, 80)})` };
  }
  const url = pickSlackVisualDeploymentUrl(deployments, input.headSha);
  return url ? { url } : { why: "no preview deployment found" };
}

/** Screenshots taken, composed, ready to post and inspect. */
export interface VisualCapture {
  record: SlackReviewVisualRecord;
  images: Array<{ png: Buffer; meta: SlackVisualInspectImage }>;
  /** `accessibility`: axe's results on every page loaded. */
  scans?: SlackA11yPageScan[];
  /** `accessibility`: the findings and what the scan did. */
  a11y?: { comments: SlackReviewComment[]; record: SlackReviewA11yRecord };
}

/** Screenshot every route at every width on the preview, and on the base when it is set. */
export async function captureVisualShots(input: {
  previewUrl: string;
  baseUrl?: string;
  routes: ReturnType<typeof slackVisualRoutes>;
  widths: number[];
  launch: VisualBrowserLauncher;
  /** `accessibility`: scan each loaded page (preview and base). */
  scanPage?: (page: A11yPage) => Promise<Pick<SlackA11yPageScan, "violations" | "error">>;
  now?: () => number;
  budgetMs?: number;
}): Promise<VisualCapture> {
  const now = input.now ?? Date.now;
  const deadline = now() + (input.budgetMs ?? VISUAL_CAPTURE_BUDGET_MS);
  const record: SlackReviewVisualRecord = {
    previewUrl: input.previewUrl,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    shots: [],
    posted: 0,
    findings: 0,
  };
  const images: VisualCapture["images"] = [];
  const scans: SlackA11yPageScan[] = [];
  const scanner = input.scanPage;
  const onPage = (route: string, width: number, side: SlackA11yPageScan["side"]) =>
    scanner
      ? async (page: A11yPage) => {
          scans.push({ route, width, side, ...(await scanner(page)) });
        }
      : undefined;
  let browser: VisualBrowser;
  try {
    browser = await input.launch();
  } catch (err) {
    return {
      record: { ...record, skipped: `no browser (${errorText(err).slice(0, 80)})` },
      images,
    };
  }
  try {
    for (const route of input.routes) {
      for (const width of input.widths) {
        const shot: SlackVisualShotRecord = {
          route: route.path,
          width,
          preview: false,
          base: false,
        };
        record.shots.push(shot);
        if (now() >= deadline) {
          shot.error = "out of time";
          continue;
        }
        const after = slackVisualRouteUrl(input.previewUrl, route.path);
        if (!after) {
          shot.error = "unsafe URL";
          continue;
        }
        let afterPng: Buffer;
        try {
          afterPng = await browser.shoot(after, width, onPage(route.path, width, "preview"));
          shot.preview = true;
        } catch (err) {
          shot.error = errorText(err).slice(0, 120);
          continue;
        }
        let beforePng: Buffer | undefined;
        const before = input.baseUrl ? slackVisualRouteUrl(input.baseUrl, route.path) : undefined;
        if (before && now() < deadline) {
          beforePng = await browser
            .shoot(before, width, onPage(route.path, width, "base"))
            .catch(() => undefined);
          shot.base = Boolean(beforePng);
        }
        if (images.length >= VISUAL_MAX_IMAGES) continue;
        let png = afterPng;
        try {
          png = composeVisualPair(afterPng, beforePng);
        } catch {
          beforePng = undefined;
        }
        images.push({
          png,
          meta: { route: route.path, width, compare: Boolean(beforePng), files: route.files },
        });
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  if (!images.length && !record.skipped) {
    record.skipped = `no screenshot (${record.shots.find((row) => row.error)?.error ?? "nothing to open"})`;
  }
  return { record, images, ...(scanner ? { scans } : {}) };
}

/** What `startVisualCheck` needs of the review. */
export interface VisualCheckRun {
  reviewer: SlackReviewer;
  account: GitForgeAccount;
  pr: ParsedPullUrl;
  pull: { headSha?: string; headRef?: string; files: Array<{ path: string; status?: string }> };
  trace?: SlackReviewTraceRecorder;
  /** Post images in the thread: the job's channel and thread, unless a dry run. */
  post?: { channelId: string; threadTs: string };
}

/**
 * Find the preview, take the screenshots and post them in the thread. Undefined when the check is
 * off or the PR changes no UI file.
 */
export async function startVisualCheck(
  deps: Pick<SlackReviewerDeps, "fetch" | "slack"> & { visualBrowser?: VisualBrowserLauncher },
  run: VisualCheckRun,
): Promise<VisualCapture | undefined> {
  const check = run.reviewer.visualCheck;
  if (!check.enabled) return undefined;
  const ui = slackVisualUiFiles(run.pull.files, check.uiPaths);
  if (!ui.length) {
    run.trace?.note("Visual check: no UI files changed");
    return undefined;
  }
  const empty = (skipped: string): VisualCapture => {
    run.trace?.note(`Visual check skipped: ${skipped}`);
    return { record: { shots: [], posted: 0, findings: 0, skipped }, images: [] };
  };
  const preview = await findVisualPreviewUrl({
    check,
    account: run.account,
    pr: run.pr,
    ...(run.pull.headSha ? { headSha: run.pull.headSha } : {}),
    ...(run.pull.headRef ? { headRef: run.pull.headRef } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  if (!preview.url) return empty(preview.why ?? "no preview deployment found");
  const routes = slackVisualRoutes(ui, check.routes, check.maxRoutes);
  run.trace?.note(
    `Visual check on ${preview.url}${check.baseUrl ? ` against ${check.baseUrl}` : ""}: ${routes.map((row) => row.path).join(", ")} at ${check.widths.join(", ")}px`,
  );
  const capture = await captureVisualShots({
    previewUrl: preview.url,
    ...(check.baseUrl ? { baseUrl: check.baseUrl } : {}),
    routes,
    widths: check.widths,
    launch: deps.visualBrowser ?? launchVisualBrowser,
    ...(check.accessibility.enabled ? { scanPage: axePageScanner(check.accessibility) } : {}),
  });
  if (check.accessibility.enabled) {
    capture.a11y = accessibilityFindings({
      check: check.accessibility,
      scans: capture.scans ?? [],
      routes,
      ...(run.trace ? { trace: run.trace } : {}),
    });
  }
  for (const shot of capture.record.shots) {
    if (shot.error)
      run.trace?.note(`Visual check: ${shot.route} at ${shot.width}px failed: ${shot.error}`);
  }
  if (capture.record.skipped) run.trace?.note(`Visual check skipped: ${capture.record.skipped}`);
  const upload = deps.slack.upload;
  if (run.post && upload && capture.images.length) {
    for (const [index, image] of capture.images.entries()) {
      const { route, width, compare } = image.meta;
      const slug = route.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "home";
      try {
        await upload(run.post.channelId, {
          filename: `visual-${slug}-${width}.png`,
          bytes: image.png,
          mime: "image/png",
          threadTs: run.post.threadTs,
          as: run.reviewer.postAs,
          comment:
            index === 0
              ? `:frame_with_picture: Visual check of ${preview.url}${compare ? " (left: base, right: this PR)" : ""}: \`${route}\` at ${width}px`
              : `\`${route}\` at ${width}px${compare ? " (left: base, right: this PR)" : ""}`,
        });
        capture.record.posted++;
      } catch (err) {
        run.trace?.note(`Visual check: couldn't post the screenshot (${errorText(err)})`);
        break;
      }
    }
  }
  return capture;
}

/**
 * `inspect`: one completion with the images, on the review's provider and model. Spend goes to
 * the budget ledger; the caller adds it to the review's usage. Skipped for a CLI agent, at the
 * cost cap, or with no images; a failure leaves the findings as they are with a note.
 */
export async function inspectVisualShots(
  ctx: { complete: SlackReviewerComplete; budgets?: SlackReviewerDeps["budgets"] },
  input: {
    reviewer: SlackReviewer;
    config: LocusConfig;
    pick: { provider: AiProvider; model: string; cli: boolean };
    capture: VisualCapture;
    pull: { owner: string; repo: string; number: number; title?: string };
    trace?: SlackReviewTraceRecorder;
    spentUsd?: number;
  },
): Promise<{
  comments: SlackReviewComment[];
  usage: TokenUsage & { cacheWriteTokens?: number };
  usd?: number;
  note?: string;
}> {
  const { reviewer, pick, capture, trace } = input;
  const usage: TokenUsage & { cacheWriteTokens?: number } = { inputTokens: 0, outputTokens: 0 };
  if (!reviewer.visualCheck.inspect || !capture.images.length) return { comments: [], usage };
  if (pick.cli) return { comments: [], usage, note: "not inspected: CLI agent" };
  if (
    reviewer.maxCostUsd > 0 &&
    input.spentUsd !== undefined &&
    input.spentUsd >= reviewer.maxCostUsd
  ) {
    return { comments: [], usage, note: "not inspected: at the cost cap" };
  }
  const metas = capture.images.map((row) => row.meta);
  const user = buildSlackVisualInspectMessage(metas, input.pull);
  trace?.note(
    `Inspecting ${capture.images.length} screenshot${capture.images.length === 1 ? "" : "s"}`,
  );
  trace?.prompt(user);
  let text = "";
  let failure: string | undefined;
  try {
    for await (const event of ctx.complete({
      provider: pick.provider,
      model: pick.model,
      system: SLACK_VISUAL_INSPECT_SYSTEM,
      messages: [
        {
          id: `slack-review-visual-${randomUUID()}`,
          role: "user",
          content: user,
          images: capture.images.map((row, i) => ({
            base64: row.png.toString("base64"),
            mime: "image/png",
            name: `visual-${i + 1}.png`,
          })),
          createdAt: new Date().toISOString(),
        },
      ],
      allowedTools: [],
      maxTokens: INSPECT_MAX_TOKENS,
      signal: AbortSignal.timeout(INSPECT_TIMEOUT_MS),
    })) {
      trace?.event(event);
      if (event.type === "text") text += event.text;
      else if (event.type === "usage") addUsage(usage, event);
    }
  } catch (err) {
    failure = errorText(err).slice(0, 120);
  }
  const usd = estimateUsd(usage, resolveUsageRates(pick.provider, pick.model));
  await ctx.budgets
    ?.record(
      { id: `slack-reviewer:${reviewer.id}`, providerId: pick.provider.id, model: pick.model },
      usage,
      input.config,
    )
    .catch(() => undefined);
  if (failure) {
    trace?.note(`Visual inspect failed: ${failure}`);
    return { comments: [], usage, usd, note: "inspect failed" };
  }
  try {
    const comments = parseSlackVisualInspectResult(text, metas);
    trace?.note(`Visual inspect: ${comments.length} finding${comments.length === 1 ? "" : "s"}`);
    return { comments, usage, usd };
  } catch (err) {
    trace?.note(`Visual inspect reply ignored: ${errorText(err)}`);
    return { comments: [], usage, usd, note: "inspect reply unreadable" };
  }
}
