/**
 * Slack PR reviewer shadow mode: after a live review, the same PR at the same head is reviewed
 * again as a dry run with each of the reviewer's `shadows` (another prompt, model, floor, …).
 * Nothing is posted. One record per live review keeps the live findings and each shadow's, and
 * collects what happened afterwards:
 *
 * - outcomes of the live findings: dismissals by reason, findings a follow-up found fixed, and
 *   per-finding 👍 / 👎, each with its path and line;
 * - inline review comments people left on the PR after the review (read later from the forge).
 *
 * Both sides are scored against the same events: a finding counts as a false positive, fixed or
 * voted when a false-positive dismissal, a resolution or a vote sits on the same path within
 * `tolerance` lines (the benchmark's `slackBenchmarkMatches`), and a human comment counts as
 * matched (a recall proxy) when some finding sits within `tolerance` of it. The live side's
 * events are on its own findings, so a shadow finding gets a dismissal only where it raised the
 * same point the live review raised and someone dismissed.
 */
import {
  slackBenchmarkMatches,
  SLACK_BENCHMARK_DEFAULT_TOLERANCE,
} from "./slackReviewBenchmark.js";
import type {
  SlackDismissReason,
  SlackReviewCategory,
  SlackReviewConfidence,
  SlackReviewerShadow,
  SlackReviewSeverity,
} from "./slackReviewer.js";

/** Records kept per reviewer, newest last. */
export const SLACK_SHADOW_RECORDS_MAX = 150;
/** Records older than this are dropped. */
export const SLACK_SHADOW_KEEP_DAYS = 31;
export const SLACK_SHADOW_FINDINGS_MAX = 20;
export const SLACK_SHADOW_BODY_MAX = 140;
export const SLACK_SHADOW_COMMENTS_MAX = 40;
export const SLACK_SHADOW_OUTCOMES_MAX = 40;
/** Windows the summary covers. */
export const SLACK_SHADOW_WINDOWS = [7, 30] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SlackShadowFinding {
  path: string;
  line?: number;
  startLine?: number;
  severity: SlackReviewSeverity;
  category?: SlackReviewCategory;
  confidence?: SlackReviewConfidence;
  /** Clipped to `SLACK_SHADOW_BODY_MAX`. */
  body: string;
}

/** An inline review comment a person left after the review. */
export interface SlackShadowComment {
  path: string;
  line?: number;
  author?: string;
  at: string;
}

export type SlackShadowOutcomeKind = SlackDismissReason | "resolved" | "up" | "down";

/** Something that happened to one live finding. */
export interface SlackShadowOutcome {
  kind: SlackShadowOutcomeKind;
  path: string;
  line?: number;
  at: string;
}

/** One side of a record: what a review found and what it cost. */
export interface SlackShadowSide {
  status: "done" | "failed" | "skipped";
  reason?: string;
  findings?: SlackShadowFinding[];
  usd?: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** When it ran (ISO). */
  at?: string;
  traceId?: string;
}

/** One live review and the shadow runs of the same PR at the same head. */
export interface SlackShadowRecord {
  version?: string;
  id: string;
  /** PR key (`slackReviewPullKey`). */
  pr: string;
  /** `owner/repo#n`. */
  label: string;
  url: string;
  headSha: string;
  baseSha?: string;
  /** When the live review finished (ISO). */
  at: string;
  live: SlackShadowSide;
  /** By shadow id. */
  shadows: Record<string, SlackShadowSide>;
  comments?: SlackShadowComment[];
  /** Last time the PR's comments were read for this record. */
  commentsCheckedAt?: string;
  outcomes?: SlackShadowOutcome[];
}

export interface SlackShadowTally {
  /** Records counted. */
  reviews: number;
  findings: number;
  /** Human inline comments made after those reviews. */
  humanComments: number;
  /** Those some finding was within tolerance of. */
  matchedHuman: number;
  /** matchedHuman ÷ humanComments; undefined without comments. */
  recall?: number;
  /** Findings on a false-positive dismissal. */
  falsePositives: number;
  /** Findings on a finding a follow-up found fixed. */
  fixed: number;
  up: number;
  down: number;
  /** Estimated USD; undefined when no run had a known price. */
  usd?: number;
}

/** One shadow against the live reviews it shadowed, over the same records. */
export interface SlackShadowComparison {
  shadowId: string;
  name: string;
  /** Shadow runs that ran to the end in the window; only these records are compared. */
  ran: number;
  failed: number;
  skipped: number;
  live: SlackShadowTally;
  shadow: SlackShadowTally;
}

export interface SlackShadowWindowSummary {
  days: number;
  /** First moment in the window (ISO). */
  since: string;
  /** Every live review with a record in the window. */
  live: SlackShadowTally;
  shadows: SlackShadowComparison[];
}

/** `GET /api/slack/reviewers/:id/shadows`. */
export interface SlackShadowsResponse {
  shadows: SlackReviewerShadow[];
  windows: SlackShadowWindowSummary[];
  /** Newest first, at most 20, without findings. */
  recent: Array<
    Pick<SlackShadowRecord, "id" | "label" | "url" | "headSha" | "at"> & {
      live: { findings: number; usd?: number };
      shadows: Record<
        string,
        { status: SlackShadowSide["status"]; reason?: string; findings: number; usd?: number }
      >;
    }
  >;
  /** Shadow runs waiting for a free slot. */
  pending: Array<{ shadowId: string; pr: string; since: string }>;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A finding as a record keeps it. */
export function slackShadowFinding(row: {
  path: string;
  line?: number;
  startLine?: number;
  severity: SlackReviewSeverity;
  category?: SlackReviewCategory;
  confidence?: SlackReviewConfidence;
  body?: string;
}): SlackShadowFinding {
  return {
    path: row.path,
    ...(row.line && row.line > 0 ? { line: row.line } : {}),
    ...(row.startLine && row.line && row.startLine > 0 && row.startLine < row.line
      ? { startLine: row.startLine }
      : {}),
    severity: row.severity,
    ...(row.category ? { category: row.category } : {}),
    ...(row.confidence ? { confidence: row.confidence } : {}),
    body: clip(row.body ?? "", SLACK_SHADOW_BODY_MAX),
  };
}

export function slackShadowFindings(
  rows: ReadonlyArray<Parameters<typeof slackShadowFinding>[0]> | undefined,
): SlackShadowFinding[] {
  return (rows ?? []).slice(0, SLACK_SHADOW_FINDINGS_MAX).map(slackShadowFinding);
}

/** Drop records older than `SLACK_SHADOW_KEEP_DAYS` and keep the newest `SLACK_SHADOW_RECORDS_MAX`. */
export function pruneSlackShadowRecords(
  records: readonly SlackShadowRecord[] | undefined,
  now: number,
): SlackShadowRecord[] {
  const cutoff = now - SLACK_SHADOW_KEEP_DAYS * DAY_MS;
  return (records ?? [])
    .filter((row) => row && typeof row.at === "string" && Date.parse(row.at) >= cutoff)
    .slice(-SLACK_SHADOW_RECORDS_MAX);
}

/**
 * Add an outcome of one live finding to the newest record of its PR (the review whose findings
 * the dismissal, resolution or vote refers to). Returns whether a record took it.
 */
export function noteSlackShadowOutcome(
  records: SlackShadowRecord[] | undefined,
  prKey: string,
  finding: { path: string; line?: number },
  kind: SlackShadowOutcomeKind,
  at: string,
): boolean {
  const record = [...(records ?? [])].reverse().find((row) => row.pr === prKey);
  if (!record) return false;
  const outcomes = (record.outcomes ??= []);
  outcomes.push({
    kind,
    path: finding.path,
    ...(finding.line && finding.line > 0 ? { line: finding.line } : {}),
    at,
  });
  record.outcomes = outcomes.slice(-SLACK_SHADOW_OUTCOMES_MAX);
  return true;
}

/** Take back the newest outcome of `kind` on that finding (a changed per-finding vote). */
export function dropSlackShadowOutcome(
  records: SlackShadowRecord[] | undefined,
  prKey: string,
  finding: { path: string; line?: number },
  kind: SlackShadowOutcomeKind,
): boolean {
  const record = [...(records ?? [])].reverse().find((row) => row.pr === prKey);
  const outcomes = record?.outcomes ?? [];
  const line = finding.line && finding.line > 0 ? finding.line : undefined;
  for (let i = outcomes.length - 1; i >= 0; i--) {
    const row = outcomes[i]!;
    if (row.kind === kind && row.path === finding.path && row.line === line) {
      outcomes.splice(i, 1);
      return true;
    }
  }
  return false;
}

/** Records of a PR, oldest first, with the next record's time (comments after it belong to it). */
export function slackShadowCommentWindow(
  records: readonly SlackShadowRecord[],
  record: SlackShadowRecord,
): { from: number; to?: number } {
  const later = records
    .filter((row) => row.pr === record.pr && Date.parse(row.at) > Date.parse(record.at))
    .map((row) => Date.parse(row.at))
    .sort((a, b) => a - b);
  return { from: Date.parse(record.at), ...(later.length ? { to: later[0] } : {}) };
}

function emptyTally(): SlackShadowTally {
  return {
    reviews: 0,
    findings: 0,
    humanComments: 0,
    matchedHuman: 0,
    falsePositives: 0,
    fixed: 0,
    up: 0,
    down: 0,
  };
}

/** Add one side of one record to a tally. */
function addSide(
  tally: SlackShadowTally,
  record: SlackShadowRecord,
  side: SlackShadowSide,
  tolerance: number,
): void {
  const findings = side.findings ?? [];
  const comments = record.comments ?? [];
  const outcomes = record.outcomes ?? [];
  tally.reviews += 1;
  tally.findings += findings.length;
  tally.humanComments += comments.length;
  tally.matchedHuman += comments.filter((comment) =>
    findings.some((finding) => slackBenchmarkMatches(comment, finding, tolerance)),
  ).length;
  const hits = (kind: SlackShadowOutcomeKind) =>
    findings.filter((finding) =>
      outcomes.some(
        (event) => event.kind === kind && slackBenchmarkMatches(event, finding, tolerance),
      ),
    ).length;
  tally.falsePositives += hits("false-positive");
  tally.fixed += hits("resolved");
  tally.up += hits("up");
  tally.down += hits("down");
  if (typeof side.usd === "number") tally.usd = (tally.usd ?? 0) + side.usd;
}

function finish(tally: SlackShadowTally): SlackShadowTally {
  if (tally.humanComments > 0) tally.recall = tally.matchedHuman / tally.humanComments;
  if (tally.usd !== undefined) tally.usd = Math.round(tally.usd * 1e6) / 1e6;
  return tally;
}

/** Live against each shadow over the records of the last `days` days. */
export function summarizeSlackShadows(
  records: readonly SlackShadowRecord[] | undefined,
  shadows: readonly SlackReviewerShadow[],
  opts: { days: number; now: number; tolerance?: number },
): SlackShadowWindowSummary {
  const tolerance = opts.tolerance ?? SLACK_BENCHMARK_DEFAULT_TOLERANCE;
  const since = opts.now - opts.days * DAY_MS;
  const rows = (records ?? []).filter((row) => Date.parse(row.at) >= since);
  const live = emptyTally();
  for (const row of rows) addSide(live, row, row.live, tolerance);
  const ids = new Set(shadows.map((row) => row.id));
  for (const row of rows) for (const id of Object.keys(row.shadows ?? {})) ids.add(id);
  const comparisons = [...ids].map((shadowId): SlackShadowComparison => {
    const out: SlackShadowComparison = {
      shadowId,
      name: shadows.find((row) => row.id === shadowId)?.name ?? `${shadowId} (removed)`,
      ran: 0,
      failed: 0,
      skipped: 0,
      live: emptyTally(),
      shadow: emptyTally(),
    };
    for (const row of rows) {
      const side = row.shadows?.[shadowId];
      if (!side) continue;
      if (side.status === "failed") out.failed += 1;
      else if (side.status === "skipped") out.skipped += 1;
      else {
        out.ran += 1;
        addSide(out.live, row, row.live, tolerance);
        addSide(out.shadow, row, side, tolerance);
      }
    }
    finish(out.live);
    finish(out.shadow);
    return out;
  });
  return {
    days: opts.days,
    since: new Date(since).toISOString(),
    live: finish(live),
    shadows: comparisons,
  };
}

/** The recent records as the HTTP response lists them: counts, no findings. */
export function slackShadowRecentRows(
  records: readonly SlackShadowRecord[] | undefined,
  max = 20,
): SlackShadowsResponse["recent"] {
  return [...(records ?? [])]
    .reverse()
    .slice(0, max)
    .map((row) => ({
      id: row.id,
      label: row.label,
      url: row.url,
      headSha: row.headSha,
      at: row.at,
      live: {
        findings: row.live.findings?.length ?? 0,
        ...(row.live.usd !== undefined ? { usd: row.live.usd } : {}),
      },
      shadows: Object.fromEntries(
        Object.entries(row.shadows ?? {}).map(([id, side]) => [
          id,
          {
            status: side.status,
            ...(side.reason ? { reason: side.reason } : {}),
            findings: side.findings?.length ?? 0,
            ...(side.usd !== undefined ? { usd: side.usd } : {}),
          },
        ]),
      ),
    }));
}

/** A shadow's estimated spend on the UTC day of `now`, from the records' run times. */
export function slackShadowSpentToday(
  records: readonly SlackShadowRecord[] | undefined,
  shadowId: string,
  now: number,
): number {
  const day = new Date(now).toISOString().slice(0, 10);
  let sum = 0;
  for (const row of records ?? []) {
    const side = row.shadows?.[shadowId];
    if (side?.at?.slice(0, 10) === day && typeof side.usd === "number") sum += side.usd;
  }
  return sum;
}
