/**
 * Slack PR reviewer benchmark: replay a fixed set of past PRs through a reviewer's dry run and
 * score what it finds against what humans found.
 *
 * A set is a named list of cases. Each case pins a PR to the base and head commit humans reviewed
 * it at, and lists the expected findings: human inline review comments, "later fix" signals (lines
 * a fix commit pushed after the review changed), "later bug" signals (a revert of the merged PR,
 * or a fix on its base branch that changed lines it added; see `slackReviewBenchmarkBugs.ts`), and
 * findings added by hand.
 *
 * Scoring matches a reviewer finding to an expected finding on the same path when their lines are
 * within `tolerance` lines of each other (ranges count from their nearest ends, so overlapping
 * ranges always match). An expected finding with no line matches any finding in its file.
 * Matching is many-to-many: an expected finding is found when any finding matches it, and a finding
 * is matched when it matches any expected finding.
 *
 * Recall = expected found ÷ expected, over the cases that ran. The precision proxy = matched
 * findings ÷ findings. It is a proxy, not precision: humans don't comment on everything, so an
 * unmatched finding may still be right.
 */
import type { PullComment, PullCommit } from "./repo.js";
import type { TokenUsage } from "./session.js";
import {
  parseSlackReviewer,
  SLACK_REVIEWER_OVERRIDE_KEYS,
  SLACK_REVIEW_SEVERITIES,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "./slackReviewer.js";

export const SLACK_BENCHMARK_MAX_SETS = 10;
export const SLACK_BENCHMARK_MAX_CASES = 50;
/** Runs kept per set, newest first. */
export const SLACK_BENCHMARK_MAX_RUNS = 20;
export const SLACK_BENCHMARK_MAX_EXPECTED = 40;
export const SLACK_BENCHMARK_NOTE_MAX = 1_000;
export const SLACK_BENCHMARK_NAME_MAX = 80;
export const SLACK_BENCHMARK_DEFAULT_TOLERANCE = 5;
export const SLACK_BENCHMARK_MAX_TOLERANCE = 50;
/** Commits after the reviewed head that build-from-history reads, per PR. */
export const SLACK_BENCHMARK_MAX_LATER_COMMITS = 10;
/** "Later fix" expected findings kept per case. */
export const SLACK_BENCHMARK_MAX_LATER_FIXES = 10;
/** PRs build-from-history may ask for at once. */
export const SLACK_BENCHMARK_MAX_BUILD = 20;

export const SLACK_BENCHMARK_SOURCES = [
  "human-comment",
  "later-fix",
  "later-bug",
  "manual",
] as const;
export type SlackBenchmarkSource = (typeof SLACK_BENCHMARK_SOURCES)[number];

/** One thing a good review of the case should flag. */
export interface SlackBenchmarkExpected {
  /** Unique within its case (`e1`, `e2`, …). */
  id: string;
  path: string;
  /** Last (or only) line, in the head commit's file. None = anywhere in the file. */
  line?: number;
  /** First line of a range ending at `line`. */
  startLine?: number;
  note: string;
  source: SlackBenchmarkSource;
  /** Who wrote the human comment. */
  author?: string;
  /**
   * A human comment whose lines a later commit changed, or the base-branch commit that reverted
   * or fixed a `later-bug`: that commit's short SHA.
   */
  fixedBy?: string;
}

/** One PR, pinned to the commits humans reviewed. */
export interface SlackBenchmarkCase {
  id: string;
  url: string;
  /** `owner/repo#n`. */
  pr: string;
  title?: string;
  /** Diff base: the commit the PR branched from. */
  baseSha: string;
  /** The head humans reviewed; the dry run reviews this commit. */
  headSha: string;
  expected: SlackBenchmarkExpected[];
}

export interface SlackBenchmarkSet {
  id: string;
  reviewerId: string;
  name: string;
  /** `owner/repo` it was built from, when built from history. */
  repo?: string;
  createdAt: string;
  updatedAt: string;
  cases: SlackBenchmarkCase[];
}

/** Reviewer settings a run may change without saving them, to A/B a prompt or model. */
export const SLACK_BENCHMARK_OVERRIDE_KEYS = SLACK_REVIEWER_OVERRIDE_KEYS;
export type SlackBenchmarkOverrideKey = (typeof SLACK_BENCHMARK_OVERRIDE_KEYS)[number];
export type SlackBenchmarkOverride = Partial<Pick<SlackReviewer, SlackBenchmarkOverrideKey>>;

/** A finding as scoring reads it. `startLine` and `category` are optional on any finding. */
export interface SlackBenchmarkFinding {
  path: string;
  line?: number;
  startLine?: number;
  severity?: string;
  body?: string;
  category?: string;
}

export type SlackBenchmarkCaseStatus = "queued" | "running" | "done" | "failed" | "skipped";

export interface SlackBenchmarkCaseResult {
  baseSha?: string;
  caseId: string;
  pr: string;
  url: string;
  headSha: string;
  /** The case's expected findings when the run started, so later edits don't rescore it. */
  expected: SlackBenchmarkExpected[];
  status: SlackBenchmarkCaseStatus;
  reason?: string;
  findings?: SlackBenchmarkFinding[];
  summary?: string;
  model?: string;
  usage?: TokenUsage;
  usd?: number;
  elapsedMs?: number;
  traceId?: string;
}

/**
 * `done`: every case ran (some may have failed). `cancelled`: stopped on request. `stopped`: a
 * daily budget cap or the run's `maxUsd` was reached. `failed`: the run couldn't go on (restart).
 */
export type SlackBenchmarkRunStatus = "running" | "done" | "cancelled" | "stopped" | "failed";

export interface SlackBenchmarkRun {
  id: string;
  setId: string;
  reviewerId: string;
  setName: string;
  status: SlackBenchmarkRunStatus;
  reason?: string;
  label?: string;
  startedAt: string;
  finishedAt?: string;
  override?: SlackBenchmarkOverride;
  /** Line distance at which a finding matches an expected one. */
  tolerance: number;
  /** Stop starting cases once the run's estimated spend reaches this. */
  maxUsd?: number;
  cases: SlackBenchmarkCaseResult[];
}

/** A run with its score, as the HTTP API returns it. */
export type SlackBenchmarkRunWithScore = SlackBenchmarkRun & { score: SlackBenchmarkScore };

export interface SlackBenchmarkTally {
  findings: number;
  matched: number;
  /** matched ÷ findings; undefined with no findings. */
  precisionProxy?: number;
}

export interface SlackBenchmarkRecallTally {
  expected: number;
  found: number;
  recall?: number;
}

export interface SlackBenchmarkCaseScore {
  caseId: string;
  pr: string;
  status: SlackBenchmarkCaseStatus;
  expected: number;
  /** Ids of expected findings some finding matched. */
  found: string[];
  missed: string[];
  findings: number;
  matched: number;
}

export interface SlackBenchmarkScore {
  cases: number;
  /** Cases that ran to the end; only these are scored. */
  ran: number;
  failed: number;
  /** Queued, running, or skipped (cancelled or out of budget). */
  notRun: number;
  expected: number;
  found: number;
  recall?: number;
  findings: number;
  matchedFindings: number;
  /** matched findings ÷ findings. A proxy: an unmatched finding may still be right. */
  precisionProxy?: number;
  bySeverity: Partial<Record<SlackReviewSeverity, SlackBenchmarkTally>>;
  /** Only findings that carry a `category`. Empty when none do. */
  byCategory: Record<string, SlackBenchmarkTally>;
  bySource: Partial<Record<SlackBenchmarkSource, SlackBenchmarkRecallTally>>;
  /** Recall over `later-bug` expected findings only ("missed bugs"); undefined without any. */
  bugRecall?: number;
  inputTokens: number;
  outputTokens: number;
  /** Estimated USD over cases with a known price; undefined when none had one. */
  usd?: number;
  /** Time spent reviewing, summed over cases. */
  reviewMs: number;
  /** Start to finish of the whole run, once it finished. */
  wallMs?: number;
  perCase: SlackBenchmarkCaseScore[];
}

// ---------------------------------------------------------------------------------------------
// Matching and scoring

export function normalizeSlackBenchmarkPath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.?\/+/, "");
}

function span(row: { line?: number; startLine?: number }): [number, number] | undefined {
  const line = row.line;
  if (typeof line !== "number" || !Number.isFinite(line) || line < 1) return undefined;
  const start =
    typeof row.startLine === "number" && row.startLine >= 1 && row.startLine <= line
      ? row.startLine
      : line;
  return [start, line];
}

/**
 * Same path, and lines within `tolerance` of each other: the gap between two ranges is measured
 * between their nearest ends, so overlapping ranges match at any tolerance. Either side without a
 * line matches on the path alone.
 */
export function slackBenchmarkMatches(
  expected: Pick<SlackBenchmarkExpected, "path" | "line" | "startLine">,
  finding: Pick<SlackBenchmarkFinding, "path" | "line" | "startLine">,
  tolerance = SLACK_BENCHMARK_DEFAULT_TOLERANCE,
): boolean {
  if (normalizeSlackBenchmarkPath(expected.path) !== normalizeSlackBenchmarkPath(finding.path)) {
    return false;
  }
  const a = span(expected);
  const b = span(finding);
  if (!a || !b) return true;
  const gap = Math.max(0, Math.max(a[0], b[0]) - Math.min(a[1], b[1]));
  return gap <= Math.max(0, tolerance);
}

export interface SlackBenchmarkCaseMatch {
  /** Expected ids that some finding matched. */
  found: string[];
  missed: string[];
  /** Indexes into `findings` that matched some expected finding. */
  matchedFindings: number[];
  unmatchedFindings: number[];
}

export function matchSlackBenchmarkCase(
  expected: readonly SlackBenchmarkExpected[],
  findings: readonly SlackBenchmarkFinding[],
  tolerance = SLACK_BENCHMARK_DEFAULT_TOLERANCE,
): SlackBenchmarkCaseMatch {
  const found: string[] = [];
  const missed: string[] = [];
  for (const row of expected) {
    if (findings.some((finding) => slackBenchmarkMatches(row, finding, tolerance)))
      found.push(row.id);
    else missed.push(row.id);
  }
  const matchedFindings: number[] = [];
  const unmatchedFindings: number[] = [];
  findings.forEach((finding, index) => {
    if (expected.some((row) => slackBenchmarkMatches(row, finding, tolerance)))
      matchedFindings.push(index);
    else unmatchedFindings.push(index);
  });
  return { found, missed, matchedFindings, unmatchedFindings };
}

function ratio(part: number, whole: number): number | undefined {
  return whole > 0 ? part / whole : undefined;
}

function tally(map: Record<string, SlackBenchmarkTally>, key: string, matched: boolean): void {
  const row = (map[key] ??= { findings: 0, matched: 0 });
  row.findings += 1;
  if (matched) row.matched += 1;
}

function finishTallies<T extends string>(
  map: Partial<Record<T, SlackBenchmarkTally>>,
): Partial<Record<T, SlackBenchmarkTally>> {
  for (const row of Object.values(map) as SlackBenchmarkTally[]) {
    const proxy = ratio(row.matched, row.findings);
    if (proxy !== undefined) row.precisionProxy = proxy;
  }
  return map;
}

/** Score one run from its own case results (and their expected snapshots). */
export function scoreSlackBenchmarkRun(
  run: Pick<SlackBenchmarkRun, "cases" | "tolerance"> &
    Partial<Pick<SlackBenchmarkRun, "startedAt" | "finishedAt">>,
): SlackBenchmarkScore {
  const tolerance = run.tolerance ?? SLACK_BENCHMARK_DEFAULT_TOLERANCE;
  const score: SlackBenchmarkScore = {
    cases: run.cases.length,
    ran: 0,
    failed: 0,
    notRun: 0,
    expected: 0,
    found: 0,
    findings: 0,
    matchedFindings: 0,
    bySeverity: {},
    byCategory: {},
    bySource: {},
    inputTokens: 0,
    outputTokens: 0,
    reviewMs: 0,
    perCase: [],
  };
  let usd: number | undefined;
  for (const row of run.cases) {
    score.inputTokens += row.usage?.inputTokens ?? 0;
    score.outputTokens += row.usage?.outputTokens ?? 0;
    score.reviewMs += row.elapsedMs ?? 0;
    if (typeof row.usd === "number") usd = (usd ?? 0) + row.usd;
    if (row.status !== "done") {
      if (row.status === "failed") score.failed += 1;
      else score.notRun += 1;
      score.perCase.push({
        caseId: row.caseId,
        pr: row.pr,
        status: row.status,
        expected: row.expected.length,
        found: [],
        missed: [],
        findings: 0,
        matched: 0,
      });
      continue;
    }
    score.ran += 1;
    const findings = row.findings ?? [];
    const match = matchSlackBenchmarkCase(row.expected, findings, tolerance);
    score.expected += row.expected.length;
    score.found += match.found.length;
    score.findings += findings.length;
    score.matchedFindings += match.matchedFindings.length;
    const matched = new Set(match.matchedFindings);
    findings.forEach((finding, index) => {
      const hit = matched.has(index);
      const severity = (SLACK_REVIEW_SEVERITIES as readonly string[]).includes(
        finding.severity ?? "",
      )
        ? (finding.severity as SlackReviewSeverity)
        : undefined;
      if (severity) tally(score.bySeverity as Record<string, SlackBenchmarkTally>, severity, hit);
      if (typeof finding.category === "string" && finding.category.trim()) {
        tally(score.byCategory, finding.category.trim(), hit);
      }
    });
    const foundIds = new Set(match.found);
    for (const expected of row.expected) {
      const source = (score.bySource[expected.source] ??= { expected: 0, found: 0 });
      source.expected += 1;
      if (foundIds.has(expected.id)) source.found += 1;
    }
    score.perCase.push({
      caseId: row.caseId,
      pr: row.pr,
      status: row.status,
      expected: row.expected.length,
      found: match.found,
      missed: match.missed,
      findings: findings.length,
      matched: match.matchedFindings.length,
    });
  }
  const recall = ratio(score.found, score.expected);
  if (recall !== undefined) score.recall = recall;
  const proxy = ratio(score.matchedFindings, score.findings);
  if (proxy !== undefined) score.precisionProxy = proxy;
  finishTallies(score.bySeverity);
  finishTallies(score.byCategory);
  for (const row of Object.values(score.bySource) as SlackBenchmarkRecallTally[]) {
    const value = ratio(row.found, row.expected);
    if (value !== undefined) row.recall = value;
  }
  const bugs = score.bySource["later-bug"];
  if (bugs?.recall !== undefined) score.bugRecall = bugs.recall;
  if (usd !== undefined) score.usd = usd;
  if (run.startedAt && run.finishedAt) {
    const wall = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
    if (Number.isFinite(wall) && wall >= 0) score.wallMs = wall;
  }
  return score;
}

export interface SlackBenchmarkDelta {
  a?: number;
  b?: number;
  /** b − a, when both are known. */
  delta?: number;
}

export const SLACK_BENCHMARK_COMPARE_METRICS = [
  "recall",
  "bugRecall",
  "precisionProxy",
  "expected",
  "found",
  "findings",
  "matchedFindings",
  "ran",
  "failed",
  "inputTokens",
  "outputTokens",
  "usd",
  "reviewMs",
] as const;
export type SlackBenchmarkCompareMetric = (typeof SLACK_BENCHMARK_COMPARE_METRICS)[number];

export interface SlackBenchmarkCaseDiff {
  caseId: string;
  pr: string;
  statusA?: SlackBenchmarkCaseStatus;
  statusB?: SlackBenchmarkCaseStatus;
  findingsA: number;
  findingsB: number;
  /** Expected findings run B found and run A missed. Only when the case ran in both. */
  newlyFound: SlackBenchmarkExpected[];
  /** Expected findings run A found and run B missed. */
  newlyMissed: SlackBenchmarkExpected[];
}

export interface SlackBenchmarkComparison {
  setId: string;
  a: SlackBenchmarkRunHeader;
  b: SlackBenchmarkRunHeader;
  metrics: Record<SlackBenchmarkCompareMetric, SlackBenchmarkDelta>;
  bySeverity: Partial<
    Record<SlackReviewSeverity, { a?: SlackBenchmarkTally; b?: SlackBenchmarkTally }>
  >;
  cases: SlackBenchmarkCaseDiff[];
}

export type SlackBenchmarkRunHeader = Pick<
  SlackBenchmarkRun,
  "id" | "status" | "startedAt" | "finishedAt" | "label" | "override"
> & { model?: string };

/** The model the run's cases reported, or the most common one when they differ. */
export function slackBenchmarkRunModel(run: Pick<SlackBenchmarkRun, "cases">): string | undefined {
  const counts = new Map<string, number>();
  for (const row of run.cases) {
    if (row.model) counts.set(row.model, (counts.get(row.model) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [model, count] of counts) {
    if (!best || count > (counts.get(best) ?? 0)) best = model;
  }
  return best;
}

export function slackBenchmarkRunHeader(run: SlackBenchmarkRun): SlackBenchmarkRunHeader {
  const model = slackBenchmarkRunModel(run);
  return {
    id: run.id,
    status: run.status,
    startedAt: run.startedAt,
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(run.label ? { label: run.label } : {}),
    ...(run.override ? { override: run.override } : {}),
    ...(model ? { model } : {}),
  };
}

function delta(a: number | undefined, b: number | undefined): SlackBenchmarkDelta {
  return {
    ...(a !== undefined ? { a } : {}),
    ...(b !== undefined ? { b } : {}),
    ...(a !== undefined && b !== undefined ? { delta: b - a } : {}),
  };
}

/** Run B against run A of the same set: each metric's change and what each case gained or lost. */
export function compareSlackBenchmarkRuns(
  a: SlackBenchmarkRun,
  b: SlackBenchmarkRun,
): SlackBenchmarkComparison {
  const scoreA = scoreSlackBenchmarkRun(a);
  const scoreB = scoreSlackBenchmarkRun(b);
  const metrics = Object.fromEntries(
    SLACK_BENCHMARK_COMPARE_METRICS.map((key) => [key, delta(scoreA[key], scoreB[key])]),
  ) as Record<SlackBenchmarkCompareMetric, SlackBenchmarkDelta>;
  const bySeverity: SlackBenchmarkComparison["bySeverity"] = {};
  for (const severity of SLACK_REVIEW_SEVERITIES) {
    const left = scoreA.bySeverity[severity];
    const right = scoreB.bySeverity[severity];
    if (left || right) {
      bySeverity[severity] = { ...(left ? { a: left } : {}), ...(right ? { b: right } : {}) };
    }
  }
  const perA = new Map(scoreA.perCase.map((row) => [row.caseId, row]));
  const perB = new Map(scoreB.perCase.map((row) => [row.caseId, row]));
  const casesA = new Map(a.cases.map((row) => [row.caseId, row]));
  const casesB = new Map(b.cases.map((row) => [row.caseId, row]));
  const ids = [...new Set([...casesA.keys(), ...casesB.keys()])];
  const cases = ids.map((caseId): SlackBenchmarkCaseDiff => {
    const left = perA.get(caseId);
    const right = perB.get(caseId);
    const expected = new Map(
      [...(casesA.get(caseId)?.expected ?? []), ...(casesB.get(caseId)?.expected ?? [])].map(
        (row) => [row.id, row],
      ),
    );
    const both = left?.status === "done" && right?.status === "done";
    const foundA = new Set(left?.found ?? []);
    const foundB = new Set(right?.found ?? []);
    // Only expected findings both runs scored: an id added to the set later isn't a change.
    const shared = both
      ? [...expected.keys()].filter(
          (id) =>
            (foundA.has(id) || left.missed.includes(id)) &&
            (foundB.has(id) || right.missed.includes(id)),
        )
      : [];
    return {
      caseId,
      pr: casesB.get(caseId)?.pr ?? casesA.get(caseId)?.pr ?? caseId,
      ...(left ? { statusA: left.status } : {}),
      ...(right ? { statusB: right.status } : {}),
      findingsA: left?.findings ?? 0,
      findingsB: right?.findings ?? 0,
      newlyFound: shared
        .filter((id) => foundB.has(id) && !foundA.has(id))
        .map((id) => expected.get(id)!),
      newlyMissed: shared
        .filter((id) => foundA.has(id) && !foundB.has(id))
        .map((id) => expected.get(id)!),
    };
  });
  return {
    setId: b.setId,
    a: slackBenchmarkRunHeader(a),
    b: slackBenchmarkRunHeader(b),
    metrics,
    bySeverity,
    cases,
  };
}

// ---------------------------------------------------------------------------------------------
// Override patch

/** Keep only the settings a run may override, or undefined when none are left. */
export function parseSlackBenchmarkOverride(raw: unknown): SlackBenchmarkOverride | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of SLACK_BENCHMARK_OVERRIDE_KEYS) {
    if (value[key] !== undefined && value[key] !== null) out[key] = value[key];
  }
  return Object.keys(out).length ? (out as SlackBenchmarkOverride) : undefined;
}

/**
 * The reviewer with `override` applied, through the same parser as saved settings, so an override
 * is clamped and defaulted the way a saved value would be. The id never changes.
 */
export function applySlackBenchmarkOverride(
  reviewer: SlackReviewer,
  override: SlackBenchmarkOverride | undefined,
): SlackReviewer {
  const patch = parseSlackBenchmarkOverride(override);
  if (!patch) return reviewer;
  const merged: Record<string, unknown> = { ...reviewer, ...patch };
  // An empty provider or model means "the default", as in Settings.
  for (const key of ["providerId", "model", "verifyProviderId", "verifyModel"] as const) {
    if (patch[key] === "") delete merged[key];
  }
  const parsed = parseSlackReviewer(merged);
  return parsed ? { ...parsed, id: reviewer.id } : reviewer;
}

// ---------------------------------------------------------------------------------------------
// Validation of sets and cases from HTTP and disk

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export function isSlackBenchmarkSha(value: unknown): value is string {
  return typeof value === "string" && SHA_RE.test(value.trim());
}

/** Ids of sets, runs and cases: letters, digits, `-` and `_`, as used in file names. */
export function isSlackBenchmarkId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** One expected finding from input, or an error message. */
export function parseSlackBenchmarkExpected(
  raw: unknown,
  id: string,
): SlackBenchmarkExpected | string {
  if (!raw || typeof raw !== "object") return "each expected finding must be an object";
  const value = raw as Record<string, unknown>;
  const path = typeof value.path === "string" ? normalizeSlackBenchmarkPath(value.path) : "";
  if (!path || path.length > 500) return "expected finding needs a path";
  const line = positiveInt(value.line);
  if (value.line !== undefined && value.line !== null && line === undefined)
    return "line must be a positive integer";
  const startLine = positiveInt(value.startLine);
  if (startLine !== undefined && (line === undefined || startLine > line))
    return "startLine must come with a line and not be after it";
  const source = (SLACK_BENCHMARK_SOURCES as readonly string[]).includes(String(value.source))
    ? (value.source as SlackBenchmarkSource)
    : "manual";
  const note = typeof value.note === "string" ? value.note.trim() : "";
  const author = typeof value.author === "string" ? value.author.trim().slice(0, 100) : "";
  const fixedBy = typeof value.fixedBy === "string" ? value.fixedBy.trim().slice(0, 64) : "";
  return {
    id,
    path,
    ...(line !== undefined ? { line } : {}),
    ...(startLine !== undefined && startLine !== line ? { startLine } : {}),
    note: note.slice(0, SLACK_BENCHMARK_NOTE_MAX),
    source,
    ...(author ? { author } : {}),
    ...(fixedBy ? { fixedBy } : {}),
  };
}

/** Expected findings from input, numbered `e1`, `e2`, … in order (ids given in input are kept). */
export function parseSlackBenchmarkExpectedList(raw: unknown): SlackBenchmarkExpected[] | string {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return "expected must be an array";
  if (raw.length > SLACK_BENCHMARK_MAX_EXPECTED)
    return `at most ${SLACK_BENCHMARK_MAX_EXPECTED} expected findings per case`;
  const given = new Set<string>();
  const ids = raw.map((row) => {
    const id = (row as { id?: unknown } | null)?.id;
    if (!isSlackBenchmarkId(id) || given.has(id)) return undefined;
    given.add(id);
    return id;
  });
  const out: SlackBenchmarkExpected[] = [];
  for (const [index, row] of raw.entries()) {
    const id =
      ids[index] ?? nextSlackBenchmarkExpectedId([...out, ...[...given].map((id) => ({ id }))]);
    const parsed = parseSlackBenchmarkExpected(row, id);
    if (typeof parsed === "string") return parsed;
    given.add(parsed.id);
    out.push(parsed);
  }
  return out;
}

/** The next free `eN` id among `rows`. */
export function nextSlackBenchmarkExpectedId(rows: ReadonlyArray<{ id: string }>): string {
  let max = 0;
  for (const row of rows) {
    const match = /^e(\d+)$/.exec(row.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `e${max + 1}`;
}

export function parseSlackBenchmarkName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const name = raw.trim().replace(/\s+/g, " ").slice(0, SLACK_BENCHMARK_NAME_MAX);
  return name || undefined;
}

export function parseSlackBenchmarkTolerance(raw: unknown): number {
  const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(SLACK_BENCHMARK_MAX_TOLERANCE, Math.max(0, Math.round(value)))
    : SLACK_BENCHMARK_DEFAULT_TOLERANCE;
}

// ---------------------------------------------------------------------------------------------
// Build from history

/** Review comments and commits as build-from-history reads them (`commitId`, `parents`: GitHub). */
export type SlackBenchmarkPullComment = PullComment;
export type SlackBenchmarkPullCommit = PullCommit;

const BOT_LOGINS = new Set([
  "github-actions",
  "dependabot",
  "renovate",
  "codecov",
  "sonarcloud",
  "coderabbitai",
  "copilot",
  "gitlab-bot",
]);

/** A login that is a bot (`name[bot]`, `name-bot`, `bot-name`, or a well-known automation). */
export function isSlackBenchmarkBot(login: string | undefined): boolean {
  if (!login) return true;
  const name = login.trim().toLowerCase();
  return (
    !name ||
    name.endsWith("[bot]") ||
    /(^|[-_])bot$/.test(name) ||
    /^bot[-_]/.test(name) ||
    BOT_LOGINS.has(name)
  );
}

/** A finding this reviewer (or any Locus reviewer) posted: "**#2 · major**: …". */
const LOCUS_FINDING_RE = /^\s*\*\*#\d+ · (blocker|major|minor|nit)\*\*/;

/**
 * Commit messages that count as fixing review feedback: "fix", "fixes", "fixed", "address review",
 * "address comments", "review feedback", "per review", "nit"/"nits". Merge commits never count.
 */
export const SLACK_BENCHMARK_FIX_RE =
  /\bfix(e[sd]|ing)?\b|\baddress(e[sd]|ing)?\b[^\n]*\b(review|comments?|feedback)\b|\b(review|pr) (comments?|feedback)\b|\bper review\b|\bnits?\b/i;

export function isSlackBenchmarkFixCommit(
  commit: Pick<SlackBenchmarkPullCommit, "message" | "parents">,
): boolean {
  if ((commit.parents?.length ?? 0) > 1) return false;
  const subject = commit.message.split("\n")[0] ?? "";
  if (/^merge\b/i.test(subject)) return false;
  return SLACK_BENCHMARK_FIX_RE.test(commit.message);
}

/** Line ranges a change touched in the old (pre-change) file, one per hunk of a unified patch. */
export function slackPatchOldRanges(
  patch: string | undefined,
): Array<{ start: number; end: number }> {
  if (!patch) return [];
  const out: Array<{ start: number; end: number }> = [];
  let old = 0;
  let inHunk = false;
  let current: { start: number; end: number } | undefined;
  const flush = () => {
    if (current) out.push(current);
    current = undefined;
  };
  const mark = (line: number) => {
    const at = Math.max(1, line);
    if (!current) current = { start: at, end: at };
    else {
      current.start = Math.min(current.start, at);
      current.end = Math.max(current.end, at);
    }
  };
  for (const text of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(text);
    if (header) {
      flush();
      old = Number(header[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (text.startsWith("-")) {
      mark(old);
      old += 1;
    } else if (text.startsWith("+")) {
      // An added line sits after old line `old - 1`: anchor it there.
      mark(old - 1);
    } else if (text.startsWith("\\")) {
      continue;
    } else {
      old += 1;
    }
  }
  flush();
  return out;
}

export interface SlackBenchmarkLaterCommit {
  sha: string;
  message: string;
  /** Changed ranges in the commit's parent, by path. */
  hunks: Array<{ path: string; start: number; end: number }>;
}

export interface SlackBenchmarkHeadPick {
  headSha: string;
  /** Parent of the PR's first commit, when the forge reports parents. */
  baseSha?: string;
  /** Human inline comments made on `headSha`. */
  comments: SlackBenchmarkPullComment[];
  /** Commits pushed after `headSha`, oldest first, each with the commit before it. */
  later: Array<{ commit: SlackBenchmarkPullCommit; parent: string }>;
}

/**
 * Pick the head a PR was first reviewed at: the commit of the earliest human inline comment
 * (from the forge's commit id, or else the last commit dated at or before the comment). Comments
 * from bots, the PR author, `ignore` logins, and Locus findings don't count. Returns a reason
 * instead when there is no human inline comment or no commit.
 */
export function pickSlackBenchmarkHead(
  pull: {
    author?: string;
    comments: readonly SlackBenchmarkPullComment[];
    commits: readonly SlackBenchmarkPullCommit[];
  },
  ignore: readonly string[] = [],
): SlackBenchmarkHeadPick | string {
  const skip = new Set([...ignore, pull.author].filter(Boolean).map((row) => row!.toLowerCase()));
  const human = pull.comments
    .filter(
      (row) =>
        row.path &&
        row.side !== "LEFT" &&
        !isSlackBenchmarkBot(row.author) &&
        !skip.has(row.author!.toLowerCase()) &&
        !LOCUS_FINDING_RE.test(row.body),
    )
    .sort((x, y) => x.createdAt.localeCompare(y.createdAt));
  const first = human[0];
  if (!first) return "no human inline review comments";
  const commits = pull.commits;
  if (!commits.length && !first.commitId) return "the forge listed no commits";
  const firstAt = Date.parse(first.createdAt);
  let headIndex = first.commitId ? commits.findIndex((row) => row.sha === first.commitId) : -1;
  if (headIndex < 0 && !first.commitId) {
    headIndex = commits.length - 1;
    if (Number.isFinite(firstAt)) {
      const dated = commits.map((row) => Date.parse(row.createdAt ?? ""));
      if (dated.every(Number.isFinite)) {
        const before = dated.map((at, i) => (at <= firstAt ? i : -1)).filter((i) => i >= 0);
        headIndex = before.length ? before.at(-1)! : 0;
      }
    }
  }
  const headSha = first.commitId ?? commits[headIndex]!.sha;
  const next = headIndex >= 0 ? commits[headIndex + 1] : undefined;
  const nextAt = Date.parse(next?.createdAt ?? "");
  const onHead = human.filter((row) =>
    row.commitId
      ? row.commitId === headSha
      : !next || !Number.isFinite(nextAt) || Date.parse(row.createdAt) < nextAt,
  );
  const baseSha = commits[0]?.parents?.[0];
  const later =
    headIndex >= 0
      ? commits
          .slice(headIndex + 1)
          .map((commit, i) => ({ commit, parent: commits[headIndex + i]!.sha }))
      : [];
  return { headSha, ...(baseSha ? { baseSha } : {}), comments: onHead, later };
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Expected findings for a picked head: each human comment (replies on the same line are folded
 * into the first), then "later fix" signals. A later commit's hunk within `tolerance` lines of a
 * human comment marks that comment `fixedBy` instead of adding a finding. A hunk elsewhere adds a
 * `later-fix` finding only when its commit looks like a fix (`isSlackBenchmarkFixCommit`) and its
 * file is one the reviewed diff changed (`reviewedPaths`, when given). Hunk lines are the fix
 * commit parent's, so they drift if other commits landed between the reviewed head and the fix.
 */
export function slackBenchmarkExpectedFromHistory(input: {
  comments: readonly SlackBenchmarkPullComment[];
  later: readonly SlackBenchmarkLaterCommit[];
  reviewedPaths?: ReadonlySet<string>;
  tolerance?: number;
}): SlackBenchmarkExpected[] {
  const tolerance = input.tolerance ?? SLACK_BENCHMARK_DEFAULT_TOLERANCE;
  const out: SlackBenchmarkExpected[] = [];
  for (const row of input.comments) {
    const path = normalizeSlackBenchmarkPath(row.path ?? "");
    if (!path) continue;
    const line = row.originalLine ?? row.line;
    const startLine = row.originalStartLine;
    const same = out.find((old) => old.path === path && old.line === line);
    if (same) {
      same.note = clip(`${same.note}\n${row.author ?? ""}: ${row.body}`, SLACK_BENCHMARK_NOTE_MAX);
      continue;
    }
    if (out.length >= SLACK_BENCHMARK_MAX_EXPECTED) break;
    out.push({
      id: `e${out.length + 1}`,
      path,
      ...(line && line > 0 ? { line } : {}),
      ...(startLine && line && startLine > 0 && startLine < line ? { startLine } : {}),
      note: clip(row.body, SLACK_BENCHMARK_NOTE_MAX),
      source: "human-comment",
      ...(row.author ? { author: row.author } : {}),
    });
  }
  const humans = out.slice();
  let fixes = 0;
  for (const commit of input.later) {
    const fixCommit = isSlackBenchmarkFixCommit(commit);
    const subject = clip(commit.message.split("\n")[0] ?? "", 120);
    for (const hunk of commit.hunks) {
      const path = normalizeSlackBenchmarkPath(hunk.path);
      const range = { path, line: hunk.end, startLine: hunk.start };
      const near = humans.filter((row) => slackBenchmarkMatches(row, range, tolerance));
      if (near.length) {
        for (const row of near) row.fixedBy ??= commit.sha.slice(0, 7);
        continue;
      }
      if (!fixCommit || (input.reviewedPaths && !input.reviewedPaths.has(path))) continue;
      if (fixes >= SLACK_BENCHMARK_MAX_LATER_FIXES || out.length >= SLACK_BENCHMARK_MAX_EXPECTED)
        continue;
      if (out.some((row) => row.source === "later-fix" && slackBenchmarkMatches(row, range, 0)))
        continue;
      fixes += 1;
      out.push({
        id: `e${out.length + 1}`,
        path,
        line: hunk.end,
        ...(hunk.start < hunk.end ? { startLine: hunk.start } : {}),
        note: `Changed later by ${commit.sha.slice(0, 7)}: "${subject}"`,
        source: "later-fix",
      });
    }
  }
  return out;
}

/** A finding from a review run, reduced to what scoring reads (optional fields kept if present). */
export function slackBenchmarkFinding(row: {
  path: string;
  line?: number;
  severity?: string;
  body?: string;
  startLine?: unknown;
  start_line?: unknown;
  category?: unknown;
}): SlackBenchmarkFinding {
  const startRaw = row.startLine ?? row.start_line;
  const startLine = positiveInt(startRaw);
  const category = typeof row.category === "string" ? row.category.trim().slice(0, 60) : "";
  return {
    path: row.path,
    ...(row.line ? { line: row.line } : {}),
    ...(startLine !== undefined && row.line && startLine < row.line ? { startLine } : {}),
    ...(row.severity ? { severity: row.severity } : {}),
    ...(row.body ? { body: row.body } : {}),
    ...(category ? { category } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// HTTP shapes

/** A run in a list: its header, progress, and score without the per-case rows. */
export type SlackBenchmarkRunSummary = SlackBenchmarkRunHeader & {
  setId: string;
  reason?: string;
  tolerance: number;
  maxUsd?: number;
  cases: number;
  /** Cases no longer queued or running. */
  finished: number;
  score: Omit<SlackBenchmarkScore, "perCase">;
};

export function summarizeSlackBenchmarkRun(run: SlackBenchmarkRun): SlackBenchmarkRunSummary {
  const { perCase: _perCase, ...score } = scoreSlackBenchmarkRun(run);
  return {
    ...slackBenchmarkRunHeader(run),
    setId: run.setId,
    ...(run.reason ? { reason: run.reason } : {}),
    tolerance: run.tolerance,
    ...(run.maxUsd !== undefined ? { maxUsd: run.maxUsd } : {}),
    cases: run.cases.length,
    finished: run.cases.filter((row) => row.status !== "queued" && row.status !== "running").length,
    score,
  };
}

export interface SlackBenchmarkSetSummary {
  id: string;
  name: string;
  repo?: string;
  createdAt: string;
  updatedAt: string;
  cases: number;
  expected: number;
  /** Newest run, if any. */
  lastRun?: SlackBenchmarkRunSummary;
}

/** `GET /api/slack/reviewers/:id/benchmarks/:setId`: the set and its runs, newest first. */
export interface SlackBenchmarkSetDetail {
  set: SlackBenchmarkSet;
  runs: SlackBenchmarkRunSummary[];
}

/** `POST /api/slack/reviewers/:id/benchmarks/build`. */
export interface SlackBenchmarkBuildResult {
  set: SlackBenchmarkSet;
  /** Ids of the cases added. */
  added: string[];
  /** PRs looked at and left out, with why. */
  skipped: Array<{ url: string; reason: string }>;
}
