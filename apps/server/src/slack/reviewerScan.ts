/**
 * Reading a reviewer's channel: new posts since its cursor, filtered (own posts, requesters,
 * stopped posts), tagged posts handed to `reviewerMentions.ts`, and each PR link queued for review.
 * Reaches the service's queue through `SlackReviewerContext`.
 */
import {
  extractPullUrls,
  slackMentionsReviewer,
  slackPostStopped,
  slackReviewerPausedUntil,
  slackReviewerRepoAllowed,
  slackReviewerRequesterAllowed,
  type LocusConfig,
  type SlackReviewer,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import { autoReviewPostTs, reviewerStateFor, type StateFile } from "./reviewerState.js";
import { canonicalPullUrl, isReviewablePost, reviewerMentionIds } from "./reviewerHelpers.js";
import { handleChannelMention, recordMention } from "./reviewerMentions.js";
import { requestOptionsFor } from "./reviewerRepoContext.js";
import { handleReviewerCommand, pausedReply } from "./reviewerCommands.js";

/**
 * Read the channel since the reviewer's cursor and queue a review for each PR link in a new post.
 * The first look only primes the cursor. Returns whether the reviewer's state changed.
 */
export async function scanChannel(
  ctx: SlackReviewerContext,
  reviewer: SlackReviewer,
  state: StateFile,
  config: LocusConfig,
): Promise<boolean> {
  const rs = reviewerStateFor(state, reviewer);
  const rows = await ctx.deps.slack.peekHistory(reviewer.channelId, {
    ...(rs.cursor ? { oldest: rs.cursor } : {}),
  });
  const newest = rows.at(-1)?.ts;
  if (!rs.cursor) {
    // First look: prime the cursor. Reviewing the channel's backlog would be a surprise bill.
    rs.cursor = newest ?? String(ctx.now() / 1000);
    return true;
  }
  if (!newest) return false;
  const autoPosts = autoReviewPostTs(rs);
  const mentionIds = reviewer.reviewOnMention ? reviewerMentionIds(config, reviewer) : [];
  // Read even with `slackCommands` off: `help` always answers (the handler skips the rest).
  const commandIds = reviewerMentionIds(config, reviewer);
  for (const message of rows) {
    if (Number(message.ts) <= Number(rs.cursor)) continue;
    if (!isReviewablePost(message)) continue;
    // The reviewer's own "New PR" post: its review is already queued.
    if (ctx.ownPosts.has(message.ts) || autoPosts.has(message.ts)) continue;
    // "@Locus quieter", "@Locus pause for 2h": a settings command, never a review request.
    if (
      commandIds.length &&
      (await handleReviewerCommand(ctx, reviewer, rs, {
        message,
        replyTs: message.ts,
        mentionIds: commandIds,
      }))
    ) {
      continue;
    }
    const tagged = mentionIds.length > 0 && slackMentionsReviewer(message.text, mentionIds);
    const note = (outcome: "not-allowed" | "stopped") => {
      if (tagged) {
        recordMention(ctx, rs, {
          channelId: reviewer.channelId,
          message,
          mentionIds,
          outcome,
        });
      }
    };
    // Only listed people may ask for a review; others are ignored without a reply.
    if (!slackReviewerRequesterAllowed(reviewer, message.userId)) {
      note("not-allowed");
      continue;
    }
    // Already marked merged or declined (e.g. reposted with the reaction stack): leave it.
    if (reviewer.reactions && slackPostStopped(reviewer.reactionMap, message.reactions)) {
      note("stopped");
      continue;
    }
    const pulls = extractPullUrls(message.text);
    // Paused (`@Locus pause`): say so in the post's thread instead of reviewing. Links to repos
    // this reviewer doesn't review stay silent, as always.
    const paused = pulls.some((pr) => slackReviewerRepoAllowed(reviewer, pr))
      ? slackReviewerPausedUntil(reviewer, ctx.now())
      : undefined;
    if (paused !== undefined) {
      await ctx.postInThread(reviewer, message.ts, pausedReply(reviewer, paused, commandIds));
      if (tagged) {
        recordMention(ctx, rs, {
          channelId: reviewer.channelId,
          message,
          mentionIds,
          outcome: "paused",
        });
      }
      continue;
    }
    // Tagged: logged, and a post with no PR link gets an answer in its thread.
    if (tagged) {
      await handleChannelMention(ctx, reviewer, rs, message, mentionIds, pulls);
    }
    // "include nits", "focus on auth", "with opus" next to the link.
    const options = requestOptionsFor(reviewer, message.text);
    for (const pr of pulls) {
      // Saved in the queue before the cursor moves past the post, so a restart can't lose it.
      void ctx.enqueue({
        reviewer,
        pr,
        url: canonicalPullUrl(pr, message.text),
        channelId: reviewer.channelId,
        messageTs: message.ts,
        ...(options ? { options } : {}),
        ...(options?.full ? { fullRereview: true } : {}),
      });
    }
  }
  rs.cursor = newest;
  return true;
}
