/**
 * Merge gate (`mergeGate`): keep a commit status on the PR head that branch protection can
 * require. Pending while a review runs, then failure while findings at or above `blockOn` are
 * open, else success; a dismissal re-evaluates it, and new commits set it back to pending. Pure
 * parts are `packages/shared/src/models/slackReviewGate.ts`. Nothing here approves or merges.
 */
import {
  slackGatePending,
  slackGateStatus,
  slackGateThreadUrl,
  slackMergeGateFor,
  slackReviewPullKey,
  slackReviewPullLabel,
  type GitForgeAccount,
  type ParsedPullUrl,
  type SlackGateStatus,
  type SlackReviewer,
  type SlackReviewRun,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewedEntry, ReviewerState, ReviewJob } from "./reviewerState.js";
import { reviewerStateFor } from "./reviewerState.js";
import { errorText } from "./reviewerHelpers.js";

interface GateNote {
  note(text: string): void;
}

/** Outcomes of a review that ran to the end: the gate (and code scanning) follow its findings. */
export const FINISHED: ReadonlySet<SlackReviewRun["outcome"]> = new Set([
  "approved",
  "commented",
  "changesRequested",
  "clean",
]);

/** Open findings of the newest finished review: none when it came back clean. */
export function latestFindings(entry: ReviewedEntry | undefined) {
  if (!entry?.findings?.length) return [];
  const at = entry.findingsSha ?? entry.sha;
  return entry.reviewedSha && entry.reviewedSha !== at ? [] : entry.findings;
}

/** The gate for a PR's last finished review, or undefined when there is none. */
export function reviewGateFromEntry(
  reviewer: SlackReviewer,
  pr: ParsedPullUrl,
  entry: ReviewedEntry | undefined,
): { sha: string; status: SlackGateStatus } | undefined {
  const sha = entry?.reviewedSha;
  if (!entry || !sha) return undefined;
  if (entry.partial?.sha === sha) {
    return {
      sha,
      status: slackGatePending("error", {
        sha,
        detail: `partial review, ${entry.partial.files.length} file(s) not reviewed`,
        failOnError: slackMergeGateFor(reviewer, pr).failOnError,
      }),
    };
  }
  return {
    sha,
    status: slackGateStatus({
      blockOn: slackMergeGateFor(reviewer, pr).blockOn,
      findings: latestFindings(entry),
      dismissed: entry.dismissed,
    }),
  };
}

/**
 * Set the gate on `sha`. False when the gate is off, the forge can't take statuses, or the call
 * failed (noted in the trace and kept for the health check). Never throws.
 */
export async function setReviewGate(
  ctx: Pick<SlackReviewerContext, "forge" | "store" | "forgeAccount" | "now">,
  input: {
    reviewer: SlackReviewer;
    job: Pick<ReviewJob, "pr" | "url" | "channelId" | "messageTs" | "dryRun" | "pin">;
    sha: string;
    status: SlackGateStatus;
    account?: GitForgeAccount;
    rs?: ReviewerState;
    trace?: GateNote;
  },
): Promise<boolean> {
  const { reviewer, job, sha, status } = input;
  const gate = slackMergeGateFor(reviewer, job.pr);
  if (!gate.enabled || job.dryRun || job.pin || !sha || !ctx.forge.setCommitStatus) return false;
  const entry = input.rs?.reviewed[slackReviewPullKey(job.pr)];
  if (
    entry?.gate?.sha === sha &&
    entry.gate.state === status.state &&
    entry.gate.description === status.description
  ) {
    return true;
  }
  try {
    const account = input.account ?? (await ctx.forgeAccount(await ctx.store.loadConfig(), job.pr));
    const targetUrl = slackGateThreadUrl(job.channelId, job.messageTs);
    await ctx.forge.setCommitStatus(account, job.pr.owner, job.pr.repo, {
      sha,
      state: status.state,
      context: gate.context,
      description: status.description,
      ...(targetUrl ? { targetUrl } : {}),
      fallbackUrl: job.url,
      number: job.pr.number,
    });
    input.trace?.note(
      `Merge gate: ${gate.context} ${status.state} on ${sha.slice(0, 7)} (${status.description})`,
    );
    if (entry) entry.gate = { sha, state: status.state, description: status.description };
    if (input.rs?.gateError) delete input.rs.gateError;
    return true;
  } catch (err) {
    const message = errorText(err);
    input.trace?.note(`Merge gate: couldn't set ${gate.context} on ${sha.slice(0, 7)}: ${message}`);
    if (input.rs) {
      input.rs.gateError = {
        at: new Date(ctx.now()).toISOString(),
        pr: slackReviewPullLabel(job.pr),
        message: message.slice(0, 300),
      };
    }
    return false;
  }
}

/**
 * Around one review that passed its gates: pending at the start (with `pendingWhileReviewing`),
 * then the result once it ends. A review that failed, was skipped for size or budget, or threw
 * leaves it pending with the reason, or fails it with `failOnError`.
 */
export async function openReviewGate(
  ctx: SlackReviewerContext,
  input: {
    reviewer: SlackReviewer;
    job: ReviewJob;
    sha: string;
    account: GitForgeAccount;
    trace?: GateNote;
  },
): Promise<((run: SlackReviewRun | undefined) => Promise<void>) | undefined> {
  const { reviewer, job, sha, account, trace } = input;
  const gate = slackMergeGateFor(reviewer, job.pr);
  if (!gate.enabled || job.dryRun || job.pin || !ctx.forge.setCommitStatus) return undefined;
  const set = async (status: SlackGateStatus) => {
    const rs = reviewerStateFor(await ctx.loadState(), reviewer);
    const ok = await setReviewGate(ctx, { reviewer, job, sha, status, account, rs, trace });
    // A failure is kept for the health check; a success moves the gate's memory on.
    if (ok || rs.gateError) await ctx.saveState().catch(() => undefined);
  };
  if (gate.pendingWhileReviewing) await set(slackGatePending("reviewing", { sha }));
  return async (run) => {
    if (run?.partial && FINISHED.has(run.outcome)) {
      // Part of the PR wasn't reviewed: the gate doesn't pass on what the rest saw.
      return set(
        slackGatePending("error", {
          sha,
          detail: `partial review, ${run.partial.files.length} file(s) not reviewed`,
          failOnError: gate.failOnError,
        }),
      );
    }
    if (run && FINISHED.has(run.outcome)) {
      // The run's findings are settled already (dismissed ones left out).
      return set(slackGateStatus({ blockOn: gate.blockOn, findings: run.findings ?? [] }));
    }
    const detail = run ? (run.reason ?? run.outcome) : "the review stopped unexpectedly";
    await set(slackGatePending("error", { sha, detail, failOnError: gate.failOnError }));
  };
}

/** After a dismissal: the last finished review's gate, with the dismissed findings left out. */
export async function refreshReviewGate(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
): Promise<boolean> {
  const result = reviewGateFromEntry(job.reviewer, job.pr, rs.reviewed[slackReviewPullKey(job.pr)]);
  if (!result) return false;
  return setReviewGate(ctx, { reviewer: job.reviewer, job, rs, ...result });
}

/**
 * The thread watcher read the PR: a head that no finished review has seen gets a pending gate
 * once, so the old result never vouches for new commits. Undefined head or a queued review: no-op.
 */
export async function gateNewCommits(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
  headSha: string | undefined,
): Promise<boolean> {
  const gate = slackMergeGateFor(job.reviewer, job.pr);
  if (!gate.enabled || !headSha) return false;
  const entry = rs.reviewed[slackReviewPullKey(job.pr)];
  if (!entry?.reviewedSha || entry.reviewedSha === headSha) return false;
  if (entry.gate?.sha === headSha) return false;
  return setReviewGate(ctx, {
    reviewer: job.reviewer,
    job,
    rs,
    sha: headSha,
    status: slackGatePending("new-commits", { sha: headSha }),
  });
}
