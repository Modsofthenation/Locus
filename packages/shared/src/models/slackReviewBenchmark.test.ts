import { describe, expect, it } from "vitest";
import {
  applySlackBenchmarkOverride,
  compareSlackBenchmarkRuns,
  isSlackBenchmarkBot,
  isSlackBenchmarkFixCommit,
  matchSlackBenchmarkCase,
  nextSlackBenchmarkExpectedId,
  parseSlackBenchmarkExpectedList,
  parseSlackBenchmarkOverride,
  parseSlackBenchmarkTolerance,
  pickSlackBenchmarkHead,
  scoreSlackBenchmarkRun,
  slackBenchmarkExpectedFromHistory,
  slackBenchmarkFinding,
  slackBenchmarkMatches,
  slackPatchOldRanges,
  type SlackBenchmarkCaseResult,
  type SlackBenchmarkExpected,
  type SlackBenchmarkRun,
} from "./slackReviewBenchmark.js";
import { parseSlackReviewers } from "./slackReviewer.js";
import type { PullComment, PullCommit } from "./repo.js";

const exp = (
  id: string,
  path: string,
  line?: number,
  extra: Partial<SlackBenchmarkExpected> = {},
): SlackBenchmarkExpected => ({
  id,
  path,
  ...(line ? { line } : {}),
  note: id,
  source: "human-comment",
  ...extra,
});

function caseResult(
  caseId: string,
  expected: SlackBenchmarkExpected[],
  findings: SlackBenchmarkCaseResult["findings"],
  extra: Partial<SlackBenchmarkCaseResult> = {},
): SlackBenchmarkCaseResult {
  return {
    caseId,
    pr: `acme/api#${caseId}`,
    url: `https://github.com/acme/api/pull/${caseId}`,
    headSha: "abc1234",
    expected,
    status: "done",
    findings,
    ...extra,
  };
}

function run(id: string, cases: SlackBenchmarkCaseResult[]): SlackBenchmarkRun {
  return {
    id,
    setId: "s1",
    reviewerId: "r1",
    setName: "Set",
    status: "done",
    startedAt: "2026-12-01T10:00:00.000Z",
    finishedAt: "2026-12-01T10:01:00.000Z",
    tolerance: 5,
    cases,
  };
}

describe("slackBenchmarkMatches", () => {
  it("matches the same path within the tolerance", () => {
    expect(slackBenchmarkMatches(exp("e1", "src/a.ts", 10), { path: "src/a.ts", line: 15 })).toBe(
      true,
    );
    expect(slackBenchmarkMatches(exp("e1", "src/a.ts", 10), { path: "src/a.ts", line: 16 })).toBe(
      false,
    );
    expect(
      slackBenchmarkMatches(exp("e1", "src/a.ts", 10), { path: "src/a.ts", line: 12 }, 1),
    ).toBe(false);
    expect(slackBenchmarkMatches(exp("e1", "src/a.ts", 10), { path: "src/b.ts", line: 10 })).toBe(
      false,
    );
  });

  it("normalizes leading ./ and backslashes", () => {
    expect(slackBenchmarkMatches(exp("e1", "./src/a.ts", 3), { path: "src\\a.ts", line: 3 })).toBe(
      true,
    );
  });

  it("measures ranges from their nearest ends, so overlaps always match", () => {
    const range = exp("e1", "a.ts", 40, { startLine: 20 });
    expect(slackBenchmarkMatches(range, { path: "a.ts", line: 30 }, 0)).toBe(true);
    expect(slackBenchmarkMatches(range, { path: "a.ts", line: 45 })).toBe(true);
    expect(slackBenchmarkMatches(range, { path: "a.ts", line: 46 })).toBe(false);
    expect(slackBenchmarkMatches(range, { path: "a.ts", line: 15 })).toBe(true);
    expect(slackBenchmarkMatches(range, { path: "a.ts", line: 14 })).toBe(false);
    expect(
      slackBenchmarkMatches(exp("e1", "a.ts", 5), { path: "a.ts", startLine: 1, line: 60 }, 0),
    ).toBe(true);
  });

  it("ignores an invalid startLine on a finding", () => {
    expect(
      slackBenchmarkMatches(exp("e1", "a.ts", 5), { path: "a.ts", startLine: 90, line: 20 }),
    ).toBe(false);
  });

  it("matches on the path alone when either side has no line", () => {
    expect(slackBenchmarkMatches(exp("e1", "a.ts"), { path: "a.ts", line: 900 })).toBe(true);
    expect(slackBenchmarkMatches(exp("e1", "a.ts", 3), { path: "a.ts" })).toBe(true);
  });
});

describe("matchSlackBenchmarkCase", () => {
  it("is many-to-many: one finding can find two expected, two findings one expected", () => {
    const expected = [exp("e1", "a.ts", 10), exp("e2", "a.ts", 13), exp("e3", "b.ts", 1)];
    const match = matchSlackBenchmarkCase(expected, [
      { path: "a.ts", line: 11 },
      { path: "a.ts", line: 9 },
      { path: "c.ts", line: 1 },
    ]);
    expect(match.found).toEqual(["e1", "e2"]);
    expect(match.missed).toEqual(["e3"]);
    expect(match.matchedFindings).toEqual([0, 1]);
    expect(match.unmatchedFindings).toEqual([2]);
  });
});

describe("scoreSlackBenchmarkRun", () => {
  it("scores recall, the precision proxy, severities, categories, sources and spend", () => {
    const score = scoreSlackBenchmarkRun(
      run("a", [
        caseResult(
          "1",
          [exp("e1", "a.ts", 10), exp("e2", "a.ts", 80, { source: "later-fix" })],
          [
            { path: "a.ts", line: 12, severity: "major", category: "correctness" },
            { path: "a.ts", line: 40, severity: "minor", category: "style" },
          ],
          { usage: { inputTokens: 1000, outputTokens: 100 }, usd: 0.02, elapsedMs: 3000 },
        ),
        caseResult("2", [exp("e1", "b.ts", 5)], [{ path: "b.ts", line: 5, severity: "major" }], {
          usage: { inputTokens: 500, outputTokens: 50 },
          elapsedMs: 1000,
        }),
        caseResult("3", [exp("e1", "c.ts", 1)], undefined, { status: "failed", reason: "boom" }),
        caseResult("4", [exp("e1", "d.ts", 1)], undefined, { status: "skipped" }),
      ]),
    );
    expect(score).toMatchObject({
      cases: 4,
      ran: 2,
      failed: 1,
      notRun: 1,
      expected: 3,
      found: 2,
      findings: 3,
      matchedFindings: 2,
      inputTokens: 1500,
      outputTokens: 150,
      usd: 0.02,
      reviewMs: 4000,
      wallMs: 60_000,
    });
    expect(score.recall).toBeCloseTo(2 / 3);
    expect(score.precisionProxy).toBeCloseTo(2 / 3);
    expect(score.bySeverity).toEqual({
      major: { findings: 2, matched: 2, precisionProxy: 1 },
      minor: { findings: 1, matched: 0, precisionProxy: 0 },
    });
    expect(score.byCategory).toEqual({
      correctness: { findings: 1, matched: 1, precisionProxy: 1 },
      style: { findings: 1, matched: 0, precisionProxy: 0 },
    });
    expect(score.bySource).toEqual({
      "human-comment": { expected: 2, found: 2, recall: 1 },
      "later-fix": { expected: 1, found: 0, recall: 0 },
    });
    expect(score.perCase[0]).toMatchObject({ found: ["e1"], missed: ["e2"], matched: 1 });
    expect(score.perCase[2]).toMatchObject({ status: "failed", expected: 1, found: [] });
  });

  it("leaves recall, the proxy and cost undefined with nothing to divide or price", () => {
    const score = scoreSlackBenchmarkRun(run("a", [caseResult("1", [], [])]));
    expect(score.recall).toBeUndefined();
    expect(score.precisionProxy).toBeUndefined();
    expect(score.usd).toBeUndefined();
    expect(score.byCategory).toEqual({});
  });
});

describe("compareSlackBenchmarkRuns", () => {
  it("reports metric deltas and per-case newly found / newly missed", () => {
    const expected1 = [exp("e1", "a.ts", 10), exp("e2", "a.ts", 50)];
    const a = run("a", [
      caseResult("1", expected1, [{ path: "a.ts", line: 10, severity: "major" }], { usd: 0.01 }),
      caseResult("2", [exp("e1", "b.ts", 1)], [], { usd: 0.01 }),
      caseResult("3", [exp("e1", "c.ts", 1)], undefined, { status: "failed" }),
    ]);
    const b = run("b", [
      caseResult("1", expected1, [{ path: "a.ts", line: 50, severity: "minor" }], { usd: 0.03 }),
      caseResult("2", [exp("e1", "b.ts", 1)], [{ path: "b.ts", line: 2, severity: "major" }], {
        usd: 0.03,
      }),
      caseResult("3", [exp("e1", "c.ts", 1)], [{ path: "c.ts", line: 1, severity: "nit" }]),
    ]);
    b.override = { prompt: "Be brief" };
    const diff = compareSlackBenchmarkRuns(a, b);
    expect(diff.a.id).toBe("a");
    expect(diff.b.override).toEqual({ prompt: "Be brief" });
    expect(diff.metrics.recall.a).toBeCloseTo(1 / 3);
    expect(diff.metrics.recall.b).toBeCloseTo(3 / 4);
    expect(diff.metrics.recall.delta).toBeCloseTo(3 / 4 - 1 / 3);
    expect(diff.metrics.findings).toEqual({ a: 1, b: 3, delta: 2 });
    expect(diff.metrics.usd.delta).toBeCloseTo(0.04);
    expect(diff.metrics.ran).toEqual({ a: 2, b: 3, delta: 1 });
    expect(diff.bySeverity.major?.a).toEqual({ findings: 1, matched: 1, precisionProxy: 1 });
    expect(diff.cases[0]!.newlyFound.map((row) => row.id)).toEqual(["e2"]);
    expect(diff.cases[0]!.newlyMissed.map((row) => row.id)).toEqual(["e1"]);
    expect(diff.cases[1]!.newlyFound.map((row) => row.id)).toEqual(["e1"]);
    // Failed in A: no newly found, the statuses say why.
    expect(diff.cases[2]).toMatchObject({ statusA: "failed", statusB: "done", newlyFound: [] });
  });

  it("ignores expected findings only one run scored", () => {
    const a = run("a", [caseResult("1", [exp("e1", "a.ts", 10)], [])]);
    const b = run("b", [
      caseResult("1", [exp("e1", "a.ts", 10), exp("e2", "a.ts", 90)], [{ path: "a.ts", line: 90 }]),
    ]);
    expect(compareSlackBenchmarkRuns(a, b).cases[0]!.newlyFound).toEqual([]);
  });
});

describe("override", () => {
  const [reviewer] = parseSlackReviewers([
    { id: "r1", channelId: "C1", prompt: "Old", model: "m1", providerId: "p1" },
  ]);

  it("keeps only known keys", () => {
    expect(parseSlackBenchmarkOverride({ prompt: "New", channelId: "C2", junk: 1 })).toEqual({
      prompt: "New",
    });
    expect(parseSlackBenchmarkOverride({ channelId: "C2" })).toBeUndefined();
    expect(parseSlackBenchmarkOverride("x")).toBeUndefined();
  });

  it("applies through the settings parser and keeps the id", () => {
    const next = applySlackBenchmarkOverride(reviewer!, {
      prompt: "New",
      minSeverity: "bogus" as never,
      maxComments: 9999,
      model: "",
    });
    expect(next.id).toBe("r1");
    expect(next.prompt).toBe("New");
    expect(next.minSeverity).toBe("minor");
    expect(next.maxComments).toBeLessThan(9999);
    expect(next.model).toBeUndefined();
    expect(next.providerId).toBe("p1");
    expect(next.channelId).toBe("C1");
    expect(applySlackBenchmarkOverride(reviewer!, undefined)).toBe(reviewer);
  });

  it("re-parsing saved settings changes nothing", () => {
    expect(applySlackBenchmarkOverride(reviewer!, { prompt: reviewer!.prompt })).toEqual(reviewer);
  });
});

describe("input parsing", () => {
  it("numbers expected findings and keeps given ids", () => {
    const parsed = parseSlackBenchmarkExpectedList([
      { path: "a.ts", line: 3, note: "x" },
      { id: "e1", path: "./b.ts", note: "y", source: "later-fix" },
      { path: "c.ts", line: 9, startLine: 4 },
    ]);
    expect(parsed).toEqual([
      { id: "e2", path: "a.ts", line: 3, note: "x", source: "manual" },
      { id: "e1", path: "b.ts", note: "y", source: "later-fix" },
      { id: "e3", path: "c.ts", line: 9, startLine: 4, note: "", source: "manual" },
    ]);
  });

  it("rejects bad lines and ranges", () => {
    expect(parseSlackBenchmarkExpectedList([{ path: "a.ts", line: 0 }])).toMatch(/line/);
    expect(parseSlackBenchmarkExpectedList([{ path: "a.ts", line: 3, startLine: 5 }])).toMatch(
      /startLine/,
    );
    expect(parseSlackBenchmarkExpectedList([{ line: 3 }])).toMatch(/path/);
    expect(parseSlackBenchmarkExpectedList({})).toMatch(/array/);
  });

  it("next id and tolerance", () => {
    expect(nextSlackBenchmarkExpectedId([{ id: "e2" }, { id: "x" }, { id: "e7" }])).toBe("e8");
    expect(parseSlackBenchmarkTolerance("3")).toBe(3);
    expect(parseSlackBenchmarkTolerance(500)).toBe(50);
    expect(parseSlackBenchmarkTolerance(undefined)).toBe(5);
  });

  it("reads optional startLine / category from findings", () => {
    expect(
      slackBenchmarkFinding({
        path: "a.ts",
        line: 9,
        severity: "major",
        body: "b",
        start_line: 4,
        category: "security",
      }),
    ).toEqual({
      path: "a.ts",
      line: 9,
      startLine: 4,
      severity: "major",
      body: "b",
      category: "security",
    });
    expect(slackBenchmarkFinding({ path: "a.ts", line: 9, startLine: 12 })).toEqual({
      path: "a.ts",
      line: 9,
    });
  });
});

describe("build from history", () => {
  const commits: PullCommit[] = [
    { sha: "c1", message: "Add B", createdAt: "2026-11-01T10:00:00Z", parents: ["base0"] },
    { sha: "c2", message: "More B", createdAt: "2026-11-01T11:00:00Z", parents: ["c1"] },
    {
      sha: "c3",
      message: "Address review comments",
      createdAt: "2026-11-02T10:00:00Z",
      parents: ["c2"],
    },
    {
      sha: "c4",
      message: "Merge branch 'main' into feat",
      createdAt: "2026-11-02T11:00:00Z",
      parents: ["c3", "m1"],
    },
  ];
  const comment = (extra: Partial<PullComment>): PullComment => ({
    id: String(Math.random()),
    body: "This leaks the token",
    author: "bob",
    path: "src/a.ts",
    line: 99,
    createdAt: "2026-11-01T12:00:00Z",
    ...extra,
  });

  it("recognizes bots and fix commits", () => {
    expect(isSlackBenchmarkBot("dependabot[bot]")).toBe(true);
    expect(isSlackBenchmarkBot("locus-bot")).toBe(true);
    expect(isSlackBenchmarkBot("github-actions")).toBe(true);
    expect(isSlackBenchmarkBot("abbot")).toBe(false);
    expect(isSlackBenchmarkBot(undefined)).toBe(true);
    expect(isSlackBenchmarkFixCommit({ message: "Fix null check" })).toBe(true);
    expect(isSlackBenchmarkFixCommit({ message: "address review feedback" })).toBe(true);
    expect(isSlackBenchmarkFixCommit({ message: "nits" })).toBe(true);
    expect(isSlackBenchmarkFixCommit({ message: "Add prefix support" })).toBe(false);
    expect(isSlackBenchmarkFixCommit({ message: "Merge fix branch" })).toBe(false);
    expect(isSlackBenchmarkFixCommit({ message: "fix", parents: ["a", "b"] })).toBe(false);
  });

  it("picks the commit of the first human comment, by commit id", () => {
    const pick = pickSlackBenchmarkHead(
      {
        author: "alice",
        commits,
        comments: [
          comment({ commitId: "c2", originalLine: 12, createdAt: "2026-11-01T12:00:00Z" }),
          comment({ commitId: "c2", author: "carol", path: "src/b.ts", originalLine: 3 }),
          comment({ commitId: "c3", author: "carol", createdAt: "2026-11-02T12:00:00Z" }),
          comment({ author: "alice", body: "I'll fix it" }),
          comment({ author: "renovate[bot]" }),
          comment({ author: "locus", body: "**#1 · major**: B is wrong" }),
          comment({ author: "bob", side: "LEFT", createdAt: "2026-11-01T00:00:00Z" }),
          comment({ path: undefined, line: undefined, body: "LGTM overall" }),
        ],
      },
      ["locus"],
    );
    if (typeof pick === "string") throw new Error(pick);
    expect(pick.headSha).toBe("c2");
    expect(pick.baseSha).toBe("base0");
    expect(pick.comments.map((row) => row.author)).toEqual(["bob", "carol"]);
    expect(pick.later.map((row) => [row.commit.sha, row.parent])).toEqual([
      ["c3", "c2"],
      ["c4", "c3"],
    ]);
  });

  it("falls back to commit dates without commit ids", () => {
    const pick = pickSlackBenchmarkHead({
      commits,
      comments: [
        comment({ createdAt: "2026-11-01T10:30:00Z" }),
        comment({ createdAt: "2026-11-01T10:40:00Z", line: 5 }),
        comment({ createdAt: "2026-11-01T11:30:00Z", line: 7 }),
      ],
    });
    if (typeof pick === "string") throw new Error(pick);
    expect(pick.headSha).toBe("c1");
    expect(pick.comments.map((row) => row.line)).toEqual([99, 5]);
  });

  it("explains when there is nothing to build from", () => {
    expect(pickSlackBenchmarkHead({ commits, comments: [comment({ author: "x[bot]" })] })).toBe(
      "no human inline review comments",
    );
  });

  it("turns comments and later fixes into expected findings", () => {
    const expected = slackBenchmarkExpectedFromHistory({
      comments: [
        comment({ originalLine: 12, originalStartLine: 10, commitId: "c2" }),
        comment({ originalLine: 12, author: "carol", body: "+1" }),
        comment({ path: "src/b.ts", originalLine: 3, author: "carol", body: "Rename" }),
      ],
      later: [
        {
          sha: "c3aaaaaaaa",
          message: "Address review comments\n\nlong body",
          hunks: [
            { path: "src/a.ts", start: 14, end: 15 },
            { path: "src/a.ts", start: 60, end: 62 },
            { path: "src/a.ts", start: 61, end: 61 },
            { path: "docs/new.md", start: 1, end: 1 },
          ],
        },
        {
          sha: "c9bbbbbbbb",
          message: "Add feature flag",
          hunks: [{ path: "src/a.ts", start: 90, end: 90 }],
        },
      ],
      reviewedPaths: new Set(["src/a.ts", "src/b.ts"]),
    });
    expect(expected).toEqual([
      {
        id: "e1",
        path: "src/a.ts",
        line: 12,
        startLine: 10,
        note: "This leaks the token\ncarol: +1",
        source: "human-comment",
        author: "bob",
        fixedBy: "c3aaaaa",
      },
      {
        id: "e2",
        path: "src/b.ts",
        line: 3,
        note: "Rename",
        source: "human-comment",
        author: "carol",
      },
      {
        id: "e3",
        path: "src/a.ts",
        line: 62,
        startLine: 60,
        note: 'Changed later by c3aaaaa: "Address review comments"',
        source: "later-fix",
      },
    ]);
  });

  it("reads changed old-side ranges from a patch", () => {
    const patch = [
      "@@ -10,6 +10,7 @@ fn",
      " a",
      "-b",
      "+B",
      " c",
      " d",
      "+e",
      " f",
      "@@ -40,3 +41,2 @@",
      " x",
      "-y",
      " z",
      "\\ No newline at end of file",
    ].join("\n");
    expect(slackPatchOldRanges(patch)).toEqual([
      { start: 11, end: 13 },
      { start: 41, end: 41 },
    ]);
    expect(slackPatchOldRanges(undefined)).toEqual([]);
  });
});
