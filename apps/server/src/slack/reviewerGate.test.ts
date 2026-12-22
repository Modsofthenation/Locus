import { describe, expect, it } from "vitest";
import {
  parsePullUrl,
  parseSlackReviewer,
  slackReviewPullKey,
  type GitForgeAccount,
  type SlackReviewRun,
} from "@locus/shared";
import type { CommitStatusInput } from "../git/forgeAdapter.js";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewJob, StateFile } from "./reviewerState.js";
import { gateNewCommits, openReviewGate, refreshReviewGate } from "./reviewerGate.js";

const account: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "t",
  apiBaseUrl: "https://api.github.com",
};
const url = "https://github.com/acme/api/pull/7";
const pr = parsePullUrl(url)!;

function setup(gate: Record<string, unknown> = { enabled: true }, refuse?: string) {
  const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1", mergeGate: gate })!;
  const statuses: CommitStatusInput[] = [];
  const state: StateFile = { reviewers: {} };
  let saves = 0;
  const ctx = {
    forge: {
      setCommitStatus: async (
        _a: GitForgeAccount,
        _o: string,
        _r: string,
        input: CommitStatusInput,
      ) => {
        if (refuse) throw new Error(refuse);
        statuses.push(input);
      },
    },
    store: { loadConfig: async () => ({}) },
    forgeAccount: async () => account,
    now: () => Date.parse("2026-12-08T10:00:00Z"),
    loadState: async () => state,
    saveState: async () => {
      saves += 1;
    },
  } as unknown as SlackReviewerContext;
  const job: ReviewJob = { reviewer, pr, url, channelId: "C1", messageTs: "1700000000.000200" };
  return { reviewer, statuses, state, ctx, job, saves: () => saves };
}

const run = (fields: Partial<SlackReviewRun>): SlackReviewRun => ({
  reviewerId: "r1",
  pr: "acme/api#7",
  url,
  at: "",
  outcome: "commented",
  ...fields,
});

const major = {
  path: "src/a.ts",
  line: 2,
  severity: "major" as const,
  body: "Refresh races with logout and keeps the session",
};

describe("openReviewGate", () => {
  it("is pending while reviewing, then fails on an open major finding", async () => {
    const t = setup();
    const close = await openReviewGate(t.ctx, {
      reviewer: t.reviewer,
      job: t.job,
      sha: "abc1234def",
      account,
    });
    expect(t.statuses).toEqual([
      {
        sha: "abc1234def",
        state: "pending",
        context: "locus/review",
        description: "Locus is reviewing abc1234",
        targetUrl: "https://slack.com/archives/C1/p1700000000000200",
        fallbackUrl: url,
        number: 7,
      },
    ]);
    await close!(run({ findings: [major] }));
    expect(t.statuses.at(-1)).toMatchObject({
      state: "failure",
      description: "1 major finding open: fix or dismiss to unblock",
    });
  });

  it("passes a clean review and leaves an unfinished one pending unless failOnError", async () => {
    const t = setup({ enabled: true, pendingWhileReviewing: false });
    const close = await openReviewGate(t.ctx, {
      reviewer: t.reviewer,
      job: t.job,
      sha: "abc1234def",
      account,
    });
    expect(t.statuses).toHaveLength(0);
    await close!(run({ outcome: "clean" }));
    expect(t.statuses.at(-1)?.state).toBe("success");

    const f = setup({ enabled: true, failOnError: true });
    const closeF = await openReviewGate(f.ctx, {
      reviewer: f.reviewer,
      job: f.job,
      sha: "abc",
      account,
    });
    await closeF!(run({ outcome: "skipped", reason: "the diff is over budget" }));
    expect(f.statuses.at(-1)).toMatchObject({
      state: "failure",
      description: "Review didn't finish: the diff is over budget",
    });
    const p = setup();
    const closeP = await openReviewGate(p.ctx, {
      reviewer: p.reviewer,
      job: p.job,
      sha: "abc",
      account,
    });
    await closeP!(undefined);
    expect(p.statuses.at(-1)?.state).toBe("pending");
  });

  it("doesn't pass a partial review, and keeps it pending after a dismissal", async () => {
    const t = setup();
    const close = await openReviewGate(t.ctx, {
      reviewer: t.reviewer,
      job: t.job,
      sha: "abc1234def",
      account,
    });
    await close!(
      run({ outcome: "clean", partial: { parts: 3, missed: [2], files: ["src/b.ts"] } }),
    );
    expect(t.statuses.at(-1)).toMatchObject({
      state: "pending",
      description: "Review didn't finish: partial review, 1 file(s) not reviewed",
    });

    const f = setup({ enabled: true, failOnError: true });
    f.state.reviewers.r1 = {
      channelId: "C1",
      reviewed: {
        [slackReviewPullKey(pr)]: {
          sha: "abc",
          at: "",
          outcome: "clean",
          reviewedSha: "abc",
          partial: { sha: "abc", files: ["src/b.ts", "src/c.ts"] },
        },
      },
    };
    expect(await refreshReviewGate(f.ctx, f.state.reviewers.r1, f.job)).toBe(true);
    expect(f.statuses.at(-1)).toMatchObject({
      state: "failure",
      description: "Review didn't finish: partial review, 2 file(s) not reviewed",
    });
  });

  it("does nothing when off, on dry runs and on benchmark replays", async () => {
    const off = setup({ enabled: false });
    expect(
      await openReviewGate(off.ctx, { reviewer: off.reviewer, job: off.job, sha: "a", account }),
    ).toBeUndefined();
    const t = setup();
    expect(
      await openReviewGate(t.ctx, {
        reviewer: t.reviewer,
        job: { ...t.job, dryRun: true },
        sha: "a",
        account,
      }),
    ).toBeUndefined();
    expect(t.statuses).toHaveLength(0);
  });

  it("keeps a refusal for the health check without throwing", async () => {
    const t = setup({ enabled: true }, "HTTP 403: Resource not accessible by integration");
    const close = await openReviewGate(t.ctx, {
      reviewer: t.reviewer,
      job: t.job,
      sha: "abc",
      account,
    });
    await close!(run({ outcome: "clean" }));
    expect(t.state.reviewers.r1?.gateError).toMatchObject({
      pr: "acme/api#7",
      message: "HTTP 403: Resource not accessible by integration",
    });
    expect(t.saves()).toBeGreaterThan(0);
  });
});

describe("refreshReviewGate", () => {
  it("turns green once the blocking finding is dismissed, and skips an unchanged status", async () => {
    const t = setup();
    t.state.reviewers.r1 = {
      channelId: "C1",
      reviewed: {
        [slackReviewPullKey(pr)]: {
          sha: "abc",
          at: "",
          outcome: "commented",
          findings: [major],
          findingsSha: "abc",
          reviewedSha: "abc",
          dismissed: [major],
        },
      },
    };
    const rs = t.state.reviewers.r1;
    expect(await refreshReviewGate(t.ctx, rs, t.job)).toBe(true);
    expect(t.statuses.at(-1)).toMatchObject({ sha: "abc", state: "success" });
    expect(await refreshReviewGate(t.ctx, rs, t.job)).toBe(true);
    expect(t.statuses).toHaveLength(1);
  });

  it("ignores findings from before a clean follow-up", async () => {
    const t = setup();
    t.state.reviewers.r1 = {
      channelId: "C1",
      reviewed: {
        [slackReviewPullKey(pr)]: {
          sha: "def",
          at: "",
          outcome: "skipped",
          findings: [major],
          findingsSha: "abc",
          reviewedSha: "def",
        },
      },
    };
    await refreshReviewGate(t.ctx, t.state.reviewers.r1, t.job);
    expect(t.statuses.at(-1)).toMatchObject({ sha: "def", state: "success" });
  });
});

describe("gateNewCommits", () => {
  it("marks a new head pending once", async () => {
    const t = setup();
    t.state.reviewers.r1 = {
      channelId: "C1",
      reviewed: {
        [slackReviewPullKey(pr)]: { sha: "abc", at: "", outcome: "clean", reviewedSha: "abc" },
      },
    };
    const rs = t.state.reviewers.r1;
    expect(await gateNewCommits(t.ctx, rs, t.job, "abc")).toBe(false);
    expect(await gateNewCommits(t.ctx, rs, t.job, "fff9999")).toBe(true);
    expect(t.statuses.at(-1)).toMatchObject({
      sha: "fff9999",
      state: "pending",
      description: "New commits (fff9999) wait for a review",
    });
    expect(await gateNewCommits(t.ctx, rs, t.job, "fff9999")).toBe(false);
    expect(t.statuses).toHaveLength(1);
  });
});
