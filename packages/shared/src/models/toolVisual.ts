import { patchFilesFromTool } from "../patch.js";
import {
  canonicalToolName,
  parseExitCode,
  toolActivityUnitKinds,
  toolArgsForChip,
  type ToolActivityCall,
} from "./toolChip.js";
import { fileReadPaths } from "./tools.js";
import { TEST_GATE_PROMPT_TOOL } from "./testGateChoice.js";

/** What a tool call does, for its icon: one glyph per kind. */
export type ToolKind =
  | "terminal"
  | "read"
  | "list"
  | "write"
  | "edit"
  | "search"
  | "web"
  | "browser"
  | "git"
  | "agent"
  | "memory"
  | "ask"
  | "canvas"
  | "code"
  | "mcp"
  | "tool";

/** Where a call stands, for its status mark and colour. */
export type ToolCallState = "running" | "done" | "failed" | "approval";

const TOOL_KIND_LABELS: Record<ToolKind, [one: string, many: string]> = {
  terminal: ["command", "commands"],
  read: ["file read", "file reads"],
  list: ["listing", "listings"],
  write: ["file written", "files written"],
  edit: ["edit", "edits"],
  search: ["search", "searches"],
  web: ["web request", "web requests"],
  browser: ["browser action", "browser actions"],
  git: ["git call", "git calls"],
  agent: ["agent", "agents"],
  memory: ["note", "notes"],
  ask: ["question", "questions"],
  canvas: ["canvas", "canvases"],
  code: ["code lookup", "code lookups"],
  mcp: ["MCP call", "MCP calls"],
  tool: ["tool call", "tool calls"],
};

/** Order badges read in: the common inspect kinds first. */
const KIND_ORDER: ToolKind[] = [
  "read",
  "list",
  "search",
  "code",
  "terminal",
  "edit",
  "write",
  "web",
  "browser",
  "git",
  "mcp",
  "memory",
  "agent",
  "canvas",
  "ask",
  "tool",
];

const WEB_TOOLS = new Set([
  "websearch",
  "web_search",
  "WebSearch",
  "webfetch",
  "web_fetch",
  "WebFetch",
  "fetch",
  "http_get",
  "http_request",
]);
const BROWSER_TOOLS = new Set([
  "playwright",
  "browser_trace",
  "screenshot",
  "preview",
  "window_focus",
]);
const SEARCH_TOOLS = new Set([
  "grep",
  "glob",
  "search_knowledge",
  "find_entity",
  "code_references",
  "code_symbols",
]);
const CODE_TOOLS = new Set(["code_definition", "code_diagnostics", "code_rename", "repo_map"]);
const MEMORY_TOOLS = new Set(["remember", "scratchpad", "orient", "get_entity", "task_list"]);
const AGENT_TOOLS = new Set(["spawn_agent", "create_agent", "Agent", "Task"]);
const ASK_TOOLS = new Set(["ask_user", "request_integration", TEST_GATE_PROMPT_TOOL]);

/** The icon kind for a tool by name (and arguments, for aliases that carry the target). */
export function toolKind(name: string, _args: Record<string, unknown> = {}): ToolKind {
  if (AGENT_TOOLS.has(name)) return "agent";
  if (WEB_TOOLS.has(name)) return "web";
  const canon = canonicalToolName(name);
  if (canon === "exec" || canon === "powershell") return "terminal";
  if (canon === "file_read" || canon === "canvas_read") return "read";
  if (canon === "file_list") return "list";
  if (canon === "file_write") return "write";
  if (canon === "apply_patch") return "edit";
  if (canon === "canvas_write") return "canvas";
  if (SEARCH_TOOLS.has(canon)) return "search";
  if (CODE_TOOLS.has(canon)) return "code";
  if (WEB_TOOLS.has(canon)) return "web";
  if (BROWSER_TOOLS.has(canon)) return "browser";
  if (MEMORY_TOOLS.has(canon)) return "memory";
  if (AGENT_TOOLS.has(canon)) return "agent";
  if (ASK_TOOLS.has(canon)) return "ask";
  if (canon.startsWith("git_")) return "git";
  if (canon.startsWith("mcp_") || canon.includes("__")) return "mcp";
  return "tool";
}

/** Human label for a kind and count, e.g. "3 searches". */
export function toolKindLabel(kind: ToolKind, count = 1): string {
  const [one, many] = TOOL_KIND_LABELS[kind];
  return `${count} ${count === 1 ? one : many}`;
}

export function toolCallState(call: ToolActivityCall): ToolCallState {
  if (call.approval === "needed" && !call.finishedAt) return "approval";
  if (call.error) return "failed";
  if (!call.finishedAt && !call.result) return "running";
  // A shell command that exits non-zero failed, even when the tool itself reported no error.
  if (toolKind(call.name) === "terminal") {
    const code = parseExitCode(call.result);
    if (code != null && code !== 0) return "failed";
  }
  return "done";
}

/** Output without the trailing `(exit N)` line the exit badge already shows. */
export function stripExitTrailer(text: string): string {
  return text.replace(/\n?\(exit\s+-?\d+\)\s*$/i, "");
}

/**
 * A group's state: waiting beats running. Like `toolActivityStatus`, a group only reads
 * failed when every call failed; one failure the agent moved past shows on its own row.
 */
export function toolActivityState(calls: ToolActivityCall[]): ToolCallState {
  const states = calls.map(toolCallState);
  if (states.includes("approval")) return "approval";
  if (states.includes("running")) return "running";
  if (states.length && states.every((state) => state === "failed")) return "failed";
  return "done";
}

const UNIT_KIND: Record<string, ToolKind> = {
  read: "read",
  list: "list",
  grep: "search",
  search: "search",
  run: "terminal",
  write: "write",
  edit: "edit",
};

/**
 * Icon-and-count badges for a collapsed group: `[read 3] [search 2] [terminal 1]`.
 * A shell command that only reads or greps counts as what it did, not as a command.
 */
export function toolActivityBadges(
  calls: ToolActivityCall[],
): { kind: ToolKind; count: number; label: string }[] {
  const counts = new Map<ToolKind, number>();
  for (const call of calls) {
    const own = toolKind(call.name, call.arguments ?? {});
    const units =
      own === "terminal" || own === "read" || own === "search" || own === "list"
        ? toolActivityUnitKinds(call).map((unit) => UNIT_KIND[unit] ?? own)
        : [own];
    for (const kind of units) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return KIND_ORDER.filter((kind) => counts.has(kind)).map((kind) => {
    const count = counts.get(kind)!;
    return { kind, count, label: toolKindLabel(kind, count) };
  });
}

/** Extra facts a chip shows as badges or links, by tool kind. */
export type ToolChipMeta = {
  kind: ToolKind;
  /** Shell exit code, when the output names one. */
  exitCode?: number;
  /** Full shell command(s), for the terminal header. */
  commands?: string[];
  /** Lines added and removed by an edit or write. */
  added?: number;
  removed?: number;
  /** Result count of a search. */
  matches?: number;
  /** The single file a read, write, edit or listing targets, and its first line. */
  path?: string;
  line?: number;
  /** Host of a web request. */
  host?: string;
};

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function commandsOf(args: Record<string, unknown>): string[] {
  if (Array.isArray(args.commands)) {
    return args.commands.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
  }
  const command = str(args, "command");
  return command ? [command] : [];
}

const NO_MATCHES = /^(no (matches|results|files)( found)?|0 (matches|results|files))\b/i;

/** Lines of a search result, or undefined when the output is not a plain list. */
export function countSearchMatches(result?: string): number | undefined {
  if (result == null) return undefined;
  const text = result.trim();
  if (!text || NO_MATCHES.test(text)) return 0;
  const lines = text.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    return trimmed && trimmed !== "--" && !/^\.\.\.|^\(?\d+ more|^\[truncated/i.test(trimmed);
  });
  return lines.length;
}

function hostOf(raw: string): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname || undefined;
  } catch {
    return undefined;
  }
}

export function toolChipMeta(
  name: string,
  rawArgs: Record<string, unknown> = {},
  result?: string,
  error?: string,
): ToolChipMeta {
  const kind = toolKind(name, rawArgs);
  const args = toolArgsForChip(rawArgs);
  const meta: ToolChipMeta = { kind };
  if (kind === "terminal") {
    const commands = commandsOf(args);
    if (commands.length) meta.commands = commands;
    const code = parseExitCode(`${error ?? ""}\n${result ?? ""}`);
    if (code != null) meta.exitCode = code;
    return meta;
  }
  if (kind === "read" || kind === "list" || kind === "write" || kind === "edit") {
    const paths = kind === "read" ? fileReadPaths(args) : [];
    const path = paths.length > 1 ? "" : str(args, "path") || paths[0] || "";
    if (path) meta.path = path;
    const offset = args.offset;
    if (kind === "read" && typeof offset === "number" && offset > 0) meta.line = offset;
  }
  if (kind === "edit" || kind === "write") {
    const files = patchFilesFromTool(name, rawArgs, result);
    if (files.length) {
      let added = 0;
      let removed = 0;
      for (const file of files) {
        for (const hunk of file.hunks) {
          for (const row of hunk.rows) {
            if (row.kind === "add") added += 1;
            else if (row.kind === "del") removed += 1;
          }
        }
      }
      meta.added = added;
      meta.removed = removed;
    } else if (kind === "write") {
      const content = typeof args.content === "string" ? args.content : "";
      if (content) meta.added = content.replace(/\n$/, "").split("\n").length;
    }
  }
  if (kind === "search" && !error) {
    const canon = canonicalToolName(name);
    if (canon === "grep" || canon === "glob") {
      const matches = countSearchMatches(result);
      if (matches != null) meta.matches = matches;
    }
  }
  if (kind === "web") {
    const host = hostOf(str(args, "url") || str(args, "uri") || str(args, "href"));
    if (host) meta.host = host;
  }
  return meta;
}

/** Calls slower than this get their duration highlighted. */
export const SLOW_TOOL_CALL_MS = 30_000;

export type JsonToken = {
  kind: "key" | "string" | "number" | "literal" | "punct" | "space";
  text: string;
};

/** Split JSON text into coloured tokens. Unknown text passes through as punctuation. */
export function tokenizeJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  const pattern =
    /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|(\s+)|([^"\s\d\-tfn]+|.)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match[1] != null) {
      tokens.push({ kind: match[2] != null ? "key" : "string", text: match[1] });
      if (match[2] != null) tokens.push({ kind: "punct", text: match[2] });
    } else if (match[3] != null) tokens.push({ kind: "number", text: match[3] });
    else if (match[4] != null) tokens.push({ kind: "literal", text: match[4] });
    else if (match[5] != null) tokens.push({ kind: "space", text: match[5] });
    else tokens.push({ kind: "punct", text: match[0] });
  }
  return tokens;
}
