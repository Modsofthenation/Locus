import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket as WsWebSocket } from "ws";
import { DapClient, startDebugpy } from "./workspaceDap.js";
import { sanitizeWorkspaceRel } from "./workspaceFiles.js";

export type WorkspaceBreakpoint = { path: string; line: number };

export type WorkspaceStackFrame = {
  id: number;
  name: string;
  path: string;
  line: number;
};

/** `ref` is set when the value has children to expand. It is only valid until the next step. */
export type WorkspaceDebugVariable = { name: string; value: string; ref?: string };

export type WorkspaceDebugState = {
  status: "idle" | "running" | "paused" | "stopped" | "error";
  sessionId: string;
  program?: string;
  error?: string;
  breakpoints: WorkspaceBreakpoint[];
  stack: WorkspaceStackFrame[];
  variables: WorkspaceDebugVariable[];
};

type DebugSession = WorkspaceDebugState & {
  kind?: "cdp" | "dap";
  child?: ChildProcessWithoutNullStreams;
  ws?: WsWebSocket;
  dap?: DapClient;
  /** Workspace root on disk, for breakpoints set after launch. */
  root?: string;
  /** `root` as given and with links resolved. Debuggers report the resolved one. */
  roots?: string[];
  /** CDP call frame that watches evaluate in while paused. */
  frameId?: string;
  /** CDP breakpoint ids by `path:line`, so a toggle while running can remove one. */
  cdpBreakpoints: Map<string, string>;
  /** Script URLs by CDP script id. Call frames only carry the id. */
  scripts?: Map<string, string>;
  seq: number;
  pending: Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>;
};

const sessions = new Map<string, DebugSession>();

export function debugState(sessionId: string): WorkspaceDebugState {
  const row = sessions.get(sessionId);
  if (!row) {
    return {
      status: "idle",
      sessionId,
      breakpoints: [],
      stack: [],
      variables: [],
    };
  }
  return publicState(row);
}

export function setDebugBreakpoints(
  sessionId: string,
  breakpoints: WorkspaceBreakpoint[],
): WorkspaceDebugState {
  const row = sessions.get(sessionId) ?? emptySession(sessionId);
  const before = row.breakpoints;
  row.breakpoints = uniqueBreakpoints(breakpoints);
  sessions.set(sessionId, row);
  void syncBreakpoints(row, before);
  return publicState(row);
}

export function toggleDebugBreakpoint(
  sessionId: string,
  path: string,
  line: number,
): WorkspaceDebugState {
  const row = sessions.get(sessionId) ?? emptySession(sessionId);
  const rel = sanitizeWorkspaceRel(path);
  if (!rel || line < 1) return publicState(row);
  const before = row.breakpoints;
  const next = before.filter((bp) => !(bp.path === rel && bp.line === line));
  if (next.length === row.breakpoints.length) next.push({ path: rel, line });
  row.breakpoints = next;
  sessions.set(sessionId, row);
  void syncBreakpoints(row, before);
  return publicState(row);
}

export async function startWorkspaceDebug(input: {
  sessionId: string;
  root: string;
  program: string;
}): Promise<WorkspaceDebugState> {
  const rel = sanitizeWorkspaceRel(input.program);
  if (!rel)
    return { ...debugState(input.sessionId), status: "error", error: "Pick a file to debug" };
  await stopWorkspaceDebug(input.sessionId);
  const row = sessions.get(input.sessionId) ?? emptySession(input.sessionId);
  row.program = rel;
  row.root = input.root;
  row.roots = [...new Set([input.root, await realpath(input.root).catch(() => input.root)])];
  row.status = "running";
  row.error = undefined;
  row.stack = [];
  row.variables = [];
  sessions.set(input.sessionId, row);
  const abs = join(input.root, rel);
  const ext = extname(rel).toLowerCase();
  try {
    if (ext === ".py") {
      await startPython(row, input.root, abs);
    } else if (ext === ".js" || ext === ".cjs" || ext === ".mjs") {
      await startNode(row, input.root, abs);
    } else {
      throw new Error(
        `Launch is only available for Node (.js, .cjs, .mjs) and Python (.py). ${rel} needs another debugger adapter.`,
      );
    }
  } catch (err) {
    row.status = "error";
    row.error = err instanceof Error ? err.message : "Debug failed";
    row.ws?.close();
    row.ws = undefined;
    row.dap?.close();
    row.dap = undefined;
    row.child?.kill();
    row.child = undefined;
  }
  return publicState(row);
}

export async function debugCommand(
  sessionId: string,
  action: "continue" | "stepOver" | "stepInto" | "stepOut" | "stop",
): Promise<WorkspaceDebugState> {
  const row = sessions.get(sessionId);
  if (!row) return debugState(sessionId);
  if (action === "stop") return stopWorkspaceDebug(sessionId);
  if (row.kind === "dap" && row.dap) {
    try {
      if (action === "continue") await row.dap.continue();
      else if (action === "stepOver") await row.dap.stepOver();
      else if (action === "stepInto") await row.dap.stepInto();
      else await row.dap.stepOut();
      if (action === "continue") {
        row.status = "running";
        row.stack = [];
        row.variables = [];
      }
    } catch (err) {
      row.status = "error";
      row.error = err instanceof Error ? err.message : "Debug command failed";
    }
    return publicState(row);
  }
  if (!row.ws || row.ws.readyState !== row.ws.OPEN) return publicState(row);
  const method =
    action === "continue"
      ? "Debugger.resume"
      : action === "stepOver"
        ? "Debugger.stepOver"
        : action === "stepInto"
          ? "Debugger.stepInto"
          : "Debugger.stepOut";
  try {
    await cdp(row, method, {});
    if (action === "continue") {
      row.status = "running";
      row.stack = [];
      row.variables = [];
    }
  } catch (err) {
    row.status = "error";
    row.error = err instanceof Error ? err.message : "Debug command failed";
  }
  return publicState(row);
}

/** Children of an expandable value while paused. */
export async function debugVariables(
  sessionId: string,
  ref: string,
): Promise<WorkspaceDebugVariable[]> {
  const row = sessions.get(sessionId);
  if (!row || row.status !== "paused" || !ref) return [];
  if (row.kind === "dap" && row.dap) return row.dap.variables(Number(ref));
  return cdpProperties(row, ref, 100);
}

/** Watch expression in the top frame. A bad expression is an error on that row, not a failure. */
export async function debugEvaluate(
  sessionId: string,
  expression: string,
): Promise<{ value: string; ref?: string; error?: string }> {
  const row = sessions.get(sessionId);
  if (!row || row.status !== "paused") return { value: "", error: "Not paused" };
  try {
    if (row.kind === "dap" && row.dap) {
      const frame = row.stack[0];
      if (!frame) return { value: "", error: "No frame" };
      return await row.dap.evaluate(expression, frame.id);
    }
    if (!row.frameId) return { value: "", error: "No frame" };
    const res = (await cdp(row, "Debugger.evaluateOnCallFrame", {
      callFrameId: row.frameId,
      expression,
      silent: true,
    })) as {
      result?: CdpValue;
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (res.exceptionDetails) {
      const text = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text;
      return { value: "", error: text?.split("\n")[0] ?? "Could not evaluate" };
    }
    return cdpValue(res.result);
  } catch (err) {
    return { value: "", error: err instanceof Error ? err.message : "Could not evaluate" };
  }
}

export async function stopWorkspaceDebug(sessionId: string): Promise<WorkspaceDebugState> {
  const row = sessions.get(sessionId);
  if (!row) return debugState(sessionId);
  try {
    row.ws?.close();
  } catch {
    /* ignore */
  }
  row.ws = undefined;
  try {
    await row.dap?.disconnect();
  } catch {
    row.dap?.close();
  }
  row.dap = undefined;
  const child = row.child;
  row.child = undefined;
  child?.kill();
  row.kind = undefined;
  row.frameId = undefined;
  row.cdpBreakpoints = new Map();
  row.status = "stopped";
  row.stack = [];
  row.variables = [];
  return publicState(row);
}

function emptySession(sessionId: string): DebugSession {
  return {
    status: "idle",
    sessionId,
    breakpoints: [],
    stack: [],
    variables: [],
    cdpBreakpoints: new Map(),
    seq: 0,
    pending: new Map(),
  };
}

function publicState(row: DebugSession): WorkspaceDebugState {
  return {
    status: row.status,
    sessionId: row.sessionId,
    program: row.program,
    error: row.error,
    breakpoints: row.breakpoints,
    stack: row.stack.map((frame) => ({ ...frame, path: workspaceFramePath(row, frame.path) })),
    variables: row.variables,
  };
}

/** Workspace-relative when the frame is in the workspace, so the editor can open it. */
function workspaceFramePath(row: DebugSession, raw: string): string {
  let path = raw;
  if (raw.startsWith("file:")) {
    try {
      path = fileURLToPath(raw);
    } catch {
      return raw;
    }
  }
  for (const root of row.roots ?? []) {
    const rel = relative(root, path);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.replace(/\\/g, "/");
  }
  return path;
}

function uniqueBreakpoints(rows: WorkspaceBreakpoint[]): WorkspaceBreakpoint[] {
  const seen = new Set<string>();
  const out: WorkspaceBreakpoint[] = [];
  for (const row of rows) {
    const path = sanitizeWorkspaceRel(row.path);
    const line = Math.round(row.line);
    if (!path || line < 1) continue;
    const key = `${path}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path, line });
  }
  return out;
}

async function startNode(row: DebugSession, cwd: string, abs: string): Promise<void> {
  row.kind = "cdp";
  const child = spawn(process.execPath, ["--inspect-brk=0", abs], {
    cwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  }) as ChildProcessWithoutNullStreams;
  row.child = child;
  watchExit(row, child);
  const url = await waitInspectUrl(child);
  await attachCdp(row, url);
}

async function startPython(row: DebugSession, cwd: string, abs: string): Promise<void> {
  row.kind = "dap";
  const { child, host, port } = await startDebugpy(cwd, abs);
  row.child = child;
  watchExit(row, child);
  const dap = await DapClient.connect(host, port);
  row.dap = dap;
  dap.onPause((info) => {
    row.status = "paused";
    row.stack = info.stack.map((frame) => ({
      ...frame,
      path: workspaceRelFromAbs(cwd, frame.path) || frame.path,
    }));
    row.variables = info.variables;
  });
  dap.onResume(() => {
    row.status = "running";
    row.stack = [];
    row.variables = [];
  });
  await dap.initialize();
  await dap.attach();
  const byPath = new Map<string, number[]>();
  for (const bp of row.breakpoints) {
    const lines = byPath.get(bp.path) ?? [];
    lines.push(bp.line);
    byPath.set(bp.path, lines);
  }
  for (const [rel, lines] of byPath) {
    try {
      await dap.setBreakpoints(join(cwd, rel), lines);
    } catch {
      /* ignore missing files */
    }
  }
  await dap.configurationDone();
}

function workspaceRelFromAbs(root: string, abs: string): string {
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const normAbs = abs.replace(/\\/g, "/");
  if (normAbs.startsWith(normRoot + "/")) return normAbs.slice(normRoot.length + 1);
  return sanitizeWorkspaceRel(abs) ?? "";
}

function waitInspectUrl(child: ChildProcessWithoutNullStreams): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Debugger did not start")), 8_000);
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const match = text.match(/ws:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9-]+/);
      if (match) {
        clearTimeout(timer);
        child.stderr.off("data", onData);
        child.stdout.off("data", onData);
        resolve(match[0]);
      }
    };
    child.stderr.on("data", onData);
    child.stdout.on("data", onData);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Debugger exited (${code ?? "unknown"})`));
    });
  });
}

async function attachCdp(row: DebugSession, url: string): Promise<void> {
  const ws = new WsWebSocket(url);
  row.ws = ws;
  row.seq = 0;
  row.pending = new Map();
  row.scripts = new Map();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP connect timed out")), 5_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  ws.on("message", (raw) => {
    let msg: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message?: string };
    };
    try {
      msg = JSON.parse(String(raw)) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const pending = row.pending.get(msg.id);
      if (pending) {
        row.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error.message ?? "Debugger error"));
        else pending.resolve(msg.result);
      }
    }
    if (msg.method === "Debugger.scriptParsed") {
      const script = msg.params as { scriptId?: string; url?: string } | undefined;
      if (script?.scriptId && script.url) row.scripts?.set(script.scriptId, script.url);
    }
    if (msg.method === "Debugger.paused") void onPaused(row, msg.params ?? {});
    if (msg.method === "Debugger.resumed") {
      row.status = "running";
      row.stack = [];
      row.variables = [];
      row.frameId = undefined;
    }
    // Node waits for the debugger to leave before it exits, so a finished program needs this.
    if (msg.method === "Runtime.executionContextDestroyed") ws.close();
  });
  await cdp(row, "Debugger.enable", {});
  await cdp(row, "Runtime.enable", {});
  await applyBreakpoints(row);
  await cdp(row, "Runtime.runIfWaitingForDebugger", {});
}

async function applyBreakpoints(row: DebugSession): Promise<void> {
  for (const bp of row.breakpoints) await addCdpBreakpoint(row, bp);
}

async function addCdpBreakpoint(row: DebugSession, bp: WorkspaceBreakpoint): Promise<void> {
  try {
    const res = (await cdp(row, "Debugger.setBreakpointByUrl", {
      lineNumber: Math.max(0, bp.line - 1),
      urlRegex: `${bp.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
    })) as { breakpointId?: string };
    if (res.breakpointId) row.cdpBreakpoints.set(`${bp.path}:${bp.line}`, res.breakpointId);
  } catch {
    /* ignore missing scripts */
  }
}

/** Apply a breakpoint change to a program that is already running. */
async function syncBreakpoints(row: DebugSession, before: WorkspaceBreakpoint[]): Promise<void> {
  if (row.status !== "running" && row.status !== "paused") return;
  const key = (bp: WorkspaceBreakpoint) => `${bp.path}:${bp.line}`;
  if (row.kind === "dap" && row.dap && row.root) {
    const paths = new Set([...before, ...row.breakpoints].map((bp) => bp.path));
    for (const path of paths) {
      const lines = row.breakpoints.filter((bp) => bp.path === path).map((bp) => bp.line);
      await row.dap.setBreakpoints(join(row.root, path), lines).catch(() => undefined);
    }
    return;
  }
  if (!row.ws) return;
  const now = new Set(row.breakpoints.map(key));
  const had = new Set(before.map(key));
  for (const bp of before) {
    const breakpointId = row.cdpBreakpoints.get(key(bp));
    if (now.has(key(bp)) || !breakpointId) continue;
    row.cdpBreakpoints.delete(key(bp));
    await cdp(row, "Debugger.removeBreakpoint", { breakpointId }).catch(() => undefined);
  }
  for (const bp of row.breakpoints) if (!had.has(key(bp))) await addCdpBreakpoint(row, bp);
}

const EXIT_STDERR_CHARS = 1_200;

/** When the program ends, say so, and keep the last of its stderr if it failed. */
function watchExit(row: DebugSession, child: ChildProcessWithoutNullStreams): void {
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-EXIT_STDERR_CHARS * 2);
  });
  // Unread output fills the pipe and would stall the program.
  child.stdout.resume();
  child.on("exit", (code) => {
    // Stop and a relaunch both clear `child` first.
    if (row.child !== child || row.status === "error") return;
    row.child = undefined;
    row.stack = [];
    row.variables = [];
    row.frameId = undefined;
    const tail = stderr
      .split("\n")
      .filter(
        (line) => !/^(Debugger (listening|attached)|For help, see|Waiting for the )/.test(line),
      )
      .join("\n")
      .trim()
      .slice(-EXIT_STDERR_CHARS);
    row.status = code ? "error" : "stopped";
    row.error = code ? `Program exited with code ${code}${tail ? `\n${tail}` : ""}` : undefined;
  });
}

async function onPaused(row: DebugSession, params: Record<string, unknown>): Promise<void> {
  const frames = Array.isArray(params.callFrames) ? params.callFrames : [];
  const stack: WorkspaceStackFrame[] = [];
  for (const raw of frames.slice(0, 24)) {
    const frame = raw as {
      callFrameId?: string;
      functionName?: string;
      location?: { scriptId?: string; lineNumber?: number };
      url?: string;
      scopeChain?: Array<{ object?: { objectId?: string } }>;
    };
    stack.push({
      id: stack.length,
      name: frame.functionName || "(anonymous)",
      path: row.scripts?.get(frame.location?.scriptId ?? "") ?? frame.url ?? "",
      line: (frame.location?.lineNumber ?? 0) + 1,
    });
  }
  const top = frames[0] as
    | {
        callFrameId?: string;
        scopeChain?: Array<{ type?: string; object?: { objectId?: string } }>;
      }
    | undefined;
  row.frameId = top?.callFrameId;
  const seen = new Set<string>();
  const variables: WorkspaceDebugVariable[] = [];
  // Innermost first: `let` and `const` live in block and module scopes, not the local one.
  for (const scope of top?.scopeChain ?? []) {
    if (scope.type === "global") break;
    if (!scope.object?.objectId || variables.length >= 40) continue;
    for (const prop of await cdpProperties(row, scope.object.objectId, 40).catch(() => [])) {
      if (seen.has(prop.name) || variables.length >= 40) continue;
      seen.add(prop.name);
      variables.push(prop);
    }
  }
  // A resume while the scopes loaded makes this pause stale.
  if (row.frameId !== top?.callFrameId) return;
  row.stack = stack;
  row.variables = variables;
  row.status = "paused";
}

type CdpValue = {
  type?: string;
  subtype?: string;
  description?: string;
  value?: unknown;
  objectId?: string;
};

function cdpValue(value: CdpValue | undefined): { value: string; ref?: string } {
  const text =
    value?.type === "string"
      ? JSON.stringify(value.value ?? "")
      : String(value?.description ?? value?.value ?? value?.type ?? "undefined");
  const expandable = value?.type === "object" && value.subtype !== "null" && value.objectId;
  return { value: text.split("\n")[0] ?? "", ...(expandable ? { ref: value.objectId } : {}) };
}

async function cdpProperties(
  row: DebugSession,
  objectId: string,
  limit: number,
): Promise<WorkspaceDebugVariable[]> {
  const props = (await cdp(row, "Runtime.getProperties", { objectId, ownProperties: true })) as {
    result?: Array<{ name?: string; value?: CdpValue }>;
  };
  const out: WorkspaceDebugVariable[] = [];
  for (const prop of props.result ?? []) {
    if (!prop.name || !prop.value) continue;
    out.push({ name: prop.name, ...cdpValue(prop.value) });
    if (out.length >= limit) break;
  }
  return out;
}

function cdp(row: DebugSession, method: string, params: Record<string, unknown>): Promise<unknown> {
  const ws = row.ws;
  if (!ws || ws.readyState !== ws.OPEN)
    return Promise.reject(new Error("Debugger is not connected"));
  const id = ++row.seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      row.pending.delete(id);
      reject(new Error(`${method} timed out`));
    }, 8_000);
    row.pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
  });
}
