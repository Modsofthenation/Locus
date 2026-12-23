/**
 * Accuracy watch (`accuracyWatch`): a reviewer's benchmark runs on a schedule (daily or weekly)
 * and after its prompt or model changes, each compared with the watch's previous run of the same
 * set. A drop in recall or the precision proxy of at least `dropPoints` percentage points is
 * posted to the reviewer's channel once and goes in its next digest. Pure: when a run is due, how
 * two runs compare, and the text.
 */
import type { SlackReviewer, SlackReviewerAccuracyWatch } from "./slackReviewerConfig.js";
import type { SlackBenchmarkScore } from "./slackReviewBenchmark.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A change run starts this long after the last prompt or model change, so edits settle first. */
export const SLACK_ACCURACY_WATCH_DEBOUNCE_MS = 10 * 60 * 1000;
/** Results kept per reviewer, newest last. */
export const SLACK_ACCURACY_WATCH_RESULTS_MAX = 20;

export type SlackAccuracyWatchReason = "schedule" | "change";
export type SlackAccuracyWatchMetric = "recall" | "precision";

/** A drop between two watch runs of the same set. Values are 0–1. */
export interface SlackAccuracyWatchDrop {
  metric: SlackAccuracyWatchMetric;
  from: number;
  to: number;
  /** Percentage points lost, rounded. */
  points: number;
}

/** One watch run, once it finished or was skipped. */
export interface SlackAccuracyWatchResult {
  at: string;
  reason: SlackAccuracyWatchReason;
  status: "done" | "skipped" | "failed";
  /** Why it was skipped or failed. */
  note?: string;
  setId?: string;
  setName?: string;
  runId?: string;
  sample?: number;
  version?: string;
  recall?: number;
  precision?: number;
  usd?: number;
  /** Against the previous done run of the same set. */
  drops?: SlackAccuracyWatchDrop[];
}

/** Per reviewer, in its state. */
export interface SlackAccuracyWatchState {
  /** Prompt, model and check model the watch last saw (`slackAccuracyWatchSignature`). */
  signature?: string;
  /** Last prompt or model change not yet run, by time seen. */
  changedAt?: string;
  /** Last scheduled run started (or skipped). */
  scheduledAt?: string;
  /** The run in progress. */
  pending?: { runId: string; setId: string; reason: SlackAccuracyWatchReason; at: string };
  results?: SlackAccuracyWatchResult[];
  /** A drop not yet in a digest. */
  digestNote?: string;
}

/** `GET /api/slack/reviewers/:id/accuracy-watch`. */
export interface SlackAccuracyWatchResponse {
  settings: SlackReviewerAccuracyWatch;
  /** Newest first. */
  results: SlackAccuracyWatchResult[];
  /** The run in progress, if any. */
  running?: NonNullable<SlackAccuracyWatchState["pending"]>;
  /** A prompt or model change waiting for its run (with `onChange`). */
  changedAt?: string;
  /** When the last scheduled run started or was skipped. */
  scheduledAt?: string;
}

/** What a change run reacts to: the prompt, the models and their providers. */
export function slackAccuracyWatchSignature(
  reviewer: Pick<
    SlackReviewer,
    "prompt" | "providerId" | "model" | "verifyProviderId" | "verifyModel"
  > &
    Partial<SlackReviewer>,
): string {
  const text = JSON.stringify([
    reviewer.prompt,
    reviewer.providerId ?? "",
    reviewer.model ?? "",
    reviewer.verifyProviderId ?? "",
    reviewer.verifyModel ?? "",
    reviewer.minConfidence,
    reviewer.minSeverity,
    reviewer.maxComments,
    reviewer.skipCategories,
    reviewer.pathPrompts,
    reviewer.repoOverrides,
    reviewer.ignorePaths,
    reviewer.modelRoutes,
    reviewer.verifyFindings,
    reviewer.verifyScope,
    reviewer.proveFindings,
    reviewer.specialistPasses,
    reviewer.specialistPassesList,
    reviewer.specialistWhen,
    reviewer.adaptiveReview,
    reviewer.repoConfig,
    reviewer.repoGuidelines,
    reviewer.guidelineFiles,
    reviewer.maxDiffChars,
    reviewer.crossRepoImpact,
    // Only when set, so signatures saved before personas existed still match.
    ...((reviewer.persona ?? "none") !== "none" || Object.keys(reviewer.authorPersonas ?? {}).length
      ? [reviewer.persona, reviewer.authorPersonas]
      : []),
  ]);
  // FNV-1a: short and stable; only equality matters.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length}:${hash.toString(16)}`;
}

/**
 * Note the reviewer's current signature (in place). The first look only records it; a later
 * difference marks a change, and each further change restarts the wait. True when state changed.
 */
export function noteSlackAccuracyWatchSignature(
  state: SlackAccuracyWatchState,
  signature: string,
  now: number,
): boolean {
  if (state.signature === signature) return false;
  const first = state.signature === undefined;
  state.signature = signature;
  if (!first) state.changedAt = new Date(now).toISOString();
  return true;
}

/** Whether a watch run is due, and why. Never while one is pending or with the watch off. */
export function slackAccuracyWatchDue(
  watch: SlackReviewerAccuracyWatch,
  state: SlackAccuracyWatchState,
  now: number,
): SlackAccuracyWatchReason | undefined {
  if (watch.cadence === "off" || state.pending) return undefined;
  if (
    watch.onChange &&
    state.changedAt &&
    now - Date.parse(state.changedAt) >= SLACK_ACCURACY_WATCH_DEBOUNCE_MS
  ) {
    return "change";
  }
  const period = (watch.cadence === "weekly" ? 7 : 1) * DAY_MS;
  if (!state.scheduledAt || now - Date.parse(state.scheduledAt) >= period) return "schedule";
  return undefined;
}

/** Recall and precision drops of at least `dropPoints` from `before` to `after`. */
export function slackAccuracyWatchDrops(
  before: Pick<SlackAccuracyWatchResult, "recall" | "precision"> | undefined,
  after: Pick<SlackAccuracyWatchResult, "recall" | "precision">,
  dropPoints: number,
): SlackAccuracyWatchDrop[] {
  if (!before) return [];
  const out: SlackAccuracyWatchDrop[] = [];
  for (const metric of ["recall", "precision"] as const) {
    const from = before[metric];
    const to = after[metric];
    if (from === undefined || to === undefined) continue;
    const points = Math.round((from - to) * 1000) / 10;
    if (points >= dropPoints) out.push({ metric, from, to, points: Math.round(points) });
  }
  return out;
}

/** The previous done run of `setId`, newest first. */
export function previousSlackAccuracyWatchResult(
  results: readonly SlackAccuracyWatchResult[] | undefined,
  setId: string,
  version?: string,
): SlackAccuracyWatchResult | undefined {
  return [...(results ?? [])]
    .reverse()
    .find((row) => row.status === "done" && row.setId === setId && row.version === version);
}

/** A finished benchmark run's score as a watch result, with drops against `previous`. */
export function slackAccuracyWatchResult(input: {
  at: string;
  reason: SlackAccuracyWatchReason;
  setId: string;
  setName?: string;
  runId: string;
  status: string;
  runReason?: string;
  score: Pick<SlackBenchmarkScore, "recall" | "precisionProxy" | "usd" | "ran">;
  previous?: SlackAccuracyWatchResult;
  dropPoints: number;
}): SlackAccuracyWatchResult {
  const base = {
    at: input.at,
    reason: input.reason,
    setId: input.setId,
    ...(input.setName ? { setName: input.setName } : {}),
    runId: input.runId,
    ...(input.score.usd !== undefined ? { usd: input.score.usd } : {}),
  };
  // A run stopped by a budget or one with no case scored says nothing about accuracy.
  if (input.status !== "done" || !input.score.ran) {
    return {
      ...base,
      status: input.status === "stopped" || input.status === "cancelled" ? "skipped" : "failed",
      note: input.runReason || (input.score.ran ? input.status : "no case ran"),
    };
  }
  const scores = {
    ...(input.score.recall !== undefined ? { recall: input.score.recall } : {}),
    ...(input.score.precisionProxy !== undefined ? { precision: input.score.precisionProxy } : {}),
  };
  const drops = slackAccuracyWatchDrops(input.previous, scores, input.dropPoints);
  return { ...base, status: "done", ...scores, ...(drops.length ? { drops } : {}) };
}

/** Add a result, keeping the newest `SLACK_ACCURACY_WATCH_RESULTS_MAX`. */
export function addSlackAccuracyWatchResult(
  state: SlackAccuracyWatchState,
  result: SlackAccuracyWatchResult,
): void {
  state.results = [...(state.results ?? []), result].slice(-SLACK_ACCURACY_WATCH_RESULTS_MAX);
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** One line per drop: "recall 72% → 55% (−17 points)". */
export function formatSlackAccuracyWatchDrops(drops: readonly SlackAccuracyWatchDrop[]): string {
  return drops
    .map(
      (row) =>
        `${row.metric === "recall" ? "recall" : "precision (proxy)"} ${pct(row.from)} → ${pct(row.to)} (−${row.points} points)`,
    )
    .join(", ");
}

/** The channel warning for a drop. */
export function formatSlackAccuracyWatchAlert(
  reviewerName: string,
  result: SlackAccuracyWatchResult,
): string {
  const why =
    result.reason === "change" ? "after its prompt or model changed" : "on its scheduled run";
  return `:chart_with_downwards_trend: *${reviewerName}* got less accurate ${why} on the benchmark${result.setName ? ` "${result.setName}"` : ""}: ${formatSlackAccuracyWatchDrops(result.drops ?? [])}.${result.sample !== undefined ? ` Based on ${result.sample} cases.` : ""} Compare the runs in Reviews → Reviewers → Benchmark.`;
}

/** The digest line for a drop. */
export function formatSlackAccuracyWatchDigestNote(result: SlackAccuracyWatchResult): string {
  return `:chart_with_downwards_trend: Accuracy watch: ${formatSlackAccuracyWatchDrops(result.drops ?? [])}${result.setName ? ` on "${result.setName}"` : ""} (${result.at.slice(0, 10)}).`;
}
