/**
 * Visual check (`visualCheck`): for a PR that changes UI files and has a preview deployment,
 * screenshot the routes it touches on the preview (and the base deployment), post them in the
 * thread, and optionally ask a vision model for visible layout breaks. Pure parts: which files
 * count as UI, which routes to open, the preview URL (template or deployment statuses), which URLs
 * are safe to open, and the inspect prompt and its reply. `apps/server/src/slack/reviewerVisual.ts`
 * runs the browser and the model.
 */
import type { SlackReviewA11yRecord } from "./slackReviewAccessibility.js";
import type { SlackReviewer } from "./slackReviewer.js";
import type { SlackReviewVisualCheck } from "./slackReviewerConfig.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";

// ---------------------------------------------------------------------------------------------
// Files and routes

/** `a/{b,c}/*.{x,y}` → every combination. Unbalanced braces are kept as written. At most 64. */
export function expandSlackGlobBraces(glob: string): string[] {
  const open = glob.indexOf("{");
  if (open < 0) return [glob];
  let depth = 0;
  let close = -1;
  for (let i = open; i < glob.length; i++) {
    if (glob[i] === "{") depth++;
    else if (glob[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return [glob];
  const inner = glob.slice(open + 1, close);
  const options: string[] = [];
  let start = 0;
  depth = 0;
  for (let i = 0; i <= inner.length; i++) {
    const ch = inner[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if ((ch === "," && depth === 0) || i === inner.length) {
      options.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  const out: string[] = [];
  for (const option of options) {
    for (const rest of expandSlackGlobBraces(
      glob.slice(0, open) + option + glob.slice(close + 1),
    )) {
      if (out.length >= 64) return out;
      if (!out.includes(rest)) out.push(rest);
    }
  }
  return out;
}

/** A path matches a glob with `{a,b}` alternatives (see `reviewPathMatchesGlob` for the rest). */
export function slackVisualGlobMatches(path: string, glob: string): boolean {
  return expandSlackGlobBraces(glob).some((one) => reviewPathMatchesGlob(path, one));
}

/** Changed (not removed) files that count as UI, in the order given. */
export function slackVisualUiFiles(
  files: ReadonlyArray<{ path: string; status?: string }>,
  uiPaths: readonly string[],
): string[] {
  return files
    .filter((row) => row.status !== "removed")
    .map((row) => row.path)
    .filter((path) => uiPaths.some((glob) => slackVisualGlobMatches(path, glob)));
}

/** A route to screenshot and the changed UI files that led to it. */
export interface SlackVisualRoute {
  path: string;
  files: string[];
}

/**
 * Routes for the changed UI files: each file adds the routes of every `routes` row whose glob it
 * matches, or `/` when it matches none. Routes keep the order of the files that first named them,
 * at most `max`.
 */
export function slackVisualRoutes(
  uiFiles: readonly string[],
  routes: Record<string, string[]>,
  max: number,
): SlackVisualRoute[] {
  const out: SlackVisualRoute[] = [];
  const add = (path: string, file: string) => {
    const row = out.find((item) => item.path === path);
    if (row) {
      if (!row.files.includes(file)) row.files.push(file);
    } else {
      out.push({ path, files: [file] });
    }
  };
  for (const file of uiFiles) {
    const matched = Object.entries(routes).filter(([glob]) => slackVisualGlobMatches(file, glob));
    if (!matched.length) add("/", file);
    for (const [, paths] of matched) for (const path of paths) add(path, file);
  }
  return out.slice(0, Math.max(1, max));
}

/** `routes` as Settings edits it: one `glob = /a, /b` per line. */
export function formatSlackVisualRoutesText(routes: Record<string, string[]>): string {
  return Object.entries(routes)
    .map(([glob, paths]) => `${glob} = ${paths.join(", ")}`)
    .join("\n");
}

/** Settings' `glob = /a, /b` lines back to `routes`; lines without `=` or a route are dropped. */
export function parseSlackVisualRoutesText(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at < 0) continue;
    const glob = line.slice(0, at).trim();
    const paths = line
      .slice(at + 1)
      .split(",")
      .map((row) => row.trim())
      .filter((row) => row.startsWith("/"));
    if (glob && paths.length) out[glob] = [...(out[glob] ?? []), ...paths];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Preview URL

/** A branch name as preview hosts put it in a hostname: lower case, runs of other characters as `-`. */
export function slackBranchSlug(branch: string): string {
  return branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}

/**
 * Fill a preview URL template: `{number}`, `{branch}` (URL-encoded), `{branchSlug}` and `{sha}`
 * (`{shortSha}`: 7 characters). Undefined when the result isn't a safe http(s) URL.
 */
export function slackVisualPreviewFromTemplate(
  template: string,
  pull: { number: number; branch?: string; sha?: string },
): string | undefined {
  if (/\{(branch|branchSlug)\}/.test(template) && !pull.branch) return undefined;
  if (/\{(sha|shortSha)\}/.test(template) && !pull.sha) return undefined;
  const url = template
    .replaceAll("{number}", String(pull.number))
    .replaceAll("{branchSlug}", slackBranchSlug(pull.branch ?? ""))
    .replaceAll("{branch}", encodeURIComponent(pull.branch ?? ""))
    .replaceAll("{shortSha}", (pull.sha ?? "").slice(0, 7))
    .replaceAll("{sha}", pull.sha ?? "");
  return slackVisualUrlProblem(url) ? undefined : url;
}

/** A forge deployment of the PR head and its statuses, newest first or in any order. */
export interface SlackVisualDeployment {
  id: string | number;
  sha?: string;
  environment?: string;
  createdAt?: string;
  statuses: Array<{
    state: string;
    environmentUrl?: string;
    targetUrl?: string;
    createdAt?: string;
  }>;
}

/**
 * The preview URL from the head's deployments: the newest successful status with a URL, preferring
 * environments named like a preview (`preview`, `pr-`, `review`, `staging`) over the rest and
 * skipping `production`. Undefined when no deployment has one.
 */
export function pickSlackVisualDeploymentUrl(
  deployments: readonly SlackVisualDeployment[],
  sha?: string,
): string | undefined {
  const time = (value?: string) => {
    const at = value ? Date.parse(value) : NaN;
    return Number.isFinite(at) ? at : 0;
  };
  const rank = (env = "") => {
    const name = env.toLowerCase();
    if (/^prod(uction)?$/.test(name)) return -1;
    return /preview|pr-|pull|review|staging|deploy-preview/.test(name) ? 1 : 0;
  };
  const candidates: Array<{ url: string; rank: number; at: number }> = [];
  for (const deployment of deployments) {
    if (sha && deployment.sha && !sha.startsWith(deployment.sha) && !deployment.sha.startsWith(sha))
      continue;
    const r = rank(deployment.environment);
    if (r < 0) continue;
    const ok = deployment.statuses
      .filter((row) => row.state.toLowerCase() === "success")
      .map((row) => ({ url: row.environmentUrl || row.targetUrl || "", at: time(row.createdAt) }))
      .filter((row) => row.url && !slackVisualUrlProblem(row.url))
      .sort((a, b) => b.at - a.at)[0];
    if (ok) candidates.push({ url: ok.url, rank: r, at: ok.at || time(deployment.createdAt) });
  }
  candidates.sort((a, b) => b.rank - a.rank || b.at - a.at);
  return candidates[0]?.url;
}

// ---------------------------------------------------------------------------------------------
// URL safety

/**
 * Why the browser must not open `raw`, or undefined when it may: http(s) only, no user name or
 * password, and not this machine or a private network (`localhost`, loopback, RFC 1918, link-local,
 * `.local` / `.internal`, IPv6 unique-local). A preview is a public deployment; the Locus server
 * itself listens on loopback.
 */
export function slackVisualUrlProblem(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "not http or https";
  if (url.username || url.password) return "has a user name or password";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return "no host";
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".invalid") ||
    host === "0.0.0.0"
  ) {
    return "a local host";
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return "a private address";
    }
  }
  if (host.includes(":")) {
    if (
      host === "::1" ||
      host === "::" ||
      /^f[cd][0-9a-f]{2}:/.test(host) ||
      /^fe[89ab][0-9a-f]:/.test(host) ||
      /^::ffff:/.test(host)
    ) {
      return "a private address";
    }
  }
  return undefined;
}

/** `route` on `base` (keeping the base's path prefix), or undefined when unsafe. */
export function slackVisualRouteUrl(base: string, route: string): string | undefined {
  if (slackVisualUrlProblem(base)) return undefined;
  const url = new URL(base);
  const prefix = url.pathname.replace(/\/+$/, "");
  const [path, query] = route.split("?", 2);
  url.pathname = `${prefix}${path?.startsWith("/") ? path : `/${path ?? ""}`}`;
  url.search = query ? `?${query}` : url.search;
  url.hash = "";
  const out = url.toString();
  return slackVisualUrlProblem(out) ? undefined : out;
}

// ---------------------------------------------------------------------------------------------
// What a visual check did

/** One route at one width. */
export interface SlackVisualShotRecord {
  route: string;
  width: number;
  /** A preview screenshot was taken. */
  preview: boolean;
  /** A base screenshot was taken. */
  base: boolean;
  /** Why a screenshot is missing. */
  error?: string;
}

/** What `visualCheck` did on one review, kept on the run. */
export interface SlackReviewVisualRecord {
  previewUrl?: string;
  baseUrl?: string;
  shots: SlackVisualShotRecord[];
  /** Images posted in the thread. */
  posted: number;
  /** Findings the inspect call raised (before the floor and cap). */
  findings: number;
  /** Why the check didn't run, or what stopped it. */
  skipped?: string;
  /** Why the inspect call didn't run or failed. */
  inspectNote?: string; /** `accessibility`: what axe found on the pages, when on. */
  accessibility?: SlackReviewA11yRecord;
}

/** For the usage line: `visual check: 2 routes, 1 finding`, or why it was skipped. Empty when off. */
export function formatSlackVisualNote(record: SlackReviewVisualRecord | undefined): string {
  if (!record) return "";
  if (record.skipped) return `visual check skipped: ${record.skipped}`;
  const routes = new Set(record.shots.filter((row) => row.preview).map((row) => row.route)).size;
  const failed = record.shots.filter((row) => !row.preview).length;
  const bits = [`${routes} route${routes === 1 ? "" : "s"}`];
  if (record.findings) bits.push(`${record.findings} finding${record.findings === 1 ? "" : "s"}`);
  if (failed) bits.push(`${failed} screenshot${failed === 1 ? "" : "s"} failed`);
  if (record.inspectNote) bits.push(record.inspectNote);
  return `visual check: ${bits.join(", ")}`;
}

// ---------------------------------------------------------------------------------------------
// The inspect call

export const SLACK_VISUAL_INSPECT_SYSTEM = `You review screenshots of a web app for a pull request. Each image is one route at one viewport width: the left half is the base deployment (before), the right half is the PR's preview (after); an image marked "after only" has no before.

Report only visible problems the change introduced on the after side: elements overlapping, text cut off or overflowing its box, content missing that the before side shows, broken or collapsed layout, horizontal scrolling at a narrow width, unreadable contrast, a blank or error page. Do not report intentional design changes, copy edits, content that differs because data differs, or anything you can't see.

Reply with JSON only: {"findings":[{"image":1,"severity":"major|minor|nit","confidence":"high|medium|low","body":"what is wrong and where on the page"}]}. "image" is the image number. Use "major" only for a page that is broken or unusable. Reply {"findings":[]} when nothing is wrong.`;

/** One image sent to the inspect call. */
export interface SlackVisualInspectImage {
  route: string;
  width: number;
  /** Both halves (before | after), or the after side only. */
  compare: boolean;
  /** Changed UI files behind the route. */
  files: string[];
}

/** The user message: what each image is and the PR it belongs to. */
export function buildSlackVisualInspectMessage(
  images: readonly SlackVisualInspectImage[],
  pull: { owner: string; repo: string; number: number; title?: string },
): string {
  const lines = [
    `Pull request ${pull.owner}/${pull.repo}#${pull.number}${pull.title ? `: ${pull.title.slice(0, 200)}` : ""}`,
    "",
    "Images, in order:",
    ...images.map(
      (row, i) =>
        `${i + 1}. ${row.route} at ${row.width}px, ${row.compare ? "before | after" : "after only"} (changed: ${row.files.slice(0, 5).join(", ") || "unknown"})`,
    ),
  ];
  return lines.join("\n");
}

/**
 * Findings from the inspect reply, as review findings on the first changed file behind the image
 * (no line, so they post in the review body), tagged `visual-check`. Bad rows are skipped; a reply
 * that isn't JSON throws.
 */
export function parseSlackVisualInspectResult(
  text: string,
  images: readonly SlackVisualInspectImage[],
): SlackReviewComment[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the visual check reply had no JSON");
  const parsed = JSON.parse(text.slice(start, end + 1)) as { findings?: unknown };
  const rows = Array.isArray(parsed.findings) ? parsed.findings : [];
  const out: SlackReviewComment[] = [];
  for (const row of rows.slice(0, 10)) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const image = images[Number(value.image) - 1];
    const body = typeof value.body === "string" ? value.body.trim().slice(0, 1_000) : "";
    if (!image || !body) continue;
    const severity =
      value.severity === "major" || value.severity === "nit" ? value.severity : "minor";
    const confidence =
      value.confidence === "high" || value.confidence === "low" ? value.confidence : "medium";
    out.push({
      path: image.files[0] ?? "",
      line: 0,
      severity,
      confidence,
      category: "bug",
      body: `Visual (${image.route} at ${image.width}px): ${body}`,
      source: "visual-check",
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Health

/** One `visualCheck` health line. */
export interface SlackVisualHealthNote {
  id: string;
  status: "ok" | "warn";
  title: string;
  detail: string;
  fix?: string;
}

/** Problems with `visualCheck` on this machine. Empty when it is off. */
export function slackVisualCheckHealth(
  reviewer: Pick<SlackReviewer, "visualCheck">,
  opts: { chrome: boolean; cliModel?: boolean },
): SlackVisualHealthNote[] {
  const check: SlackReviewVisualCheck = reviewer.visualCheck;
  if (!check.enabled) return [];
  const title = "Visual check";
  if (!opts.chrome) {
    return [
      {
        id: "visual-check",
        status: "warn",
        title,
        detail:
          "Visual check is on, but no Chrome or Chromium was found on this machine to take screenshots.",
        fix: "Install Google Chrome or Chromium, or turn Visual check off.",
      },
    ];
  }
  if (check.inspect && opts.cliModel) {
    return [
      {
        id: "visual-check",
        status: "warn",
        title,
        detail:
          "Screenshots are posted, but a CLI agent can't be sent images, so they aren't inspected.",
        fix: "Use an API model with image input for this reviewer, or turn off Inspect screenshots.",
      },
    ];
  }
  return [
    {
      id: "visual-check",
      status: "ok",
      title,
      detail: `Screenshots up to ${check.maxRoutes} route${check.maxRoutes === 1 ? "" : "s"} at ${check.widths.join(" and ")}px on the preview${check.baseUrl ? " and the base" : ""}${check.inspect ? ", inspected by the model" : ""}${check.accessibility.enabled ? ", with an accessibility scan" : ""}.`,
    },
  ];
}
