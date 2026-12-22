/**
 * Slack PR reviewer accuracy: a compact per-reviewer ledger of what each reviewer posted and what
 * happened to it, so Settings can show whether a prompt or severity change helped.
 *
 * The ledger is one bucket per UTC day, kept for `SLACK_REVIEW_STATS_DAYS` days, in the reviewer
 * state file. Buckets hold counts only (reviews, findings posted by severity, dismissals by reason
 * and severity, findings resolved by a follow-up, findings the `verifyFindings` check rejected or
 * downgraded, 👍 / 👎, tokens and estimated cost), so the file can't grow without bound.
 *
 * The same events are also counted by finding category and confidence (`byCategory`,
 * `byConfidence`), with per-finding 👍 / 👎 from thread replies ("#2 👍"), so Settings can show
 * which categories belong in `skipCategories` and what `minConfidence` to set.
 *
 * Precision is estimated as 1 − false-positive dismissals ÷ findings posted, per severity. It is an
 * upper bound: a wrong finding nobody dismissed still counts as right. Two more numbers bracket it:
 *
 * - `precisionFloor` also counts findings still open when their PR merged or closed with no
 *   dismissal, fix or vote (`unacknowledged`) as wrong: a lower bound.
 * - `spotChecks` asks people in the digest to rate a few findings chosen at random, so their 👍 /
 *   👎 is an unbiased sample rather than the findings people felt strongly about.
 *
 * Dismissals and resolutions are counted on the day they happen, which may be a later day than the
 * finding was posted.
 */
import type {
  SlackDismissReason,
  SlackReviewCategory,
  SlackReviewComment,
  SlackReviewConfidence,
  SlackReviewer,
  SlackReviewRun,
  SlackReviewSeverity,
} from "./slackReviewer.js";
import type { SlackReviewTuning } from "./slackReviewTune.js";
import type { SlackReviewerRecommendation, SlackReviewSignal } from "./slackReviewerRecommend.js";

/** Days of buckets kept per reviewer. */
export const SLACK_REVIEW_STATS_DAYS = 90;
/** Window Settings and the runs response show. */
export const SLACK_REVIEW_STATS_DEFAULT_DAYS = 30;

export type SlackReviewSeverityCounts = Partial<Record<SlackReviewSeverity, number>>;

/** What happened to findings of one category or confidence. Zero fields are left out. */
export type SlackReviewFindingEvent =
  "posted" | "resolved" | "up" | "down" | "unacknowledged" | SlackDismissReason;
export type SlackReviewFindingCounts = Partial<Record<SlackReviewFindingEvent, number>>;
/** Category key for findings without one. */
export const SLACK_REVIEW_NO_CATEGORY = "none";
export type SlackReviewCategoryKey = SlackReviewCategory | typeof SLACK_REVIEW_NO_CATEGORY;

/** Counts for one reviewer on one UTC day. Zero fields are left out. */
export interface SlackReviewStatsDay {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  /** Reviews that ran to the end (posted, or found nothing). */
  reviews?: number;
  failed?: number;
  /** Thread questions answered. */
  answers?: number;
  /** Findings posted, by severity (after the floor, cap, dismissals and the check). */
  posted?: SlackReviewSeverityCounts;
  /** Findings dismissed, by reason, then by severity. */
  dismissed?: Partial<Record<SlackDismissReason, SlackReviewSeverityCounts>>;
  /** Earlier findings a follow-up review found fixed. */
  resolved?: number;
  /**
   * Findings still open when their PR merged or closed, with no dismissal, fix or vote: nobody
   * said whether they were right. By severity, counted on the day the PR finished.
   */
  unacknowledged?: SlackReviewSeverityCounts;
  /** Digest spot checks: findings asked about, and 👍 / 👎 on exactly those findings. */
  spotChecks?: { asked?: number; up?: number; down?: number };
  /** Reviews that saw each signal (`slackReviewSignals`), for feature tips. */
  signals?: Partial<Record<SlackReviewSignal, number>>;
  /** Human inline comments on reviewed PRs that no finding matched (`learnFromMisses`). */
  missed?: number;
  /**
   * Reverts, bug fixes and new Sentry issues after a reviewed PR merged (`outcomeWatch`): ones a
   * finding of the review flagged, and ones it didn't.
   */
  escaped?: { caught?: number; missed?: number };
  /** Findings sent to the `verifyFindings` check. */
  verified?: number;
  /** Findings the check rejected (never posted), by their severity before the check. */
  rejected?: SlackReviewSeverityCounts;
  downgraded?: number;
  /** Change in 👍 / 👎 on final replies counted that day (a removed vote subtracts). */
  up?: number;
  down?: number;
  /** Findings by category ("none" without one): posted, dismissed by reason, resolved, 👍 / 👎. */
  byOrigin?: Record<string, SlackReviewFindingCounts>;
  byCategory?: Partial<Record<SlackReviewCategoryKey, SlackReviewFindingCounts>>;
  /** The same by confidence; a finding without one counts as `medium`. */
  byConfidence?: Partial<Record<SlackReviewConfidence, SlackReviewFindingCounts>>;
  /** Per-finding 👍 / 👎 from thread replies ("#2 👍"), by the finding's severity. */
  findingVotes?: Partial<Record<SlackReviewSeverity, { up?: number; down?: number }>>;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** Estimated USD, for runs whose model price is known. */
  usd?: number;
}

export type SlackReviewStatsDelta = Omit<SlackReviewStatsDay, "day">;

/** `GET /api/slack/reviewers/:id/stats`: one reviewer over the last `days` days. */
export interface SlackReviewerStats {
  days: number;
  /** First day in the window, `YYYY-MM-DD`. */
  since: string;
  reviews: number;
  failed: number;
  answers: number;
  /** Findings posted, by severity, and in all. */
  posted: SlackReviewSeverityCounts;
  postedTotal: number;
  /** Dismissals by reason (all severities). */
  dismissed: Record<SlackDismissReason, number>;
  /** False-positive dismissals by severity. */
  falsePositives: SlackReviewSeverityCounts;
  /** 1 − false positives ÷ posted, per severity with any findings posted (0–1). */
  precision: SlackReviewSeverityCounts;
  /** The same over all severities; undefined with nothing posted. */
  precisionAll?: number;
  resolved: number;
  /** Resolved ÷ posted (0–1); undefined with nothing posted. */
  resolveRate?: number;
  /** Findings open at merge or close with no feedback at all, by severity and in all. */
  unacknowledged?: SlackReviewSeverityCounts;
  unacknowledgedTotal?: number;
  /**
   * Lower bound: 1 − (false positives + unacknowledged) ÷ posted (0–1). The true precision is
   * between this and `precisionAll`. Undefined with nothing posted.
   */
  precisionFloor?: number;
  /**
   * Digest spot checks in the window: asked, rated 👍 / 👎, and 👍 ÷ rated as a sampled estimate
   * (undefined until something is rated). Left out when none were asked.
   */
  spotChecks?: { asked: number; up: number; down: number; precision?: number };
  /** Reviews that saw each signal in the window; left out when none did. */
  signals?: Partial<Record<SlackReviewSignal, number>>;
  /** Human inline comments on reviewed PRs no finding matched; left out when none. */
  missed?: number;
  /** Bugs that showed up after merge (`outcomeWatch`), caught or missed by the review; left out when none. */
  escaped?: { caught: number; missed: number };
  verified: number;
  rejected: number;
  downgraded: number;
  votes: { up: number; down: number };
  /** Per category with any events in the window (`none`: findings without a category). */
  byOrigin?: Partial<Record<string, SlackReviewFindingSummary>>;
  byCategory: Partial<Record<SlackReviewCategoryKey, SlackReviewFindingSummary>>;
  /** Per confidence with any events in the window. */
  byConfidence: Partial<Record<SlackReviewConfidence, SlackReviewFindingSummary>>;
  /** Per-finding 👍 / 👎 from thread replies, in all and by severity. */
  findingVotes: {
    up: number;
    down: number;
    bySeverity: Partial<Record<SlackReviewSeverity, { up: number; down: number }>>;
  };
  tokens: { input: number; output: number; cached: number };
  /** Estimated spend in the window; undefined when no run had a known price. */
  usd?: number;
  /** Spend per 7 days: over the days the reviewer has data in the window, or less than a week's actual spend. */
  usdPerWeek?: number;
  /** `GET /api/slack/reviewers/:id/stats` only: auto-tune mode, open hints and change log. */
  tuning?: SlackReviewTuning;
  /** `GET /api/slack/reviewers/:id/stats` only: features worth turning on, from `signals`. */
  recommendations?: SlackReviewerRecommendation[];
}

/** One category's or confidence's totals over the window, with derived rates. */
export interface SlackReviewFindingSummary {
  posted: number;
  /** Dismissals by reason. */
  dismissed: Record<SlackDismissReason, number>;
  resolved: number;
  /** Per-finding 👍 / 👎. */
  up: number;
  down: number;
  /** Open at merge or close with no dismissal, fix or vote. */
  unacknowledged?: number;
  /** Upper bound, as per severity: 1 − false positives ÷ posted. Undefined with nothing posted. */
  precision?: number;
  /** Lower bound: 1 − (false positives + unacknowledged) ÷ posted. Undefined with nothing posted. */
  precisionFloor?: number;
  /** Resolved ÷ posted (0–1). Undefined with nothing posted. */
  fixRate?: number;
}

/** A category or confidence with at least this many findings posted gets a hint when its precision is low. */
export const SLACK_REVIEW_HINT_MIN_POSTED = 10;
/** Precision below this, over enough findings, is "low". */
export const SLACK_REVIEW_HINT_LOW_PRECISION = 0.7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC day of a timestamp, `YYYY-MM-DD`. */
export function slackReviewStatsDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Add `delta` into `into` in place: numbers add, nested objects merge. Zeros are dropped. */
function addInto(into: Record<string, unknown>, delta: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(delta)) {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value === 0) continue;
      const sum = (typeof into[key] === "number" ? (into[key] as number) : 0) + value;
      // Cost keeps fractions; counts stay whole.
      const next = key === "usd" ? Math.round(sum * 1e6) / 1e6 : sum;
      if (next === 0) delete into[key];
      else into[key] = next;
    } else if (isRecord(value)) {
      const child = isRecord(into[key]) ? (into[key] as Record<string, unknown>) : {};
      addInto(child, value);
      if (Object.keys(child).length) into[key] = child;
      else delete into[key];
    }
  }
}

/**
 * Add a delta to today's bucket and drop buckets older than `keepDays`. Returns a new list,
 * oldest first; the input is not changed.
 */
export function addSlackReviewStats(
  days: SlackReviewStatsDay[] | undefined,
  delta: SlackReviewStatsDelta,
  nowMs: number,
  keepDays = SLACK_REVIEW_STATS_DAYS,
): SlackReviewStatsDay[] {
  const today = slackReviewStatsDay(nowMs);
  const oldest = slackReviewStatsDay(nowMs - (keepDays - 1) * DAY_MS);
  const rows = (days ?? [])
    .filter((row) => isRecord(row) && typeof row.day === "string" && row.day >= oldest)
    .map((row) => structuredClone(row));
  let bucket = rows.find((row) => row.day === today);
  if (!bucket) {
    bucket = { day: today };
    rows.push(bucket);
  }
  const { day: _day, ...counts } = delta as SlackReviewStatsDay;
  addInto(bucket as unknown as Record<string, unknown>, counts as Record<string, unknown>);
  return rows.sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Count `findings` under `event` by category and confidence (and, for votes, by severity).
 * `sign` -1 takes a count back, as when someone changes their vote.
 */
export function slackReviewFindingStats(
  findings: Array<Pick<SlackReviewComment, "severity" | "category" | "confidence" | "attribution">>,
  event: SlackReviewFindingEvent,
  sign: 1 | -1 = 1,
): SlackReviewStatsDelta {
  const byOrigin: Record<string, SlackReviewFindingCounts> = {};
  const byCategory: NonNullable<SlackReviewStatsDay["byCategory"]> = {};
  const byConfidence: NonNullable<SlackReviewStatsDay["byConfidence"]> = {};
  const findingVotes: NonNullable<SlackReviewStatsDay["findingVotes"]> = {};
  for (const row of findings) {
    for (const label of row.attribution ?? []) {
      const bucket = (byOrigin["origin " + label] ??= {});
      bucket[event] = (bucket[event] ?? 0) + sign;
    }
    const category = (byCategory[row.category ?? SLACK_REVIEW_NO_CATEGORY] ??= {});
    category[event] = (category[event] ?? 0) + sign;
    const confidence = (byConfidence[row.confidence ?? "medium"] ??= {});
    confidence[event] = (confidence[event] ?? 0) + sign;
    if (event === "up" || event === "down") {
      const votes = (findingVotes[row.severity] ??= {});
      votes[event] = (votes[event] ?? 0) + sign;
    }
  }
  if (!findings.length) return {};
  return {
    ...(Object.keys(byOrigin).length ? { byOrigin } : {}),
    byCategory,
    byConfidence,
    ...(Object.keys(findingVotes).length ? { findingVotes } : {}),
  };
}

/** Two deltas as one (counts add, nested objects merge). */
export function mergeSlackReviewStatsDeltas(
  a: SlackReviewStatsDelta,
  b: SlackReviewStatsDelta,
): SlackReviewStatsDelta {
  const out = structuredClone(a) as Record<string, unknown>;
  addInto(out, b as Record<string, unknown>);
  return out as SlackReviewStatsDelta;
}

/** What one finished run adds to the ledger. Undefined for dry runs and runs that spent nothing. */
export function slackReviewStatsFromRun(run: SlackReviewRun): SlackReviewStatsDelta | undefined {
  if (run.dryRun) return undefined;
  const delta: SlackReviewStatsDelta = {};
  if (run.outcome === "answered") delta.answers = 1;
  else if (run.outcome === "failed") delta.failed = 1;
  else if (run.outcome !== "skipped") {
    delta.reviews = 1;
    const posted: SlackReviewSeverityCounts = {};
    for (const row of run.findings ?? []) posted[row.severity] = (posted[row.severity] ?? 0) + 1;
    if (Object.keys(posted).length) delta.posted = posted;
    Object.assign(delta, slackReviewFindingStats(run.findings ?? [], "posted"));
    if (run.resolved) delta.resolved = run.resolved;
    const signals = Object.keys(run.signals ?? {}) as SlackReviewSignal[];
    if (signals.length) delta.signals = Object.fromEntries(signals.map((key) => [key, 1]));
    if (run.verification) {
      delta.verified = run.verification.checked;
      delta.rejected = { ...run.verification.rejected };
      delta.downgraded = run.verification.downgraded;
    }
  }
  if (run.usage) {
    delta.inputTokens = run.usage.inputTokens;
    delta.outputTokens = run.usage.outputTokens;
    if (run.usage.cachedInputTokens) delta.cachedInputTokens = run.usage.cachedInputTokens;
  }
  if (run.usd !== undefined && Number.isFinite(run.usd)) delta.usd = run.usd;
  const spent = Boolean(delta.inputTokens || delta.outputTokens || delta.usd);
  if (run.outcome === "skipped" && !spent) return undefined;
  return delta;
}

function sumSeverities(counts: SlackReviewSeverityCounts | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, n) => sum + (n ?? 0), 0);
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function summarizeFindingCounts(counts: SlackReviewFindingCounts): SlackReviewFindingSummary {
  const posted = Math.max(0, counts.posted ?? 0);
  const resolved = counts.resolved ?? 0;
  const falsePositives = counts["false-positive"] ?? 0;
  const out: SlackReviewFindingSummary = {
    posted,
    dismissed: {
      "false-positive": falsePositives,
      "by-design": counts["by-design"] ?? 0,
      "wont-fix": counts["wont-fix"] ?? 0,
    },
    resolved,
    up: counts.up ?? 0,
    down: counts.down ?? 0,
    unacknowledged: counts.unacknowledged ?? 0,
  };
  if (posted > 0) {
    out.precision = clamp01(1 - falsePositives / posted);
    out.precisionFloor = clamp01(1 - (falsePositives + (out.unacknowledged ?? 0)) / posted);
    out.fixRate = clamp01(resolved / posted);
  }
  return out;
}

function summarizeFindingGroups<K extends string>(
  groups: Partial<Record<K, SlackReviewFindingCounts>> | undefined,
): Partial<Record<K, SlackReviewFindingSummary>> {
  const out: Partial<Record<K, SlackReviewFindingSummary>> = {};
  for (const [key, counts] of Object.entries(groups ?? {}) as Array<
    [K, SlackReviewFindingCounts]
  >) {
    if (isRecord(counts) && Object.keys(counts).length) out[key] = summarizeFindingCounts(counts);
  }
  return out;
}

/** What an Accuracy hint would change. */
export type SlackReviewAccuracyHintKind = "skipCategory" | "minConfidence";

/**
 * A structured Accuracy hint: add `value` to `skipCategories` (`skipCategory`), or raise
 * `minConfidence` to `value` (`minConfidence`). `reason` is the one-line text Settings shows.
 */
export interface SlackReviewAccuracyHint {
  kind: SlackReviewAccuracyHintKind;
  value: SlackReviewCategory | SlackReviewConfidence;
  reason: string;
  evidence: {
    /** The window the numbers cover, in days. */
    days: number;
    posted: number;
    falsePositives: number;
    precision: number;
  };
}

const CONFIDENCE_FLOOR: Record<SlackReviewConfidence, number> = { low: 0, medium: 1, high: 2 };

/**
 * One hint per category or confidence whose precision is below `SLACK_REVIEW_HINT_LOW_PRECISION`
 * over at least `SLACK_REVIEW_HINT_MIN_POSTED` findings posted, suggesting `skipCategories` or
 * `minConfidence`. Blockers are never dropped by either setting. With `reviewer`, hints it already
 * follows (the category is skipped, the floor is at least that high) are left out.
 */
export function slackReviewAccuracyHintList(
  stats: SlackReviewerStats,
  reviewer?: Partial<Pick<SlackReviewer, "skipCategories" | "minConfidence">>,
): SlackReviewAccuracyHint[] {
  const low = (row: SlackReviewFindingSummary | undefined): row is SlackReviewFindingSummary =>
    row !== undefined &&
    row.posted >= SLACK_REVIEW_HINT_MIN_POSTED &&
    row.precision !== undefined &&
    row.precision < SLACK_REVIEW_HINT_LOW_PRECISION;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const evidence = (row: SlackReviewFindingSummary) => ({
    days: stats.days,
    posted: row.posted,
    falsePositives: row.dismissed["false-positive"],
    precision: row.precision ?? 0,
  });
  const out: SlackReviewAccuracyHint[] = [];
  for (const [category, row] of Object.entries(stats.byCategory ?? {}) as Array<
    [SlackReviewCategoryKey, SlackReviewFindingSummary]
  >) {
    if (category === SLACK_REVIEW_NO_CATEGORY || !low(row)) continue;
    if (reviewer?.skipCategories?.includes(category)) continue;
    out.push({
      kind: "skipCategory",
      value: category,
      reason: `${category} findings: ${pct(row.precision!)} precision over ${row.posted} posted. Consider adding "${category}" to Skip categories.`,
      evidence: evidence(row),
    });
  }
  // The floor drops everything below it: `high` drops medium and low.
  const floor = CONFIDENCE_FLOOR[reviewer?.minConfidence ?? "low"];
  const lowConf = stats.byConfidence?.low;
  const mediumConf = stats.byConfidence?.medium;
  if (low(mediumConf)) {
    if (floor < CONFIDENCE_FLOOR.high) {
      out.push({
        kind: "minConfidence",
        value: "high",
        reason: `Medium-confidence findings: ${pct(mediumConf.precision!)} precision over ${mediumConf.posted} posted. Consider Minimum confidence: high.`,
        evidence: evidence(mediumConf),
      });
    }
  } else if (low(lowConf) && floor < CONFIDENCE_FLOOR.medium) {
    out.push({
      kind: "minConfidence",
      value: "medium",
      reason: `Low-confidence findings: ${pct(lowConf.precision!)} precision over ${lowConf.posted} posted. Consider Minimum confidence: medium.`,
      evidence: evidence(lowConf),
    });
  }
  return out;
}

/** The hints as Settings' one-line texts. See `slackReviewAccuracyHintList`. */
export function slackReviewAccuracyHints(stats: SlackReviewerStats): string[] {
  return slackReviewAccuracyHintList(stats).map((row) => row.reason);
}

/**
 * The reviewer settings that follow a hint: `skipCategories` with the category added, or a higher
 * `minConfidence`. Empty when the reviewer already follows it.
 */
export function slackReviewHintPatch(
  reviewer: Pick<SlackReviewer, "skipCategories" | "minConfidence">,
  hint: Pick<SlackReviewAccuracyHint, "kind" | "value">,
): Partial<Pick<SlackReviewer, "skipCategories" | "minConfidence">> {
  if (hint.kind === "skipCategory") {
    const category = hint.value as SlackReviewCategory;
    return reviewer.skipCategories.includes(category)
      ? {}
      : { skipCategories: [...reviewer.skipCategories, category] };
  }
  const value = hint.value as SlackReviewConfidence;
  return CONFIDENCE_FLOOR[value] > CONFIDENCE_FLOOR[reviewer.minConfidence]
    ? { minConfidence: value }
    : {};
}

function summarizeFindingVotes(
  votes: SlackReviewStatsDay["findingVotes"],
): SlackReviewerStats["findingVotes"] {
  const out: SlackReviewerStats["findingVotes"] = { up: 0, down: 0, bySeverity: {} };
  for (const [severity, row] of Object.entries(votes ?? {}) as Array<
    [SlackReviewSeverity, { up?: number; down?: number }]
  >) {
    if (!isRecord(row)) continue;
    const up = row.up ?? 0;
    const down = row.down ?? 0;
    if (!up && !down) continue;
    out.bySeverity[severity] = { up, down };
    out.up += up;
    out.down += down;
  }
  return out;
}

/** Totals and derived rates over the last `days` days (today included). */
export function summarizeSlackReviewStats(
  buckets: SlackReviewStatsDay[] | undefined,
  opts: { days?: number; now: number },
): SlackReviewerStats {
  const days = Math.min(
    SLACK_REVIEW_STATS_DAYS,
    Math.max(1, Math.round(opts.days ?? SLACK_REVIEW_STATS_DEFAULT_DAYS)),
  );
  const since = slackReviewStatsDay(opts.now - (days - 1) * DAY_MS);
  const rows = (buckets ?? []).filter((row) => typeof row?.day === "string" && row.day >= since);
  const total: SlackReviewStatsDay = { day: since };
  for (const { day: _day, ...row } of rows) {
    addInto(total as unknown as Record<string, unknown>, row as Record<string, unknown>);
  }
  const posted = total.posted ?? {};
  const postedTotal = sumSeverities(posted);
  const falsePositives = { ...(total.dismissed?.["false-positive"] ?? {}) };
  const precision: SlackReviewSeverityCounts = {};
  for (const [severity, count] of Object.entries(posted) as Array<[SlackReviewSeverity, number]>) {
    if (count > 0) precision[severity] = clamp01(1 - (falsePositives[severity] ?? 0) / count);
  }
  const fpTotal = sumSeverities(falsePositives);
  const resolved = total.resolved ?? 0;
  const out: SlackReviewerStats = {
    days,
    since,
    reviews: total.reviews ?? 0,
    failed: total.failed ?? 0,
    answers: total.answers ?? 0,
    posted,
    postedTotal,
    dismissed: {
      "false-positive": fpTotal,
      "by-design": sumSeverities(total.dismissed?.["by-design"]),
      "wont-fix": sumSeverities(total.dismissed?.["wont-fix"]),
    },
    falsePositives,
    precision,
    resolved,
    unacknowledged: { ...(total.unacknowledged ?? {}) },
    unacknowledgedTotal: sumSeverities(total.unacknowledged),
    verified: total.verified ?? 0,
    rejected: sumSeverities(total.rejected),
    downgraded: total.downgraded ?? 0,
    votes: { up: total.up ?? 0, down: total.down ?? 0 },
    ...(total.byOrigin ? { byOrigin: summarizeFindingGroups(total.byOrigin) } : {}),
    byCategory: summarizeFindingGroups(total.byCategory),
    byConfidence: summarizeFindingGroups(total.byConfidence),
    findingVotes: summarizeFindingVotes(total.findingVotes),
    tokens: {
      input: total.inputTokens ?? 0,
      output: total.outputTokens ?? 0,
      cached: total.cachedInputTokens ?? 0,
    },
  };
  if (total.missed) out.missed = total.missed;
  if (total.escaped?.caught || total.escaped?.missed) {
    out.escaped = { caught: total.escaped.caught ?? 0, missed: total.escaped.missed ?? 0 };
  }
  if (postedTotal > 0) {
    out.precisionAll = clamp01(1 - fpTotal / postedTotal);
    out.resolveRate = clamp01(resolved / postedTotal);
    out.precisionFloor = clamp01(1 - (fpTotal + (out.unacknowledgedTotal ?? 0)) / postedTotal);
  }
  if (total.signals && Object.keys(total.signals).length) out.signals = { ...total.signals };
  if (total.spotChecks?.asked) {
    const up = Math.max(0, total.spotChecks.up ?? 0);
    const down = Math.max(0, total.spotChecks.down ?? 0);
    out.spotChecks = {
      asked: total.spotChecks.asked,
      up,
      down,
      ...(up + down > 0 ? { precision: clamp01(up / (up + down)) } : {}),
    };
  }
  if (rows.some((row) => row.usd !== undefined)) {
    const usd = total.usd ?? 0;
    // Over the days the reviewer has data in the window, but never stretch less than a week of
    // data into a week: that would invent spend that hasn't happened.
    const first = rows.reduce((min, row) => (row.day < min ? row.day : min), rows[0]!.day);
    const spanDays = Math.min(
      days,
      Math.floor((Date.parse(slackReviewStatsDay(opts.now)) - Date.parse(first)) / DAY_MS) + 1,
    );
    out.usd = Math.round(usd * 1e6) / 1e6;
    out.usdPerWeek = Math.round(((usd * 7) / Math.max(7, spanDays)) * 1e6) / 1e6;
  }
  return out;
}
