/**
 * Which pull requests get reviewed, and what thread replies ask for: finished-run shapes, PR link
 * detection, re-review / dismiss / stop / retry requests, mentions, and the repo, base, requester
 * and author gates. Re-exported from `./slackReviewer.ts`.
 */
import type { TokenUsage } from "./session.js";
import type { SlackReviewTriage } from "./slackReviewTriage.js";
import type { SlackSuggestedReviewer } from "./slackReviewOwners.js";
import type { SlackSpecialistPass } from "./slackReviewSpecialists.js";
import type { SlackReviewProveRecord } from "./slackReviewProve.js";
import type { SlackReviewVisualRecord } from "./slackReviewVisual.js";
import type { SlackFixLoopRunRecord } from "./slackReviewFixLoop.js";
import type { SlackReviewCiFailuresRecord } from "./slackReviewCiFailures.js";
import type { SlackReviewerStats } from "./slackReviewStats.js";
import type { SlackReviewerPollStatus } from "./slackReviewerPolling.js";
import type { SlackReviewerSettingsChange } from "./slackReviewerCommands.js";
import { type ParsedPullUrl, parsePullUrl } from "../ci.js";
import type { SlackMessage } from "./slack.js";
import type { SlackReviewComment } from "./slackReviewResult.js";
import type { SlackDependencySummary } from "./slackReviewDeps.js";
import type { SlackDocsDriftRecord } from "./slackReviewDocsDrift.js";
import type { SlackCoverageSummary } from "./slackReviewCoverage.js";
import type { SlackReviewSignals } from "./slackReviewerRecommend.js";
import {
  SLACK_REVIEWER_MAX_LINKS_PER_MESSAGE,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "./slackReviewerConfig.js";
import { reviewGlobToRegExp } from "./slackReviewDiff.js";

export type SlackReviewOutcome =
  | "approved"
  | "commented"
  | "changesRequested"
  | "clean"
  | "skipped"
  | "failed"
  /** Answered a question asked in a review thread. */
  | "answered";

/** 👍 / 👎 reactions on a reviewer's final message. */
export interface SlackReviewVotes {
  up: number;
  down: number;
}

/** One finished review, as `GET /api/slack/reviewers/runs` returns it. */
export interface SlackReviewRun {
  elapsedMs?: number;
  riskScore?: number;
  riskSummary?: string;
  completeness?: "partial" | "complete";
  reviewerId: string;
  pr: string;
  url: string;
  outcome: SlackReviewOutcome;
  reason?: string;
  model?: string;
  usage?: TokenUsage & { cacheWriteTokens?: number };
  usd?: number;
  comments?: number;
  at: string;
  /** Kept findings, numbered as the Slack reply and PR review number them. */
  findings?: SlackReviewComment[];
  summary?: string;
  /** Run from Try it with "Dry run": nothing was posted to the PR or Slack, and nothing was recorded. */
  dryRun?: boolean;
  /** The final Slack message, so 👍 / 👎 on it can be counted. */
  resultTs?: string;
  votes?: SlackReviewVotes;
  /**
   * A partial review (`partialReviews`): some parts of a split PR failed and the rest were posted.
   * `missed` are the 1-based part numbers, `files` the paths those parts held.
   */
  partial?: { parts: number; missed: number[]; files: string[] };
  /** Server-internal: the failure looked temporary, so the service retries once. Never saved. */
  retryable?: boolean;
  /** Server-internal: how long the provider said to wait before trying again. Never saved. */
  retryAfterMs?: number;
  /** Slack channel and thread root the review was discussed in, so the chat can be opened. */
  channelId?: string;
  threadTs?: string;
  /** Trace of the model's thinking and tool calls for this run (`GET /api/slack/reviewers/traces/:id`). */
  traceId?: string;
  /** The conversation this run belongs to in Reviews → Chats. Added when runs are read, not saved. */
  conversationId?: string;
  /** The question this run answered, who asked it, and whether it came from Reviews → Chats. */
  question?: string;
  asker?: string;
  fromApp?: boolean;
  /** The answer it gave. */
  answer?: string;
  /** Blocker / major findings double-checked before posting (`verifyFindings`), and what changed. */
  verification?: SlackReviewVerification;
  /** Earlier findings a follow-up review found fixed. */
  resolved?: number;
  /** Options read from the request ("include nits", "focus: security", "with opus"). */
  options?: string[];
  /** Why this review's settings differ from the reviewer's (`resolveEffectiveSlackReviewer` notes). */
  effective?: string[];
  /** Risk, walkthrough and test plan the model gave (`triage`). */
  triage?: SlackReviewTriage;
  /** The user-facing changelog line the model wrote (`releaseNotes`), when it wrote one. */
  releaseNote?: string;
  /** People suggested for a human review (`suggestReviewers`). */
  suggestedReviewers?: SlackSuggestedReviewer[];
  /** Specialist passes that ran (`specialistPasses`), and how many findings two or more agreed on. */
  specialists?: {
    passes: SlackSpecialistPass[];
    failed?: SlackSpecialistPass[];
    skipped?: SlackSpecialistPass[];
    agreed: number;
    merged: number;
  };
  /** What the PR changes in manifests and lockfiles (`dependencyCheck`). */
  dependencies?: SlackDependencySummary;
  /** Credentials the secret scan found on added lines (`secretScan`). */
  secrets?: number;
  /** Changed lines the CI coverage report covers (`coverage`), when a report was found. */
  coverage?: SlackCoverageSummary;
  /** What `proveFindings` reproduced with a test in the sandbox, and the existing tests' run. */
  prove?: SlackReviewProveRecord;
  /** What `visualCheck` screenshotted, posted and found. */
  visual?: SlackReviewVisualRecord;
  /** This review checked a fix loop round (`fixLoop`): what it found fixed and what was left. */
  fixLoop?: SlackFixLoopRunRecord;
  /** The failing CI checks `ciFailures` read, each with its one-line cause and flaky mark. */
  ciFailures?: SlackReviewCiFailuresRecord;
  /** Changed names searched for in the docs and stale mentions reported (`docsDrift`). */
  docsDrift?: SlackDocsDriftRecord;
  /** Cheap signals this review saw (CI red, diff over budget, …), for feature tips. */
  signals?: SlackReviewSignals;
}

/** What the `verifyFindings` check did on one review. */
export interface SlackReviewVerification {
  /** Findings sent to the check. */
  checked: number;
  /** Rejected and dropped, by their severity before the check. */
  rejected: Partial<Record<SlackReviewSeverity, number>>;
  /** Moved to a lower severity. */
  downgraded: number;
  /** The model that made the check. */
  model?: string;
  /** The check failed or its reply couldn't be read; the findings were posted unchanged. */
  failed?: boolean;
}

/** A review or thread answer queued or running now, as `GET /api/slack/reviewers/runs` returns it. */
export interface SlackReviewActive {
  reviewerId: string;
  pr: string;
  url: string;
  kind: "review" | "answer";
  status: "queued" | "running";
  /** When it was queued. */
  since: string;
  channelId?: string;
  threadTs?: string;
  dryRun?: boolean;
  /** Live trace of the model's thinking and tool calls, once the run has started. */
  traceId?: string;
  /** The conversation it belongs to in Reviews → Chats. Unset for replays, which have none. */
  conversationId?: string;
  /** A benchmark, preview or shadow replay: not part of any conversation. */
  replay?: boolean;
  question?: string;
  asker?: string;
  fromApp?: boolean;
}

/** A review chat the reviewer still watches for "re-review", dismissals and questions. */
export interface SlackReviewThread {
  reviewerId: string;
  pr: string;
  url: string;
  channelId: string;
  threadTs: string;
  /** Last review in the thread. Watching stops a week after it, or when the PR merges or closes. */
  at: string;
  answers?: number;
}

/** `GET /api/slack/reviewers/runs`. */
export interface SlackReviewRunsResponse {
  runs: SlackReviewRun[];
  feedback?: Record<string, SlackReviewerFeedback>;
  /** Reviews and answers queued or running now. */
  active?: SlackReviewActive[];
  /** Review chats still watched, newest first. */
  threads?: SlackReviewThread[];
  /** Per-reviewer accuracy over the last 30 days (`GET /api/slack/reviewers/:id/stats` for other windows). */
  stats?: Record<string, SlackReviewerStats>;
  /** What each enabled reviewer polls at now (Settings → Polling). */
  polling?: Record<string, SlackReviewerPollStatus>;
  /** Per-reviewer totals for today (UTC), for the spend gauge on each reviewer card. */
  today?: Record<string, SlackReviewerToday>;
  /** Settings changed from Slack per reviewer (`@Locus quieter`, `pause`, …), newest first. */
  slackChanges?: Record<string, SlackReviewerSettingsChange[]>;
}

/** One reviewer's reviews, failures and estimated spend so far today (UTC). */
export interface SlackReviewerToday {
  reviews: number;
  failed: number;
  /** Undefined when no run today had a known price. */
  usd?: number;
}

/** Per-reviewer feedback totals for Settings. */
export interface SlackReviewerFeedback {
  up: number;
  down: number;
  /** Final messages counted (reviews with a Slack reply in a watched thread). */
  reviews: number;
}

/** 👍 (`+1`, `thumbsup`) and 👎 (`-1`, `thumbsdown`) on a message. Other reactions don't count. */
export function slackReviewVotes(
  reactions: Array<{ name: string; count: number }> | undefined,
): SlackReviewVotes {
  let up = 0;
  let down = 0;
  for (const row of reactions ?? []) {
    const name = row.name.split("::")[0];
    if (name === "+1" || name === "thumbsup") up += row.count;
    else if (name === "-1" || name === "thumbsdown") down += row.count;
  }
  return { up, down };
}

// ---------------------------------------------------------------------------------------------
// Link detection (no model)

/**
 * PR / MR links in a Slack message, in order, deduplicated. Slack wraps links as
 * `<https://…|label>`; plain URLs work too.
 */
export function extractPullUrls(
  text: string,
  max = SLACK_REVIEWER_MAX_LINKS_PER_MESSAGE,
): ParsedPullUrl[] {
  const out: ParsedPullUrl[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>|"'`]+/g)) {
    const raw = match[0].replace(/[).,;:!?\]]+$/, "");
    const parsed = parsePullUrl(raw);
    if (!parsed) continue;
    const key = slackReviewPullKey(parsed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
    if (out.length >= max) break;
  }
  return out;
}

export function slackReviewPullKey(
  pr: Pick<ParsedPullUrl, "host" | "owner" | "repo" | "number">,
): string {
  return `${pr.host.toLowerCase()}/${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}#${pr.number}`;
}

export function slackReviewPullLabel(pr: Pick<ParsedPullUrl, "owner" | "repo" | "number">): string {
  return `${pr.owner}/${pr.repo}#${pr.number}`;
}

/**
 * A thread reply that asks the reviewer to look again: "re-review", "rereview", "re review",
 * "review again", "take another look", "PTAL". Matched with a regex, not a model. Words only, so
 * "already reviewed" or "preview" do not count.
 */
export const SLACK_REREVIEW_REQUEST =
  /(?:^|[^a-z0-9])(?:re[- ]?review|review (?:it |this )?(?:again|once more)|(?:take )?another look|ptal)(?:$|[^a-z0-9])/i;

export function isSlackRereviewRequest(text: string | undefined): boolean {
  return Boolean(text && SLACK_REREVIEW_REQUEST.test(text));
}

/** An explicit thread command to review the full PR diff, even at the same commit. */
export function isSlackFullRereviewRequest(
  text: string | undefined,
  mentionIds: string[],
): boolean {
  const request = slackReviewerQuestion(text, mentionIds) ?? text?.trim();
  return Boolean(
    request &&
    /^(?:please\s+)?(?:(?:force )?full (?:re[- ]?)?review|force re[- ]?review)(?:\s+please)?[.!?]*$/i.test(
      request,
    ),
  );
}

// "dismiss", not "dismissed": the past tense is how a reviewer reports a dismissal, and reading
// another reviewer's ":ok_hand: Dismissed #1" as a request made two of them loop.
export const SLACK_DISMISS_WORDS =
  /(?:^|[^a-z0-9])(?:won[’']?t[- ]?fix|wontfix|false[- ]positives?|not (?:an? )?(?:issue|bug|problem)s?|by design|intended|dismiss|ignore)(?:$|[^a-z0-9])/i;

/**
 * Text a dismissal is read from: Slack links (`<url|acme/api#12>`), mentions and inline code
 * dropped, and en-dash finding ranges ("has 3 findings (#1–#3)", as the reviewer writes them) removed, so none of
 * their `#n` count as finding ids.
 */
export function slackDismissText(text: string): string {
  return text
    .replace(/<[^<>\n]*>/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/#\d{1,2}\s*[–—]\s*#?\d{1,2}(?!\d)/g, " ");
}

/**
 * Findings a thread reply dismisses: "won't fix #2", "#1 and #3 are false positives", "dismiss
 * all". Needs a dismiss word and either `#n` ids or "all". Matched with a regex, not a model.
 */
export function parseSlackDismissRequest(
  raw: string | undefined,
): { ids: number[] } | { all: true } | undefined {
  if (!raw) return undefined;
  const text = slackDismissText(raw);
  if (!SLACK_DISMISS_WORDS.test(text)) return undefined;
  const ids = [...text.matchAll(/(?:^|[^\w&/])#(\d{1,2})(?!\d)/g)]
    .map((match) => Number(match[1]))
    .filter((n) => n >= 1);
  if (ids.length) return { ids: [...new Set(ids)] };
  if (
    /(?:^|[^a-z0-9])(?:dismiss|ignore) (?:them )?all(?:$|[^a-z0-9])|all (?:of them )?(?:are )?(?:false positives|won[’']?t fix)/i.test(
      text,
    )
  )
    return { all: true };
  return undefined;
}

/**
 * "stop watching this thread", "@Locus unwatch", "stop reviewing this PR": stop reading the thread
 * for re-reviews, dismissals and questions. A reply that @-mentions someone counts only when one
 * of the mentions is this reviewer (`mentionIds`), so one of two reviewers in a channel can be
 * told to stop on its own; without a mention every reviewer watching the thread stops.
 */
export function isSlackStopWatchingRequest(
  text: string | undefined,
  mentionIds: string[],
): boolean {
  if (!text) return false;
  const ids = mentionIds.filter(Boolean);
  let mentions = 0;
  let ours = false;
  const rest = text.replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_whole, id: string) => {
    mentions += 1;
    if (ids.includes(id)) ours = true;
    return " ";
  });
  if (mentions && !ours) return false;
  return /^(?:(?:hey|hi|ok|okay)[\s,!]+)?(?:please[\s,]+)?(?:(?:can|could|would|will) you[\s,]+(?:please[\s,]+)?)?(?:(?:stop|quit) (?:watching|following|monitoring|reviewing)|unwatch|unfollow)(?: (?:this|the) (?:thread|pr|pull request))?(?:[\s,]+please)?[\s.!?]*$/i.test(
    rest.replace(/^[\s,:]+/, "").trim(),
  );
}

/**
 * A thread reply that @-mentions the reviewer (`<@U…>` for one of `mentionIds`). Returns the
 * question with the mention removed, or undefined.
 */
export function slackReviewerQuestion(
  text: string | undefined,
  mentionIds: string[],
): string | undefined {
  if (!text) return undefined;
  const ids = mentionIds.filter(Boolean);
  if (!ids.length) return undefined;
  let mentioned = false;
  const stripped = text.replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (whole, id: string) => {
    if (!ids.includes(id)) return whole;
    mentioned = true;
    return "";
  });
  if (!mentioned) return undefined;
  const question = stripped.replace(/^[\s,:]+/, "").trim();
  return question || undefined;
}

/**
 * A thread reply that @-mentions the reviewer and asks it to review: "@Locus can you review
 * again", "@Locus review this please", "@Locus take another look", "@Locus could you re-review".
 * Wider than `isSlackRereviewRequest`, because the mention says who is being asked; a question
 * that merely uses the word ("@Locus why did the review flag #2?") still counts as a question.
 */
export const SLACK_MENTION_REVIEW_REQUEST =
  /^(?:(?:hey|hi|ok|okay)[\s,!]+)?(?:please[\s,]+)?(?:(?:can|could|would|will) you[\s,]+(?:please[\s,]+)?|pls[\s,]+)?(?:(?:re[- ]?)?review|take (?:a|another) look|have (?:a|another) look|look again|check (?:it|this) again)\b(?![- ]?(?:ed|s|er|ers)\b)/i;

export function isSlackMentionReviewRequest(
  text: string | undefined,
  mentionIds: string[],
): boolean {
  const rest = slackReviewerQuestion(text, mentionIds);
  return Boolean(rest && SLACK_MENTION_REVIEW_REQUEST.test(rest.replace(/^[\s,:!]+/, "")));
}

/**
 * A reply that tags the reviewer in a thread it isn't watching and asks for a review: a review
 * request ("@Locus review this", "@Locus can you take a look") or a PR link next to the mention.
 */
export function isSlackMentionReviewAsk(text: string | undefined, mentionIds: string[]): boolean {
  if (isSlackMentionReviewRequest(text, mentionIds)) return true;
  const rest = slackReviewerQuestion(text, mentionIds);
  return Boolean(rest && extractPullUrls(rest).length);
}

/**
 * The PRs a mention in a thread asks about: the links in the mention itself, else in the thread's
 * first post, else in the newest earlier reply that has any. `text` is where they were found, for
 * `canonicalPullUrl`.
 */
export function slackMentionPulls(
  thread: Array<Pick<SlackMessage, "ts" | "text">>,
  rootTs: string,
  request: Pick<SlackMessage, "ts" | "text">,
): { pulls: ParsedPullUrl[]; text: string } {
  const own = extractPullUrls(request.text ?? "");
  if (own.length) return { pulls: own, text: request.text };
  const root = thread.find((message) => message.ts === rootTs);
  const fromRoot = extractPullUrls(root?.text ?? "");
  if (root && fromRoot.length) return { pulls: fromRoot, text: root.text };
  const earlier = thread
    .filter((message) => message.ts !== rootTs && Number(message.ts) < Number(request.ts))
    .sort((a, b) => Number(b.ts) - Number(a.ts));
  for (const message of earlier) {
    const pulls = extractPullUrls(message.text ?? "");
    if (pulls.length) return { pulls, text: message.text };
  }
  return { pulls: [], text: "" };
}

/**
 * What the reviewer did with a message that tagged it:
 * - `review`: queued a review of the PR(s) it found.
 * - `rereview`: asked for another look in a review thread it watches.
 * - `answer`: queued an answer to a question.
 * - `stop`: stopped watching the thread.
 * - `dismiss`: dismissed findings ("@Locus won't fix #2").
 * - `feedback`: rated findings ("@Locus #2 good catch"); no reply.
 * - `fix`: asked for a fix ("fix #2", the Fix button, "@locus fix #2" on the PR); started one or said why not.
 * - `no-pr`: asked for a review, but no PR link was in the message or its thread.
 * - `help`: a tag it can't act on (a question with no PR, or with answers off); it replied how to use it.
 * - `limit`: a question past the per-thread answer limit; no reply.
 * - `not-allowed`: from someone outside `allowedRequesters` or in `excludedUsers`; no reply.
 * - `stopped`: the post is marked merged or declined; no reply.
 * - `paused`: asked for a review while the reviewer is paused; it said so in the thread.
 * - `settings`: a settings command (`@locus quieter`, `pause`, `skip`, `undo`, `help`, `settings`);
 *   it replied with what changed or why not. See `slackReviewerCommands.ts`.
 */
export type SlackMentionOutcome =
  | "review"
  | "rereview"
  | "answer"
  | "stop"
  | "dismiss"
  | "feedback"
  | "fix"
  | "no-pr"
  | "help"
  | "limit"
  | "not-allowed"
  | "stopped"
  | "paused"
  | "settings";

/** One message that tagged a reviewer, for Settings → Mentions. */
export interface SlackReviewerMention {
  /** When the reviewer handled it. */
  at: string;
  channelId: string;
  /** The tagging message. */
  ts: string;
  /** Its thread root, when it was a thread reply. */
  threadTs?: string;
  userId?: string;
  userName?: string;
  /** The message with the mention removed, at most `SLACK_MENTION_TEXT_MAX` characters. */
  text: string;
  outcome: SlackMentionOutcome;
  /** PR(s) it acted on, as `owner/repo#n`. */
  prs?: string[];
}

/** Mentions kept per reviewer, newest first. */
export const SLACK_MENTIONS_MAX = 100;
export const SLACK_MENTION_TEXT_MAX = 280;

/** Whether `text` @-mentions one of `mentionIds` (`<@U…>`). */
export function slackMentionsReviewer(text: string | undefined, mentionIds: string[]): boolean {
  if (!text) return false;
  const ids = mentionIds.filter(Boolean);
  if (!ids.length) return false;
  for (const match of text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)) {
    if (ids.includes(match[1]!)) return true;
  }
  return false;
}

/** Add `mention` to the front of `log`, replacing an earlier row for the same message, capped. */
export function addSlackMention(
  log: SlackReviewerMention[] | undefined,
  mention: Omit<SlackReviewerMention, "text"> & { text?: string },
): SlackReviewerMention[] {
  const raw = (mention.text ?? "").replace(/\s+/g, " ").trim();
  const text =
    raw.length > SLACK_MENTION_TEXT_MAX ? `${raw.slice(0, SLACK_MENTION_TEXT_MAX - 1)}…` : raw;
  const row: SlackReviewerMention = { ...mention, text };
  const rest = (log ?? []).filter((old) => !(old.channelId === row.channelId && old.ts === row.ts));
  return [row, ...rest].slice(0, SLACK_MENTIONS_MAX);
}

export function slackReviewerRepoAllowed(
  reviewer: Pick<SlackReviewer, "repos">,
  pr: Pick<ParsedPullUrl, "owner" | "repo">,
): boolean {
  if (!reviewer.repos.length) return true;
  const full = `${pr.owner}/${pr.repo}`;
  return reviewer.repos.some((pattern) =>
    reviewGlobToRegExp(pattern.replace(/\*\*/g, "*")).test(full),
  );
}

/** Base branch filter: `baseBranches` globs (`*` stays within a `/` segment, `**` crosses). Empty = any. */
export function slackReviewerBaseAllowed(
  reviewer: Pick<SlackReviewer, "baseBranches">,
  baseRef: string,
): boolean {
  if (!reviewer.baseBranches?.length) return true;
  const ref = baseRef.replace(/^refs\/heads\//, "");
  return reviewer.baseBranches.some((pattern) => reviewGlobToRegExp(pattern).test(ref));
}

/**
 * Who may ask for a review: never anyone in `excludedUsers`; otherwise anyone with an empty
 * `allowedRequesters`, else only those ids.
 */
export function slackReviewerRequesterAllowed(
  reviewer: Pick<SlackReviewer, "allowedRequesters"> &
    Partial<Pick<SlackReviewer, "excludedUsers">>,
  userId: string | undefined,
): boolean {
  if (userId && reviewer.excludedUsers?.includes(userId.toUpperCase())) return false;
  if (!reviewer.allowedRequesters?.length) return true;
  return Boolean(userId && reviewer.allowedRequesters.includes(userId.toUpperCase()));
}

/** A PR author whose forge login maps (`authorSlackIds`) to a Slack id in `excludedUsers`. */
export function slackReviewerAuthorExcluded(
  reviewer: Pick<SlackReviewer, "authorSlackIds"> & Partial<Pick<SlackReviewer, "excludedUsers">>,
  author: string | undefined,
): boolean {
  if (!reviewer.excludedUsers?.length || !author) return false;
  const id = reviewer.authorSlackIds[author.trim().replace(/^@/, "").toLowerCase()];
  return Boolean(id && reviewer.excludedUsers.includes(id.toUpperCase()));
}

/** `[skip review]`, `[no review]`, `[skip-review]` or `[no-review]` in a PR title. */
export const SLACK_REVIEW_SKIP_TITLE = /\[(?:skip|no)[ _-]?review\]/i;

/**
 * Why the PR author opted this PR out of review: a `skipLabels` label or the title marker.
 * Undefined when it wasn't. Labels match in any case.
 */
export function slackReviewOptOut(
  reviewer: Pick<SlackReviewer, "skipLabels">,
  pull: { title?: string; labels?: string[] },
): string | undefined {
  const wanted = new Set((reviewer.skipLabels ?? []).map((row) => row.trim().toLowerCase()));
  const label = (pull.labels ?? []).find((row) => wanted.has(row.trim().toLowerCase()));
  if (label) return `it has the \`${label}\` label`;
  const marker = SLACK_REVIEW_SKIP_TITLE.exec(pull.title ?? "");
  if (marker) return `its title says ${marker[0]}`;
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Retry

/**
 * A thread reply asking the reviewer to run a failed review again: "retry", "try again", "run it
 * again". A re-review request ("review again") is matched first and wins.
 */
export const SLACK_RETRY_REQUEST =
  /(?:^|[^a-z0-9])(?:retry|try (?:it |that )?again|run (?:it |that )?again)(?:$|[^a-z0-9])/i;

export function isSlackRetryRequest(text: string | undefined): boolean {
  return Boolean(text && SLACK_RETRY_REQUEST.test(text));
}

/**
 * Whether a failed model call is likely to work if repeated shortly: rate limits, overload, 5xx,
 * timeouts and dropped connections. Bad keys, unknown models and oversize prompts are not.
 */
export function isTransientReviewError(message: string): boolean {
  if (
    /context|too (?:long|large)|maximum.*tokens|invalid|unauthori[sz]ed|forbidden|not found|40[0134]\b/i.test(
      message,
    )
  ) {
    return false;
  }
  return /\b(?:429|5\d\d)\b|rate.?limit|overloaded|temporar|unavailable|timed? ?out|timeout|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network/i.test(
    message,
  );
}
