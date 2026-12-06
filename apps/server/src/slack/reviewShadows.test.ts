import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseSlackReviewers,
  type AiProvider,
  type DailyBudgetStatus,
  type GitForgeAccount,
  type LocusConfig,
  type PullComment,
  type SlackShadowsResponse,
} from "@locus/shared";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import type { JsonStore } from "../core/store.js";
import type { SlackGateway } from "./slackGateway.js";
import type { SlackOauth } from "./slackOauth.js";
import { registerSlackRoutes } from "../http/slackRoutes.js";
import { SlackReviewerService, type SlackReviewerForge } from "./slackReviewer.js";

const provider: AiProvider = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic" as AiProvider["kind"],
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-test",
  models: ["claude-opus-5-5", "claude-haiku"],
  defaultModel: "claude-opus-5-5",
  enabled: true,
  extraHeaders: {},
  inputUsdPerMillion: 4,
  outputUsdPerMillion: 20,
};

const account: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  username: "locus-reviewer",
  token: "ghp_test",
  apiBaseUrl: "https://api.github.com",
};

const patch = (start: number, count: number) =>
  [
    `@@ -${start},2 +${start},${count + 1} @@`,
    " ctx",
    ...Array.from({ length: count }, (_, i) => `+line ${start + i + 1}`),
  ].join("\n");

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })),
  );
});

const URL1 = "https://github.com/acme/api/pull/1";
const URL2 = "https://github.com/acme/api/pull/2";

interface Harness {
  service: SlackReviewerService;
  requests: CompleteRequest[];
  posted: number;
  slackPosts: number;
  comments: PullComment[];
  budget: DailyBudgetStatus;
  random: number;
  store: JsonStore;
}

async function harness(shadow: Record<string, unknown> = {}): Promise<Harness> {
  const dataDir = await mkdtemp(join(tmpdir(), "slack-shadow-"));
  dirs.push(dataDir);
  const config = {
    providers: [provider],
    skills: [],
    forges: [account],
    integrations: [],
    slackReviewers: parseSlackReviewers([
      {
        id: "r1",
        channelId: "C1",
        prompt: "Be strict.",
        verifyFindings: false,
        cloneRepo: false,
        shadows: [
          {
            id: "s1",
            name: "Look harder",
            override: { prompt: "LOOK HARDER", model: "claude-haiku" },
            ...shadow,
          },
        ],
      },
    ]),
  } as unknown as LocusConfig;
  const h: Harness = {
    service: undefined as never,
    requests: [],
    posted: 0,
    slackPosts: 0,
    comments: [],
    budget: {
      day: "2026-12-04",
      spentUsd: 0,
      spentTokens: 0,
      overridden: false,
      automations: [],
      projects: [],
    },
    random: 0,
    store: undefined as never,
  };
  const forge: SlackReviewerForge = {
    getPull: async (_account, owner, repo, number) =>
      ({
        repoId: "",
        forge: "github",
        number,
        state: "open",
        title: `PR ${number}`,
        author: "alice",
        headRef: "feat",
        baseRef: "main",
        headSha: `head${number}aaaa`,
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        updatedAt: "",
        body: "",
        checks: [],
        files: [{ path: "src/a.ts", status: "modified", patch: patch(1, 60) }],
        commits: [{ sha: `head${number}aaaa`, message: "Work", parents: [`base${number}bbbb`] }],
        comments: h.comments,
      }) as never,
    postReview: async () => {
      h.posted += 1;
      return { ok: true, output: "" };
    },
    compareCommits: async () => [{ path: "src/a.ts", status: "modified", patch: patch(1, 60) }],
  };
  const complete = async function* (req: CompleteRequest): AsyncIterable<ChatEvent> {
    h.requests.push(req);
    const comments = [{ path: "src/a.ts", line: 12, severity: "major", body: "Off by one" }];
    if (req.system?.includes("LOOK HARDER")) {
      comments.push({ path: "src/a.ts", line: 40, severity: "minor", body: "Null deref" });
    }
    yield { type: "text", text: JSON.stringify({ verdict: "comment", summary: "ok", comments }) };
    yield { type: "usage", inputTokens: 10_000, outputTokens: 500 };
  };
  const store = { dataDir, loadConfig: async () => config } as unknown as JsonStore;
  h.store = store;
  h.service = new SlackReviewerService(store, {
    slack: {
      peekHistory: async () => [],
      replies: async () => [],
      post: async () => {
        h.slackPosts += 1;
        return { ts: `${h.slackPosts}.0` } as never;
      },
      react: async () => ({ ok: true }) as never,
    },
    forge,
    complete,
    freshForgeToken: async (row) => row,
    budgets: { record: async () => undefined, status: async () => h.budget },
    retryDelayMs: 0,
    sleep: async () => undefined,
    random: () => h.random,
  });
  return h;
}

/** A live review, then wait for its shadow runs to settle. */
async function live(h: Harness, url = URL1) {
  const run = await h.service.reviewNow("r1", url);
  await vi.waitFor(async () => {
    const summary = await h.service.shadowSummary("r1");
    expect(summary.recent.some((row) => row.url === url)).toBe(true);
  });
  await h.service.shadows.idle();
  return run;
}

async function summary(h: Harness): Promise<SlackShadowsResponse> {
  return h.service.shadowSummary("r1");
}

describe("Slack reviewer shadow mode", () => {
  it("re-reviews the PR at the same head as a pinned dry run and scores it against the live one", async () => {
    const h = await harness();
    const run = await live(h);
    expect(run.dryRun).toBeFalsy();
    await vi.waitFor(async () => {
      const [row] = (await summary(h)).recent;
      expect(row?.shadows.s1?.status).toBe("done");
    });
    // One live call, one shadow call with the override; only the live review was posted.
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]!.system).toContain("LOOK HARDER");
    expect(h.requests[1]!.model).toBe("claude-haiku");
    expect(h.posted).toBe(1);
    const slackAfterLive = h.slackPosts;

    const first = await summary(h);
    const [row] = first.recent;
    expect(row).toMatchObject({ url: URL1, headSha: "head1aaaa" });
    expect(row!.live.findings).toBe(1);
    expect(row!.shadows.s1!.findings).toBe(2);

    // A person comments at line 41 after the review: the shadow's line-40 finding matches it.
    h.comments.push({
      id: "c1",
      body: "This can be null",
      author: "bob",
      path: "src/a.ts",
      line: 41,
      commitId: "head1aaaa",
      createdAt: new Date(Date.now() + 60_000).toISOString(),
    });
    // The bot itself and the PR author don't count.
    h.comments.push(
      { ...h.comments[0]!, id: "c2", author: "alice" },
      { ...h.comments[0]!, id: "c3", author: "dependabot[bot]" },
    );
    expect(await h.service.shadows.refreshComments("r1", { force: true })).toBe(1);

    const scored = await summary(h);
    const week = scored.windows.find((row) => row.days === 7)!;
    expect(week.live).toMatchObject({ reviews: 1, findings: 1, humanComments: 1, matchedHuman: 0 });
    const compared = week.shadows.find((row) => row.shadowId === "s1")!;
    expect(compared).toMatchObject({ name: "Look harder", ran: 1, failed: 0, skipped: 0 });
    expect(compared.live).toMatchObject({ findings: 1, matchedHuman: 0 });
    expect(compared.shadow).toMatchObject({ findings: 2, matchedHuman: 1, recall: 1 });
    expect(compared.shadow.usd).toBeCloseTo(0.05);
    expect(h.slackPosts).toBe(slackAfterLive);
  });

  it("skips unsampled PRs and stops at the shadow's daily budget", async () => {
    const h = await harness({ sampleRate: 0.5, maxUsdPerDay: 0.05 });
    h.random = 0.9;
    await live(h, URL1);
    expect(h.requests).toHaveLength(1);
    expect((await summary(h)).recent[0]!.shadows.s1).toEqual({
      status: "skipped",
      reason: "not sampled",
      findings: 0,
    });

    h.random = 0;
    await live(h, URL2);
    await vi.waitFor(async () => {
      expect((await summary(h)).recent[0]!.shadows.s1?.status).toBe("done");
    });
    // A shadow run costs $0.05 here (10k in at $4/M, 500 out at $20/M): the next one waits a day.
    h.comments = [];
    await h.service.reviewNow("r1", URL1, undefined, { fullRereview: true });
    await vi.waitFor(async () => {
      const rows = (await summary(h)).recent.filter((row) => row.url === URL1);
      const skipped = rows.find((row) => row.shadows.s1?.status === "skipped");
      expect(skipped?.shadows.s1?.reason).toMatch(/^daily shadow budget reached/);
    });
  });

  it("serves the summary over HTTP", async () => {
    const h = await harness();
    const app = new Hono();
    registerSlackRoutes(app, {} as SlackGateway, {} as SlackOauth, h.store, h.service);
    const ok = await app.request("/api/slack/reviewers/r1/shadows");
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as SlackShadowsResponse;
    expect(body.shadows.map((row) => row.id)).toEqual(["s1"]);
    expect(body.windows.map((row) => row.days)).toEqual([7, 30]);
    expect((await app.request("/api/slack/reviewers/nope/shadows")).status).toBe(404);

    const stats = (await (await app.request("/api/slack/reviewers/r1/stats")).json()) as {
      tuning?: { mode: string; log: unknown[] };
    };
    expect(stats.tuning).toMatchObject({ mode: "off", log: [] });
    const apply = await app.request("/api/slack/reviewers/r1/tune/apply", {
      method: "POST",
      body: JSON.stringify({ kind: "skipCategory", value: "style" }),
    });
    expect(apply.status).toBe(404);
    const revert = await app.request("/api/slack/reviewers/r1/tune/revert", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(revert.status).toBe(400);
  });
});
