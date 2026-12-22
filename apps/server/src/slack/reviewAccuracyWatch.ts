/**
 * Accuracy watch (`accuracyWatch`): each poll, start a benchmark run when one is due (on the
 * reviewer's cadence, or about 10 minutes after its prompt or model changed), and once a started
 * run finishes, record its score, compare it with the previous watch run of the same set, and post
 * a drop to the reviewer's channel once. The timing and comparison are in
 * `@locus/shared` (`slackReviewAccuracyWatch.ts`); this is the glue. State lives in the reviewer's
 * slice, so a restart neither repeats a run nor loses one in progress (a run cut short by the
 * restart is recorded as failed).
 */
import { createHash } from "node:crypto";
import {
  addSlackAccuracyWatchResult,
  formatSlackAccuracyWatchAlert,
  formatSlackAccuracyWatchDigestNote,
  noteSlackAccuracyWatchSignature,
  previousSlackAccuracyWatchResult,
  slackAccuracyWatchDue,
  slackAccuracyWatchResult,
  slackAccuracyWatchSignature,
  type SlackAccuracyWatchReason,
  type SlackAccuracyWatchState,
  type SlackReviewer,
} from "@locus/shared";
import type { SlackReviewBenchmarks } from "./reviewBenchmark.js";
import { SlackBenchmarkError } from "./reviewBenchmark.js";
import type { ReviewerState } from "./reviewerState.js";

export interface AccuracyWatchHost {
  benchmarks: Pick<SlackReviewBenchmarks, "listSets" | "startRun" | "getRun" | "dailyCapReached">;
  /** Post as the reviewer's `postAs` identity; the message ts, or undefined when Slack refused. */
  postToChannel(reviewer: SlackReviewer, text: string): Promise<string | undefined>;
  now(): number;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The set a watch run uses: the most recently changed one that has cases. */
async function watchSet(
  host: AccuracyWatchHost,
  reviewerId: string,
): Promise<{ id: string; name: string } | undefined> {
  const sets = await host.benchmarks.listSets(reviewerId);
  return sets
    .filter((row) => row.cases > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** Finish the pending run when it is done. True when state changed. */
async function settlePending(
  host: AccuracyWatchHost,
  reviewer: SlackReviewer,
  watch: SlackAccuracyWatchState,
): Promise<boolean> {
  const pending = watch.pending!;
  const at = new Date(host.now()).toISOString();
  let run;
  try {
    run = await host.benchmarks.getRun(reviewer.id, pending.setId, pending.runId);
  } catch (err) {
    // The run (or its set) was deleted: nothing to compare.
    if (err instanceof SlackBenchmarkError && err.status === 404) {
      addSlackAccuracyWatchResult(watch, {
        at,
        reason: pending.reason,
        status: "failed",
        setId: pending.setId,
        runId: pending.runId,
        note: "The run or its set was deleted",
      });
      delete watch.pending;
      return true;
    }
    return false; // A disk blip: look again next poll.
  }
  if (run.status === "running") return false;
  const version = createHash("sha256")
    .update(String(run.tolerance))
    .update(
      JSON.stringify(
        (run.cases ?? [])
          .filter((c) => c.status === "done")
          .map((c) => [c.caseId, c.url, c.baseSha, c.headSha, c.expected])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ),
    )
    .digest("hex");
  const result = slackAccuracyWatchResult({
    at,
    reason: pending.reason,
    setId: pending.setId,
    setName: run.setName,
    runId: run.id,
    status: run.status,
    ...(run.reason ? { runReason: run.reason } : {}),
    score: run.score,
    previous: previousSlackAccuracyWatchResult(watch.results, pending.setId, version),
    dropPoints: reviewer.accuracyWatch.dropPoints,
  });
  result.version = version;
  result.sample = run.score.ran;
  addSlackAccuracyWatchResult(watch, result);
  delete watch.pending;
  if (result.drops?.length) {
    // Once per drop: the run is no longer pending, so it is never looked at again.
    watch.digestNote = formatSlackAccuracyWatchDigestNote(result);
    await host
      .postToChannel(reviewer, formatSlackAccuracyWatchAlert(reviewer.name, result))
      .catch(() => undefined);
  }
  return true;
}

/** Start a run for `reason`, or record why none started. */
async function startWatchRun(
  host: AccuracyWatchHost,
  reviewer: SlackReviewer,
  watch: SlackAccuracyWatchState,
  reason: SlackAccuracyWatchReason,
): Promise<void> {
  const at = new Date(host.now()).toISOString();
  // Recorded first, so a failure below doesn't retry every poll.
  if (reason === "schedule") watch.scheduledAt = at;
  delete watch.changedAt; // Any run covers the latest change.
  const skip = (status: "skipped" | "failed", note: string, setId?: string) =>
    addSlackAccuracyWatchResult(watch, {
      at,
      reason,
      status,
      note,
      ...(setId ? { setId } : {}),
    });
  let set;
  try {
    set = await watchSet(host, reviewer.id);
  } catch (err) {
    skip("failed", errorText(err));
    return;
  }
  if (!set) {
    skip("skipped", "No benchmark cases");
    return;
  }
  const cap = await host.benchmarks.dailyCapReached().catch(() => undefined);
  if (cap) {
    skip("skipped", cap, set.id);
    return;
  }
  try {
    const run = await host.benchmarks.startRun(reviewer.id, set.id, {
      label: reason === "change" ? "Accuracy watch (after a change)" : "Accuracy watch",
    });
    watch.pending = { runId: run.id, setId: set.id, reason, at };
  } catch (err) {
    const busy = err instanceof SlackBenchmarkError && err.status === 409;
    skip(
      busy ? "skipped" : "failed",
      busy ? "The set was already running" : errorText(err),
      set.id,
    );
  }
}

/** One poll of a reviewer's accuracy watch. True when state changed (the caller saves). */
export async function tickAccuracyWatch(
  host: AccuracyWatchHost,
  reviewer: SlackReviewer,
  rs: ReviewerState,
): Promise<boolean> {
  const config = reviewer.accuracyWatch;
  // A run started before the watch was turned off still finishes and is recorded.
  if (config.cadence === "off" && !rs.accuracyWatch?.pending) return false;
  const watch = (rs.accuracyWatch ??= {});
  const now = host.now();
  let changed = noteSlackAccuracyWatchSignature(watch, slackAccuracyWatchSignature(reviewer), now);
  if (watch.pending) return (await settlePending(host, reviewer, watch)) || changed;
  const reason = slackAccuracyWatchDue(config, watch, now);
  if (!reason) return changed;
  await startWatchRun(host, reviewer, watch, reason);
  changed = true;
  return changed;
}
