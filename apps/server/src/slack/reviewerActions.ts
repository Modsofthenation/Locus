/**
 * The Slack reviewer's buttons, fix requests and forge reactions:
 *
 * - `finalReplyBlocks`: Block Kit buttons for the final reply (per finding 👍 / 👎 / Dismiss / Fix /
 *   Explain; Re-review, Full re-review, Stop watching).
 * - `handleReviewerAction`: a click on one of them, from the gateway's `block_actions`. Each maps
 *   to what the thread command does: a dismissal through the same code path (learning included),
 *   votes into the accuracy ledger, re-review through the queue, stop watching.
 * - `startReviewFix`: "fix #2" in the thread, the Fix button, or "@locus fix #2" on the PR starts a
 *   fix agent on the PR's linked repo through `deps.startFix`.
 * - `countForgeReactions`: 👍 / 👎 on the reviewer's inline PR comments as per-finding votes.
 */
import {
  activeSlackReviewers,
  addSlackMention,
  applySlackFindingVotes,
  buildSlackReviewBlocks,
  formatSlackFindingIds,
  isLocusReviewComment,
  isSlackForgeBotLogin,
  matchLinkedRepo,
  mergeSlackReviewStatsDeltas,
  slackSpotCheckVoteDelta,
  parsePullUrl,
  parseSlackPrFixCommand,
  parseSlackReviewerAction,
  reviewPlural,
  slackDismissReasonText,
  slackFixFindings,
  slackForgeReactionVotes,
  slackReviewerActionCurrent,
  slackReviewerRequesterAllowed,
  slackReviewerWatchesThreads,
  slackReviewFindingStats,
  slackReviewPullKey,
  slackReviewPullLabel,
  type LocusConfig,
  type LinkedRepo,
  type ParsedPullUrl,
  type PullComment,
  type SlackFindingVote,
  type SlackReviewComment,
  type SlackReviewer,
  type SlackReviewerActionEvent,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import {
  MAX_ANSWERS_PER_THREAD,
  MAX_REVIEWED_PER_REVIEWER,
  recordReviewerStats,
  reviewerStateFor,
  type ReviewedEntry,
  type ReviewerState,
  type ReviewJob,
  type ThreadEntry,
} from "./reviewerState.js";
import { dismiss } from "./reviewerThreads.js";
import { errorText, reviewerMessage } from "./reviewerHelpers.js";
import { beginFixLoop } from "./reviewerFixLoop.js";

/** The line a watched thread gets when "stop watching" (or the button) drops it. */
export const STOP_WATCHING_REPLY =
  ":wave: Stopped watching this thread. Post the PR again, or mention me with a review request, to pick it back up.";

export const ACTION_SUPERSEDED_REPLY =
  ":hourglass: This review was superseded by a newer one. Use the buttons on the latest reply.";

export const ACTION_NOT_WATCHED_REPLY =
  ":zzz: I'm no longer watching this thread. Post the PR again to start a new review.";

export const ACTION_NOT_ALLOWED_REPLY =
  ":no_entry_sign: Only people this reviewer takes requests from can do that.";

function slackText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Builds the final reply's blocks from its rendered text, or undefined when buttons are off: with
 * `interactiveButtons` off, posting as a user (Slack sends clicks on user-token posts to no app
 * reliably), a dry run, no thread, or a thread the reviewer won't watch (no click could be
 * matched to it).
 */
export function finalReplyBlocks(
  reviewer: SlackReviewer,
  job: Pick<ReviewJob, "pr" | "channelId" | "messageTs" | "dryRun">,
  sha: string,
  findings: SlackReviewComment[],
): ((text: string) => unknown[] | undefined) | undefined {
  if (!reviewer.interactiveButtons || reviewer.postAs !== "bot") return undefined;
  if (job.dryRun || !job.messageTs || job.channelId !== reviewer.channelId) return undefined;
  if (!slackReviewerWatchesThreads(reviewer)) return undefined;
  return (text) =>
    buildSlackReviewBlocks({
      text,
      reviewerId: reviewer.id,
      prKey: slackReviewPullKey(job.pr),
      sha,
      findings,
      dismiss: reviewer.dismissInThread,
      fix: reviewer.fixInThread,
      explain: reviewer.answerQuestions,
      assistance: !!reviewer.livingSummary,
      rereview: reviewer.rereviewOnThreadReply,
    });
}

/**
 * Record one person's votes on the last review's findings: one vote per person per finding (a
 * changed vote replaces theirs) in the PR entry and the accuracy ledger. Returns how many changed.
 */
export function applyFindingVotes(
  ctx: Pick<SlackReviewerContext, "now">,
  rs: ReviewerState,
  entry: ReviewedEntry,
  user: string,
  votes: Array<{ id: number; vote: SlackFindingVote }>,
): number {
  const findings = entry.findings ?? [];
  const known = votes.filter((row) => findings[row.id - 1]);
  if (!known.length) return 0;
  const { feedback, changes } = applySlackFindingVotes(
    entry.feedback,
    entry.findingsSha ?? entry.sha,
    user,
    known,
  );
  entry.feedback = feedback;
  for (const change of changes) {
    const finding = findings[change.id - 1]!;
    const delta = mergeSlackReviewStatsDeltas(
      slackReviewFindingStats([finding], change.vote),
      slackSpotCheckVoteDelta(entry.spotCheck, feedback.sha, change),
    );
    recordReviewerStats(
      rs,
      change.from
        ? mergeSlackReviewStatsDeltas(delta, slackReviewFindingStats([finding], change.from, -1))
        : delta,
      ctx.now(),
    );
  }
  return changes.length;
}

// ---------------------------------------------------------------------------------------------
// Fix requests

/** Who asked for a fix, and where. */
export interface FixRequester {
  source: "thread" | "button" | "pr";
  userId?: string;
  userName?: string;
  /** The asking message (or click, or `pr:<comment id>`), for the mention log. */
  ts: string;
  text: string;
}

async function linkedRepos(ctx: SlackReviewerContext): Promise<LinkedRepo[]> {
  try {
    return ctx.deps.linkedRepos ? await ctx.deps.linkedRepos() : await ctx.store.loadRepos();
  } catch {
    return [];
  }
}

/**
 * "fix #2" / "fix all", the Fix button, or "@locus fix #2" on the PR: start (or reuse) a fix agent
 * on the PR's linked repo with those findings, and say so in the thread. The agent works on the PR
 * head branch, and pushing still waits for the session's approval. A repo that isn't linked gets a
 * reply saying how to link it. Recorded in the mention log as `fix`. The caller checks who may ask
 * and saves.
 */
export async function startReviewFix(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
  request: { ids: number[] } | { all: true },
  who: FixRequester,
): Promise<boolean> {
  const label = slackReviewPullLabel(job.pr);
  const link = `<${job.url}|${label}>`;
  rs.mentions = addSlackMention(rs.mentions, {
    at: new Date(ctx.now()).toISOString(),
    channelId: job.channelId,
    ts: who.ts,
    ...(job.messageTs && job.messageTs !== who.ts ? { threadTs: job.messageTs } : {}),
    ...(who.userId ? { userId: who.userId } : {}),
    ...(who.userName ? { userName: who.userName } : {}),
    text: who.source === "pr" ? `${who.text} (on the PR)` : who.text,
    outcome: "fix",
    prs: [label],
  });
  const entry = rs.reviewed[slackReviewPullKey(job.pr)];
  const findings = slackFixFindings(entry?.findings, request);
  const by = who.source === "pr" ? `${slackText(who.userName ?? "Someone")} asked on the PR. ` : "";
  if (!findings.length) {
    const count = entry?.findings?.length ?? 0;
    await ctx.postText(
      job,
      count
        ? `:thinking_face: ${by}The last review of ${link} has ${reviewPlural(count, "finding")} (#1–#${count}). None of them matched.`
        : `:thinking_face: ${by}The last review of ${link} left no findings to fix.`,
    );
    return true;
  }
  const ids = formatSlackFindingIds(findings.map((row) => row.id));
  const repo = matchLinkedRepo(await linkedRepos(ctx), job.pr.repoUrl);
  if (!repo) {
    await ctx.postText(
      job,
      `:link: ${by}I can't start a fix for ${ids}: ${job.pr.owner}/${job.pr.repo} isn't linked in Locus. Add it under Settings → Repos (Add repo with ${job.pr.repoUrl}), then ask again.`,
    );
    return true;
  }
  if (!ctx.deps.startFix) {
    await ctx.postText(job, `:wrench: ${by}Starting fixes isn't available in this Locus.`);
    return true;
  }
  try {
    const { session } = await ctx.deps.startFix(repo.id, job.pr.number, { findings });
    // "Fix until clean": watch for the push and verify it. A new request replaces the loop.
    const loop = await beginFixLoop(ctx, rs, job, findings, session, who);
    await ctx.postText(
      job,
      `:wrench: ${by}Started a fix for ${ids} on ${link} — *${slackText(session.title)}* in Locus. Pushing waits for approval there.${loop ? ` ${loop}` : ""}`,
    );
  } catch (err) {
    await ctx.postText(
      job,
      `:warning: ${by}Couldn't start a fix for ${ids} on ${link}: ${slackText(errorText(err))}`,
    );
  }
  return true;
}

/** A forge login that may ask for fixes when `allowedRequesters` / `excludedUsers` are set. */
function forgeRequesterAllowed(reviewer: SlackReviewer, login: string | undefined): boolean {
  if (!reviewer.allowedRequesters.length && !reviewer.excludedUsers.length) return true;
  const slackId = login ? reviewer.authorSlackIds[login.toLowerCase()] : undefined;
  if (!slackId) return !reviewer.allowedRequesters.length;
  return slackReviewerRequesterAllowed(reviewer, slackId);
}

/**
 * "@locus fix #2" on a PR with a watched thread (`reviewOnPrComment` and `fixInThread`): the newest
 * such comment after `since` (and after the last check) starts a fix like "fix #2" in the thread.
 * The reviewer's own account and bots never count. With `allowedRequesters` or `excludedUsers` set,
 * the commenter must map to an allowed Slack id through `authorSlackIds`.
 */
export async function fixOnPrCommand(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
  comments: PullComment[] | undefined,
  since: string,
  selfLogin: string | undefined,
): Promise<boolean> {
  const { reviewer } = job;
  if (!reviewer.reviewOnPrComment || !reviewer.fixInThread) return false;
  const key = slackReviewPullKey(job.pr);
  const cursors = (rs.prFixCommands ??= {});
  const after = Date.parse(cursors[key] ?? since) || 0;
  const self = selfLogin?.toLowerCase();
  let newest: string | undefined;
  let found: { comment: PullComment; request: { ids: number[] } | { all: true } } | undefined;
  for (const comment of comments ?? []) {
    const at = Date.parse(comment.createdAt);
    if (!Number.isFinite(at) || at <= after) continue;
    if (!newest || at > Date.parse(newest)) newest = comment.createdAt;
    const author = comment.author?.toLowerCase();
    if (author && (author === self || isSlackForgeBotLogin(author))) continue;
    const request = parseSlackPrFixCommand(comment.body);
    if (!request || !forgeRequesterAllowed(reviewer, comment.author)) continue;
    if (!found || at > Date.parse(found.comment.createdAt)) found = { comment, request };
  }
  let dirty = false;
  if (newest && newest !== cursors[key]) {
    cursors[key] = newest;
    const keys = Object.keys(cursors);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_REVIEWED_PER_REVIEWER)))
      delete cursors[stale];
    dirty = true;
  }
  if (!found) return dirty;
  await startReviewFix(ctx, rs, job, found.request, {
    source: "pr",
    ...(found.comment.author ? { userName: found.comment.author } : {}),
    ts: `pr:${found.comment.id}`,
    text: found.comment.body.trim().split("\n")[0]!.slice(0, 200),
  });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Forge reactions

/**
 * 👍 / 👎 reactions on the reviewer's inline comments of the last review, read through the forge
 * (GitHub comment reactions, GitLab award emoji), as per-finding votes in the same ledger as
 * "#2 👍" in Slack. One vote per forge user per finding; bots and the reviewer's own account don't
 * count. Returns whether anything changed.
 */
export async function countForgeReactions(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
  config: LocusConfig,
  selfLogin: string | undefined,
): Promise<boolean> {
  const read = ctx.forge.reviewCommentReactions;
  if (!read) return false;
  const entry = rs.reviewed[slackReviewPullKey(job.pr)];
  if (!entry?.findings?.length) return false;
  let comments;
  try {
    const account = await ctx.forgeAccount(config, job.pr);
    const self = selfLogin?.toLowerCase();
    comments = await read.call(
      ctx.forge,
      account,
      job.pr.owner,
      job.pr.repo,
      job.pr.number,
      (comment) =>
        isLocusReviewComment(comment.body) &&
        Boolean(comment.path) &&
        (!self || !comment.author || comment.author.toLowerCase() === self),
    );
  } catch {
    return false;
  }
  const votes = slackForgeReactionVotes(comments, entry.findings, {
    sha: entry.findingsSha ?? entry.sha,
    selfLogins: [selfLogin],
  });
  const byUser = new Map<string, Array<{ id: number; vote: SlackFindingVote }>>();
  for (const row of votes) {
    const list = byUser.get(row.user) ?? [];
    list.push({ id: row.id, vote: row.vote });
    byUser.set(row.user, list);
  }
  let changed = 0;
  for (const [user, list] of byUser) changed += applyFindingVotes(ctx, rs, entry, user, list);
  return changed > 0;
}

// ---------------------------------------------------------------------------------------------
// Button clicks

/**
 * One click on a reviewer button. Votes and dismissals are open to anyone in the channel, like the
 * thread commands; Fix, Explain, Re-review, Full re-review and Stop watching need
 * `allowedRequesters` / `excludedUsers` to allow the clicker. A click on an older final reply, or
 * in a thread no longer watched, is refused with a note only the clicker sees (or a thread reply
 * when Slack gave no `response_url`). Returns whether it did anything.
 */
export async function handleReviewerAction(
  ctx: SlackReviewerContext,
  event: SlackReviewerActionEvent,
): Promise<boolean> {
  const parsed = parseSlackReviewerAction(event);
  if (!parsed) return false;
  const { kind, ref } = parsed;
  const config = await ctx.store.loadConfig();
  const reviewer = activeSlackReviewers(config.slackReviewers).find(
    (row) => row.id === ref.reviewerId,
  );
  // Another person's reviewer, or a button from another channel: not ours to act on.
  if (!reviewer || reviewer.channelId !== event.channelId) return false;
  const state = await ctx.loadState();
  const rs = reviewerStateFor(state, reviewer);
  const thread: ThreadEntry | undefined = rs.threads?.[ref.prKey];
  const threadTs = thread?.ts ?? event.threadTs;
  /** Only the clicker sees it when Slack allows; else a thread reply. */
  const tell = async (text: string, publicFallback = true) => {
    if (event.respond) {
      try {
        await event.respond(reviewerMessage(reviewer, text));
        return;
      } catch {
        /* fall back to the thread */
      }
    }
    if (publicFallback && threadTs) await ctx.postInThread(reviewer, threadTs, text);
  };
  const pr: ParsedPullUrl | undefined = thread ? parsePullUrl(thread.url) : undefined;
  if (!thread || !pr) {
    await tell(ACTION_NOT_WATCHED_REPLY);
    return true;
  }
  const entry = rs.reviewed[ref.prKey];
  const findingsSha = entry?.findings?.length
    ? (entry.findingsSha ?? entry.sha)
    : (entry?.reviewedSha ?? entry?.sha);
  if (
    !slackReviewerActionCurrent(ref, findingsSha, {
      messageTs: event.messageTs,
      resultTs: thread.resultTs,
    })
  ) {
    await tell(ACTION_SUPERSEDED_REPLY);
    return true;
  }
  const job: ReviewJob = {
    reviewer,
    pr,
    url: thread.url,
    channelId: reviewer.channelId,
    messageTs: thread.ts,
  };
  const mayAsk = slackReviewerRequesterAllowed(reviewer, event.userId);
  const finding = ref.finding ? entry?.findings?.[ref.finding - 1] : undefined;
  let dirty = false;
  switch (kind) {
    case "up":
    case "down": {
      if (!entry || !finding) break;
      const changed = applyFindingVotes(ctx, rs, entry, event.userId, [
        { id: ref.finding!, vote: kind },
      ]);
      dirty = changed > 0;
      await tell(
        changed
          ? `Recorded ${kind === "up" ? "👍" : "👎"} on #${ref.finding}.`
          : `You already rated #${ref.finding} ${kind === "up" ? "👍" : "👎"}.`,
        false,
      );
      break;
    }
    case "dismiss": {
      if (!reviewer.dismissInThread || !ref.reason) break;
      dirty = await dismiss(
        ctx,
        rs,
        job,
        { ids: [ref.finding!] },
        slackDismissReasonText(ref.reason),
      );
      break;
    }
    case "fix": {
      if (!reviewer.fixInThread) break;
      if (!mayAsk) {
        await tell(ACTION_NOT_ALLOWED_REPLY, false);
        break;
      }
      dirty = await startReviewFix(
        ctx,
        rs,
        job,
        { ids: [ref.finding!] },
        {
          source: "button",
          userId: event.userId,
          ...(event.userName ? { userName: event.userName } : {}),
          ts: event.actionTs ?? `${event.messageTs ?? thread.ts}:fix:${ref.finding}`,
          text: `fix #${ref.finding} (button)`,
        },
      );
      break;
    }
    case "qa":
    case "deploy":
    case "explain": {
      if (!reviewer.answerQuestions || (kind === "explain" ? !finding : !reviewer.livingSummary))
        break;
      if (!mayAsk) {
        await tell(ACTION_NOT_ALLOWED_REPLY, false);
        break;
      }
      if ((thread.answers ?? 0) >= MAX_ANSWERS_PER_THREAD) {
        await tell(`I've answered ${MAX_ANSWERS_PER_THREAD} questions in this thread already.`);
        break;
      }
      thread.answers = (thread.answers ?? 0) + 1;
      dirty = true;
      ctx.enqueueAnswer({
        reviewer,
        pr,
        url: thread.url,
        channelId: reviewer.channelId,
        threadTs: thread.ts,
        question:
          kind === "qa"
            ? "How should I test this for QA?"
            : kind === "deploy"
              ? "Is this safe to deploy?"
              : `Explain finding #${ref.finding} in more detail: why it is a problem in this code, and how to fix it.`,
        ...(event.userName ? { asker: event.userName } : {}),
      });
      await tell(
        kind !== "explain"
          ? "Preparing an assessment in this thread."
          : `Explaining #${ref.finding} in the thread.`,
        false,
      );
      break;
    }
    case "rereview":
    case "full": {
      if (!reviewer.rereviewOnThreadReply) break;
      if (!mayAsk) {
        await tell(ACTION_NOT_ALLOWED_REPLY, false);
        break;
      }
      if (ctx.pending.has(`${reviewer.id}:${ref.prKey}`)) {
        await tell("A review of this PR is already queued or running.", false);
        break;
      }
      void ctx.enqueue({
        ...job,
        rereview: true,
        ...(kind === "full" ? { fullRereview: true } : {}),
        ...(thread.skipped ? { force: true } : {}),
      });
      await tell(kind === "full" ? "Full re-review queued." : "Re-review queued.", false);
      break;
    }
    case "stop": {
      if (!mayAsk) {
        await tell(ACTION_NOT_ALLOWED_REPLY, false);
        break;
      }
      delete rs.threads![ref.prKey];
      dirty = true;
      await ctx.postText(job, STOP_WATCHING_REPLY);
      break;
    }
  }
  if (dirty) await ctx.saveState().catch(() => undefined);
  return true;
}
