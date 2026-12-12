/**
 * CI failures (`ciFailures`): for each failing check at the PR head, the trimmed error section of
 * its job log goes to the model with the instruction to explain the cause and tie it to the
 * changed line, a check that also failed on a re-run of the same commit or on the base branch is
 * marked "likely flaky / pre-existing", and the final Slack reply gets one line per check. Pure:
 * the forge reads are in `apps/server/src/slack/reviewCiFailures.ts`.
 */
import {
  CI_LOG_MAX_MAX_CHARS,
  CI_LOG_MIN_MAX_CHARS,
  formatCiFailures,
  isCiErrorLine,
  normalizeCiLog,
  type CiCheckAttempt,
  type CiFailure,
} from "../ciLog.js";
import { wrapUntrusted } from "../untrusted.js";
import type { PullCheck } from "./repo.js";

/** `ciFailures`: explain why CI failed. */
export interface SlackReviewCiFailures {
  enabled: boolean;
  /** Failing checks whose log is read, most relevant first (1–5). Default 2. */
  maxJobs: number;
  /** Characters of trimmed log per check (800–12,000). Default 4,000. */
  maxLogChars: number;
  /**
   * Mark a check that also passed on a re-run of the same commit, or fails on the base branch's
   * latest commit too, as "likely flaky / pre-existing", and tell the model not to blame the PR.
   * Default true.
   */
  flaky: boolean;
}

export const SLACK_REVIEW_CI_FAILURES_DEFAULT: SlackReviewCiFailures = {
  enabled: false,
  maxJobs: 2,
  maxLogChars: 4_000,
  flaky: true,
};

export const SLACK_REVIEW_CI_FAILURES_MAX_JOBS = 5;
export const SLACK_REVIEW_CI_FAILURES_MAX_LOG_CHARS = 12_000;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function parseSlackReviewCiFailures(raw: unknown): SlackReviewCiFailures {
  const d = SLACK_REVIEW_CI_FAILURES_DEFAULT;
  if (raw === true) return { ...d, enabled: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    maxJobs: clampInt(value.maxJobs, d.maxJobs, 1, SLACK_REVIEW_CI_FAILURES_MAX_JOBS),
    maxLogChars: clampInt(
      value.maxLogChars,
      d.maxLogChars,
      Math.max(800, CI_LOG_MIN_MAX_CHARS),
      Math.min(SLACK_REVIEW_CI_FAILURES_MAX_LOG_CHARS, CI_LOG_MAX_MAX_CHARS),
    ),
    flaky: value.flaky !== false,
  };
}

// ---------------------------------------------------------------------------------------------
// Flaky / pre-existing

/** `rerun`: failed and passed on the same commit. `base`: failing on the base branch too. */
export type SlackCiFlakyKind = "rerun" | "base";

const PASSING = new Set<PullCheck["status"]>(["success"]);
const FAILING = new Set<PullCheck["status"]>(["failure", "error"]);

function sameCheck(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The newest attempt of each check: by `at` when both have one, else the later in the list. */
function latestByName(rows: CiCheckAttempt[]): Map<string, CiCheckAttempt> {
  const out = new Map<string, CiCheckAttempt>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    const prev = out.get(key);
    if (!prev || !prev.at || !row.at || row.at >= prev.at) out.set(key, row);
  }
  return out;
}

/**
 * Whether a failing check looks flaky or pre-existing: the same check both failed and passed at
 * the head commit (a re-run), or its newest run on the base branch's latest commit failed.
 */
export function slackCiFlaky(
  name: string,
  head: CiCheckAttempt[] | undefined,
  base: CiCheckAttempt[] | undefined,
): SlackCiFlakyKind | undefined {
  const runs = (head ?? []).filter((row) => sameCheck(row.name, name));
  if (runs.some((row) => PASSING.has(row.status)) && runs.some((row) => FAILING.has(row.status))) {
    return "rerun";
  }
  const onBase = latestByName(base ?? []).get(name.trim().toLowerCase());
  if (onBase && FAILING.has(onBase.status)) return "base";
  return undefined;
}

/** Why a check looks flaky or pre-existing, for the prompt. */
export function slackCiFlakyReason(kind: SlackCiFlakyKind): string {
  return kind === "rerun"
    ? "it also passed on a re-run of this commit"
    : "it fails on the base branch's latest commit too";
}

// ---------------------------------------------------------------------------------------------
// Ranking

/** Checks that rarely say anything about the code: deploys, previews, coverage, bots. */
const LOW_SIGNAL =
  /deploy|preview|coverage|codecov|coveralls|sonar|danger|label|size|netlify|vercel|pages/i;
/** Checks that usually do: tests, builds, types, lint. */
const HIGH_SIGNAL = /test|spec|build|compile|type|tsc|lint|check|vet|clippy|unit|e2e|integration/i;

/**
 * Failing checks, most relevant first: real failures before cancelled ones, likely flaky ones
 * last, tests/builds/lint before deploys and coverage, then the forge's order.
 */
export function rankSlackCiFailures<T extends { name: string; status: PullCheck["status"] }>(
  rows: T[],
  flaky: ReadonlyMap<string, SlackCiFlakyKind> = new Map(),
): T[] {
  const score = (row: T) =>
    (flaky.has(row.name) ? 8 : 0) +
    (row.status === "cancelled" ? 4 : 0) +
    (LOW_SIGNAL.test(row.name) ? 2 : 0) +
    (HIGH_SIGNAL.test(row.name) ? 0 : 1);
  return rows
    .map((row, index) => ({ row, index, score: score(row) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.row);
}

// ---------------------------------------------------------------------------------------------
// One-line cause

const CAUSE_MAX = 140;
/** Error lines that only say a step failed, not why. */
const GENERIC_ERROR =
  /Process completed with exit code|\bexit(?:ed with)? (?:code|status)\b|\bELIFECYCLE\b|npm ERR! (?:code|errno|path|command|A complete log|Lifecycle)|npm error (?:code|path|command|A complete log|Lifecycle)|^\s*Test (?:Files|Suites)|^\s*Tests?:?\s/i;

function clip(text: string, max = CAUSE_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * A one-line cause from a failing check: its failing tests, else the first error line that says
 * more than "exit code 1", else the check's summary, else the exit code or why there is no log.
 */
export function slackCiFailureCause(failure: CiFailure): string {
  const tests = failure.log?.failingTests ?? [];
  if (tests.length) {
    const shown = tests.slice(0, 2).join(", ");
    const more = tests.length > 2 ? ` and ${tests.length - 2} more` : "";
    return clip(
      `${tests.length === 1 ? "failing test" : `${tests.length} failing tests`}: ${shown}${more}`,
    );
  }
  if (failure.log?.text) {
    const lines = normalizeCiLog(failure.log.text);
    const specific = lines.find((line) => isCiErrorLine(line) && !GENERIC_ERROR.test(line));
    if (specific) return clip(specific.replace(/^Error: /, ""));
  }
  const summary = failure.summary?.split("\n").find((line) => line.trim());
  if (summary) return clip(summary);
  if (failure.log?.exitCode !== undefined) return `exit code ${failure.log.exitCode}`;
  return failure.log ? "no error line in the log" : "no log available";
}

// ---------------------------------------------------------------------------------------------
// Prompt section

/** A failing check read for the review. */
export interface SlackCiFailureRead {
  failure: CiFailure;
  flaky?: SlackCiFlakyKind;
}

export const SLACK_REVIEW_CI_FAILURES_INSTRUCTION =
  'CI failures at the head commit: the trimmed log of each failing check. For each one, work out the cause from its log. When a changed line in the diff causes it, raise a finding on that line (category "bug", or "tests" for a test the change broke or left outdated) that names the check and explains how the change breaks it. When it looks unrelated to the diff, say so in the summary in one sentence instead of raising a finding. A check marked "likely flaky / pre-existing" also passed on a re-run of this commit or fails on the base branch too: don\'t blame this PR for it.';

/**
 * The fenced "CI failures" section: the instruction, then per check its status, flaky mark,
 * summary, failing tests and trimmed log (`formatCiFailures`). Empty with nothing read.
 */
export function buildSlackReviewCiFailures(
  rows: SlackCiFailureRead[],
  opts: { headSha?: string; maxLogChars?: number } = {},
): string {
  if (!rows.length) return "";
  const failures = rows.map(({ failure, flaky }) => {
    if (!flaky) return failure;
    const mark = `Likely flaky / pre-existing: ${slackCiFlakyReason(flaky)}. Don't blame this PR.`;
    return { ...failure, summary: [mark, failure.summary?.trim()].filter(Boolean).join("\n") };
  });
  const text = formatCiFailures(
    { headSha: opts.headSha ?? "", failures, pending: [] },
    { heading: false },
  ).trim();
  const perJob = opts.maxLogChars ?? SLACK_REVIEW_CI_FAILURES_DEFAULT.maxLogChars;
  return [
    SLACK_REVIEW_CI_FAILURES_INSTRUCTION,
    wrapUntrusted({
      kind: "pr-text",
      source: "ci-failures",
      text,
      maxBytes: rows.length * (perJob + 1_500),
    }),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Run record and Slack line

export interface SlackReviewCiFailureRow {
  name: string;
  status: PullCheck["status"];
  /** One line: failing tests, the first telling error line, or why there is no log. */
  cause: string;
  flaky?: SlackCiFlakyKind;
  url?: string;
}

/** What `ciFailures` did on one review. */
export interface SlackReviewCiFailuresRecord {
  checks: SlackReviewCiFailureRow[];
  /** Failing checks beyond `maxJobs`, not read. */
  skipped?: number;
}

export function slackCiFailureRow(read: SlackCiFailureRead): SlackReviewCiFailureRow {
  const { failure, flaky } = read;
  return {
    name: failure.name,
    status: failure.status,
    cause: slackCiFailureCause(failure),
    ...(flaky ? { flaky } : {}),
    ...(failure.url ? { url: failure.url } : {}),
  };
}

function slackSafe(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/`/g, "'");
}

/**
 * Lines for the final Slack reply, one per check read:
 *
 *     🔴 CI: `unit` failed — failing test: src/cart.test.ts > applies discount (see #2)
 *     🔴 CI: `e2e` failed — likely flaky / pre-existing (passed on a re-run) — Timeout waiting for…
 *
 * `findings` ties a check to the finding that names it. Empty without a record.
 */
export function formatSlackCiFailureLines(
  record: SlackReviewCiFailuresRecord | undefined,
  findings: Array<{ id?: number; body: string }> = [],
): string {
  if (!record?.checks.length) return "";
  const lines = record.checks.map((row) => {
    const verb = row.status === "cancelled" ? "was cancelled" : "failed";
    const named = findings.find(
      (f) => f.id !== undefined && f.body.toLowerCase().includes(row.name.toLowerCase()),
    );
    const see = named ? ` (see #${named.id})` : "";
    const flaky = row.flaky
      ? ` — likely flaky / pre-existing (${row.flaky === "rerun" ? "passed on a re-run" : "fails on the base branch too"})`
      : "";
    return `🔴 CI: \`${slackSafe(row.name)}\` ${verb}${flaky} — ${slackSafe(row.cause)}${see}`;
  });
  if (record.skipped) {
    lines.push(`_…and ${record.skipped} more failing check${record.skipped === 1 ? "" : "s"}_`);
  }
  return lines.join("\n");
}

/** Trace note: `CI failures: read unit, e2e (likely flaky); 1 more not read`. */
export function formatSlackCiFailuresNote(record: SlackReviewCiFailuresRecord): string {
  const names = record.checks
    .map((row) => `${row.name}${row.flaky ? " (likely flaky)" : ""}`)
    .join(", ");
  return `CI failures: read ${names || "nothing"}${record.skipped ? `; ${record.skipped} more not read` : ""}`;
}
