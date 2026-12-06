import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "@locus/shared";
import { gateReviewJob } from "./reviewJobGates.js";

const pr = {
  owner: "acme",
  repo: "app",
  number: 1,
  host: "github.com",
  repoUrl: "https://github.com/acme/app.git",
};
const job = { dryRun: false, force: false, retry: false, rereview: false, fullRereview: false };
const pull = {
  state: "open",
  draft: false,
  baseRef: "main",
  headSha: "abc1234deadbeef",
  title: "Fix login",
  labels: [] as string[],
};

function reviewer(over: Record<string, unknown> = {}) {
  return parseSlackReviewer({ channelId: "C1", ...over })!;
}

describe("gateReviewJob", () => {
  it("silently skips a repo outside the allowlist before reading the PR", () => {
    expect(
      gateReviewJob({
        reviewer: reviewer({ repos: ["acme/other"] }),
        pr,
        job,
      }),
    ).toEqual({
      action: "silent-skip",
      reason: "acme/app is not in this reviewer's repo list",
    });
  });

  it("continues when the PR has not been fetched yet", () => {
    expect(gateReviewJob({ reviewer: reviewer(), pr, job })).toEqual({ action: "continue" });
  });

  it("skips a closed PR", () => {
    expect(
      gateReviewJob({
        reviewer: reviewer(),
        pr,
        job,
        pull: { ...pull, state: "closed" },
      }),
    ).toMatchObject({ action: "skip", reason: "it is closed", sha: pull.headSha });
  });

  it("skips a draft unless force or dry-run is on", () => {
    expect(
      gateReviewJob({
        reviewer: reviewer({ skipDrafts: true }),
        pr,
        job,
        pull: { ...pull, draft: true },
      }),
    ).toMatchObject({ action: "skip", reason: "it is a draft", overridable: true });
    expect(
      gateReviewJob({
        reviewer: reviewer({ skipDrafts: true }),
        pr,
        job: { ...job, force: true },
        pull: { ...pull, draft: true },
      }),
    ).toEqual({ action: "continue" });
  });

  it("skips an opt-out title marker", () => {
    expect(
      gateReviewJob({
        reviewer: reviewer(),
        pr,
        job,
        pull: { ...pull, title: "[skip review] experiments" },
      }),
    ).toMatchObject({
      action: "skip",
      reason: "its title says [skip review]",
      overridable: true,
    });
  });

  it("skips the same SHA unless this is a full re-review", () => {
    expect(
      gateReviewJob({
        reviewer: reviewer(),
        pr,
        job,
        pull,
        lastReviewed: pull.headSha,
      }),
    ).toMatchObject({ action: "skip", sha: pull.headSha, overridable: true });
    expect(
      gateReviewJob({
        reviewer: reviewer(),
        pr,
        job: { ...job, fullRereview: true },
        pull,
        lastReviewed: pull.headSha,
      }),
    ).toEqual({ action: "continue" });
  });

  it("reviews a merged PR for a benchmark replay at a pinned commit", () => {
    const merged = { ...pull, state: "merged" };
    expect(
      gateReviewJob({ reviewer: reviewer(), pr, job: { ...job, dryRun: true }, pull: merged }),
    ).toMatchObject({
      action: "skip",
      reason: "it is merged",
    });
    expect(
      gateReviewJob({
        reviewer: reviewer(),
        pr,
        job: { ...job, dryRun: true, pin: { baseSha: "aaaaaaa", headSha: "bbbbbbb" } },
        pull: merged,
      }),
    ).toEqual({ action: "continue" });
  });
});
