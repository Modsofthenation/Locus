import { describe, expect, it, vi } from "vitest";
import {
  parsePullUrl,
  parseSlackReviewer,
  slackReviewPullKey,
  SLACK_ESCAPED_BUGS_SET,
  SLACK_OUTCOME_CHECK_MS,
  type LocusConfig,
  type PullCommit,
  type PullFile,
  type SlackReviewer,
} from "@locus/shared";
import {
  addEscapedBugCase,
  pollOutcomeWatch,
  watchMergedPull,
  type OutcomeWatchHost,
} from "./reviewerOutcomes.js";
import type { ReviewerState } from "./reviewerState.js";

const url = "https://github.com/acme/api/pull/482";
const pr = parsePullUrl(url)!;
const DAY = 24 * 60 * 60 * 1000;
const merged = Date.parse("2026-12-01T12:00:00Z");
const PATCH =
  "@@ -10,2 +10,4 @@\n ctx\n+  if (session.expired) return;\n+  await refreshToken(session);\n ctx";

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({
    id: "r1",
    channelId: "C1",
    outcomeWatch: { enabled: true, sentry: false },
    ...over,
  })!;
}

function state(): ReviewerState {
  return {
    channelId: "C1",
    reviewed: {
      [slackReviewPullKey(pr)]: {
        sha: "head1",
        reviewedSha: "head1",
        at: "2026-11-30T00:00:00.000Z",
        outcome: "commented",
        findings: [{ path: "src/auth/refresh.ts", line: 11, severity: "major", body: "race" }],
      },
    },
  };
}

const prFiles: PullFile[] = [
  { path: "src/auth/refresh.ts", status: "modified", patch: PATCH },
  {
    path: "src/http/retry.ts",
    status: "modified",

    patch: "@@ -1,1 +1,2 @@\n a\n+  retries += 1; // retry forever",
  },
] as PullFile[];

const pull = {
  number: 482,
  title: "Refresh tokens",
  state: "merged",
  baseRef: "main",
  headRef: "feat",
  headSha: "h".repeat(40),
  url,
  mergedAt: new Date(merged).toISOString(),
  mergeCommitSha: "m".repeat(40),
  files: prFiles,
  comments: [],
  commits: [{ sha: "c".repeat(40), message: "work", parents: ["b".repeat(40)] }],
  checks: [],
} as unknown as Awaited<ReturnType<OutcomeWatchHost["readPull"]>> & object;

function host(over: {
  commits?: PullCommit[];
  fixFiles?: Record<string, PullFile[]>;
  now?: number;
}): OutcomeWatchHost & { posts: string[]; cases: unknown[] } {
  const posts: string[] = [];
  const cases: unknown[] = [];
  return {
    posts,
    cases,
    forge: {
      getPull: vi.fn(),
      postReview: vi.fn(),
      listCommits: vi.fn(async () => over.commits ?? []),
      compareCommits: vi.fn(async (_a, _o, _r, _p, sha: string) => over.fixFiles?.[sha] ?? []),
    } as unknown as OutcomeWatchHost["forge"],
    readPull: async () => pull,
    forgeAccount: async () =>
      ({ id: "a", kind: "github", host: "github.com", token: "t" }) as never,
    postInThread: async (_r, _ts, text) => {
      posts.push(text);
      return "1";
    },
    benchmarks: {
      listSets: async () => [],
      getSet: vi.fn(),
      createSet: vi.fn(async (_id: string, input: { cases?: unknown }) => {
        cases.push(...((input.cases as unknown[]) ?? []));
        return {} as never;
      }),
      addCase: vi.fn(),
      updateCase: vi.fn(),
    } as unknown as OutcomeWatchHost["benchmarks"],
    now: () => over.now ?? merged + 3 * DAY,
  };
}

const config = {} as LocusConfig;

describe("watchMergedPull", () => {
  it("starts a watch for a merged, reviewed PR, once", () => {
    const rs = state();
    const opts = { url, threadTs: "1.1", now: merged + DAY };
    expect(watchMergedPull(rs, reviewer(), pr, pull, opts)).toBe(true);
    expect(rs.outcomeWatch?.[0]).toMatchObject({
      pr: "acme/api#482",
      threadTs: "1.1",
      findings: [{ n: 1, path: "src/auth/refresh.ts", line: 11 }],
    });
    expect(watchMergedPull(rs, reviewer(), pr, pull, opts)).toBe(false);
  });

  it("does nothing when off, closed or never reviewed to the end", () => {
    const opts = { url, now: merged + DAY };
    expect(watchMergedPull(state(), reviewer({ outcomeWatch: false }), pr, pull, opts)).toBe(false);
    expect(watchMergedPull(state(), reviewer(), pr, { ...pull, state: "closed" }, opts)).toBe(
      false,
    );
    const rs = state();
    delete rs.reviewed[slackReviewPullKey(pr)]!.reviewedSha;
    expect(watchMergedPull(rs, reviewer(), pr, pull, opts)).toBe(false);
  });
});

describe("pollOutcomeWatch", () => {
  it("backs off unavailable reads then clears the warning on recovery", async () => {
    const rs = state(),
      r = reviewer();
    watchMergedPull(rs, r, pr, pull, { url, now: merged + DAY });
    const bad = host({});
    bad.readPull = async () => undefined;
    await pollOutcomeWatch(bad, r, rs, config);
    expect(rs.monitoring?.[url]?.failures).toBe(1);
    expect(Date.parse(rs.outcomeWatch![0]!.nextCheck) - bad.now()).toBe(900000);
    await pollOutcomeWatch(host({ now: bad.now() + 900001 }), r, rs, config);
    expect(rs.monitoring?.[url]).toBeUndefined();
  });
  const fixSha = "f".repeat(40);
  const revertSha = "e".repeat(40);
  const commits: PullCommit[] = [
    {
      sha: fixSha,
      message: "Fix token refresh after logout",
      parents: ["p".repeat(40)],
      createdAt: new Date(merged + 2 * DAY).toISOString(),
    },
    {
      sha: "9".repeat(40),
      message: "Fix retry storm",
      parents: ["q".repeat(40)],
      createdAt: new Date(merged + 2 * DAY).toISOString(),
    },
  ];
  const fixFiles: Record<string, PullFile[]> = {
    [fixSha]: [
      {
        path: "src/auth/refresh.ts",
        status: "modified",
        patch:
          "@@ -11,1 +11,1 @@\n-  if (session.expired) return;\n+  if (!session || session.expired) return;",
      } as PullFile,
    ],
    ["9".repeat(40)]: [
      {
        path: "src/http/retry.ts",
        status: "modified",
        patch:
          "@@ -2,1 +2,1 @@\n-  retries += 1; // retry forever\n+  retries += 1; if (retries > 3) throw e;",
      } as PullFile,
    ],
  };

  it("posts caught and missed outcomes once, counts them and adds misses to the benchmark", async () => {
    const rs = state();
    watchMergedPull(rs, reviewer(), pr, pull, { url, threadTs: "1.1", now: merged + 1000 });
    const h = host({ commits, fixFiles });
    expect(await pollOutcomeWatch(h, reviewer(), rs, config)).toBe(true);
    expect(h.posts).toHaveLength(2);
    expect(h.posts[0]).toContain("flagged this as #1 (caught)");
    expect(h.posts[1]).toContain("`src/http/retry.ts:2`");
    expect(h.posts[1]).toContain("missed");
    expect(rs.stats?.at(-1)?.escaped).toEqual({ caught: 1, missed: 1 });
    expect(rs.outcomes).toHaveLength(2);
    expect(h.cases).toEqual([
      expect.objectContaining({
        url,
        baseSha: "b".repeat(40),
        expected: [expect.objectContaining({ path: "src/http/retry.ts", line: 2 })],
      }),
    ]);
    // Not due again until the check interval passes.
    expect(Date.parse(rs.outcomeWatch![0]!.nextCheck)).toBe(
      merged + 3 * DAY + SLACK_OUTCOME_CHECK_MS,
    );
    const later = host({ commits, fixFiles, now: merged + 4 * DAY });
    await pollOutcomeWatch(later, reviewer(), rs, config);
    expect(later.posts).toEqual([]);
  });

  it("reports a revert the review missed", async () => {
    const rs = state();
    rs.reviewed[slackReviewPullKey(pr)]!.findings = [];
    watchMergedPull(rs, reviewer(), pr, pull, { url, threadTs: "1.1", now: merged + 1000 });
    const h = host({
      commits: [{ sha: revertSha, message: 'Revert "Refresh tokens"', parents: ["x".repeat(40)] }],
    });
    await pollOutcomeWatch(h, reviewer(), rs, config);
    expect(h.posts).toEqual([expect.stringMatching(/acme\/api#482 was reverted .*missed/)]);
  });

  it("stays quiet without postInThread and drops expired watches", async () => {
    const rs = state();
    watchMergedPull(rs, reviewer(), pr, pull, { url, threadTs: "1.1", now: merged + 1000 });
    const quiet = reviewer({ outcomeWatch: { enabled: true, postInThread: false, sentry: false } });
    const h = host({ commits, fixFiles });
    await pollOutcomeWatch(h, quiet, rs, config);
    expect(h.posts).toEqual([]);
    expect(rs.outcomes).toHaveLength(2);
    const expired = host({ now: merged + 30 * DAY });
    expect(await pollOutcomeWatch(expired, reviewer(), rs, config)).toBe(true);
    expect(rs.outcomeWatch).toEqual([]);
  });

  it("reads new Sentry issues in changed files", async () => {
    const rs = state();
    const withSentry = reviewer({ outcomeWatch: { enabled: true, commits: false } });
    watchMergedPull(rs, withSentry, pr, pull, { url, threadTs: "1.1", now: merged + 1000 });
    const h = host({});
    const call = vi.fn(async () => ({
      ok: true,
      output: JSON.stringify({
        issues: [
          {
            shortId: "API-9",
            title: "TypeError: session is null",
            culprit: "auth/refresh in refreshToken",
            firstSeen: new Date(merged + DAY).toISOString(),
          },
        ],
      }),
    }));
    h.sentry = { call };
    const cfg = {
      integrations: [{ kind: "sentry", enabled: true, token: "t", baseUrl: "https://sentry.io" }],
    } as unknown as LocusConfig;
    await pollOutcomeWatch(h, withSentry, rs, cfg);
    expect(call).toHaveBeenCalled();
    const args = (call.mock.calls[0] as unknown[] | undefined)?.[1] as
      { query?: string } | undefined;
    expect(args?.query).toContain("firstSeen:>");
    expect(h.posts).toEqual([expect.stringContaining("New Sentry issue API-9")]);
    expect(h.posts[0]).toContain("caught");
  });
});

describe("addEscapedBugCase", () => {
  const made = {
    url,
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    expected: [{ id: "e1", path: "a.ts", line: 3, note: "n", source: "later-bug" as const }],
  };

  it("creates the set on first use", async () => {
    const createSet = vi.fn(async () => ({}) as never);
    await addEscapedBugCase({ listSets: async () => [], createSet } as never, "r1", made);
    expect(createSet).toHaveBeenCalledWith("r1", { name: SLACK_ESCAPED_BUGS_SET, cases: [made] });
  });

  it("merges into the same PR's case, or adds a new one", async () => {
    const updateCase = vi.fn(async () => ({}) as never);
    const addCase = vi.fn(async () => ({}) as never);
    const set = {
      id: "s1",
      cases: [{ ...made, id: "c1", pr: "acme/api#482" }],
    };
    const benchmarks = {
      listSets: async () => [{ id: "s1", name: SLACK_ESCAPED_BUGS_SET }],
      getSet: async () => ({ set, runs: [] }),
      updateCase,
      addCase,
    } as never;
    await addEscapedBugCase(benchmarks, "r1", {
      ...made,
      expected: [{ id: "e1", path: "b.ts", note: "m", source: "later-bug" }],
    });
    expect(updateCase).toHaveBeenCalledWith("r1", "s1", "c1", {
      expected: [
        expect.objectContaining({ id: "e1", path: "a.ts" }),
        expect.objectContaining({ id: "e2", path: "b.ts" }),
      ],
    });
    await addEscapedBugCase(benchmarks, "r1", { ...made, headSha: "c".repeat(40) });
    expect(addCase).toHaveBeenCalled();
  });
});
