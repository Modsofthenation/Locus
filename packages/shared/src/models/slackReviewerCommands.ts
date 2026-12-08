/**
 * Settings commands people send by tagging the reviewer in Slack: `@Locus help`, `settings`,
 * `quieter` / `louder`, `pause [for 2h | till Monday | until 2026-12-24]` / `resume`,
 * `skip <glob>` / `unskip <glob>`, `impact on` / `impact off` and `undo`. `help` lists every
 * command the reviewer understands, review and thread commands included. Pure: parsing (`parseSlackReviewerCommand`), who may
 * send them (`slackReviewerCommandAllowed`), what each changes (`planSlackReviewerCommand`), the
 * change log kept in the reviewer's state, and the replies. The server
 * (`apps/server/src/slack/reviewerCommands.ts`) saves the change through the Config save path.
 *
 * A command must be the first word after a mention that starts the message, and the whole message
 * must fit the command: "@Locus should we skip tests here?" or "@Locus pause the review" are not
 * commands, so they reach the usual review-request and question handling unchanged.
 */
import {
  DEFAULT_REVIEW_IGNORE_GLOBS,
  SLACK_REVIEW_CONFIDENCES,
  SLACK_REVIEW_SEVERITIES,
  SLACK_REVIEWER_LIMITS,
  type SlackReviewConfidence,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "./slackReviewerConfig.js";
import type { SlackReviewerImpactReport } from "./slackReviewerDigest.js";
import {
  slackDateText,
  slackReviewerPausedUntil,
  SLACK_REVIEWER_PAUSE_MAX_DAYS,
  SLACK_REVIEWER_PAUSE_MAX_MS,
} from "./slackReviewerCommandConfig.js";
import { SLACK_REVIEWER_PRESETS, slackReviewerPresetDiff } from "./slackReviewerPresets.js";
import { slackReviewerRequesterAllowed } from "./slackReviewRequests.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";

export const SLACK_REVIEWER_COMMAND_NAMES = [
  "help",
  "settings",
  "quieter",
  "louder",
  "pause",
  "resume",
  "skip",
  "unskip",
  "impact",
  "undo",
] as const;
export type SlackReviewerCommandName = (typeof SLACK_REVIEWER_COMMAND_NAMES)[number];

export type SlackReviewerCommand =
  | { name: "help" | "settings" | "quieter" | "louder" | "resume" | "undo" }
  /** `until`: ISO end of the pause. `open`: no end was given (`pause` alone, "until resume"). */
  | { name: "pause"; until: string; open: boolean }
  | { name: "skip" | "unskip"; globs: string[] }
  /** `impact on` / `impact off`: the weekly impact post. */
  | { name: "impact"; enabled: boolean };

/** A command, or a command word whose arguments couldn't be used (`error` says why, for the reply). */
export type SlackReviewerCommandParse =
  | { ok: true; command: SlackReviewerCommand }
  | { ok: false; name: SlackReviewerCommandName; error: string };

/** The settings Slack commands may change. `null` in a patch means "unset" (`pausedUntil`). */
export const SLACK_REVIEWER_COMMAND_FIELDS = [
  "minSeverity",
  "minConfidence",
  "maxComments",
  "ignorePaths",
  "pausedUntil",
  "impactReport",
] as const;
export type SlackReviewerCommandField = (typeof SLACK_REVIEWER_COMMAND_FIELDS)[number];

export interface SlackReviewerCommandPatch {
  minSeverity?: SlackReviewSeverity;
  minConfidence?: SlackReviewConfidence;
  maxComments?: number;
  ignorePaths?: string[];
  pausedUntil?: string | null;
  impactReport?: SlackReviewerImpactReport;
}

/** One settings change made from Slack, newest first in the reviewer's state (`slackChanges`). */
export interface SlackReviewerSettingsChange {
  id: string;
  at: string;
  command: SlackReviewerCommandName;
  userId?: string;
  userName?: string;
  /** The message with the mention removed. */
  text: string;
  channelId: string;
  ts: string;
  threadTs?: string;
  /** The changed fields as they were, and as they were saved. */
  before: SlackReviewerCommandPatch;
  after: SlackReviewerCommandPatch;
  /** Set when `@Locus undo` reverted this change. */
  undoneAt?: string;
  undoneBy?: string;
}

/** Changes kept per reviewer, newest first. Undo walks back through them. */
export const SLACK_REVIEWER_CHANGES_MAX = 20;
/** Globs one `skip` / `unskip` takes. */
export const SLACK_REVIEWER_COMMAND_GLOBS_MAX = 5;
/** `ignorePaths` entries Slack may grow the list to (the parser's own cap). */
export const SLACK_REVIEWER_IGNORE_PATHS_MAX = 100;
export const SLACK_REVIEWER_COMMAND_GLOB_CHARS = 200;

// ---------------------------------------------------------------------------------------------
// Parsing

const WORDS: Array<[RegExp, SlackReviewerCommandName]> = [
  [/^(?:help|commands|usage)\b/i, "help"],
  [/^(?:settings|status|config|setup)\b/i, "settings"],
  [/^(?:quieter|quiet|shush|shh|calmer|less[ -](?:noise|noisy))\b/i, "quieter"],
  [/^(?:louder|loud|noisier|more[ -](?:noise|noisy))\b/i, "louder"],
  [/^(?:pause|snooze)\b/i, "pause"],
  [/^(?:resume|unpause|unsnooze)\b/i, "resume"],
  [/^(?:unskip|un-skip)\b/i, "unskip"],
  [/^skip\b/i, "skip"],
  [/^(?:weekly[ -])?impact\b/i, "impact"],
  [/^(?:undo|revert)\b/i, "undo"],
];

const POLITE_TAIL = /[\s,]+(?:please|pls|plz|thanks|thank you|thx|ty)$/i;

/** Slack's own markup in a message, undone: links, escapes and code spans. */
function slackPlainText(text: string): string {
  return text
    .replace(/<((?:https?|mailto):[^|>]*)\|([^>]*)>/g, "$2")
    .replace(/<((?:https?|mailto):[^>]*)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export interface SlackReviewerCommandParseOptions {
  /** Epoch ms, for pause times. */
  now: number;
  /**
   * Minutes east of UTC that "Monday", "tomorrow" and "3pm" are read in. Default: this machine's
   * offset at `now`.
   */
  utcOffsetMinutes?: number;
}

/**
 * The settings command in `text`, when it starts with a mention of the reviewer (`mentionIds`)
 * followed by a command word and nothing the command can't take. Undefined for anything else,
 * including questions ("…?") and a command word followed by ordinary words, so those are handled
 * as before. `{ ok: false }` is a command word with arguments it couldn't use (a bad glob, a pause
 * time it couldn't read), to answer with how to write it.
 */
export function parseSlackReviewerCommand(
  text: string | undefined,
  mentionIds: string[],
  opts: SlackReviewerCommandParseOptions,
): SlackReviewerCommandParse | undefined {
  if (!text) return undefined;
  const lead = /^\s*<@([A-Z0-9]+)(?:\|[^>]*)?>[\s,:;]*/.exec(text);
  if (!lead || !mentionIds.filter(Boolean).includes(lead[1]!)) return undefined;
  let rest = slackPlainText(text.slice(lead[0].length)).replace(/\s+/g, " ").trim();
  // "@Locus quieter please.", "@Locus resume!": politeness and closing punctuation are fine.
  for (let i = 0; i < 2; i++)
    rest = rest
      .replace(/[.!]+$/, "")
      .replace(POLITE_TAIL, "")
      .trim();
  const word = WORDS.find(([re]) => re.test(rest));
  if (!word) return undefined;
  const name = word[1];
  const matched = word[0].exec(rest)![0];
  let args = rest
    .slice(matched.length)
    .replace(/^[\s:,]+/, "")
    .trim();
  if (args.endsWith("?")) {
    // "@Locus status?" still reads; "@Locus skip tests here?" is a question.
    if ((name === "help" || name === "settings") && args === "?") args = "";
    else return undefined;
  }
  switch (name) {
    case "help":
    case "settings":
    case "quieter":
    case "louder":
    case "resume":
    case "undo":
      return args ? undefined : { ok: true, command: { name } };
    case "pause":
      return parsePauseArgs(args, opts);
    case "skip":
    case "unskip":
      return parseGlobArgs(name, args);
    case "impact":
      return parseImpactArgs(args);
  }
}

const IMPACT_ON = /^(?:on|enable|enabled|start|yes)$/i;
const IMPACT_OFF = /^(?:off|disable|disabled|stop|no)$/i;

/**
 * `impact on`, `impact post off`, `weekly impact off`, `impact report: on`. A bare `impact` gets
 * how to write it; anything else after the switch word ("impact of this PR") isn't a command.
 */
function parseImpactArgs(args: string): SlackReviewerCommandParse | undefined {
  const words = args.replace(/^(?:impact\b\s*)?(?:post|report|summary)?\b[\s:]*/i, "").trim();
  if (!words) {
    return {
      ok: false,
      name: "impact",
      error: "Say `impact on` or `impact off` to turn the weekly impact post on or off.",
    };
  }
  if (IMPACT_ON.test(words)) return { ok: true, command: { name: "impact", enabled: true } };
  if (IMPACT_OFF.test(words)) return { ok: true, command: { name: "impact", enabled: false } };
  return undefined;
}

function parseGlobArgs(
  name: "skip" | "unskip",
  args: string,
): SlackReviewerCommandParse | undefined {
  // "skip `docs/**`", "skip docs/** and *.snap", "skip a/**, b/**".
  const tokens = args
    .replace(/`/g, " ")
    .split(/[\s,]+/)
    .filter((row) => row && !/^(?:and|&)$/i.test(row));
  if (!tokens.length) {
    return {
      ok: false,
      name,
      error: `Say which paths: \`${name} docs/**\` or \`${name} *.snap\`.`,
    };
  }
  // Only path-looking words make a command: "skip this one" is left for the usual handling.
  if (!tokens.every((row) => /[/*.]/.test(row) && !/^[a-z]+:\/\//i.test(row))) return undefined;
  if (tokens.length > SLACK_REVIEWER_COMMAND_GLOBS_MAX) {
    return {
      ok: false,
      name,
      error: `At most ${SLACK_REVIEWER_COMMAND_GLOBS_MAX} paths at a time.`,
    };
  }
  const globs: string[] = [];
  for (const token of tokens) {
    const checked = checkSlackReviewerGlob(token);
    if (checked.startsWith("!")) return { ok: false, name, error: checked.slice(1) };
    if (!globs.includes(checked)) globs.push(checked);
  }
  return { ok: true, command: { name, globs } };
}

/**
 * A glob from Slack, normalized (`./` dropped), or `!<why not>`. Globs are relative to the repo
 * root, at most 200 characters, with letters, digits and `_ - . / * ? @ + ~ =` only, no `..`, and
 * must not match every file.
 */
export function checkSlackReviewerGlob(raw: string): string {
  const glob = raw.trim().replace(/^\.\//, "");
  if (!glob) return "!Empty path.";
  if (glob.length > SLACK_REVIEWER_COMMAND_GLOB_CHARS) {
    return `!\`${glob.slice(0, 40)}…\` is longer than ${SLACK_REVIEWER_COMMAND_GLOB_CHARS} characters.`;
  }
  if (glob.startsWith("/"))
    return `!\`${glob}\`: paths are relative to the repo root, without a leading /.`;
  if (!/^[A-Za-z0-9_\-./*?@+~=]+$/.test(glob)) {
    return `!\`${glob}\` has characters a path glob can't use here. Use letters, digits, \`/\`, \`*\`, \`?\`, \`.\`, \`-\` and \`_\`.`;
  }
  if (glob.split("/").includes("..")) return `!\`${glob}\`: \`..\` isn't allowed.`;
  const samples = ["index.ts", "src/app/main.go", "README", "docs/a/b/c.md", ".github/x.yml"];
  if (samples.every((path) => reviewPathMatchesGlob(path, glob))) {
    return `!\`${glob}\` would skip every file. Pause the reviewer instead: \`pause for 2h\`.`;
  }
  return glob;
}

const UNIT_MS: Array<[RegExp, number]> = [
  [/^(?:m|mins?|minutes?)$/i, 60_000],
  [/^(?:h|hrs?|hours?)$/i, 60 * 60_000],
  [/^(?:d|days?)$/i, 24 * 60 * 60_000],
  [/^(?:w|wks?|weeks?)$/i, 7 * 24 * 60 * 60_000],
];

const WEEKDAYS = [
  /^sun(?:day)?$/i,
  /^mon(?:day)?$/i,
  /^tue(?:s|sday)?$/i,
  /^wed(?:nesday)?$/i,
  /^thu(?:r|rs|rsday)?$/i,
  /^fri(?:day)?$/i,
  /^sat(?:urday)?$/i,
];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const PAUSE_USAGE =
  "Try `pause`, `pause for 2h`, `pause for 3 days`, `pause till Monday`, `pause until tomorrow 2pm` or `pause until 2026-12-24`.";

/** "for 2h", "1h 30m", "an hour" → ms, or undefined. */
function durationMs(text: string): number | undefined {
  const words = text
    .toLowerCase()
    .replace(/\bhalf an? hour\b/g, "30m")
    .replace(/\ban? (?=(?:min|minute|hour|hr|day|week|wk)\b)/g, "1 ")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/\band\b|,/g, " ")
    .trim()
    .split(/\s+/);
  if (!words.length || words.length % 2) return undefined;
  let total = 0;
  for (let i = 0; i < words.length; i += 2) {
    const n = Number(words[i]);
    const unit = UNIT_MS.find(([re]) => re.test(words[i + 1]!));
    if (!Number.isFinite(n) || n <= 0 || !unit) return undefined;
    total += n * unit[1];
  }
  return total > 0 ? Math.round(total) : undefined;
}

/** "3pm", "15:00", "9:30am" → [hour, minute], or undefined. */
function clockTime(text: string): [number, number] | undefined {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3]?.toLowerCase();
  if (!half && m[2] === undefined) return undefined; // a bare "3" is not a time
  if (minute > 59) return undefined;
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  } else if (hour > 23) return undefined;
  return [hour, minute];
}

/**
 * "tomorrow", "Monday", "next fri 2pm", "3pm", "2026-12-24", "2026-12-24 15:00", "Dec 24",
 * "24 December 10am" → epoch ms in the local time of `offset`, or undefined. A day with no time is
 * 09:00 that day; a time with no day is the next such time.
 */
function pointInTime(text: string, now: number, offset: number): number | undefined {
  const local = new Date(now + offset * 60_000);
  const toUtc = (y: number, mo: number, d: number, h: number, mi: number) =>
    Date.UTC(y, mo, d, h, mi) - offset * 60_000;
  let rest = text
    .trim()
    .toLowerCase()
    .replace(/^next\s+/, "");
  let time: [number, number] | undefined;
  const timeMatch = /(?:\s+at)?\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i.exec(` ${rest}`);
  if (timeMatch) {
    const parsed = clockTime(timeMatch[1]!);
    if (parsed) {
      time = parsed;
      rest = ` ${rest}`.slice(0, timeMatch.index).trim();
    }
  }
  const [h, mi] = time ?? [9, 0];
  const y = local.getUTCFullYear();
  const mo = local.getUTCMonth();
  const d = local.getUTCDate();
  if (!rest || rest === "today") {
    if (!time) return undefined;
    const at = toUtc(y, mo, d, h, mi);
    return at > now || rest === "today" ? at : toUtc(y, mo, d + 1, h, mi);
  }
  if (rest === "tomorrow" || rest === "tmrw" || rest === "tmr") return toUtc(y, mo, d + 1, h, mi);
  const weekday = WEEKDAYS.findIndex((re) => re.test(rest));
  if (weekday >= 0) {
    const ahead = (weekday - local.getUTCDay() + 7) % 7 || 7;
    return toUtc(y, mo, d + ahead, h, mi);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:t(\d{2}):(\d{2}))?$/.exec(rest);
  if (iso) {
    const [ih, imi] = iso[4] ? [Number(iso[4]), Number(iso[5])] : [h, mi];
    const at = toUtc(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), ih, imi);
    const check = new Date(at + offset * 60_000);
    return check.getUTCDate() === Number(iso[3]) && ih < 24 && imi < 60 ? at : undefined;
  }
  const named =
    /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/.exec(rest) ??
    /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?(?:,?\s+(\d{4}))?$/.exec(rest);
  if (named) {
    const monthWord = /^\d/.test(named[1]!) ? named[2]! : named[1]!;
    const day = Number(/^\d/.test(named[1]!) ? named[1] : named[2]);
    const month = MONTHS.findIndex((row) => monthWord.startsWith(row));
    if (month < 0 || day < 1 || day > 31) return undefined;
    let year = named[3] ? Number(named[3]) : y;
    let at = toUtc(year, month, day, h, mi);
    if (!named[3] && at <= now) at = toUtc(++year, month, day, h, mi);
    return new Date(at + offset * 60_000).getUTCDate() === day ? at : undefined;
  }
  return undefined;
}

function parsePauseArgs(
  args: string,
  opts: SlackReviewerCommandParseOptions,
): SlackReviewerCommandParse | undefined {
  const { now } = opts;
  const offset = opts.utcOffsetMinutes ?? -new Date(now).getTimezoneOffset();
  const open = (): SlackReviewerCommandParse => ({
    ok: true,
    command: {
      name: "pause",
      until: new Date(now + SLACK_REVIEWER_PAUSE_MAX_MS).toISOString(),
      open: true,
    },
  });
  const text = args.replace(/^(?:reviews?|reviewing)\s+/i, "").trim();
  if (!text) return open();
  if (/^(?:until|till|til|'til)\s+(?:resumed?|further notice|i say so)$/i.test(text)) return open();
  const forMatch = /^(?:for\s+)?(.+)$/i.exec(text)!;
  const span = durationMs(forMatch[1]!);
  let until: number | undefined;
  if (span !== undefined) {
    until = now + span;
  } else {
    const untilMatch = /^(?:until|till|til|'til|to)\s+(.+)$/i.exec(text);
    if (untilMatch) until = pointInTime(untilMatch[1]!, now, offset);
    // "pause the review", "pause everything": not a pause time, so not this command.
    else if (!/^for\s/i.test(text)) return undefined;
    if (until === undefined) {
      return { ok: false, name: "pause", error: `I couldn't read "${text}". ${PAUSE_USAGE}` };
    }
  }
  if (until <= now + 60_000) {
    return { ok: false, name: "pause", error: `That time has already passed. ${PAUSE_USAGE}` };
  }
  if (until > now + SLACK_REVIEWER_PAUSE_MAX_MS + 60_000) {
    return {
      ok: false,
      name: "pause",
      error: `I can pause for at most ${SLACK_REVIEWER_PAUSE_MAX_DAYS} days. To stop for longer, turn the reviewer off in Locus.`,
    };
  }
  return {
    ok: true,
    command: { name: "pause", until: new Date(until).toISOString(), open: false },
  };
}

// ---------------------------------------------------------------------------------------------
// Who may send them

/**
 * Whether `userId` may send `command` to `reviewer`: `off` when Slack commands are off (only
 * `help` is a command then), `not-allowed` when the person may not change settings. `help` and
 * `settings` only read, so anyone may send them.
 */
export function slackReviewerCommandAllowed(
  reviewer: Pick<SlackReviewer, "slackCommands" | "allowedRequesters"> &
    Partial<Pick<SlackReviewer, "excludedUsers">>,
  name: SlackReviewerCommandName,
  userId: string | undefined,
): "ok" | "off" | "not-allowed" {
  // `help` always answers, so people can find out what the reviewer understands.
  if (name === "help") return "ok";
  if (reviewer.slackCommands === "off") return "off";
  if (name === "settings") return "ok";
  if (reviewer.slackCommands === "everyone") return "ok";
  return slackReviewerRequesterAllowed(reviewer, userId) ? "ok" : "not-allowed";
}

// ---------------------------------------------------------------------------------------------
// What each one changes

/** Noise levels `quieter` / `louder` step through, quietest last. */
export const SLACK_REVIEWER_NOISE_LEVELS: ReadonlyArray<{
  minSeverity: SlackReviewSeverity;
  minConfidence: SlackReviewConfidence;
  maxComments: number;
}> = [
  { minSeverity: "nit", minConfidence: "low", maxComments: 12 },
  { minSeverity: "minor", minConfidence: "low", maxComments: 8 },
  { minSeverity: "major", minConfidence: "medium", maxComments: 5 },
  { minSeverity: "blocker", minConfidence: "high", maxComments: 3 },
];

const severityRank = (value: SlackReviewSeverity) =>
  SLACK_REVIEW_SEVERITIES.length - 1 - SLACK_REVIEW_SEVERITIES.indexOf(value); // nit 0 … blocker 3
const confidenceRank = (value: SlackReviewConfidence) =>
  SLACK_REVIEW_CONFIDENCES.length - 1 - SLACK_REVIEW_CONFIDENCES.indexOf(value); // low 0 … high 2

/**
 * One step quieter or louder: the severity floor moves one step (nit → minor → major → blocker),
 * the confidence floor never gets looser going quieter or stricter going louder, and the comment
 * cap never grows going quieter or shrinks going louder. At an end, only what is left to move
 * moves; an empty patch means it can't go further.
 */
export function slackReviewerNoiseStep(
  reviewer: Pick<SlackReviewer, "minSeverity" | "minConfidence" | "maxComments">,
  direction: "quieter" | "louder",
): SlackReviewerCommandPatch {
  const levels = SLACK_REVIEWER_NOISE_LEVELS;
  const at = severityRank(reviewer.minSeverity);
  const target =
    levels[Math.max(0, Math.min(levels.length - 1, at + (direction === "quieter" ? 1 : -1)))]!;
  const [lo, hi] = SLACK_REVIEWER_LIMITS.maxComments;
  const quieter = direction === "quieter";
  const next = {
    minSeverity: target.minSeverity,
    minConfidence:
      quieter === confidenceRank(target.minConfidence) > confidenceRank(reviewer.minConfidence)
        ? target.minConfidence
        : reviewer.minConfidence,
    maxComments: Math.max(
      lo,
      Math.min(
        hi,
        quieter
          ? Math.min(reviewer.maxComments, target.maxComments)
          : Math.max(reviewer.maxComments, target.maxComments),
      ),
    ),
  };
  const patch: SlackReviewerCommandPatch = {};
  if (next.minSeverity !== reviewer.minSeverity) patch.minSeverity = next.minSeverity;
  if (next.minConfidence !== reviewer.minConfidence) patch.minConfidence = next.minConfidence;
  if (next.maxComments !== reviewer.maxComments) patch.maxComments = next.maxComments;
  return patch;
}

export type SlackReviewerCommandPlan =
  /** Nothing to save: help, settings, or a change that changes nothing (with why). */
  | { kind: "reply"; text: string }
  /** Save `after` over `before`. `note` adds a line to the reply (globs already skipped …). */
  | {
      kind: "change";
      before: SlackReviewerCommandPatch;
      after: SlackReviewerCommandPatch;
      note?: string;
    }
  /** Revert change `entryId`: save `after` (its old values) over `before`. */
  | {
      kind: "undo";
      entryId: string;
      undone: SlackReviewerSettingsChange;
      before: SlackReviewerCommandPatch;
      after: SlackReviewerCommandPatch;
    };

/** The current value of each field `patch` names, as a patch (`pausedUntil` unset is `null`). */
export function slackReviewerCommandSnapshot(
  reviewer: Pick<SlackReviewer, SlackReviewerCommandField>,
  patch: SlackReviewerCommandPatch,
): SlackReviewerCommandPatch {
  const out: SlackReviewerCommandPatch = {};
  for (const field of SLACK_REVIEWER_COMMAND_FIELDS) {
    if (!(field in patch)) continue;
    if (field === "pausedUntil") out.pausedUntil = reviewer.pausedUntil ?? null;
    else if (field === "ignorePaths") out.ignorePaths = [...reviewer.ignorePaths];
    else if (field === "impactReport") out.impactReport = { ...reviewer.impactReport };
    else (out as Record<string, unknown>)[field] = reviewer[field];
  }
  return out;
}

/** `reviewer` with `patch` saved over it (`pausedUntil: null` removes the pause). */
export function applySlackReviewerCommandPatch<
  T extends Pick<SlackReviewer, SlackReviewerCommandField>,
>(reviewer: T, patch: SlackReviewerCommandPatch): T {
  const { pausedUntil, ...rest } = patch;
  const next = { ...reviewer, ...rest } as T;
  if (pausedUntil === null) delete next.pausedUntil;
  else if (pausedUntil !== undefined) next.pausedUntil = pausedUntil;
  return next;
}

function samePatchValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * What `command` does to `reviewer` now. `log` is the reviewer's change log (newest first), for
 * `undo`. Pure: the server saves `after`, records the change and posts the reply.
 */
export function planSlackReviewerCommand(
  reviewer: SlackReviewer,
  command: SlackReviewerCommand,
  opts: { now: number; log?: SlackReviewerSettingsChange[]; mention?: string },
): SlackReviewerCommandPlan {
  const { now } = opts;
  const change = (after: SlackReviewerCommandPatch, note?: string): SlackReviewerCommandPlan => ({
    kind: "change",
    before: slackReviewerCommandSnapshot(reviewer, after),
    after,
    ...(note ? { note } : {}),
  });
  switch (command.name) {
    case "help":
      return { kind: "reply", text: formatSlackReviewerCommandHelp(reviewer, opts.mention) };
    case "impact": {
      const report = reviewer.impactReport;
      if (report.enabled === command.enabled) {
        return {
          kind: "reply",
          text: command.enabled
            ? `:bar_chart: The weekly impact post is already on (${impactScheduleText(report)}).`
            : ":bar_chart: The weekly impact post is already off.",
        };
      }
      return change({ impactReport: { ...report, enabled: command.enabled } });
    }
    case "settings":
      return { kind: "reply", text: formatSlackReviewerSettings(reviewer, now) };
    case "quieter":
    case "louder": {
      const patch = slackReviewerNoiseStep(reviewer, command.name);
      if (!Object.keys(patch).length) {
        return {
          kind: "reply",
          text:
            command.name === "quieter"
              ? ":mute: Already as quiet as it goes: blockers only, high confidence. To stop for a while: `pause for 2h`."
              : ":loud_sound: Already as loud as it goes: every finding, nits included.",
        };
      }
      return change(patch);
    }
    case "pause": {
      const until = Date.parse(command.until);
      const current = slackReviewerPausedUntil(reviewer, now);
      if (current !== undefined && Math.abs(current - until) < 60_000) {
        return {
          kind: "reply",
          text: `:double_vertical_bar: Already paused until ${slackDateText(current)}.`,
        };
      }
      return change({ pausedUntil: command.until });
    }
    case "resume":
      if (slackReviewerPausedUntil(reviewer, now) === undefined) {
        return { kind: "reply", text: ":arrow_forward: Not paused: reviews are running." };
      }
      return change({ pausedUntil: null });
    case "skip": {
      const added = command.globs.filter((glob) => !reviewer.ignorePaths.includes(glob));
      const already = command.globs.filter((glob) => reviewer.ignorePaths.includes(glob));
      const builtIn = added.filter((glob) => DEFAULT_REVIEW_IGNORE_GLOBS.includes(glob));
      const fresh = added.filter((glob) => !builtIn.includes(glob));
      const notes = [
        already.length ? `Already skipped: ${codeList(already)}.` : "",
        builtIn.length ? `Always skipped (built in): ${codeList(builtIn)}.` : "",
      ].filter(Boolean);
      if (!fresh.length) {
        return {
          kind: "reply",
          text: `:information_source: Nothing to change. ${notes.join(" ")}`.trim(),
        };
      }
      if (reviewer.ignorePaths.length + fresh.length > SLACK_REVIEWER_IGNORE_PATHS_MAX) {
        return {
          kind: "reply",
          text: `:no_entry_sign: This reviewer already skips ${reviewer.ignorePaths.length} paths; the limit is ${SLACK_REVIEWER_IGNORE_PATHS_MAX}. Remove some with \`unskip <glob>\` or in Locus.`,
        };
      }
      return change({ ignorePaths: [...reviewer.ignorePaths, ...fresh] }, notes.join(" "));
    }
    case "unskip": {
      const removed = command.globs.filter((glob) => reviewer.ignorePaths.includes(glob));
      const missing = command.globs.filter((glob) => !reviewer.ignorePaths.includes(glob));
      const builtIn = missing.filter((glob) => DEFAULT_REVIEW_IGNORE_GLOBS.includes(glob));
      const notes = [
        missing.length > builtIn.length
          ? `Not in the skipped paths: ${codeList(missing.filter((glob) => !builtIn.includes(glob)))}.`
          : "",
        builtIn.length ? `Built in, can't be changed: ${codeList(builtIn)}.` : "",
      ].filter(Boolean);
      if (!removed.length) {
        return {
          kind: "reply",
          text: `:information_source: Nothing to change. ${notes.join(" ")}`.trim(),
        };
      }
      return change(
        { ignorePaths: reviewer.ignorePaths.filter((glob) => !removed.includes(glob)) },
        notes.join(" "),
      );
    }
    case "undo": {
      const entry = (opts.log ?? []).find((row) => !row.undoneAt);
      if (!entry) {
        return {
          kind: "reply",
          text: ":information_source: Nothing to undo: no settings changed from Slack.",
        };
      }
      const changed = SLACK_REVIEWER_COMMAND_FIELDS.filter(
        (field) =>
          field in entry.after &&
          !samePatchValue(
            slackReviewerCommandSnapshot(reviewer, { [field]: null })[field],
            entry.after[field],
          ),
      );
      if (changed.length) {
        return {
          kind: "reply",
          text: `:warning: Can't undo the last change (\`${entry.command}\` by ${who(entry)}): ${changed.map((field) => FIELD_LABEL[field]).join(", ")} changed again since. Change it in Locus, or with another command.`,
        };
      }
      return {
        kind: "undo",
        entryId: entry.id,
        undone: entry,
        before: entry.after,
        after: entry.before,
      };
    }
  }
}

/** Add `entry` to the front of `log`, capped. */
export function addSlackReviewerSettingsChange(
  log: SlackReviewerSettingsChange[] | undefined,
  entry: SlackReviewerSettingsChange,
): SlackReviewerSettingsChange[] {
  return [entry, ...(log ?? []).filter((row) => row.id !== entry.id)].slice(
    0,
    SLACK_REVIEWER_CHANGES_MAX,
  );
}

// ---------------------------------------------------------------------------------------------
// Replies

const FIELD_LABEL: Record<SlackReviewerCommandField, string> = {
  minSeverity: "Severity floor",
  minConfidence: "Confidence floor",
  maxComments: "Comments per review",
  ignorePaths: "Skipped paths",
  pausedUntil: "Paused",
  impactReport: "Weekly impact post",
};

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** "Fridays at 16:00": when the weekly impact post goes out (this computer's time zone). */
export function impactScheduleText(report: Pick<SlackReviewerImpactReport, "weekday" | "time">) {
  return `${WEEKDAY_NAMES[report.weekday] ?? "Friday"}s at ${report.time}`;
}

const SEVERITY_TEXT: Record<SlackReviewSeverity, string> = {
  nit: "everything, nits too",
  minor: "minor and up",
  major: "major and up",
  blocker: "blockers only",
};

const CONFIDENCE_TEXT: Record<SlackReviewConfidence, string> = {
  low: "any",
  medium: "medium and up",
  high: "high only",
};

function codeList(globs: string[]): string {
  return globs.map((glob) => `\`${glob}\``).join(", ");
}

function who(entry: Pick<SlackReviewerSettingsChange, "userId" | "userName">): string {
  return entry.userId ? `<@${entry.userId}>` : (entry.userName ?? "someone");
}

function showValue(field: SlackReviewerCommandField, value: unknown): string {
  switch (field) {
    case "minSeverity":
      return SEVERITY_TEXT[value as SlackReviewSeverity] ?? String(value);
    case "minConfidence":
      return CONFIDENCE_TEXT[value as SlackReviewConfidence] ?? String(value);
    case "maxComments":
      return String(value);
    case "ignorePaths": {
      const list = (value as string[] | undefined) ?? [];
      return list.length ? codeList(list) : "none";
    }
    case "pausedUntil":
      return value ? `until ${slackDateText(Date.parse(String(value)))}` : "no";
    case "impactReport": {
      const report = value as SlackReviewerImpactReport | undefined;
      return report?.enabled ? `on (${impactScheduleText(report)})` : "off";
    }
  }
}

/** One line per changed field: "Severity floor: minor and up → major and up". */
export function formatSlackReviewerChangeLines(
  before: SlackReviewerCommandPatch,
  after: SlackReviewerCommandPatch,
): string[] {
  const lines: string[] = [];
  for (const field of SLACK_REVIEWER_COMMAND_FIELDS) {
    if (!(field in after) || samePatchValue(before[field], after[field])) continue;
    if (field === "ignorePaths") {
      const was = before.ignorePaths ?? [];
      const now = after.ignorePaths ?? [];
      const added = now.filter((glob) => !was.includes(glob));
      const removed = was.filter((glob) => !now.includes(glob));
      const parts = [
        added.length ? `+ ${codeList(added)}` : "",
        removed.length ? `− ${codeList(removed)}` : "",
      ].filter(Boolean);
      lines.push(`• ${FIELD_LABEL[field]}: ${parts.join(", ")} (${now.length} in all)`);
      continue;
    }
    lines.push(
      `• ${FIELD_LABEL[field]}: ${showValue(field, before[field])} → ${showValue(field, after[field])}`,
    );
  }
  return lines;
}

/** The reply to a saved change: what changed, before → after, and how to undo it. */
export function formatSlackReviewerChangeReply(input: {
  command: SlackReviewerCommandName;
  before: SlackReviewerCommandPatch;
  after: SlackReviewerCommandPatch;
  userId?: string;
  open?: boolean;
  note?: string;
  /** How the reviewer is tagged, for the undo hint. Default `@Locus`. */
  mention?: string;
}): string {
  const head: Record<SlackReviewerCommandName, string> = {
    help: "",
    settings: "",
    quieter: ":mute: Quieter",
    louder: ":loud_sound: Louder",
    pause: input.open
      ? `:double_vertical_bar: Paused until someone says \`${input.mention ?? "@Locus"} resume\` (at most ${SLACK_REVIEWER_PAUSE_MAX_DAYS} days). Watched review threads still work`
      : ":double_vertical_bar: Paused. Watched review threads still work",
    resume: ":arrow_forward: Resumed",
    skip: ":see_no_evil: Skipping more paths",
    unskip: ":eyes: Reviewing those paths again",
    impact: input.after.impactReport?.enabled
      ? ":bar_chart: Weekly impact post on"
      : ":bar_chart: Weekly impact post off",
    undo: ":leftwards_arrow_with_hook: Undone",
  };
  const by = input.userId ? ` (by <@${input.userId}>)` : "";
  const lines = [
    `${head[input.command]}${by}:`,
    ...formatSlackReviewerChangeLines(input.before, input.after),
  ];
  if (input.note) lines.push(input.note);
  if (input.command !== "undo") {
    lines.push(`_Say \`${input.mention ?? "@Locus"} undo\` to revert._`);
  }
  return lines.join("\n");
}

/** The reviewer settings `help` reads to list only what is switched on. */
export type SlackReviewerHelpFields = Pick<SlackReviewer, "slackCommands" | "allowedRequesters"> &
  Partial<
    Pick<
      SlackReviewer,
      | "rereviewOnThreadReply"
      | "dismissInThread"
      | "answerQuestions"
      | "fixInThread"
      | "reviewOnPrComment"
      | "autoReview"
      | "impactReport"
    >
  >;

/**
 * `help`: every command the reviewer understands, given what is switched on: review requests,
 * replies in a thread it reviewed, and the settings commands (or that they are off). Answered
 * even when Slack commands are off, so `help` always works.
 */
export function formatSlackReviewerCommandHelp(
  reviewer: SlackReviewerHelpFields,
  mention = "@Locus",
): string {
  const reviews = [
    "• Post a PR link in this channel",
    `• \`${mention} review <PR link>\` in any thread`,
    reviewer.reviewOnPrComment ? "• `@locus review` as a comment on the PR" : "",
    reviewer.autoReview ? "• New PRs in my repos are reviewed without a post" : "",
  ];
  const thread = [
    reviewer.rereviewOnThreadReply !== false
      ? "• `re-review`: review the new commits after you push fixes"
      : "",
    "• `retry`: run a review that failed again",
    reviewer.dismissInThread !== false
      ? "• `won't fix #2`, `#2 is a false positive`, `#2 is by design`, `dismiss all`: dismiss findings so later reviews don't raise them"
      : "",
    "• `#2 👍` / `#2 👎`: rate a finding",
    reviewer.fixInThread !== false
      ? "• `fix #2`, `fix all`: start a Locus agent that fixes them"
      : "",
    reviewer.answerQuestions ? `• \`${mention} why is #1 a major?\`: ask about the review` : "",
    "• `stop watching`: stop following this thread",
  ];
  const lines = [
    `:gear: *What I understand*`,
    "*Reviews*",
    ...reviews,
    "*In a thread I reviewed*",
    ...thread,
  ];
  if (reviewer.slackCommands === "off") {
    lines.push(
      "*Settings*",
      "Changing my settings from Slack is switched off for this reviewer; change them in Locus.",
    );
  } else {
    const impact = reviewer.impactReport;
    lines.push(
      `*Settings* (tag me with the command first, e.g. \`${mention} quieter\`)`,
      "• `settings` (or `status`): how I'm set up",
      "• `quieter` / `louder`: fewer or more findings (severity, confidence, comments per review)",
      "• `pause`, `pause for 2h`, `pause till Monday`, `pause until 2026-12-24` / `resume`: stop and restart new reviews",
      "• `skip docs/**` / `unskip docs/**`: leave paths out of reviews, or bring them back",
      `• \`impact on\` / \`impact off\`: the weekly impact post${impact ? ` (now ${impact.enabled ? `on, ${impactScheduleText(impact)}` : "off"})` : ""}`,
      "• `undo`: revert the last change made from Slack",
      "• `help`: this list",
      reviewer.slackCommands === "everyone" || !reviewer.allowedRequesters.length
        ? "Anyone in this channel can change settings."
        : "People who can ask for reviews can change settings; anyone can use `help` and `settings`.",
    );
  }
  return lines.filter(Boolean).join("\n");
}

/** `settings`: one short summary of how the reviewer is set up. */
export function formatSlackReviewerSettings(reviewer: SlackReviewer, now: number): string {
  const paused = slackReviewerPausedUntil(reviewer, now);
  const preset = SLACK_REVIEWER_PRESETS.find(
    (row) => slackReviewerPresetDiff(reviewer, row).length === 0,
  );
  const parts = [
    `Reports ${SEVERITY_TEXT[reviewer.minSeverity]} at ${CONFIDENCE_TEXT[reviewer.minConfidence]} confidence, up to ${reviewer.maxComments} comments per review`,
    reviewer.repos.length
      ? `Repos: ${codeList(reviewer.repos.slice(0, 5))}${reviewer.repos.length > 5 ? ` +${reviewer.repos.length - 5} more` : ""}`
      : "Repos: any",
    reviewer.ignorePaths.length
      ? `Skips: ${codeList(reviewer.ignorePaths.slice(0, 6))}${reviewer.ignorePaths.length > 6 ? ` +${reviewer.ignorePaths.length - 6} more` : ""} (plus lockfiles and generated files)`
      : "Skips: lockfiles and generated files only",
    paused !== undefined
      ? `:double_vertical_bar: Paused until ${slackDateText(paused)}`
      : "Not paused",
    [
      preset ? `Preset: \`${preset}\`` : "",
      reviewer.autoReview ? "reviews new PRs on its own" : "",
      reviewer.verifyFindings ? "double-checks serious findings" : "",
      reviewer.answerQuestions ? "answers questions" : "",
      reviewer.impactReport?.enabled
        ? `weekly impact post ${impactScheduleText(reviewer.impactReport)}`
        : "",
    ]
      .filter(Boolean)
      .join(", "),
  ].filter(Boolean);
  return [`:gear: *${reviewer.name}*`, ...parts.map((row) => `• ${row}`)].join("\n");
}
