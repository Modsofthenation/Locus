/**
 * Slack PR reviewer: what the team does with findings, beyond dismissing them.
 *
 * - **Fixes.** When a follow-up review marks an earlier finding `resolved`, the author fixed it.
 *   With `learnFromFixes` it is remembered per repo as a positive example, and the most relevant
 *   few go with later reviews in that repo as issues this team acts on. They quote model findings
 *   on PR code, so they are fenced as untrusted data.
 * - **Per-finding feedback.** "#2 👍", "#2 good catch", "#3 👎", "#1 not useful" in a review
 *   thread rate one finding. Matched with a regex, no model call. A 👎 is negative feedback only:
 *   it does not dismiss the finding ("won't fix" / "false positive" do that).
 */
import { wrapUntrusted } from "../untrusted.js";
import type { SlackRepoMiss } from "./slackReviewMisses.js";
import {
  slackDismissText,
  slackFindingSimilarity,
  type SlackPriorFinding,
  type SlackRepoNote,
  type SlackReviewCategory,
  type SlackReviewSeverity,
} from "./slackReviewer.js";

// ---------------------------------------------------------------------------------------------
// Fixes remembered per repo

/** An earlier finding a follow-up review found fixed, remembered for the whole repo. */
export interface SlackRepoFix {
  path: string;
  severity: SlackReviewSeverity;
  category?: SlackReviewCategory;
  /** First sentence of the finding, at most `SLACK_REPO_FIX_TEXT_MAX` characters. */
  body: string;
  /** `owner/repo#n` it was fixed on. */
  pr: string;
  /** When the follow-up found it fixed. */
  at: string;
}

/** Fixes kept per repo, newest last. */
export const SLACK_REPO_FIXES_MAX = 20;
/** Fixes sent with one review. */
export const SLACK_REPO_FIXES_SENT = 5;
export const SLACK_REPO_FIX_TEXT_MAX = 200;

/** The first sentence of a finding (the claim; the rest is usually reasoning), trimmed. */
export function slackFindingFirstSentence(body: string, max = SLACK_REPO_FIX_TEXT_MAX): string {
  let text = body.replace(/\s+/g, " ").trim();
  const sentence = /^(.{20,}?[.!?])(?:\s|$)/.exec(text);
  if (sentence) text = sentence[1]!;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Resolved earlier findings as repo fixes. */
export function slackRepoFixesFrom(
  resolved: SlackPriorFinding[],
  pr: string,
  at: string,
): SlackRepoFix[] {
  return resolved.map((row) => ({
    path: row.path,
    severity: row.severity,
    ...(row.category ? { category: row.category } : {}),
    body: slackFindingFirstSentence(row.body),
    pr,
    at,
  }));
}

/** Add fixes, replacing near-duplicates on the same path, and keep the newest `SLACK_REPO_FIXES_MAX`. */
export function mergeSlackRepoFixes(
  current: SlackRepoFix[] | undefined,
  added: SlackRepoFix[],
): SlackRepoFix[] {
  const out = [...(current ?? [])];
  for (const fix of added) {
    const dup = out.findIndex(
      (old) =>
        old.path === fix.path &&
        (old.body === fix.body || slackFindingSimilarity(old.body, fix.body) >= 0.8),
    );
    if (dup >= 0) out.splice(dup, 1);
    out.push(fix);
  }
  return out.slice(-SLACK_REPO_FIXES_MAX);
}

/**
 * The fixes most relevant to a PR, at most `SLACK_REPO_FIXES_SENT`: those on files the PR touches
 * first, then those in a category of the "mix" (the categories of the fixes on touched files and
 * of `categories`, this PR's earlier findings), then the newest.
 */
export function pickSlackRepoFixes(
  fixes: SlackRepoFix[] | undefined,
  opts: { changedPaths?: string[]; categories?: Iterable<SlackReviewCategory | undefined> } = {},
): SlackRepoFix[] {
  if (!fixes?.length) return [];
  const touched = new Set(opts.changedPaths ?? []);
  const mix = new Set<SlackReviewCategory>();
  for (const category of opts.categories ?? []) if (category) mix.add(category);
  for (const fix of fixes) if (fix.category && touched.has(fix.path)) mix.add(fix.category);
  const score = (fix: SlackRepoFix) =>
    (touched.has(fix.path) ? 2 : 0) + (fix.category && mix.has(fix.category) ? 1 : 0);
  return fixes
    .map((fix, index) => ({ fix, index, score: score(fix) }))
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, SLACK_REPO_FIXES_SENT)
    .map((row) => row.fix);
}

/**
 * Fixes on earlier PRs in this repo, for the user message next to the remembered dismissals.
 * Fenced: they quote model findings on PR code. "" when none are picked.
 */
export function buildSlackReviewRepoFixes(
  fixes: SlackRepoFix[] | undefined,
  opts: { changedPaths?: string[]; categories?: Iterable<SlackReviewCategory | undefined> } = {},
): string {
  const picked = pickSlackRepoFixes(fixes, opts);
  if (!picked.length) return "";
  return [
    "Issues this team has acted on: on earlier PRs in this repo a review raised these and the author fixed them. The same kind of problem in this PR is worth raising. They are examples, not findings for this PR: don't raise one only because it is listed here.",
    wrapUntrusted({
      kind: "pr-text",
      source: "repo-fixes",
      text: picked
        .map(
          (row) =>
            `- (fixed in ${row.pr}) [${row.severity}${row.category ? `/${row.category}` : ""}] ${row.path}: ${row.body}`,
        )
        .join("\n"),
    }),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Per-finding feedback in the thread

export type SlackFindingVote = "up" | "down";

/** Reaction the reviewer leaves on a reply that rated findings, when it uses reactions. */
export const SLACK_FINDING_FEEDBACK_REACTION = "heavy_check_mark";

/** 👍 as Unicode or Slack shortcode (`:+1:`, `:thumbsup:`, with a skin tone), or words. */
const UP_WORDS = String.raw`👍[\u{1F3FB}-\u{1F3FF}]?|:(?:\+1|thumbsup)(?::skin-tone-[2-6]:)?:|good (?:catch|find|call|point)|(?:nice|great) (?:catch|find|one)|nice|useful|helpful|valid|agreed|\+1`;
/** 👎 likewise. Checked before 👍, so "not useful" isn't read as "useful". */
const DOWN_WORDS = String.raw`👎[\u{1F3FB}-\u{1F3FF}]?|:(?:-1|thumbsdown)(?::skin-tone-[2-6]:)?:|not (?:very |really )?(?:useful|helpful|valid)|unhelpful|useless|noise|noisy|meh|-1`;
/** Right after `#n`: an optional separator or "is (a)", then the vote. */
const VOTE_AFTER = new RegExp(
  String.raw`^\s*(?:[-—–=,]\s+|[,=]\s*|:\s+)?(?:(?:is|was)\s+(?:an?\s+)?(?:really\s+|very\s+)?)?(?:(${DOWN_WORDS})|(${UP_WORDS}))(?![a-z0-9])`,
  "iu",
);
/** Before the first `#n`: "👍 #2", "good catch on #2". */
const VOTE_BEFORE = new RegExp(
  String.raw`(?:^|[^a-z0-9])(?:(${DOWN_WORDS})|(${UP_WORDS}))\s*(?:on|for|to)?\s*$`,
  "iu",
);
/** Between two ids that share one vote: "#1 and #2 👍". */
const CONNECTOR = /^\s*(?:,|and|&|\+|\/|or)?\s*$/i;
/** `#n` as the dismissal parser reads it: not inside a word, a link path or an HTML entity. */
const FINDING_ID = /(?:^|[^\w&/])#(\d{1,2})(?!\d)/g;

function voteOf(match: RegExpExecArray | null): SlackFindingVote | undefined {
  if (!match) return undefined;
  return match[1] ? "down" : match[2] ? "up" : undefined;
}

/**
 * Votes a thread reply gives findings: "#2 👍", "#2 good catch", "#3 👎", "#1 not useful",
 * "#1 and #3 👍", "👍 #2", "#1 👍 #2 👎". Ids come from the same text the dismissal parser reads
 * (links, inline code and "#1–#3" ranges don't count). A later vote for the same id wins.
 * Matched with a regex, not a model. Undefined when there is none.
 */
export function parseSlackFindingFeedback(
  raw: string | undefined,
): Array<{ id: number; vote: SlackFindingVote }> | undefined {
  if (!raw) return undefined;
  const text = slackDismissText(raw);
  const ids = [...text.matchAll(FINDING_ID)].map((match) => ({
    id: Number(match[1]),
    start: match.index! + match[0].indexOf("#"),
    end: match.index! + match[0].length,
  }));
  if (!ids.length) return undefined;
  const votes = new Map<number, SlackFindingVote>();
  let pending: number[] = [];
  let unvoted = false;
  ids.forEach((row, i) => {
    const segment = text.slice(row.end, ids[i + 1]?.start ?? text.length);
    const vote = voteOf(VOTE_AFTER.exec(segment));
    if (vote) {
      for (const id of [...pending, row.id]) votes.set(id, vote);
      pending = [];
    } else if (ids[i + 1] && CONNECTOR.test(segment)) {
      pending.push(row.id);
    } else {
      pending = [];
      if (segment.trim()) unvoted = true;
    }
  });
  if (!votes.size && !unvoted) {
    // "👍 #2", "good catch on #1 and #2": one vote before the ids, nothing after them.
    const vote = voteOf(VOTE_BEFORE.exec(text.slice(0, ids[0]!.start)));
    if (vote) for (const row of ids) votes.set(row.id, vote);
  }
  const out = [...votes].filter(([id]) => id >= 1).map(([id, vote]) => ({ id, vote }));
  return out.length ? out : undefined;
}

/**
 * Per-finding votes on one PR's last review: `<finding id>:<Slack user>` → vote, for findings made
 * at `sha`. A new review (new `sha`) starts fresh, since the numbers change.
 */
export interface SlackFindingFeedback {
  sha: string;
  votes: Record<string, SlackFindingVote>;
}

/** Votes kept per PR. */
export const SLACK_FINDING_FEEDBACK_MAX = 200;

/**
 * Apply one person's votes to a PR's feedback. Returns the new feedback and what changed: a vote
 * that replaces the same person's earlier vote on that finding has `from`; a repeat changes
 * nothing. The input is not changed.
 */
export function applySlackFindingVotes(
  current: SlackFindingFeedback | undefined,
  sha: string,
  user: string,
  votes: Array<{ id: number; vote: SlackFindingVote }>,
): {
  feedback: SlackFindingFeedback;
  changes: Array<{ id: number; vote: SlackFindingVote; from?: SlackFindingVote }>;
} {
  const kept = current?.sha === sha ? { ...current.votes } : {};
  const changes: Array<{ id: number; vote: SlackFindingVote; from?: SlackFindingVote }> = [];
  for (const { id, vote } of votes) {
    const key = `${id}:${user}`;
    const from = kept[key];
    if (from === vote) continue;
    // Re-inserted, so the oldest votes go first when the cap is hit.
    delete kept[key];
    kept[key] = vote;
    changes.push({ id, vote, ...(from ? { from } : {}) });
  }
  const keys = Object.keys(kept);
  for (const stale of keys.slice(0, Math.max(0, keys.length - SLACK_FINDING_FEEDBACK_MAX))) {
    delete kept[stale];
  }
  return { feedback: { sha, votes: kept }, changes };
}

/**
 * `GET /api/slack/reviewers/:id/notes` split into remembered dismissals, fixes and misses. The response is
 * the dismissals by repo, as before, plus `fixes` and `misses` keys (by repo) when there are any; repo
 * keys always hold a `/`, so they can't clash with it.
 */
export function splitSlackRepoNotesResponse(raw: unknown): {
  notes: Record<string, SlackRepoNote[]>;
  fixes: Record<string, SlackRepoFix[]>;
  misses: Record<string, SlackRepoMiss[]>;
} {
  const notes: Record<string, SlackRepoNote[]> = {};
  const fixes: Record<string, SlackRepoFix[]> = {};
  const misses: Record<string, SlackRepoMiss[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { notes, fixes, misses };
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (
      (key === "fixes" || key === "misses") &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const into = (key === "fixes" ? fixes : misses) as Record<string, unknown[]>;
      for (const [repo, rows] of Object.entries(value as Record<string, unknown>)) {
        if (Array.isArray(rows) && rows.length) into[repo] = rows;
      }
    } else if (Array.isArray(value)) {
      notes[key] = value as SlackRepoNote[];
    }
  }
  return { notes, fixes, misses };
}
