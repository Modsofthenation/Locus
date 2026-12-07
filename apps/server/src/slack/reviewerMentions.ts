/**
 * Messages that tag the reviewer (the identity it posts as) outside a thread it watches, and the
 * mention log Settings → Mentions shows.
 *
 * - A reply in a thread of its channel that it isn't watching (`reviewOnMention`): a review request
 *   or a PR link reviews that PR in the thread; a question about a PR in the thread is answered
 *   (with `answerQuestions`); anything else gets a short "here's what I can do" reply. Only Socket
 *   Mode message events say such a reply exists (`conversations.history` doesn't list thread
 *   replies), so this runs on the events the service collected, one `conversations.replies` call
 *   per tagged reply.
 * - A top-level post in its channel that tags it without a PR link (`handleChannelMention`, called
 *   from the channel scan, so it works without events too): a review request gets "no PR link",
 *   anything else the same short help.
 *
 * Mentions in watched threads are handled by `scanThreads`, which records them here too.
 */
import {
  addSlackMention,
  isSlackMentionReviewAsk,
  isSlackMentionReviewRequest,
  slackMentionPulls,
  slackMentionsReviewer,
  slackPostStopped,
  slackReviewerPausedUntil,
  slackReviewerQuestion,
  slackReviewerRequesterAllowed,
  slackReviewPullLabel,
  type LocusConfig,
  type ParsedPullUrl,
  type SlackMentionOutcome,
  type SlackMessage,
  type SlackReviewer,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import {
  MAX_ANSWERS_PER_THREAD,
  reviewerStateFor,
  type ReviewerState,
  type StateFile,
} from "./reviewerState.js";
import { canonicalPullUrl, isHumanReply, reviewerMentionIds } from "./reviewerHelpers.js";
import { requestOptionsFor } from "./reviewerRepoContext.js";
import { handleReviewerCommand, pausedReply } from "./reviewerCommands.js";

/** A thread reply Socket Mode reported. */
export interface MentionPoke {
  channelId: string;
  threadTs: string;
  ts: string;
  /** The event's text, when it carried one: replies with no mention of the reviewer are skipped unread. */
  text?: string;
}

/** Replies already looked at, so an edit or a second event for the same reply doesn't ask again. */
export const MAX_HANDLED_MENTIONS = 500;

export const MENTION_NO_PR_REPLY =
  ":mag: I couldn't find a pull request link in this thread. Tag me with one: `review <PR link>`.";

/** The reply to a tag the reviewer can't act on: what it can do, given what is switched on. */
export function mentionHelpReply(
  reviewer: Pick<SlackReviewer, "answerQuestions" | "rereviewOnThreadReply"> &
    Partial<Pick<SlackReviewer, "slackCommands">>,
  opts: { pr?: boolean } = {},
): string {
  const lines = [
    ":wave: I review pull requests posted in this channel. Post a PR link, or tag me with `review <PR link>`.",
  ];
  const thread: string[] = [];
  if (reviewer.rereviewOnThreadReply) thread.push("reply `re-review` after you push fixes");
  thread.push("`won't fix #2` to dismiss a finding");
  if (reviewer.answerQuestions) thread.push("tag me with a question about the findings");
  lines.push(`In a thread I've reviewed: ${thread.join(", ")}.`);
  if (opts.pr && !reviewer.answerQuestions) {
    lines.push("_Answering questions is switched off for this reviewer._");
  }
  lines.push(
    reviewer.slackCommands && reviewer.slackCommands !== "off"
      ? "Tag me with `help` for every command, including how to change my settings (`quieter`, `pause`, `skip <glob>`, `impact off`…)."
      : "Tag me with `help` for every command.",
  );
  return lines.join("\n");
}

/** Record what the reviewer did with a message that tagged it (the caller saves). */
export function recordMention(
  ctx: Pick<SlackReviewerContext, "now">,
  rs: ReviewerState,
  input: {
    channelId: string;
    message: Pick<SlackMessage, "ts" | "text" | "userId" | "userName">;
    threadTs?: string;
    mentionIds: string[];
    outcome: SlackMentionOutcome;
    prs?: ParsedPullUrl[];
  },
): void {
  const { message } = input;
  rs.mentions = addSlackMention(rs.mentions, {
    at: new Date(ctx.now()).toISOString(),
    channelId: input.channelId,
    ts: message.ts,
    ...(input.threadTs && input.threadTs !== message.ts ? { threadTs: input.threadTs } : {}),
    ...(message.userId ? { userId: message.userId } : {}),
    ...(message.userName ? { userName: message.userName } : {}),
    text: slackReviewerQuestion(message.text, input.mentionIds) ?? "",
    outcome: input.outcome,
    ...(input.prs?.length ? { prs: input.prs.map(slackReviewPullLabel) } : {}),
  });
}

/** Questions answered in a thread the reviewer doesn't watch, counted from the mention log. */
function unwatchedAnswers(rs: ReviewerState, threadTs: string): number {
  return (rs.mentions ?? []).filter((row) => row.threadTs === threadTs && row.outcome === "answer")
    .length;
}

/**
 * Handle each tagged reply in `pokes`, in a thread of the reviewer's channel it doesn't watch:
 * queue a review, answer a question, or say what it can do. Watched threads are left to
 * `scanThreads`. `handled` is the service's memory of replies already read (`reviewer:channel:ts`).
 * Returns whether the state changed.
 */
export async function scanMentions(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  state: StateFile,
  config: LocusConfig,
  pokes: Iterable<MentionPoke>,
  handled: Set<string>,
): Promise<boolean> {
  // Settings commands are read even with `slackCommands` off: `help` always answers.
  if (!reviewer.channelId) return false;
  const mentionIds = reviewerMentionIds(config, reviewer);
  if (!mentionIds.length) return false;
  const rs = reviewerStateFor(state, reviewer);
  let dirty = false;
  for (const poke of pokes) {
    if (poke.channelId !== reviewer.channelId || poke.threadTs === poke.ts) continue;
    const key = `${reviewer.id}:${poke.channelId}:${poke.ts}`;
    if (handled.has(key)) continue;
    // Watched: re-review, questions and dismissals there are `scanThreads`'s.
    if (Object.values(rs.threads ?? {}).some((thread) => thread.ts === poke.threadTs)) continue;
    if (poke.text !== undefined && !slackMentionsReviewer(poke.text, mentionIds)) continue;
    let rows: SlackMessage[];
    try {
      rows = await ctx.deps.slack.replies(reviewer.channelId, poke.threadTs);
    } catch (err) {
      if (ctx.noteSlackError(err)) throw err;
      continue; // Deleted thread or a blip: the event is gone, so is this request.
    }
    const request = rows.find((message) => message.ts === poke.ts);
    if (!request) continue;
    remember(handled, key);
    if (!isHumanReply(request) || ctx.ownPosts.has(request.ts)) continue;
    if (!slackMentionsReviewer(request.text, mentionIds)) continue;
    // "@Locus quieter": a settings command, before anything reads it as a request or question.
    if (
      await handleReviewerCommand(ctx, reviewer, rs, {
        message: request,
        replyTs: poke.threadTs,
        threadTs: poke.threadTs,
        mentionIds,
      })
    ) {
      dirty = true;
      continue;
    }
    if (!reviewer.reviewOnMention) continue;
    const record = (outcome: SlackMentionOutcome, prs?: ParsedPullUrl[]) => {
      recordMention(ctx, rs, {
        channelId: reviewer.channelId,
        message: request,
        threadTs: poke.threadTs,
        mentionIds,
        outcome,
        ...(prs ? { prs } : {}),
      });
      dirty = true;
    };
    // Spends tokens like a posted link: only listed people may ask.
    if (!slackReviewerRequesterAllowed(reviewer, request.userId)) {
      record("not-allowed");
      continue;
    }
    const root = rows.find((message) => message.ts === poke.threadTs);
    if (reviewer.reactions && root && slackPostStopped(reviewer.reactionMap, root.reactions)) {
      record("stopped");
      continue;
    }
    const { pulls, text } = slackMentionPulls(rows, poke.threadTs, request);
    if (isSlackMentionReviewAsk(request.text, mentionIds)) {
      if (!pulls.length) {
        await ctx.postInThread(reviewer, poke.threadTs, MENTION_NO_PR_REPLY);
        record("no-pr");
        continue;
      }
      const paused = slackReviewerPausedUntil(reviewer, ctx.now());
      if (paused !== undefined) {
        await ctx.postInThread(reviewer, poke.threadTs, pausedReply(reviewer, paused, mentionIds));
        record("paused", pulls);
        continue;
      }
      const options = requestOptionsFor(reviewer, request.text);
      for (const pr of pulls) {
        void ctx.enqueue({
          reviewer,
          pr,
          url: canonicalPullUrl(pr, text),
          channelId: reviewer.channelId,
          messageTs: poke.threadTs,
          requestTs: request.ts,
          ...(options ? { options } : {}),
          ...(options?.full ? { fullRereview: true } : {}),
        });
      }
      record("review", pulls);
      continue;
    }
    // Not a review request: a question about the thread's PR, or a tag with nothing to act on.
    const question = slackReviewerQuestion(request.text, mentionIds);
    const pr = pulls[0];
    if (question && pr && reviewer.answerQuestions) {
      if (unwatchedAnswers(rs, poke.threadTs) >= MAX_ANSWERS_PER_THREAD) {
        record("limit", [pr]);
        continue;
      }
      ctx.enqueueAnswer({
        reviewer,
        pr,
        url: canonicalPullUrl(pr, text),
        channelId: reviewer.channelId,
        threadTs: poke.threadTs,
        question,
        ...(request.userName ? { asker: request.userName } : {}),
      });
      record("answer", [pr]);
      continue;
    }
    await ctx.postInThread(
      reviewer,
      poke.threadTs,
      mentionHelpReply(reviewer, { pr: Boolean(pr) }),
    );
    record("help");
  }
  return dirty;
}

/**
 * A top-level post in the reviewer's channel that tags it. The channel scan reviews any PR link in
 * the post as usual (and records it here); this answers the ones without a link, in the post's
 * thread: "no PR link" for a review request, else what the reviewer can do. Returns whether it
 * recorded anything (the caller saves).
 */
export async function handleChannelMention(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  rs: ReviewerState,
  message: SlackMessage,
  mentionIds: string[],
  pulls: ParsedPullUrl[],
): Promise<boolean> {
  if (!reviewer.reviewOnMention || !slackMentionsReviewer(message.text, mentionIds)) return false;
  const record = (outcome: SlackMentionOutcome, prs?: ParsedPullUrl[]) =>
    recordMention(ctx, rs, {
      channelId: reviewer.channelId,
      message,
      mentionIds,
      outcome,
      ...(prs ? { prs } : {}),
    });
  if (pulls.length) {
    record("review", pulls);
    return true;
  }
  if (isSlackMentionReviewRequest(message.text, mentionIds)) {
    await ctx.postInThread(reviewer, message.ts, MENTION_NO_PR_REPLY);
    record("no-pr");
    return true;
  }
  await ctx.postInThread(reviewer, message.ts, mentionHelpReply(reviewer));
  record("help");
  return true;
}

function remember(handled: Set<string>, key: string): void {
  handled.add(key);
  if (handled.size > MAX_HANDLED_MENTIONS) handled.delete(handled.values().next().value!);
}
