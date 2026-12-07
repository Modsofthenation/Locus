import { describe, expect, it } from "vitest";
import type { WorkerBoardRow } from "@locus/shared";
import {
  compareCostLabel,
  compareRecordLabel,
  compareTestsLabel,
  compareTimeLabel,
  mergedPullRequestPrompt,
  rowsFromPastWinners,
  discardOthersTitle,
  orderByRank,
  otherAttempts,
} from "./workerCompare";

const row = (id: string): WorkerBoardRow => ({
  id,
  title: id,
  role: id,
  status: "idle",
  providerId: "p",
  model: "m",
  stat: { files: 1, insertions: 1, deletions: 0 },
  commits: 0,
  dirty: 0,
});

describe("workerCompare", () => {
  it("labels test state", () => {
    expect(compareTestsLabel({ tests: "pass" })).toEqual({ text: "Tests pass", tone: "ok" });
    expect(compareTestsLabel({ tests: "fail" })).toEqual({ text: "Tests fail", tone: "danger" });
    expect(compareTestsLabel({})).toEqual({ text: "Tests not run", tone: "muted" });
  });

  it("labels cost", () => {
    expect(compareCostLabel({ usd: 0.123 })).toBe("$0.12");
    expect(compareCostLabel({})).toBe("—");
  });

  it("orders by rank and leaves unranked last", () => {
    const rows = [row("a"), row("b"), row("c")];
    expect(orderByRank(rows, null)).toBe(rows);
    const ordered = orderByRank(rows, {
      source: "model",
      entries: [
        { id: "c", rank: 1, reason: "" },
        { id: "a", rank: 2, reason: "" },
      ],
    });
    expect(ordered.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("lists the others and titles the discard confirm", () => {
    expect(otherAttempts([row("a"), row("b"), row("c")], "b").map((r) => r.id)).toEqual(["a", "c"]);
    expect(discardOthersTitle(3)).toBe("Discard 3 other attempts?");
    expect(discardOthersTitle(1)).toBe("Discard the other attempt?");
  });
});

describe("race learning", () => {
  it("labels time and record", () => {
    expect(compareTimeLabel({ durationMs: 65_000 })).toBe("1m 5s");
    expect(compareTimeLabel({})).toBe("—");
    expect(compareRecordLabel({})).toBeUndefined();
    expect(compareRecordLabel({ pickRecord: { wins: 2, races: 5 } })).toBe("Won 2 of 5 races here");
  });

  it("puts past winners first and keeps the race size", () => {
    const winners = [{ providerId: "claude", model: "opus", wins: 3, races: 4 }];
    const current = [
      { providerId: "a", model: "1" },
      { providerId: "b", model: "2" },
      { providerId: "c", model: "3" },
    ];
    expect(rowsFromPastWinners(winners, current, 3)).toEqual([
      { providerId: "claude", model: "opus" },
      { providerId: "a", model: "1" },
      { providerId: "b", model: "2" },
    ]);
  });

  it("writes a pull request prompt with every attempt", () => {
    const a = { ...row("a"), tests: "pass" as const, usd: 0.5 };
    const b = row("b");
    const prompt = mergedPullRequestPrompt(a, [a, b], (id) => id.toUpperCase());
    expect(prompt).toContain("race of 2 parallel agents");
    expect(prompt).toContain("| a (picked) | P · m | Tests pass | 1 files, +1 −0 | — | $0.50 |");
    expect(prompt).toContain("| b | P · m | Tests not run |");
  });
});
