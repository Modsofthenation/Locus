import { describe, expect, it } from "vitest";
import {
  addSlackReviewStats,
  parseSlackReviewer,
  type SlackReviewer,
  type SlackReviewRun,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import {
  collectSlackImpact,
  pollSlackImpactReport,
  postSlackImpactReport,
} from "./reviewerImpact.js";
import { autoReviewPostTs, reviewerStateFor, type StateFile } from "./reviewerState.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// Friday 4 December 2026, 16:30 local.
const FRIDAY = new Date(2026, 11, 4, 16, 30).getTime();

interface Fake {
  ctx: Pick<SlackReviewerContext, "now" | "postToChannel">;
  now: number;
  posts: string[];
  refuse?: boolean;
}

function fake(now = FRIDAY): Fake {
  const f: Fake = { ctx: undefined as never, now, posts: [] };
  f.ctx = {
    now: () => f.now,
    postToChannel: async (_reviewer: SlackReviewer, text: string) => {
      if (f.refuse) return undefined;
      f.posts.push(text);
      return `${900 + f.posts.length}.0`;
    },
  };
  return f;
}

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({
    id: "r1",
    channelId: "C1",
    impactReport: { enabled: true, weekday: 5, time: "16:00" },
    ...over,
  })!;
}

function run(over: Partial<SlackReviewRun> = {}): SlackReviewRun {
  return {
    reviewerId: "r1",
    pr: "acme/api#482",
    url: "https://github.com/acme/api/pull/482",
    outcome: "changesRequested",
    at: new Date(FRIDAY - DAY).toISOString(),
    findings: [
      {
        path: "src/auth.ts",
        line: 10,
        severity: "blocker",
        body: "Token refresh can race with logout. The old token is reused.",
      },
    ],
    ...over,
  };
}

/** State with a week of reviews: two PRs in acme/api, one fixed blocker. */
function busyState(): StateFile {
  const state: StateFile = { reviewers: {}, runs: [run()] };
  const rs = reviewerStateFor(state, reviewer());
  rs.stats = addSlackReviewStats(
    undefined,
    {
      reviews: 3,
      posted: { blocker: 1, major: 2 },
      resolved: 1,
      up: 2,
      usd: 0.42,
    },
    FRIDAY - DAY,
  );
  const at = new Date(FRIDAY - DAY).toISOString();
  rs.reviewed["github.com/acme/api#482"] = { sha: "a", at, outcome: "changesRequested" };
  rs.reviewed["github.com/acme/api#483"] = { sha: "b", at, outcome: "clean" };
  rs.repoFixes = {
    "github.com/acme/api": [
      {
        path: "src/auth.ts",
        severity: "blocker",
        body: "Token refresh can race with logout.",
        pr: "acme/api#482",
        at: new Date(FRIDAY).toISOString(),
      },
    ],
  };
  return state;
}

describe("impact post", () => {
  it("collects this week's numbers from the state", () => {
    const input = collectSlackImpact(reviewer(), busyState(), FRIDAY);
    expect(input.week.reviews).toBe(3);
    expect(input.prior).toBeUndefined();
    expect(input.pulls).toBe(2);
    expect(input.repos).toEqual(["acme/api"]);
    expect(input.topCatch).toMatchObject({
      label: "acme/api#482",
      severity: "blocker",
      fixed: true,
    });
  });

  it("adds trends by category only when they're on", async () => {
    const state = busyState();
    const rs = reviewerStateFor(state, reviewer());
    rs.stats = addSlackReviewStats(rs.stats, { byCategory: { bug: { posted: 3 } } }, FRIDAY - DAY);
    expect(collectSlackImpact(reviewer(), state, FRIDAY).trends).toBeUndefined();
    const on = reviewer({
      impactReport: { enabled: true, weekday: 5, time: "16:00", trends: true },
    });
    expect(collectSlackImpact(on, state, FRIDAY).trends?.top[0]).toMatchObject({
      category: "bug",
      week: 3,
      prior: 0,
    });
    const f = fake();
    await postSlackImpactReport(f.ctx, on, state, false);
    expect(f.posts[0]).toContain("*Trends*");
    expect(f.posts[0]).toContain("• _bug_ 3 (new)");
  });

  it("posts once per week at the first poll at or after the time, and remembers the post", async () => {
    const f = fake(FRIDAY - HOUR); // 15:30, before the time
    const state = busyState();
    expect(await pollSlackImpactReport(f.ctx, reviewer(), state)).toBe(false);
    f.now = FRIDAY;
    expect(await pollSlackImpactReport(f.ctx, reviewer(), state)).toBe(true);
    expect(f.posts).toHaveLength(1);
    expect(f.posts[0]).toBe(
      [
        ":bar_chart: *Review impact this week* · acme/api",
        "• 3 reviews · 2 PRs",
        "• Caught 1 blocker, 2 majors · 1 fixed before merge",
        "• Precision 100% · 👍 2 / 👎 0",
        "• ~$0.42 spent",
        "Top catch: <https://github.com/acme/api/pull/482|acme/api#482> Token refresh can race with logout. (blocker, fixed)",
      ].join("\n"),
    );
    const rs = reviewerStateFor(state, reviewer());
    expect(rs.impactReport).toEqual({ lastWeek: "2026-W49", lastTs: "901.0" });
    // The channel scan treats the post as the reviewer's own, never a request.
    expect(autoReviewPostTs(rs).has("901.0")).toBe(true);
    // Later the same week: nothing more.
    f.now = FRIDAY + DAY;
    expect(await pollSlackImpactReport(f.ctx, reviewer(), state)).toBe(false);
    expect(f.posts).toHaveLength(1);
  });

  it("counts a week with no review as done without posting", async () => {
    const f = fake();
    const state: StateFile = { reviewers: {} };
    expect(await pollSlackImpactReport(f.ctx, reviewer(), state)).toBe(true);
    expect(f.posts).toEqual([]);
    expect(reviewerStateFor(state, reviewer()).impactReport).toEqual({ lastWeek: "2026-W49" });
    expect(await pollSlackImpactReport(f.ctx, reviewer(), state)).toBe(false);
  });

  it("does nothing when off", async () => {
    const f = fake();
    const state = busyState();
    const off = reviewer({ impactReport: { enabled: false } });
    expect(await pollSlackImpactReport(f.ctx, off, state)).toBe(false);
    expect(f.posts).toEqual([]);
  });

  it("a manual send doesn't count as the week's post", async () => {
    const f = fake(FRIDAY - 5 * HOUR); // Friday 11:30, before the time
    const state = busyState();
    const sent = await postSlackImpactReport(f.ctx, reviewer(), state, false);
    expect(sent).toMatchObject({ posted: true, ts: "901.0", reviews: 3 });
    expect(reviewerStateFor(state, reviewer()).impactReport).toEqual({ lastTs: "901.0" });
    f.now = FRIDAY;
    expect(await pollSlackImpactReport(f.ctx, reviewer(), state)).toBe(true);
    expect(f.posts).toHaveLength(2);
  });

  it("says why nothing was posted", async () => {
    const f = fake();
    expect(await postSlackImpactReport(f.ctx, reviewer(), { reviewers: {} }, false)).toEqual({
      posted: false,
      reviews: 0,
      reason: "No reviews in the last 7 days",
    });
    f.refuse = true;
    const refused = await postSlackImpactReport(f.ctx, reviewer(), busyState(), false);
    expect(refused).toMatchObject({ posted: false, reason: "Slack refused the post" });
  });

  it("adds week-over-week changes when the week before had reviews", () => {
    const state = busyState();
    const rs = reviewerStateFor(state, reviewer());
    rs.stats = addSlackReviewStats(
      rs.stats,
      { reviews: 1, posted: { major: 4 }, dismissed: { "false-positive": { major: 1 } } },
      FRIDAY - 9 * DAY,
    );
    const input = collectSlackImpact(reviewer(), state, FRIDAY);
    expect(input.prior?.reviews).toBe(1);
  });
});
