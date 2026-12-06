import { describe, expect, it } from "vitest";
import type { SlackReviewerStats, SlackReviewRun } from "@locus/shared";
import {
  budgetLevel,
  money,
  pollLabel,
  reviewerAttention,
  reviewerFailing,
} from "./SlackReviewerInsights";

const stats = (over: Partial<SlackReviewerStats>): SlackReviewerStats =>
  ({ days: 30, reviews: 0, failed: 0, ...over }) as SlackReviewerStats;

const failedRun = { outcome: "failed" } as SlackReviewRun;

describe("budgetLevel", () => {
  it("warns from 80% of the cap and is over at the cap", () => {
    expect(budgetLevel(1, undefined)).toBe("ok");
    expect(budgetLevel(3.99, 5)).toBe("ok");
    expect(budgetLevel(4, 5)).toBe("warn");
    expect(budgetLevel(5, 5)).toBe("over");
    expect(budgetLevel(6, 5)).toBe("over");
  });
});

describe("money", () => {
  it("keeps tiny amounts readable", () => {
    expect(money(0)).toBe("$0.00");
    expect(money(0.0042)).toBe("$0.0042");
    expect(money(3.1)).toBe("$3.10");
  });
});

describe("pollLabel", () => {
  it("names events, polling and quiet hours", () => {
    expect(pollLabel(undefined)).toBeUndefined();
    expect(pollLabel({ events: true })).toBe("Live events");
    expect(pollLabel({ events: false, channelMs: 20_000 })).toBe("Polling every 20s");
    expect(pollLabel({ events: false, channelMs: 300_000, offHours: true })).toBe(
      "Polling every 5m · quiet hours",
    );
    expect(pollLabel({ events: false, autoReviewMs: 60_000 })).toBe("Checking open PRs every 1m");
  });
});

describe("reviewerFailing", () => {
  it("flags a failed last run or a quarter of reviews failing, with enough reviews", () => {
    expect(reviewerFailing({ lastRun: failedRun })).toBe(true);
    expect(reviewerFailing({ stats: stats({ reviews: 1, failed: 1 }) })).toBe(false);
    expect(reviewerFailing({ stats: stats({ reviews: 3, failed: 1 }) })).toBe(true);
    expect(reviewerFailing({ stats: stats({ reviews: 9, failed: 1 }) })).toBe(false);
  });
});

describe("reviewerAttention", () => {
  it("lists setup gaps first, then enabled reviewers that are failing", () => {
    const rows = reviewerAttention([
      { id: "a", name: "A", enabled: true, data: { lastRun: failedRun } },
      { id: "b", name: "B", enabled: true, missing: "channel", data: {} },
      { id: "c", name: "C", enabled: false, data: { lastRun: failedRun } },
      { id: "d", name: "D", enabled: true, missing: "model", data: {} },
      { id: "e", name: "E", enabled: true, data: {} },
    ]);
    expect(rows.map((row) => [row.reviewerId, row.label])).toEqual([
      ["b", "needs a channel"],
      ["d", "needs a model"],
      ["a", "last review failed"],
    ]);
  });
});
