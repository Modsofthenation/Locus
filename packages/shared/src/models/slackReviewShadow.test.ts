import { describe, expect, it } from "vitest";
import { parseSlackReviewer, parseSlackReviewerShadows } from "./slackReviewer.js";
import {
  noteSlackShadowOutcome,
  pruneSlackShadowRecords,
  slackShadowCommentWindow,
  slackShadowFindings,
  slackShadowRecentRows,
  slackShadowSpentToday,
  summarizeSlackShadows,
  SLACK_SHADOW_RECORDS_MAX,
  type SlackShadowRecord,
} from "./slackReviewShadow.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-04T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("parseSlackReviewerShadows", () => {
  it("defaults, bounds, and parses the override like saved settings", () => {
    const rows = parseSlackReviewerShadows([
      {
        id: "cheap",
        name: "  Cheaper   model ",
        override: { model: "claude-haiku", maxComments: 500, autoReview: true, providerId: "" },
        sampleRate: 1.7,
        maxUsdPerDay: 0,
      },
      { id: "cheap", override: { minSeverity: "major" }, sampleRate: 0.25, maxUsdPerDay: 3 },
      { name: "third" },
    ]);
    expect(rows).toEqual([
      {
        id: "cheap",
        name: "Cheaper model",
        // maxComments clamped to 50; autoReview isn't an override key; empty provider = default.
        override: { model: "claude-haiku", maxComments: 50, providerId: "" },
        sampleRate: 1,
        maxUsdPerDay: 0.05,
      },
      {
        id: "shadow-2",
        name: "Shadow 2",
        override: { minSeverity: "major" },
        sampleRate: 0.25,
        maxUsdPerDay: 3,
      },
    ]);
    expect(parseSlackReviewerShadows("nope")).toEqual([]);
    const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    expect(reviewer.shadows).toEqual([]);
    expect(reviewer.autoTune).toBe("off");
    expect(parseSlackReviewer({ id: "r1", autoTune: "apply" })!.autoTune).toBe("apply");
    expect(parseSlackReviewer({ id: "r1", autoTune: "always" })!.autoTune).toBe("off");
  });
});

function record(extra: Partial<SlackShadowRecord> = {}): SlackShadowRecord {
  return {
    id: "s1",
    pr: "github.com/acme/api#7",
    label: "acme/api#7",
    url: "https://github.com/acme/api/pull/7",
    headSha: "abc1234",
    at: iso(NOW - DAY),
    live: {
      status: "done",
      usd: 0.1,
      findings: slackShadowFindings([
        { path: "a.ts", line: 10, severity: "major", body: "Null deref" },
        { path: "a.ts", line: 80, severity: "nit", category: "style", body: "Rename" },
      ]),
    },
    shadows: {
      cheap: {
        status: "done",
        usd: 0.02,
        at: iso(NOW - DAY),
        findings: slackShadowFindings([
          { path: "a.ts", line: 12, severity: "major", body: "Null deref here" },
          { path: "b.ts", line: 5, severity: "minor", body: "Missing await" },
        ]),
      },
    },
    ...extra,
  };
}

describe("shadow scoring", () => {
  it("scores live and shadow against the same dismissals, fixes, votes and human comments", () => {
    const records = [record()];
    // The live #2 was a false positive, #1 was fixed and voted up.
    noteSlackShadowOutcome(
      records,
      "github.com/acme/api#7",
      { path: "a.ts", line: 80 },
      "false-positive",
      iso(NOW),
    );
    noteSlackShadowOutcome(
      records,
      "github.com/acme/api#7",
      { path: "a.ts", line: 10 },
      "resolved",
      iso(NOW),
    );
    noteSlackShadowOutcome(
      records,
      "github.com/acme/api#7",
      { path: "a.ts", line: 10 },
      "up",
      iso(NOW),
    );
    expect(
      noteSlackShadowOutcome(records, "github.com/acme/api#8", { path: "a.ts" }, "up", iso(NOW)),
    ).toBe(false);
    records[0]!.comments = [
      { path: "b.ts", line: 7, author: "bob", at: iso(NOW) },
      { path: "c.ts", line: 1, author: "carol", at: iso(NOW) },
    ];
    const summary = summarizeSlackShadows(
      records,
      [{ id: "cheap", name: "Cheap", override: {}, sampleRate: 1, maxUsdPerDay: 1 }],
      { days: 7, now: NOW },
    );
    expect(summary.live).toMatchObject({
      reviews: 1,
      findings: 2,
      humanComments: 2,
      matchedHuman: 0,
      recall: 0,
      falsePositives: 1,
      fixed: 1,
      up: 1,
      down: 0,
      usd: 0.1,
    });
    expect(summary.shadows).toEqual([
      expect.objectContaining({
        shadowId: "cheap",
        name: "Cheap",
        ran: 1,
        failed: 0,
        skipped: 0,
        shadow: expect.objectContaining({
          findings: 2,
          matchedHuman: 1,
          recall: 0.5,
          falsePositives: 0,
          fixed: 1,
          up: 1,
          usd: 0.02,
        }),
      }),
    ]);
  });

  it("compares only records the shadow ran on, keeps removed shadows, and windows by time", () => {
    const old = record({ id: "s0", at: iso(NOW - 20 * DAY) });
    const failed = record({
      id: "s2",
      shadows: { cheap: { status: "failed", reason: "model error" }, gone: { status: "skipped" } },
    });
    const week = summarizeSlackShadows([old, failed, record({ id: "s3" })], [], {
      days: 7,
      now: NOW,
    });
    expect(week.live.reviews).toBe(2);
    expect(
      week.shadows.map((row) => [row.shadowId, row.name, row.ran, row.failed, row.skipped]),
    ).toEqual([
      ["cheap", "cheap (removed)", 1, 1, 0],
      ["gone", "gone (removed)", 0, 0, 1],
    ]);
    expect(week.shadows[0]!.live.reviews).toBe(1);
    const month = summarizeSlackShadows([old, failed], [], { days: 30, now: NOW });
    expect(month.live.reviews).toBe(2);
  });

  it("bounds records, windows comments to the next review, and sums today's spend", () => {
    const many = Array.from({ length: SLACK_SHADOW_RECORDS_MAX + 10 }, (_, i) =>
      record({ id: `r${i}`, at: iso(NOW - DAY + i) }),
    );
    const kept = pruneSlackShadowRecords(
      [record({ id: "ancient", at: iso(NOW - 40 * DAY) }), ...many],
      NOW,
    );
    expect(kept).toHaveLength(SLACK_SHADOW_RECORDS_MAX);
    expect(kept.some((row) => row.id === "ancient")).toBe(false);
    const first = record({ id: "a", at: iso(NOW - 3 * DAY) });
    const second = record({ id: "b", at: iso(NOW - DAY) });
    expect(slackShadowCommentWindow([first, second], first)).toEqual({
      from: NOW - 3 * DAY,
      to: NOW - DAY,
    });
    expect(slackShadowCommentWindow([first, second], second)).toEqual({ from: NOW - DAY });
    const today = record({ shadows: { cheap: { status: "done", usd: 0.5, at: iso(NOW - 1000) } } });
    expect(slackShadowSpentToday([today, record()], "cheap", NOW)).toBeCloseTo(0.5);
    expect(slackShadowRecentRows([first, second])[0]).toMatchObject({
      id: "b",
      live: { findings: 2, usd: 0.1 },
      shadows: { cheap: { status: "done", findings: 2, usd: 0.02 } },
    });
  });
});
