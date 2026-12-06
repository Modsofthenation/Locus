import { redactKnownSecrets } from "../security.js";
import type { TraceEvent } from "../trace.js";
import type { AgentSession, ChatMessage, SessionSurface } from "./session.js";

/**
 * `POST /api/locus-fix`: start a Host agent on a worktree of the Locus source that triages a
 * failed run and, only when the cause is in Locus itself, fixes it with a test.
 */
export interface LocusFixInput {
  /** The failed agent. Its error, transcript tail, failed tools, and trace feed the prompt. */
  sessionId?: string;
  /** Failure text when there is no session (or to override `session.error`). */
  error?: string;
  /** Extra evidence, such as an exported run trace. Clipped. */
  context?: string;
  /** Where the failure came from, for the prompt header ("Slack reviewer run", "Automation"). */
  source?: string;
  /** What the operator saw or expected, in their words. */
  note?: string;
  /** The desktop's version. A packaged server cannot read its own. */
  appVersion?: string;
  /** Defaults to the failed agent's provider, then the first enabled provider. */
  providerId?: string;
  model?: string;
  surface?: SessionSurface;
}

export interface LocusFixFacts {
  version: string;
  platform: string;
  /** `git rev-parse HEAD` of the checkout the fixer works on, when known. */
  sourceRef?: string;
}

/**
 * `/fix-locus` → null, `/fix-locus it hangs on boot` → "it hangs on boot", anything else →
 * undefined. The rest of the line is the operator's note for the fixer.
 */
export function parseFixLocusCommand(text: string): string | null | undefined {
  const trimmed = text.trim();
  if (!/^\/fix-locus(?:\s|$)/i.test(trimmed)) return undefined;
  const rest = trimmed.replace(/^\/fix-locus\s*/i, "").trim();
  return rest || null;
}

export const LOCUS_FIX_TITLE_PREFIX = "Fix Locus: ";

const ERROR_MAX = 6_000;
const CONTEXT_MAX = 12_000;
const NOTE_MAX = 2_000;
const MESSAGE_MAX = 1_200;
const TOOL_MAX = 800;
const TAIL_MESSAGES = 6;
const FAILED_TOOLS = 8;
const TRACE_EVENTS = 25;

function clip(text: string, max: number): string {
  const clean = redactKnownSecrets(text.trim());
  return clean.length > max
    ? `${clean.slice(0, max)}\n… (${clean.length - max} more chars)`
    : clean;
}

/** Longest backtick run in `text` plus one, so evidence never closes its own fence. */
function fence(text: string, lang = ""): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${text}\n${ticks}`;
}

export function locusFixTitle(input: { title?: string; error?: string; source?: string }): string {
  const subject =
    input.title?.trim() ||
    input.source?.trim() ||
    input.error?.trim().split(/\r?\n/)[0]?.slice(0, 60) ||
    "failed run";
  return `${LOCUS_FIX_TITLE_PREFIX}${subject}`.slice(0, 90);
}

/** The error a failed agent shows: `session.error`, else the last failed tool. */
export function sessionFailureText(
  session: Pick<AgentSession, "error" | "messages">,
): string | undefined {
  if (session.error?.trim()) return session.error.trim();
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const calls = session.messages[i]?.toolCalls ?? [];
    for (let j = calls.length - 1; j >= 0; j--) {
      const err = calls[j]?.error?.trim();
      if (err) return `${calls[j]!.name}: ${err}`;
    }
  }
  return undefined;
}

/** True when there is something to investigate: an error or a failed tool call. */
export function canFixLocusFailure(
  session: Pick<AgentSession, "error" | "messages" | "status">,
): boolean {
  return session.status === "error" || Boolean(sessionFailureText(session));
}

function transcriptTail(messages: ChatMessage[]): string[] {
  return messages
    .filter((row) => !row.hidden && row.role !== "tool" && row.content?.trim())
    .slice(-TAIL_MESSAGES)
    .map((row) => `[${row.role}] ${clip(row.content, MESSAGE_MAX)}`);
}

function failedTools(messages: ChatMessage[]): string[] {
  const rows: string[] = [];
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (!call.error?.trim()) continue;
      let args = "";
      try {
        args = JSON.stringify(call.arguments ?? {});
      } catch {
        /* unserialisable args: leave them out */
      }
      rows.push(`${call.name}(${clip(args, TOOL_MAX)}) → ${clip(call.error, TOOL_MAX)}`);
    }
  }
  return rows.slice(-FAILED_TOOLS);
}

function traceTail(events: TraceEvent[]): string[] {
  const interesting = events.filter(
    (row) =>
      row.kind === "error" ||
      row.kind === "blocked" ||
      row.kind === "llm.retry" ||
      row.level === "error" ||
      row.level === "warn" ||
      row.ok === false ||
      row.kind === "turn.start" ||
      row.kind === "turn.end",
  );
  return interesting.slice(-TRACE_EVENTS).map((row) => {
    const parts = [row.t, row.kind, row.name, row.ok === false ? "FAILED" : undefined];
    const head = parts.filter(Boolean).join(" ");
    return row.detail ? `${head}: ${clip(row.detail, TOOL_MAX)}` : head;
  });
}

/**
 * The fixer's prompt. Triage comes first: most failed runs are a missing key, a down engine, a
 * provider outage, or a bug in the user's own repository, and those must not become Locus edits.
 */
export function buildLocusFixPrompt(opts: {
  facts: LocusFixFacts;
  session?: Pick<
    AgentSession,
    "id" | "title" | "runtime" | "providerId" | "model" | "status" | "error" | "messages" | "kind"
  >;
  trace?: TraceEvent[];
  error?: string;
  context?: string;
  source?: string;
  note?: string;
}): string {
  const { facts, session } = opts;
  const error = opts.error?.trim() || (session ? sessionFailureText(session) : undefined);
  const lines: string[] = [
    "A run in Locus failed. You are working in a git worktree of the Locus source code (this repository).",
    "Investigate the failure and decide whether its cause is a bug in Locus itself.",
    "",
    "## How to work",
    "1. Triage first. Read the evidence below, then find the code path in this repository that produced it (search for the error text, the tool name, the route). Do not edit anything yet.",
    "   This checkout may be newer than the version that failed. If the bug is already fixed here, say so and stop.",
    "2. Classify the cause as exactly one of:",
    "   - **Locus bug**: wrong behaviour, a crash, an unhandled error, a misleading message, or a missing guard in this repository's code.",
    "   - **Environment or setup**: Docker/QEMU not running, missing binary, network, disk, permissions, OS quirk Locus already reports clearly.",
    "   - **Provider or model**: invalid or missing API key, quota, rate limit, outage, model refusal or a model mistake Locus handled correctly.",
    "   - **User's project**: the failure is in the repository or task the agent was working on, not in Locus.",
    "3. If it is **not** a Locus bug, stop. Do not change code. Explain the cause and the exact step the user should take (which setting, which command).",
    "   If Locus could have reported it more clearly, you may instead make that message clearer — that counts as a Locus bug.",
    "4. If it **is** a Locus bug:",
    "   - Write a failing test next to the code that reproduces it (the repo uses Vitest: `*.test.ts` beside the source).",
    "   - Make the smallest fix that passes it. Follow CONTEXT.md vocabulary and keep the existing structure.",
    "   - Run the tests for the package(s) you touched (for example `npx vitest run <path>`), plus `npm run typecheck` if it is fast enough.",
    "     Dependencies install when the worktree is created (`npm ci`); if `node_modules` is missing, run `npm ci --ignore-scripts`.",
    "     If Node.js 22+ or npm is not installed on this machine, do not install it: make the fix anyway and say the tests were not run.",
    "   - Add one line under Unreleased in CHANGELOG.md.",
    "5. Never read or change files under the user's Locus data folder (`~/.locus`), and never print secrets.",
    "6. Finish with a short report: **Verdict** (Locus bug / not a Locus bug), **Cause** (file:line), **Fix** (or what the user should do), **Tests** run and their result.",
    "",
    "## Failed run",
    `- Locus version: ${facts.version}`,
    `- Platform: ${facts.platform}`,
  ];
  if (facts.sourceRef) lines.push(`- Source checkout: ${facts.sourceRef}`);
  if (opts.source?.trim()) lines.push(`- Source: ${opts.source.trim()}`);
  if (session) {
    lines.push(`- Agent: ${session.title || session.id} (${session.id})`);
    if (session.kind) lines.push(`- Kind: ${session.kind}`);
    lines.push(`- Runtime: ${session.runtime ?? "vm"}`);
    lines.push(`- Provider / model: ${session.providerId || "?"} / ${session.model || "?"}`);
    lines.push(`- Status: ${session.status}`);
  }
  if (opts.note?.trim()) {
    lines.push("", "## What the user said", clip(opts.note, NOTE_MAX));
  }
  lines.push("", "## Error");
  lines.push(error ? fence(clip(error, ERROR_MAX)) : "(No error text was recorded.)");
  if (session) {
    const tools = failedTools(session.messages);
    if (tools.length) lines.push("", "## Failed tool calls", fence(tools.join("\n")));
    const tail = transcriptTail(session.messages);
    if (tail.length) lines.push("", "## Last messages", fence(tail.join("\n\n")));
  }
  const trace = traceTail(opts.trace ?? []);
  if (trace.length)
    lines.push("", "## Trace (warnings, errors, turn boundaries)", fence(trace.join("\n")));
  if (opts.context?.trim())
    lines.push("", "## More context", fence(clip(opts.context, CONTEXT_MAX)));
  return lines.join("\n");
}
