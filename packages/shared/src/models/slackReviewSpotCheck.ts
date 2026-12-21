/**
 * Honest accuracy for Slack PR reviewers. Precision from dismissals is an upper bound, because a
 * wrong finding nobody bothered to dismiss still counts as right. Two signals close the gap:
 *
 * - **Unacknowledged at merge.** When a reviewed PR merges or closes, its last review's findings
 *   that nobody dismissed, voted on or saw fixed are counted as `unacknowledged`. Counting them as
 *   wrong gives a lower bound (`precisionFloor`).
 * - **Spot checks.** The daily digest asks people to rate a few findings picked at random (not
 *   the ones people felt strongly enough to vote on unprompted). 👍 / 👎 on exactly those findings
 *   are an unbiased sample (`spotChecks.precision`).
 *
 * Pure helpers; the server marks the picks on each PR entry and records the counts.
 */
import { matchesDismissedFinding, type SlackPriorFinding } from "./slackReviewPrompt.js";
import type { SlackFindingFeedback, SlackFindingVote } from "./slackReviewerFeedback.js";
import {
  slackReviewFindingStats,
  mergeSlackReviewStatsDeltas,
  type SlackReviewSeverityCounts,
  type SlackReviewStatsDelta,
} from "./slackReviewStats.js";

/** Findings from reviews older than this aren't picked: the context has gone stale. */
export const SLACK_SPOT_CHECK_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Characters of a finding's body quoted in the digest. */
const BODY_MAX = 140;

/** What the server keeps on a reviewed PR to know which findings it asked about. */
export interface SlackSpotCheckMark {
  /** Head SHA the asked findings were made at; votes at another head don't count. */
  sha: string;
  /** 1-based finding numbers asked about. */
  ids: number[];
  at: string;
}

/** The parts of a reviewed-PR entry these helpers read. */
export interface SlackSpotCheckEntry {
  sha: string;
  at: string;
  findings?: SlackPriorFinding[];
  findingsSha?: string;
  dismissed?: SlackPriorFinding[];
  feedback?: SlackFindingFeedback;
  spotCheck?: SlackSpotCheckMark;
}

/** The 1-based finding numbers of the last review someone voted on (at that review's head). */
function votedIds(entry: SlackSpotCheckEntry): Set<number> {
  const sha = entry.findingsSha ?? entry.sha;
  const out = new Set<number>();
  if (!entry.feedback || entry.feedback.sha !== sha) return out;
  for (const key of Object.keys(entry.feedback.votes)) {
    const id = Number(key.slice(0, key.indexOf(":")));
    if (Number.isInteger(id) && id > 0) out.add(id);
  }
  return out;
}

/**
 * Findings of the last review that are still open (not dismissed) and nobody voted on. At merge
 * or close these are `unacknowledged`; before it they are spot-check candidates. Findings a
 * follow-up found fixed are no longer in `findings`, so they never count here.
 */
export function slackUnacknowledgedFindings(
  entry: SlackSpotCheckEntry | undefined,
): Array<{ id: number; finding: SlackPriorFinding }> {
  if (!entry?.findings?.length) return [];
  const voted = votedIds(entry);
  return entry.findings.flatMap((finding, index) =>
    voted.has(index + 1) || matchesDismissedFinding(finding, entry.dismissed)
      ? []
      : [{ id: index + 1, finding }],
  );
}

/** The ledger delta for findings left unacknowledged when a PR finished. Empty when none. */
export function slackUnacknowledgedStats(findings: SlackPriorFinding[]): SlackReviewStatsDelta {
  if (!findings.length) return {};
  const unacknowledged: SlackReviewSeverityCounts = {};
  for (const row of findings)
    unacknowledged[row.severity] = (unacknowledged[row.severity] ?? 0) + 1;
  return mergeSlackReviewStatsDeltas(
    { unacknowledged },
    slackReviewFindingStats(findings, "unacknowledged"),
  );
}

/** One finding the digest asks about. */
export interface SlackSpotCheck {
  /** PR key (`slackReviewPullKey`). */
  key: string;
  label: string;
  url: string;
  /** Slack ts of the review thread, when the reviewer still knows it. */
  threadTs?: string;
  sha: string;
  id: number;
  finding: SlackPriorFinding;
}

export interface SlackSpotCheckCandidate {
  key: string;
  label: string;
  url: string;
  threadTs?: string;
  entry: SlackSpotCheckEntry;
}

/** FNV-1a, for a stable shuffle: the same day and PRs always pick the same findings. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Pick up to `count` findings to ask about: from reviews in the last week, still open, with no
 * vote, and not asked about before. Ordered by a hash of `seed` (the digest's date) so picks are
 * random across findings but repeatable. At most one finding per PR, so one noisy PR can't fill
 * the sample.
 */
export function pickSlackSpotChecks(
  candidates: SlackSpotCheckCandidate[],
  opts: { count: number; seed: string; now: number },
): SlackSpotCheck[] {
  if (opts.count <= 0) return [];
  const pool: Array<SlackSpotCheck & { order: number }> = [];
  for (const row of candidates) {
    const { entry } = row;
    if (opts.now - Date.parse(entry.at) > SLACK_SPOT_CHECK_MAX_AGE_MS) continue;
    const sha = entry.findingsSha ?? entry.sha;
    if (entry.spotCheck?.sha === sha) continue; // Already asked about this review.
    const open = slackUnacknowledgedFindings(entry);
    if (!open.length) continue;
    const ranked = open
      .map((item) => ({ ...item, order: hash(`${opts.seed}|${row.key}|${item.id}`) }))
      .sort((a, b) => a.order - b.order);
    const pick = ranked[0]!;
    pool.push({
      key: row.key,
      label: row.label,
      url: row.url,
      ...(row.threadTs ? { threadTs: row.threadTs } : {}),
      sha,
      id: pick.id,
      finding: pick.finding,
      order: pick.order,
    });
  }
  return pool
    .sort((a, b) => a.order - b.order)
    .slice(0, opts.count)
    .map(({ order: _order, ...rest }) => rest);
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > BODY_MAX ? `${flat.slice(0, BODY_MAX - 1)}…` : flat;
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The digest's spot-check block. `permalink` turns a thread ts into a link when the server has
 * one; otherwise the PR link is used.
 */
export function formatSlackSpotChecks(
  picks: SlackSpotCheck[],
  permalink?: (pick: SlackSpotCheck) => string | undefined,
): string {
  if (!picks.length) return "";
  const lines = picks.map((pick) => {
    const link = permalink?.(pick) ?? pick.url;
    return `• <${link}|${escape(pick.label)}> #${pick.id} (${pick.finding.severity}) \`${escape(pick.finding.path)}:${pick.finding.line}\`: ${escape(oneLine(pick.finding.body))}`;
  });
  return [
    "*Spot check.* Was this finding right? Reply `#N 👍` or `#N 👎` in its review thread. These are picked at random so the accuracy numbers aren't just the findings people felt strongly about.",
    ...lines,
  ].join("\n");
}

/**
 * What one vote adds to the spot-check counts, when the finding was asked about at this head.
 * `from` is the same person's earlier vote, taken back. Empty when it wasn't a spot check.
 */
export function slackSpotCheckVoteDelta(
  mark: SlackSpotCheckMark | undefined,
  sha: string,
  change: { id: number; vote: SlackFindingVote; from?: SlackFindingVote },
): SlackReviewStatsDelta {
  if (!mark || mark.sha !== sha || !mark.ids.includes(change.id)) return {};
  const counts: { up?: number; down?: number } = {};
  counts[change.vote] = (counts[change.vote] ?? 0) + 1;
  if (change.from) counts[change.from] = (counts[change.from] ?? 0) - 1;
  return { spotChecks: counts };
}
