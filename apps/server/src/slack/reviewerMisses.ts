/**
 * Learn from misses (`learnFromMisses`): when a watched thread's PR is read, people's inline
 * comments since the last review that no finding of it matched are remembered for the repo, and
 * counted as `missed` in the accuracy ledger. Each comment is looked at once (`missCursor`).
 */
import {
  mergeSlackRepoMisses,
  slackRepoNotesKey,
  slackReviewMisses,
  slackReviewPullKey,
  slackReviewPullLabel,
  type ParsedPullUrl,
  type PullComment,
  type SlackReviewer,
} from "@locus/shared";
import { recordReviewerStats, type ReviewerState } from "./reviewerState.js";

function ms(at: string | undefined): number {
  const n = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY;
}

/**
 * Remember the misses on one PR, after its last review that ran to the end. `changed` says the
 * state changed (misses or the cursor), for the caller to save.
 */
export function learnMissesFromPull(
  rs: ReviewerState,
  reviewer: Pick<SlackReviewer, "learnFromMisses">,
  pr: ParsedPullUrl,
  pull: { author?: string; comments?: PullComment[] },
  opts: { self?: string; now: number },
): { added: number; changed: boolean } {
  if (!reviewer.learnFromMisses) return { added: 0, changed: false };
  const entry = rs.reviewed[slackReviewPullKey(pr)];
  // Nothing to compare against before a review ran to the end.
  if (!entry?.reviewedSha) return { added: 0, changed: false };
  const sinceMs = Math.max(ms(entry.at), ms(entry.missCursor));
  const fresh = (pull.comments ?? []).filter((row) => ms(row.createdAt) > sinceMs);
  if (!fresh.length) return { added: 0, changed: false };
  entry.missCursor = fresh.reduce((a, b) => (ms(b.createdAt) > ms(a.createdAt) ? b : a)).createdAt;
  const misses = slackReviewMisses(fresh, {
    findings: [...(entry.findings ?? []), ...(entry.dismissed ?? [])],
    pr: slackReviewPullLabel(pr),
    skipAuthors: [pull.author, opts.self],
  });
  if (misses.length) {
    const key = slackRepoNotesKey(pr);
    const all = (rs.repoMisses ??= {});
    all[key] = mergeSlackRepoMisses(all[key], misses);
    recordReviewerStats(rs, { missed: misses.length }, opts.now);
  }
  return { added: misses.length, changed: true };
}
