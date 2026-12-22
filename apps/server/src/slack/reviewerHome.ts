/**
 * Slack-native entry points: the `/review <PR link>` slash command and the app's Home tab. Both
 * arrive over Socket Mode through the gateway. See `@locus/shared` `slackReviewerHome.ts` for the
 * parsing and the view.
 */
import {
  activeSlackReviewers,
  buildSlackReviewerHome,
  parsePullUrl,
  parseSlackSlashReview,
  pickSlackSlashReviewer,
  slackReviewerPausedUntil,
  slackReviewerRequesterAllowed,
  slackReviewPullKey,
  slackReviewPullLabel,
  SLACK_HOME_MAX_ROWS,
  SLACK_SLASH_REVIEW_HELP,
  type SlackHomePull,
  type SlackReviewerSlashEvent,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import { slackArchiveLink, slackOpenFindings } from "./reviewerDigest.js";
import { requestOptionsFor } from "./reviewerRepoContext.js";
import { reviewerStateFor } from "./reviewerState.js";

/** Escape for Slack mrkdwn. */
function slackText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * `/review <PR link> [options]`: post the request in the reviewer's channel and queue the review
 * in that post's thread, as if the link had been posted there. The person who typed it gets an
 * ephemeral answer. Returns what was said, for tests.
 */
export async function handleSlashReview(
  ctx: SlackReviewerContext,
  event: SlackReviewerSlashEvent,
): Promise<string> {
  const answer = async (text: string) => {
    await event.respond?.(text).catch(() => undefined);
    return text;
  };
  const request = parseSlackSlashReview(event.text);
  if (request.kind === "help") return answer(SLACK_SLASH_REVIEW_HELP);
  if (request.kind === "invalid") {
    return answer(`I couldn't find a pull request link in that. ${SLACK_SLASH_REVIEW_HELP}`);
  }
  const config = await ctx.store.loadConfig();
  const reviewer = pickSlackSlashReviewer(
    activeSlackReviewers(config.slackReviewers),
    event.channelId,
    request.pr,
  );
  const label = slackReviewPullLabel(request.pr);
  if (!reviewer) {
    return answer(
      `No enabled reviewer covers ${label}. Add the repo to a reviewer's repos in Settings → Reviews → Reviewers.`,
    );
  }
  if (!slackReviewerRequesterAllowed(reviewer, event.userId)) {
    return answer(
      `${reviewer.name || "This reviewer"} only takes requests from the people set in Settings → Reviews → Reviewers → Who can ask.`,
    );
  }
  if (slackReviewerPausedUntil(reviewer, ctx.now()) !== undefined) {
    return answer(`${reviewer.name || "The reviewer"} is paused. Tag it with \`resume\` first.`);
  }
  const key = slackReviewPullKey(request.pr);
  if (ctx.pending.has(`${reviewer.id}:${key}`)) {
    return answer(`${label} is already being reviewed in <#${reviewer.channelId}>.`);
  }
  const who = event.userId ? `<@${event.userId}>` : "Someone";
  const ts = await ctx.postToChannel(
    reviewer,
    `:mag: ${who} asked for a review of <${request.url}|${slackText(label)}> with /review`,
  );
  if (!ts)
    return answer(`I couldn't post in <#${reviewer.channelId}>. Is the app in that channel?`);
  const options = request.rest ? requestOptionsFor(reviewer, request.rest) : undefined;
  void ctx.enqueue({
    reviewer,
    pr: request.pr,
    url: request.url,
    channelId: reviewer.channelId,
    messageTs: ts,
    ...(options ? { options } : {}),
  });
  return answer(`Queued ${label}. The review will be in <#${reviewer.channelId}>.`);
}

/**
 * The Home tab for one Slack user: their PRs (a forge login some reviewer maps to their Slack ID
 * under PR authors in Slack) and the latest reviews, from the reviewer state only. No forge reads.
 */
export async function slackReviewerHomeView(
  ctx: SlackReviewerContext,
  userId: string,
): Promise<ReturnType<typeof buildSlackReviewerHome>> {
  const config = await ctx.store.loadConfig();
  const reviewers = activeSlackReviewers(config.slackReviewers);
  const state = await ctx.loadState();
  const mine: SlackHomePull[] = [];
  const recent: SlackHomePull[] = [];
  let mapped = false;
  for (const reviewer of reviewers) {
    const logins = new Set(
      Object.entries(reviewer.authorSlackIds)
        .filter(([, id]) => id === userId)
        .map(([login]) => login.toLowerCase()),
    );
    if (logins.size) mapped = true;
    const rs = reviewerStateFor(state, reviewer);
    for (const [key, entry] of Object.entries(rs.reviewed)) {
      if (entry.outcome === "skipped" || entry.outcome === "failed") continue;
      const thread = rs.threads?.[key];
      const pr = thread ? parsePullUrl(thread.url) : undefined;
      const url = thread?.url ?? entry.url;
      if (!url) continue;
      const parsed = pr ?? parsePullUrl(url);
      if (!parsed) continue;
      const counts = slackOpenFindings(entry);
      const row: SlackHomePull = {
        label: slackReviewPullLabel(parsed),
        url,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.partial ? { partial: true } : {}),
        outcome: entry.outcome,
        at: entry.at,
        ...counts,
        reviewer: reviewer.name || "PR reviewer",
        ...(thread ? { threadUrl: slackArchiveLink(reviewer.channelId, thread.ts) } : {}),
      };
      recent.push(row);
      if (entry.author && logins.has(entry.author.toLowerCase())) mine.push(row);
    }
  }
  const newest = (a: SlackHomePull, b: SlackHomePull) => b.at.localeCompare(a.at);
  return buildSlackReviewerHome({
    reviewers: reviewers.map((row) => ({ name: row.name, channelId: row.channelId })),
    mine: mine.sort(newest).slice(0, SLACK_HOME_MAX_ROWS),
    mapped,
    recent: recent.sort(newest).slice(0, SLACK_HOME_MAX_ROWS),
  });
}
