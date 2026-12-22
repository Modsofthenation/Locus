/**
 * Slack PR reviewer conversations: every review of one PR in one Slack thread, with the questions
 * asked about it, read as an agent chat (Reviews → Chats). A conversation is a list of runs; each
 * run's trace becomes the request, the agent's reasoning, text and tool calls, and its result.
 */
import type { ToolCall } from "./session.js";
import type {
  SlackReviewActive,
  SlackReviewOutcome,
  SlackReviewRun,
} from "./slackReviewRequests.js";
import type { SlackReviewTrace, SlackReviewTraceStep } from "./slackReviewTrace.js";

/** Runs kept for the conversation list, across all reviewers. Each keeps its trace. */
export const SLACK_REVIEW_CHAT_MAX_RUNS = 1_000;
/** Conversations one page of `GET /api/slack/reviewers/conversations` returns by default. */
export const SLACK_REVIEW_CHAT_PAGE = 50;
/** Longest question Reviews → Chats sends to a reviewer. */
export const SLACK_REVIEW_CHAT_QUESTION_MAX = 2_000;

/** A row of the conversation list. */
export interface SlackReviewConversationSummary {
  id: string;
  reviewerId: string;
  pr: string;
  url: string;
  channelId?: string;
  threadTs?: string;
  /** When the newest run ended, or when the running one was queued. */
  updatedAt: string;
  reviews: number;
  answers: number;
  /** Outcome of the newest finished run. */
  outcome?: SlackReviewOutcome;
  /** The newest finished run's one-line result. */
  preview?: string;
  dryRun?: boolean;
  /** Something in it is queued or running now. */
  live?: SlackReviewActive["status"];
}

/** `GET /api/slack/reviewers/conversations`, newest first. */
export interface SlackReviewConversationList {
  conversations: SlackReviewConversationSummary[];
  /** How many match, before `limit`. */
  total: number;
}

/** `GET /api/slack/reviewers/conversations/:id`. */
export interface SlackReviewConversation extends SlackReviewConversationSummary {
  /** Finished runs, oldest first. */
  runs: SlackReviewRun[];
  /** Queued or running now, oldest first. */
  active: SlackReviewActive[];
  /** Why a question can't be asked here, when it can't. */
  replyBlocked?: string;
}

/** One block of a run, in the order it is read. */
export type SlackReviewChatItem =
  /** What started the run: a review request, or a question. */
  | { kind: "request"; id: string; at: string; who: string; text: string; prompt?: string }
  /** The agent: reasoning, prose, then the tools it called. `raw` is a JSON reply, kept aside. */
  | {
      kind: "agent";
      id: string;
      at: string;
      thinking: string;
      text: string;
      raw: string;
      tools: ToolCall[];
    }
  /** A later prompt in the same run: a part of a split PR, the double-check, a retry. */
  | { kind: "prompt"; id: string; at: string; text: string }
  /** What the service did between model calls. */
  | { kind: "notes"; id: string; at: string; notes: string[] }
  /** The run's outcome, as Markdown. */
  | { kind: "result"; id: string; at: string; text: string; failed: boolean };

/**
 * Split a model reply into its prose and the JSON answer it ends with. A review's reply is a JSON
 * object for the service; people read the result built from it instead.
 */
export function splitSlackReviewReply(text: string): { text: string; raw: string } {
  const at = text.search(/(?:```(?:json)?\s*)?\{\s*"/);
  if (at < 0) return { text: text.trim(), raw: "" };
  return { text: text.slice(0, at).trim(), raw: text.slice(at).trim() };
}

function toolArguments(args: string | undefined): Record<string, unknown> {
  if (!args) return {};
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    // Arguments past the trace's limit are cut mid-JSON.
  }
  return { input: args };
}

function chatToolCall(
  step: Extract<SlackReviewTraceStep, { kind: "tool" }>,
  id: string,
  live: boolean,
): ToolCall {
  const running = step.output === undefined && live;
  const output = step.output === undefined ? "(no output recorded)" : step.output || "(empty)";
  return {
    id,
    name: step.tool,
    arguments: toolArguments(step.args),
    startedAt: step.at,
    ...(running
      ? {}
      : {
          // Traces keep when a call started, not how long it took.
          finishedAt: step.at,
          ...(step.refused ? { error: `Refused: ${output}` } : { result: output }),
        }),
  };
}

/** A fence longer than any run of backticks in `text`. */
function fenced(text: string, lang: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((hit) => hit[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}

const OUTCOME_HEADLINE: Record<SlackReviewOutcome, string> = {
  approved: "Approved",
  commented: "Commented",
  changesRequested: "Changes requested",
  clean: "No issues found",
  skipped: "Skipped",
  failed: "Failed",
  answered: "Answered",
};

/** A finished run's result as Markdown: verdict, summary, risk, and the numbered findings. */
export function slackReviewResultMarkdown(run: SlackReviewRun): string {
  if (run.outcome === "answered") return run.answer ?? "";
  const findings = run.findings ?? [];
  const count = run.comments ?? findings.length;
  const head = [
    `**${run.partial ? "Partial review" : OUTCOME_HEADLINE[run.outcome]}**`,
    count ? `${count} comment${count === 1 ? "" : "s"}` : "",
    run.dryRun ? "dry run, nothing was posted" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const blocks = [head];
  if (run.reason) blocks.push(run.reason);
  if (run.summary) blocks.push(run.summary);
  if (run.riskSummary) blocks.push(`**Risk:** ${run.riskSummary}`);
  if (run.partial?.files.length)
    blocks.push(`**Not reviewed:** ${run.partial.files.map((file) => `\`${file}\``).join(", ")}`);
  findings.forEach((finding, i) => {
    const lines =
      finding.startLine && finding.startLine < finding.line
        ? `${finding.startLine}-${finding.line}`
        : finding.line || "";
    const where = `\`${finding.path}${lines ? `:${lines}` : ""}\``;
    const tags = [`**#${finding.id ?? i + 1} ${finding.severity}**`, finding.category, where];
    blocks.push(`${tags.filter(Boolean).join(" · ")}\n\n${finding.body}`);
    if (finding.suggestion !== undefined)
      blocks.push(`Suggested change:\n\n${fenced(finding.suggestion, "")}`);
  });
  return blocks.join("\n\n");
}

/** The one-line preview the conversation list shows for a run. */
export function slackReviewRunPreview(run: SlackReviewRun): string {
  const text =
    run.outcome === "answered" ? run.answer || run.question || "" : run.reason || run.summary || "";
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** One run (finished, or still going) as chat blocks. `trace` is absent until it loads. */
export function slackReviewChatItems(input: {
  /** Prefix for block ids, unique in the conversation. */
  id: string;
  run?: SlackReviewRun;
  active?: SlackReviewActive;
  trace?: SlackReviewTrace;
}): SlackReviewChatItem[] {
  const { id, run, active, trace } = input;
  const source = run ?? active;
  if (!source) return [];
  const steps = trace?.steps ?? [];
  const live = trace?.live === true;
  const answer =
    trace?.kind === "answer" ||
    active?.kind === "answer" ||
    run?.outcome === "answered" ||
    source.question !== undefined;
  const at = trace?.startedAt ?? active?.since ?? run!.at;
  const firstPrompt = steps.find((step) => step.kind === "prompt");
  const options = run?.options?.length ? ` with ${run.options.join(", ")}` : "";
  const items: SlackReviewChatItem[] = [
    {
      kind: "request",
      id: `${id}:request`,
      at,
      who: answer ? (source.fromApp ? "You" : (source.asker ?? "Question")) : "Review request",
      text: answer
        ? (source.question ?? "Asked a question in the Slack thread.")
        : `Review ${source.pr}${options}`,
      ...(firstPrompt?.kind === "prompt" ? { prompt: firstPrompt.text } : {}),
    },
  ];
  let wrote = false;
  steps.forEach((step, i) => {
    const key = `${id}:${i}`;
    const last = items.at(-1)!;
    if (step.kind === "prompt") {
      if (step !== firstPrompt)
        items.push({ kind: "prompt", id: key, at: step.at, text: step.text });
      return;
    }
    if (step.kind === "note") {
      if (last.kind === "notes") last.notes.push(step.text);
      else items.push({ kind: "notes", id: key, at: step.at, notes: [step.text] });
      return;
    }
    // Reasoning after text or tools, and text after tools, start the agent's next message.
    const agent =
      last.kind === "agent" &&
      (step.kind === "tool" ||
        (!last.tools.length && !last.text && !last.raw && (step.kind === "text" || !last.thinking)))
        ? last
        : undefined;
    const target = agent ?? {
      kind: "agent" as const,
      id: key,
      at: step.at,
      thinking: "",
      text: "",
      raw: "",
      tools: [],
    };
    if (!agent) items.push(target);
    if (step.kind === "thinking") target.thinking = step.text;
    else if (step.kind === "tool") target.tools.push(chatToolCall(step, `${key}:${step.id}`, live));
    else if (answer) {
      target.text = step.text.trim();
      wrote = true;
    } else {
      const reply = splitSlackReviewReply(step.text);
      target.text = reply.text;
      target.raw = reply.raw;
    }
  });
  if (trace?.truncated)
    items.push({
      kind: "notes",
      id: `${id}:trimmed`,
      at: trace.finishedAt ?? at,
      notes: ["This run was too long to keep whole: some steps or text were trimmed."],
    });
  // An answer's text is already in the chat when its trace is.
  if (run && !(run.outcome === "answered" && wrote)) {
    const text = slackReviewResultMarkdown(run);
    if (text)
      items.push({
        kind: "result",
        id: `${id}:result`,
        at: run.at,
        text,
        failed: run.outcome === "failed",
      });
  }
  return items;
}
