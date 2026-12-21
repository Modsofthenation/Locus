import { describe, expect, it } from "vitest";
import type { SlackReviewRun } from "./slackReviewer.js";
import {
  addSlackReviewStats,
  mergeSlackReviewStatsDeltas,
  slackReviewAccuracyHints,
  slackReviewFindingStats,
  slackReviewStatsDay,
  slackReviewStatsFromRun,
  summarizeSlackReviewStats,
} from "./slackReviewStats.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-22T12:00:00Z");

const run = (extra: Partial<SlackReviewRun>): SlackReviewRun => ({
  reviewerId: "r1",
  pr: "acme/api#7",
  url: "https://github.com/acme/api/pull/7",
  outcome: "commented",
  at: new Date(NOW).toISOString(),
  ...extra,
});

describe("addSlackReviewStats", () => {
  it("adds into today's bucket, nested counts included, without changing the input", () => {
    const first = addSlackReviewStats(undefined, { reviews: 1, posted: { major: 2 } }, NOW);
    const second = addSlackReviewStats(
      first,
      { reviews: 1, posted: { major: 1, nit: 1 }, dismissed: { "by-design": { nit: 1 } } },
      NOW,
    );
    expect(first).toEqual([{ day: "2026-11-22", reviews: 1, posted: { major: 2 } }]);
    expect(second).toEqual([
      {
        day: "2026-11-22",
        reviews: 2,
        posted: { major: 3, nit: 1 },
        dismissed: { "by-design": { nit: 1 } },
      },
    ]);
  });

  it("starts a new bucket each day and drops buckets past the window", () => {
    let rows = addSlackReviewStats(undefined, { reviews: 1 }, NOW - 95 * DAY);
    rows = addSlackReviewStats(rows, { reviews: 1 }, NOW - 10 * DAY);
    rows = addSlackReviewStats(rows, { up: 1 }, NOW);
    expect(rows.map((row) => row.day)).toEqual(["2026-11-12", "2026-11-22"]);
  });

  it("drops counts that net to zero", () => {
    const rows = addSlackReviewStats(
      addSlackReviewStats(undefined, { up: 1 }, NOW),
      { up: -1 },
      NOW,
    );
    expect(rows).toEqual([{ day: "2026-11-22" }]);
  });
});

describe("slackReviewStatsFromRun", () => {
  it("counts a finished review's findings, verification, resolutions and spend", () => {
    expect(
      slackReviewStatsFromRun(
        run({
          findings: [
            { id: 1, path: "a", line: 1, severity: "major", body: "x" },
            { id: 2, path: "a", line: 2, severity: "nit", body: "y" },
          ],
          verification: { checked: 2, rejected: { major: 1 }, downgraded: 0 },
          resolved: 1,
          usage: { inputTokens: 1000, outputTokens: 50, cachedInputTokens: 400 },
          usd: 0.02,
        }),
      ),
    ).toEqual({
      reviews: 1,
      posted: { major: 1, nit: 1 },
      // No category or confidence on these findings: "none" and "medium".
      byCategory: { none: { posted: 2 } },
      byConfidence: { medium: { posted: 2 } },
      resolved: 1,
      verified: 2,
      rejected: { major: 1 },
      downgraded: 0,
      inputTokens: 1000,
      outputTokens: 50,
      cachedInputTokens: 400,
      usd: 0.02,
    });
  });

  it("counts failures and answers, and ignores dry runs and free skips", () => {
    expect(slackReviewStatsFromRun(run({ outcome: "failed" }))).toEqual({ failed: 1 });
    expect(
      slackReviewStatsFromRun(
        run({ outcome: "answered", usage: { inputTokens: 5, outputTokens: 1 } }),
      ),
    ).toEqual({ answers: 1, inputTokens: 5, outputTokens: 1 });
    expect(slackReviewStatsFromRun(run({ dryRun: true }))).toBeUndefined();
    expect(slackReviewStatsFromRun(run({ outcome: "skipped" }))).toBeUndefined();
  });
});

describe("summarizeSlackReviewStats", () => {
  const buckets = [
    { day: slackReviewStatsDay(NOW - 40 * DAY), reviews: 9, posted: { major: 9 }, usd: 9 },
    {
      day: slackReviewStatsDay(NOW - 13 * DAY),
      reviews: 3,
      posted: { blocker: 1, major: 4, minor: 5 },
      dismissed: { "false-positive": { major: 1, minor: 2 }, "wont-fix": { minor: 1 } },
      resolved: 3,
      verified: 4,
      rejected: { major: 2 },
      downgraded: 1,
      up: 2,
      inputTokens: 10_000,
      outputTokens: 500,
      usd: 1.4,
    },
    {
      day: slackReviewStatsDay(NOW),
      reviews: 1,
      posted: { major: 1 },
      dismissed: { "by-design": { major: 1 } },
      down: 1,
      usd: 0.7,
    },
  ];

  it("derives precision per severity, resolve rate and spend per week over the window", () => {
    const stats = summarizeSlackReviewStats(buckets, { days: 30, now: NOW });
    expect(stats).toMatchObject({
      days: 30,
      since: "2026-10-24",
      reviews: 4,
      posted: { blocker: 1, major: 5, minor: 5 },
      postedTotal: 11,
      dismissed: { "false-positive": 3, "by-design": 1, "wont-fix": 1 },
      falsePositives: { major: 1, minor: 2 },
      precision: { blocker: 1, major: 0.8, minor: 0.6 },
      resolved: 3,
      verified: 4,
      rejected: 2,
      downgraded: 1,
      votes: { up: 2, down: 1 },
      tokens: { input: 10_000, output: 500, cached: 0 },
      usd: 2.1,
    });
    expect(stats.precisionAll).toBeCloseTo(1 - 3 / 11);
    expect(stats.resolveRate).toBeCloseTo(3 / 11);
    // Data spans 14 days of the window: $2.10 over two weeks.
    expect(stats.usdPerWeek).toBeCloseTo(1.05);
  });

  it("doesn't stretch less than a week of data into a week", () => {
    const stats = summarizeSlackReviewStats(buckets.slice(2), { days: 30, now: NOW });
    expect(stats.usdPerWeek).toBeCloseTo(0.7);
  });

  it("is empty but well formed with no data", () => {
    const stats = summarizeSlackReviewStats(undefined, { now: NOW });
    expect(stats).toMatchObject({ days: 30, reviews: 0, postedTotal: 0, precision: {} });
    expect(stats.precisionAll).toBeUndefined();
    expect(stats.resolveRate).toBeUndefined();
    expect(stats.usd).toBeUndefined();
  });

  it("clamps the window to 1–90 days", () => {
    expect(summarizeSlackReviewStats(buckets, { days: 500, now: NOW }).reviews).toBe(13);
    expect(summarizeSlackReviewStats(buckets, { days: 0, now: NOW }).reviews).toBe(1);
  });
});

describe("accuracy by category and confidence", () => {
  const finding = (
    severity: "major" | "minor",
    category: "bug" | "style" | undefined,
    confidence: "high" | "low" | undefined,
  ) => ({ severity, ...(category ? { category } : {}), ...(confidence ? { confidence } : {}) });

  it("counts posted findings from a run by category and confidence", () => {
    expect(
      slackReviewStatsFromRun(
        run({
          findings: [
            { id: 1, path: "a", line: 1, body: "x", ...finding("major", "bug", "high") },
            { id: 2, path: "a", line: 2, body: "y", ...finding("minor", "style", "low") },
            { id: 3, path: "a", line: 3, body: "z", ...finding("minor", "style", undefined) },
          ],
        }),
      ),
    ).toMatchObject({
      byCategory: { bug: { posted: 1 }, style: { posted: 2 } },
      byConfidence: { high: { posted: 1 }, low: { posted: 1 }, medium: { posted: 1 } },
    });
  });

  it("builds compact deltas for dismissals, fixes and per-finding votes, and takes votes back", () => {
    expect(slackReviewFindingStats([finding("major", "bug", "high")], "false-positive")).toEqual({
      byCategory: { bug: { "false-positive": 1 } },
      byConfidence: { high: { "false-positive": 1 } },
    });
    expect(slackReviewFindingStats([finding("minor", undefined, undefined)], "resolved")).toEqual({
      byCategory: { none: { resolved: 1 } },
      byConfidence: { medium: { resolved: 1 } },
    });
    const up = slackReviewFindingStats([finding("major", "bug", "high")], "up");
    expect(up).toEqual({
      byCategory: { bug: { up: 1 } },
      byConfidence: { high: { up: 1 } },
      findingVotes: { major: { up: 1 } },
    });
    expect(slackReviewFindingStats([], "up")).toEqual({});
    // Someone changes 👍 to 👎: the 👍 is taken back, and nothing at zero is stored.
    const changed = mergeSlackReviewStatsDeltas(
      slackReviewFindingStats([finding("major", "bug", "high")], "down"),
      slackReviewFindingStats([finding("major", "bug", "high")], "up", -1),
    );
    const rows = addSlackReviewStats(addSlackReviewStats(undefined, up, NOW), changed, NOW);
    expect(rows).toEqual([
      {
        day: "2026-11-22",
        byCategory: { bug: { down: 1 } },
        byConfidence: { high: { down: 1 } },
        findingVotes: { major: { down: 1 } },
      },
    ]);
  });

  it("summarizes precision, fix rate and votes per category and confidence", () => {
    const buckets = [
      {
        day: slackReviewStatsDay(NOW - 2 * DAY),
        reviews: 2,
        posted: { major: 4, minor: 12 },
        byCategory: { bug: { posted: 4, resolved: 2, up: 1 }, style: { posted: 12 } },
        byConfidence: { high: { posted: 4, resolved: 2 }, low: { posted: 12 } },
      },
      {
        day: slackReviewStatsDay(NOW),
        dismissed: { "false-positive": { minor: 6 }, "by-design": { major: 1 } },
        byCategory: {
          style: { "false-positive": 6, down: 2 },
          bug: { "by-design": 1 },
        },
        byConfidence: { low: { "false-positive": 6, down: 2 }, high: { "by-design": 1, up: 1 } },
        findingVotes: { major: { up: 1 }, minor: { down: 2 } },
      },
    ];
    const stats = summarizeSlackReviewStats(buckets, { days: 30, now: NOW });
    expect(stats.byCategory.bug).toEqual({
      posted: 4,
      dismissed: { "false-positive": 0, "by-design": 1, "wont-fix": 0 },
      resolved: 2,
      up: 1,
      down: 0,
      unacknowledged: 0,
      precision: 1,
      precisionFloor: 1,
      fixRate: 0.5,
    });
    expect(stats.byCategory.style).toMatchObject({
      posted: 12,
      precision: 0.5,
      fixRate: 0,
      down: 2,
    });
    expect(stats.byConfidence.low).toMatchObject({ posted: 12, precision: 0.5 });
    expect(stats.byConfidence.high).toMatchObject({ posted: 4, precision: 1, fixRate: 0.5 });
    expect(stats.findingVotes).toEqual({
      up: 1,
      down: 2,
      bySeverity: { major: { up: 1, down: 0 }, minor: { up: 0, down: 2 } },
    });
    expect(slackReviewAccuracyHints(stats)).toEqual([
      'style findings: 50% precision over 12 posted. Consider adding "style" to Skip categories.',
      "Low-confidence findings: 50% precision over 12 posted. Consider Minimum confidence: medium.",
    ]);
  });

  it("gives no hint below 10 findings posted", () => {
    const stats = summarizeSlackReviewStats(
      [
        {
          day: slackReviewStatsDay(NOW),
          byCategory: { style: { posted: 9, "false-positive": 9 } },
          byConfidence: { low: { posted: 9, "false-positive": 9 } },
        },
      ],
      { now: NOW },
    );
    expect(stats.byCategory.style?.precision).toBe(0);
    expect(slackReviewAccuracyHints(stats)).toEqual([]);
  });

  it("reads ledgers saved before the breakdowns existed", () => {
    const stats = summarizeSlackReviewStats(
      [{ day: slackReviewStatsDay(NOW), reviews: 1, posted: { major: 2 }, up: 1 }],
      { now: NOW },
    );
    expect(stats).toMatchObject({
      postedTotal: 2,
      byCategory: {},
      byConfidence: {},
      findingVotes: { up: 0, down: 0, bySeverity: {} },
    });
    expect(slackReviewAccuracyHints(stats)).toEqual([]);
    // New counts add into an old bucket without disturbing it.
    const rows = addSlackReviewStats(
      [{ day: slackReviewStatsDay(NOW), reviews: 1, posted: { major: 2 } }],
      slackReviewFindingStats([{ severity: "major", category: "bug" }], "resolved"),
      NOW,
    );
    expect(rows[0]).toEqual({
      day: "2026-11-22",
      reviews: 1,
      posted: { major: 2 },
      byCategory: { bug: { resolved: 1 } },
      byConfidence: { medium: { resolved: 1 } },
    });
  });
});

describe("honest precision", () => {
  it("brackets precision with unacknowledged findings and reports spot checks", () => {
    const stats = summarizeSlackReviewStats(
      [
        {
          day: slackReviewStatsDay(NOW),
          posted: { major: 8, minor: 2 },
          dismissed: { "false-positive": { minor: 1 } },
          unacknowledged: { major: 3, minor: 1 },
          byCategory: { bug: { posted: 10, "false-positive": 1, unacknowledged: 4 } },
          spotChecks: { asked: 4, up: 2, down: 1 },
        },
      ],
      { now: NOW },
    );
    expect(stats.precisionAll).toBeCloseTo(0.9);
    expect(stats.unacknowledgedTotal).toBe(4);
    expect(stats.precisionFloor).toBeCloseTo(0.5);
    expect(stats.byCategory.bug).toMatchObject({ unacknowledged: 4, precisionFloor: 0.5 });
    expect(stats.spotChecks).toEqual({ asked: 4, up: 2, down: 1, precision: 2 / 3 });
  });

  it("leaves spot checks out until one is asked", () => {
    const stats = summarizeSlackReviewStats(
      [{ day: slackReviewStatsDay(NOW), posted: { major: 1 } }],
      { now: NOW },
    );
    expect(stats.spotChecks).toBeUndefined();
    expect(stats.precisionFloor).toBe(1);
    expect(stats.unacknowledgedTotal).toBe(0);
  });
});
