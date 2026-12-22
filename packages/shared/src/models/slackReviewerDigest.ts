/**
 * Slack PR reviewer: the daily channel digest and stale-PR nudges. Both are cheap by design: no
 * model call, only forge and Slack reads. The digest is one top-level post a day listing the open
 * PRs the reviewer knows about, most urgent first. A nudge is one gentle reply in a PR's review
 * thread after it sat with no new commits and no replies for `afterHours`.
 *
 * Pure helpers (config, timing, ranking, text); `apps/server/src/slack/reviewerDigest.ts` reads
 * the forge and posts.
 */
import type { SlackReviewOutcome } from "./slackReviewer.js";

/** Spot checks per digest (`digest.spotChecks`): 0 (off) to 5. */
export const SLACK_SPOT_CHECK_LIMITS = [0, 5] as const;
export const DEFAULT_SLACK_SPOT_CHECKS = 2;

/** Clamp a configured spot-check count. */
export function parseSlackSpotCheckCount(raw: unknown): number {
  const value = typeof raw === "string" && raw.trim() ? Number(raw.trim()) : raw;
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SLACK_SPOT_CHECKS;
  const [min, max] = SLACK_SPOT_CHECK_LIMITS;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export interface SlackReviewerDigest {
  /** Post the digest once a day. Default false. */
  enabled: boolean;
  /** Local time (`HH:MM`, this computer's clock) from which the day's digest is due. Default 09:00. */
  time: string;
  /** Skip Saturday and Sunday. Default true. */
  weekdaysOnly: boolean;
  /**
   * Findings picked at random for people to rate 👍 / 👎, for an unbiased accuracy sample. 0 (off)
   * to 5, default 2. See `slackReviewSpotCheck.ts`.
   */
  spotChecks: number;
}

export interface SlackReviewerStaleNudge {
  /** Nudge in the review thread of a PR nothing happened on. Default false. */
  enabled: boolean;
  /** Hours with no new commit and no thread reply before a nudge. 4–720, default 48. */
  afterHours: number;
  /** Nudges per PR, ever. 1–10, default 2. */
  maxPerPr: number;
}

/** The weekly impact post (`impactReport`): what the reviewer did for the team in the last 7 days. */
export interface SlackReviewerImpactReport {
  /** Post it once a week. Default false for saved reviewers, true for new ones. */
  enabled: boolean;
  /** Day of the week it is due, 0 (Sunday) to 6 (Saturday), local time. Default 5 (Friday). */
  weekday: number;
  /** Local time (`HH:MM`) on `weekday` from which the week's post is due. Default 16:00. */
  time: string;
  /**
   * Add a Trends block: the busiest finding categories against last week and the repo and folder
   * they cluster in. Default false for saved reviewers, true for new ones.
   */
  trends?: boolean;
}

export const DEFAULT_SLACK_REVIEWER_IMPACT_REPORT: SlackReviewerImpactReport = {
  enabled: false,
  weekday: 5,
  time: "16:00",
};

export const DEFAULT_SLACK_REVIEWER_DIGEST: SlackReviewerDigest = {
  enabled: false,
  time: "09:00",
  weekdaysOnly: true,
  spotChecks: DEFAULT_SLACK_SPOT_CHECKS,
};

export const DEFAULT_SLACK_REVIEWER_STALE_NUDGE: SlackReviewerStaleNudge = {
  enabled: false,
  afterHours: 48,
  maxPerPr: 2,
};

export const SLACK_STALE_NUDGE_LIMITS = {
  afterHours: [4, 720],
  maxPerPr: [1, 10],
} as const satisfies Record<string, readonly [number, number]>;

/** PRs listed in one digest; the rest are counted as "+N more". */
export const SLACK_DIGEST_MAX_ROWS = 15;
/** PRs read from the forge for one digest. Watched threads first, then `autoReview` listings. */
export const SLACK_DIGEST_MAX_READS = 40;
/** PRs read per poll to confirm a nudge (open, no new commit). */
export const SLACK_STALE_NUDGE_MAX_READS = 5;
/** A thread found not ready for a nudge isn't read from the forge again for this long. */
export const SLACK_STALE_NUDGE_RECHECK_MS = 60 * 60_000;
/** Per-PR nudge counts kept per reviewer, newest first. */
export const SLACK_STALE_NUDGE_MAX_KEPT = 200;

function clamp(raw: unknown, [min, max]: readonly [number, number], fallback: number): number {
  const value = typeof raw === "string" && raw.trim() ? Number(raw.trim()) : raw;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** `HH:MM` on a 24-hour clock (`9:5` → `09:05`), or undefined. */
export function parseSlackDigestTime(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const match = /^\s*(\d{1,2}):(\d{1,2})\s*$/.exec(raw);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function parseSlackReviewerDigest(raw: unknown): SlackReviewerDigest {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: value.enabled === true,
    time: parseSlackDigestTime(value.time) ?? DEFAULT_SLACK_REVIEWER_DIGEST.time,
    weekdaysOnly: value.weekdaysOnly !== false,
    spotChecks: parseSlackSpotCheckCount(value.spotChecks),
  };
}

export function parseSlackReviewerImpactReport(raw: unknown): SlackReviewerImpactReport {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const defaults = DEFAULT_SLACK_REVIEWER_IMPACT_REPORT;
  const weekday = typeof value.weekday === "string" ? Number(value.weekday) : value.weekday;
  return {
    enabled: value.enabled === true,
    weekday:
      typeof weekday === "number" && Number.isInteger(weekday) && weekday >= 0 && weekday <= 6
        ? weekday
        : defaults.weekday,
    time: parseSlackDigestTime(value.time) ?? defaults.time,
    ...(value.trends === true ? { trends: true } : {}),
  };
}

export function parseSlackReviewerStaleNudge(raw: unknown): SlackReviewerStaleNudge {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const defaults = DEFAULT_SLACK_REVIEWER_STALE_NUDGE;
  return {
    enabled: value.enabled === true,
    afterHours: clamp(value.afterHours, SLACK_STALE_NUDGE_LIMITS.afterHours, defaults.afterHours),
    maxPerPr: clamp(value.maxPerPr, SLACK_STALE_NUDGE_LIMITS.maxPerPr, defaults.maxPerPr),
  };
}

/** `YYYY-MM-DD` of `date` in this computer's local time. */
export function slackLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Whether today's digest is due at `now` (local time): enabled, a weekday when `weekdaysOnly`,
 * past `time`, and not posted yet today (`lastDate`, a `slackLocalDate`). A digest missed while
 * Locus was off goes out when it next polls that day.
 */
export function slackDigestDue(
  digest: SlackReviewerDigest,
  now: Date,
  lastDate: string | undefined,
): boolean {
  if (!digest.enabled) return false;
  const day = now.getDay();
  if (digest.weekdaysOnly && (day === 0 || day === 6)) return false;
  if (lastDate === slackLocalDate(now)) return false;
  const [hour, minute] = (parseSlackDigestTime(digest.time) ?? DEFAULT_SLACK_REVIEWER_DIGEST.time)
    .split(":")
    .map(Number) as [number, number];
  return now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute;
}

/**
 * ISO week of `date` in this computer's local time, `YYYY-Www` (`2026-W49`). Weeks start on
 * Monday; week 1 holds the year's first Thursday.
 */
export function slackIsoWeek(date: Date): string {
  // Local calendar day, counted in UTC so daylight saving can't shift it.
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = (day.getUTCDay() + 6) % 7;
  day.setUTCDate(day.getUTCDate() - weekday + 3); // Thursday of this week
  const year = day.getUTCFullYear();
  const week = 1 + Math.floor((day.getTime() - Date.UTC(year, 0, 1)) / (7 * 24 * 60 * 60_000));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * Whether this week's impact post is due at `now` (local time): enabled, at or after `weekday`
 * at `time` in the current ISO week (Monday to Sunday), and not posted yet this week (`lastWeek`,
 * a `slackIsoWeek`). A post missed while Locus was off goes out at the next poll before the week
 * ends.
 */
export function slackImpactReportDue(
  report: SlackReviewerImpactReport,
  now: Date,
  lastWeek: string | undefined,
): boolean {
  if (!report.enabled) return false;
  if (lastWeek === slackIsoWeek(now)) return false;
  const [hour, minute] = (
    parseSlackDigestTime(report.time) ?? DEFAULT_SLACK_REVIEWER_IMPACT_REPORT.time
  )
    .split(":")
    .map(Number) as [number, number];
  const isoDay = (day: number) => (day + 6) % 7;
  const at = isoDay(now.getDay()) * 1440 + now.getHours() * 60 + now.getMinutes();
  return at >= isoDay(report.weekday) * 1440 + hour * 60 + minute;
}

/** Who a PR in the digest is waiting on. */
export type SlackDigestWaitingOn = "ci" | "author" | "rereview" | "reviewers" | "review";

/** One PR as the digest sees it, from the reviewer's state and one forge read. */
export interface SlackDigestPull {
  partial?: boolean;
  /** `slackReviewPullKey`. */
  key: string;
  url: string;
  /** `owner/repo#12`. */
  label: string;
  title?: string;
  author?: string;
  /** When the PR was opened (ISO), for its age. */
  createdAt?: string;
  /** The reviewer's last outcome on it; undefined when it hasn't reviewed it. */
  outcome?: SlackReviewOutcome;
  /** Open findings from the last review (not dismissed), by severity. */
  blockers: number;
  majors: number;
  /** All open findings, any severity. */
  open: number;
  /** A CI check is failing at the head. */
  ciFailing: boolean;
  /** The head moved since the last review that ran to the end. */
  newCommits: boolean;
}

/**
 * What the PR is waiting on, in order: `ci` (a check is failing), then one of `review` (the
 * reviewer hasn't reviewed it), `author` (open findings and no new commit since), `rereview`
 * (open findings and new commits since), `reviewers` (reviewed with nothing open, not merged).
 */
export function slackDigestWaitingOn(pull: SlackDigestPull): SlackDigestWaitingOn[] {
  const out: SlackDigestWaitingOn[] = [];
  if (pull.ciFailing) out.push("ci");
  const reviewed =
    !pull.partial &&
    pull.outcome !== undefined &&
    pull.outcome !== "skipped" &&
    pull.outcome !== "failed";
  if (!reviewed && pull.open === 0) out.push("review");
  else if (pull.open > 0) out.push(pull.newCommits ? "rereview" : "author");
  else out.push("reviewers");
  return out;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Higher is more urgent: 100 per open blocker, 50 for failing CI, 20 per open major, 10 when it
 * waits only on human reviewers, plus one per day open (at most 30).
 */
export function slackDigestUrgency(pull: SlackDigestPull, now: number): number {
  const opened = Date.parse(pull.createdAt ?? "");
  const days = Number.isFinite(opened) ? Math.max(0, (now - opened) / DAY_MS) : 0;
  const waiting = slackDigestWaitingOn(pull);
  return (
    pull.blockers * 100 +
    (pull.ciFailing ? 50 : 0) +
    pull.majors * 20 +
    (waiting.includes("reviewers") ? 10 : 0) +
    Math.min(30, Math.floor(days))
  );
}

/** Most urgent first; ties go to the older PR, then by key. */
export function sortSlackDigestPulls(pulls: readonly SlackDigestPull[], now: number) {
  const score = new Map(pulls.map((row) => [row.key, slackDigestUrgency(row, now)]));
  const opened = (row: SlackDigestPull) => {
    const at = Date.parse(row.createdAt ?? "");
    return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
  };
  return [...pulls].sort(
    (a, b) =>
      score.get(b.key)! - score.get(a.key)! || opened(a) - opened(b) || a.key.localeCompare(b.key),
  );
}

/** `45m`, `5h`, `3d`. */
export function formatSlackDigestAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60 * 60_000)
    return `${Math.max(1, Math.round(ms / 60_000) || 1)}m`;
  if (ms < DAY_MS) return `${Math.floor(ms / (60 * 60_000))}h`;
  return `${Math.floor(ms / DAY_MS)}d`;
}

function slackText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const OUTCOME_LABEL: Record<SlackReviewOutcome, string> = {
  approved: "approved",
  commented: "commented",
  changesRequested: "changes requested",
  clean: "no issues",
  skipped: "skipped",
  failed: "review failed",
  answered: "answered",
};

const WAITING_LABEL: Record<SlackDigestWaitingOn, string> = {
  ci: "CI",
  author: "author",
  rereview: "re-review",
  reviewers: "reviewers",
  review: "a review",
};

/** One digest line: link, title, author, age, last outcome, open findings, waiting on. */
export function formatSlackDigestLine(pull: SlackDigestPull, now: number): string {
  const parts: string[] = [`<${pull.url}|${pull.label}>`];
  const title = pull.title?.trim();
  if (title) parts[0] += ` ${slackText(title.length > 80 ? `${title.slice(0, 79)}…` : title)}`;
  if (pull.author) parts.push(`by ${slackText(pull.author)}`);
  const opened = Date.parse(pull.createdAt ?? "");
  if (Number.isFinite(opened)) parts.push(formatSlackDigestAge(Math.max(0, now - opened)));
  parts.push(
    pull.partial ? "partial review" : pull.outcome ? OUTCOME_LABEL[pull.outcome] : "not reviewed",
  );
  const counts: string[] = [];
  if (pull.blockers) counts.push(`${pull.blockers} blocker${pull.blockers === 1 ? "" : "s"}`);
  if (pull.majors) counts.push(`${pull.majors} major`);
  const rest = pull.open - pull.blockers - pull.majors;
  if (rest > 0) counts.push(`${rest} minor/nit`);
  if (counts.length) parts.push(counts.join(", "));
  const waiting = slackDigestWaitingOn(pull).map((row) => WAITING_LABEL[row]);
  parts.push(`waiting on ${waiting.join(" + ")}`);
  return `• ${parts.join(" · ")}`;
}

/**
 * The digest post, or undefined when there is nothing to list. At most `max` lines, most urgent
 * first, then "+N more".
 */
export function formatSlackDigest(
  pulls: readonly SlackDigestPull[],
  now: number,
  max = SLACK_DIGEST_MAX_ROWS,
): string | undefined {
  if (!pulls.length) return undefined;
  const sorted = sortSlackDigestPulls(pulls, now);
  const shown = sorted.slice(0, Math.max(1, max));
  const blocked = pulls.filter((row) => row.blockers > 0).length;
  const failing = pulls.filter((row) => row.ciFailing).length;
  const notes = [
    blocked ? `${blocked} with blockers` : "",
    failing ? `${failing} with failing CI` : "",
  ].filter(Boolean);
  const head = `:newspaper: *Open PRs* · ${pulls.length}${notes.length ? ` (${notes.join(", ")})` : ""}, most urgent first`;
  const lines = shown.map((row) => formatSlackDigestLine(row, now));
  const more = sorted.length - shown.length;
  if (more > 0) lines.push(`+${more} more`);
  return [head, ...lines].join("\n");
}

/**
 * Whether a PR's thread is due a nudge: under `maxPerPr` nudges so far, and nothing happened
 * (no commit, no reply, no earlier nudge) for `afterHours`.
 */
export function slackStaleNudgeDue(input: {
  nudge: SlackReviewerStaleNudge;
  now: number;
  /** Newest of: the last review, the last thread reply, the last commit, the last nudge (ms). */
  lastActivity: number;
  /** Nudges already posted for this PR. */
  count: number;
}): boolean {
  if (!input.nudge.enabled) return false;
  if (input.count >= input.nudge.maxPerPr) return false;
  if (!Number.isFinite(input.lastActivity)) return false;
  return input.now - input.lastActivity >= input.nudge.afterHours * 60 * 60_000;
}

/** The nudge reply. `mention` is `slackReviewAuthorMention` (`<@U…> ` or empty). */
export function formatSlackStaleNudge(input: {
  url: string;
  label: string;
  mention: string;
  idleMs: number;
  open: number;
}): string {
  const idle = formatSlackDigestAge(input.idleMs);
  const head = `:wave: ${input.mention}Gentle nudge: <${input.url}|${input.label}> has had no new commits or replies here for ${idle}.`;
  if (input.open > 0) {
    const n = `${input.open} finding${input.open === 1 ? "" : "s"}`;
    return `${head} ${n} from the last review ${input.open === 1 ? "is" : "are"} still open: push a fix, or say here which won't be fixed.`;
  }
  return `${head} It is still open and waiting on a human review.`;
}
