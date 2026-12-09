/**
 * Outcome watch (`outcomeWatch`): what happened to a reviewed PR after it merged. For `days` days
 * the reviewer looks at the base branch for a revert of the PR or a bug-fix commit that changes
 * lines it added (the benchmark's `later-bug` heuristics, `slackReviewBenchmarkBugs.ts`), and at
 * Sentry for new issues first seen after the merge with a frame in a file it changed. Each outcome
 * is matched against the review's findings the way benchmark scoring matches (same file, lines
 * within 5, a side without a line matches on the file): flagged is "caught", anything else
 * "missed". Misses become benchmark cases, so accuracy and auto-tune learn from what escaped.
 *
 * Everything here is pure; `apps/server/src/slack/reviewerOutcomes.ts` reads the forge and Sentry.
 */
import type { PullFile } from "./repo.js";
import type { SlackPriorFinding } from "./slackReviewPrompt.js";
import type { SlackBenchmarkBugHit } from "./slackReviewBenchmarkBugs.js";
import type { SlackBenchmarkCase, SlackBenchmarkExpected } from "./slackReviewBenchmark.js";
import type { SlackReviewProductionContext } from "./slackReviewerConfig.js";
import {
  normalizeSlackBenchmarkPath,
  slackBenchmarkMatches,
  SLACK_BENCHMARK_DEFAULT_TOLERANCE,
} from "./slackReviewBenchmark.js";
import { slackBenchmarkExpectedFromBugs } from "./slackReviewBenchmarkBugs.js";
import {
  parseSlackSentryIssues,
  slackSentrySearches,
  type SlackProductionIssue,
  type SlackSentrySearch,
} from "./slackReviewProduction.js";

/** Merged PRs watched at once per reviewer; the oldest are dropped first. */
export const SLACK_OUTCOME_WATCH_MAX = 100;
/** Outcomes kept per reviewer, newest first. */
export const SLACK_OUTCOMES_MAX = 200;
/** Each watched PR is checked at most this often. */
export const SLACK_OUTCOME_CHECK_MS = 6 * 60 * 60 * 1000;
/** Watched PRs checked per poll, over all of a reviewer's PRs. */
export const SLACK_OUTCOME_CHECKS_PER_POLL = 3;
/** Fix-commit diffs per check of one PR. */
export const SLACK_OUTCOME_DIFFS_PER_CHECK = 5;
/** New Sentry issues kept per check of one PR. */
export const SLACK_OUTCOME_SENTRY_MAX = 3;
/** Name of the benchmark set misses are added to. */
export const SLACK_ESCAPED_BUGS_SET = "Escaped bugs";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A finding of the review, as an outcome is matched against it. */
export interface SlackOutcomeFinding {
  /** Its number in the final reply (`#2`). Dismissed findings have none. */
  n?: number;
  path: string;
  line?: number;
  startLine?: number;
  severity: string;
  /** Dismissed in the thread or on the PR ("won't fix #2"). */
  dismissed?: true;
}

/** A merged PR the reviewer reviewed, watched for what happens next. */
export interface SlackOutcomeWatchEntry {
  /** `slackReviewPullKey`. */
  key: string;
  url: string;
  /** `owner/repo#n`. */
  pr: string;
  title: string;
  /** The review thread's root, where outcomes are posted. Absent for reviews without a thread. */
  threadTs?: string;
  mergedAt: string;
  baseRef: string;
  /** Watch ends here (`mergedAt` + `days`). */
  until: string;
  /** Next time this PR is due a check. */
  nextCheck: string;
  findings: SlackOutcomeFinding[];
  /** Commit SHAs and Sentry ids already reported, so each outcome is posted once. */
  seen: string[];
}

export type SlackOutcomeKind = "revert" | "fix" | "sentry";
export type SlackOutcomeVerdict = "caught" | "missed";

/** One thing that happened after the merge, and whether the review flagged it. */
export interface SlackReviewOutcomeRecord {
  key: string;
  pr: string;
  url: string;
  kind: SlackOutcomeKind;
  /** Short commit SHA, or the Sentry short id. */
  ref: string;
  /** Commit subject, or the Sentry issue title. */
  subject: string;
  /** When it was found (ISO). */
  at: string;
  /** Whole days from the merge to the commit or the issue's first event. */
  daysAfterMerge: number;
  verdict: SlackOutcomeVerdict;
  /** The finding that flagged it (`n`), when it had a number. */
  finding?: number;
  /** The finding that flagged it was dismissed. */
  dismissed?: true;
  /** Where it hit, for the line; the first location. */
  path?: string;
  line?: number;
  permalink?: string;
}

/** A location an outcome points at; no line = anywhere in the file. */
export interface SlackOutcomeLocation {
  path: string;
  line?: number;
  startLine?: number;
}

/** What the review flagged, numbered as the final reply numbers them, then the dismissed ones. */
export function slackOutcomeFindings(input: {
  findings?: readonly SlackPriorFinding[];
  dismissed?: readonly SlackPriorFinding[];
}): SlackOutcomeFinding[] {
  const out: SlackOutcomeFinding[] = [];
  (input.findings ?? []).forEach((row, index) => {
    out.push({
      n: index + 1,
      path: row.path,
      line: row.line,
      ...(row.startLine ? { startLine: row.startLine } : {}),
      severity: row.severity,
    });
  });
  for (const row of input.dismissed ?? []) {
    out.push({
      path: row.path,
      line: row.line,
      ...(row.startLine ? { startLine: row.startLine } : {}),
      severity: row.severity,
      dismissed: true,
    });
  }
  return out.slice(0, 60);
}

/** A new watch entry for a PR that just merged; undefined when it can't be watched. */
export function slackOutcomeWatchEntry(input: {
  key: string;
  url: string;
  pr: string;
  title: string;
  threadTs?: string;
  mergedAt?: string;
  baseRef?: string;
  findings: SlackOutcomeFinding[];
  days: number;
  now: number;
}): SlackOutcomeWatchEntry | undefined {
  const merged = input.mergedAt ? Date.parse(input.mergedAt) : Number.NaN;
  if (!Number.isFinite(merged) || !input.baseRef) return undefined;
  const until = merged + input.days * DAY_MS;
  if (until <= input.now) return undefined;
  return {
    key: input.key,
    url: input.url,
    pr: input.pr,
    title: input.title.slice(0, 300),
    ...(input.threadTs ? { threadTs: input.threadTs } : {}),
    mergedAt: new Date(merged).toISOString(),
    baseRef: input.baseRef,
    until: new Date(until).toISOString(),
    // The first look waits a check interval: nothing has had time to break yet.
    nextCheck: new Date(input.now + SLACK_OUTCOME_CHECK_MS).toISOString(),
    findings: input.findings,
    seen: [],
  };
}

/** Add or replace an entry, keeping at most `SLACK_OUTCOME_WATCH_MAX` (oldest dropped). */
export function addSlackOutcomeWatch(
  list: readonly SlackOutcomeWatchEntry[] | undefined,
  entry: SlackOutcomeWatchEntry,
): SlackOutcomeWatchEntry[] {
  const rest = (list ?? []).filter((row) => row.key !== entry.key);
  return [...rest, entry].slice(-SLACK_OUTCOME_WATCH_MAX);
}

/** Entries due a check now, oldest due first, at most `max`. */
export function dueSlackOutcomeWatches(
  list: readonly SlackOutcomeWatchEntry[] | undefined,
  now: number,
  max = SLACK_OUTCOME_CHECKS_PER_POLL,
): SlackOutcomeWatchEntry[] {
  return (list ?? [])
    .filter((row) => Date.parse(row.nextCheck) <= now)
    .sort((a, b) => a.nextCheck.localeCompare(b.nextCheck))
    .slice(0, max);
}

/** Drop entries whose window has passed. */
export function expireSlackOutcomeWatches(
  list: readonly SlackOutcomeWatchEntry[] | undefined,
  now: number,
): SlackOutcomeWatchEntry[] {
  return (list ?? []).filter((row) => Date.parse(row.until) > now);
}

/** The finding that flagged any of `locations`: numbered findings before dismissed ones. */
export function slackOutcomeMatch(
  locations: readonly SlackOutcomeLocation[],
  findings: readonly SlackOutcomeFinding[],
  tolerance = SLACK_BENCHMARK_DEFAULT_TOLERANCE,
): SlackOutcomeFinding | undefined {
  const ordered = [...findings].sort((a, b) => Number(!!a.dismissed) - Number(!!b.dismissed));
  for (const finding of ordered) {
    if (locations.some((where) => slackBenchmarkMatches(where, finding, tolerance))) return finding;
  }
  return undefined;
}

/**
 * Where a later-bug hit points, as the benchmark would expect it: a fix's touched ranges, or for a
 * revert the files the PR added most lines to (no line).
 */
export function slackOutcomeLocations(
  hit: SlackBenchmarkBugHit,
  prFiles: readonly Pick<PullFile, "path" | "patch">[],
): SlackOutcomeLocation[] {
  return slackBenchmarkExpectedFromBugs({
    hits: [hit],
    reviewedFiles: prFiles,
    sameHead: true,
  }).map((row) => ({
    path: row.path,
    ...(row.line !== undefined ? { line: row.line } : {}),
    ...(row.startLine !== undefined ? { startLine: row.startLine } : {}),
  }));
}

function subjectOf(message: string): string {
  const line = (message.split("\n")[0] ?? "").trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

function daysBetween(fromIso: string, toMs: number): number {
  const from = Date.parse(fromIso);
  return Number.isFinite(from) && Number.isFinite(toMs)
    ? Math.max(0, Math.floor((toMs - from) / DAY_MS))
    : 0;
}

/** An outcome record from a revert or fix hit. `committedAt` is the commit's date when known. */
export function slackOutcomeFromBug(input: {
  entry: Pick<SlackOutcomeWatchEntry, "key" | "pr" | "url" | "mergedAt" | "findings">;
  hit: SlackBenchmarkBugHit;
  prFiles: readonly Pick<PullFile, "path" | "patch">[];
  committedAt?: string;
  now: number;
}): SlackReviewOutcomeRecord {
  const locations = slackOutcomeLocations(input.hit, input.prFiles);
  return outcomeRecord({
    entry: input.entry,
    kind: input.hit.kind,
    ref: input.hit.sha.slice(0, 7),
    subject: subjectOf(input.hit.message),
    happenedAt: input.committedAt ? Date.parse(input.committedAt) : input.now,
    locations,
    now: input.now,
  });
}

/** An outcome record from a new Sentry issue in a changed file. */
export function slackOutcomeFromSentry(input: {
  entry: Pick<SlackOutcomeWatchEntry, "key" | "pr" | "url" | "mergedAt" | "findings">;
  issue: SlackProductionIssue & { firstSeen?: string };
  now: number;
}): SlackReviewOutcomeRecord {
  const { issue } = input;
  return outcomeRecord({
    entry: input.entry,
    kind: "sentry",
    ref: issue.shortId,
    subject: subjectOf(issue.title),
    happenedAt: issue.firstSeen ? Date.parse(issue.firstSeen) : input.now,
    locations: issue.file ? [{ path: issue.file }] : [],
    now: input.now,
    ...(issue.permalink ? { permalink: issue.permalink } : {}),
  });
}

function outcomeRecord(input: {
  entry: Pick<SlackOutcomeWatchEntry, "key" | "pr" | "url" | "mergedAt" | "findings">;
  kind: SlackOutcomeKind;
  ref: string;
  subject: string;
  happenedAt: number;
  locations: SlackOutcomeLocation[];
  now: number;
  permalink?: string;
}): SlackReviewOutcomeRecord {
  const match = input.locations.length
    ? slackOutcomeMatch(input.locations, input.entry.findings)
    : undefined;
  const first = input.locations[0];
  return {
    key: input.entry.key,
    pr: input.entry.pr,
    url: input.entry.url,
    kind: input.kind,
    ref: input.ref,
    subject: input.subject,
    at: new Date(input.now).toISOString(),
    daysAfterMerge: daysBetween(input.entry.mergedAt, input.happenedAt),
    verdict: match ? "caught" : "missed",
    ...(match?.n ? { finding: match.n } : {}),
    ...(match?.dismissed ? { dismissed: true as const } : {}),
    ...(first ? { path: first.path } : {}),
    ...(first?.line !== undefined ? { line: first.line } : {}),
    ...(input.permalink ? { permalink: input.permalink } : {}),
  };
}

/** Newest first, at most `SLACK_OUTCOMES_MAX`, one record per PR and ref. */
export function mergeSlackOutcomes(
  list: readonly SlackReviewOutcomeRecord[] | undefined,
  fresh: readonly SlackReviewOutcomeRecord[],
): SlackReviewOutcomeRecord[] {
  const out: SlackReviewOutcomeRecord[] = [];
  const seen = new Set<string>();
  for (const row of [...fresh].reverse().concat(list ?? [])) {
    const id = `${row.key}\u001f${row.ref}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(row);
  }
  return out.slice(0, SLACK_OUTCOMES_MAX);
}

function days(n: number): string {
  if (n <= 0) return "the day it merged";
  return `${n} day${n === 1 ? "" : "s"} after merge`;
}

/** The thread line for one outcome. */
export function formatSlackOutcome(row: SlackReviewOutcomeRecord): string {
  const where = row.path ? ` in \`${row.path}${row.line ? `:${row.line}` : ""}\`` : "";
  const what =
    row.kind === "revert"
      ? `:leftwards_arrow_with_hook: ${row.pr} was reverted ${days(row.daysAfterMerge)} (\`${row.ref}\` "${row.subject}").`
      : row.kind === "fix"
        ? `:adhesive_bandage: A fix landed on the base branch ${days(row.daysAfterMerge)}${where} (\`${row.ref}\` "${row.subject}").`
        : `:rotating_light: New Sentry issue ${row.permalink ? `<${row.permalink}|${row.ref}>` : row.ref}${where}, first seen ${days(row.daysAfterMerge)}: ${row.subject}`;
  const verdict =
    row.verdict === "caught"
      ? row.finding
        ? ` The review flagged this as #${row.finding} (caught).`
        : row.dismissed
          ? " The review flagged this, but it was dismissed (caught)."
          : " The review flagged this (caught)."
      : " The review didn't flag it (missed).";
  return `${what}${verdict}`;
}

/** Counts for the accuracy ledger. */
export function slackOutcomeStatsDelta(rows: readonly SlackReviewOutcomeRecord[]): {
  escaped?: { caught?: number; missed?: number };
} {
  const caught = rows.filter((row) => row.verdict === "caught").length;
  const missed = rows.length - caught;
  if (!rows.length) return {};
  return {
    escaped: { ...(caught ? { caught } : {}), ...(missed ? { missed } : {}) },
  };
}

/**
 * Sentry searches for issues first seen after the merge with a frame in one of `files`: the
 * production-context searches, with `firstSeen:>` added and the window from the merge to now.
 */
export function slackOutcomeSentrySearches(input: {
  files: readonly string[];
  settings: Pick<SlackReviewProductionContext, "sentryProjects">;
  repo: { owner: string; repo: string };
  mergedAt: string;
  now: number;
}): Array<{ args: Omit<SlackSentrySearch["args"], "sort"> & { sort: "new" }; files: string[] }> {
  const lookbackDays = Math.min(90, Math.max(1, daysBetween(input.mergedAt, input.now) + 1));
  const since = new Date(Date.parse(input.mergedAt)).toISOString().replace(/\.\d{3}Z$/, "");
  return slackSentrySearches(
    input.files,
    { lookbackDays, sentryProjects: input.settings.sentryProjects },
    input.repo,
  ).map((search) => ({
    ...search,
    args: {
      ...search.args,
      query: `${String(search.args.query)} firstSeen:>${since}`,
      sort: "new",
    },
  }));
}

/** Issues from `sentry_search` output first seen after `mergedAt`; undefined when unreadable. */
export function parseSlackOutcomeSentryIssues(
  output: string,
  files: readonly string[],
  mergedAt: string,
): Array<SlackProductionIssue & { firstSeen?: string }> | undefined {
  const issues = parseSlackSentryIssues(output, files);
  if (!issues) return undefined;
  const firstSeen = new Map<string, string>();
  try {
    const body = JSON.parse(output) as { issues?: Array<Record<string, unknown>> };
    for (const row of body.issues ?? []) {
      const id = typeof row.shortId === "string" ? row.shortId : String(row.id ?? "");
      if (typeof row.firstSeen === "string") firstSeen.set(id, row.firstSeen);
    }
  } catch {
    // parseSlackSentryIssues already read it as JSON.
  }
  const merged = Date.parse(mergedAt);
  return issues
    .map((issue) => {
      const seen = firstSeen.get(issue.shortId);
      return seen ? { ...issue, firstSeen: seen } : issue;
    })
    .filter((issue) => {
      if (!issue.file) return false;
      const seen = "firstSeen" in issue && issue.firstSeen ? Date.parse(issue.firstSeen) : NaN;
      return !Number.isFinite(seen) || !Number.isFinite(merged) || seen > merged;
    });
}

/**
 * A benchmark case for missed outcomes on one PR: the PR's diff from the parent of its first
 * commit to its merged head, expecting the later bugs (and new Sentry issues, by file).
 */
export function slackEscapedBugCase(input: {
  url: string;
  title: string;
  baseSha: string;
  headSha: string;
  hits: readonly SlackBenchmarkBugHit[];
  sentry: ReadonlyArray<{ path: string; ref: string; subject: string }>;
  prFiles: readonly Pick<PullFile, "path" | "patch">[];
}): Omit<SlackBenchmarkCase, "id" | "pr"> | undefined {
  const expected: SlackBenchmarkExpected[] = slackBenchmarkExpectedFromBugs({
    hits: input.hits,
    reviewedFiles: input.prFiles,
    sameHead: true,
  });
  let next = expected.length;
  for (const row of input.sentry) {
    const path = normalizeSlackBenchmarkPath(row.path);
    if (expected.some((item) => item.path === path && item.line === undefined)) continue;
    next += 1;
    expected.push({
      id: `e${next}`,
      path,
      note: `New Sentry issue ${row.ref} after merge: "${row.subject}"`,
      source: "later-bug",
    });
  }
  if (!expected.length) return undefined;
  return {
    url: input.url,
    ...(input.title ? { title: input.title } : {}),
    baseSha: input.baseSha,
    headSha: input.headSha,
    expected,
  };
}

/** Merge expected findings into an existing case's, by path, line and note; ids renumbered. */
export function mergeSlackEscapedExpected(
  existing: readonly SlackBenchmarkExpected[],
  fresh: readonly SlackBenchmarkExpected[],
): SlackBenchmarkExpected[] {
  const out = existing.map((row) => ({ ...row }));
  for (const row of fresh) {
    if (
      out.some((item) => item.path === row.path && item.line === row.line && item.note === row.note)
    ) {
      continue;
    }
    out.push({ ...row });
  }
  return out.map((row, index) => ({ ...row, id: `e${index + 1}` }));
}
