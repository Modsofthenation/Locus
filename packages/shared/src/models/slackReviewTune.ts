/**
 * Slack PR reviewer auto-tune: apply an Accuracy hint (`slackReviewAccuracyHintList`) to a
 * reviewer on its own, with a change log that says who changed what, when and on what evidence,
 * and can be reverted.
 *
 * Only `autoTune: "apply"` changes settings. Hysteresis keeps it from flapping:
 * - Settings shows a hint below 70% precision; auto-tune acts only below 60%
 *   (`SLACK_REVIEW_TUNE_APPLY_PRECISION`), over at least 10 findings posted.
 * - One change per reviewer per `SLACK_REVIEW_TUNE_INTERVAL_DAYS` (a week).
 * - It only ever narrows (skips a category, raises the confidence floor), never loosens, so it
 *   can't undo its own change. A change someone reverted isn't applied again for
 *   `SLACK_REVIEW_TUNE_REVERT_HOLD_DAYS`.
 * - It never skips `bug` or `security` (`SLACK_REVIEW_TUNE_NEVER_SKIP`); those stay a person's
 *   call. Neither setting ever drops a blocker.
 */
import {
  slackReviewAccuracyHintList,
  slackReviewHintPatch,
  type SlackReviewAccuracyHint,
  type SlackReviewerStats,
} from "./slackReviewStats.js";
import type { SlackReviewCategory, SlackReviewConfidence, SlackReviewer } from "./slackReviewer.js";

export const SLACK_REVIEW_TUNE_APPLY_PRECISION = 0.6;
export const SLACK_REVIEW_TUNE_INTERVAL_DAYS = 7;
export const SLACK_REVIEW_TUNE_REVERT_HOLD_DAYS = 30;
/** Change log entries kept per reviewer, newest first. */
export const SLACK_REVIEW_TUNE_LOG_MAX = 20;
export const SLACK_REVIEW_TUNE_NEVER_SKIP: readonly SlackReviewCategory[] = ["bug", "security"];

const DAY_MS = 24 * 60 * 60 * 1000;

/** One settings change made from an Accuracy hint. */
export interface SlackReviewTuneEntry {
  id: string;
  /** When it was applied (ISO). */
  at: string;
  /** `auto-tune`, or who applied it by hand. */
  by: string;
  kind: SlackReviewAccuracyHint["kind"];
  value: SlackReviewCategory | SlackReviewConfidence;
  /** `minConfidence` before the change (for the revert). */
  from?: SlackReviewConfidence;
  reason: string;
  evidence: SlackReviewAccuracyHint["evidence"];
  revertedAt?: string;
  revertedBy?: string;
}

/** What auto-tune would do now, and why it doesn't when it doesn't. */
export interface SlackReviewTunePlan {
  /** The hint it applies (`apply`) or would apply (`suggest`). */
  hint?: SlackReviewAccuracyHint;
  /** Why nothing is applied, when a hint exists but is held back. */
  held?: string;
  /** Earliest time the next automatic change may happen (ISO), when the weekly limit holds it. */
  nextAt?: string;
}

/** A reviewer's tuning state, as `GET /api/slack/reviewers/:id/stats` adds it under `tuning`. */
export interface SlackReviewTuning {
  mode: SlackReviewer["autoTune"];
  /** Newest first. */
  log: SlackReviewTuneEntry[];
  /** Hints over the last 30 days the reviewer doesn't follow yet. */
  hints: SlackReviewAccuracyHint[];
  /** What auto-tune would apply now, or why it holds back. */
  plan: SlackReviewTunePlan;
}

/** Whether auto-tune may act on this hint at all (category and threshold). */
export function slackReviewHintAutoEligible(hint: SlackReviewAccuracyHint): boolean {
  if (hint.evidence.precision >= SLACK_REVIEW_TUNE_APPLY_PRECISION) return false;
  if (
    hint.kind === "skipCategory" &&
    SLACK_REVIEW_TUNE_NEVER_SKIP.includes(hint.value as SlackReviewCategory)
  ) {
    return false;
  }
  return true;
}

/**
 * The hint auto-tune would apply now: the eligible hint with the lowest precision, unless the
 * weekly limit or a recent revert holds it back. Ignores `autoTune` itself; the caller decides.
 */
export function planSlackReviewAutoTune(input: {
  reviewer: Pick<SlackReviewer, "skipCategories" | "minConfidence">;
  stats: SlackReviewerStats;
  log: readonly SlackReviewTuneEntry[] | undefined;
  now: number;
}): SlackReviewTunePlan {
  const log = input.log ?? [];
  const reverted = (hint: SlackReviewAccuracyHint) =>
    log.some(
      (row) =>
        row.kind === hint.kind &&
        row.value === hint.value &&
        row.revertedAt &&
        input.now - Date.parse(row.revertedAt) < SLACK_REVIEW_TUNE_REVERT_HOLD_DAYS * DAY_MS,
    );
  const hints = slackReviewAccuracyHintList(input.stats, input.reviewer)
    .filter(slackReviewHintAutoEligible)
    .sort((a, b) => a.evidence.precision - b.evidence.precision);
  const open = hints.filter((hint) => !reverted(hint));
  if (!open.length) {
    return hints.length
      ? {
          held: `Reverted within the last ${SLACK_REVIEW_TUNE_REVERT_HOLD_DAYS} days, so not applied again yet.`,
        }
      : {};
  }
  const lastAuto = log
    .filter((row) => row.by === "auto-tune")
    .reduce((max, row) => Math.max(max, Date.parse(row.at) || 0), 0);
  if (lastAuto && input.now - lastAuto < SLACK_REVIEW_TUNE_INTERVAL_DAYS * DAY_MS) {
    return {
      hint: open[0],
      held: `Auto-tune changes at most one setting a week.`,
      nextAt: new Date(lastAuto + SLACK_REVIEW_TUNE_INTERVAL_DAYS * DAY_MS).toISOString(),
    };
  }
  return { hint: open[0] };
}

/** A log entry for applying `hint`, or undefined when the reviewer already follows it. */
export function slackReviewTuneEntry(
  reviewer: Pick<SlackReviewer, "skipCategories" | "minConfidence">,
  hint: SlackReviewAccuracyHint,
  meta: { id: string; at: string; by: string },
): SlackReviewTuneEntry | undefined {
  if (!Object.keys(slackReviewHintPatch(reviewer, hint)).length) return undefined;
  return {
    ...meta,
    kind: hint.kind,
    value: hint.value,
    ...(hint.kind === "minConfidence" ? { from: reviewer.minConfidence } : {}),
    reason: hint.reason,
    evidence: { ...hint.evidence },
  };
}

/** Add an entry to a change log, newest first, bounded. */
export function addSlackReviewTuneEntry(
  log: readonly SlackReviewTuneEntry[] | undefined,
  entry: SlackReviewTuneEntry,
): SlackReviewTuneEntry[] {
  return [entry, ...(log ?? [])].slice(0, SLACK_REVIEW_TUNE_LOG_MAX);
}

/**
 * The settings that undo an entry: the category taken out of `skipCategories`, or the confidence
 * floor put back. A string when the setting has changed since (someone moved it on by hand), so
 * a revert would undo their change too.
 */
export function slackReviewTuneRevertPatch(
  reviewer: Pick<SlackReviewer, "skipCategories" | "minConfidence">,
  entry: Pick<SlackReviewTuneEntry, "kind" | "value" | "from">,
): Partial<Pick<SlackReviewer, "skipCategories" | "minConfidence">> | string {
  if (entry.kind === "skipCategory") {
    if (!reviewer.skipCategories.includes(entry.value as SlackReviewCategory)) {
      return `"${entry.value}" is no longer in Skip categories`;
    }
    return { skipCategories: reviewer.skipCategories.filter((row) => row !== entry.value) };
  }
  if (reviewer.minConfidence !== entry.value) {
    return `Minimum confidence is ${reviewer.minConfidence} now, not ${entry.value}`;
  }
  return { minConfidence: entry.from ?? "low" };
}
