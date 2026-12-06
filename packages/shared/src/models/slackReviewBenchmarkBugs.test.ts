import { describe, expect, it } from "vitest";
import {
  isSlackBenchmarkBugFixCommit,
  isSlackBenchmarkRevertOf,
  slackBenchmarkExpectedFromBugs,
  slackLaterBugHits,
  slackPatchAddedLines,
  slackPatchRemovedLines,
} from "./slackReviewBenchmarkBugs.js";
import { compareSlackBenchmarkRuns, scoreSlackBenchmarkRun } from "./slackReviewBenchmark.js";

const pull = {
  number: 42,
  title: "Add retry to the client",
  mergeCommitSha: "abcdef1234567890",
  commits: ["1111111aaaa", "2222222bbbb"],
};

describe("revert and fix detection", () => {
  it("knows a revert by title, PR number, or reverted commit", () => {
    expect(
      isSlackBenchmarkRevertOf({ message: 'Revert "Add retry to the client (#42)"' }, pull),
    ).toBe(true);
    expect(
      isSlackBenchmarkRevertOf({ message: 'Revert "add retry to the client" (#50)' }, pull),
    ).toBe(true);
    expect(isSlackBenchmarkRevertOf({ message: 'Revert "Something else (#42)"' }, pull)).toBe(true);
    expect(
      isSlackBenchmarkRevertOf({ message: "Undo it\n\nThis reverts commit abcdef1." }, pull),
    ).toBe(true);
    expect(
      isSlackBenchmarkRevertOf({ message: "x\n\nThis reverts commit 2222222bbbb." }, pull),
    ).toBe(true);
    expect(isSlackBenchmarkRevertOf({ message: 'Revert "Add retry to the server"' }, pull)).toBe(
      false,
    );
    expect(isSlackBenchmarkRevertOf({ message: "x\n\nThis reverts commit 9999999." }, pull)).toBe(
      false,
    );
    expect(isSlackBenchmarkRevertOf({ message: 'Revert "Fix #420"' }, pull)).toBe(false);
  });

  it("knows a fix commit, but not merges, reverts or words that only contain the stems", () => {
    expect(isSlackBenchmarkBugFixCommit({ message: "Fix retry loop" })).toBe(true);
    expect(isSlackBenchmarkBugFixCommit({ message: "hotfix: timeout" })).toBe(true);
    expect(isSlackBenchmarkBugFixCommit({ message: "Handle regression in parser" })).toBe(true);
    expect(isSlackBenchmarkBugFixCommit({ message: "bugfix for #12" })).toBe(true);
    expect(isSlackBenchmarkBugFixCommit({ message: "Add debug logging" })).toBe(false);
    expect(isSlackBenchmarkBugFixCommit({ message: "prefix the names" })).toBe(false);
    expect(isSlackBenchmarkBugFixCommit({ message: "Merge branch 'fix'", parents: ["a"] })).toBe(
      false,
    );
    expect(isSlackBenchmarkBugFixCommit({ message: "Fix x", parents: ["a", "b"] })).toBe(false);
    expect(isSlackBenchmarkBugFixCommit({ message: 'Revert "Fix x"' })).toBe(false);
  });
});

/** The PR adds lines 11–14 of client.ts. */
const prPatch = [
  "@@ -10,2 +10,6 @@",
  " export function call() {",
  "+  for (let i = 0; i < retries; i++) {",
  "+    await send(request);",
  "+  }",
  "+  return done;",
  " }",
].join("\n");

describe("lines a fix touched", () => {
  it("reads added and removed lines with their numbers", () => {
    expect(slackPatchAddedLines(prPatch).map((row) => row.line)).toEqual([11, 12, 13, 14]);
    expect(slackPatchRemovedLines("@@ -5,2 +5,1 @@\n-gone\n kept")).toEqual([
      { line: 5, text: "gone" },
    ]);
  });

  it("matches a removed line by its text even when line numbers drifted", () => {
    // 20 lines landed above the code before the fix: its old-side numbers are 31–33.
    const fix = [
      "@@ -30,4 +30,4 @@",
      " export function call() {",
      "-  for (let i = 0; i < retries; i++) {",
      "+  for (let i = 0; i <= retries; i++) {",
      "     await send(request);",
    ].join("\n");
    expect(
      slackLaterBugHits({
        prFiles: [{ path: "src/client.ts", patch: prPatch }],
        fixFiles: [{ path: "src/client.ts", patch: fix }],
      }),
    ).toEqual([
      {
        path: "src/client.ts",
        lines: [{ line: 11, text: "  for (let i = 0; i < retries; i++) {" }],
      },
    ]);
  });

  it("matches a pure addition next to the PR's lines by range, and ignores other files", () => {
    const fix = ["@@ -12,1 +12,2 @@", "     await send(request);", "+    if (!ok) break;"].join(
      "\n",
    );
    const hits = slackLaterBugHits({
      prFiles: [{ path: "src/client.ts", patch: prPatch }],
      fixFiles: [
        { path: "src/client.ts", patch: fix },
        { path: "src/other.ts", patch: "@@ -1,1 +1,1 @@\n-a long removed line\n+b" },
      ],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.lines.map((row) => row.line)).toEqual([11, 12, 13]);
  });
});

describe("later-bug expected findings", () => {
  const hit = {
    sha: "f1xf1xf1x0000",
    message: "Fix off-by-one in retry\n\nbody",
    kind: "fix" as const,
    files: [
      {
        path: "src/client.ts",
        lines: [
          { line: 11, text: "  for (let i = 0; i < retries; i++) {" },
          { line: 14, text: "  return done;" },
        ],
      },
    ],
  };

  it("keeps merged line numbers when the case head is the merged head", () => {
    expect(
      slackBenchmarkExpectedFromBugs({
        hits: [hit],
        reviewedFiles: [{ path: "src/client.ts", patch: prPatch }],
        sameHead: true,
        startId: 2,
      }),
    ).toEqual([
      {
        id: "e3",
        path: "src/client.ts",
        line: 14,
        startLine: 11,
        note: 'Fixed later on the base branch by f1xf1xf: "Fix off-by-one in retry"',
        source: "later-bug",
        fixedBy: "f1xf1xf",
      },
    ]);
  });

  it("maps lines to an earlier reviewed head by text, and drops lines it didn't have", () => {
    // The reviewed head had the loop at line 21 and no `return done;` yet.
    const reviewed = [
      "@@ -20,1 +20,3 @@",
      " export function call() {",
      "+  for (let i = 0; i < retries; i++) {",
      "+  }",
    ].join("\n");
    const rows = slackBenchmarkExpectedFromBugs({
      hits: [hit],
      reviewedFiles: [{ path: "src/client.ts", patch: reviewed }],
      sameHead: false,
    });
    expect(rows.map((row) => [row.id, row.line, row.startLine])).toEqual([["e1", 21, undefined]]);
  });

  it("turns a revert into line-less findings on the files with most added lines", () => {
    const rows = slackBenchmarkExpectedFromBugs({
      hits: [{ sha: "e0e0e0e0e0", message: 'Revert "Add retry to the client"', kind: "revert" }],
      reviewedFiles: [
        { path: "a.ts", patch: "@@ -1,0 +1,1 @@\n+one" },
        { path: "b.ts", patch: prPatch },
        { path: "c.ts", patch: "@@ -1,1 +1,0 @@\n-gone" },
      ],
      sameHead: true,
    });
    expect(rows.map((row) => [row.path, row.line, row.source, row.fixedBy])).toEqual([
      ["b.ts", undefined, "later-bug", "e0e0e0e"],
      ["a.ts", undefined, "later-bug", "e0e0e0e"],
    ]);
    expect(rows[0]!.note).toBe('Reverted later by e0e0e0e: "Revert "Add retry to the client""');
  });

  it("scores later bugs per source and compares their recall", () => {
    const expected = [
      { id: "e1", path: "a.ts", line: 10, note: "", source: "human-comment" as const },
      { id: "e2", path: "a.ts", line: 40, note: "", source: "later-bug" as const },
      { id: "e3", path: "b.ts", note: "", source: "later-bug" as const },
    ];
    const run = (findings: Array<{ path: string; line: number }>) => ({
      id: "x",
      setId: "s",
      reviewerId: "r",
      setName: "s",
      status: "done" as const,
      startedAt: "2026-12-01T00:00:00Z",
      tolerance: 5,
      cases: [
        {
          caseId: "c",
          pr: "a/b#1",
          url: "u",
          headSha: "h",
          expected,
          status: "done" as const,
          findings,
        },
      ],
    });
    const a = run([{ path: "a.ts", line: 10 }]);
    const b = {
      ...run([
        { path: "a.ts", line: 41 },
        { path: "b.ts", line: 3 },
      ]),
      id: "y",
    };
    const score = scoreSlackBenchmarkRun(b);
    expect(score.bySource["later-bug"]).toEqual({ expected: 2, found: 2, recall: 1 });
    expect(score.bugRecall).toBe(1);
    expect(scoreSlackBenchmarkRun(a).bugRecall).toBe(0);
    expect(compareSlackBenchmarkRuns(a, b).metrics.bugRecall).toEqual({ a: 0, b: 1, delta: 1 });
  });
});
