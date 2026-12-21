import {
  KIRO_CLI_BASE_URL,
  KIRO_CLI_MODELS,
  isKiroCliBase,
  type AiProvider,
  type KiroToolShape,
} from "@locus/shared";
import { cursorCliSpawnFailureMessage } from "@locus/shared/windowsCliSpawn";
import { ProviderError, readTokenUsage, type TokenUsageEvent } from "./types.js";
import type { CursorCliEvent, CursorCliSpawner } from "./cursorCli.js";
import { spawnCursorCli } from "./cursorCli.js";
import { reapCliProcess, streamCliLines } from "./cliStream.js";

const KIRO_EXIT_GRACE_MS = 5_000;

const CLI_TOOL_NAMES: Record<string, string> = {
  Read: "file_read",
  read: "file_read",
  read_file: "file_read",
  fsRead: "file_read",
  fs_read: "file_read",
  Write: "file_write",
  write: "file_write",
  write_file: "file_write",
  fsWrite: "file_write",
  fs_write: "file_write",
  Edit: "apply_patch",
  edit: "apply_patch",
  strReplace: "apply_patch",
  str_replace: "apply_patch",
  MultiEdit: "apply_patch",
  NotebookEdit: "apply_patch",
  Bash: "exec",
  bash: "exec",
  execute_bash: "exec",
  shell: "exec",
  executeCommand: "exec",
  execute_command: "exec",
  execute: "exec",
  Grep: "grep",
  grep: "grep",
  grep_search: "grep",
  search: "grep",
  codebaseSearch: "grep",
  codebase_search: "grep",
  semanticSearch: "grep",
  fsSearch: "grep",
  Glob: "glob",
  glob: "glob",
  glob_search: "glob",
  LS: "file_list",
  ls: "file_list",
  list_dir: "file_list",
  Delete: "file_write",
  WebSearch: "websearch",
  web_search: "websearch",
  WebFetch: "webfetch",
  web_fetch: "webfetch",
  TodoWrite: "task_list",
  todo_write: "task_list",
};

export type KiroCliSpawner = CursorCliSpawner;
export type KiroCliEvent = CursorCliEvent;

export type KiroCliAuthMode = "account" | "api-key" | "missing";

export type KiroCliHealth = {
  ok: boolean;
  command: string;
  version?: string;
  authenticated: boolean;
  authMode: KiroCliAuthMode;
  message?: string;
};

type ParsedKiroCliEvent = KiroCliEvent & {
  partial?: boolean;
  owner?: string;
  pendingOutput?: string;
  explicitId?: boolean;
};

export interface KiroCliArgv {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

const KIRO_HEALTH_TIMEOUT_MS = 5_000;

export function resolveKiroCliCommand(
  provider: Pick<AiProvider, "baseUrl">,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; prefixArgs: string[] } {
  const explicit = provider.baseUrl?.trim();
  if (explicit && isKiroCliBinaryPath(explicit)) {
    return { command: explicit, prefixArgs: [] };
  }
  const fromEnv = (env.LOCUS_KIRO_CLI ?? env.KIRO_CLI ?? "").trim();
  if (fromEnv) return { command: fromEnv, prefixArgs: [] };
  return { command: "kiro-cli", prefixArgs: [] };
}

function isKiroCliBinaryPath(value: string): boolean {
  if (!value || isKiroCliBase(value) || value === KIRO_CLI_BASE_URL) return false;
  if (/^[A-Za-z]:[\\/]/.test(value)) return true;
  if (value.includes("://")) return false;
  return Boolean(value);
}

export function buildKiroCliArgv(input: {
  provider: Pick<AiProvider, "baseUrl" | "apiKey" | "extraHeaders">;
  prompt: string;
  workspace: string;
  mode?: "agent" | "plan";
  model?: string;
  resume?: string;
  /** Session-scoped Locus Git bridge; credentials remain in the control plane. */
  gitMcpUrl?: string;
  env?: NodeJS.ProcessEnv;
}): KiroCliArgv {
  const env = input.env ?? process.env;
  const { command, prefixArgs } = resolveKiroCliCommand(input.provider, env);
  // `--v3` / `--agent-engine` belong on `kiro-cli chat`, not the root launcher
  // (`kiro-cli --v3 chat` can swallow `chat` as a flag value). Do not pass
  // `--require-mcp-startup`: Locus MCP is POST JSON-RPC and Kiro V3 may wait
  // 30s then exit with no stream-json after KAS boots.
  const args = [
    ...prefixArgs,
    "chat",
    "--v3",
    "--no-interactive",
    ...(input.mode === "plan" ? [] : ["--trust-all-tools"]),
    "--output-format",
    "stream-json",
  ];
  const model = input.model?.trim();
  // V3 treats `auto` as "no override" and warns if `--model auto` is not a real id.
  if (model && model !== "auto") args.push("--model", model);
  const resume = input.resume?.trim();
  if (resume) args.push("--resume-id", resume);
  args.push(input.prompt);
  const apiKey = input.provider.apiKey?.trim();
  const gitMcpUrl = input.gitMcpUrl?.trim();
  return {
    command,
    args,
    cwd: input.workspace,
    env: {
      ...env,
      ...(apiKey && !apiKey.includes("•") ? { KIRO_API_KEY: apiKey } : {}),
      ...(gitMcpUrl ? { LOCUS_GIT_MCP_URL: gitMcpUrl } : {}),
    },
  };
}

export function parseKiroCliEvents(line: string): KiroCliEvent[] {
  return parseKiroCliEventsRaw(line).map(publicKiroCliEvent);
}

function normalizeKind(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[._-]+/g, "");
}

function rowKind(row: Record<string, unknown>): string {
  if (typeof row.type === "string" && row.type.trim()) return normalizeKind(row.type);
  if (typeof row.kind === "string" && row.kind.trim()) return normalizeKind(row.kind);
  return "";
}

function parseKiroCliEventsRaw(line: string): ParsedKiroCliEvent[] {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(":")) return [];
  const payload = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
  if (!payload) return [];
  let data: unknown;
  try {
    data = JSON.parse(payload) as unknown;
  } catch {
    return [];
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const row = data as Record<string, unknown>;
  if (typeof row.jsonrpc === "string" || typeof row.method === "string") {
    return parseAcpRow(row);
  }
  const envelope = parseStreamJsonEnvelope(row);
  if (envelope) return envelope;
  const type = rowKind(row);
  if (type === "streamevent" || type === "contentblockdelta") {
    return parseStreamEvent(row);
  }
  if (typeof row.sessionUpdate === "string" || isV3SessionUpdate(type)) {
    return parseSessionUpdate(row, sessionIdFromRow(row));
  }
  const sessionId = sessionIdFromRow(row);
  const sessionEvent: ParsedKiroCliEvent[] = sessionId ? [{ type: "session", sessionId }] : [];
  if (type === "system" || type === "init" || type === "session") {
    return sessionEvent;
  }
  if (type === "text" || type === "messagedelta") {
    const text = textFromUpdate(row);
    return text
      ? [...sessionEvent, { type: "text", text, partial: type === "messagedelta" }]
      : sessionEvent;
  }
  if (
    type === "assistant" ||
    type === "assistantmessage" ||
    type === "assistantresponse" ||
    type === "assistantresponseevent"
  ) {
    return [...sessionEvent, ...parseAssistantRow(row)];
  }
  if (type === "user" || type === "toolresults") {
    return [...sessionEvent, ...parseUserRow(row)];
  }
  if (type === "prompt") return sessionEvent;
  if (type === "tooluse") {
    const tool = parseStandaloneToolUse(standaloneData(row));
    return tool ? [...sessionEvent, tool] : sessionEvent;
  }
  if (type === "toolresult") {
    const tool = parseStandaloneToolResult(standaloneData(row));
    return tool ? [...sessionEvent, tool] : sessionEvent;
  }
  if (type === "result" || type === "turncomplete" || type === "turncompleted") {
    const text = typeof row.result === "string" ? row.result : undefined;
    const error =
      row.is_error === true || row.subtype === "error"
        ? text?.trim() || "Kiro CLI failed"
        : undefined;
    if (error) return [...sessionEvent, { type: "error", message: error }];
    const usage = readUsage(row);
    return [
      ...sessionEvent,
      {
        type: "result",
        status: "FINISHED",
        text,
        durationMs:
          typeof row.duration_ms === "number" && Number.isFinite(row.duration_ms)
            ? row.duration_ms
            : undefined,
        ...(usage ? { usage } : {}),
      },
    ];
  }
  if (type === "error" || type === "interruption" || type === "interrupted") {
    const message =
      (typeof row.message === "string" && row.message.trim()) ||
      (typeof row.result === "string" && row.result.trim()) ||
      (typeof row.reason === "string" && row.reason.trim()) ||
      "Kiro CLI stream error";
    return [...sessionEvent, { type: "error", message }];
  }
  return sessionEvent;
}

function isV3SessionUpdate(type: string): boolean {
  return (
    type === "agentmessagechunk" ||
    type === "agentthoughtchunk" ||
    type === "usermessagechunk" ||
    type === "toolcall" ||
    type === "toolcallupdate" ||
    type === "sessioninfoupdate" ||
    type === "availablecommandsupdate" ||
    type === "currentmodeupdate" ||
    type === "configoptionupdate"
  );
}

function isStreamJsonEnvelopeType(type: string): boolean {
  return (
    type === "runstarted" ||
    type === "sessionupdate" ||
    type === "metadata" ||
    type === "runfinished" ||
    type === "runerror"
  );
}

/** Headless `--output-format stream-json` (kiro-cli 2.21.4+) wraps ACP events. */
function parseStreamJsonEnvelope(row: Record<string, unknown>): ParsedKiroCliEvent[] | undefined {
  const type = rowKind(row);
  if (!isStreamJsonEnvelopeType(type)) return undefined;
  const data = asRecord(row.data) ?? asRecord(row.payload) ?? row;
  const sessionId = sessionIdFromRow(data) || sessionIdFromRow(row);
  const sessionEvent: ParsedKiroCliEvent[] = sessionId ? [{ type: "session", sessionId }] : [];
  if (type === "runstarted") return sessionEvent;
  if (type === "sessionupdate") {
    const update = asRecord(data.update) ?? data;
    const parentToolCallId = parentCall(update) ?? parentCall(data) ?? parentCall(row);
    return parseSessionUpdate(
      parentToolCallId ? { ...update, parentToolCallId } : update,
      sessionId,
    );
  }
  if (type === "metadata") {
    const usage = readUsage(data) ?? readUsage(row);
    return usage ? [...sessionEvent, { type: "usage", ...usage }] : sessionEvent;
  }
  if (type === "runerror") {
    const stage = typeof data.stage === "string" ? data.stage.trim() : "";
    const message =
      (typeof data.message === "string" && data.message.trim()) ||
      (stage && `Kiro CLI run error (${stage})`) ||
      "Kiro CLI run error";
    return [...sessionEvent, { type: "error", message }];
  }
  const statusRaw = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  const text =
    (typeof data.finalText === "string" && data.finalText) ||
    (typeof data.text === "string" && data.text) ||
    (typeof data.result === "string" && data.result) ||
    undefined;
  if (statusRaw && statusRaw !== "success" && statusRaw !== "ok" && statusRaw !== "finished") {
    return [
      ...sessionEvent,
      { type: "error", message: text?.trim() || `Kiro CLI finished with status ${data.status}` },
    ];
  }
  const usage = readUsage(data) ?? readUsage(row);
  return [
    ...sessionEvent,
    {
      type: "result",
      status: "FINISHED",
      text,
      durationMs: num(data.turnDurationMs) ?? num(data.duration_ms) ?? num(data.durationMs),
      ...(usage ? { usage } : {}),
    },
  ];
}

function parseAcpRow(row: Record<string, unknown>): ParsedKiroCliEvent[] {
  const method = typeof row.method === "string" ? row.method : "";
  const params = asRecord(row.params);
  const result = asRecord(row.result);
  const error = asRecord(row.error);
  const sessionId =
    sessionIdFromRow(row) ||
    (params ? sessionIdFromRow(params) : undefined) ||
    (result ? sessionIdFromRow(result) : undefined);
  const sessionEvent: ParsedKiroCliEvent[] = sessionId ? [{ type: "session", sessionId }] : [];
  if (error) {
    const message =
      (typeof error.message === "string" && error.message.trim()) || "Kiro CLI stream error";
    return [...sessionEvent, { type: "error", message }];
  }
  if (isKiroAcpAuthMethod(method)) {
    return [
      ...sessionEvent,
      {
        type: "error",
        message:
          "Kiro CLI requested host-mediated ACP auth (`_kiro/auth/getAccessToken`). Headless chat cannot answer that handshake. Run `kiro-cli login` or paste a KIRO_API_KEY.",
      },
    ];
  }
  if (method !== "session/update" && method !== "session/notification") return sessionEvent;
  const update = asRecord(params?.update) ?? params;
  if (!update) return sessionEvent;
  const parentToolCallId = parentCall(update) ?? (params && parentCall(params)) ?? parentCall(row);
  return parseSessionUpdate(parentToolCallId ? { ...update, parentToolCallId } : update, sessionId);
}

function parseSessionUpdate(
  update: Record<string, unknown>,
  sessionId?: string,
): ParsedKiroCliEvent[] {
  const sessionEvent: ParsedKiroCliEvent[] = sessionId ? [{ type: "session", sessionId }] : [];
  const kind = normalizeKind(
    (typeof update.sessionUpdate === "string" && update.sessionUpdate) ||
      (typeof update.type === "string" && update.type) ||
      "",
  );
  if (
    kind === "agentmessagechunk" ||
    kind === "agentmessage" ||
    kind === "messagechunk" ||
    kind === "usermessagechunk"
  ) {
    if (kind === "usermessagechunk") return sessionEvent;
    const text = textFromUpdate(update);
    const owner = parentCall(update);
    if (text && owner) return [...sessionEvent, { type: "text", text, partial: true, owner }];
    return text ? [...sessionEvent, { type: "text", text, partial: true }] : sessionEvent;
  }
  if (kind === "agentthoughtchunk" || kind === "thoughtchunk" || kind === "reasoning") {
    const text = textFromUpdate(update);
    return text ? [...sessionEvent, { type: "reasoning", text, partial: true }] : sessionEvent;
  }
  if (kind === "toolcall" || kind === "toolcallupdate") {
    const tool = parseV3ToolCall(update, kind === "toolcallupdate");
    return tool ? [...sessionEvent, tool] : sessionEvent;
  }
  if (kind === "sessioninfoupdate") {
    return [...sessionEvent, ...parseSessionInfoUpdate(update)];
  }
  return sessionEvent;
}

function parentCall(row: Record<string, unknown>): string | undefined {
  const meta = asRecord(row._meta);
  for (const source of [row, meta, asRecord(meta?.kiro), asRecord(row.metadata)]) {
    if (!source) continue;
    for (const key of [
      "parentToolCallId",
      "parent_tool_call_id",
      "parentToolUseId",
      "parent_tool_use_id",
    ]) {
      const value = source[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return undefined;
}

// Extract only displayable text from raw output. Opaque objects can include
// transport metadata that should never become transcript or trace content.
function rawToolText(value: unknown, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (Array.isArray(value))
    return (
      value
        .map((part) => rawToolText(part, depth + 1))
        .filter(Boolean)
        .join("\n") || undefined
    );
  const rec = asRecord(value);
  if (!rec || ["thinking", "reasoning", "thought"].includes(partKind(rec))) return undefined;
  for (const key of [
    "text",
    "summary",
    "content",
    "result",
    "output",
    "message",
    "response",
    "stdout",
    "stderr",
    "error",
  ]) {
    const text = rawToolText(rec[key], depth + 1);
    if (text) return text;
  }
  return undefined;
}

// Never copy opaque provider metadata into the trace. Empty ACP content
// (including []) can accompany a useful rawOutput.
function toolOutput(row: Record<string, unknown>) {
  const fields = ["content", "result", "output", "rawOutput", "raw_output"].filter(
    (key) => key in row,
  );
  const shape: KiroToolShape = { fields, hasMetadata: !!(row._meta || row.metadata) };
  for (const key of fields) {
    const value = row[key];
    if (value == null || (Array.isArray(value) && !value.length)) continue;
    const rec = asRecord(value);
    if (rec && !Object.keys(rec).length) continue;
    const raw = key === "rawOutput" || key === "raw_output";
    if (
      key === "content" &&
      Array.isArray(value) &&
      value.every((part) => !stringifyResultPart(part).trim()) &&
      fields.length > 1
    )
      continue;
    const text = raw ? rawToolText(value) : stringifyResult(value);
    const failed =
      raw && (rec?.isError === true || rec?.is_error === true || rec?.success === false);
    const output = failed ? JSON.stringify({ isError: true, output: text ?? "Tool failed" }) : text;
    if (!output?.trim()) continue;
    shape.selected = key;
    return { output, shape };
  }
  return { output: undefined, shape };
}

function parseV3ToolCall(
  update: Record<string, unknown>,
  isUpdate: boolean,
): ParsedKiroCliEvent | undefined {
  const statusRaw = typeof update.status === "string" ? update.status.toLowerCase() : "";
  const { output, shape } = toolOutput(update);
  const parentToolCallId = parentCall(update);
  const failed =
    statusRaw === "failed" ||
    statusRaw === "error" ||
    statusRaw === "cancelled" ||
    statusRaw === "canceled";
  const completed =
    failed ||
    statusRaw === "completed" ||
    statusRaw === "success" ||
    statusRaw === "done" ||
    (isUpdate &&
      Boolean(output) &&
      statusRaw !== "pending" &&
      normalizeKind(statusRaw) !== "inprogress" &&
      statusRaw !== "running");
  const name = kiroToolName(update);
  const mappedName = CLI_TOOL_NAMES[name] ?? name;
  // Prefer ACP toolCallId. Envelope `id` is often the update message id; streamKiroCli
  // collapses those onto the running chip with the same command/path fingerprint.
  const id =
    (typeof update.toolCallId === "string" && update.toolCallId.trim()) ||
    (typeof update.tool_call_id === "string" && update.tool_call_id.trim()) ||
    (typeof update.id === "string" && update.id.trim()) ||
    mappedName;
  const args = mapKiroToolArgs(name, asObject(update.rawInput ?? update.input ?? update.arguments));
  const delegation = mappedName === "general-task-execution" || mappedName === "context-gatherer";
  return {
    type: "tool_call",
    id,
    name: mappedName,
    explicitId: Boolean(update.toolCallId || update.tool_call_id),
    ...(!completed && output && !delegation ? { pendingOutput: output } : {}),
    ...(parentToolCallId ? { parentToolCallId } : {}),
    ...(completed || parentToolCallId || delegation ? { kiroTool: shape } : {}),
    ...(!completed && delegation && output ? { subagentProgress: output } : {}),
    status: completed ? "completed" : "running",
    arguments: args,
    ...(completed
      ? {
          result: failed ? JSON.stringify({ isError: true, output: output ?? statusRaw }) : output,
        }
      : {}),
  };
}

function kiroToolName(update: Record<string, unknown>): string {
  const meta = asRecord(asRecord(update._meta)?.kiro) ?? asRecord(update._meta);
  const raw = asRecord(update.rawInput) ?? asRecord(update.input) ?? asRecord(update.arguments);
  if (
    typeof raw?.prompt === "string" &&
    (raw.name === "general-task-execution" || raw.name === "context-gatherer")
  )
    return raw.name;
  const fromMeta = typeof meta?.toolName === "string" ? meta.toolName.trim() : "";
  const fromUpdate =
    (typeof update.name === "string" && update.name.trim()) ||
    (typeof update.kind === "string" && update.kind.trim()) ||
    "";
  // Subagents such as context-gatherer put the tool id on rawInput.name.
  const fromRaw =
    raw &&
    typeof raw.name === "string" &&
    raw.name.trim() &&
    typeof raw.path !== "string" &&
    typeof raw.command !== "string"
      ? raw.name.trim()
      : "";
  if (fromMeta || fromUpdate || fromRaw) return fromMeta || fromUpdate || fromRaw;
  if (!raw) return "tool";
  if (typeof raw.command === "string" && raw.command.trim()) return "executeCommand";
  if (typeof raw.query === "string" || typeof raw.pattern === "string") return "search";
  if (typeof raw.path === "string" && raw.path.trim()) {
    if (typeof raw.oldStr === "string" || typeof raw.newStr === "string") return "strReplace";
    if (typeof raw.text === "string" || typeof raw.content === "string") return "fsWrite";
    return "fsRead";
  }
  return "tool";
}

function parseSessionInfoUpdate(update: Record<string, unknown>): ParsedKiroCliEvent[] {
  const meta = asRecord(asRecord(update._meta)?.kiro) ?? asRecord(update._meta);
  const displayError = asRecord(meta?.displayError) ?? asRecord(update.displayError);
  const kind = normalizeKind(
    (typeof meta?.kind === "string" && meta.kind) ||
      (typeof update.kind === "string" && update.kind) ||
      "",
  );
  if (kind === "displayerror" || displayError) {
    const message =
      (displayError && typeof displayError.message === "string" && displayError.message.trim()) ||
      (typeof meta?.message === "string" && meta.message.trim()) ||
      "Kiro CLI stream error";
    return [{ type: "error", message }];
  }
  return [];
}

function textFromUpdate(update: Record<string, unknown>): string {
  if (typeof update.text === "string" && update.text) return update.text;
  const content = update.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textFromPart).join("");
  const rec = asRecord(content);
  if (!rec) return "";
  if (typeof rec.text === "string") return rec.text;
  if (typeof rec.data === "string") return rec.data;
  return "";
}

function parseAssistantRow(row: Record<string, unknown>): ParsedKiroCliEvent[] {
  const events: ParsedKiroCliEvent[] = [];
  const payload = asRecord(row.message) ?? asRecord(row.data) ?? row;
  const rawContent = payload.content ?? row.content;
  if (typeof rawContent === "string" && rawContent) {
    events.push({ type: "text", text: rawContent });
  } else if (typeof row.text === "string" && row.text) {
    events.push({ type: "text", text: row.text });
  }
  const parts = Array.isArray(rawContent) ? rawContent : [];
  const thinking = parts.map(thinkingFromPart).join("");
  if (thinking) events.push({ type: "reasoning", text: thinking });
  const text = parts.map(textFromPart).join("");
  if (text) events.push({ type: "text", text });
  for (const part of parts) {
    const rec = asRecord(part);
    if (!rec) continue;
    const kind = partKind(rec);
    if (kind !== "tooluse") continue;
    const mapped = parseStandaloneToolUse(standaloneData(rec, row));
    if (mapped) events.push(mapped);
  }
  return events;
}

function parseUserRow(row: Record<string, unknown>): ParsedKiroCliEvent[] {
  const events: ParsedKiroCliEvent[] = [];
  const payload = asRecord(row.message) ?? asRecord(row.data) ?? row;
  const parts = Array.isArray(payload.content)
    ? payload.content
    : Array.isArray(row.content)
      ? row.content
      : [];
  for (const part of parts) {
    const rec = asRecord(part);
    if (!rec) continue;
    const kind = partKind(rec);
    if (kind && kind !== "toolresult") continue;
    const mapped = parseStandaloneToolResult(standaloneData(rec, row));
    if (mapped) events.push(mapped);
  }
  return events;
}

function partKind(rec: Record<string, unknown>): string {
  if (typeof rec.type === "string" && rec.type.trim()) return normalizeKind(rec.type);
  if (typeof rec.kind === "string" && rec.kind.trim()) return normalizeKind(rec.kind);
  return "";
}

function textFromPart(part: unknown): string {
  if (typeof part === "string") return part;
  const rec = asRecord(part);
  if (!rec) return "";
  const kind = partKind(rec);
  if (kind && kind !== "text" && kind !== "outputtext") return "";
  if (typeof rec.text === "string") return rec.text;
  if (typeof rec.data === "string") return rec.data;
  const nested = asRecord(rec.data);
  return nested && typeof nested.text === "string" ? nested.text : "";
}

function thinkingFromPart(part: unknown): string {
  const rec = asRecord(part);
  if (!rec) return "";
  if (typeof rec.thinking === "string") return rec.thinking;
  const kind = partKind(rec);
  if (kind !== "thinking" && kind !== "reasoning" && kind !== "thinkingdelta") return "";
  if (typeof rec.text === "string") return rec.text;
  return typeof rec.data === "string" ? rec.data : "";
}

function standaloneData(row: Record<string, unknown>, envelope?: Record<string, unknown>) {
  const data = asRecord(row.data) ?? row;
  const parentToolCallId =
    parentCall(data) ?? parentCall(row) ?? (envelope && parentCall(envelope));
  return parentToolCallId ? { ...data, parentToolCallId } : data;
}

function parseStandaloneToolUse(rec: Record<string, unknown>): ParsedKiroCliEvent | undefined {
  const id =
    (typeof rec.id === "string" && rec.id) ||
    (typeof rec.toolUseId === "string" && rec.toolUseId) ||
    (typeof rec.tool_use_id === "string" && rec.tool_use_id) ||
    "";
  const name = typeof rec.name === "string" ? rec.name : "tool";
  return {
    type: "tool_call",
    id: id || name,
    parentToolCallId: parentCall(rec),
    name: CLI_TOOL_NAMES[name] ?? name,
    status: "running",
    arguments: mapKiroToolArgs(name, asObject(rec.input ?? rec.arguments ?? rec.params)),
  };
}

function parseStandaloneToolResult(rec: Record<string, unknown>): ParsedKiroCliEvent | undefined {
  const id =
    (typeof rec.tool_use_id === "string" && rec.tool_use_id) ||
    (typeof rec.toolUseId === "string" && rec.toolUseId) ||
    (typeof rec.id === "string" && rec.id) ||
    "";
  if (!id) return undefined;
  const { output, shape } = toolOutput(rec);
  return {
    type: "tool_call",
    parentToolCallId: parentCall(rec),
    kiroTool: shape,
    id,
    name: "tool",
    status: "completed",
    arguments: {},
    result: output,
  };
}

function parseStreamEvent(row: Record<string, unknown>): ParsedKiroCliEvent[] {
  const event = asRecord(row.event);
  const delta = asRecord(event?.delta) ?? asRecord(row.delta);
  if (!delta) return [];
  const deltaType = partKind(delta);
  if (
    (deltaType === "textdelta" || deltaType === "text") &&
    typeof delta.text === "string" &&
    delta.text
  ) {
    return [{ type: "text", text: delta.text, partial: true }];
  }
  if (deltaType === "text" && typeof delta.data === "string" && delta.data) {
    return [{ type: "text", text: delta.data, partial: true }];
  }
  const thinking =
    (typeof delta.thinking === "string" && delta.thinking) ||
    (deltaType === "thinkingdelta" && typeof delta.text === "string" && delta.text) ||
    (deltaType === "thinkingdelta" && typeof delta.data === "string" && delta.data) ||
    "";
  if ((deltaType === "thinkingdelta" || deltaType === "thinking") && thinking) {
    return [{ type: "reasoning", text: thinking, partial: true }];
  }
  return [];
}

function publicKiroCliEvent(event: ParsedKiroCliEvent): KiroCliEvent {
  const rest = { ...event };
  delete rest.partial;
  delete rest.owner;
  delete rest.pendingOutput;
  delete rest.explicitId;
  return rest;
}

export function parseKiroCliLine(line: string): KiroCliEvent | undefined {
  return parseKiroCliEvents(line)[0];
}

export async function* streamKiroCli(input: {
  provider: AiProvider;
  prompt: string;
  workspace: string;
  model?: string;
  resume?: string;
  mode?: "agent" | "plan";
  webSearch?: boolean;
  review?: boolean;
  gitMcpUrl?: string;
  /** The child's environment before the provider key is added; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  spawnFn?: KiroCliSpawner;
}): AsyncGenerator<KiroCliEvent> {
  const argv = buildKiroCliArgv(input);
  const spawnFn = input.spawnFn ?? spawnKiroCli;
  let handle;
  try {
    handle = spawnFn({
      command: argv.command,
      args: argv.args,
      cwd: argv.cwd,
      env: argv.env,
      signal: input.signal,
    });
  } catch (err) {
    throw rewriteSpawnError(err, argv.command);
  }
  let streamedText = false;
  let streamedReasoning = false;
  let streamedTools = false;
  let sawTerminal = false;
  const toolNames = new Map<string, string>();
  const parents = new Map<string, string>();
  const toolIdsByFingerprint = new Map<string, string>();
  const publish = (event: ParsedKiroCliEvent): KiroCliEvent | undefined => {
    if (event.type === "text" && event.owner) {
      const name = toolNames.get(event.owner);
      if (name === "general-task-execution" || name === "context-gatherer") {
        return {
          type: "tool_call",
          id: event.owner,
          name,
          status: "running",
          arguments: {},
          subagentProgress: event.text,
        };
      }
    }
    if (event.type === "tool_call") {
      streamedTools = true;
      const owner = event.parentToolCallId ?? parents.get(event.id);
      const rawFingerprint = kiroToolFingerprint(event.arguments);
      const fingerprint = rawFingerprint && JSON.stringify([owner, rawFingerprint]);
      const known = fingerprint ? toolIdsByFingerprint.get(fingerprint) : undefined;
      if (!event.explicitId && known && event.id !== known) {
        event.id = known;
        event.name = toolNames.get(known) ?? event.name;
      }
      if (owner) {
        parents.set(event.id, owner);
        event.parentToolCallId = owner;
      }
      const previousName = toolNames.get(event.id);
      if (previousName === "general-task-execution" || previousName === "context-gatherer") {
        event.name = previousName;
        if (event.pendingOutput) event.subagentProgress = event.pendingOutput;
      }
      if (event.id && event.name && event.name !== "tool") {
        toolNames.set(event.id, event.name);
        if (fingerprint) {
          if (event.status === "completed") toolIdsByFingerprint.delete(fingerprint);
          else toolIdsByFingerprint.set(fingerprint, event.id);
        }
      } else if (event.id) {
        event.name = toolNames.get(event.id) ?? event.name;
      }
      if (event.status === "completed" && event.id) {
        event.name = toolNames.get(event.id) ?? event.name;
      }
    }
    if (event.type === "text" && !event.partial && streamedText) return undefined;
    if (event.type === "reasoning" && !event.partial && streamedReasoning) return undefined;
    if (event.type === "text") streamedText = true;
    if (event.type === "reasoning") streamedReasoning = true;
    const published = publicKiroCliEvent(event);
    if (published.type === "result" || published.type === "error") sawTerminal = true;
    if (published.type === "result" && published.text && streamedText) {
      return { ...published, text: undefined };
    }
    return published;
  };
  yield* streamCliLines({
    command: argv.command,
    handle,
    signal: input.signal,
    rewriteError: rewriteSpawnError,
    onLine: (line) => {
      const events: KiroCliEvent[] = [];
      for (const event of parseKiroCliEventsRaw(line)) {
        const published = publish(event);
        if (published) events.push(published);
      }
      return { events, stop: sawTerminal };
    },
    reap: () => reapCliProcess(handle, KIRO_EXIT_GRACE_MS, "Kiro CLI did not exit"),
    afterReap: (done, { sawTerminal: terminal }) => {
      if (terminal) return [];
      const extra: KiroCliEvent[] = [];
      if (!streamedText && !streamedTools) {
        for (const line of done.stderr.split(/\r?\n/)) {
          for (const event of parseKiroCliEventsRaw(line)) {
            const published = publish(event);
            if (published) extra.push(published);
          }
        }
      }
      if (!sawTerminal && !streamedText && !streamedTools) {
        extra.push({ type: "error", message: kiroEmptyReplyMessage(done.stderr, done.code) });
      }
      return extra;
    },
    doneEvent: { type: "done" },
  });
}

export function spawnKiroCli(req: Parameters<KiroCliSpawner>[0]) {
  return spawnCursorCli(req);
}

/**
 * Ask the installed CLI which models this account can use
 * (`kiro-cli chat --list-models --format json`). Falls back to the saved list,
 * then the built-in catalog, when the CLI is missing, logged out or too old.
 */
export async function listKiroCliModels(
  provider: AiProvider,
  spawnFn: KiroCliSpawner = spawnKiroCli,
): Promise<string[]> {
  const live = await listKiroCliModelsFromCli(provider, spawnFn).catch(() => []);
  if (live.length) return withAuto(live);
  const saved = provider.models.filter((id) => id.trim());
  return saved.length ? [...saved] : [...KIRO_CLI_MODELS];
}

function withAuto(ids: string[]): string[] {
  return ["auto", ...ids.filter((id) => id !== "auto")];
}

async function listKiroCliModelsFromCli(
  provider: AiProvider,
  spawnFn: KiroCliSpawner,
): Promise<string[]> {
  const { command, prefixArgs } = resolveKiroCliCommand(provider);
  const apiKey = provider.apiKey?.trim();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    ...(apiKey && !apiKey.includes("•") ? { KIRO_API_KEY: apiKey } : {}),
  };
  const attempts = [
    [...prefixArgs, "chat", "--list-models", "--format", "json"],
    [...prefixArgs, "chat", "--list-models"],
  ];
  for (const args of attempts) {
    const probe = await runKiroProbe(spawnFn, { command, args, cwd: process.cwd(), env });
    if (probe.code !== 0) continue;
    const ids = parseKiroCliModelIds(probe.stdout);
    if (ids.length) return ids;
  }
  return [];
}

const KIRO_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

function kiroModelIdOf(row: unknown): string | undefined {
  if (typeof row === "string") return row.trim() || undefined;
  if (!row || typeof row !== "object") return undefined;
  const obj = row as Record<string, unknown>;
  for (const key of ["model_id", "modelId", "id", "model_name", "modelName", "name"]) {
    const value = obj[key];
    if (typeof value === "string" && KIRO_MODEL_ID_RE.test(value.trim())) return value.trim();
  }
  return undefined;
}

function kiroModelIdsFromJson(json: unknown): string[] {
  if (Array.isArray(json)) {
    return [...new Set(json.map(kiroModelIdOf).filter((id): id is string => Boolean(id)))];
  }
  if (!json || typeof json !== "object") return [];
  const obj = json as Record<string, unknown>;
  for (const key of ["models", "available_models", "availableModels", "data", "items"]) {
    const ids = kiroModelIdsFromJson(obj[key]);
    if (ids.length) return ids;
  }
  return [];
}

/** Parse `kiro-cli chat --list-models` output (JSON or plain text). */
export function parseKiroCliModelIds(text: string): string[] {
  // eslint-disable-next-line no-control-regex
  const trimmed = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trim();
  if (!trimmed) return [];
  try {
    const ids = kiroModelIdsFromJson(JSON.parse(trimmed));
    if (ids.length) return ids;
  } catch {
    /* plain text below */
  }
  const ids: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const raw = line.replace(/^[\s*>•\-✓✔]+/, "").trim();
    if (!raw || /^(available|tip|usage|note)\b/i.test(raw) || raw.endsWith(":")) continue;
    const token = raw.split(/\s+/)[0] ?? "";
    if (!KIRO_MODEL_ID_RE.test(token) || !/[\d.-]/.test(token)) {
      if (token !== "auto") continue;
    }
    if (!ids.includes(token)) ids.push(token);
  }
  return ids;
}

export async function checkKiroCli(
  provider: Pick<AiProvider, "baseUrl" | "apiKey">,
  spawnFn: KiroCliSpawner = spawnKiroCli,
): Promise<KiroCliHealth> {
  const { command, prefixArgs } = resolveKiroCliCommand(provider);
  // Health checks run an executable selected by configuration. Never expose a
  // provider secret to that executable, even when it is a custom wrapper.
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.KIRO_API_KEY;
  const versionProbe = await runKiroProbe(spawnFn, {
    command,
    args: [...prefixArgs, "--version"],
    cwd: process.cwd(),
    env,
  });
  const version = parseKiroVersion(versionProbe.stdout) ?? parseKiroVersion(versionProbe.stderr);
  if (versionProbe.code !== 0) {
    return {
      ok: false,
      command,
      ...(version ? { version } : {}),
      authenticated: false,
      authMode: "missing",
      message: `Kiro CLI is unavailable or failed its version check. Install from cli.kiro.dev and ensure \`${command}\` is on PATH.`,
    };
  }

  const hasApiKey = Boolean(provider.apiKey?.trim() && !provider.apiKey.includes("•"));
  if (hasApiKey) {
    return {
      ok: true,
      command,
      ...(version ? { version } : {}),
      authenticated: false,
      authMode: "api-key",
    };
  }

  const loginProbe = await runKiroProbe(spawnFn, {
    command,
    args: [...prefixArgs, "whoami", "--format", "json"],
    cwd: process.cwd(),
    env,
  });
  if (loginProbe.code === 0) {
    const authMode = parseKiroAuthMethod(`${loginProbe.stdout}\n${loginProbe.stderr}`);
    return {
      ok: true,
      command,
      ...(version ? { version } : {}),
      authenticated: true,
      authMode: authMode === "missing" ? "account" : authMode,
    };
  }
  return {
    ok: false,
    command,
    ...(version ? { version } : {}),
    authenticated: false,
    authMode: "missing",
    message: "Kiro CLI is not authenticated. Run `kiro-cli login` or paste a KIRO_API_KEY.",
  };
}

async function runKiroProbe(
  spawnFn: KiroCliSpawner,
  req: Parameters<KiroCliSpawner>[0],
): Promise<{ code: number; stdout: string; stderr: string }> {
  let handle;
  try {
    handle = spawnFn(req);
  } catch (err) {
    throw rewriteSpawnError(err, req.command);
  }
  try {
    const lines: string[] = [];
    const collect = (async () => {
      for await (const line of handle.lines) lines.push(line);
      return handle.wait();
    })();
    const result = await Promise.race([
      collect,
      delay(KIRO_HEALTH_TIMEOUT_MS).then(() => {
        throw new ProviderError("Kiro CLI health check timed out.");
      }),
    ]);
    return { code: result.code, stdout: lines.join("\n"), stderr: result.stderr };
  } catch (err) {
    throw rewriteSpawnError(err, req.command);
  } finally {
    handle.kill?.();
  }
}

function parseKiroVersion(text: string): string | undefined {
  const match = text.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/);
  return match?.[1];
}

function parseKiroAuthMethod(text: string): KiroCliAuthMode {
  const json = parseJsonObject(text);
  const method =
    (typeof json?.authMethod === "string" && json.authMethod) ||
    (typeof json?.auth_method === "string" && json.auth_method) ||
    (typeof json?.authType === "string" && json.authType) ||
    (typeof json?.auth_type === "string" && json.auth_type) ||
    "";
  if (method === "api_key" || method === "api-key" || method === "apiKey") return "api-key";
  if (
    method === "builder_id" ||
    method === "builder-id" ||
    method === "identity_center" ||
    method === "sso" ||
    method === "social" ||
    method === "google" ||
    method === "github"
  ) {
    return "account";
  }
  if (json?.loggedIn === true || json?.authenticated === true) return "account";
  if (/(?:not|no)\s+(?:logged|auth)|logged\s+out|authentication\s+required/i.test(text)) {
    return "missing";
  }
  if (/logged\s+in|authenticated|builder id|identity center/i.test(text)) return "account";
  return "missing";
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  for (const chunk of text.split(/\n+/)) {
    const trimmed = chunk.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* keep scanning */
    }
  }
  return undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function sessionIdFromRow(row: Record<string, unknown>): string | undefined {
  const nested = [row, asRecord(row.data), asRecord(row.params), asRecord(row.result)];
  for (const rec of nested) {
    if (!rec) continue;
    const id =
      (typeof rec.session_id === "string" && rec.session_id.trim()) ||
      (typeof rec.sessionId === "string" && rec.sessionId.trim()) ||
      (typeof rec.conversation_id === "string" && rec.conversation_id.trim()) ||
      (typeof rec.conversationId === "string" && rec.conversationId.trim()) ||
      (typeof rec.resume_id === "string" && rec.resume_id.trim()) ||
      "";
    if (id) return id;
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asObject(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? {};
}

function stripFileUrl(value: string): string {
  return value.replace(/^file:\/\//i, "");
}

function kiroToolFingerprint(args?: Record<string, unknown>): string {
  if (!args) return "";
  const parts = [args.command, args.path, args.pattern, args.query, args.oldStr, args.text]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => stripFileUrl(value.trim()));
  return parts.join("\n");
}

function mapKiroToolArgs(name: string, input: Record<string, unknown>): Record<string, unknown> {
  const pathRaw =
    (typeof input.file_path === "string" && input.file_path) ||
    (typeof input.path === "string" && input.path) ||
    (typeof input.target_file === "string" && input.target_file) ||
    undefined;
  const path = pathRaw ? stripFileUrl(pathRaw) : undefined;
  const mappedName = CLI_TOOL_NAMES[name] ?? name;
  if (
    mappedName === "file_read" ||
    mappedName === "file_write" ||
    mappedName === "file_list" ||
    mappedName === "apply_patch" ||
    name === "Read" ||
    name === "Write" ||
    name === "LS" ||
    name === "Delete"
  ) {
    const next: Record<string, unknown> = path ? { ...input, path } : { ...input };
    if (
      mappedName === "file_write" &&
      typeof next.text === "string" &&
      typeof next.content !== "string"
    ) {
      next.content = next.text;
    }
    return next;
  }
  if (mappedName === "grep" || name === "Grep" || name === "search") {
    return {
      ...input,
      pattern: input.pattern ?? input.query,
      ...(path ? { path } : {}),
      glob: input.glob ?? input.includePattern,
    };
  }
  return path ? { ...input, path } : input;
}

function stringifyKiroDiff(rec: Record<string, unknown>): string {
  const path = typeof rec.path === "string" && rec.path.trim() ? stripFileUrl(rec.path.trim()) : "";
  return path ? `updated ${path}` : "updated file";
}

function stringifyResultPart(part: unknown): string {
  const direct = textFromPart(part);
  if (direct) return direct;
  const rec = asRecord(part);
  if (!rec) return "";
  const kind = partKind(rec);
  if (kind === "content") return stringifyResult(rec.content ?? rec.text) ?? "";
  if (kind === "diff") return stringifyKiroDiff(rec);
  if (kind === "toolresult") return stringifyResult(rec.data) ?? "";
  if (Array.isArray(rec.content)) return stringifyResult(rec.content) ?? "";
  const nested = asRecord(rec.content);
  if (nested) return stringifyResult(nested) ?? "";
  return "";
}

function stringifyResult(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const texts = value.map(stringifyResultPart).filter(Boolean);
    if (texts.length) return texts.join("\n");
  }
  const rec = asRecord(value);
  if (rec) {
    const part = stringifyResultPart(rec);
    if (part) return part;
    if (Array.isArray(rec.content)) {
      const nested = stringifyResult(rec.content);
      if (nested) return nested;
    }
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isKiroAcpAuthMethod(method: string): boolean {
  const normalized = normalizeKind(method);
  return (
    method === "_kiro/auth/getAccessToken" ||
    normalized === "kiroauthgetaccesstoken" ||
    normalized === "authgetaccesstoken"
  );
}

function stripKiroAnsi(text: string): string {
  // ESC is data, not a regex literal, so no-control-regex does not flag it.
  return text.replace(new RegExp(`${"\u001b"}\\[[0-9;]*m`, "g"), "");
}

function isKiroDiagnosticLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^\[(?:INFO|DEBUG|TRACE|LOG)\]/i.test(trimmed)) return true;
  if (/\bkas\.server\.starting\b/i.test(trimmed)) return true;
  if (/\bacp\.(?:content_collection|remote_sessions)\b/i.test(trimmed)) return true;
  return false;
}

function clipKiroError(text: string, max = 280): string {
  const useful = stripKiroAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isKiroDiagnosticLine(line));
  const trimmed = useful.join("\n").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max).trimEnd()}…`;
}

function kiroEmptyReplyMessage(stderr: string, code: number): string {
  const detail = clipKiroError(stderr);
  if (code !== 0) return `Kiro CLI failed: ${detail || `exit ${code}`}`;
  if (detail) return `Kiro CLI finished without a reply: ${detail}`;
  if (/acp-callback|_kiro\/auth\/getAccessToken/i.test(stderr)) {
    return "Kiro CLI finished without a reply. V3 started KAS with host-mediated ACP auth but emitted no stream-json. Run `kiro-cli login` or paste a KIRO_API_KEY.";
  }
  if (/kas\.server\.starting/i.test(stderr)) {
    return "Kiro CLI finished without a reply. V3 started KAS but emitted no stream-json. Run `kiro-cli login` or paste a KIRO_API_KEY.";
  }
  return "Kiro CLI finished without a reply.";
}

function readUsage(row: Record<string, unknown>): TokenUsageEvent | undefined {
  const usage = asRecord(row.usage);
  if (!usage) return undefined;
  const read = readTokenUsage(usage);
  if (read) return read;
  const input = num(row.input_tokens);
  const output = num(row.output_tokens);
  if (input == null && output == null) return undefined;
  return { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function rewriteSpawnError(err: unknown, command: string): ProviderError {
  if (err instanceof ProviderError) return err;
  const message = cursorCliSpawnFailureMessage(err, command)
    .replace(/Cursor CLI/g, "Kiro CLI")
    .replace("cursor.com/install", "cli.kiro.dev")
    .replace("cursor-agent.cmd", "kiro-cli");
  return new ProviderError(message);
}
