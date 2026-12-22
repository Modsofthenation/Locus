/**
 * Review results: parsing the model's JSON and settling it (severity floor, confidence, cap,
 * inline vs general). Re-exported from `./slackReviewer.ts`.
 */
import { parseSlackReviewTriage, type SlackReviewTriage } from "./slackReviewTriage.js";
import { parseSlackReleaseNote } from "./slackReviewReleaseNote.js";
import {
  oneOf,
  SLACK_REVIEW_CONFIDENCES,
  SLACK_REVIEW_SEVERITIES,
  slackReviewCategory,
  type SlackReviewCategory,
  type SlackReviewConfidence,
  type SlackReviewer,
  type SlackReviewSeverity,
  type SlackReviewVerdict,
  str,
} from "./slackReviewerConfig.js";
import type { CompactDiff } from "./slackReviewDiff.js";
import {
  matchesDismissedFinding,
  type SlackFindingAnchor,
  type SlackPriorFinding,
} from "./slackReviewPrompt.js";

// ---------------------------------------------------------------------------------------------
// Result

export interface SlackReviewComment {
  /** Server-assigned attribution for the accuracy ledger, never parsed from model output. */
  attribution?: string[];
  path: string;
  /** New-file line, or the last line of a range. 0 = no line. Dismissals and anchors key on it. */
  line: number;
  /**
   * First line of a multi-line finding (`start_line` in the reply), below `line`. Kept only on
   * inline findings whose whole range the diff shows; posted as a multi-line comment where the
   * forge has one.
   */
  startLine?: number;
  severity: SlackReviewSeverity;
  /** How sure the model was. Missing on findings saved before it existed: read as `medium`. */
  confidence?: SlackReviewConfidence;
  category?: SlackReviewCategory;
  body: string;
  /**
   * Replacement text for the commented line (or `startLine`..`line`), shown as a one-click
   * suggestion on inline comments.
   */
  suggestion?: string;
  /** 1-based number in this review, as the Slack reply and the PR review show it ("#2"). */
  id?: number;
  /** With specialist passes: the passes that raised it (`main`, `security`, …). */
  passes?: string[];
  /**
   * Raised by a check that runs without a model, not by the model: `secret-scan` (always kept,
   * whatever the floor, filters or comment cap), `dependency-check`, `docs-drift` or `coverage`
   * (changed lines the CI coverage report says no test runs). None goes to the double-check.
   */
  source?: SlackReviewFindingSource;
  /** `proveFindings`: what running a test in the sandbox showed. */
  proof?: SlackFindingProof;
}

/** How `proveFindings` came out for one finding. */
export type SlackFindingProofStatus = "reproduced" | "not_reproduced" | "inconclusive";

/** A test the prover ran, and (for one it wrote) its text. */
export interface SlackFindingProofTest {
  /** Path in the repo, relative to its root. */
  path: string;
  /** Command run in the sandbox, from `cwd` when set. */
  command: string;
  cwd?: string;
  /** The test file it wrote. Missing for an existing test. */
  content?: string;
  /** The tail of the failing run's output. */
  output?: string;
}

export interface SlackFindingProof {
  status: SlackFindingProofStatus;
  /** One line: why it is (not) reproduced, or why it couldn't tell. */
  reason?: string;
  test?: SlackFindingProofTest;
}

export const SLACK_REVIEW_FINDING_SOURCES = [
  "secret-scan",
  "dependency-check",
  "visual-check",
  "docs-drift",
  "coverage",
] as const;
export type SlackReviewFindingSource = (typeof SLACK_REVIEW_FINDING_SOURCES)[number];

/** A finding no floor, filter or comment cap drops (a human dismissal still does). */
export function slackFindingPinned(row: Pick<SlackReviewComment, "source">): boolean {
  return row.source === "secret-scan";
}

/**
 * Add the findings of model-free checks to the model's, dropping the model's own security
 * findings within a line of one (the same problem, said twice).
 */
export function mergeSlackForcedFindings(
  comments: SlackReviewComment[],
  forced: SlackReviewComment[],
): SlackReviewComment[] {
  if (!forced.length) return comments;
  const dup = (row: SlackReviewComment) =>
    row.category === "security" &&
    forced.some((hit) => hit.path === row.path && Math.abs(hit.line - row.line) <= 1);
  return [...forced, ...comments.filter((row) => !dup(row))];
}

export interface SlackReviewResult {
  verdict: SlackReviewVerdict;
  summary: string;
  comments: SlackReviewComment[];
  /** Follow-up reviews only: status of each earlier finding, by its 1-based id. */
  previous?: Array<{ id: number; resolved: boolean }>;
  /** Risk, walkthrough and test plan (`triage`), when the reply has them. */
  triage?: SlackReviewTriage;
  /** One user-facing changelog line (`releaseNotes`); absent when the model said "none". */
  releaseNote?: string;
}

/** The balanced `{…}` that starts at `start` (strings and escapes respected), or undefined. */
function balancedObjectAt(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/**
 * The first JSON object in a model reply. Prose before it can hold braces of its own (a quoted
 * `function () {`, a `{placeholder}`), so each `{` is tried in turn and the first balanced object
 * that parses wins; when none parses, the first balanced one (so the caller can say it was not
 * valid JSON). Undefined when there is no balanced object at all.
 */
export function firstJsonObject(text: string): string | undefined {
  let fallback: string | undefined;
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    const candidate = balancedObjectAt(text, start);
    if (candidate === undefined) continue;
    fallback ??= candidate;
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) return candidate;
    } catch {
      // Not this one: try the next brace.
    }
  }
  return fallback;
}

const SUGGESTION_MAX = 2_000;

/** A model's suggestion without code fences or a trailing newline. Empty string = delete the line. */
function cleanSuggestion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let text = value.replace(/\r\n/g, "\n");
  const fenced = /^\s*```[\w:+-]*\n([\s\S]*?)\n?```\s*$/.exec(text);
  if (fenced) text = fenced[1]!;
  text = text.replace(/\n+$/, "");
  // A suggestion that itself holds a fence would break out of the block it is shown in.
  if (text.includes("```") || text.length > SUGGESTION_MAX) return undefined;
  return text.trim() ? text : undefined;
}

/** Parse the model's JSON reply. Throws when there is no usable object. */
export function parseSlackReviewResult(text: string): SlackReviewResult {
  const json = firstJsonObject(text);
  if (!json) throw new Error("Reviewer reply had no JSON object");
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("Reviewer reply was not valid JSON");
  }
  const value = raw as Record<string, unknown>;
  const comments: SlackReviewComment[] = [];
  if (Array.isArray(value.comments)) {
    for (const row of value.comments) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const path = str(item.path).trim();
      const body = str(item.body).trim();
      const line = Number(item.line);
      if (!path || !body) continue;
      const suggestion = cleanSuggestion(item.suggestion);
      const at = Number.isInteger(line) && line > 0 ? line : 0;
      const start = Number(item.start_line ?? item.startLine);
      const category = slackReviewCategory(item.category);
      comments.push({
        path,
        line: at,
        // A range needs a line to end on and must start above it; anything else is one line.
        ...(at && Number.isInteger(start) && start > 0 && start < at ? { startLine: start } : {}),
        severity: oneOf(item.severity, SLACK_REVIEW_SEVERITIES, "minor"),
        confidence: oneOf(
          typeof item.confidence === "string" ? item.confidence.trim().toLowerCase() : undefined,
          SLACK_REVIEW_CONFIDENCES,
          "medium",
        ),
        ...(category ? { category } : {}),
        body: body.slice(0, 2_000),
        ...(suggestion !== undefined ? { suggestion } : {}),
      });
    }
  }
  const verdict = oneOf<SlackReviewVerdict>(
    value.verdict,
    ["approve", "comment", "request_changes"],
    "comment",
  );
  const previous: Array<{ id: number; resolved: boolean }> = [];
  if (Array.isArray(value.previous)) {
    const seen = new Set<number>();
    for (const row of value.previous) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const id = Number(item.id);
      const status = str(item.status).trim().toLowerCase();
      if (!Number.isInteger(id) || id < 1 || seen.has(id)) continue;
      if (status !== "resolved" && status !== "open") continue;
      seen.add(id);
      previous.push({ id, resolved: status === "resolved" });
    }
  }
  const triage = parseSlackReviewTriage(value);
  const releaseNote = parseSlackReleaseNote(value);
  return {
    verdict,
    summary: str(value.summary).trim().slice(0, 600),
    comments,
    ...(previous.length ? { previous } : {}),
    ...(triage ? { triage } : {}),
    ...(releaseNote ? { releaseNote } : {}),
  };
}

const SEVERITY_RANK: Record<SlackReviewSeverity, number> = {
  blocker: 0,
  major: 1,
  minor: 2,
  nit: 3,
};

const CONFIDENCE_RANK: Record<SlackReviewConfidence, number> = { high: 0, medium: 1, low: 2 };

/** A finding's confidence rank (high 0 … low 2); findings without one count as medium. */
export function slackConfidenceRank(row: Pick<SlackReviewComment, "confidence">): number {
  return CONFIDENCE_RANK[row.confidence ?? "medium"];
}

/** Most important first: by severity, then by confidence (high, medium, low). */
export function compareSlackFindings(a: SlackReviewComment, b: SlackReviewComment): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    slackConfidenceRank(a) - slackConfidenceRank(b)
  );
}

/** True when every line from `startLine` to `line` is shown in the diff, so a forge can anchor it. */
function rangeShown(row: SlackReviewComment, shown: Set<number> | undefined): boolean {
  if (!row.startLine || !shown) return false;
  for (let n = row.startLine; n <= row.line; n++) if (!shown.has(n)) return false;
  return true;
}

/**
 * Apply the severity floor, `skipCategories` and `minConfidence` (neither drops a blocker), and
 * the comment cap (most severe first, then most sure), split inline-able findings (line shown in
 * the diff) from the rest, and settle the verdict from what survived (a model that says
 * request_changes with only nits gets `comment`). A `startLine` is kept only on an inline
 * finding whose whole range the diff shows.
 */
export function settleSlackReview(
  result: SlackReviewResult,
  diff: Pick<CompactDiff, "commentable">,
  reviewer: Pick<SlackReviewer, "minSeverity" | "maxComments"> &
    Partial<Pick<SlackReviewer, "suggestions" | "minConfidence" | "skipCategories">>,
  opts: {
    dismissed?: SlackPriorFinding[];
    anchorOf?: SlackFindingAnchor;
    /** Floor per finding path (path rules); `reviewer.minSeverity` when absent. */
    minSeverityFor?: (path: string) => SlackReviewSeverity;
  } = {},
): {
  verdict: SlackReviewVerdict;
  /** Every kept finding, numbered, most severe first. */
  findings: SlackReviewComment[];
  inline: SlackReviewComment[];
  general: SlackReviewComment[];
  summary: string;
} {
  const floorOf = (path: string) =>
    SEVERITY_RANK[opts.minSeverityFor?.(path) ?? reviewer.minSeverity];
  const sure = CONFIDENCE_RANK[reviewer.minConfidence ?? "low"];
  const skip = new Set<string>(reviewer.skipCategories ?? []);
  const notDismissed = (row: SlackReviewComment) =>
    !matchesDismissedFinding(row, opts.dismissed, opts.anchorOf);
  // Secret-scan hits skip the floor, filters and cap; only a human dismissal drops them.
  const pinned = result.comments.filter((row) => slackFindingPinned(row)).filter(notDismissed);
  const rest = result.comments
    .filter((row) => !slackFindingPinned(row))
    .filter((row) => SEVERITY_RANK[row.severity] <= floorOf(row.path))
    .filter(
      (row) =>
        row.severity === "blocker" ||
        (slackConfidenceRank(row) <= sure && !(row.category && skip.has(row.category))),
    )
    .filter(notDismissed)
    .sort(compareSlackFindings)
    .slice(0, Math.max(0, reviewer.maxComments - pinned.length));
  const kept = [...pinned, ...rest].sort(compareSlackFindings).map((row, i) => {
    const { suggestion, startLine, ...rest } = row;
    return {
      ...rest,
      id: i + 1,
      // A range only anchors when the forge shows every line of it; else the last line alone.
      ...(startLine && rangeShown(row, diff.commentable.get(row.path)) ? { startLine } : {}),
      ...(suggestion !== undefined && reviewer.suggestions !== false ? { suggestion } : {}),
    };
  });
  const inline: SlackReviewComment[] = [];
  const general: SlackReviewComment[] = [];
  for (const row of kept) {
    if (row.line && diff.commentable.get(row.path)?.has(row.line)) inline.push(row);
    else {
      // A suggestion only applies to a line the forge shows; elsewhere it is just noise.
      const { suggestion: _drop, ...rest } = row;
      general.push(rest);
    }
  }
  const blocking = kept.some((row) => SEVERITY_RANK[row.severity] <= SEVERITY_RANK.major);
  const verdict: SlackReviewVerdict = blocking
    ? "request_changes"
    : kept.length
      ? "comment"
      : "approve";
  return { verdict, findings: kept, inline, general, summary: result.summary };
}
