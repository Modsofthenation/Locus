/**
 * "Preview on recent PRs": a reviewer's first-run dry run over the last few merged PRs of its
 * repos, so a team sees what it would have said on their own code before turning it on.
 *
 * It is the benchmark with an automatic case set: every merged PR becomes a case, reviewed at the
 * commit people first reviewed (or the merged head when nobody left an inline comment), with the
 * human comments, later fixes and later bugs as expected findings when there are any. Scoring is
 * `scoreSlackBenchmarkRun`; this file adds the shapes, the summary line and the cost estimate.
 * Pure helpers.
 */
import type { UsageRates } from "./session.js";
import { estimateUsd } from "./session.js";
import {
  scoreSlackBenchmarkRun,
  type SlackBenchmarkCaseResult,
  type SlackBenchmarkRunStatus,
} from "./slackReviewBenchmark.js";
import {
  SLACK_REVIEW_SEVERITIES,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "./slackReviewer.js";

export const SLACK_REVIEW_PREVIEW_DEFAULT_COUNT = 5;
export const SLACK_REVIEW_PREVIEW_MAX_COUNT = 10;
/** Repos one preview may read from. */
export const SLACK_REVIEW_PREVIEW_MAX_REPOS = 3;
/** Past reviews needed before the estimate uses their average cost instead of the model's price. */
export const SLACK_REVIEW_PREVIEW_MIN_HISTORY = 3;

/** `reading`: listing and reading PRs; then as a benchmark run. */
export type SlackReviewPreviewStatus = "reading" | SlackBenchmarkRunStatus;

/** One PR of a preview: a benchmark case result with the PR's title. */
export type SlackReviewPreviewCase = SlackBenchmarkCaseResult & { title?: string };

/** `GET /api/slack/reviewers/:id/preview` → `preview`: the reviewer's latest preview. */
export interface SlackReviewPreview {
  id: string;
  reviewerId: string;
  status: SlackReviewPreviewStatus;
  reason?: string;
  /** `owner/repo` (or repo URLs) the PRs came from. */
  repos: string[];
  /** Merged PRs asked for. */
  count: number;
  /** Stop starting reviews once the preview's estimated spend reaches this. */
  maxUsd?: number;
  tolerance: number;
  startedAt: string;
  finishedAt?: string;
  /** PRs looked at and left out, with why. */
  skipped: Array<{ url: string; reason: string }>;
  cases: SlackReviewPreviewCase[];
}

/** `GET /api/slack/reviewers/:id/preview`: the latest preview and the cost estimate per PR. */
export interface SlackReviewPreviewState {
  preview: SlackReviewPreview | null;
  estimate: SlackReviewPreviewEstimate;
}

export interface SlackReviewPreviewSummary {
  /** PRs reviewed to the end. */
  prs: number;
  failed: number;
  /** Queued, running, or skipped (cancelled or out of budget). */
  notRun: number;
  findings: number;
  /** Reviewed PRs with at least one finding. */
  flaggedPrs: number;
  /** Findings near something people later commented on or fixed. */
  matched: number;
  /** Things people commented on or fixed later, on the reviewed PRs. */
  expected: number;
  /** Of those, how many some finding was near. */
  found: number;
  bySeverity: Partial<Record<SlackReviewSeverity, number>>;
  usd?: number;
}

export function summarizeSlackReviewPreview(
  preview: Pick<SlackReviewPreview, "cases" | "tolerance">,
): SlackReviewPreviewSummary {
  const score = scoreSlackBenchmarkRun(preview);
  const bySeverity: SlackReviewPreviewSummary["bySeverity"] = {};
  let flaggedPrs = 0;
  for (const row of preview.cases) {
    if (row.status !== "done") continue;
    const findings = row.findings ?? [];
    if (findings.length) flaggedPrs += 1;
    for (const finding of findings) {
      const severity = SLACK_REVIEW_SEVERITIES.find((key) => key === finding.severity);
      if (severity) bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
    }
  }
  return {
    prs: score.ran,
    failed: score.failed,
    notRun: score.notRun,
    findings: score.findings,
    flaggedPrs,
    matched: score.matchedFindings,
    expected: score.expected,
    found: score.found,
    bySeverity,
    ...(score.usd !== undefined ? { usd: score.usd } : {}),
  };
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Would have flagged 7 issues on 5 PRs; 3 match things people later commented on or fixed." */
export function slackReviewPreviewHeadline(summary: SlackReviewPreviewSummary): string {
  if (!summary.prs) return "No PRs reviewed yet.";
  const prs = plural(summary.prs, "PR");
  if (!summary.findings) return `Would have flagged nothing on ${prs}.`;
  const head = `Would have flagged ${plural(summary.findings, "issue")} on ${prs}`;
  if (!summary.expected) return `${head}.`;
  const verb = summary.matched === 1 ? "matches" : "match";
  return `${head}; ${summary.matched} ${verb} things people later commented on or fixed.`;
}

/** The PR count asked for, clamped to 1–10 (default 5). */
export function parseSlackReviewPreviewCount(raw: unknown): number {
  const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value))
    return SLACK_REVIEW_PREVIEW_DEFAULT_COUNT;
  return Math.min(SLACK_REVIEW_PREVIEW_MAX_COUNT, Math.max(1, Math.round(value)));
}

/** The reviewer's exact repos (patterns with `*` left out), as preview suggestions. */
export function slackReviewPreviewRepos(reviewer: Pick<SlackReviewer, "repos">): string[] {
  return [
    ...new Set(reviewer.repos.map((row) => row.trim()).filter((row) => row && !row.includes("*"))),
  ];
}

export interface SlackReviewPreviewEstimate {
  /** Estimated USD per PR; undefined when the model's price is unknown and there is no history. */
  perPrUsd?: number;
  /** `history`: this reviewer's recent reviews. `price`: the model's price and its limits. */
  basis: "history" | "price" | "unknown";
  /** The reviewer's per-review cap (`maxCostUsd`), when set. */
  capUsd?: number;
}

/** Tokens a review sends besides the diff: output contract, prompt, guidelines, PR text. */
const PROMPT_OVERHEAD_TOKENS = 6_000;
/** A typical PR's diff is far below the limit: count at most this many characters of it. */
const TYPICAL_DIFF_CHARS = 40_000;

/**
 * Rough cost of one preview review. With at least 3 past reviews that carry a cost, their
 * average; else the model's price over the diff limit (at most 40,000 characters), the prompt and
 * the reply limit, doubled with a checkout (lookups resend the context) and +25% when findings
 * are double-checked. Never above the reviewer's `maxCostUsd` when it has one.
 */
export function estimateSlackReviewPreviewUsd(input: {
  reviewer: Pick<
    SlackReviewer,
    | "maxDiffChars"
    | "maxOutputTokens"
    | "maxCostUsd"
    | "cloneRepo"
    | "verifyFindings"
    | "unlimitedTokens"
  >;
  rates?: UsageRates;
  /** Costs of this reviewer's recent reviews, newest first. */
  pastUsd?: readonly number[];
}): SlackReviewPreviewEstimate {
  const { reviewer } = input;
  const capUsd = reviewer.maxCostUsd > 0 ? reviewer.maxCostUsd : undefined;
  const capped = (usd: number) => (capUsd !== undefined ? Math.min(usd, capUsd) : usd);
  const cap = capUsd !== undefined ? { capUsd } : {};
  const past = (input.pastUsd ?? []).filter((usd) => Number.isFinite(usd) && usd >= 0).slice(0, 20);
  if (past.length >= SLACK_REVIEW_PREVIEW_MIN_HISTORY) {
    const mean = past.reduce((sum, usd) => sum + usd, 0) / past.length;
    return { perPrUsd: capped(mean), basis: "history", ...cap };
  }
  const diffChars = reviewer.unlimitedTokens
    ? TYPICAL_DIFF_CHARS
    : Math.min(reviewer.maxDiffChars, TYPICAL_DIFF_CHARS);
  const once = estimateUsd(
    {
      inputTokens: PROMPT_OVERHEAD_TOKENS + Math.ceil(diffChars / 4),
      outputTokens: reviewer.maxOutputTokens,
    },
    input.rates,
  );
  if (once === undefined) return { basis: "unknown", ...cap };
  const usd = once * (reviewer.cloneRepo ? 2 : 1) * (reviewer.verifyFindings ? 1.25 : 1);
  return { perPrUsd: capped(usd), basis: "price", ...cap };
}
