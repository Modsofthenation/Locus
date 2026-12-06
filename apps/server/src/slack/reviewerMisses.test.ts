import { describe, expect, it } from "vitest";
import { parsePullUrl, slackReviewPullKey, type PullComment } from "@locus/shared";
import { learnMissesFromPull } from "./reviewerMisses.js";
import type { ReviewerState } from "./reviewerState.js";

const pr = parsePullUrl("https://github.com/acme/api/pull/7")!;
const now = Date.parse("2026-11-05T00:00:00Z");

function state(): ReviewerState {
  return {
    channelId: "C1",
    reviewed: {
      [slackReviewPullKey(pr)]: {
        sha: "abc",
        reviewedSha: "abc",
        at: "2026-11-01T00:00:00.000Z",
        outcome: "commented",
        findings: [{ path: "src/auth.ts", line: 10, severity: "major", body: "x" }],
      },
    },
  };
}

function comment(over: Partial<PullComment>): PullComment {
  return {
    id: "1",
    body: "This loop never ends when the list is empty; guard it.",
    author: "carol",
    path: "src/list.ts",
    line: 5,
    createdAt: "2026-11-02T00:00:00Z",
    ...over,
  };
}

describe("learnMissesFromPull", () => {
  it("remembers unmatched human comments per repo, counts them, and reads each comment once", () => {
    const rs = state();
    const pull = {
      author: "alice",
      comments: [comment({}), comment({ id: "2", path: "src/auth.ts", line: 12 })],
    };
    const first = learnMissesFromPull(rs, { learnFromMisses: true }, pr, pull, { now });
    expect(first).toEqual({ added: 1, changed: true });
    expect(Object.values(rs.repoMisses ?? {})[0]).toEqual([
      expect.objectContaining({ path: "src/list.ts", line: 5, author: "carol", pr: "acme/api#7" }),
    ]);
    expect(rs.stats?.[0]?.missed).toBe(1);
    // Same comments again: nothing new, nothing changed.
    expect(learnMissesFromPull(rs, { learnFromMisses: true }, pr, pull, { now })).toEqual({
      added: 0,
      changed: false,
    });
  });

  it("does nothing when off, or before a review ran to the end", () => {
    const rs = state();
    const pull = { comments: [comment({})] };
    expect(learnMissesFromPull(rs, { learnFromMisses: false }, pr, pull, { now }).changed).toBe(
      false,
    );
    delete Object.values(rs.reviewed)[0]!.reviewedSha;
    expect(learnMissesFromPull(rs, { learnFromMisses: true }, pr, pull, { now }).changed).toBe(
      false,
    );
    expect(rs.repoMisses).toBeUndefined();
  });

  it("leaves out the reviewer's own account", () => {
    const rs = state();
    const out = learnMissesFromPull(
      rs,
      { learnFromMisses: true },
      pr,
      { comments: [comment({ author: "LocusBot" })] },
      { now, self: "locusbot" },
    );
    expect(out).toEqual({ added: 0, changed: true });
  });
});
