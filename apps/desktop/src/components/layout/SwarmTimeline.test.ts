import { describe, expect, it } from "vitest";
import type { SwarmHistoryEntry } from "@/lib/swarmMetrics";
import { timelineLanes } from "./SwarmTimeline";

const entry = (start: number, end: number): SwarmHistoryEntry => ({
  key: `${start}`,
  title: "t",
  kind: "agent",
  ok: true,
  start,
  end,
  target: { type: "session", id: "s" },
});

describe("timelineLanes", () => {
  it("stacks overlapping runs and reuses free lanes, up to three", () => {
    expect(timelineLanes([entry(0, 10), entry(5, 15), entry(12, 20)])).toEqual([0, 1, 0]);
    expect(timelineLanes([entry(0, 10), entry(1, 10), entry(2, 10), entry(3, 10)])).toEqual([
      0, 1, 2, 2,
    ]);
  });
});
