/**
 * The weekly impact post (`impactReport`). No model call and no forge read: the numbers come from
 * the reviewer's state (its accuracy ledger, reviewed PRs, remembered fixes and dismissals) and
 * the saved recent runs. The text and timing are pure helpers in `@locus/shared`
 * (`slackReviewerImpact.ts`, `slackImpactReportDue` in `slackReviewerDigest.ts`).
 */
import { weeklyPerformance } from "./reviewIntelligence.js";
import {
  formatSlackImpactReport,
  slackImpactPulls,
  slackImpactReportDue,
  slackImpactStats,
  slackImpactTopCatch,
  slackImpactTrends,
  slackIsoWeek,
  SLACK_IMPACT_DAYS,
  slackReviewStatsDay,
  type SlackImpactInput,
  type SlackPriorFinding,
  type SlackReviewer,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import { reviewerStateFor, type StateFile } from "./reviewerState.js";

const DAY_MS = 24 * 60 * 60_000;

export interface SlackImpactResult {
  posted: boolean;
  /** The post's Slack ts. */
  ts?: string;
  /** Reviews that ran to the end in the last 7 days. */
  reviews: number;
  text?: string;
  reason?: string;
}

/** What this week's impact post says, from the state alone. */
export function collectSlackImpact(
  reviewer: SlackReviewer,
  state: StateFile,
  now: number,
): SlackImpactInput {
  const rs = reviewerStateFor(state, reviewer);
  const week = slackImpactStats(rs.stats, now, 0);
  const prior = slackImpactStats(rs.stats, now, 1);
  // The window `slackImpactStats` sums: whole UTC days, today included.
  const since = Date.parse(slackReviewStatsDay(now - (SLACK_IMPACT_DAYS - 1) * DAY_MS));
  const runs = state.runs ?? [];
  const { pulls, repos } = slackImpactPulls({
    reviewerId: reviewer.id,
    since,
    until: now,
    reviewed: rs.reviewed,
    runs,
  });
  const dismissed: Record<string, SlackPriorFinding[] | undefined> = {};
  for (const [key, entry] of Object.entries(rs.reviewed)) {
    if (entry.dismissed?.length) dismissed[key] = entry.dismissed;
  }
  const topCatch = slackImpactTopCatch({
    reviewerId: reviewer.id,
    since,
    until: now,
    runs,
    fixes: Object.values(rs.repoFixes ?? {}).flat(),
    dismissed,
  });
  const trends = reviewer.impactReport.trends
    ? slackImpactTrends({ week, prior, reviewerId: reviewer.id, since, until: now, runs })
    : undefined;
  return {
    week,
    ...(prior.reviews || prior.failed || prior.postedTotal ? { prior } : {}),
    ...(trends ? { trends } : {}),
    ...(pulls ? { pulls } : {}),
    ...(repos.length ? { repos } : {}),
    ...(topCatch ? { topCatch } : {}),
  };
}

/**
 * Build and post the impact post. With no review this week nothing is posted. Records the post so
 * the channel scan never takes its PR link for a request; `scheduled` also marks the week done.
 */
export async function postSlackImpactReport(
  ctx: Pick<SlackReviewerContext, "now" | "postToChannel">,
  reviewer: SlackReviewer,
  state: StateFile,
  scheduled: boolean,
): Promise<SlackImpactResult> {
  const now = ctx.now();
  const input = collectSlackImpact(reviewer, state, now);
  const rs = reviewerStateFor(state, reviewer);
  const impact = (rs.impactReport ??= {});
  if (scheduled) impact.lastWeek = slackIsoWeek(new Date(now));
  const reviews = input.week.reviews;
  const report = formatSlackImpactReport(input);
  const outcomes = [input.week, input.prior].map((r) =>
    r
      ? `${r.resolved} resolved · ${r.dismissed["false-positive"]} false-positive dismissals · ${r.escaped?.missed ?? 0} possible misses after merge`
      : "",
  );
  const text =
    report &&
    report +
      (input.prior ? "\nThis week · " + outcomes[0] + "\nPrior week · " + outcomes[1] : "") +
      weeklyPerformance(state.runs ?? [], reviewer.id, now) +
      (Object.keys(rs.monitoring ?? {}).length
        ? "\n:warning: Post-merge monitoring degraded. Retrying failed reads."
        : "");
  if (!text) return { posted: false, reviews, reason: "No reviews in the last 7 days" };
  const ts = await ctx.postToChannel(reviewer, text);
  if (!ts) return { posted: false, reviews, text, reason: "Slack refused the post" };
  impact.lastTs = ts;
  return { posted: true, ts, reviews, text };
}

/** Post this week's impact post when it is due. True when state changed. */
export async function pollSlackImpactReport(
  ctx: Pick<SlackReviewerContext, "now" | "postToChannel">,
  reviewer: SlackReviewer,
  state: StateFile,
): Promise<boolean> {
  const rs = reviewerStateFor(state, reviewer);
  const due = slackImpactReportDue(
    reviewer.impactReport,
    new Date(ctx.now()),
    rs.impactReport?.lastWeek,
  );
  if (!due) return false;
  await postSlackImpactReport(ctx, reviewer, state, true);
  return true;
}
