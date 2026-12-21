import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import {
  formatSlackRecommendations,
  slackReviewerRecommendations,
  slackReviewSignals,
} from "./slackReviewerRecommend.js";
import { slackReviewStatsFromRun, summarizeSlackReviewStats } from "./slackReviewStats.js";

describe("slackReviewSignals", () => {
  it("reads CI, budget, UI and API signals from what the review already has", () => {
    expect(
      slackReviewSignals({
        checks: [{ name: "test", status: "failure" }] as never,
        omitted: 2,
        files: [
          {
            path: "web/Button.tsx",
            patch: "@@\n-export function Button() {\n+export function Button(p) {",
          },
        ],
      }),
    ).toEqual({ ciFailing: true, overBudget: true, uiFiles: true, apiChanges: true });
    expect(
      slackReviewSignals({
        checks: [{ name: "test", status: "success" }] as never,
        omitted: 0,
        files: [
          { path: "src/a.test.tsx", patch: "+export const x = 1" },
          { path: "src/b.go", patch: "+func helper() {}" },
        ],
      }),
    ).toEqual({});
    expect(
      slackReviewSignals({ omitted: 0, files: [{ path: "src/lib.rs", patch: "+pub fn go() {}" }] }),
    ).toEqual({ apiChanges: true });
  });
});

describe("slackReviewerRecommendations", () => {
  const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" })!;
  const stats = (reviews: number, signals: Record<string, number>) => ({
    reviews,
    days: 30,
    signals,
  });

  it("waits for enough reviews and a common enough signal", () => {
    expect(slackReviewerRecommendations(reviewer, stats(9, { ciFailing: 9 }))).toEqual([]);
    expect(slackReviewerRecommendations(reviewer, stats(20, { ciFailing: 3 }))).toEqual([]);
    const tips = slackReviewerRecommendations(reviewer, stats(20, { ciFailing: 6, overBudget: 4 }));
    expect(tips.map((tip) => tip.id)).toEqual(["ciFailing", "overBudget"]);
    expect(tips[0]).toMatchObject({
      evidence: { hits: 6, reviews: 20, days: 30 },
      patch: { ciContext: true, ciFailures: { enabled: true } },
    });
    expect(tips[0]!.reason).toMatch(/^6 of the last 20 reviews/);
  });

  it("skips features already on and tips the operator hid", () => {
    const on = parseSlackReviewer({
      id: "r",
      channelId: "C1",
      splitLargePrs: true,
      visualCheck: { enabled: true },
      hiddenTips: ["apiChanges", "apiChanges", " "],
    })!;
    expect(on.hiddenTips).toEqual(["apiChanges"]);
    expect(
      slackReviewerRecommendations(
        on,
        stats(10, { overBudget: 5, uiFiles: 5, apiChanges: 5, ciFailing: 5 }),
      ).map((tip) => tip.id),
    ).toEqual(["ciFailing"]);
  });

  it("formats at most one tip for the digest", () => {
    const tips = slackReviewerRecommendations(reviewer, stats(10, { ciFailing: 5, uiFiles: 5 }));
    const text = formatSlackRecommendations(tips);
    expect(text).toMatch(/^\*Tip: turn on Explain why CI failed\.\*/);
    expect(text.split("\n")).toHaveLength(1);
    expect(formatSlackRecommendations([])).toBe("");
  });

  it("counts a run's signals in the ledger", () => {
    const delta = slackReviewStatsFromRun({
      reviewerId: "r",
      pr: "a#1",
      url: "u",
      outcome: "clean",
      at: "2026-12-01T00:00:00Z",
      signals: { ciFailing: true, uiFiles: true },
    });
    expect(delta?.signals).toEqual({ ciFailing: 1, uiFiles: 1 });
    const now = Date.parse("2026-12-01T12:00:00Z");
    const summary = summarizeSlackReviewStats([{ day: "2026-12-01", ...delta }], { now });
    expect(summary.signals).toEqual({ ciFailing: 1, uiFiles: 1 });
  });
});
