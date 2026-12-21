import { describe, expect, it } from "vitest";
import {
  parsePullUrl,
  parseSlackReviewer,
  type LocusConfig,
  type ParsedPullUrl,
  type SlackReviewer,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import {
  parseSlackPullKey,
  pollSlackDigest,
  pollStaleNudges,
  postSlackDigest,
  slackDigestRow,
  slackOpenFindings,
} from "./reviewerDigest.js";
import { autoReviewPostTs, reviewerStateFor, type StateFile } from "./reviewerState.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// Wednesday 2 December 2026, 10:00 local.
const START = new Date(2026, 11, 2, 10, 0).getTime();

interface Fake {
  ctx: SlackReviewerContext;
  now: number;
  posts: Array<{ text: string; threadTs?: string }>;
  reads: string[];
  pulls: Record<string, Record<string, unknown>>;
  listed: Array<Record<string, unknown>>;
}

function fake(): Fake {
  const f: Fake = {
    ctx: undefined as never,
    now: START,
    posts: [],
    reads: [],
    pulls: {},
    listed: [],
  };
  f.ctx = {
    store: {} as never,
    deps: { freshForgeToken: async (account: unknown) => account } as never,
    forge: { listPulls: async () => f.listed } as never,
    now: () => f.now,
    accountRepos: new Map(),
    postToChannel: async (_reviewer: SlackReviewer, text: string) => {
      f.posts.push({ text });
      return `${900 + f.posts.length}.0`;
    },
    postInThread: async (_reviewer: SlackReviewer, threadTs: string, text: string) => {
      f.posts.push({ text, threadTs });
      return `${900 + f.posts.length}.0`;
    },
    readPull: async (pr: ParsedPullUrl) => {
      const url = `https://${pr.host}/${pr.owner}/${pr.repo}/pull/${pr.number}`;
      f.reads.push(url);
      const pull = f.pulls[url];
      return pull ? ({ url, state: "open", commits: [], checks: [], ...pull } as never) : undefined;
    },
  } as unknown as SlackReviewerContext;
  return f;
}

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({
    id: "r1",
    channelId: "C1",
    digest: { enabled: true, time: "09:00" },
    staleNudge: { enabled: true, afterHours: 48, maxPerPr: 2 },
    ...over,
  })!;
}

const config = { forges: [] } as unknown as LocusConfig;

function url(n: number): string {
  return `https://github.com/acme/api/pull/${n}`;
}

function key(n: number): string {
  return `github.com/acme/api#${n}`;
}

/** State with a watched thread per PR, last reviewed `ago` before START. */
function stateWith(rows: Array<{ n: number; ago: number; findings?: string[] }>): StateFile {
  const state: StateFile = { reviewers: {} };
  const rs = reviewerStateFor(state, reviewer());
  rs.threads = {};
  for (const row of rows) {
    const at = new Date(START - row.ago).toISOString();
    rs.threads[key(row.n)] = {
      ts: `${100 + row.n}.0`,
      url: url(row.n),
      cursor: String((START - row.ago) / 1000),
      at,
    };
    rs.reviewed[key(row.n)] = {
      sha: "aaa",
      reviewedSha: "aaa",
      at,
      outcome: row.findings?.length ? "changesRequested" : "clean",
      findings: (row.findings ?? []).map((severity, i) => ({
        path: "a.ts",
        line: i + 1,
        severity,
        body: `finding ${i}`,
      })) as never,
    };
  }
  return state;
}

describe("digest helpers", () => {
  it("parses PR keys and counts open findings without dismissed ones", () => {
    expect(parseSlackPullKey(key(7))).toMatchObject({
      host: "github.com",
      owner: "acme",
      repo: "api",
      number: 7,
    });
    expect(parseSlackPullKey("nope")).toBeUndefined();
    const findings = [
      { path: "a.ts", line: 1, severity: "blocker", body: "x" },
      { path: "a.ts", line: 2, severity: "major", body: "y" },
      { path: "a.ts", line: 3, severity: "minor", body: "z" },
    ] as never;
    expect(slackOpenFindings({ sha: "a", at: "", outcome: "commented", findings })).toEqual({
      blockers: 1,
      majors: 1,
      open: 3,
    });
    const row = slackDigestRow({
      key: key(1),
      pr: parsePullUrl(url(1))!,
      entry: { sha: "a", reviewedSha: "a", at: "", outcome: "commented" },
      pull: { title: "T", headSha: "b", checks: [{ name: "ci", status: "failure" }] as never },
    });
    expect(row).toMatchObject({ ciFailing: true, newCommits: true, url: url(1), title: "T" });
  });
});

describe("digest", () => {
  it("posts once per local day after its time, most urgent first, and marks the post", async () => {
    const f = fake();
    const state = stateWith([
      { n: 1, ago: DAY },
      { n: 2, ago: 2 * DAY, findings: ["blocker", "minor"] },
    ]);
    f.pulls[url(1)] = { title: "Clean one", author: "alice", headSha: "aaa" };
    f.pulls[url(2)] = { title: "Risky one", author: "bob", headSha: "aaa" };
    const r = reviewer();

    expect(await pollSlackDigest(f.ctx, r, state, config)).toBe(true);
    expect(f.posts).toHaveLength(1);
    const lines = f.posts[0]!.text.split("\n");
    expect(lines[0]).toContain("*Open PRs* · 2 (1 with blockers)");
    expect(lines[1]).toContain("acme/api#2> Risky one · by bob");
    expect(lines[1]).toContain("waiting on author");
    expect(lines[2]).toContain("acme/api#1> Clean one · by alice");
    const rs = reviewerStateFor(state, r);
    expect(rs.digest).toEqual({ lastDate: "2026-12-02", lastTs: "901.0" });
    expect(autoReviewPostTs(rs).has("901.0")).toBe(true);

    // Same day, later: nothing more.
    f.now = START + 6 * HOUR;
    expect(await pollSlackDigest(f.ctx, r, state, config)).toBe(false);
    expect(f.posts).toHaveLength(1);
    // Next morning before 09:00: not yet; after: again.
    f.now = new Date(2026, 11, 3, 8, 30).getTime();
    expect(await pollSlackDigest(f.ctx, r, state, config)).toBe(false);
    f.now = new Date(2026, 11, 3, 9, 1).getTime();
    expect(await pollSlackDigest(f.ctx, r, state, config)).toBe(true);
    expect(f.posts).toHaveLength(2);
  });

  it("posts nothing when no PR is open, and leaves out merged and draft PRs", async () => {
    const f = fake();
    const state = stateWith([
      { n: 1, ago: DAY },
      { n: 2, ago: DAY },
      { n: 3, ago: DAY },
    ]);
    f.pulls[url(1)] = { state: "merged" };
    f.pulls[url(2)] = { draft: true };
    const result = await postSlackDigest(f.ctx, reviewer(), state, config, true);
    expect(result).toEqual({ posted: false, pulls: 0, reason: "No open PRs to list" });
    expect(f.posts).toHaveLength(0);
    // A scheduled run still counts as today's digest, so it isn't retried every poll.
    expect(reviewerStateFor(state, reviewer()).digest?.lastDate).toBe("2026-12-02");
  });

  it("a manual send doesn't count as today's digest", async () => {
    const f = fake();
    const state = stateWith([{ n: 1, ago: DAY }]);
    f.pulls[url(1)] = { title: "One" };
    const result = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(result).toMatchObject({ posted: true, ts: "901.0", pulls: 1 });
    expect(reviewerStateFor(state, reviewer()).digest).toEqual({ lastTs: "901.0" });
  });

  it("adds an accuracy-watch drop once, even with no PR to list", async () => {
    const f = fake();
    const state = stateWith([]);
    reviewerStateFor(state, reviewer()).accuracyWatch = {
      digestNote: "Accuracy watch: recall down",
    };
    const result = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(result.posted).toBe(true);
    expect(result.text).toBe("Accuracy watch: recall down");
    expect(reviewerStateFor(state, reviewer()).accuracyWatch).toEqual({});
    const again = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(again.posted).toBe(false);
  });

  it("asks about a few unrated findings, marks them, and counts them as asked", async () => {
    const f = fake();
    const state = stateWith([
      { n: 1, ago: DAY, findings: ["major", "minor"] },
      { n: 2, ago: DAY, findings: ["major"] },
      { n: 3, ago: DAY, findings: ["minor"] },
    ]);
    for (const n of [1, 2, 3]) f.pulls[url(n)] = { title: `PR ${n}` };
    const rs = reviewerStateFor(state, reviewer());
    // #3's only finding was rated already: not a candidate.
    rs.reviewed[key(3)]!.feedback = { sha: "aaa", votes: { "1:U9": "up" } };
    const result = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(result.text).toContain("*Spot check.*");
    expect(result.text).toContain("https://slack.com/archives/C1/p1010");
    expect(result.text).toContain("https://slack.com/archives/C1/p1020");
    expect(result.text).not.toContain("archives/C1/p1030");
    expect(rs.reviewed[key(1)]!.spotCheck).toMatchObject({ sha: "aaa" });
    expect(rs.reviewed[key(2)]!.spotCheck).toEqual({
      sha: "aaa",
      ids: [1],
      at: new Date(START).toISOString(),
    });
    expect(rs.stats?.at(-1)?.spotChecks).toEqual({ asked: 2 });

    // The next digest doesn't ask about the same reviews again.
    const again = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(again.text).not.toContain("Spot check");
  });

  it("adds a feature tip once a week when the signals call for one", async () => {
    const f = fake();
    const state = stateWith([{ n: 1, ago: DAY }]);
    f.pulls[url(1)] = { title: "One" };
    const rs = reviewerStateFor(state, reviewer());
    rs.stats = [
      {
        day: new Date(START).toISOString().slice(0, 10),
        reviews: 12,
        signals: { ciFailing: 5 },
      },
    ];
    const first = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(first.text).toContain("*Tip: turn on Explain why CI failed.*");
    f.now += DAY;
    const next = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(next.text).not.toContain("Tip:");
    f.now += 7 * DAY;
    rs.stats[0]!.day = new Date(f.now).toISOString().slice(0, 10);
    const later = await postSlackDigest(f.ctx, reviewer(), state, config, false);
    expect(later.text).toContain("Tip:");
    const hidden = reviewer({ hiddenTips: ["ciFailing"] });
    f.now += 7 * DAY;
    rs.stats[0]!.day = new Date(f.now).toISOString().slice(0, 10);
    const none = await postSlackDigest(f.ctx, hidden, state, config, false);
    expect(none.text).not.toContain("Tip:");
  });

  it("asks nothing with spot checks off", async () => {
    const f = fake();
    const state = stateWith([{ n: 1, ago: DAY, findings: ["major"] }]);
    f.pulls[url(1)] = { title: "One" };
    const r = reviewer({ digest: { enabled: true, time: "09:00", spotChecks: 0 } });
    const result = await postSlackDigest(f.ctx, r, state, config, false);
    expect(result.text).not.toContain("Spot check");
  });

  it("lists autoReview repos with one listing and doesn't read their PRs again", async () => {
    const f = fake();
    const state = stateWith([{ n: 9, ago: DAY }]);
    f.listed = [
      { url: url(5), state: "open", title: "Listed", author: "carol", headSha: "x" },
      { url: url(6), state: "open", draft: true, title: "Draft" },
    ];
    const r = reviewer({ autoReview: true, repos: ["acme/api"] });
    const cfg = {
      forges: [{ id: "gh", kind: "github", name: "GH", token: "t", apiBaseUrl: "x" }],
    } as unknown as LocusConfig;
    const result = await postSlackDigest(f.ctx, r, state, cfg, false);
    expect(result.pulls).toBe(1);
    expect(result.text).toContain("Listed · by carol");
    // #9 is in a listed repo but wasn't listed open: merged or closed, no read.
    expect(f.reads).toEqual([]);
  });
});

describe("stale nudges", () => {
  it("nudges an idle thread once, mentioning the mapped author, up to maxPerPr", async () => {
    const f = fake();
    const state = stateWith([
      { n: 1, ago: 50 * HOUR, findings: ["major"] },
      { n: 2, ago: 10 * HOUR },
    ]);
    f.pulls[url(1)] = { author: "alice", commits: [] };
    f.pulls[url(2)] = { author: "bob" };
    const r = reviewer({ mentionAuthor: true, authorSlackIds: { alice: "U0123ABCD" } });
    const checked = new Map<string, number>();

    expect(await pollStaleNudges(f.ctx, r, state, checked)).toBe(true);
    expect(f.posts).toEqual([
      {
        threadTs: "101.0",
        text: expect.stringMatching(
          /^:wave: <@U0123ABCD> Gentle nudge: .*acme\/api#1>.* for 2d\. 1 finding from the last review is still open/,
        ),
      },
    ]);
    // #2 is too recent to read.
    expect(f.reads).toEqual([url(1)]);
    expect(reviewerStateFor(state, r).nudges?.[key(1)]).toEqual({
      count: 1,
      at: new Date(START).toISOString(),
    });

    // The nudge itself resets #1's clock; #2 is idle by now (57h).
    f.now = START + 47 * HOUR;
    checked.clear();
    expect(await pollStaleNudges(f.ctx, r, state, checked)).toBe(true);
    expect(f.posts.map((row) => row.threadTs)).toEqual(["101.0", "102.0"]);
    expect(f.posts[1]!.text).not.toContain("<@");
    f.now = START + 48 * HOUR;
    checked.clear();
    expect(await pollStaleNudges(f.ctx, r, state, checked)).toBe(true);
    expect(f.posts.map((row) => row.threadTs)).toEqual(["101.0", "102.0", "101.0"]);
    // maxPerPr 2 reached for #1.
    f.now = START + 200 * HOUR;
    checked.clear();
    await pollStaleNudges(f.ctx, r, state, checked);
    expect(f.posts.filter((row) => row.threadTs === "101.0")).toHaveLength(2);
  });

  it("skips a PR with a newer commit, or merged, and rereads it at most hourly", async () => {
    const f = fake();
    const state = stateWith([
      { n: 1, ago: 72 * HOUR },
      { n: 2, ago: 72 * HOUR },
    ]);
    f.pulls[url(1)] = { commits: [{ sha: "b", createdAt: new Date(START - HOUR).toISOString() }] };
    f.pulls[url(2)] = { state: "merged" };
    const checked = new Map<string, number>();
    expect(await pollStaleNudges(f.ctx, reviewer(), state, checked)).toBe(false);
    expect(f.posts).toEqual([]);
    expect(f.reads).toHaveLength(2);
    f.now += 30 * 60_000;
    await pollStaleNudges(f.ctx, reviewer(), state, checked);
    expect(f.reads).toHaveLength(2);
    f.now += 31 * 60_000;
    await pollStaleNudges(f.ctx, reviewer(), state, checked);
    expect(f.reads).toHaveLength(4);
  });

  it("reads at most five PRs per pass, and does nothing when off", async () => {
    const f = fake();
    const state = stateWith(Array.from({ length: 8 }, (_, i) => ({ n: i + 1, ago: 72 * HOUR })));
    const checked = new Map<string, number>();
    expect(
      await pollStaleNudges(f.ctx, reviewer({ staleNudge: { enabled: false } }), state, checked),
    ).toBe(false);
    expect(f.reads).toEqual([]);
    await pollStaleNudges(f.ctx, reviewer(), state, checked);
    expect(f.reads).toHaveLength(5);
    await pollStaleNudges(f.ctx, reviewer(), state, checked);
    expect(f.reads).toHaveLength(8);
  });
});
