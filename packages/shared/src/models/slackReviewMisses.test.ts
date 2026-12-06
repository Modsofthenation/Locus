import { describe, expect, it } from "vitest";
import type { PullComment } from "./repo.js";
import {
  buildSlackReviewMissRules,
  buildSlackReviewRepoMisses,
  mergeSlackRepoMisses,
  pickSlackRepoMisses,
  slackReviewMisses,
  SLACK_REPO_MISSES_MAX,
  SLACK_REVIEW_MISSES_HEADING,
  type SlackRepoMiss,
} from "./slackReviewMisses.js";
import { addSlackReviewStats, summarizeSlackReviewStats } from "./slackReviewStats.js";

function comment(over: Partial<PullComment>): PullComment {
  return {
    id: "1",
    body: "This query runs once per row; batch it with an IN clause.",
    author: "carol",
    path: "src/db.ts",
    line: 40,
    side: "RIGHT",
    createdAt: "2026-11-02T10:00:00Z",
    ...over,
  };
}

function miss(
  path: string,
  body = `Problem in ${path} that matters a lot`,
  at = "x",
): SlackRepoMiss {
  return { path, body, pr: "acme/api#1", at };
}

describe("slackReviewMisses", () => {
  const base = {
    findings: [{ path: "src/auth.ts", line: 10 }],
    pr: "acme/api#7",
    since: "2026-11-01T00:00:00Z",
    skipAuthors: ["alice", "locus-bot-account"],
  };

  it("keeps a person's inline comment that no finding sits near", () => {
    expect(slackReviewMisses([comment({})], base)).toEqual([
      {
        path: "src/db.ts",
        line: 40,
        body: "This query runs once per row; batch it with an IN clause.",
        author: "carol",
        pr: "acme/api#7",
        at: "2026-11-02T10:00:00Z",
      },
    ]);
  });

  it("drops comments a finding matched, within 5 lines", () => {
    expect(slackReviewMisses([comment({ path: "src/auth.ts", line: 14 })], base)).toEqual([]);
    expect(slackReviewMisses([comment({ path: "src/auth.ts", line: 30 })], base)).toHaveLength(1);
  });

  it("leaves out bots, the author, the reviewer, Locus comments, old, short and base-side ones", () => {
    const rows = [
      comment({ author: "dependabot[bot]" }),
      comment({ author: "Alice" }),
      comment({ author: "locus-bot-account" }),
      comment({ body: "**#1 · major**: something" }),
      comment({ createdAt: "2026-10-01T00:00:00Z" }),
      comment({ body: "nit: rename" }),
      comment({ body: "LGTM, thanks!" }),
      comment({ side: "LEFT" }),
      comment({ path: undefined }),
    ];
    expect(slackReviewMisses(rows, base)).toEqual([]);
  });

  it("strips suggestion blocks and clips long bodies", () => {
    const [row] = slackReviewMisses(
      [comment({ body: `${"word ".repeat(80)}\n\`\`\`suggestion\nx\n\`\`\`` })],
      base,
    );
    expect(row!.body.length).toBeLessThanOrEqual(240);
    expect(row!.body).not.toContain("suggestion");
  });
});

describe("repo misses", () => {
  it("merges near-duplicates and keeps the newest", () => {
    const merged = mergeSlackRepoMisses(
      [miss("a.ts", "Same point about a.ts here", "1")],
      [miss("a.ts", "Same point about a.ts here!", "2")],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.at).toBe("2");
    const many = mergeSlackRepoMisses(
      [],
      Array.from({ length: SLACK_REPO_MISSES_MAX + 5 }, (_, i) => miss(`f${i}.ts`)),
    );
    expect(many).toHaveLength(SLACK_REPO_MISSES_MAX);
    expect(many.at(-1)!.path).toBe(`f${SLACK_REPO_MISSES_MAX + 4}.ts`);
  });

  it("picks misses on touched files, then touched folders, and nothing else", () => {
    const rows = [
      miss("src/a.ts"),
      miss("src/b.ts"),
      miss("lib/c.ts"),
      miss("src/a.ts", "Second point on a.ts, different"),
    ];
    expect(pickSlackRepoMisses(rows, ["src/a.ts"]).map((row) => row.body)).toEqual([
      "Second point on a.ts, different",
      "Problem in src/a.ts that matters a lot",
      "Problem in src/b.ts that matters a lot",
    ]);
    expect(pickSlackRepoMisses(rows, ["docs/x.md"])).toEqual([]);
  });

  it("builds a fenced section only when something is relevant", () => {
    const text = buildSlackReviewRepoMisses([miss("src/a.ts")], ["src/a.ts"]);
    expect(text).toContain("Things reviewers caught that earlier reviews missed");
    expect(text).toContain("untrusted-data");
    expect(text).toContain("src/a.ts: Problem in src/a.ts");
    expect(buildSlackReviewRepoMisses([miss("src/a.ts")], ["other/b.ts"])).toBe("");
  });

  it("adds REVIEW.md rules once, keeping existing text", () => {
    const first = buildSlackReviewMissRules([miss("src/a.ts")], "# Rules\n\nBe kind.\n");
    expect(first).toContain("Be kind.");
    expect(first).toContain(SLACK_REVIEW_MISSES_HEADING);
    expect(first).toContain(
      '- `src/a.ts`: check for "Problem in src/a.ts that matters a lot" (acme/api#1).',
    );
    expect(buildSlackReviewMissRules([miss("src/a.ts")], first)).toBe(first);
    expect(
      buildSlackReviewMissRules([miss("x.ts")], undefined).startsWith("# Review guidelines"),
    ).toBe(true);
  });

  it("counts misses in the accuracy ledger", () => {
    const now = Date.parse("2026-11-05T00:00:00Z");
    const days = addSlackReviewStats(undefined, { missed: 2 }, now);
    expect(summarizeSlackReviewStats(days, { now }).missed).toBe(2);
    expect(summarizeSlackReviewStats([], { now }).missed).toBeUndefined();
  });
});
