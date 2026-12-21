import {
  CODEX_CLI_BASE_URL,
  CODEX_CLI_MODELS,
  codexCliReasoningEfforts,
  isCodexCliBase,
  normalizeCodexCliModel,
  type CodexReasoningEffort,
  type AiProvider,
} from "@locus/shared";
import { cursorCliSpawnFailureMessage } from "@locus/shared/windowsCliSpawn";
import {
  spawnCursorCli,
  type CursorCliSpawnHandle,
  type CursorCliSpawnRequest,
  type CursorCliSpawner,
} from "./cursorCli.js";
import { ProviderError, readTokenUsage, type TokenUsageEvent } from "./types.js";
import { reapCliProcess, streamCliLines } from "./cliStream.js";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type CodexCliEvent =
  | { type: "session"; sessionId: string }
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | {
      type: "tool_call";
      id: string;
      name: string;
      status: "running" | "completed";
      arguments: Record<string, unknown>;
      result?: string;
    }
  | ({ type: "usage" } & CodexUsage)
  | {
      type: "result";
      status: string;
      text?: string;
      usage?: CodexUsage;
    }
  | { type: "error"; message: string; terminal?: boolean }
  | { type: "done" };

export type CodexCliSpawner = CursorCliSpawner;

/**
 * `turn.completed` usage sums every model call in the turn, so it cannot say how full the
 * context is. `contextTokens` / `window` come from Codex's rollout log (the last call's prompt
 * and `model_context_window`); `promptIsTotal` marks usage that has neither.
 */
export type CodexUsage = TokenUsageEvent & {
  window?: number;
  contextTokens?: number;
  promptIsTotal?: boolean;
};
export type CodexCliSpawnRequest = CursorCliSpawnRequest;
export type CodexCliSpawnHandle = CursorCliSpawnHandle;

export interface CodexCliArgv {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export type CodexCliAuthMode = "chatgpt" | "api-key" | "missing";

export type CodexMcpKind = "git" | "canvas" | "review";

export const CODEX_GIT_MCP_TOOLS = [
  "git_status",
  "git_diff",
  "git_log",
  "git_branch",
  "git_commit",
  "git_fetch",
  "git_push",
  "git_pr",
] as const;

export const CODEX_REVIEW_MCP_TOOLS = [
  "git_pr_list",
  "git_pr_get",
  "git_pr_loadpath",
  "git_pr_comment",
  "git_pr_review",
  "git_pr_checks",
  "git_pr_comments",
  "git_ci_logs",
] as const;

export function codexMcpEnabledTools(kind: CodexMcpKind = "git"): string[] {
  if (kind === "canvas") return ["playwright", ...CODEX_GIT_MCP_TOOLS];
  if (kind === "review") return [...CODEX_REVIEW_MCP_TOOLS];
  return ["git_clone", ...CODEX_GIT_MCP_TOOLS];
}

export type CodexCliHealth = {
  ok: boolean;
  command: string;
  version?: string;
  authenticated: boolean;
  authMode: CodexCliAuthMode;
  message?: string;
};

const CODEX_HEALTH_TIMEOUT_MS = 5_000;

export function resolveCodexCliCommand(
  provider: Pick<AiProvider, "baseUrl">,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; prefixArgs: string[] } {
  const explicit = provider.baseUrl?.trim();
  if (explicit && isCodexCliBinaryPath(explicit)) {
    return { command: explicit, prefixArgs: [] };
  }
  const fromEnv = (env.LOCUS_CODEX_CLI ?? env.CODEX_CLI ?? "").trim();
  if (fromEnv) return { command: fromEnv, prefixArgs: [] };
  return { command: "codex", prefixArgs: [] };
}

function isCodexCliBinaryPath(value: string): boolean {
  if (!value || isCodexCliBase(value) || value === CODEX_CLI_BASE_URL) return false;
  if (/^[A-Za-z]:[\\/]/.test(value)) return true;
  if (value.includes("://")) return false;
  return Boolean(value);
}

export function buildCodexCliArgv(input: {
  provider: Pick<AiProvider, "baseUrl" | "apiKey" | "extraHeaders">;
  prompt: string;
  workspace: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  resume?: string;
  mode?: "agent" | "plan";
  webSearch?: boolean;
  review?: boolean;
  /** Session-scoped Locus Git/canvas/review bridge; credentials remain in the control plane. */
  gitMcpUrl?: string;
  /** Design/Games/Assets get playwright; review gets git_pr_*; coding stays git-only. */
  mcpKind?: CodexMcpKind;
  env?: NodeJS.ProcessEnv;
}): CodexCliArgv {
  const env = input.env ?? process.env;
  const { command, prefixArgs } = resolveCodexCliCommand(input.provider, env);
  const resume = input.resume?.trim();
  const args = [...prefixArgs, "--cd", input.workspace];
  const mcpKind = input.mcpKind ?? (input.review ? "review" : "git");
  const gitMcpUrl = input.mode !== "plan" ? input.gitMcpUrl : undefined;
  if (gitMcpUrl) {
    args.push(
      "--config",
      `mcp_servers.locus_git.url=${JSON.stringify(gitMcpUrl)}`,
      "--config",
      "mcp_servers.locus_git.enabled=true",
      // The host turn runs non-interactively, while Locus still enforces its
      // own authorization, branch, and test gates for every Git operation.
      "--config",
      'mcp_servers.locus_git.default_tools_approval_mode="approve"',
      "--config",
      "mcp_servers.locus_git.required=true",
      "--config",
      `mcp_servers.locus_git.enabled_tools=${JSON.stringify(codexMcpEnabledTools(mcpKind))}`,
      // Push/PR includes the Locus test gate, which may take ten minutes.
      "--config",
      "mcp_servers.locus_git.tool_timeout_sec=900",
    );
  }
  if (input.webSearch === true && input.mode !== "plan") args.push("--search");
  if (input.mode === "plan" || input.review) {
    args.push("--sandbox", "read-only");
  } else {
    args.push("--sandbox", "workspace-write");
  }
  args.push("--ask-for-approval", "never", "exec");
  if (resume) args.push("resume", resume);
  args.push("--json", "--skip-git-repo-check");
  const model = input.model?.trim() ? normalizeCodexCliModel(input.model) : undefined;
  if (model) args.push("--model", model);
  const reasoningEffort = input.reasoningEffort;
  if (reasoningEffort && codexCliReasoningEfforts(model ?? "").includes(reasoningEffort)) {
    args.push("--config", `model_reasoning_effort="${reasoningEffort}"`);
  }
  const apiKey = input.provider.apiKey?.trim();
  args.push("--", input.prompt);
  return {
    command,
    args,
    cwd: input.workspace,
    env: {
      ...env,
      // Codex 0.17x `exec` reads CODEX_API_KEY; older releases read OPENAI_API_KEY.
      ...(apiKey && !apiKey.includes("•") ? { OPENAI_API_KEY: apiKey, CODEX_API_KEY: apiKey } : {}),
      // GPT-5.6 Codex CLI releases can omit dynamically registered MCP tools
      // from the callable namespace. The prompt uses this turn-scoped URL as
      // a JSON-RPC transport fallback while Locus still enforces every gate.
      ...(gitMcpUrl ? { LOCUS_GIT_MCP_URL: gitMcpUrl } : {}),
    },
  };
}

export async function checkCodexCli(
  provider: Pick<AiProvider, "baseUrl" | "apiKey">,
  spawnFn: CodexCliSpawner = spawnCodexCli,
): Promise<CodexCliHealth> {
  const { command, prefixArgs } = resolveCodexCliCommand(provider);
  // Health checks run an executable selected by configuration. Never expose a
  // provider secret to that executable, even when it is a custom wrapper.
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.OPENAI_API_KEY;
  const versionProbe = await runCodexProbe(spawnFn, {
    command,
    args: [...prefixArgs, "--version"],
    cwd: process.cwd(),
    env,
  });
  const version = parseCodexVersion(versionProbe.stdout) ?? parseCodexVersion(versionProbe.stderr);
  if (versionProbe.code !== 0) {
    return {
      ok: false,
      command,
      ...(version ? { version } : {}),
      authenticated: false,
      authMode: "missing",
      message: `Codex CLI is unavailable or failed its version check. Install Codex CLI and ensure \`${command}\` is on PATH.`,
    };
  }

  const hasApiKey = Boolean(provider.apiKey?.trim() && !provider.apiKey.includes("•"));
  const loginProbe = await runCodexProbe(spawnFn, {
    command,
    args: [...prefixArgs, "login", "status"],
    cwd: process.cwd(),
    env,
  });
  if (hasApiKey) {
    return {
      ok: true,
      command,
      ...(version ? { version } : {}),
      // Presence of a key is configuration, not proof that the key is valid.
      authenticated: false,
      authMode: "api-key",
    };
  }
  const loginOutput = `${loginProbe.stdout}\n${loginProbe.stderr}`;
  if (loginProbe.code === 0 && isPositiveCodexLoginStatus(loginOutput)) {
    return {
      ok: true,
      command,
      ...(version ? { version } : {}),
      authenticated: true,
      authMode: "chatgpt",
    };
  }
  return {
    ok: false,
    command,
    ...(version ? { version } : {}),
    authenticated: false,
    authMode: "missing",
    message: "Codex CLI is not authenticated. Run `codex login` or configure an API key.",
  };
}

export function parseCodexCliLine(line: string): CodexCliEvent | undefined {
  return parseCodexCliEvents(line)[0];
}

export function parseCodexCliEvents(line: string): CodexCliEvent[] {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(":")) return [];
  let data: unknown;
  try {
    data = JSON.parse(trimmed) as unknown;
  } catch {
    return [];
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const row = data as Record<string, unknown>;
  const type = typeof row.type === "string" ? row.type : "";
  if (type === "thread.started") {
    const sessionId = stringValue(row.thread_id) ?? stringValue(row.threadId);
    return sessionId ? [{ type: "session", sessionId }] : [];
  }
  if (type === "error" && isCodexRetryNotice(row)) return [];
  if (type === "turn.failed" || type === "error") {
    return [{ type: "error", message: errorMessage(row, "Codex CLI failed"), terminal: true }];
  }
  if (type === "turn.completed") {
    const read = readTokenUsage(row.usage);
    const usage: CodexUsage | undefined = read ? { ...read, promptIsTotal: true } : undefined;
    return [
      ...(usage ? [{ type: "usage" as const, ...usage }] : []),
      { type: "result", status: "FINISHED", ...(usage ? { usage } : {}) },
    ];
  }
  if (type !== "item.started" && type !== "item.updated" && type !== "item.completed") return [];
  const item = asRecord(row.item);
  if (!item) return [];
  const itemType = stringValue(item.type) ?? "";
  if (itemType === "agent_message") {
    if (type !== "item.completed") return [];
    const text = itemText(item);
    return text ? [{ type: "text", text }] : [];
  }
  if (itemType === "reasoning") {
    const text = itemText(item);
    return text ? [{ type: "reasoning", text }] : [];
  }
  const tool = codexToolCall(item, type === "item.completed");
  return tool ? [tool] : [];
}

function codexToolCall(
  item: Record<string, unknown>,
  completed: boolean,
): CodexCliEvent | undefined {
  const itemType = stringValue(item.type) ?? "";
  const name = codexToolName(itemType, item);
  if (!name) return undefined;
  const id = stringValue(item.id) ?? stringValue(item.call_id) ?? `${itemType}:${name}`;
  const argumentsValue = codexToolArguments(itemType, item);
  const result = completed ? codexToolResult(item) : undefined;
  return {
    type: "tool_call",
    id,
    name,
    status: completed ? "completed" : "running",
    arguments: argumentsValue,
    ...(result !== undefined ? { result } : {}),
  };
}

function codexToolName(itemType: string, item: Record<string, unknown>): string | undefined {
  if (itemType === "command_execution") return "exec";
  if (itemType === "file_change") return "apply_patch";
  if (itemType === "mcp_tool_call") {
    return stringValue(item.tool) ?? stringValue(item.name) ?? "tool";
  }
  if (itemType === "web_search") return "websearch";
  if (itemType === "todo_list") return "task_list";
  return undefined;
}

function codexToolArguments(
  itemType: string,
  item: Record<string, unknown>,
): Record<string, unknown> {
  if (itemType === "command_execution") {
    return { command: commandValue(item.command) };
  }
  if (itemType === "file_change") {
    const changes = normalizeCodexFileChanges(item.changes);
    const path = changes[0]?.path;
    return {
      changes,
      ...(path ? { path } : {}),
    };
  }
  return asObject(parseMaybeJson(item.arguments ?? item.input ?? item.params ?? item.changes));
}

function normalizeCodexFileChanges(
  value: unknown,
): Array<{ path: string; kind: "add" | "update" | "delete" }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ path: string; kind: "add" | "update" | "delete" }> = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const path = stringValue(rec.path);
    const kind = stringValue(rec.kind)?.toLowerCase();
    if (!path || (kind !== "add" && kind !== "update" && kind !== "delete")) continue;
    out.push({ path, kind });
  }
  return out;
}

function commandValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim())
      .join(" ");
  }
  return "";
}

function codexToolResult(item: Record<string, unknown>): string | undefined {
  if (item.type === "command_execution") {
    return stringify({
      output: item.aggregated_output ?? item.output,
      exit_code: item.exit_code ?? item.exitCode,
    });
  }
  if (item.type === "file_change") {
    return stringify({
      changes: normalizeCodexFileChanges(item.changes),
      status: stringValue(item.status) ?? "completed",
    });
  }
  const value = item.result ?? item.output ?? item.error;
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  return stringify(value);
}

function itemText(item: Record<string, unknown>): string {
  const direct = stringValue(item.text);
  if (direct) return direct;
  const summary = item.summary;
  if (Array.isArray(summary)) {
    return summary
      .map((part) => (typeof part === "string" ? part : (stringValue(asRecord(part)?.text) ?? "")))
      .join("");
  }
  const content = item.content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : (stringValue(asRecord(part)?.text) ?? "")))
      .join("");
  }
  return "";
}

/**
 * Codex reports each stream retry as a top-level `error` line ("Reconnecting... 1/5 (...)")
 * and keeps going; only `turn.failed` or a final error ends the turn.
 */
function isCodexRetryNotice(row: Record<string, unknown>): boolean {
  return /^Reconnecting\.\.\.\s*\d+\/\d+/i.test(errorMessage(row, ""));
}

function errorMessage(row: Record<string, unknown>, fallback: string): string {
  const error = asRecord(row.error);
  return stringValue(error?.message) ?? stringValue(row.message) ?? fallback;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asObject(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? (value == null ? {} : { value });
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Codex retries a silent model stream itself (5 minutes each, with a `Reconnecting...` line
 * per retry), so ten quiet minutes with no tool running means it is stuck, not thinking.
 */
export const CODEX_IDLE_TIMEOUT_MS = 10 * 60_000;
/** Above the 900 s Locus Git tool timeout (the push/PR test gate) passed to Codex. */
export const CODEX_TOOL_IDLE_TIMEOUT_MS = 20 * 60_000;

function codexIdleMessage(ms: number, stderr: string): string {
  const minutes = Math.round(ms / 60_000);
  const tail = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Reading additional input from stdin/i.test(line))
    .slice(-6)
    .join("\n");
  return [
    `Codex CLI stopped: it wrote nothing for ${minutes} minute${minutes === 1 ? "" : "s"} and was ended.`,
    tail ? `Last Codex output:\n${tail}` : "Codex printed nothing to stderr either.",
  ].join("\n");
}

export async function* streamCodexCli(input: {
  provider: AiProvider;
  prompt: string;
  workspace: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  resume?: string;
  mode?: "agent" | "plan";
  webSearch?: boolean;
  review?: boolean;
  gitMcpUrl?: string;
  mcpKind?: CodexMcpKind;
  /** The child's environment before the provider key is added; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  spawnFn?: CodexCliSpawner;
  /** Silence on stdout, with no tool running, before Codex is stopped as wedged. */
  idleTimeoutMs?: number;
  /** Silence on stdout while a Codex tool call is running. */
  toolIdleTimeoutMs?: number;
  /** Read the last call's prompt size and window for a thread; defaults to Codex's rollout log. */
  readRolloutContext?: (threadId: string) => Promise<CodexRolloutContext | undefined>;
}): AsyncGenerator<CodexCliEvent> {
  const argv = buildCodexCliArgv(input);
  const spawnFn = input.spawnFn ?? spawnCodexCli;
  let handle: CodexCliSpawnHandle;
  try {
    handle = spawnFn({
      command: argv.command,
      args: argv.args,
      cwd: argv.cwd,
      env: argv.env,
      signal: input.signal,
    });
  } catch (err) {
    throw rewriteCodexSpawnError(err, argv.command);
  }
  const runningTools = new Set<string>();
  const idleMs = input.idleTimeoutMs ?? CODEX_IDLE_TIMEOUT_MS;
  const toolIdleMs = input.toolIdleTimeoutMs ?? CODEX_TOOL_IDLE_TIMEOUT_MS;
  const readRollout = input.readRolloutContext ?? defaultReadRolloutContext(argv.env);
  let threadId = input.resume;
  let rollout: CodexRolloutContext | undefined;
  let rolloutRead = false;
  for await (const event of codexLines()) {
    if (event.type === "session") threadId = event.sessionId;
    if ((event.type === "usage" || event.type === "result") && threadId) {
      if (!rolloutRead) {
        rolloutRead = true;
        rollout = await readRollout(threadId).catch(() => undefined);
      }
      if (event.type === "usage") {
        yield withRolloutContext(event, rollout);
        continue;
      }
      if (event.usage) {
        yield { ...event, usage: withRolloutContext(event.usage, rollout) };
        continue;
      }
    }
    yield event;
  }

  function codexLines() {
    return streamCliLines<CodexCliEvent>({
      command: argv.command,
      handle,
      signal: input.signal,
      rewriteError: rewriteCodexSpawnError,
      idleTimeoutMs: () => (runningTools.size ? toolIdleMs : idleMs),
      idleEvent: (ms, done) => ({
        type: "error",
        message: codexIdleMessage(ms, done.stderr),
      }),
      onLine: (line) => {
        const events: CodexCliEvent[] = [];
        let stop = false;
        for (const event of parseCodexCliEvents(line)) {
          if (event.type === "result" || (event.type === "error" && event.terminal)) stop = true;
          if (event.type === "tool_call") {
            if (event.status === "running") runningTools.add(event.id);
            else runningTools.delete(event.id);
          }
          events.push(event);
        }
        return { events, stop };
      },
      reap: () => reapCliProcess(handle, 5_000, "Codex CLI did not exit"),
      failedExit: (done) =>
        done.code !== 0
          ? {
              type: "error" as const,
              message: `Codex CLI failed: ${done.stderr.trim() || `exit ${done.code}`}`,
            }
          : undefined,
      doneEvent: { type: "done" },
    });
  }
}

export type CodexRolloutContext = { contextTokens?: number; window?: number };

function withRolloutContext<T extends CodexUsage>(usage: T, rollout?: CodexRolloutContext): T {
  if (!rollout?.contextTokens && !rollout?.window) return usage;
  const next: T = { ...usage };
  if (rollout.window) next.window = rollout.window;
  if (rollout.contextTokens) {
    next.contextTokens = rollout.contextTokens;
    delete next.promptIsTotal;
  }
  return next;
}

/**
 * Last `token_count` event in a Codex rollout log: the last call's prompt size
 * (`info.last_token_usage.input_tokens`) and the model's window (`info.model_context_window`).
 */
export function parseCodexRolloutContext(text: string): CodexRolloutContext | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || !line.includes("token_count")) continue;
    let row: Record<string, unknown> | undefined;
    try {
      row = asRecord(JSON.parse(line) as unknown);
    } catch {
      continue;
    }
    const payload = asRecord(row?.payload) ?? row;
    if (payload?.type !== "token_count") continue;
    const info = asRecord(payload.info);
    if (!info) continue;
    const last = asRecord(info.last_token_usage);
    const input = last ? readTokenUsage(last)?.inputTokens : undefined;
    const window = finiteNumber(info.model_context_window);
    if (!input && !window) continue;
    return {
      ...(input && input > 0 ? { contextTokens: input } : {}),
      ...(window && window > 0 ? { window } : {}),
    };
  }
  return undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Find `rollout-*-<threadId>.jsonl` under `$CODEX_HOME/sessions/YYYY/MM/DD`, newest days first. */
export function defaultReadRolloutContext(
  env: NodeJS.ProcessEnv,
): (threadId: string) => Promise<CodexRolloutContext | undefined> {
  return async (threadId) => {
    if (!/^[\w-]+$/.test(threadId)) return undefined;
    const home = env.CODEX_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".codex");
    const root = join(home, "sessions");
    const desc = async (dir: string) =>
      (await readdir(dir).catch(() => [] as string[])).sort().reverse();
    let scannedDays = 0;
    for (const year of await desc(root)) {
      for (const month of await desc(join(root, year))) {
        for (const day of await desc(join(root, year, month))) {
          if (++scannedDays > 14) return undefined;
          const dir = join(root, year, month, day);
          const file = (await desc(dir)).find(
            (name) => name.endsWith(`${threadId}.jsonl`) && name.startsWith("rollout-"),
          );
          if (!file) continue;
          const text = await readFile(join(dir, file), "utf8").catch(() => "");
          return text ? parseCodexRolloutContext(text) : undefined;
        }
      }
    }
    return undefined;
  };
}

export function spawnCodexCli(req: CodexCliSpawnRequest): CodexCliSpawnHandle {
  return spawnCursorCli(req);
}

const CODEX_MODEL_LIST_TIMEOUT_MS = 15_000;
const CODEX_MODEL_LIST_MAX_PAGES = 10;

/**
 * Ask the installed Codex CLI which models this login can use, via the
 * `codex app-server` JSON-RPC `model/list` method. Falls back to the saved
 * catalog (or the pinned defaults) when the CLI is missing, too old to have
 * an app server, or does not answer.
 */
export async function listCodexCliModels(
  provider: AiProvider,
  spawnFn: CodexCliSpawner = spawnCodexCli,
): Promise<string[]> {
  try {
    const live = await queryCodexCliModels(provider, spawnFn);
    if (live.length) return live;
  } catch {
    /* fall back to the saved catalog */
  }
  const models = provider.models.filter((id) => id.trim());
  return models.length ? [...models] : [...CODEX_CLI_MODELS];
}

/** Query `codex app-server` for `model/list`. Throws when the CLI cannot answer. */
export async function queryCodexCliModels(
  provider: Pick<AiProvider, "baseUrl" | "apiKey">,
  spawnFn: CodexCliSpawner = spawnCodexCli,
): Promise<string[]> {
  const { command, prefixArgs } = resolveCodexCliCommand(provider);
  const apiKey = provider.apiKey?.trim();
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.OPENAI_API_KEY;
  if (apiKey && !apiKey.includes("•")) {
    env.OPENAI_API_KEY = apiKey;
    env.CODEX_API_KEY = apiKey;
  }
  let handle: CodexCliSpawnHandle;
  try {
    handle = spawnFn({
      command,
      args: [...prefixArgs, "app-server"],
      cwd: process.cwd(),
      env,
      interactive: true,
    });
  } catch (err) {
    throw rewriteCodexSpawnError(err, command);
  }
  const write = handle.write;
  if (!write) {
    handle.kill?.();
    throw new ProviderError("Codex CLI app-server needs an interactive spawner.");
  }
  const send = (message: Record<string, unknown>) => write(`${JSON.stringify(message)}\n`);
  let nextId = 0;
  const listRequest = (cursor?: string) => {
    nextId += 1;
    send({
      method: "model/list",
      id: nextId,
      params: { includeHidden: false, ...(cursor ? { cursor } : {}) },
    });
    return nextId;
  };
  const work = (async () => {
    send({
      method: "initialize",
      id: 0,
      params: { clientInfo: { name: "locus", title: "Locus", version: "1.0.0" } },
    });
    const models: string[] = [];
    let pending: number | undefined;
    let pages = 0;
    for await (const line of handle.lines) {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (msg.id === undefined || msg.method !== undefined) continue;
      if (msg.error) {
        const error = msg.error as { message?: unknown };
        throw new ProviderError(
          `Codex CLI app-server error: ${typeof error.message === "string" ? error.message : "unknown"}`,
        );
      }
      if (msg.id === 0) {
        send({ method: "initialized" });
        pending = listRequest();
        continue;
      }
      if (msg.id !== pending) continue;
      const page = parseCodexModelListResult(msg.result);
      for (const id of page.models) if (!models.includes(id)) models.push(id);
      pages += 1;
      if (page.nextCursor && pages < CODEX_MODEL_LIST_MAX_PAGES) {
        pending = listRequest(page.nextCursor);
        continue;
      }
      return models;
    }
    throw new ProviderError("Codex CLI app-server exited before listing models.");
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ProviderError("Codex CLI model listing timed out.")),
          CODEX_MODEL_LIST_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (err) {
    throw rewriteCodexSpawnError(err, command);
  } finally {
    if (timer) clearTimeout(timer);
    handle.endInput?.();
    handle.kill?.();
    work.catch(() => undefined);
  }
}

/** Read model ids from a `model/list` result: `{ data: [{ id | model, hidden? }], nextCursor? }`. */
export function parseCodexModelListResult(result: unknown): {
  models: string[];
  nextCursor?: string;
} {
  if (!result || typeof result !== "object") return { models: [] };
  const record = result as Record<string, unknown>;
  const list = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : Array.isArray(result)
        ? (result as unknown[])
        : [];
  const models: string[] = [];
  for (const item of list) {
    let id: unknown = item;
    if (item && typeof item === "object") {
      const entry = item as Record<string, unknown>;
      if (entry.hidden === true) continue;
      id = entry.model ?? entry.id ?? entry.slug;
    }
    if (typeof id === "string" && id.trim() && !models.includes(id.trim())) models.push(id.trim());
  }
  const cursor = record.nextCursor ?? record.next_cursor;
  return { models, ...(typeof cursor === "string" && cursor ? { nextCursor: cursor } : {}) };
}

async function runCodexProbe(
  spawnFn: CodexCliSpawner,
  req: CursorCliSpawnRequest,
): Promise<{ code: number; stdout: string; stderr: string }> {
  let handle: CodexCliSpawnHandle;
  try {
    handle = spawnFn(req);
  } catch (err) {
    throw rewriteCodexSpawnError(err, req.command);
  }
  try {
    const lines: string[] = [];
    const collect = (async () => {
      for await (const line of handle.lines) lines.push(line);
      return handle.wait();
    })();
    const result = await Promise.race([
      collect,
      delay(CODEX_HEALTH_TIMEOUT_MS).then(() => {
        throw new ProviderError("Codex CLI health check timed out.");
      }),
    ]);
    return { code: result.code, stdout: lines.join("\n"), stderr: result.stderr };
  } catch (err) {
    throw rewriteCodexSpawnError(err, req.command);
  } finally {
    handle.kill?.();
  }
}

function parseCodexVersion(text: string): string | undefined {
  const match = text.match(/codex(?:-cli)?\s+v?(\d+(?:\.\d+){1,3})/i);
  return match?.[1];
}

function isPositiveCodexLoginStatus(text: string): boolean {
  if (/(?:not|no)\s+(?:logged|auth)|logged\s+out|authentication\s+required/i.test(text)) {
    return false;
  }
  return /logged\s+in|authenticated|using\s+ChatGPT/i.test(text);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function rewriteCodexSpawnError(err: unknown, command: string): ProviderError {
  if (err instanceof ProviderError) return err;
  return new ProviderError(
    cursorCliSpawnFailureMessage(err, command).replace(/Cursor CLI/g, "Codex CLI"),
  );
}
