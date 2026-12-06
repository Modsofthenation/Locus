import { describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "./slackReviewer.js";
import {
  slackReviewAccuracyHintList,
  slackReviewHintPatch,
  slackReviewStatsDay,
  summarizeSlackReviewStats,
  type SlackReviewStatsDay,
} from "./slackReviewStats.js";
import {
  addSlackReviewTuneEntry,
  planSlackReviewAutoTune,
  slackReviewTuneEntry,
  slackReviewTuneRevertPatch,
  SLACK_REVIEW_TUNE_LOG_MAX,
  type SlackReviewTuneEntry,
} from "./slackReviewTune.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-04T12:00:00Z");

function stats(bucket: Omit<SlackReviewStatsDay, "day">) {
  return summarizeSlackReviewStats([{ day: slackReviewStatsDay(NOW), ...bucket }], { now: NOW });
}

const reviewer = (extra: Record<string, unknown> = {}): SlackReviewer =>
  parseSlackReviewer({ id: "r1", channelId: "C1", ...extra })!;

describe("structured accuracy hints", () => {
  it("carries kind, value, evidence and the same text as before", () => {
    const summary = stats({
      byCategory: { style: { posted: 12, "false-positive": 6 }, bug: { posted: 20 } },
      byConfidence: { low: { posted: 12, "false-positive": 6 } },
    });
    expect(slackReviewAccuracyHintList(summary)).toEqual([
      {
        kind: "skipCategory",
        value: "style",
        reason:
          'style findings: 50% precision over 12 posted. Consider adding "style" to Skip categories.',
        evidence: { days: 30, posted: 12, falsePositives: 6, precision: 0.5 },
      },
      {
        kind: "minConfidence",
        value: "medium",
        reason:
          "Low-confidence findings: 50% precision over 12 posted. Consider Minimum confidence: medium.",
        evidence: { days: 30, posted: 12, falsePositives: 6, precision: 0.5 },
      },
    ]);
  });

  it("leaves out hints the reviewer already follows, and patches only what changes", () => {
    const summary = stats({
      byCategory: { style: { posted: 12, "false-positive": 6 } },
      byConfidence: { low: { posted: 12, "false-positive": 6 } },
    });
    const tuned = reviewer({ skipCategories: ["style"], minConfidence: "medium" });
    expect(slackReviewAccuracyHintList(summary, tuned)).toEqual([]);
    const [skip, floor] = slackReviewAccuracyHintList(summary, reviewer());
    expect(slackReviewHintPatch(reviewer({ skipCategories: ["tests"] }), skip!)).toEqual({
      skipCategories: ["tests", "style"],
    });
    expect(slackReviewHintPatch(reviewer(), floor!)).toEqual({ minConfidence: "medium" });
    expect(slackReviewHintPatch(reviewer({ minConfidence: "high" }), floor!)).toEqual({});
  });
});

describe("planSlackReviewAutoTune", () => {
  const lowStyle = stats({ byCategory: { style: { posted: 20, "false-positive": 10 } } });

  it("applies the worst eligible hint below 60% precision, never bug or security", () => {
    const summary = stats({
      byCategory: {
        style: { posted: 20, "false-positive": 9 },
        design: { posted: 10, "false-positive": 6 },
        security: { posted: 10, "false-positive": 9 },
      },
    });
    const plan = planSlackReviewAutoTune({
      reviewer: reviewer(),
      stats: summary,
      log: [],
      now: NOW,
    });
    expect(plan.hint).toMatchObject({ kind: "skipCategory", value: "design" });
    expect(plan.held).toBeUndefined();
  });

  it("shows the hint at 65% but doesn't auto-apply it (hysteresis)", () => {
    const summary = stats({ byCategory: { style: { posted: 20, "false-positive": 7 } } });
    expect(slackReviewAccuracyHintList(summary)).toHaveLength(1);
    expect(
      planSlackReviewAutoTune({ reviewer: reviewer(), stats: summary, log: [], now: NOW }),
    ).toEqual({});
  });

  it("changes at most one setting a week", () => {
    const log: SlackReviewTuneEntry[] = [
      {
        id: "t1",
        at: new Date(NOW - 3 * DAY).toISOString(),
        by: "auto-tune",
        kind: "minConfidence",
        value: "medium",
        from: "low",
        reason: "",
        evidence: { days: 30, posted: 10, falsePositives: 5, precision: 0.5 },
      },
    ];
    const plan = planSlackReviewAutoTune({ reviewer: reviewer(), stats: lowStyle, log, now: NOW });
    expect(plan.hint).toMatchObject({ value: "style" });
    expect(plan.held).toContain("one setting a week");
    expect(plan.nextAt).toBe(new Date(NOW + 4 * DAY).toISOString());
    // A hand-applied change doesn't count against the week.
    const manual = [{ ...log[0]!, by: "settings" }];
    expect(
      planSlackReviewAutoTune({ reviewer: reviewer(), stats: lowStyle, log: manual, now: NOW })
        .held,
    ).toBeUndefined();
    const later = planSlackReviewAutoTune({
      reviewer: reviewer(),
      stats: lowStyle,
      log,
      now: NOW + 5 * DAY,
    });
    expect(later.held).toBeUndefined();
  });

  it("doesn't apply again what someone reverted in the last 30 days", () => {
    const entry = slackReviewTuneEntry(reviewer(), slackReviewAccuracyHintList(lowStyle)[0]!, {
      id: "t1",
      at: new Date(NOW - 40 * DAY).toISOString(),
      by: "auto-tune",
    })!;
    const log = [
      { ...entry, revertedAt: new Date(NOW - 10 * DAY).toISOString(), revertedBy: "me" },
    ];
    const plan = planSlackReviewAutoTune({ reviewer: reviewer(), stats: lowStyle, log, now: NOW });
    expect(plan.hint).toBeUndefined();
    expect(plan.held).toContain("Reverted");
    expect(
      planSlackReviewAutoTune({ reviewer: reviewer(), stats: lowStyle, log, now: NOW + 21 * DAY })
        .hint,
    ).toMatchObject({ value: "style" });
  });

  it("needs 10 findings", () => {
    const few = stats({ byCategory: { style: { posted: 9, "false-positive": 9 } } });
    expect(
      planSlackReviewAutoTune({ reviewer: reviewer(), stats: few, log: [], now: NOW }),
    ).toEqual({});
  });
});

describe("tune log and revert", () => {
  it("records the previous floor and reverts only an unchanged setting", () => {
    const summary = stats({ byConfidence: { medium: { posted: 10, "false-positive": 5 } } });
    const hint = slackReviewAccuracyHintList(summary)[0]!;
    const before = reviewer({ minConfidence: "medium" });
    const entry = slackReviewTuneEntry(before, hint, { id: "t1", at: "x", by: "auto-tune" })!;
    expect(entry).toMatchObject({ kind: "minConfidence", value: "high", from: "medium" });
    expect(slackReviewTuneRevertPatch(reviewer({ minConfidence: "high" }), entry)).toEqual({
      minConfidence: "medium",
    });
    expect(slackReviewTuneRevertPatch(reviewer({ minConfidence: "low" }), entry)).toContain(
      "Minimum confidence is low now",
    );
    const skip = { kind: "skipCategory" as const, value: "style" as const };
    expect(
      slackReviewTuneRevertPatch(reviewer({ skipCategories: ["style", "tests"] }), skip),
    ).toEqual({ skipCategories: ["tests"] });
    expect(typeof slackReviewTuneRevertPatch(reviewer(), skip)).toBe("string");
    expect(slackReviewTuneEntry(reviewer({ minConfidence: "high" }), hint, entry)).toBeUndefined();
  });

  it("keeps the newest entries", () => {
    let log: SlackReviewTuneEntry[] = [];
    for (let i = 0; i < SLACK_REVIEW_TUNE_LOG_MAX + 5; i++) {
      log = addSlackReviewTuneEntry(log, { ...({} as SlackReviewTuneEntry), id: `t${i}` });
    }
    expect(log).toHaveLength(SLACK_REVIEW_TUNE_LOG_MAX);
    expect(log[0]!.id).toBe(`t${SLACK_REVIEW_TUNE_LOG_MAX + 4}`);
  });
});
