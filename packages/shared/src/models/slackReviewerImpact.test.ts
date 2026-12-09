import { describe, expect, it } from "vitest";
import {
  DEFAULT_SLACK_REVIEWER_IMPACT_REPORT,
  parseSlackReviewerImpactReport,
  slackImpactReportDue,
  slackIsoWeek,
} from "./slackReviewerDigest.js";
import {
  formatSlackImpactReport,
  slackImpactPulls,
  slackImpactStats,
  slackImpactTopCatch,
  formatSlackImpactTrends,
  slackImpactFolder,
  slackImpactTrends,
} from "./slackReviewerImpact.js";
import { newSlackReviewer, parseSlackReviewer } from "./slackReviewer.js";
import type { SlackReviewRun } from "./slackReviewRequests.js";
import { addSlackReviewStats, type SlackReviewStatsDay } from "./slackReviewStats.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// Friday 4 December 2026, 16:30 local.
const FRIDAY = new Date(2026, 11, 4, 16, 30);
const NOW = FRIDAY.getTime();

function run(over: Partial<SlackReviewRun> = {}): SlackReviewRun {
  return {
    reviewerId: "r1",
    pr: "acme/api#482",
    url: "https://github.com/acme/api/pull/482",
    outcome: "changesRequested",
    at: new Date(NOW - DAY).toISOString(),
    ...over,
  };
}

describe("impactReport config", () => {
  it("defaults to off on Friday at 16:00", () => {
    expect(parseSlackReviewerImpactReport(undefined)).toEqual(DEFAULT_SLACK_REVIEWER_IMPACT_REPORT);
    expect(DEFAULT_SLACK_REVIEWER_IMPACT_REPORT).toEqual({
      enabled: false,
      weekday: 5,
      time: "16:00",
    });
  });

  it("validates the weekday and time", () => {
    expect(parseSlackReviewerImpactReport({ enabled: true, weekday: "1", time: "8:5" })).toEqual({
      enabled: true,
      weekday: 1,
      time: "08:05",
    });
    expect(parseSlackReviewerImpactReport({ enabled: "yes", weekday: 7, time: "25:00" })).toEqual(
      DEFAULT_SLACK_REVIEWER_IMPACT_REPORT,
    );
    expect(parseSlackReviewerImpactReport({ weekday: 2.5 }).weekday).toBe(5);
    expect(parseSlackReviewerImpactReport({ weekday: 0 }).weekday).toBe(0);
  });

  it("is off for saved reviewers and on for new ones", () => {
    expect(parseSlackReviewer({ id: "r1", channelId: "C1" })!.impactReport.enabled).toBe(false);
    expect(newSlackReviewer("r2").impactReport).toEqual({
      enabled: true,
      weekday: 5,
      time: "16:00",
      trends: true,
    });
    expect(parseSlackReviewer({ id: "r1", channelId: "C1" })!.impactReport.trends).toBeUndefined();
  });
});

describe("slackIsoWeek", () => {
  it("numbers weeks from the week with the year's first Thursday", () => {
    expect(slackIsoWeek(new Date(2026, 11, 4))).toBe("2026-W49");
    expect(slackIsoWeek(new Date(2026, 11, 7))).toBe("2026-W50"); // Monday
    expect(slackIsoWeek(new Date(2026, 11, 6, 23, 59))).toBe("2026-W49"); // Sunday
    expect(slackIsoWeek(new Date(2021, 0, 3))).toBe("2020-W53");
    expect(slackIsoWeek(new Date(2024, 11, 30))).toBe("2025-W01");
  });
});

describe("slackImpactReportDue", () => {
  const on = { enabled: true, weekday: 5, time: "16:00" };
  it("is due from the weekday and time until the week ends, once a week", () => {
    expect(slackImpactReportDue(on, FRIDAY, undefined)).toBe(true);
    expect(slackImpactReportDue(on, new Date(2026, 11, 4, 15, 59), undefined)).toBe(false);
    expect(slackImpactReportDue(on, new Date(2026, 11, 3, 18), undefined)).toBe(false);
    // Missed on Friday: Saturday and Sunday still count for this week.
    expect(slackImpactReportDue(on, new Date(2026, 11, 6, 9), undefined)).toBe(true);
    expect(slackImpactReportDue(on, FRIDAY, "2026-W49")).toBe(false);
    expect(slackImpactReportDue(on, FRIDAY, "2026-W48")).toBe(true);
    // A new week starts on Monday: not due before Friday again.
    expect(slackImpactReportDue(on, new Date(2026, 11, 7, 9), "2026-W49")).toBe(false);
    expect(slackImpactReportDue({ ...on, enabled: false }, FRIDAY, undefined)).toBe(false);
  });

  it("treats Sunday as the last day of the week", () => {
    const sunday = { enabled: true, weekday: 0, time: "10:00" };
    expect(slackImpactReportDue(sunday, FRIDAY, undefined)).toBe(false);
    expect(slackImpactReportDue(sunday, new Date(2026, 11, 6, 10), undefined)).toBe(true);
  });
});

function ledger(): SlackReviewStatsDay[] {
  let days: SlackReviewStatsDay[] = [];
  // The week before: 5 reviews, 10 findings, 3 false positives.
  days = addSlackReviewStats(
    days,
    {
      reviews: 5,
      posted: { major: 10 },
      dismissed: { "false-positive": { major: 3 } },
      usd: 1,
    },
    NOW - 8 * DAY,
  );
  // This week.
  days = addSlackReviewStats(
    days,
    {
      reviews: 12,
      failed: 1,
      posted: { blocker: 1, major: 4, minor: 5 },
      dismissed: { "false-positive": { minor: 2 } },
      resolved: 3,
      up: 31,
      down: 4,
      usd: 3.1,
    },
    NOW - DAY,
  );
  return days;
}

describe("slackImpactStats", () => {
  it("sums this week and the week before separately", () => {
    const week = slackImpactStats(ledger(), NOW);
    expect(week.reviews).toBe(12);
    expect(week.postedTotal).toBe(10);
    expect(week.precisionAll).toBeCloseTo(0.8);
    const prior = slackImpactStats(ledger(), NOW, 1);
    expect(prior.reviews).toBe(5);
    expect(prior.precisionAll).toBeCloseTo(0.7);
    expect(prior.usd).toBe(1);
  });
});

describe("slackImpactPulls", () => {
  it("counts PRs reviewed to the end in the window, from state and runs", () => {
    const out = slackImpactPulls({
      reviewerId: "r1",
      since: NOW - 7 * DAY,
      until: NOW,
      reviewed: {
        "github.com/acme/api#1": { at: new Date(NOW - DAY).toISOString(), outcome: "clean" },
        "github.com/acme/api#2": { at: new Date(NOW - DAY).toISOString(), outcome: "skipped" },
        "github.com/acme/api#3": { at: new Date(NOW - 9 * DAY).toISOString(), outcome: "clean" },
        "github.com/acme/web#4": { at: new Date(NOW - DAY).toISOString(), outcome: "commented" },
      },
      runs: [
        run(),
        run({ url: "https://github.com/acme/api/pull/1" }),
        run({ reviewerId: "r2", url: "https://github.com/acme/other/pull/9" }),
        run({ dryRun: true, url: "https://github.com/acme/api/pull/8" }),
        run({ outcome: "failed", url: "https://github.com/acme/api/pull/7" }),
      ],
    });
    expect(out).toEqual({ pulls: 3, repos: ["acme/api", "acme/web"] });
  });
});

describe("slackImpactTopCatch", () => {
  const base = { reviewerId: "r1", since: NOW - 7 * DAY, until: NOW };
  const blocker = {
    path: "src/auth.ts",
    line: 10,
    severity: "blocker" as const,
    body: "Token refresh can race with logout. The old token is reused.",
  };
  const major = {
    path: "src/a.ts",
    line: 3,
    severity: "major" as const,
    body: "Missing await on save.",
  };

  it("prefers blockers, then fixed ones, then the newest", () => {
    const runs = [
      run({ url: "https://github.com/acme/web/pull/9", findings: [major] }),
      run({ findings: [blocker], at: new Date(NOW - 2 * DAY).toISOString() }),
    ];
    expect(slackImpactTopCatch({ ...base, runs })).toEqual({
      label: "acme/api#482",
      url: "https://github.com/acme/api/pull/482",
      severity: "blocker",
      text: "Token refresh can race with logout.",
    });
    const fixes = [
      {
        path: "src/auth.ts",
        severity: "blocker" as const,
        body: "Token refresh can race with logout.",
        pr: "acme/api#482",
        at: new Date(NOW).toISOString(),
      },
    ];
    expect(slackImpactTopCatch({ ...base, runs, fixes })?.fixed).toBe(true);
  });

  it("leaves out dismissed findings, other reviewers and old runs", () => {
    expect(
      slackImpactTopCatch({
        ...base,
        runs: [run({ findings: [blocker] })],
        dismissed: { "github.com/acme/api#482": [blocker] },
      }),
    ).toBeUndefined();
    expect(
      slackImpactTopCatch({ ...base, runs: [run({ reviewerId: "r2", findings: [blocker] })] }),
    ).toBeUndefined();
    expect(
      slackImpactTopCatch({
        ...base,
        runs: [run({ findings: [blocker], at: new Date(NOW - 8 * DAY).toISOString() })],
      }),
    ).toBeUndefined();
    expect(
      slackImpactTopCatch({
        ...base,
        runs: [run({ findings: [{ ...blocker, severity: "minor" }] })],
      }),
    ).toBeUndefined();
  });
});

describe("formatSlackImpactReport", () => {
  it("writes every line it has numbers for, with week-over-week changes", () => {
    const text = formatSlackImpactReport({
      week: slackImpactStats(ledger(), NOW),
      prior: slackImpactStats(ledger(), NOW, 1),
      pulls: 9,
      repos: ["acme/api", "acme/web"],
      topCatch: {
        label: "acme/api#482",
        url: "https://github.com/acme/api/pull/482",
        severity: "blocker",
        text: "Token refresh can race with logout",
        fixed: true,
      },
    });
    expect(text).toBe(
      [
        ":bar_chart: *Review impact this week* · acme/api, acme/web",
        "• 12 reviews (↑7) · 9 PRs · 1 failed",
        "• Caught 1 blocker, 4 majors, 5 minor/nit · 3 fixed before merge",
        "• Precision 80% (↑10) · 2 dismissed as false positives · 👍 31 / 👎 4",
        "• ~$3.10 spent",
        "Top catch: <https://github.com/acme/api/pull/482|acme/api#482> Token refresh can race with logout (blocker, fixed)",
      ].join("\n"),
    );
  });

  it("leaves out lines and changes it has no numbers for", () => {
    let days: SlackReviewStatsDay[] = [];
    days = addSlackReviewStats(days, { reviews: 1 }, NOW);
    const text = formatSlackImpactReport({ week: slackImpactStats(days, NOW) });
    expect(text).toBe(
      [":bar_chart: *Review impact this week*", "• 1 review", "• No findings posted"].join("\n"),
    );
  });

  it("posts nothing for a week with no review", () => {
    let days: SlackReviewStatsDay[] = [];
    days = addSlackReviewStats(days, { failed: 2, usd: 0.5 }, NOW);
    expect(formatSlackImpactReport({ week: slackImpactStats(days, NOW) })).toBeUndefined();
  });

  it("counts extra repos and escapes text", () => {
    let days: SlackReviewStatsDay[] = [];
    days = addSlackReviewStats(days, { reviews: 2, posted: { major: 1 } }, NOW);
    const text = formatSlackImpactReport({
      week: slackImpactStats(days, NOW),
      repos: ["a/1", "a/2", "a/3", "a/4", "a/5"],
      topCatch: {
        label: "a/1#2",
        url: "https://x/a/1/pull/2",
        severity: "major",
        text: "a < b & c",
      },
    })!;
    expect(text.split("\n")[0]).toBe(":bar_chart: *Review impact this week* · a/1, a/2, a/3, +2");
    expect(text).toContain("• Caught 1 major");
    expect(text).toContain("• Precision 100%");
    expect(text).toContain("a &lt; b &amp; c (major)");
  });
});

describe("impact trends", () => {
  function categoryLedger(): SlackReviewStatsDay[] {
    let days: SlackReviewStatsDay[] = [];
    days = addSlackReviewStats(
      days,
      {
        reviews: 4,
        posted: { major: 8 },
        byCategory: { bug: { posted: 2 }, security: { posted: 5 }, style: { posted: 1 } },
      },
      NOW - 8 * DAY,
    );
    days = addSlackReviewStats(
      days,
      {
        reviews: 6,
        posted: { major: 9 },
        byCategory: {
          bug: { posted: 5 },
          security: { posted: 1 },
          performance: { posted: 3 },
          none: { posted: 4 },
        },
      },
      NOW - DAY,
    );
    return days;
  }
  const bugIn = (path: string) => ({
    path,
    line: 1,
    severity: "major" as const,
    category: "bug" as const,
    body: "x",
  });

  it("lists the busiest categories against last week, where they cluster, and what dropped", () => {
    const stats = categoryLedger();
    const week = slackImpactStats(stats, NOW, 0);
    const prior = slackImpactStats(stats, NOW, 1);
    const runs = [
      run({ findings: [bugIn("src/auth/a.ts"), bugIn("src/auth/b.ts"), bugIn("README.md")] }),
      run({ url: "https://github.com/acme/web/pull/3", findings: [bugIn("lib/x.ts")] }),
      run({ reviewerId: "other", findings: [bugIn("src/auth/c.ts")] }),
    ];
    const trends = slackImpactTrends({
      week,
      prior,
      reviewerId: "r1",
      since: NOW - 7 * DAY,
      until: NOW,
      runs,
    })!;
    expect(trends.top.map((row) => [row.category, row.week, row.prior])).toEqual([
      ["bug", 5, 2],
      ["performance", 3, 0],
      ["security", 1, 5],
    ]);
    expect(trends.top[0]!.area).toEqual({ repo: "acme/api", folder: "src/auth", count: 2 });
    expect(trends.improved).toEqual({ category: "security", week: 1, prior: 5 });

    const text = formatSlackImpactTrends(trends);
    expect(text).toContain("*Trends*");
    expect(text).toContain("not a scoreboard");
    expect(text).toContain("• _bug_ 5 (↑3), mostly in acme/api `src/auth` (2)");
    expect(text).toContain("• _performance_ 3 (new)");
    expect(text).toContain("• Fewer _security_ findings: 1, down from 5");
    expect(text).not.toContain("alice");
  });

  it("is left out of the post when off or empty", () => {
    expect(formatSlackImpactTrends(undefined)).toBe("");
    const empty = slackImpactStats([], NOW, 0);
    expect(
      slackImpactTrends({ week: empty, reviewerId: "r1", since: 0, until: NOW }),
    ).toBeUndefined();
    const week = slackImpactStats(categoryLedger(), NOW, 0);
    const withTrends = formatSlackImpactReport({
      week,
      trends: { top: [{ category: "bug", week: 5, prior: 5 }] },
    })!;
    expect(withTrends).toContain("• _bug_ 5 (=)");
    expect(formatSlackImpactReport({ week })).not.toContain("Trends");
  });

  it("groups by a container folder's child, else the first folder", () => {
    expect(slackImpactFolder("src/auth/refresh.ts")).toBe("src/auth");
    expect(slackImpactFolder("packages/shared/src/x.ts")).toBe("packages/shared");
    expect(slackImpactFolder("docs/guide.md")).toBe("docs");
    expect(slackImpactFolder("README.md")).toBe("");
  });
});
