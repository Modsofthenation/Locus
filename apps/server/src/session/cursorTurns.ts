/**
 * Cursor Cloud and CLI-provider turns: worker CLI handles, prompt images and attachments, streamed tool calls, run results, and CLI usage.
 */
import { reportedWindows } from "./reportedWindows.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ComputerUseToolName, ToolCall, ToolCallImage } from "@locus/shared";
import {
  lastUserMessage,
  cursorGithubRepoUrl,
  parseGithubPullUrl,
  canonicalToolCall,
  addUsage,
  messageChars,
  slimToolContent,
  stubLargeWriteArgs,
  DEFAULT_CHARS_PER_TOKEN,
  modelContextWindow,
  occupancyFromCursorCliUsage,
  buildContextBreakdown,
  calibrateCharsPerToken,
  planFromCursorCreatePlan,
  isCursorCreatePlanTool,
  isCursorUpdateTodosTool,
  cursorTodosFromUpdate,
  applyCursorTodos,
  DESIGN_CANVAS_PATH,
  cleanGitHeadName,
  cursorCloudReposFromSession,
  canvasHtmlFromToolCall,
  chatMessageImages,
  extractToolResultImages,
} from "@locus/shared";
import { parseWorkerCliMcpLine, WorkerClient } from "@locus/worker";
import {
  annotateCanvasChangedOnDisk,
  cursorCliToolCallOk,
  structuredFailureCategory,
} from "./cursorCliToolStatus.js";
import { llmResponseDetail, llmResponseText } from "./sessionTurnHelpers.js";
import {
  formatProviderError,
  hasUsableKey,
  startCursorCloudRun,
  streamCursorRun,
  cancelCursorRun,
  isCursorImageMime,
  type CursorCloudEvent,
  type CursorCliSpawnHandle,
  type CursorCliSpawnRequest,
  type CursorRunHandle,
} from "@locus/providers";
import { dispatchWorkerCliMcp } from "../http/mcpRoutes.js";
import { storedImageBase64 } from "../media/attachments.js";
import { writeScreenshot } from "../media/screenshots.js";
import {
  taskListFromPlan,
  formatCursorOpsRoutingCard,
  integrationsWithTokens,
  redactedTraceArgs,
  clipTraceDetail,
} from "@locus/shared";
import { workerCliLines } from "./workerCliConnection.js";
import { asService, now, type SessionInternals } from "./sessionInternals.js";

export async function runCursorCloudTurn(
  svc: SessionInternals,
  input: {
    sessionId: string;
    userText: string;
    abort: AbortController;
    turnId: string;
    planTurn: boolean;
    stop: () => boolean;
  },
): Promise<string> {
  const session = await svc.require(input.sessionId);
  const config = await svc.store.loadConfig();
  const provider = config.providers.find((p) => p.id === session.providerId);
  if (!provider || !hasUsableKey(provider.apiKey, provider.baseUrl, provider.kind)) {
    await svc.appendMessage(input.sessionId, {
      id: randomUUID(),
      role: "system",
      content:
        "Cursor Cloud API key is not set. Add a key from cursor.com/dashboard/api in Settings → Providers.",
      createdAt: now(),
    });
    return "";
  }
  const githubRepos = cursorCloudReposFromSession(session);
  if (session.repo?.url && !cursorGithubRepoUrl(session.repo.url)) {
    await svc.appendMessage(input.sessionId, {
      id: randomUUID(),
      role: "system",
      content:
        "Cursor Cloud Agents only accept GitHub repositories. Link a github.com repo, or clear the repo to run a no-repo cloud agent.",
      createdAt: now(),
    });
    return "";
  }
  const github = githubRepos[0]?.url;
  let promptText = input.userText;
  const first = !session.cursorCloud?.agentId;
  if (first) {
    const card = formatCursorOpsRoutingCard({
      prompt: input.userText,
      connected: integrationsWithTokens(config.integrations).map((row) => row.kind),
    });
    if (card) promptText = `${card}\n\n${promptText}`;
  }
  if (first && session.instructions?.trim()) {
    promptText = `${session.instructions.trim()}\n\n${promptText}`;
  }
  if (first && session.playbook?.trim()) {
    promptText = `${promptText}\n\nPlaybook:\n${session.playbook.trim()}`;
  }
  let lastReplyId = "";
  for (let round = 0; round < 32; round++) {
    if (input.stop()) break;
    const replyId = randomUUID();
    lastReplyId = replyId;
    await svc.appendMessage(input.sessionId, {
      id: replyId,
      role: "assistant",
      content: "",
      createdAt: now(),
    });
    const current = await svc.require(input.sessionId);
    const user = lastUserMessage(current.messages);
    const images = await svc.cursorPromptImages(input.sessionId, user);
    let handle: CursorRunHandle;
    try {
      handle = await startCursorCloudRun({
        provider,
        agentId: current.cursorCloud?.agentId,
        prompt: { text: promptText, images },
        model: current.model,
        name: current.title,
        repos: githubRepos.length ? githubRepos : undefined,
        mode: input.planTurn ? "plan" : "agent",
        autoCreatePr: Boolean(github),
        signal: input.abort.signal,
        fetchFn: svc.fetchFn,
      });
    } catch (err) {
      if (input.stop()) break;
      await svc.appendDelta(input.sessionId, replyId, `\n\n${formatProviderError(err)}`);
      break;
    }
    await svc.patch(input.sessionId, {
      cursorCloud: {
        agentId: handle.agentId,
        runId: handle.runId,
        url: handle.url ?? current.cursorCloud?.url,
      },
    });
    await svc.traces.write({
      t: now(),
      kind: "llm.request",
      sessionId: input.sessionId,
      turnId: input.turnId,
      round,
      name: current.model,
      detail: handle.agentId,
    });
    let sawText = false;
    try {
      for await (const ev of streamCursorRun(provider, handle, {
        signal: input.abort.signal,
        fetchFn: svc.fetchFn,
      })) {
        if (input.stop()) break;
        if (ev.type === "reasoning" && ev.text) {
          await svc.appendThinking(input.sessionId, replyId, ev.text);
        }
        if (ev.type === "text" && ev.text) {
          sawText = true;
          svc.clearThinking(input.sessionId);
          await svc.appendDelta(input.sessionId, replyId, ev.text);
        }
        if (ev.type === "tool_call") {
          await svc.upsertCursorToolCall(input.sessionId, replyId, ev, input.turnId, round);
        }
        if (ev.type === "error") {
          await svc.appendDelta(input.sessionId, replyId, `\n\n${ev.message}`);
        }
        if (ev.type === "result") {
          await svc.applyCursorRunResult(input.sessionId, replyId, ev, sawText);
        }
      }
    } catch (err) {
      if (!input.stop()) {
        await svc.appendDelta(input.sessionId, replyId, `\n\n${formatProviderError(err)}`);
      }
    } finally {
      svc.clearThinking(input.sessionId);
    }
    const reply = (await svc.require(input.sessionId)).messages.find((m) => m.id === replyId);
    await svc.traces.write({
      t: now(),
      kind: "llm.response",
      sessionId: input.sessionId,
      turnId: input.turnId,
      round,
      name: current.model,
      detail: llmResponseDetail(reply, reply?.toolCalls),
      ...llmResponseText(reply),
    });
    if (input.stop() || !(await svc.hasSteerAfter(input.sessionId, replyId))) break;
    const fresh = await svc.require(input.sessionId);
    const index = fresh.messages.findIndex((message) => message.id === replyId);
    const steers = fresh.messages
      .slice(index + 1)
      .filter((message) => message.role === "user" && message.content.trim());
    const next = steers[steers.length - 1]?.content.trim();
    if (!next) break;
    promptText = next;
  }
  return lastReplyId;
}

export function workerCursorCliHandle(
  svc: SessionInternals,
  client: WorkerClient,
  vmId: string,
  sessionId: string,
  req: CursorCliSpawnRequest,
): CursorCliSpawnHandle {
  const abort = new AbortController();
  const onParent = () => abort.abort();
  if (req.signal) {
    if (req.signal.aborted) abort.abort();
    else req.signal.addEventListener("abort", onParent, { once: true });
  }
  const apiKey =
    req.env.CURSOR_API_KEY ||
    req.env.ANTHROPIC_API_KEY ||
    req.env.CLAUDE_API_KEY ||
    req.env.OPENAI_API_KEY ||
    req.env.KIRO_API_KEY;
  const answerMcp = (line: string) => {
    const mcp = parseWorkerCliMcpLine(line);
    if (!mcp) return false;
    void svc.answerWorkerCliMcp(client, vmId, sessionId, mcp);
    return true;
  };
  const runId = randomUUID();
  const reconnecting = svc.reconnectingWorkerTurns;
  const remoteLines = workerCliLines({
    client,
    guestId: vmId,
    runId,
    request: { command: req.command, args: req.args, apiKey },
    signal: abort.signal,
    reconnecting: (active) => {
      if (active) reconnecting.add(sessionId);
      else reconnecting.delete(sessionId);
    },
  });
  const lines = (async function* () {
    try {
      for await (const line of remoteLines) {
        if (!answerMcp(line)) yield line;
      }
    } finally {
      req.signal?.removeEventListener("abort", onParent);
      if (abort.signal.aborted) void client.stopCursorCli(vmId, runId).catch(() => undefined);
    }
  })();
  return {
    lines,
    wait: async () => ({ code: abort.signal.aborted ? 1 : 0, stderr: "" }),
    kill: () => abort.abort(),
  };
}

export async function answerWorkerCliMcp(
  svc: SessionInternals,
  client: WorkerClient,
  vmId: string,
  sessionId: string,
  mcp: { id: string; path: string; body: unknown },
): Promise<void> {
  try {
    const result = await dispatchWorkerCliMcp({
      store: svc.store,
      sessions: asService(svc),
      brain: svc.brain,
      fetchFn: svc.fetchFn,
      sessionId,
      path: mcp.path,
      raw: mcp.body,
    });
    await client.replyCursorCliMcp(vmId, {
      id: mcp.id,
      status: result.status,
      body: result.body,
    });
  } catch (err) {
    await client
      .replyCursorCliMcp(vmId, {
        id: mcp.id,
        status: 500,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : "Control plane MCP failed",
          },
        },
      })
      .catch(() => undefined);
  }
}

export async function cursorCliAttachmentNote(
  svc: SessionInternals,
  sessionId: string,
  workspace: string,
  user?: ReturnType<typeof lastUserMessage>,
  promptText = "",
  worker = false,
): Promise<string> {
  const files: string[] = [];
  if (user?.screenshotBase64 && isCursorImageMime(user.screenshotMime ?? "image/png")) {
    const name = user.screenshotName?.trim() || "screenshot.png";
    const rel = `.locus-attachments/${name}`;
    const bytes = Buffer.from(user.screenshotBase64, "base64");
    try {
      if (worker) {
        await svc.workspace.writeWorkspaceBytes(sessionId, rel, bytes);
      } else {
        const dir = join(workspace, ".locus-attachments");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, name), bytes);
      }
      files.push(rel);
    } catch {
      /* guest write is optional; stored attachments still land via syncChatAttachments */
    }
  }
  for (const att of user?.attachments ?? []) {
    const stored = att.storedName?.trim() || att.name?.trim();
    if (stored) files.push(`.locus-attachments/${stored}`);
  }
  const listed = files.filter((path) => !promptText.includes(path));
  if (!listed.length) return "";
  return `\n\nAttached files:\n${listed.map((path) => `- ${path}`).join("\n")}`;
}

export async function cursorPromptImages(
  svc: SessionInternals,
  sessionId: string,
  user?: ReturnType<typeof lastUserMessage>,
): Promise<Array<{ data: string; mimeType: string }>> {
  const fromMessage = user
    ? chatMessageImages(user).filter(
        (img) => img.base64 && isCursorImageMime(img.mime ?? "image/png"),
      )
    : [];
  if (fromMessage.length) {
    return fromMessage.map((img) => ({
      data: img.base64!,
      mimeType: img.mime || "image/png",
    }));
  }
  if (user?.attachments?.length) {
    const stored = await storedImageBase64(svc.store.dataDir, sessionId, user.attachments);
    if (stored && isCursorImageMime(stored.mime)) {
      return [{ data: stored.base64, mimeType: stored.mime }];
    }
  }
  return [];
}

export async function upsertCursorToolCall(
  svc: SessionInternals,
  sessionId: string,
  replyId: string,
  ev: Extract<CursorCloudEvent, { type: "tool_call" }>,
  turnId: string,
  round: number,
): Promise<void> {
  const startedAt = now();
  const canonical = canonicalToolCall(ev.name, ev.arguments ?? {});
  const canvasHtml = canvasHtmlFromToolCall({
    name: canonical.name,
    arguments: canonical.arguments,
    result: ev.result,
  });
  if (canvasHtml) {
    svc.design.paintStreaming(
      sessionId,
      "file_write",
      JSON.stringify({ path: DESIGN_CANVAS_PATH, content: canvasHtml }),
    );
  }
  const persistedArgs =
    ev.status === "completed"
      ? stubLargeWriteArgs(canonical.arguments, { keepKeys: ["patch"] })
      : canonical.arguments;
  const { text: resultText, images } = await storeToolResultImages(
    svc.store.dataDir,
    sessionId,
    ev.id,
    ev.result,
  );
  const persistedResult =
    resultText != null ? slimToolContent(annotateCanvasChangedOnDisk(resultText)) : undefined;
  const failed =
    ev.status === "completed" && cursorCliToolCallOk(ev.status, persistedResult) === false;
  const failureCategory = failed ? structuredFailureCategory(resultText ?? undefined) : undefined;
  const call: ToolCall = {
    id: ev.id,
    ...(ev.parentToolCallId && ev.parentToolCallId !== ev.id
      ? { parentToolCallId: ev.parentToolCallId }
      : {}),
    ...(ev.kiroTool || ev.subagentProgress ? { lastActivityAt: startedAt } : {}),
    ...(ev.subagentProgress ? { subagentProgress: slimToolContent(ev.subagentProgress) } : {}),
    name: canonical.name as ComputerUseToolName,
    arguments: persistedArgs,
    result: persistedResult,
    error: failed ? persistedResult : undefined,
    ...(failed && failureCategory ? { failureCategory } : {}),
    startedAt,
    finishedAt: ev.status === "completed" ? now() : undefined,
    ...(images.length ? { images } : {}),
  };
  let inserted = false;
  let argsChanged = false;
  await svc.store.mutateSession(sessionId, (current) => {
    const msg = current.messages.find((message) => message.id === replyId);
    if (!msg) return;
    const existing = (msg.toolCalls ?? []).find((item) => item.id === ev.id);
    if (existing) {
      if (call.parentToolCallId) existing.parentToolCallId ??= call.parentToolCallId;
      if (call.lastActivityAt) existing.lastActivityAt = call.lastActivityAt;
      if (ev.subagentProgress)
        existing.subagentProgress = slimToolContent(
          (existing.subagentProgress ?? "") + ev.subagentProgress,
        );
      if (canonical.name !== "tool" || existing.name === "tool") {
        existing.name = canonical.name as ComputerUseToolName;
      }
      // New keys mean the CLI filled arguments in after tool.call (stubbing large writes on
      // completion only shrinks known keys, which is not worth logging twice).
      argsChanged = Object.keys(persistedArgs).some((key) => !(key in (existing.arguments ?? {})));
      existing.arguments = { ...existing.arguments, ...persistedArgs };
      if (persistedResult != null) existing.result = persistedResult;
      if (images.length) existing.images = images;
      if (ev.status === "completed") {
        existing.finishedAt = now();
        existing.error = failed ? persistedResult : undefined;
        existing.failureCategory = failureCategory;
      }
    } else {
      inserted = true;
      msg.toolCalls = [...(msg.toolCalls ?? []), call];
    }
  });
  const session = await svc.require(sessionId);
  const live = session.messages
    .find((message) => message.id === replyId)
    ?.toolCalls?.find((item) => item.id === ev.id);
  if (live) svc.hub.broadcast({ type: "tool.updated", sessionId, toolCall: live });
  svc.hub.broadcast({ type: "session.updated", session });
  if (inserted || ev.status === "completed") {
    await svc.traces.write({
      t: now(),
      kind: ev.status === "completed" ? "tool.result" : "tool.call",
      id: ev.id,
      parentToolCallId: live?.parentToolCallId ?? ev.parentToolCallId,
      kiroTool: ev.kiroTool,
      sessionId,
      turnId,
      round,
      name: live?.name ?? canonical.name,
      detail: ev.status === "completed" && resultText ? clipTraceDetail(resultText) : ev.status,
      // tool.call already logged the arguments; repeat them on tool.result only when this
      // event is the first we saw of the call or the CLI filled them in since.
      ...(inserted || argsChanged
        ? { args: redactedTraceArgs(live?.arguments ?? canonical.arguments ?? {}) }
        : {}),
      ok: cursorCliToolCallOk(ev.status, ev.result),
    });
  }
  if (ev.status === "completed" && isCursorCreatePlanTool(canonical.name)) {
    await svc.applyCursorCreatePlan(sessionId, replyId, canonical.arguments);
  }
  if (ev.status === "completed" && !failed && isCursorUpdateTodosTool(canonical.name)) {
    await applyCursorUpdateTodos(svc, sessionId, canonical.arguments, resultText);
  }
}

/** Cursor tracks its plan with `updateTodos`; mirror its statuses onto the plan card and task list. */
export async function applyCursorUpdateTodos(
  svc: Pick<SessionInternals, "require" | "patch">,
  sessionId: string,
  args: Record<string, unknown> | undefined,
  result: string | undefined,
): Promise<void> {
  const update = cursorTodosFromUpdate(args, result);
  if (!update) return;
  const session = await svc.require(sessionId);
  const next = applyCursorTodos(session, update);
  if (next) await svc.patch(sessionId, next);
}

/**
 * Pull images (base64 content blocks) out of a CLI tool result into session screenshots, so the
 * chat shows the picture instead of base64 text. The returned text names each image instead.
 */
export async function storeToolResultImages(
  dataDir: string,
  sessionId: string,
  callId: string,
  result: string | undefined,
): Promise<{ text: string | undefined; images: ToolCallImage[] }> {
  if (result == null) return { text: result, images: [] };
  const found = extractToolResultImages(result);
  if (!found.images.length) return { text: result, images: [] };
  const stem = `tool-${callId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || randomUUID()}`;
  const images: ToolCallImage[] = [];
  for (let i = 0; i < found.images.length; i += 1) {
    const img = found.images[i]!;
    const name = `${stem}-${i}.png`;
    try {
      await writeScreenshot(dataDir, sessionId, name, img.base64);
      images.push({ name, mime: img.mime });
    } catch {
      /* the note stays in the text; the image is just not shown */
    }
  }
  return { text: found.text, images };
}

export async function applyCursorCreatePlan(
  svc: SessionInternals,
  sessionId: string,
  replyId: string,
  args: Record<string, unknown>,
): Promise<void> {
  const plan = planFromCursorCreatePlan(args, replyId);
  if (!plan?.items.length) return;
  await svc.patch(sessionId, {
    plan,
    taskList: taskListFromPlan(plan),
  });
}

export async function applyCursorRunResult(
  svc: SessionInternals,
  sessionId: string,
  replyId: string,
  ev: Extract<CursorCloudEvent, { type: "result" }>,
  sawText: boolean,
): Promise<void> {
  if (ev.text?.trim() && !sawText) {
    await svc.appendDelta(sessionId, replyId, ev.text);
  }
  const pr = ev.git?.branches?.map((row) => row.prUrl).find((url) => url?.trim());
  const branch = ev.git?.branches?.find((row) => row.branch || row.prUrl);
  const head = cleanGitHeadName(branch?.branch ?? "");
  if (!pr && !head) return;
  const pull = pr ? parseGithubPullUrl(pr) : undefined;
  await svc.store.mutateSession(sessionId, (current) => {
    const msg = current.messages.find((message) => message.id === replyId);
    if (msg && pr) {
      const already = (msg.toolCalls ?? []).some((call) => call.name === "git_pr");
      if (!already) {
        msg.toolCalls = [
          ...(msg.toolCalls ?? []),
          {
            id: randomUUID(),
            name: "git_pr",
            arguments: { url: pr },
            result: JSON.stringify({ html_url: pr }),
            startedAt: now(),
            finishedAt: now(),
          },
        ];
      }
    }
    if (pull) current.pull = { ...pull, headRef: pull.headRef ?? head };
    if (head) current.gitBranch = head;
  });
  svc.hub.broadcast({ type: "session.updated", session: await svc.require(sessionId) });
}

export async function cancelCursorCloudRun(
  svc: SessionInternals,
  sessionId: string,
): Promise<void> {
  const session = await svc.get(sessionId);
  const agentId = session?.cursorCloud?.agentId;
  const runId = session?.cursorCloud?.runId;
  if (!session || !agentId || !runId) return;
  const config = await svc.store.loadConfig();
  const provider = config.providers.find((p) => p.id === session.providerId);
  if (!provider || !hasUsableKey(provider.apiKey, provider.baseUrl, provider.kind)) return;
  await cancelCursorRun(provider, { agentId, runId }, { fetchFn: svc.fetchFn }).catch(
    () => undefined,
  );
}

export async function recordCursorCliContext(
  svc: SessionInternals,
  sessionId: string,
  promptText: string,
): Promise<void> {
  const session = await svc.require(sessionId);
  const config = await svc.store.loadConfig();
  const provider = config.providers.find((p) => p.id === session.providerId);
  // Every CLI turn comes through here (Cursor, Claude Code, Codex, Kiro, custom): size the window
  // for the session's own provider, not Cursor's.
  const kind = provider?.kind ?? "cursor-cli";
  const ctx = svc.contextBudgetFor(session, provider ?? { kind });
  const conversationChars =
    session.messages.reduce((n, message) => n + messageChars(message), 0) + promptText.length;
  await svc.recordPromptContext(
    sessionId,
    { system: "", cacheBlocks: [], messages: session.messages },
    {
      window: ctx.window,
      reserved: ctx.reserved,
      charsPerToken: session.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN,
      tools: [],
      rulesChars: 0,
      skillsChars: 0,
      conversationChars,
      windowSource: ctx.windowSource,
      providerKind: kind,
    },
  );
}

export async function applyCursorCliUsage(
  svc: SessionInternals,
  sessionId: string,
  messageId: string,
  ev: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
    estimated?: boolean;
    window?: number;
    contextTokens?: number;
    /** `inputTokens` sums every call in the run (Codex without a rollout log): not occupancy. */
    promptIsTotal?: boolean;
  },
): Promise<void> {
  // `inputTokens` already includes cache reads/writes (see readTokenUsage).
  const delta = {
    inputTokens: ev.inputTokens,
    outputTokens: ev.outputTokens,
    ...(ev.cachedInputTokens ? { cachedInputTokens: ev.cachedInputTokens } : {}),
    ...(ev.cacheWriteTokens ? { cacheWriteTokens: ev.cacheWriteTokens } : {}),
    ...(ev.estimated ? { estimated: true } : {}),
  };
  const stats = svc.promptStats.get(sessionId);
  const before = await svc.require(sessionId).catch(() => undefined);
  const reportedWindow =
    typeof ev.window === "number" && Number.isFinite(ev.window) && ev.window > 0
      ? Math.round(ev.window)
      : undefined;
  if (before && reportedWindow)
    reportedWindows.set(before.providerId, before.model, reportedWindow);
  const session = await svc.store.mutateSession(sessionId, (current) => {
    const msg = current.messages.find((m) => m.id === messageId);
    if (msg) msg.usage = addUsage(msg.usage, delta);
    current.usage = addUsage(current.usage, delta);
    if (ev.inputTokens <= 0) return;
    const hasCallSize = typeof ev.contextTokens === "number" && ev.contextTokens > 0;
    // A run total is not how full the context is; keep the estimate rather than overstate it.
    if (!hasCallSize && ev.promptIsTotal) {
      if (reportedWindow && current.context && current.context.window !== reportedWindow) {
        current.context = buildContextBreakdown({
          window: reportedWindow,
          reserved: stats?.reserved ?? 0,
          charsPerToken: current.charsPerToken,
          parts: stats?.parts ?? [],
          windowSource: "reported",
          providerKind: stats?.providerKind,
          cli: true,
        });
      }
      return;
    }
    // Prefer the last call's prompt size: run totals sum every call and overstate occupancy.
    const prompt = hasCallSize ? ev.contextTokens! : ev.inputTokens;
    if (stats) {
      current.charsPerToken = calibrateCharsPerToken(stats.chars, prompt, current.charsPerToken);
    }
    const window =
      reportedWindow ?? stats?.window ?? modelContextWindow(current.model, stats?.providerKind);
    const windowSource = reportedWindow ? "reported" : stats?.windowSource;
    const reserved = stats?.reserved ?? 0;
    const occupancy = occupancyFromCursorCliUsage({
      inputTokens: prompt,
      cachedInputTokens: Math.min(prompt, ev.cachedInputTokens ?? 0),
      window,
    });
    current.context = buildContextBreakdown({
      window,
      reserved,
      charsPerToken: current.charsPerToken,
      measuredUsed: occupancy.used,
      cachedInputTokens: occupancy.cachedInputTokens,
      parts: stats?.parts ?? [],
      ...(windowSource ? { windowSource } : {}),
      providerKind: stats?.providerKind,
      cli: true,
    });
  });
  if (session) {
    svc.hub.broadcast({ type: "session.updated", session });
    svc.recordSpend(session, delta);
  }
}
