/**
 * The Slack reviewer's persisted state (`<dataDir>/slack-reviewers/state.sqlite`, see `reviewerStateStore.ts`): per-reviewer
 * cursors, reviewed PRs, watched threads, votes, remembered dismissals, `autoReview` polling, the
 * digest and nudges, and the accuracy ledger, plus the saved queue and recent runs. Also the queued job shapes, the
 * limits that keep the file bounded, and reading and writing it.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type SlackRepoNote,
  type SlackRepoFix,
  type SlackRepoMiss,
  type SlackAccuracyWatchState,
  type SlackFindingFeedback,
  type ParsedPullUrl,
  type SlackPriorFinding,
  type SlackReviewer,
  type SlackReviewRequestOptions,
  type SlackReviewerMention,
  type SlackReviewOutcome,
  type SlackReviewRun,
  addSlackReviewStats,
  type SlackReviewStatsDay,
  type SlackReviewStatsDelta,
  type SlackAutoSeenPull,
  type SlackShadowRecord,
  type SlackReviewTuneEntry,
  type SlackFixLoopState,
  type SlackReviewerSettingsChange,
  type SlackOutcomeWatchEntry,
  type SlackReviewOutcomeRecord,
  type SlackGateState,
  type SlackRuleSuggestionState,
  type SlackReviewStackMemo,
  type SlackSpotCheckMark,
  type SlackLocalBranchRecord,
  type PullFile,
} from "@locus/shared";

export interface ReviewedEntry {
  sha: string;
  at: string;
  outcome: SlackReviewOutcome;
  /** The PR link, its author's forge login and title at the last review (App Home). */
  url?: string;
  author?: string;
  title?: string;
  /** Findings from the last review that produced any, for the follow-up review. */
  findings?: SlackPriorFinding[];
  /** Head SHA `findings` were made at (a later skip can move `sha` on). */
  findingsSha?: string;
  summary?: string;
  /** Head SHA of the last review that ran to the end. A follow-up can diff from here. */
  reviewedSha?: string;
  dashboard?: { channel: string; thread: string; ts: string; as: string };
  riskSummary?: string;
  contracts?: string[];
  impact?: string[];
  /** Findings the author dismissed in the thread ("won't fix #2"). Never raised again. */
  dismissed?: SlackPriorFinding[];
  /** Newest PR comment already checked for "won't fix" replies on the forge. */
  forgeCursor?: string;
  /** Reviews of this PR that ran to the end, for per-round reactions (💬, 💬+1, 💬+2). */
  rounds?: number;
  /** Per-finding 👍 / 👎 from thread replies ("#2 👍") on the findings made at its `sha`. */
  feedback?: SlackFindingFeedback;
  /** Newest PR comment already checked for misses (`learnFromMisses`). */
  missCursor?: string;
  /** The merge gate status last set on this PR (`mergeGate`), so an unchanged one isn't sent again. */
  gate?: { sha: string; state: SlackGateState; description: string };
  /**
   * The last finished review was partial (`partialReviews`): at head `sha`, these files' parts
   * failed. The next review sends them whole, whatever changed since.
   */
  partial?: { sha: string; files: string[] };
  /** The stacked layer the last finished review saw (`stackedPrs`), for the retarget check. */
  stack?: SlackReviewStackMemo;
  /** Findings of the last review a digest asked people to rate (`digest.spotChecks`). */
  spotCheck?: SlackSpotCheckMark;
}

/** A Slack thread the reviewer replied in, watched for "re-review" replies. */
export interface ThreadEntry {
  /** Thread root: the post that asked for the review. */
  ts: string;
  url: string;
  /** Newest reply ts already scanned. */
  cursor: string;
  /** Last review in this thread; the thread stops being watched `THREAD_WATCH_MS` after it. */
  at: string;
  /** Last time the PR was read and still open. Merged or closed stops the watch. */
  checked?: string;
  /** The reviewer's last final message in the thread, whose 👍 / 👎 are counted. */
  resultTs?: string;
  /** Questions answered in this thread. */
  answers?: number;
  /** "Comments addressed" reactions on the root at the last scan, by name. */
  addressed?: Record<string, number>;
  /**
   * The last reply in this thread was a skip that a person may override (a draft, an opt-out
   * label, an already reviewed commit): asking again here reviews anyway.
   */
  skipped?: true;
  /**
   * "Fix until clean" (`fixLoop`): the findings a fix agent is working on, the round, and the head
   * it started from. Kept here because the loop reports in this thread, is polled by the thread
   * watcher, and ends with the watch (merged, closed, "stop watching").
   */
  fixLoop?: SlackFixLoopState;
}

/** 👍 / 👎 on one final message. */
export interface FeedbackEntry {
  pr: string;
  at: string;
  up: number;
  down: number;
}

export interface ReviewerState {
  monitoring?: Record<string, { at: string; failures: number }>;
  channelId: string;
  /** Newest Slack ts already scanned. */
  cursor?: string;
  reviewed: Record<string, ReviewedEntry>;
  /** Review threads by PR key. */
  threads?: Record<string, ThreadEntry>;
  /** Votes on final messages, by message ts. */
  feedback?: Record<string, FeedbackEntry>;
  /** Findings dismissed on earlier PRs, by `slackRepoNotesKey`. Sent with later reviews of that repo. */
  repoNotes?: Record<string, SlackRepoNote[]>;
  /** Findings a follow-up found fixed on earlier PRs, by `slackRepoNotesKey`. Sent with later reviews. */
  repoFixes?: Record<string, SlackRepoFix[]>;
  /**
   * People's inline comments on reviewed PRs that no finding matched, by `slackRepoNotesKey`.
   * Sent with later reviews of the same files (`learnFromMisses`).
   */
  repoMisses?: Record<string, SlackRepoMiss[]>;
  /** What `autoReview` polling has seen. */
  autoReview?: AutoReviewState;
  /** Newest PR comment checked for "@locus review", by PR key. */
  prCommands?: Record<string, string>;
  /** Newest PR comment checked for "@locus fix #n", by PR key. */
  prFixCommands?: Record<string, string>;
  /** Accuracy ledger: one bucket per UTC day, the last 90 days. */
  stats?: SlackReviewStatsDay[];
  /** Messages that tagged the reviewer and what it did with each, newest first. */
  mentions?: SlackReviewerMention[];
  /** The daily digest: the local date it last went out, and its post (never a request). */
  digest?: {
    lastDate?: string;
    lastTs?: string;
    /** When each feature tip was last in the digest, by tip id. */
    tips?: Record<string, string>;
  };
  /** The weekly impact post: the ISO week (`slackIsoWeek`) it last went out, and its post (never a request). */
  impactReport?: { lastWeek?: string; lastTs?: string };
  /** Stale-PR nudges posted, by PR key: how many and when the last one went out. */
  nudges?: Record<string, { count: number; at: string }>;
  /**
   * Shadow mode: one record per live review with shadows, the shadow runs' findings and the live
   * findings' later outcomes (`SLACK_SHADOW_RECORDS_MAX`, `SLACK_SHADOW_KEEP_DAYS`).
   */
  shadowRecords?: SlackShadowRecord[];
  /** Settings changed from Accuracy hints, by hand or by auto-tune, newest first (at most 20). */
  tuneLog?: SlackReviewTuneEntry[];
  /** Scheduled and on-change benchmark runs (`accuracyWatch`) and their results. */
  accuracyWatch?: SlackAccuracyWatchState;
  /** Settings changed by tagging the reviewer in Slack, newest first (at most 20), for `undo`. */
  slackChanges?: SlackReviewerSettingsChange[];
  /** Merged PRs watched for reverts, fixes and new Sentry issues (`outcomeWatch`). */
  outcomeWatch?: SlackOutcomeWatchEntry[];
  /** What the outcome watch found, newest first (`SLACK_OUTCOMES_MAX`). */
  outcomes?: SlackReviewOutcomeRecord[];
  /** The last merge gate status the forge refused (`mergeGate`), for the health check. Cleared by a success. */
  gateError?: { at: string; pr: string; message: string };
  /** The last code scanning upload GitHub refused (`codeScanning`), for the health check. Cleared by a success. */
  codeScanningError?: { at: string; pr: string; message: string };
  /** Rule suggestions (`ruleSuggestions`): confirmed-finding evidence, drafted rules, what was proposed. */
  ruleSuggestions?: SlackRuleSuggestionState;
  /**
   * Local branches reviewed before their PR (`locus review`), by `slackLocalBranchKey`: the last
   * findings and the ones dismissed, which the branch's PR treats as dismissed too.
   */
  localBranches?: Record<string, SlackLocalBranchRecord>;
  /**
   * Model replies of a review that hasn't finished yet, by PR key (`reviewCheckpoint.ts`), so a
   * re-run after a failure reuses the parts already done instead of paying for them again.
   * Cleared when a review of the PR finishes.
   */
  checkpoints?: Record<string, ReviewCheckpoint>;
}

/** The model replies one unfinished review of a PR got, for one head SHA. */
export interface ReviewCheckpoint {
  headSha: string;
  /** When the newest reply was saved; a checkpoint older than a day is not reused. */
  at: string;
  /** By `reviewCheckpointKey` (the prompt without its live context, provider, model). */
  replies: Record<string, { text: string; lookups: number }>;
  /**
   * The diff size a CLI agent's prompt left room for, and the settings it came from. A re-run
   * cuts the diff the same way, or the parts wouldn't match the saved replies.
   */
  cliBudget?: { from: string; maxDiffChars: number; maxFileChars: number };
}

/** `autoReview` polling state for one reviewer. */
export interface AutoReviewState {
  /** Repos (`owner/repo`, lower case) listed at least once, so a PR new after that is new. */
  primed: Record<string, string>;
  /** Open PRs seen, by PR key. */
  pulls: Record<string, SlackAutoSeenPull & { repo: string; postTs?: string }>;
}

export interface QueuedJob {
  reviewerId: string;
  url: string;
  channelId: string;
  messageTs: string;
  requestTs?: string;
  rereview?: boolean;
  retry?: boolean;
  fullRereview?: boolean;
  options?: SlackReviewRequestOptions;
  force?: boolean;
  /** Restarts that have put this job back in the queue so far. */
  replays?: number;
  at: string;
}

export interface StateFile {
  reviewers: Record<string, ReviewerState>;
  /** Reviews queued or running when state was last saved. Replayed on start. */
  queue?: QueuedJob[];
  /** Thread questions queued or being answered when state was last saved. Replayed on start. */
  answers?: QueuedAnswer[];
  /** The last runs, newest first, so Recent reviews survives a restart. */
  runs?: SlackReviewRun[];
}

/** The commits a benchmark case reviews. */
export interface SlackReviewPin {
  baseSha: string;
  headSha: string;
}

/** A local branch reviewed before its PR exists (always a dry run). See `reviewLocal.ts`. */
export interface SlackLocalReviewJob {
  /** Keeps two local reviews of one repo apart in the queue. */
  id: string;
  base: string;
  head?: string;
  /** Unified diff sent with the request, reviewed instead of the forge's compare. */
  diff?: string;
  branch?: string;
  baseBranch?: string;
  title?: string;
  description?: string;
  /** Set by the pipeline: the files reviewed, for the findings' anchors. */
  files?: PullFile[];
  /** Set by the pipeline: dismissals carried from earlier local reviews of the branch. */
  carried?: number;
}

export interface ReviewJob {
  reviewer: SlackReviewer;
  pr: ParsedPullUrl;
  url: string;
  channelId: string;
  /** Original Slack post; replies go in its thread. Undefined for API-triggered runs with no thread. */
  messageTs?: string;
  /**
   * The reply that asked for this review in a thread that wasn't watched (an @-mention). The
   * thread is watched from after it, so the same reply doesn't ask again.
   */
  requestTs?: string;
  /** Asked for in the review thread: review again even with `rereviewOnNewCommits` off. */
  rereview?: boolean;
  /** Review the full PR diff, even if this head commit has already been reviewed. */
  fullRereview?: boolean;
  /** Options in the request text ("include nits", "focus on auth", "with opus"). */
  options?: SlackReviewRequestOptions;
  /** Settings "Try it" dry run: review, but post nothing and record nothing. */
  dryRun?: boolean;
  /**
   * Benchmark replay (always a dry run): review the diff from `baseSha` to `headSha` instead of
   * the PR's current head, whatever state the PR is in now, without its discussion or CI. Not
   * kept in Recent reviews.
   */
  pin?: SlackReviewPin;
  /** "retry" in the thread: review even a commit already reviewed. */
  retry?: boolean;
  /**
   * A shadow run (always a pinned dry run) for this shadow id: runs in the reviewer's shadow lane,
   * beside its live reviews, never ahead of them.
   */
  shadowId?: string;
  /**
   * Asked for in a thread whose last reply was a skip: review even a draft, a PR with an opt-out
   * label or title marker, or a commit already reviewed. Closed PRs and other filters still apply.
   */
  force?: boolean;
  /**
   * Queued by a fix loop to check the agent's push (`fixLoop`). Any review of a PR whose loop
   * has seen a push verifies it; this marks the one the loop asked for.
   */
  fixLoop?: { round: number };
  /** Review before the PR: a local branch or diff, with no PR on the forge yet. */
  local?: SlackLocalReviewJob;
  /**
   * Set when the job is queued and kept by its retry: marks the review it posts on the forge, so
   * a retry after a post whose answer was lost doesn't post the same review twice.
   */
  postKey?: string;
  /** How many times a restart has put this job back in the queue (`restore`). */
  replays?: number;
}

export interface AnswerJob {
  reviewer: SlackReviewer;
  pr: ParsedPullUrl;
  url: string;
  channelId: string;
  /** Review thread root. */
  threadTs: string;
  question: string;
  asker?: string;
  /** Asked in Reviews → Chats, not in Slack: the reply quotes the question. */
  fromApp?: boolean;
  /** Its entry in the state's `answers` queue, so a restart can ask it again. */
  queueId?: string;
  /** How many times a restart has put this question back in the queue. */
  replays?: number;
}

/** A question in a review thread, queued or being answered when state was saved. */
export interface QueuedAnswer {
  id: string;
  reviewerId: string;
  url: string;
  channelId: string;
  threadTs: string;
  question: string;
  asker?: string;
  fromApp?: boolean;
  replays?: number;
  at: string;
}

export const MAX_REVIEWED_PER_REVIEWER = 500;
export const MAX_RECENT_RUNS = 50;
/** A review thread quiet this long stops being watched; post the link again to restart. */
export const THREAD_WATCH_MS = 7 * 24 * 60 * 60 * 1000;
/** Questions answered per review thread, so a chatty thread can't run up a bill. */
export const MAX_ANSWERS_PER_THREAD = 10;
/** Final messages whose votes are kept per reviewer. */
export const MAX_FEEDBACK_PER_REVIEWER = 500;
/** A queued review older than this when the server starts is dropped, not replayed. */
export const QUEUE_REPLAY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * A queued review is put back at most this many times. One that was still running at each of
 * them may be what stops the server (out of memory on a huge diff), so it is dropped, not retried
 * forever.
 */
export const MAX_QUEUE_REPLAYS = 2;
/** Watched-thread key suffix for a skip reply on a second post of a PR (`<pr key> skip:<ts>`). */
export const SKIP_THREAD_KEY = " skip:";

/** Read the state file; a missing or unreadable file starts empty. */
export async function readReviewerStateFile(path: string): Promise<StateFile> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as StateFile;
    return raw && typeof raw.reviewers === "object" ? raw : { reviewers: {} };
  } catch {
    return { reviewers: {} };
  }
}

/** Write the state file through a temp file, so a crash mid-write leaves the old one whole. */
export async function writeReviewerStateFile(path: string, state: StateFile): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2));
  await rename(tmp, path);
}

/** A reviewer's slice of the state, made fresh when the reviewer is new or its channel changed. */
export function reviewerStateFor(state: StateFile, reviewer: SlackReviewer): ReviewerState {
  const current = state.reviewers[reviewer.id];
  if (current && current.channelId === reviewer.channelId) return current;
  // New reviewer or the channel changed: start fresh so an old cursor does not skip or replay.
  const next: ReviewerState = {
    channelId: reviewer.channelId,
    reviewed: current?.reviewed ?? {},
    ...(current?.repoNotes ? { repoNotes: current.repoNotes } : {}),
    ...(current?.repoFixes ? { repoFixes: current.repoFixes } : {}),
    ...(current?.repoMisses ? { repoMisses: current.repoMisses } : {}),
    ...(current?.stats ? { stats: current.stats } : {}),
    ...(current?.shadowRecords ? { shadowRecords: current.shadowRecords } : {}),
    ...(current?.tuneLog ? { tuneLog: current.tuneLog } : {}),
    ...(current?.accuracyWatch ? { accuracyWatch: current.accuracyWatch } : {}),
    ...(current?.outcomeWatch ? { outcomeWatch: current.outcomeWatch } : {}),
    ...(current?.outcomes ? { outcomes: current.outcomes } : {}),
    ...(current?.localBranches ? { localBranches: current.localBranches } : {}),
  };
  state.reviewers[reviewer.id] = next;
  return next;
}

/** Add to today's bucket of a reviewer's accuracy ledger (the caller saves). */
export function recordReviewerStats(
  rs: ReviewerState,
  delta: SlackReviewStatsDelta,
  now: number,
): void {
  rs.stats = addSlackReviewStats(rs.stats, delta, now);
}

/** State written before `reviewedSha` existed: a finished outcome's `sha` is the reviewed one. */
export function legacyReviewedSha(entry: ReviewedEntry | undefined): string | undefined {
  if (!entry) return undefined;
  return entry.outcome === "skipped" || entry.outcome === "failed" ? undefined : entry.sha;
}

/** Finished reviews of a PR so far. Entries saved before rounds were counted had at least one. */
export function slackReviewRounds(entry: ReviewedEntry | undefined): number {
  if (!entry) return 0;
  if (entry.rounds !== undefined) return entry.rounds;
  return entry.reviewedSha || legacyReviewedSha(entry) ? 1 : 0;
}

/**
 * Channel posts `autoReview`, the digest and the impact post made, so the channel scan doesn't take them (or the
 * PR links in them) for a request.
 */
export function autoReviewPostTs(rs: ReviewerState): Set<string> {
  const out = new Set<string>();
  for (const row of Object.values(rs.autoReview?.pulls ?? {})) if (row.postTs) out.add(row.postTs);
  if (rs.digest?.lastTs) out.add(rs.digest.lastTs);
  if (rs.impactReport?.lastTs) out.add(rs.impactReport.lastTs);
  return out;
}
