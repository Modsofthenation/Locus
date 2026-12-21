/**
 * Feature recommendations for Slack PR reviewers. Most of the deeper checks are off by default,
 * and few teams read the whole settings page. Each review records a few cheap signals from data it
 * already read (no extra API or model call): CI was red, the diff didn't fit the budget, UI files
 * changed, exported APIs changed. Once a signal shows up often enough, the reviewer suggests the
 * setting that handles it, with the evidence, in Settings and the digest. Accepting applies the
 * patch; dismissing hides that tip for good (`hiddenTips`).
 *
 * Pure helpers: the pipeline records signals on each run, the ledger counts them per day.
 */
import type { PullCheck } from "./repo.js";
import type { SlackReviewer } from "./slackReviewer.js";

export const SLACK_REVIEW_SIGNALS = ["ciFailing", "overBudget", "uiFiles", "apiChanges"] as const;
export type SlackReviewSignal = (typeof SLACK_REVIEW_SIGNALS)[number];
/** Signals one review saw. */
export type SlackReviewSignals = Partial<Record<SlackReviewSignal, true>>;

/** Reviews in the window before any tip is shown. */
export const SLACK_RECOMMEND_MIN_REVIEWS = 10;
/** A signal must show up on at least this share of reviews, and at least `MIN_HITS` of them. */
export const SLACK_RECOMMEND_MIN_SHARE = 0.2;
export const SLACK_RECOMMEND_MIN_HITS = 3;
/** Digest tips at most, so the digest stays short. */
export const SLACK_RECOMMEND_DIGEST_MAX = 1;

const UI_FILE = /\.(css|scss|sass|less|tsx|jsx|vue|svelte|html?)$/i;
/** Added or removed lines that change an exported symbol, in common languages. */
const API_LINE =
  /^[+-]\s*(export\s+(default\s+)?(async\s+)?(function|class|const|let|interface|type|enum)\b|pub\s+(fn|struct|enum|trait)\b|func\s+[A-Z]|public\s+(static\s+)?[\w<>[\],\s]+\s+\w+\s*\()/;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.go$/i;

/**
 * The signals of one review from what the pipeline already holds: the PR's checks, how many files
 * didn't fit the budget, and the changed files with their patches.
 */
export function slackReviewSignals(input: {
  checks?: PullCheck[];
  omitted: number;
  files: Array<{ path: string; patch?: string }>;
}): SlackReviewSignals {
  const out: SlackReviewSignals = {};
  if ((input.checks ?? []).some((row) => row.status === "failure" || row.status === "error")) {
    out.ciFailing = true;
  }
  if (input.omitted > 0) out.overBudget = true;
  const source = input.files.filter((row) => !TEST_FILE.test(row.path));
  if (source.some((row) => UI_FILE.test(row.path))) out.uiFiles = true;
  if (source.some((row) => (row.patch ?? "").split("\n").some((line) => API_LINE.test(line)))) {
    out.apiChanges = true;
  }
  return out;
}

/** One suggestion: what to turn on, why, and the settings that do it. */
export interface SlackReviewerRecommendation {
  /** Stable id; `hiddenTips` holds the dismissed ones. */
  id: SlackReviewSignal;
  title: string;
  reason: string;
  /** Reviews in the window that showed the signal, and reviews in all. */
  evidence: { hits: number; reviews: number; days: number };
  /** The reviewer settings that follow the tip. */
  patch: Partial<SlackReviewer>;
}

/**
 * Tips for this reviewer from the signal counts over a window: only for features that are off,
 * not hidden, and only once there are enough reviews to tell.
 */
export function slackReviewerRecommendations(
  reviewer: SlackReviewer,
  stats: { reviews: number; days: number; signals?: Partial<Record<SlackReviewSignal, number>> },
): SlackReviewerRecommendation[] {
  if (stats.reviews < SLACK_RECOMMEND_MIN_REVIEWS) return [];
  const hidden = new Set(reviewer.hiddenTips ?? []);
  const out: SlackReviewerRecommendation[] = [];
  const often = (signal: SlackReviewSignal) => {
    const hits = stats.signals?.[signal] ?? 0;
    return hits >= SLACK_RECOMMEND_MIN_HITS && hits / stats.reviews >= SLACK_RECOMMEND_MIN_SHARE
      ? hits
      : 0;
  };
  const of = (hits: number) => `${hits} of the last ${stats.reviews} reviews`;
  const add = (
    id: SlackReviewSignal,
    off: boolean,
    title: string,
    why: (hits: number) => string,
    patch: Partial<SlackReviewer>,
  ) => {
    const hits = often(id);
    if (!off || !hits || hidden.has(id)) return;
    out.push({
      id,
      title,
      reason: why(hits),
      evidence: { hits, reviews: stats.reviews, days: stats.days },
      patch,
    });
  };
  add(
    "ciFailing",
    !reviewer.ciFailures.enabled || !reviewer.ciContext,
    "Explain why CI failed",
    (hits) =>
      `${of(hits)} were of a PR with failing CI. The reviewer can read the failing job's log and say which change likely broke it.`,
    { ciContext: true, ciFailures: { ...reviewer.ciFailures, enabled: true } },
  );
  add(
    "overBudget",
    !reviewer.splitLargePrs && !reviewer.unlimitedTokens,
    "Review large PRs in parts",
    (hits) =>
      `${of(hits)} didn't fit the token budget, so some files were listed by name and not reviewed. Reviewing in parts covers every file, at the cost of one model call per part.`,
    { splitLargePrs: true },
  );
  add(
    "uiFiles",
    !reviewer.visualCheck.enabled,
    "Visual check",
    (hits) =>
      `${of(hits)} changed UI files. The visual check screenshots the PR's preview and the base and reviews what changed on screen.`,
    { visualCheck: { ...reviewer.visualCheck, enabled: true } },
  );
  add(
    "apiChanges",
    !reviewer.docsDrift.enabled,
    "Docs drift",
    (hits) =>
      `${of(hits)} changed exported functions, types or classes. Docs drift checks whether the repo's docs still describe them.`,
    { docsDrift: { ...reviewer.docsDrift, enabled: true } },
  );
  return out;
}

/** The digest's tip line (at most `SLACK_RECOMMEND_DIGEST_MAX`), or "" with none. */
export function formatSlackRecommendations(tips: SlackReviewerRecommendation[]): string {
  const shown = tips.slice(0, SLACK_RECOMMEND_DIGEST_MAX);
  if (!shown.length) return "";
  return shown
    .map(
      (tip) =>
        `*Tip: turn on ${tip.title}.* ${tip.reason} Turn it on or hide the tip in Settings → Reviews → Reviewers → Suggestions.`,
    )
    .join("\n");
}
