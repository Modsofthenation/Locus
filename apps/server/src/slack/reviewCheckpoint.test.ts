import { describe, expect, it } from "vitest";
import { parseSlackReviewer, slackReviewPullKey, type ParsedPullUrl } from "@locus/shared";
import {
  REVIEW_CHECKPOINT_MAX_AGE_MS,
  REVIEW_CHECKPOINT_MAX_PRS,
  clearReviewCheckpoint,
  loadReviewCheckpoint,
  reviewCheckpointKey,
  saveReviewCheckpointReply,
} from "./reviewCheckpoint.js";
import { reviewerStateFor, type StateFile } from "./reviewerState.js";

const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
const pr = (number: number) =>
  ({
    host: "github.com",
    owner: "acme",
    repo: "api",
    number,
    repoUrl: "https://github.com/acme/api",
  }) as ParsedPullUrl;

function ctx() {
  const state = { reviewers: {} } as unknown as StateFile;
  const c = {
    clock: 1_000_000,
    saves: 0,
    state,
    loadState: async () => state,
    saveState: async () => {
      c.saves += 1;
    },
    now: () => c.clock,
  };
  return c;
}

const input = {
  system: "s",
  user: "u",
  providerId: "p",
  model: "m",
  checkout: false,
};

describe("review checkpoints", () => {
  it("keys on the prompt, provider, model and clone", () => {
    const key = reviewCheckpointKey(input);
    expect(reviewCheckpointKey({ ...input })).toBe(key);
    for (const changed of [
      { user: "u2" },
      { system: "s2" },
      { providerId: "p2" },
      { model: "m2" },
      { checkout: true },
    ]) {
      expect(reviewCheckpointKey({ ...input, ...changed })).not.toBe(key);
    }
    // The untrusted-data fence nonce changes every run; what is inside the fence still counts.
    const fenced = (nonce: string, body: string) =>
      `x\n<untrusted-data kind="pr-text" source="diff" ${nonce}>\n${body}\n</untrusted-data ${nonce}>`;
    const a = "a".repeat(24);
    const b = "0123456789abcdef01234567";
    expect(reviewCheckpointKey({ ...input, user: fenced(a, "+x") })).toBe(
      reviewCheckpointKey({ ...input, user: fenced(b, "+x") }),
    );
    expect(reviewCheckpointKey({ ...input, user: fenced(a, "+x") })).not.toBe(
      reviewCheckpointKey({ ...input, user: fenced(a, "+y") }),
    );
  });

  it("returns saved replies only for the same head SHA and within a day", async () => {
    const c = ctx();
    await saveReviewCheckpointReply(c, reviewer, pr(7), "sha1", "k1", { text: "t1", lookups: 2 });
    await saveReviewCheckpointReply(c, reviewer, pr(7), "sha1", "k2", { text: "t2", lookups: 0 });
    expect(c.saves).toBe(2);
    expect(await loadReviewCheckpoint(c, reviewer, pr(7), "sha1")).toEqual({
      k1: { text: "t1", lookups: 2 },
      k2: { text: "t2", lookups: 0 },
    });
    expect(await loadReviewCheckpoint(c, reviewer, pr(7), "sha2")).toEqual({});
    expect(await loadReviewCheckpoint(c, reviewer, pr(8), "sha1")).toEqual({});

    // A new head replaces the old replies.
    await saveReviewCheckpointReply(c, reviewer, pr(7), "sha2", "k3", { text: "t3", lookups: 0 });
    expect(Object.keys(await loadReviewCheckpoint(c, reviewer, pr(7), "sha2"))).toEqual(["k3"]);

    c.clock += REVIEW_CHECKPOINT_MAX_AGE_MS + 1;
    expect(await loadReviewCheckpoint(c, reviewer, pr(7), "sha2")).toEqual({});
  });

  it("keeps the newest PRs and clears one when its review finishes", async () => {
    const c = ctx();
    for (let n = 1; n <= REVIEW_CHECKPOINT_MAX_PRS + 2; n++) {
      c.clock += 1;
      await saveReviewCheckpointReply(c, reviewer, pr(n), "sha", "k", { text: "t", lookups: 0 });
    }
    const rs = reviewerStateFor(c.state, reviewer);
    const keys = Object.keys(rs.checkpoints!);
    expect(keys).toHaveLength(REVIEW_CHECKPOINT_MAX_PRS);
    expect(keys).not.toContain(slackReviewPullKey(pr(1)));
    expect(clearReviewCheckpoint(rs, pr(REVIEW_CHECKPOINT_MAX_PRS + 2))).toBe(true);
    expect(clearReviewCheckpoint(rs, pr(REVIEW_CHECKPOINT_MAX_PRS + 2))).toBe(false);
    expect(await loadReviewCheckpoint(c, reviewer, pr(3), "sha")).toEqual({
      k: { text: "t", lookups: 0 },
    });
  });
});
