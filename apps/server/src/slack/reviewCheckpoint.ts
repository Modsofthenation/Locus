/**
 * Review checkpoints: each model reply of the main pass (or of each part of a split PR) is saved
 * in the reviewer's state as it arrives. When that review then fails (a later part errors, the
 * forge refuses the post, the server restarts), a re-run of the same PR at the same head SHA
 * reuses every reply whose prompt, provider and model are unchanged and only calls the model for
 * the rest. Context that moves by itself (CI, PR comments, learned notes) is left out of the
 * prompt it compares: see `buildReviewUser`. A review that finishes clears its PR's checkpoint.
 */
import { createHash } from "node:crypto";
import { slackReviewPullKey, type ParsedPullUrl, type SlackReviewer } from "@locus/shared";
import { reviewerStateFor, type ReviewCheckpoint } from "./reviewerState.js";
import type { SlackReviewerContext } from "./reviewerDeps.js";

/** A checkpoint older than this is not reused. */
export const REVIEW_CHECKPOINT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** At most this many PRs keep a checkpoint per reviewer; the oldest go first. */
export const REVIEW_CHECKPOINT_MAX_PRS = 10;

type CheckpointCtx = Pick<SlackReviewerContext, "loadState" | "saveState" | "now">;

export interface ReviewCheckpointInput {
  system: string;
  /** The user message without its live context. */
  user: string;
  providerId: string;
  model: string;
  /** With a clone the model could look things up: a reply without one isn't the same answer. */
  checkout: boolean;
}

/**
 * The random nonce `wrapUntrusted` puts on each untrusted-data fence differs on every run, so it
 * is left out of the key; the fenced text itself still counts.
 */
const FENCE_NONCE = /<(\/?)(untrusted-data|untrusted-webhook-event)\b([^>]*?) [a-f0-9]{24}>/g;

function withoutFenceNonces(text: string): string {
  return text.replace(FENCE_NONCE, "<$1$2$3>");
}

/** What identifies one model call's reply: any change to the prompt, provider or model misses. */
export function reviewCheckpointKey(input: ReviewCheckpointInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.providerId,
        input.model,
        input.checkout,
        withoutFenceNonces(input.system),
        withoutFenceNonces(input.user),
      ]),
    )
    .digest("hex")
    .slice(0, 32);
}

function fresh(
  checkpoint: ReviewCheckpoint | undefined,
  headSha: string,
  now: number,
): checkpoint is ReviewCheckpoint {
  return Boolean(
    checkpoint &&
    checkpoint.headSha === headSha &&
    now - Date.parse(checkpoint.at) <= REVIEW_CHECKPOINT_MAX_AGE_MS,
  );
}

/** The replies saved for this PR at `headSha` by an earlier run that didn't finish. */
export async function loadReviewCheckpoint(
  ctx: CheckpointCtx,
  reviewer: SlackReviewer,
  pr: ParsedPullUrl,
  headSha: string,
): Promise<ReviewCheckpoint["replies"]> {
  try {
    const rs = reviewerStateFor(await ctx.loadState(), reviewer);
    const checkpoint = rs.checkpoints?.[slackReviewPullKey(pr)];
    return fresh(checkpoint, headSha, ctx.now()) ? { ...checkpoint.replies } : {};
  } catch {
    return {};
  }
}

/** What a CLI agent's diff budget depends on besides the context: a change plans the diff afresh. */
export function cliBudgetSource(
  reviewer: Pick<
    SlackReviewer,
    "maxDiffChars" | "maxFileChars" | "contextLines" | "unlimitedTokens"
  >,
  promptLimit: number,
): string {
  return JSON.stringify([
    promptLimit,
    reviewer.maxDiffChars,
    reviewer.maxFileChars,
    reviewer.contextLines,
    Boolean(reviewer.unlimitedTokens),
  ]);
}

/** The diff budget the unfinished run of this PR at `headSha` used, when it still applies. */
export async function loadCheckpointCliBudget(
  ctx: CheckpointCtx,
  reviewer: SlackReviewer,
  pr: ParsedPullUrl,
  headSha: string,
  from: string,
): Promise<{ maxDiffChars: number; maxFileChars: number } | undefined> {
  try {
    const rs = reviewerStateFor(await ctx.loadState(), reviewer);
    const checkpoint = rs.checkpoints?.[slackReviewPullKey(pr)];
    if (!fresh(checkpoint, headSha, ctx.now()) || checkpoint.cliBudget?.from !== from) return;
    const { maxDiffChars, maxFileChars } = checkpoint.cliBudget;
    return { maxDiffChars, maxFileChars };
  } catch {
    return undefined;
  }
}

/** Save one usable reply. A new head SHA replaces the PR's checkpoint; stale ones are dropped. */
export async function saveReviewCheckpointReply(
  ctx: CheckpointCtx,
  reviewer: SlackReviewer,
  pr: ParsedPullUrl,
  headSha: string,
  key: string,
  reply: { text: string; lookups: number },
  cliBudget?: ReviewCheckpoint["cliBudget"],
): Promise<void> {
  try {
    const now = ctx.now();
    const rs = reviewerStateFor(await ctx.loadState(), reviewer);
    const all = (rs.checkpoints ??= {});
    const prKey = slackReviewPullKey(pr);
    const current = all[prKey];
    const kept = fresh(current, headSha, now) ? current.replies : {};
    delete all[prKey];
    for (const [other, row] of Object.entries(all)) {
      if (now - Date.parse(row.at) > REVIEW_CHECKPOINT_MAX_AGE_MS) delete all[other];
    }
    // Re-inserted last, so the object's key order is oldest first.
    all[prKey] = {
      headSha,
      at: new Date(now).toISOString(),
      replies: { ...kept, [key]: { text: reply.text, lookups: reply.lookups } },
      ...(cliBudget ? { cliBudget } : {}),
    };
    const keys = Object.keys(all);
    for (const stale of keys.slice(0, Math.max(0, keys.length - REVIEW_CHECKPOINT_MAX_PRS))) {
      delete all[stale];
    }
    await ctx.saveState();
  } catch {
    /* A checkpoint is only a saving: the review carries on without it. */
  }
}

/** Drop the PR's checkpoint (the review finished). True when there was one. */
export function clearReviewCheckpoint(
  rs: { checkpoints?: Record<string, ReviewCheckpoint> },
  pr: ParsedPullUrl,
): boolean {
  const prKey = slackReviewPullKey(pr);
  if (!rs.checkpoints?.[prKey]) return false;
  delete rs.checkpoints[prKey];
  if (!Object.keys(rs.checkpoints).length) delete rs.checkpoints;
  return true;
}
