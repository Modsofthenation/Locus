import { describe, expect, it } from "vitest";
import {
  addSlackAccuracyWatchResult,
  formatSlackAccuracyWatchAlert,
  formatSlackAccuracyWatchDigestNote,
  noteSlackAccuracyWatchSignature,
  previousSlackAccuracyWatchResult,
  slackAccuracyWatchDrops,
  slackAccuracyWatchDue,
  slackAccuracyWatchResult,
  slackAccuracyWatchSignature,
  SLACK_ACCURACY_WATCH_DEBOUNCE_MS,
  SLACK_ACCURACY_WATCH_RESULTS_MAX,
  type SlackAccuracyWatchState,
} from "./slackReviewAccuracyWatch.js";

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-11-10T12:00:00Z");
const daily = { cadence: "daily" as const, onChange: true, dropPoints: 10 };

describe("accuracy watch schedule", () => {
  it("is never due when off or while a run is pending", () => {
    expect(slackAccuracyWatchDue({ ...daily, cadence: "off" }, {}, now)).toBeUndefined();
    expect(
      slackAccuracyWatchDue(
        daily,
        { pending: { runId: "r", setId: "s", reason: "schedule", at: "x" } },
        now,
      ),
    ).toBeUndefined();
  });

  it("runs first, then once per day or week", () => {
    expect(slackAccuracyWatchDue(daily, {}, now)).toBe("schedule");
    const ran = { scheduledAt: new Date(now - 23 * HOUR).toISOString() };
    expect(slackAccuracyWatchDue(daily, ran, now)).toBeUndefined();
    expect(slackAccuracyWatchDue(daily, ran, now + 2 * HOUR)).toBe("schedule");
    expect(
      slackAccuracyWatchDue({ ...daily, cadence: "weekly" }, ran, now + 2 * HOUR),
    ).toBeUndefined();
  });

  it("runs after a prompt or model change once it settles, only with onChange", () => {
    const state: SlackAccuracyWatchState = { scheduledAt: new Date(now).toISOString() };
    const sig = slackAccuracyWatchSignature({ prompt: "a", providerId: "p", model: "m" });
    expect(noteSlackAccuracyWatchSignature(state, sig, now)).toBe(true);
    expect(state.changedAt).toBeUndefined(); // the first look only records
    expect(noteSlackAccuracyWatchSignature(state, sig, now)).toBe(false);
    const next = slackAccuracyWatchSignature({ prompt: "b", providerId: "p", model: "m" });
    expect(next).not.toBe(sig);
    noteSlackAccuracyWatchSignature(state, next, now);
    expect(slackAccuracyWatchDue(daily, state, now + 60_000)).toBeUndefined();
    expect(slackAccuracyWatchDue(daily, state, now + SLACK_ACCURACY_WATCH_DEBOUNCE_MS)).toBe(
      "change",
    );
    expect(
      slackAccuracyWatchDue(
        { ...daily, onChange: false },
        state,
        now + SLACK_ACCURACY_WATCH_DEBOUNCE_MS,
      ),
    ).toBeUndefined();
  });

  it("changes signature with the check model", () => {
    const base = { prompt: "a", providerId: "p", model: "m" };
    expect(slackAccuracyWatchSignature(base)).not.toBe(
      slackAccuracyWatchSignature({ ...base, verifyModel: "v" }),
    );
  });
});

describe("accuracy watch comparison", () => {
  it("flags drops of at least dropPoints", () => {
    expect(
      slackAccuracyWatchDrops(
        { recall: 0.72, precision: 0.8 },
        { recall: 0.55, precision: 0.75 },
        10,
      ),
    ).toEqual([{ metric: "recall", from: 0.72, to: 0.55, points: 17 }]);
    expect(slackAccuracyWatchDrops({ recall: 0.7 }, { recall: 0.6 }, 10)).toHaveLength(1);
    expect(slackAccuracyWatchDrops(undefined, { recall: 0.1 }, 10)).toEqual([]);
    expect(slackAccuracyWatchDrops({ recall: 0.5 }, { recall: 0.9 }, 10)).toEqual([]);
  });

  it("scores a run against the previous done run of the same set", () => {
    const results = [
      { at: "1", reason: "schedule" as const, status: "done" as const, setId: "a", recall: 0.8 },
      { at: "2", reason: "schedule" as const, status: "done" as const, setId: "b", recall: 0.4 },
      { at: "3", reason: "schedule" as const, status: "skipped" as const, setId: "a" },
    ];
    const previous = previousSlackAccuracyWatchResult(results, "a");
    expect(previous?.at).toBe("1");
    const result = slackAccuracyWatchResult({
      at: "2026-11-10T12:00:00.000Z",
      reason: "change",
      setId: "a",
      setName: "Core",
      runId: "r1",
      status: "done",
      score: { ran: 3, recall: 0.5, precisionProxy: 0.6, usd: 0.2 },
      previous,
      dropPoints: 10,
    });
    expect(result).toMatchObject({ status: "done", recall: 0.5, precision: 0.6, usd: 0.2 });
    expect(result.drops).toEqual([{ metric: "recall", from: 0.8, to: 0.5, points: 30 }]);
    expect(formatSlackAccuracyWatchAlert("API reviewer", result)).toContain(
      '*API reviewer* got less accurate after its prompt or model changed on the benchmark "Core": recall 80% → 50% (−30 points)',
    );
    expect(formatSlackAccuracyWatchDigestNote(result)).toContain("(2026-11-10)");
  });

  it("does not score stopped or empty runs", () => {
    const base = { at: "x", reason: "schedule" as const, setId: "a", runId: "r", dropPoints: 10 };
    expect(
      slackAccuracyWatchResult({
        ...base,
        status: "stopped",
        runReason: "Budget reached",
        score: { ran: 1 },
      }),
    ).toMatchObject({ status: "skipped", note: "Budget reached" });
    expect(slackAccuracyWatchResult({ ...base, status: "done", score: { ran: 0 } })).toMatchObject({
      status: "failed",
      note: "no case ran",
    });
  });

  it("keeps the newest results", () => {
    const state: SlackAccuracyWatchState = {};
    for (let i = 0; i < SLACK_ACCURACY_WATCH_RESULTS_MAX + 3; i++) {
      addSlackAccuracyWatchResult(state, { at: String(i), reason: "schedule", status: "done" });
    }
    expect(state.results).toHaveLength(SLACK_ACCURACY_WATCH_RESULTS_MAX);
    expect(state.results!.at(-1)!.at).toBe(String(SLACK_ACCURACY_WATCH_RESULTS_MAX + 2));
  });
});
