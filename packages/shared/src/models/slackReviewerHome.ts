/**
 * Slack-native entry points for PR reviewers: the `/review <PR link>` slash command and the app's
 * Home tab. Both arrive over Socket Mode. The slash command queues a review like a posted link
 * (in the reviewer's channel, so the thread works as usual) and answers only the person who typed
 * it. The Home tab lists that person's PRs the reviewers know about, with open findings, and the
 * reviews that finished most recently.
 *
 * Pure helpers (parsing, picking the reviewer, the Block Kit view); the server reads state and
 * publishes.
 */
import { parsePullUrl, type ParsedPullUrl } from "../ci.js";
import type { SlackReviewer } from "./slackReviewer.js";
import { slackReviewerRepoAllowed, type SlackReviewOutcome } from "./slackReviewRequests.js";

/** A `/review` slash command as the gateway hands it over. */
export interface SlackReviewerSlashEvent {
  text: string;
  userId: string;
  channelId: string;
  /** Answer only the person who typed it; missing when Slack sent no usable `response_url`. */
  respond?: (text: string) => Promise<void>;
}

export type SlackSlashReviewRequest =
  | { kind: "help" }
  | { kind: "review"; pr: ParsedPullUrl; url: string; rest: string }
  | { kind: "invalid"; text: string };

/** `/review https://github.com/acme/api/pull/12 include nits` → the PR and the rest as options. */
export function parseSlackSlashReview(text: string): SlackSlashReviewRequest {
  const trimmed = text.trim();
  if (!trimmed || /^(help|\?)$/i.test(trimmed)) return { kind: "help" };
  // Slack wraps links as <url> or <url|label>.
  const match = /<?(https?:\/\/[^\s|>]+)(?:\|[^>]*)?>?/.exec(trimmed);
  const url = match?.[1];
  const pr = url ? parsePullUrl(url) : undefined;
  if (!url || !pr) return { kind: "invalid", text: trimmed };
  const rest = (trimmed.slice(0, match!.index) + trimmed.slice(match!.index + match![0].length))
    .replace(/\s+/g, " ")
    .trim();
  return { kind: "review", pr, url, rest };
}

/**
 * The reviewer a `/review` should use: the enabled one watching the channel it was typed in, if
 * it covers the repo; else the first enabled one whose repos cover it.
 */
export function pickSlackSlashReviewer(
  reviewers: SlackReviewer[],
  channelId: string,
  pr: ParsedPullUrl,
): SlackReviewer | undefined {
  const covering = reviewers.filter((row) => slackReviewerRepoAllowed(row, pr));
  return covering.find((row) => row.channelId === channelId) ?? covering[0];
}

export const SLACK_SLASH_REVIEW_HELP =
  "Usage: `/review <pull request link> [options]`, for example `/review https://github.com/acme/api/pull/12 include nits`. The review is posted in the reviewer's channel, and its thread works like any other review.";

/** One PR row on the Home tab. */
export interface SlackHomePull {
  partial?: boolean;
  label: string;
  url: string;
  title?: string;
  outcome: SlackReviewOutcome;
  at: string;
  open: number;
  blockers: number;
  majors: number;
  reviewer: string;
  /** Link to the review thread, when the reviewer still watches it. */
  threadUrl?: string;
}

export interface SlackHomeInput {
  /** Reviewers by display name and channel, for the footer. */
  reviewers: Array<{ name: string; channelId: string }>;
  /** This person's PRs (their forge login is mapped to their Slack ID), newest first. */
  mine: SlackHomePull[];
  /** Whether any reviewer maps a forge login to this person. */
  mapped: boolean;
  /** Reviews that finished most recently, across reviewers, newest first. */
  recent: SlackHomePull[];
}

/** Rows shown per section. */
export const SLACK_HOME_MAX_ROWS = 10;

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function rowText(row: SlackHomePull): string {
  const title = row.title ? `: ${escape(row.title.slice(0, 80))}` : "";
  const counts = row.open
    ? [
        row.blockers ? `${row.blockers} blocker${row.blockers === 1 ? "" : "s"}` : "",
        row.majors ? `${row.majors} major` : "",
        `${row.open} open`,
      ]
        .filter(Boolean)
        .join(" · ")
    : row.outcome === "approved" || row.outcome === "clean"
      ? "no open findings"
      : "";
  const thread = row.threadUrl ? ` · <${row.threadUrl}|thread>` : "";
  return `<${row.url}|${escape(row.label)}>${title}\n${[row.partial ? "partial review" : "", counts, `by ${escape(row.reviewer)}`].filter(Boolean).join(" · ")}${thread}`;
}

/** The Block Kit `home` view for one person. */
export function buildSlackReviewerHome(input: SlackHomeInput): {
  type: "home";
  blocks: unknown[];
} {
  const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: "PR reviews" } },
    section("Your pull requests the reviewers know about, and the latest reviews."),
    { type: "divider" },
    { type: "header", text: { type: "plain_text", text: "Your PRs" } },
  ];
  if (!input.mapped) {
    blocks.push(
      section(
        "_No reviewer maps your forge login to your Slack account yet. Map it under Settings → Reviews → Reviewers → In the thread → PR authors in Slack to see your PRs here._",
      ),
    );
  } else if (!input.mine.length) {
    blocks.push(section("_None reviewed recently._"));
  } else {
    for (const row of input.mine.slice(0, SLACK_HOME_MAX_ROWS)) blocks.push(section(rowText(row)));
  }
  blocks.push({ type: "divider" });
  blocks.push({ type: "header", text: { type: "plain_text", text: "Latest reviews" } });
  if (!input.recent.length) blocks.push(section("_No reviews yet._"));
  for (const row of input.recent.slice(0, SLACK_HOME_MAX_ROWS)) blocks.push(section(rowText(row)));
  const channels = [...new Set(input.reviewers.map((row) => `<#${row.channelId}>`))].join(", ");
  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `Ask for a review with \`/review <PR link>\`, or post the link in ${channels || "a reviewer's channel"}.`,
      },
    ],
  });
  return { type: "home", blocks };
}
