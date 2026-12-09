/**
 * Slack PR reviewer: the weekly impact post (`impactReport`). No model call: every number comes
 * from what the reviewer already keeps, the accuracy ledger (`slackReviewStats.ts`) for reviews,
 * findings, fixes, false positives, votes and spend, and its reviewed PRs and recent runs for the
 * PR count, repos and the top catch. A line whose numbers aren't known is left out.
 *
 * Pure helpers; `apps/server/src/slack/reviewerImpact.ts` reads the state and posts. The timing
 * and config live in `slackReviewerDigest.ts` beside the daily digest.
 */
import { parsePullUrl } from "../ci.js";
import type { SlackPriorFinding } from "./slackReviewPrompt.js";
import { matchesDismissedFinding, slackFindingSimilarity } from "./slackReviewPrompt.js";
import type { SlackReviewOutcome, SlackReviewRun } from "./slackReviewRequests.js";
import { slackReviewPullKey, slackReviewPullLabel } from "./slackReviewRequests.js";
import {
  SLACK_REVIEW_CATEGORIES,
  type SlackReviewCategory,
  type SlackReviewSeverity,
} from "./slackReviewerConfig.js";
import type { SlackRepoFix } from "./slackReviewerFeedback.js";
import { slackFindingFirstSentence } from "./slackReviewerFeedback.js";
import {
  slackReviewStatsDay,
  summarizeSlackReviewStats,
  type SlackReviewerStats,
  type SlackReviewStatsDay,
} from "./slackReviewStats.js";

/** Days one impact post covers, today included. */
export const SLACK_IMPACT_DAYS = 7;
/** Repos named in the heading; the rest are counted as "+N". */
export const SLACK_IMPACT_MAX_REPOS = 3;
/** Characters of the top catch's text. */
export const SLACK_IMPACT_CATCH_MAX = 100;

const DAY_MS = 24 * 60 * 60_000;

/**
 * Ledger totals for the `SLACK_IMPACT_DAYS` days ending `weeksAgo` weeks before `now` (0: this
 * week, 1: the week before). The same `summarizeSlackReviewStats` the Reviewers tab uses.
 */
export function slackImpactStats(
  buckets: SlackReviewStatsDay[] | undefined,
  now: number,
  weeksAgo = 0,
): SlackReviewerStats {
  const end = now - weeksAgo * SLACK_IMPACT_DAYS * DAY_MS;
  const last = slackReviewStatsDay(end);
  const rows = (buckets ?? []).filter((row) => typeof row?.day === "string" && row.day <= last);
  return summarizeSlackReviewStats(rows, { days: SLACK_IMPACT_DAYS, now: end });
}

const FINISHED: ReadonlySet<SlackReviewOutcome> = new Set([
  "approved",
  "commented",
  "changesRequested",
  "clean",
]);

/**
 * PRs reviewed to the end in `[since, until]` and their repos (`owner/repo`, most reviewed first):
 * reviewed entries whose last review ran to the end in the window, and this reviewer's recent runs
 * that did. A lower bound: a PR reviewed and then skipped in the same week, with its run no longer
 * among the recent ones, isn't counted.
 */
export function slackImpactPulls(input: {
  reviewerId: string;
  since: number;
  until: number;
  /** The reviewer's reviewed PRs, by `slackReviewPullKey`. */
  reviewed?: Record<string, { at: string; outcome: SlackReviewOutcome }>;
  runs?: readonly SlackReviewRun[];
}): { pulls: number; repos: string[] } {
  const inWindow = (at: string) => {
    const ms = Date.parse(at);
    return Number.isFinite(ms) && ms >= input.since && ms <= input.until;
  };
  const repos = new Map<string, string>();
  const add = (key: string, owner: string, repo: string) => {
    if (!repos.has(key)) repos.set(key, `${owner}/${repo}`);
  };
  for (const [key, entry] of Object.entries(input.reviewed ?? {})) {
    if (!FINISHED.has(entry.outcome) || !inWindow(entry.at)) continue;
    const match = /^[^/]+\/(.+)\/([^/#]+)#\d+$/.exec(key);
    if (match) add(key, match[1]!, match[2]!);
  }
  for (const run of input.runs ?? []) {
    if (run.reviewerId !== input.reviewerId || run.dryRun) continue;
    if (!FINISHED.has(run.outcome) || !inWindow(run.at)) continue;
    const pr = parsePullUrl(run.url);
    if (pr) add(slackReviewPullKey(pr), pr.owner, pr.repo);
  }
  const counts = new Map<string, { name: string; n: number }>();
  for (const name of repos.values()) {
    const key = name.toLowerCase();
    const row = counts.get(key) ?? { name, n: 0 };
    row.n++;
    counts.set(key, row);
  }
  const ranked = [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  return { pulls: repos.size, repos: ranked.map((row) => row.name) };
}

/** The week's most serious finding, and what became of it when that is known. */
export interface SlackImpactCatch {
  /** `owner/repo#12`. */
  label: string;
  url: string;
  severity: Extract<SlackReviewSeverity, "blocker" | "major">;
  /** First sentence of the finding. */
  text: string;
  /** A follow-up review found it fixed. */
  fixed?: boolean;
}

const CATCH_RANK: Partial<Record<SlackReviewSeverity, number>> = { blocker: 2, major: 1 };

/**
 * The top catch among this reviewer's runs in `[since, until]`: a blocker before a major, one a
 * follow-up found fixed (`fixes`, the repo fixes the reviewer remembers) before one it didn't,
 * then the newest. Findings dismissed since (`dismissed`, by `slackReviewPullKey`) are left out.
 */
export function slackImpactTopCatch(input: {
  reviewerId: string;
  since: number;
  until: number;
  runs?: readonly SlackReviewRun[];
  fixes?: readonly SlackRepoFix[];
  dismissed?: Record<string, SlackPriorFinding[] | undefined>;
}): SlackImpactCatch | undefined {
  let best: { row: SlackImpactCatch; score: number; at: number } | undefined;
  for (const run of input.runs ?? []) {
    if (run.reviewerId !== input.reviewerId || run.dryRun) continue;
    const at = Date.parse(run.at);
    if (!Number.isFinite(at) || at < input.since || at > input.until) continue;
    const pr = parsePullUrl(run.url);
    if (!pr) continue;
    const label = slackReviewPullLabel(pr);
    const dismissed = input.dismissed?.[slackReviewPullKey(pr)];
    for (const finding of run.findings ?? []) {
      const rank = CATCH_RANK[finding.severity];
      if (!rank || matchesDismissedFinding(finding, dismissed)) continue;
      const text = slackFindingFirstSentence(finding.body, SLACK_IMPACT_CATCH_MAX);
      if (!text) continue;
      const fixed = (input.fixes ?? []).some(
        (fix) =>
          fix.pr.toLowerCase() === label.toLowerCase() &&
          fix.path === finding.path &&
          (fix.body === text ||
            fix.body === slackFindingFirstSentence(finding.body) ||
            slackFindingSimilarity(fix.body, finding.body) >= 0.6),
      );
      const score = rank * 2 + (fixed ? 1 : 0);
      if (best && (score < best.score || (score === best.score && at <= best.at))) continue;
      best = {
        row: {
          label,
          url: run.url,
          severity: finding.severity as SlackImpactCatch["severity"],
          text,
          ...(fixed ? { fixed: true } : {}),
        },
        score,
        at,
      };
    }
  }
  return best?.row;
}

/** Categories a trends block lists at most. */
export const SLACK_IMPACT_TRENDS_MAX = 3;

/** One category in the trends block. */
export interface SlackImpactTrend {
  category: SlackReviewCategory;
  /** Findings posted this week and the week before. */
  week: number;
  prior: number;
  /** Where most of this week's findings of the category were: `owner/repo` and a folder. */
  area?: { repo: string; folder: string; count: number };
}

/** What the trends block says: the busiest categories, and the one that dropped most. */
export interface SlackImpactTrends {
  top: SlackImpactTrend[];
  /** A category with at least 2 fewer findings than the week before (the biggest drop). */
  improved?: { category: SlackReviewCategory; week: number; prior: number };
}

/**
 * The folder a finding is in, for trends: the first path segment, or the first two when the first
 * is a common container (`src/auth`, `packages/shared`). Empty for a file at the repo root.
 */
export function slackImpactFolder(path: string): string {
  const dirs = path
    .replace(/^\.?\//, "")
    .split("/")
    .slice(0, -1);
  if (!dirs.length) return "";
  if (
    dirs.length > 1 &&
    /^(src|lib|app|apps|packages|services|internal|pkg|cmd)$/i.test(dirs[0]!)
  ) {
    return `${dirs[0]}/${dirs[1]}`;
  }
  return dirs[0]!;
}

/**
 * Week-over-week trends by finding category, from the accuracy ledger (`week`, `prior`), with the
 * repo and folder most of this week's findings of each category came from (this reviewer's recent
 * runs in `[since, until]`). Counts per area, never per person: it is for coaching, not ranking.
 * Undefined when no category had a finding this week.
 */
export function slackImpactTrends(input: {
  week: SlackReviewerStats;
  prior?: SlackReviewerStats;
  reviewerId: string;
  since: number;
  until: number;
  runs?: readonly SlackReviewRun[];
}): SlackImpactTrends | undefined {
  const posted = (stats: SlackReviewerStats | undefined, category: string) =>
    stats?.byCategory[category as SlackReviewCategory]?.posted ?? 0;
  const categories = SLACK_REVIEW_CATEGORIES.filter((category) => posted(input.week, category) > 0);
  const areas = new Map<string, Map<string, { repo: string; folder: string; count: number }>>();
  for (const run of input.runs ?? []) {
    if (run.reviewerId !== input.reviewerId || run.dryRun) continue;
    const at = Date.parse(run.at);
    if (!Number.isFinite(at) || at < input.since || at > input.until) continue;
    const pr = parsePullUrl(run.url);
    if (!pr) continue;
    const repo = `${pr.owner}/${pr.repo}`;
    for (const finding of run.findings ?? []) {
      if (!finding.category) continue;
      const folder = slackImpactFolder(finding.path);
      const byArea = areas.get(finding.category) ?? new Map();
      const key = `${repo.toLowerCase()}\u0000${folder}`;
      const row = byArea.get(key) ?? { repo, folder, count: 0 };
      row.count++;
      byArea.set(key, row);
      areas.set(finding.category, byArea);
    }
  }
  const top = categories
    .map((category): SlackImpactTrend => {
      const ranked = [...(areas.get(category)?.values() ?? [])].sort(
        (a, b) =>
          b.count - a.count || a.repo.localeCompare(b.repo) || a.folder.localeCompare(b.folder),
      );
      const area = ranked[0] && ranked[0].count >= 2 ? ranked[0] : undefined;
      return {
        category,
        week: posted(input.week, category),
        prior: posted(input.prior, category),
        ...(area ? { area: { ...area } } : {}),
      };
    })
    .sort((a, b) => b.week - a.week || b.week - b.prior - (a.week - a.prior))
    .slice(0, SLACK_IMPACT_TRENDS_MAX);
  let improved: SlackImpactTrends["improved"];
  for (const category of SLACK_REVIEW_CATEGORIES) {
    const week = posted(input.week, category);
    const prior = posted(input.prior, category);
    if (prior - week < 2) continue;
    if (!improved || prior - week > improved.prior - improved.week)
      improved = { category, week, prior };
  }
  if (!top.length && !improved) return undefined;
  return { top, ...(improved ? { improved } : {}) };
}

/** ` (↑2)`, ` (↓1)`, ` (new)` or ` (=)` against last week. */
function trendDelta(week: number, prior: number): string {
  if (!prior) return " (new)";
  const diff = week - prior;
  return diff ? ` (${diff > 0 ? "↑" : "↓"}${Math.abs(diff)})` : " (=)";
}

/**
 * The trends block of the weekly post, or "": the busiest categories with last week's change and
 * where most of them were, and the category that dropped most. Framed as where to look, not who.
 */
export function formatSlackImpactTrends(trends: SlackImpactTrends | undefined): string {
  if (!trends) return "";
  const lines = trends.top.map((row) => {
    const where = row.area
      ? `, mostly in ${slackText(row.area.repo)}${row.area.folder ? ` \`${row.area.folder.replace(/`/g, "'")}\`` : ""} (${row.area.count})`
      : "";
    return `• _${row.category}_ ${row.week}${trendDelta(row.week, row.prior)}${where}`;
  });
  if (trends.improved) {
    const { category, week, prior } = trends.improved;
    lines.push(`• Fewer _${category}_ findings: ${week}, down from ${prior}`);
  }
  if (!lines.length) return "";
  return [
    "*Trends* _(where findings cluster, to guide docs, tests or a REVIEW.md rule; not a scoreboard)_",
    ...lines,
  ].join("\n");
}

/** Everything one impact post says. */
export interface SlackImpactInput {
  /** This week's ledger totals (`slackImpactStats(…, 0)`). */
  week: SlackReviewerStats;
  /** The week before, for week-over-week changes; left out when unknown. */
  prior?: SlackReviewerStats;
  /** PRs reviewed to the end this week (`slackImpactPulls`); left out when unknown. */
  pulls?: number;
  /** Repos reviewed this week, most reviewed first. */
  repos?: readonly string[];
  topCatch?: SlackImpactCatch;
  /** Week-over-week trends by category (`impactReport.trends`). */
  trends?: SlackImpactTrends;
}

function slackText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** ` (↑3)`, ` (↓5)`, or empty when there's no change. */
function delta(now: number, before: number): string {
  const diff = Math.round(now) - Math.round(before);
  if (!diff) return "";
  return ` (${diff > 0 ? "↑" : "↓"}${Math.abs(diff)})`;
}

function money(usd: number): string {
  return usd >= 10 ? `$${usd.toFixed(0)}` : `$${usd.toFixed(2)}`;
}

/**
 * The weekly impact post as Slack mrkdwn, or undefined when the reviewer finished no review this
 * week (nothing is posted then). Week-over-week changes for reviews and precision appear only
 * when the week before had any.
 */
export function formatSlackImpactReport(input: SlackImpactInput): string | undefined {
  const { week, prior } = input;
  if (!(week.reviews > 0)) return undefined;
  const repos = input.repos ?? [];
  const shown = repos.slice(0, SLACK_IMPACT_MAX_REPOS).map(slackText);
  if (repos.length > shown.length) shown.push(`+${repos.length - shown.length}`);
  const head = `:bar_chart: *Review impact this week*${shown.length ? ` · ${shown.join(", ")}` : ""}`;
  const lines: string[] = [];

  const activity = [
    `${plural(week.reviews, "review")}${prior && prior.reviews > 0 ? delta(week.reviews, prior.reviews) : ""}`,
  ];
  if (input.pulls) activity.push(plural(input.pulls, "PR"));
  if (week.failed) activity.push(`${week.failed} failed`);
  lines.push(activity.join(" · "));

  const caught: string[] = [];
  const blockers = week.posted.blocker ?? 0;
  const majors = week.posted.major ?? 0;
  if (blockers) caught.push(plural(blockers, "blocker"));
  if (majors) caught.push(plural(majors, "major"));
  const rest = week.postedTotal - blockers - majors;
  if (rest > 0) caught.push(`${rest} minor/nit`);
  const findings: string[] = [];
  if (caught.length) findings.push(`Caught ${caught.join(", ")}`);
  else findings.push("No findings posted");
  if (week.resolved) findings.push(`${week.resolved} fixed before merge`);
  lines.push(findings.join(" · "));

  const quality: string[] = [];
  if (week.precisionAll !== undefined) {
    const pct = week.precisionAll * 100;
    const change = prior?.precisionAll !== undefined ? delta(pct, prior.precisionAll * 100) : "";
    quality.push(`precision ${Math.round(pct)}%${change}`);
  }
  const fp = week.dismissed["false-positive"];
  if (fp) quality.push(`${fp} dismissed as false positive${fp === 1 ? "" : "s"}`);
  if (week.votes.up || week.votes.down) quality.push(`👍 ${week.votes.up} / 👎 ${week.votes.down}`);
  if (quality.length) {
    quality[0] = quality[0]!.charAt(0).toUpperCase() + quality[0]!.slice(1);
    lines.push(quality.join(" · "));
  }

  if (week.usd !== undefined) lines.push(`~${money(week.usd)} spent`);

  const out = [head, ...lines.map((line) => `• ${line}`)];
  const top = input.topCatch;
  if (top) {
    const status = [top.severity, top.fixed ? "fixed" : ""].filter(Boolean).join(", ");
    out.push(`Top catch: <${top.url}|${slackText(top.label)}> ${slackText(top.text)} (${status})`);
  }
  const trends = formatSlackImpactTrends(input.trends);
  if (trends) out.push(trends);
  return out.join("\n");
}
