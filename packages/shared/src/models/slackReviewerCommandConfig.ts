/**
 * The two reviewer settings behind "Change settings from Slack": who may change settings by
 * tagging the reviewer (`slackCommands`), and the pause those commands can set (`pausedUntil`).
 * Kept apart from `slackReviewerConfig.ts` so the config parser can import them without a cycle;
 * the commands themselves are `slackReviewerCommands.ts`.
 */
import type { SlackReviewer } from "./slackReviewerConfig.js";

/**
 * Who may change a reviewer's settings by tagging it in Slack (`@Locus quieter`, `@Locus pause`):
 * - `off`: nobody; tagged commands are treated like any other tag.
 * - `requesters`: people `allowedRequesters` and `excludedUsers` let ask for a review (everyone in
 *   the channel when `allowedRequesters` is empty).
 * - `everyone`: anyone in the channel, even people in `excludedUsers`.
 * `help` and `settings` only read, so anyone may use them unless this is `off`.
 */
export const SLACK_REVIEWER_COMMAND_MODES = ["off", "requesters", "everyone"] as const;
export type SlackReviewerCommandMode = (typeof SLACK_REVIEWER_COMMAND_MODES)[number];

/** A saved reviewer without the field changes nothing: commands stay off until someone opts in. */
export const SLACK_REVIEWER_COMMAND_MODE_SAVED_DEFAULT: SlackReviewerCommandMode = "off";
/** What a reviewer added in Settings starts with. */
export const SLACK_REVIEWER_COMMAND_MODE_NEW_DEFAULT: SlackReviewerCommandMode = "requesters";

/** Longest pause `@Locus pause` sets; a bare `pause` pauses for this long unless resumed. */
export const SLACK_REVIEWER_PAUSE_MAX_DAYS = 14;
export const SLACK_REVIEWER_PAUSE_MAX_MS = SLACK_REVIEWER_PAUSE_MAX_DAYS * 24 * 60 * 60_000;

export function parseSlackReviewerCommandMode(
  raw: unknown,
  fallback: SlackReviewerCommandMode = SLACK_REVIEWER_COMMAND_MODE_SAVED_DEFAULT,
): SlackReviewerCommandMode {
  return typeof raw === "string" &&
    (SLACK_REVIEWER_COMMAND_MODES as readonly string[]).includes(raw)
    ? (raw as SlackReviewerCommandMode)
    : fallback;
}

/** A saved `pausedUntil`: a parseable date, normalized to ISO. Anything else is no pause. */
export function parseSlackReviewerPausedUntil(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const at = Date.parse(raw.trim());
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

/** When the reviewer's pause ends (epoch ms), or undefined when it isn't paused at `now`. */
export function slackReviewerPausedUntil(
  reviewer: Partial<Pick<SlackReviewer, "pausedUntil">>,
  now: number,
): number | undefined {
  const at = reviewer.pausedUntil ? Date.parse(reviewer.pausedUntil) : NaN;
  return Number.isFinite(at) && at > now ? at : undefined;
}

/** A Slack date token: shown in each reader's own time zone, `fallback` where Slack can't. */
export function slackDateText(ms: number): string {
  const fallback = new Date(ms)
    .toISOString()
    .replace(/:\d\d\.\d{3}Z$/, " UTC")
    .replace("T", " ");
  return `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} at {time}|${fallback}>`;
}
