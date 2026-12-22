/**
 * Slack PR reviewer trace: what the model thought and did during one review or thread answer —
 * the prompt it was given, its reasoning, the files it read or searched (with what came back),
 * and the reply it wrote. Settings → Reviewers shows it on each run so a reviewer's verdict can
 * be checked against how it got there.
 *
 * Traces live beside the reviewer state as one JSON file per run, not inside `state.json`, and
 * are capped so a long CLI run can't grow without bound.
 */

/** One step of a trace, in the order it happened. */
export type SlackReviewTraceStep =
  /** The user message the model was given (the system prompt is the reviewer's settings). */
  | { kind: "prompt"; text: string; at: string }
  /** Model reasoning / extended thinking, when the provider streams it. */
  | { kind: "thinking"; text: string; at: string }
  /** Reply text the model wrote. */
  | { kind: "text"; text: string; at: string }
  /** A tool the model called, with its arguments and (once it ran) its output. */
  | {
      kind: "tool";
      id: string;
      tool: string;
      args?: string;
      output?: string;
      /** The call was refused (round or cost budget spent, or not an allowed tool). */
      refused?: boolean;
      at: string;
    }
  /** Something the service did between model calls: a retry, the next part of a split PR. */
  | { kind: "note"; text: string; at: string };

/** A run's trace, as `GET /api/slack/reviewers/traces/:id` returns it. */
export interface SlackReviewTrace {
  id: string;
  reviewerId: string;
  pr: string;
  kind: "review" | "answer";
  /** Provider and model label, once known. */
  model?: string;
  startedAt: string;
  /** Unset while the run is still going. */
  finishedAt?: string;
  steps: SlackReviewTraceStep[];
  /** Steps or text were dropped to stay under the caps. */
  truncated?: boolean;
  /** The run is still in progress; poll again for more steps. */
  live?: boolean;
}

export const SLACK_REVIEW_TRACE_LIMITS = {
  /** Steps kept per trace. Later steps are dropped and `truncated` is set. */
  maxSteps: 400,
  /** Characters kept per prompt, thinking or text step. */
  maxText: 40_000,
  /** Characters kept of a tool call's arguments (as JSON). */
  maxArgs: 2_000,
  /** Characters kept of a tool call's output. */
  maxOutput: 6_000,
  /** Traces of reviews and answers kept on disk; the oldest go first. One per kept run. */
  maxFiles: 1_000,
  /** Traces of benchmark, preview and shadow replays, kept apart so they never push out reviews. */
  maxReplayFiles: 200,
} as const;

/** Trace ids are UUIDs; anything else is refused before it reaches a file path. */
export function isSlackReviewTraceId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

function clip(text: string, max: number): { text: string; clipped: boolean } {
  if (text.length <= max) return { text, clipped: false };
  return { text: `${text.slice(0, max)}…`, clipped: true };
}

/**
 * Append a step to a trace in place. Streamed thinking and text arrive in small chunks: a chunk
 * of the same kind as the last step extends it rather than adding a step. Text is clipped to the
 * limits; returns whether anything was dropped.
 */
export function appendSlackReviewTraceStep(
  trace: Pick<SlackReviewTrace, "steps" | "truncated">,
  step: SlackReviewTraceStep,
): boolean {
  const limits = SLACK_REVIEW_TRACE_LIMITS;
  const last = trace.steps.at(-1);
  if ((step.kind === "thinking" || step.kind === "text") && last?.kind === step.kind) {
    if (last.text.length >= limits.maxText) {
      trace.truncated = true;
      return true;
    }
    const merged = clip(last.text + step.text, limits.maxText);
    last.text = merged.text;
    if (merged.clipped) trace.truncated = true;
    return merged.clipped;
  }
  if (trace.steps.length >= limits.maxSteps) {
    trace.truncated = true;
    return true;
  }
  let clipped = false;
  if (step.kind === "tool") {
    const args = step.args === undefined ? undefined : clip(step.args, limits.maxArgs);
    const output = step.output === undefined ? undefined : clip(step.output, limits.maxOutput);
    clipped = Boolean(args?.clipped || output?.clipped);
    trace.steps.push({
      ...step,
      ...(args ? { args: args.text } : {}),
      ...(output ? { output: output.text } : {}),
    });
  } else {
    if (!step.text) return false;
    const body = clip(step.text, limits.maxText);
    clipped = body.clipped;
    trace.steps.push({ ...step, text: body.text });
  }
  if (clipped) trace.truncated = true;
  return clipped;
}

/**
 * Record a tool call's output on the step that started it (matched by id, newest first). A
 * result with no matching call — some CLIs report only the result — becomes its own step.
 */
export function finishSlackReviewTraceTool(
  trace: Pick<SlackReviewTrace, "steps" | "truncated">,
  result: { id: string; tool?: string; output: string; refused?: boolean; at: string },
): void {
  const output = clip(result.output, SLACK_REVIEW_TRACE_LIMITS.maxOutput);
  if (output.clipped) trace.truncated = true;
  for (let i = trace.steps.length - 1; i >= 0; i--) {
    const step = trace.steps[i]!;
    if (step.kind === "tool" && step.id === result.id && step.output === undefined) {
      step.output = output.text;
      if (result.refused) step.refused = true;
      return;
    }
  }
  appendSlackReviewTraceStep(trace, {
    kind: "tool",
    id: result.id,
    tool: result.tool ?? "tool",
    output: result.output,
    ...(result.refused ? { refused: true } : {}),
    at: result.at,
  });
}

/** Tool arguments as one line of JSON for the trace, or undefined when there are none. */
export function slackReviewTraceArgs(
  args: Record<string, unknown> | undefined,
): string | undefined {
  if (!args || !Object.keys(args).length) return undefined;
  try {
    return JSON.stringify(args);
  } catch {
    return undefined;
  }
}

/** Counts for a trace's summary line: thinking blocks, tool calls, refused calls. */
export function summarizeSlackReviewTrace(trace: Pick<SlackReviewTrace, "steps">): {
  thinking: number;
  tools: number;
  refused: number;
} {
  let thinking = 0;
  let tools = 0;
  let refused = 0;
  for (const step of trace.steps) {
    if (step.kind === "thinking") thinking++;
    else if (step.kind === "tool") {
      tools++;
      if (step.refused) refused++;
    }
  }
  return { thinking, tools, refused };
}

/** Formats a trace can be exported in. */
export type SlackReviewTraceExportFormat = "markdown" | "json";

/** A file name for an exported trace: `slack-review-acme-api-7-20261130-0312.md`. */
export function slackReviewTraceFilename(
  trace: Pick<SlackReviewTrace, "pr" | "kind" | "startedAt">,
  format: SlackReviewTraceExportFormat,
): string {
  const slug =
    trace.pr
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "run";
  const at = Date.parse(trace.startedAt);
  const stamp = Number.isNaN(at)
    ? ""
    : `-${new Date(at).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}`;
  return `slack-${trace.kind}-${slug}${stamp}.${format === "json" ? "json" : "md"}`;
}

/** A fence longer than any backtick run in `text`, so the content can't close it early. */
function fence(text: string, lang = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const bar = "`".repeat(longest + 1);
  return `${bar}${lang}\n${text}\n${bar}`;
}

/** Pretty-print a tool call's JSON arguments, or leave them as they are when they aren't JSON. */
function prettyArgs(args: string): { text: string; lang: string } {
  try {
    return { text: JSON.stringify(JSON.parse(args), null, 2), lang: "json" };
  } catch {
    return { text: args, lang: "" };
  }
}

/**
 * A trace as a Markdown document: a header with the run's PR, model, timing and counts, then each
 * step in order (prompt, reasoning, tool calls with arguments and output, notes, reply). Step text
 * is fenced, so model output can't turn into headings or links.
 */
export function formatSlackReviewTraceMarkdown(trace: SlackReviewTrace): string {
  const counts = summarizeSlackReviewTrace(trace);
  const lines: string[] = [
    `# ${trace.kind === "answer" ? "Answer" : "Review"} trace: ${trace.pr}`,
    "",
    `- Trace: \`${trace.id}\``,
    `- Reviewer: \`${trace.reviewerId}\``,
  ];
  if (trace.model) lines.push(`- Model: ${trace.model}`);
  lines.push(`- Started: ${trace.startedAt}`);
  if (trace.finishedAt) {
    const ms = Date.parse(trace.finishedAt) - Date.parse(trace.startedAt);
    const took = Number.isFinite(ms) && ms >= 0 ? ` (${Math.round(ms / 100) / 10}s)` : "";
    lines.push(`- Finished: ${trace.finishedAt}${took}`);
  } else {
    lines.push("- Finished: still running when exported");
  }
  lines.push(
    `- Steps: ${trace.steps.length} · tool calls: ${counts.tools}${counts.refused ? ` (${counts.refused} refused)` : ""} · reasoning blocks: ${counts.thinking}`,
  );
  if (trace.truncated) lines.push("- Trimmed: some steps or text were dropped to fit the limits");
  if (!trace.steps.length) lines.push("", "_Nothing traced._");
  trace.steps.forEach((step, i) => {
    const n = i + 1;
    lines.push("");
    switch (step.kind) {
      case "prompt":
        lines.push(`## ${n}. Prompt · ${step.at}`, "", fence(step.text));
        break;
      case "thinking":
        lines.push(`## ${n}. Thinking · ${step.at}`, "", fence(step.text));
        break;
      case "text":
        lines.push(`## ${n}. Reply · ${step.at}`, "", fence(step.text));
        break;
      case "note":
        lines.push(`## ${n}. Note · ${step.at}`, "", fence(step.text));
        break;
      case "tool": {
        const state = step.refused ? " (refused)" : step.output === undefined ? " (running)" : "";
        lines.push(`## ${n}. Tool: \`${step.tool.replace(/`/g, "'")}\`${state} · ${step.at}`);
        if (step.args) {
          const args = prettyArgs(step.args);
          lines.push("", "Arguments:", "", fence(args.text, args.lang));
        }
        if (step.output !== undefined) {
          lines.push("", "Output:", "", fence(step.output || "(empty)"));
        }
        break;
      }
    }
  });
  return `${lines.join("\n")}\n`;
}

/** A trace in `format`, with the file name and MIME type to save it under. */
export function exportSlackReviewTrace(
  trace: SlackReviewTrace,
  format: SlackReviewTraceExportFormat,
): { contents: string; filename: string; mime: string } {
  return format === "json"
    ? {
        contents: `${JSON.stringify(trace, null, 2)}\n`,
        filename: slackReviewTraceFilename(trace, "json"),
        mime: "application/json",
      }
    : {
        contents: formatSlackReviewTraceMarkdown(trace),
        filename: slackReviewTraceFilename(trace, "markdown"),
        mime: "text/markdown",
      };
}
