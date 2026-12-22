import { describe, expect, it } from "vitest";
import {
  parseSlackReviewer,
  type SlackBenchmarkRunWithScore,
  type SlackBenchmarkSetSummary,
  type SlackReviewer,
} from "@locus/shared";
import { tickAccuracyWatch, type AccuracyWatchHost } from "./reviewAccuracyWatch.js";
import { SlackBenchmarkError } from "./reviewBenchmark.js";
import type { ReviewerState } from "./reviewerState.js";

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({
    id: "r1",
    name: "API reviewer",
    channelId: "C1",
    accuracyWatch: { cadence: "daily", dropPoints: 10 },
    ...over,
  })!;
}

function fake(sets: Partial<SlackBenchmarkSetSummary>[] = [{ id: "s1", cases: 3 }]) {
  let clock = Date.parse("2026-11-10T12:00:00Z");
  const started: { setId: string; label?: unknown }[] = [];
  const posts: string[] = [];
  const runs = new Map<string, SlackBenchmarkRunWithScore>();
  let cap: string | undefined;
  let busy = false;
  const host: AccuracyWatchHost = {
    now: () => clock,
    postToChannel: async (_reviewer, text) => {
      posts.push(text);
      return "1.0";
    },
    benchmarks: {
      listSets: async () =>
        sets.map((row, i) => ({
          name: `Set ${row.id}`,
          createdAt: "x",
          updatedAt: `2026-01-0${i + 1}`,
          cases: 0,
          expected: 0,
          ...row,
        })) as SlackBenchmarkSetSummary[],
      startRun: async (_id, setId, input = {}) => {
        if (busy) throw new SlackBenchmarkError("This set is already running", 409);
        started.push({ setId, label: input.label });
        const id = `run${started.length}`;
        runs.set(id, { id, setId, setName: "Core", status: "running", score: {} } as never);
        return runs.get(id)!;
      },
      getRun: async (_id, _setId, runId) => {
        const run = runs.get(runId);
        if (!run) throw new SlackBenchmarkError("No such run", 404);
        return run;
      },
      dailyCapReached: async () => cap,
    },
  };
  const finish = (runId: string, recall: number, precisionProxy: number, status = "done") => {
    const run = runs.get(runId)!;
    runs.set(runId, { ...run, status, score: { ran: 3, recall, precisionProxy } } as never);
  };
  return {
    host,
    started,
    runs,
    posts,
    finish,
    advance: (ms: number) => (clock += ms),
    setCap: (value: string | undefined) => (cap = value),
    setBusy: (value: boolean) => (busy = value),
  };
}

describe("accuracy watch tick", () => {
  it("resets the comparison for edited expectations even on the same SHA", async () => {
    const f = fake(),
      r = reviewer(),
      rs: ReviewerState = { channelId: "C1", reviewed: {} };
    for (const n of [1, 2]) {
      await tickAccuracyWatch(f.host, r, rs);
      const id = "run" + n;
      f.finish(id, n === 1 ? 1 : 0, 1);
      f.runs.get(id)!.cases = [
        {
          caseId: "a",
          pr: "repo#1",
          url: "url",
          headSha: "abc",
          status: "done",
          expected: [{ id: "a", note: "intent", source: "manual", path: "a", line: n }],
        },
      ];
      await tickAccuracyWatch(f.host, r, rs);
      f.advance(DAY);
    }
    expect(f.posts).toEqual([]);
    expect(rs.accuracyWatch?.results?.[1]?.version).not.toBe(
      rs.accuracyWatch?.results?.[0]?.version,
    );
  });
  it("does nothing while off", async () => {
    const f = fake();
    const rs = { channelId: "C1", reviewed: {} } as ReviewerState;
    expect(await tickAccuracyWatch(f.host, reviewer({ accuracyWatch: {} }), rs)).toBe(false);
    expect(rs.accuracyWatch).toBeUndefined();
  });

  it("runs on schedule, records the score, and alerts once on a drop", async () => {
    const f = fake([
      { id: "old", cases: 2 },
      { id: "empty", cases: 0 },
      { id: "s1", cases: 3 },
    ]);
    const r = reviewer();
    const rs = { channelId: "C1", reviewed: {} } as ReviewerState;
    expect(await tickAccuracyWatch(f.host, r, rs)).toBe(true);
    // The newest set with cases.
    expect(f.started).toEqual([{ setId: "s1", label: "Accuracy watch" }]);
    expect(rs.accuracyWatch?.pending?.runId).toBe("run1");
    // Still running: nothing changes, no second run.
    expect(await tickAccuracyWatch(f.host, r, rs)).toBe(false);
    f.finish("run1", 0.8, 0.7);
    expect(await tickAccuracyWatch(f.host, r, rs)).toBe(true);
    expect(rs.accuracyWatch?.results?.[0]).toMatchObject({
      status: "done",
      recall: 0.8,
      precision: 0.7,
      setName: "Core",
    });
    expect(f.posts).toEqual([]);
    // Not due again until a day later.
    f.advance(DAY - MIN);
    await tickAccuracyWatch(f.host, r, rs);
    expect(f.started).toHaveLength(1);
    f.advance(MIN);
    await tickAccuracyWatch(f.host, r, rs);
    expect(f.started).toHaveLength(2);
    f.finish("run2", 0.6, 0.68);
    await tickAccuracyWatch(f.host, r, rs);
    expect(rs.accuracyWatch?.results?.[1]?.drops).toEqual([
      { metric: "recall", from: 0.8, to: 0.6, points: 20 },
    ]);
    expect(f.posts).toHaveLength(1);
    expect(f.posts[0]).toContain("*API reviewer* got less accurate on its scheduled run");
    expect(rs.accuracyWatch?.digestNote).toContain("recall 80% → 60%");
    await tickAccuracyWatch(f.host, r, rs);
    expect(f.posts).toHaveLength(1);
  });

  it("runs about 10 minutes after the prompt or model changes", async () => {
    const f = fake();
    const rs = { channelId: "C1", reviewed: {} } as ReviewerState;
    const r = reviewer();
    await tickAccuracyWatch(f.host, r, rs);
    f.finish("run1", 0.8, 0.8);
    await tickAccuracyWatch(f.host, r, rs);
    const changed = reviewer({ prompt: "Be stricter." });
    f.advance(MIN);
    expect(await tickAccuracyWatch(f.host, changed, rs)).toBe(true);
    expect(rs.accuracyWatch?.changedAt).toBeDefined();
    f.advance(9 * MIN);
    await tickAccuracyWatch(f.host, changed, rs);
    expect(f.started).toHaveLength(1);
    f.advance(MIN);
    await tickAccuracyWatch(f.host, changed, rs);
    expect(f.started.at(-1)).toEqual({ setId: "s1", label: "Accuracy watch (after a change)" });
    expect(rs.accuracyWatch?.changedAt).toBeUndefined();
    // Without onChange a change doesn't start a run.
    const f2 = fake();
    const rs2 = { channelId: "C1", reviewed: {} } as ReviewerState;
    const quiet = reviewer({ accuracyWatch: { cadence: "weekly", onChange: false } });
    await tickAccuracyWatch(f2.host, quiet, rs2);
    f2.finish("run1", 0.8, 0.8);
    await tickAccuracyWatch(f2.host, quiet, rs2);
    f2.advance(20 * MIN);
    await tickAccuracyWatch(
      f2.host,
      reviewer({ prompt: "x", accuracyWatch: { cadence: "weekly", onChange: false } }),
      rs2,
    );
    expect(f2.started).toHaveLength(1);
  });

  it("skips without cases, at the daily cap, or with the set busy, and records why", async () => {
    const none = fake([{ id: "e", cases: 0 }]);
    const rs = { channelId: "C1", reviewed: {} } as ReviewerState;
    await tickAccuracyWatch(none.host, reviewer(), rs);
    expect(rs.accuracyWatch?.results?.[0]).toMatchObject({
      status: "skipped",
      note: "No benchmark cases",
    });
    expect(rs.accuracyWatch?.scheduledAt).toBeDefined();
    // Recorded once per period, not every poll.
    await tickAccuracyWatch(none.host, reviewer(), rs);
    expect(rs.accuracyWatch?.results).toHaveLength(1);

    const capped = fake();
    capped.setCap("Daily spend cap reached");
    const rs2 = { channelId: "C1", reviewed: {} } as ReviewerState;
    await tickAccuracyWatch(capped.host, reviewer(), rs2);
    expect(capped.started).toEqual([]);
    expect(rs2.accuracyWatch?.results?.[0]).toMatchObject({
      status: "skipped",
      note: "Daily spend cap reached",
    });

    const busy = fake();
    busy.setBusy(true);
    const rs3 = { channelId: "C1", reviewed: {} } as ReviewerState;
    await tickAccuracyWatch(busy.host, reviewer(), rs3);
    expect(rs3.accuracyWatch?.results?.[0]?.note).toBe("The set was already running");
  });

  it("records a deleted run and a budget-stopped run without comparing", async () => {
    const f = fake();
    const rs = { channelId: "C1", reviewed: {} } as ReviewerState;
    await tickAccuracyWatch(f.host, reviewer(), rs);
    rs.accuracyWatch!.pending!.runId = "gone";
    await tickAccuracyWatch(f.host, reviewer(), rs);
    expect(rs.accuracyWatch?.results?.[0]).toMatchObject({ status: "failed" });
    expect(rs.accuracyWatch?.pending).toBeUndefined();
    f.advance(DAY);
    await tickAccuracyWatch(f.host, reviewer(), rs);
    f.finish("run2", 0.1, 0.1, "stopped");
    await tickAccuracyWatch(f.host, reviewer(), rs);
    expect(rs.accuracyWatch?.results?.[1]).toMatchObject({ status: "skipped" });
    expect(f.posts).toEqual([]);
  });

  it("finishes a run started before the watch was turned off", async () => {
    const f = fake();
    const rs = { channelId: "C1", reviewed: {} } as ReviewerState;
    await tickAccuracyWatch(f.host, reviewer(), rs);
    f.finish("run1", 0.5, 0.5);
    await tickAccuracyWatch(f.host, reviewer({ accuracyWatch: {} }), rs);
    expect(rs.accuracyWatch?.results).toHaveLength(1);
  });
});
