import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseSlackReviewers,
  slackReviewPreviewHeadline,
  summarizeSlackReviewPreview,
  type AiProvider,
  type DailyBudgetStatus,
  type GitForgeAccount,
  type LocusConfig,
  type PullComment,
  type PullCommit,
  type PullFile,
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
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Pull {
  number: number;
  state: string;
  headSha: string;
  title: string;
  author: string;
  comments: PullComment[];
  commits: PullCommit[];
  files: PullFile[];
  mergedAt?: string;
  mergeCommitSha?: string;
}

/** PR 1: bob comments on c1 at a.ts:12; c2 "Fix review comments" changes a.ts 40–41 (a later fix). */
function historyPulls(): Pull[] {
  return [
    {
      number: 1,
      state: "merged",
      headSha: "c2c2c2c2",
      title: "Add parser",
      author: "alice",
      files: [{ path: "src/a.ts", status: "modified", patch: patch(1, 60) }],
      commits: [
        { sha: "c1c1c1c1", message: "Add parser", parents: ["ba5e1111"] },
        { sha: "c2c2c2c2", message: "Fix review comments", parents: ["c1c1c1c1"] },
      ],
      comments: [
        {
          id: "1",
          body: "Off by one here",
          author: "bob",
          path: "src/a.ts",
          line: 13,
          originalLine: 12,
          commitId: "c1c1c1c1",
          createdAt: "2026-11-01T10:00:00Z",
        },
        {
          id: "2",
          body: "**#1 · major**: an old Locus finding",
          author: "locus-reviewer",
          path: "src/a.ts",
          line: 30,
          commitId: "c1c1c1c1",
          createdAt: "2026-11-01T09:00:00Z",
        },
        {
          id: "3",
          body: "Thanks!",
          path: undefined,
          author: "carol",
          createdAt: "2026-11-01T11:00:00Z",
        },
      ],
    },
    {
      // Merged, but nobody left an inline comment.
      number: 2,
      state: "merged",
      headSha: "d1d1d1d1",
      title: "Docs",
      author: "alice",
      files: [],
      commits: [{ sha: "d1d1d1d1", message: "Docs", parents: ["ba5e2222"] }],
      comments: [],
    },
    {
      number: 3,
      state: "open",
      headSha: "e1e1e1e1",
      title: "WIP",
      author: "alice",
      files: [],
      commits: [],
      comments: [],
    },
  ];
}

interface Harness {
  service: SlackReviewerService;
  requests: CompleteRequest[];
  posted: number;
  slackPosts: number;
  recorded: Array<{ id: string; model: string }>;
  budget: DailyBudgetStatus;
  pulls: Pull[];
  compare: Record<string, PullFile[]>;
  /** Base-branch commits `listCommits` returns (oldest first), and the windows it was asked for. */
  baseCommits: PullCommit[];
  listed: Array<{ ref: string; since: string; until?: string; max: number }>;
  /** Held model calls: the next call waits on this, if set. */
  gate?: Promise<void>;
  store: JsonStore;
}

async function harness(reviewer: Record<string, unknown> = {}): Promise<Harness> {
  const dataDir = await mkdtemp(join(tmpdir(), "slack-benchmark-"));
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
        ...reviewer,
      },
    ]),
  } as unknown as LocusConfig;
  const h: Harness = {
    service: undefined as never,
    requests: [],
    posted: 0,
    slackPosts: 0,
    recorded: [],
    budget: {
      day: "2026-12-02",
      spentUsd: 0,
      spentTokens: 0,
      overridden: false,
      automations: [],
      projects: [],
    },
    pulls: historyPulls(),
    compare: {
      "ba5e1111...c1c1c1c1": [{ path: "src/a.ts", status: "modified", patch: patch(10, 5) }],
      "c1c1c1c1...c2c2c2c2": [
        {
          path: "src/a.ts",
          status: "modified",
          patch: ["@@ -40,3 +40,3 @@", " x", "-old", "+new", " y"].join("\n"),
        },
        {
          path: "src/other.ts",
          status: "added",
          patch: ["@@ -0,0 +1,1 @@", "+new file"].join("\n"),
        },
      ],
    },
    store: undefined as never,
    baseCommits: [],
    listed: [],
  };
  const forge: SlackReviewerForge = {
    getPull: async (_account, owner, repo, number) => {
      const pull = h.pulls.find((row) => row.number === number);
      if (!pull) throw new Error("404");
      return {
        repoId: "",
        forge: "github",
        headRef: "feat",
        baseRef: "main",
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        updatedAt: "",
        body: "",
        checks: [{ name: "ci", status: "failure" }],
        ...pull,
      } as never;
    },
    postReview: async () => {
      h.posted += 1;
      return { ok: true, output: "" };
    },
    listPulls: async (_account, owner, repo) =>
      h.pulls.map((row, i) => ({
        number: row.number,
        title: row.title,
        state: row.state,
        url: `https://github.com/${owner}/${repo}/pull/${row.number}`,
        updatedAt: `2026-11-0${9 - i}T00:00:00Z`,
      })) as never,
    compareCommits: async (_account, _owner, _repo, base, head) => h.compare[`${base}...${head}`],
    listCommits: async (_account, _owner, _repo, input) => {
      h.listed.push(input);
      return h.baseCommits;
    },
  };
  const complete = async function* (req: CompleteRequest): AsyncIterable<ChatEvent> {
    h.requests.push(req);
    if (h.gate) await h.gate;
    // The override prompt makes the model find the later fix too.
    const comments = [{ path: "src/a.ts", line: 12, severity: "major", body: "Off by one" }];
    if (req.system?.includes("LOOK HARDER")) {
      comments.push({ path: "src/a.ts", line: 40, severity: "minor", body: "Rename x" });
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
        return { ts: "1.0" } as never;
      },
      react: async () => ({ ok: true }) as never,
    },
    forge,
    complete,
    freshForgeToken: async (row) => row,
    budgets: {
      record: async (ref) => {
        h.recorded.push({ id: ref.id, model: ref.model });
      },
      status: async () => h.budget,
    },
    retryDelayMs: 0,
    sleep: async () => undefined,
  });
  return h;
}

const REPO = "acme/api";

async function builtSet(h: Harness) {
  const built = await h.service.benchmarks.build("r1", { repo: REPO, count: 5 });
  return built;
}

describe("Slack reviewer benchmark", () => {
  it("builds a set from history: human comments on the reviewed head, and later fixes", async () => {
    const h = await harness();
    const built = await builtSet(h);
    expect(built.set).toMatchObject({
      name: `${REPO} (${new Date().toISOString().slice(0, 10)})`,
      repo: REPO,
    });
    expect(built.set.cases).toHaveLength(1);
    const [row] = built.set.cases;
    expect(row).toMatchObject({
      url: "https://github.com/acme/api/pull/1",
      pr: "acme/api#1",
      title: "Add parser",
      baseSha: "ba5e1111",
      headSha: "c1c1c1c1",
    });
    // The bot's own finding and the PR-level thanks are left out; the fix commit adds a later
    // fix in a reviewed file and ignores the file the reviewed diff didn't touch.
    expect(row!.expected).toEqual([
      {
        id: "e1",
        path: "src/a.ts",
        line: 12,
        note: "Off by one here",
        source: "human-comment",
        author: "bob",
      },
      {
        id: "e2",
        path: "src/a.ts",
        line: 41,
        note: 'Changed later by c2c2c2c: "Fix review comments"',
        source: "later-fix",
      },
    ]);
    expect(built.added).toEqual([row!.id]);
    expect(built.skipped).toEqual([
      { url: "https://github.com/acme/api/pull/2", reason: "no human inline review comments" },
    ]);

    // Stored: building again into the same set adds nothing new.
    const again = await h.service.benchmarks.build("r1", { repo: REPO, setId: built.set.id });
    expect(again.added).toEqual([]);
    expect(again.skipped.map((row) => row.reason)).toContain("already in the set at that commit");
    const files = await readdir(
      join(h.store.dataDir, "slack-reviewers", "benchmarks", "r1", "sets"),
    );
    expect(files).toEqual([`${built.set.id}.json`]);
  });

  it("runs a set at the pinned commits as a dry run, scores it, and A/Bs an override", async () => {
    const h = await harness();
    const { set } = await builtSet(h);
    const first = await h.service.benchmarks.startRun("r1", set.id);
    expect(first.status).toBe("running");
    await h.service.benchmarks.idle();

    const a = await h.service.benchmarks.getRun("r1", set.id, first.id);
    expect(a.status).toBe("done");
    expect(a.cases[0]).toMatchObject({
      status: "done",
      headSha: "c1c1c1c1",
      model: "claude-opus-5-5",
      usage: { inputTokens: 10_000, outputTokens: 500 },
      findings: [{ path: "src/a.ts", line: 12, severity: "major", body: "Off by one" }],
    });
    expect(a.cases[0]!.traceId).toBeTruthy();
    expect(a.score).toMatchObject({
      ran: 1,
      expected: 2,
      found: 1,
      findings: 1,
      matchedFindings: 1,
    });
    expect(a.score.recall).toBeCloseTo(0.5);
    expect(a.score.usd).toBeCloseTo(0.05);

    // The model saw the diff from base to the reviewed head, not the PR's current files, and
    // neither the PR's comments nor its CI.
    const user = String(h.requests[0]!.messages[0]!.content);
    expect(user).toContain("line 15");
    expect(user).not.toContain("line 61");
    expect(user).not.toContain("Off by one here");
    expect(user).not.toMatch(/failing/i);
    // Nothing posted, nothing in Recent reviews, spend in the ledger under the reviewer.
    expect(h.posted).toBe(0);
    expect(h.slackPosts).toBe(0);
    expect(h.service.recentRuns()).toEqual([]);
    expect(h.recorded).toEqual([{ id: "slack-reviewer:r1", model: "claude-opus-5-5" }]);

    // Same set, an unsaved prompt and model.
    const second = await h.service.benchmarks.startRun("r1", set.id, {
      override: { prompt: "LOOK HARDER", model: "claude-haiku", channelId: "ignored" },
      label: "harder",
    });
    await h.service.benchmarks.idle();
    const b = await h.service.benchmarks.getRun("r1", set.id, second.id);
    expect(b.override).toEqual({ prompt: "LOOK HARDER", model: "claude-haiku" });
    expect(h.requests[1]!.system).toContain("LOOK HARDER");
    expect(h.requests[1]!.model).toBe("claude-haiku");
    expect(b.score.recall).toBe(1);
    // The saved reviewer is unchanged.
    const config = await h.store.loadConfig();
    expect(config.slackReviewers![0]!.prompt).toBe("Be strict.");

    const diff = await h.service.benchmarks.compare("r1", set.id, first.id, second.id);
    expect(diff.metrics.recall).toEqual({ a: 0.5, b: 1, delta: 0.5 });
    expect(diff.b).toMatchObject({ label: "harder", model: "claude-haiku" });
    expect(diff.cases[0]!.newlyFound.map((row) => row.id)).toEqual(["e2"]);
    expect(diff.cases[0]!.newlyMissed).toEqual([]);

    const detail = await h.service.benchmarks.getSet("r1", set.id);
    expect(detail.runs.map((row) => row.id)).toEqual([second.id, first.id]);
    const [summary] = await h.service.benchmarks.listSets("r1");
    expect(summary).toMatchObject({ cases: 1, expected: 2, lastRun: { id: second.id } });
  });

  it("stops at the daily budget cap and at the run's own limit", async () => {
    const h = await harness();
    const { set } = await builtSet(h);
    for (let i = 0; i < 2; i++) {
      await h.service.benchmarks.addCase("r1", set.id, {
        url: "https://github.com/acme/api/pull/1",
        baseSha: "ba5e1111",
        headSha: `c1c1c1d${i}`,
      });
      h.compare[`ba5e1111...c1c1c1d${i}`] = h.compare["ba5e1111...c1c1c1c1"]!;
    }
    h.budget = { ...h.budget, spentUsd: 5, capUsd: 5 };
    const capped = await h.service.benchmarks.startRun("r1", set.id);
    await h.service.benchmarks.idle();
    const stopped = await h.service.benchmarks.getRun("r1", set.id, capped.id);
    expect(stopped.status).toBe("stopped");
    expect(stopped.reason).toContain("Daily spend cap reached");
    expect(stopped.cases.every((row) => row.status === "skipped")).toBe(true);
    expect(h.requests).toHaveLength(0);

    // An override for today lets it run; the run's own $0.04 limit stops it after one case.
    h.budget = { ...h.budget, overridden: true };
    const limited = await h.service.benchmarks.startRun("r1", set.id, { maxUsd: 0.04 });
    await h.service.benchmarks.idle();
    const run = await h.service.benchmarks.getRun("r1", set.id, limited.id);
    expect(run.status).toBe("stopped");
    expect(run.reason).toContain("$0.04 limit");
    expect(run.cases.map((row) => row.status)).toEqual(["done", "skipped", "skipped"]);
  });

  it("cancels: the running case finishes, the rest are skipped, and a set runs once at a time", async () => {
    const h = await harness();
    const { set } = await builtSet(h);
    await h.service.benchmarks.addCase("r1", set.id, {
      url: "https://github.com/acme/api/pull/1",
      baseSha: "ba5e1111",
      headSha: "c1c1c1c9",
      expected: [{ path: "src/a.ts", line: 12, note: "manual" }],
    });
    let release!: () => void;
    h.gate = new Promise((resolve) => {
      release = resolve;
    });
    const run = await h.service.benchmarks.startRun("r1", set.id);
    await expect(h.service.benchmarks.startRun("r1", set.id)).rejects.toThrow(/already running/);
    while (!h.requests.length) await new Promise((resolve) => setTimeout(resolve, 5));
    const cancelled = await h.service.benchmarks.cancelRun("r1", set.id, run.id);
    expect(cancelled.status).toBe("running");
    release();
    await h.service.benchmarks.idle();
    const done = await h.service.benchmarks.getRun("r1", set.id, run.id);
    expect(done.status).toBe("cancelled");
    expect(done.cases.map((row) => [row.status, row.reason])).toEqual([
      ["done", undefined],
      ["skipped", "Cancelled"],
    ]);
    expect(h.requests).toHaveLength(1);
  });

  it("fails a case whose diff can't be read, and validates input", async () => {
    const h = await harness();
    const set = await h.service.benchmarks.createSet("r1", {
      name: "Manual",
      cases: [
        {
          url: "https://github.com/acme/api/pull/1",
          baseSha: "aaaaaaa",
          headSha: "bbbbbbb",
          expected: [{ path: "src/a.ts", line: 3 }],
        },
      ],
    });
    const started = await h.service.benchmarks.startRun("r1", set.id);
    await h.service.benchmarks.idle();
    const run = await h.service.benchmarks.getRun("r1", set.id, started.id);
    expect(run.cases[0]).toMatchObject({
      status: "failed",
      reason: "failed: couldn't read the diff from aaaaaaa to bbbbbbb",
    });
    expect(run.score).toMatchObject({ ran: 0, failed: 1, expected: 0 });

    await expect(
      h.service.benchmarks.addCase("r1", set.id, {
        url: "https://github.com/acme/api/pull/1",
        baseSha: "aaaaaaa",
        headSha: "bbbbbbb",
      }),
    ).rejects.toThrow(/already in the set/);
    await expect(
      h.service.benchmarks.addCase("r1", set.id, { url: "nope", baseSha: "a", headSha: "b" }),
    ).rejects.toThrow(/pull request URL/);
    const caseId = set.cases[0]!.id;
    const edited = await h.service.benchmarks.updateCase("r1", set.id, caseId, {
      expected: [{ path: "src/b.ts", line: 9, startLine: 7, note: "added by hand" }],
    });
    expect(edited.cases[0]!.expected).toEqual([
      {
        id: "e1",
        path: "src/b.ts",
        line: 9,
        startLine: 7,
        note: "added by hand",
        source: "manual",
      },
    ]);
    // The finished run keeps the expected findings it was scored against.
    expect(
      (await h.service.benchmarks.getRun("r1", set.id, started.id)).cases[0]!.expected[0]!.path,
    ).toBe("src/a.ts");
    await expect(h.service.benchmarks.listSets("nobody")).rejects.toThrow(/No Slack reviewer/);
    for (let i = 0; i < 9; i++) await h.service.benchmarks.createSet("r1", { name: `S${i}` });
    await expect(h.service.benchmarks.createSet("r1", { name: "one too many" })).rejects.toThrow(
      /At most 10/,
    );
    await h.service.benchmarks.deleteSet("r1", set.id);
    await expect(h.service.benchmarks.getSet("r1", set.id)).rejects.toThrow(/No such/);
  });

  it("serves the HTTP routes", async () => {
    const h = await harness();
    const app = new Hono();
    registerSlackRoutes(app, {} as SlackGateway, {} as SlackOauth, h.store, h.service);
    const base = "/api/slack/reviewers/r1/benchmarks";
    const send = (path: string, method = "GET", body?: unknown) =>
      app.request(path, {
        method,
        ...(body
          ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
          : {}),
      });

    const built = await send(`${base}/build`, "POST", { repo: REPO });
    expect(built.status).toBe(200);
    const { set } = (await built.json()) as { set: { id: string; cases: Array<{ id: string }> } };
    const list = (await (await send(base)).json()) as { sets: Array<{ id: string }> };
    expect(list.sets.map((row) => row.id)).toEqual([set.id]);

    const started = await send(`${base}/${set.id}/runs`, "POST", {
      override: { prompt: "LOOK HARDER" },
    });
    const run = (await started.json()) as { id: string };
    await h.service.benchmarks.idle();
    const got = (await (await send(`${base}/${set.id}/runs/${run.id}`)).json()) as {
      status: string;
      score: { recall: number };
    };
    expect(got).toMatchObject({ status: "done", score: { recall: 1 } });
    const compared = await send(`${base}/${set.id}/compare?a=${run.id}&b=${run.id}`);
    expect(((await compared.json()) as { metrics: { recall: unknown } }).metrics.recall).toEqual({
      a: 1,
      b: 1,
      delta: 0,
    });
    expect((await send(`${base}/${set.id}/compare?a=${run.id}`)).status).toBe(400);
    expect((await send(`${base}/${set.id}/runs/nope`)).status).toBe(404);
    expect((await send(`${base}/${set.id}/runs`, "POST", { maxUsd: -1 })).status).toBe(400);
    expect((await send(`${base}/${set.id}/runs`, "POST", { override: "x" })).status).toBe(400);
    expect((await send("/api/slack/reviewers/nobody/benchmarks")).status).toBe(404);
    const cancel = await send(`${base}/${set.id}/runs/${run.id}/cancel`, "POST");
    expect(((await cancel.json()) as { status: string }).status).toBe("done");
    const renamed = await send(`${base}/${set.id}`, "PATCH", { name: "Renamed" });
    expect(((await renamed.json()) as { name: string }).name).toBe("Renamed");
    const removed = await send(`${base}/${set.id}/cases/${set.cases[0]!.id}`, "DELETE");
    expect(((await removed.json()) as { cases: unknown[] }).cases).toEqual([]);
    expect((await send(`${base}/${set.id}`, "DELETE")).status).toBe(200);
    expect((await send(`${base}/${set.id}`)).status).toBe(404);
  });

  it("adds later bugs from reverts and base-branch fixes, and builds bug-only sets", async () => {
    const h = await harness();
    const [one, two] = h.pulls;
    Object.assign(one!, { mergedAt: "2026-11-02T00:00:00Z", mergeCommitSha: "m1m1m1m1" });
    Object.assign(two!, {
      mergedAt: "2026-11-03T00:00:00Z",
      mergeCommitSha: "m2m2m2m2",
      files: [
        { path: "docs/a.md", status: "added", patch: "@@ -0,0 +1,2 @@\n+Install it\n+Run it" },
      ],
    });
    h.baseCommits = [
      { sha: "c1c1c1c1", message: "Add parser", parents: ["ba5e1111"] },
      { sha: "f1f1f1f1", message: "Fix crash in parser", parents: ["m1m1m1m1"] },
      { sha: "n0n0n0n0", message: "Bump deps", parents: ["f1f1f1f1"] },
      {
        sha: "r2r2r2r2",
        message: 'Revert "Docs"\n\nThis reverts commit m2m2m2m2.',
        parents: ["n0n0n0n0"],
      },
    ];
    h.compare["m1m1m1m1...f1f1f1f1"] = [
      {
        path: "src/a.ts",
        status: "modified",
        patch: ["@@ -12,1 +12,1 @@", "-line 12", "+line twelve"].join("\n"),
      },
    ];
    h.compare["ba5e2222...d1d1d1d1"] = [
      { path: "docs/a.md", status: "added", patch: "@@ -0,0 +1,2 @@\n+Install it\n+Run it" },
    ];
    const built = await h.service.benchmarks.build("r1", { repo: REPO, bugsOnly: true });
    expect(h.listed[0]).toEqual({
      ref: "main",
      since: "2026-11-02T00:00:00.000Z",
      until: "2026-12-02T00:00:00.000Z",
      max: 100,
    });
    const [first, second] = built.set.cases;
    // PR 1: reviewed at c1, so the fix's lines (merged-head 11–13) map by text to c1's diff.
    expect(first!.headSha).toBe("c1c1c1c1");
    expect(first!.expected.map((row) => [row.id, row.source, row.line, row.startLine])).toEqual([
      ["e1", "human-comment", 12, undefined],
      ["e2", "later-fix", 41, undefined],
      ["e3", "later-bug", 13, 11],
    ]);
    expect(first!.expected[2]!.note).toBe(
      'Fixed later on the base branch by f1f1f1f: "Fix crash in parser"',
    );
    // PR 2 has no inline comments but was reverted: a case at its merged head.
    expect(second).toMatchObject({ pr: "acme/api#2", baseSha: "ba5e2222", headSha: "d1d1d1d1" });
    expect(second!.expected).toEqual([
      {
        id: "e1",
        path: "docs/a.md",
        note: 'Reverted later by r2r2r2r: "Revert "Docs""',
        source: "later-bug",
        fixedBy: "r2r2r2r",
      },
    ]);
    expect(built.skipped).toEqual([]);

    // A run scores later bugs on their own ("missed bugs").
    const run = await h.service.benchmarks.startRun("r1", built.set.id);
    await h.service.benchmarks.idle();
    const scored = await h.service.benchmarks.getRun("r1", built.set.id, run.id);
    expect(scored.score.bySource["later-bug"]).toMatchObject({ expected: 2, found: 1 });
    expect(scored.score.bugRecall).toBe(0.5);

    // Without bugsOnly, a merged PR with no bugs and no comments is still skipped as before.
    h.baseCommits = [];
    const plain = await h.service.benchmarks.build("r1", { repo: REPO, name: "plain" });
    expect(plain.set.cases.map((row) => row.pr)).toEqual(["acme/api#1"]);
    expect(plain.set.cases[0]!.expected.map((row) => row.source)).toEqual([
      "human-comment",
      "later-fix",
    ]);
  });
});

describe("Slack reviewer preview on recent PRs", () => {
  it("reviews the newest merged PRs as dry runs and scores them against later comments", async () => {
    const h = await harness();
    // PR 2 has no inline comments: it is reviewed at its merged head with nothing expected.
    h.compare["ba5e2222...d1d1d1d1"] = [
      { path: "src/a.ts", status: "modified", patch: patch(10, 5) },
    ];
    const before = await h.service.benchmarks.getPreview("r1");
    expect(before.preview).toBeNull();
    expect(before.estimate.basis).toBe("price");
    expect(before.estimate.perPrUsd).toBeGreaterThan(0);

    const started = await h.service.benchmarks.startPreview("r1", { repos: [REPO], count: 5 });
    expect(started).toMatchObject({ status: "reading", repos: [REPO], count: 5 });
    await expect(h.service.benchmarks.startPreview("r1", { repos: [REPO] })).rejects.toThrow(
      /already running/,
    );
    await h.service.benchmarks.idle();

    const { preview } = await h.service.benchmarks.getPreview("r1");
    expect(preview!.status).toBe("done");
    expect(
      preview!.cases.map((row) => [
        row.pr,
        row.title,
        row.headSha,
        row.status,
        row.expected.length,
      ]),
    ).toEqual([
      ["acme/api#1", "Add parser", "c1c1c1c1", "done", 2],
      ["acme/api#2", "Docs", "d1d1d1d1", "done", 0],
    ]);
    const summary = summarizeSlackReviewPreview(preview!);
    expect(summary).toMatchObject({ prs: 2, findings: 2, flaggedPrs: 2, matched: 1 });
    expect(slackReviewPreviewHeadline(summary)).toBe(
      "Would have flagged 2 issues on 2 PRs; 1 matches things people later commented on or fixed.",
    );
    // Nothing posted or recorded, and the preview is not a benchmark set.
    expect(h.posted).toBe(0);
    expect(h.slackPosts).toBe(0);
    expect(h.service.recentRuns()).toEqual([]);
    expect(await h.service.benchmarks.listSets("r1")).toEqual([]);
  });

  it("refuses to start at the daily cap, stops at its own limit, and cancels", async () => {
    const h = await harness();
    h.compare["ba5e2222...d1d1d1d1"] = h.compare["ba5e1111...c1c1c1c1"]!;
    h.budget = { ...h.budget, spentUsd: 5, capUsd: 5 };
    await expect(h.service.benchmarks.startPreview("r1", { repos: [REPO] })).rejects.toThrow(
      /Daily spend cap/,
    );
    h.budget = { ...h.budget, spentUsd: 0 };
    await expect(h.service.benchmarks.startPreview("r1", { repos: [] })).rejects.toThrow(
      /Pick a repo/,
    );

    await h.service.benchmarks.startPreview("r1", { repos: [REPO], maxUsd: 0.01 });
    await h.service.benchmarks.idle();
    const limited = (await h.service.benchmarks.getPreview("r1")).preview!;
    expect(limited.status).toBe("stopped");
    expect(limited.cases.map((row) => row.status)).toEqual(["done", "skipped"]);

    let release!: () => void;
    h.gate = new Promise((resolve) => (release = resolve));
    h.requests.length = 0;
    await h.service.benchmarks.startPreview("r1", { repos: [REPO] });
    for (let i = 0; i < 50 && !h.requests.length; i++) await new Promise((r) => setTimeout(r, 5));
    const cancelled = await h.service.benchmarks.cancelPreview("r1");
    expect(cancelled!.status).toBe("running");
    release();
    await h.service.benchmarks.idle();
    const after = (await h.service.benchmarks.getPreview("r1")).preview!;
    expect(after.status).toBe("cancelled");
    expect(after.cases.map((row) => row.status)).toEqual(["done", "skipped"]);
  });

  it("serves the preview routes", async () => {
    const h = await harness();
    const app = new Hono();
    registerSlackRoutes(app, {} as SlackGateway, {} as SlackOauth, h.store, h.service);
    const base = "/api/slack/reviewers/r1/preview";
    const started = await app.request(base, {
      method: "POST",
      body: JSON.stringify({ repos: [REPO], count: 1 }),
      headers: { "content-type": "application/json" },
    });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ status: "reading", count: 1 });
    await h.service.benchmarks.idle();
    const state = (await (await app.request(base)).json()) as {
      preview: { status: string; cases: unknown[] };
      estimate: { basis: string };
    };
    expect(state.preview).toMatchObject({ status: "done" });
    expect(state.preview.cases).toHaveLength(1);
    expect(state.estimate.basis).toBe("price");
    const cancel = await app.request(`${base}/cancel`, { method: "POST" });
    expect(cancel.status).toBe(200);
    const missing = await app.request("/api/slack/reviewers/nope/preview");
    expect(missing.status).toBe(404);
  });
});
