import {
  slackReviewOptOut,
  slackReviewerBaseAllowed,
  slackReviewerRepoAllowed,
  type ParsedPullUrl,
  type SlackReviewer,
} from "@locus/shared";
import type { ReviewJob } from "./reviewerState.js";

export type ReviewJobGatePull = {
  state: string;
  draft?: boolean;
  baseRef: string;
  headSha: string;
  title?: string;
  labels?: string[];
};

export type ReviewJobGate =
  | { action: "silent-skip"; reason: string }
  | { action: "skip"; reason: string; sha?: string; overridable?: boolean }
  | { action: "continue" };

/**
 * Skip / SHA / draft / opt-out / base-branch policy for a Slack review job.
 * Provider lookup and forge reads stay on the reviewer adapter.
 */
export function gateReviewJob(input: {
  reviewer: SlackReviewer;
  pr: ParsedPullUrl;
  job: Pick<ReviewJob, "dryRun" | "force" | "retry" | "rereview" | "fullRereview" | "pin">;
  pull?: ReviewJobGatePull;
  lastReviewed?: string;
}): ReviewJobGate {
  if (!slackReviewerRepoAllowed(input.reviewer, input.pr)) {
    return {
      action: "silent-skip",
      reason: `${input.pr.owner}/${input.pr.repo} is not in this reviewer's repo list`,
    };
  }
  const pull = input.pull;
  if (!pull) return { action: "continue" };
  if (!slackReviewerBaseAllowed(input.reviewer, pull.baseRef)) {
    return {
      action: "silent-skip",
      reason: `it targets \`${pull.baseRef}\`, not one of this reviewer's base branches`,
    };
  }
  // A benchmark replays a PR at an old head; that it has merged since doesn't matter.
  if (pull.state !== "open" && !input.job.pin) {
    return { action: "skip", reason: `it is ${pull.state}`, sha: pull.headSha };
  }
  if (input.reviewer.skipDrafts && pull.draft && !input.job.dryRun && !input.job.force) {
    return { action: "skip", reason: "it is a draft", sha: pull.headSha, overridable: true };
  }
  const optOut =
    input.job.dryRun || input.job.force ? undefined : slackReviewOptOut(input.reviewer, pull);
  if (optOut) return { action: "skip", reason: optOut, overridable: true };
  const last = input.lastReviewed;
  if (
    !input.job.dryRun &&
    !input.job.retry &&
    !input.job.force &&
    !input.job.fullRereview &&
    last
  ) {
    if (last === pull.headSha && input.job.rereview) {
      return {
        action: "skip",
        reason: `no new commits since \`${last.slice(0, 7)}\`. Push the fixes, then ask again, or say "full re-review" to review the whole PR again`,
        sha: last,
        overridable: true,
      };
    }
    if (last === pull.headSha || (!input.reviewer.rereviewOnNewCommits && !input.job.rereview)) {
      return {
        action: "skip",
        reason: `already reviewed at \`${last.slice(0, 7)}\``,
        sha: last,
        overridable: true,
      };
    }
  }
  return { action: "continue" };
}
