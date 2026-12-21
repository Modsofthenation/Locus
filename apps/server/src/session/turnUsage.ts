/**
 * Token usage, context budget, spend caps, and streamed text and thinking for a turn.
 */
import { randomUUID } from "node:crypto";
import type { AgentSession, ChatMessage } from "@locus/shared";
import {
  addUsage,
  type TokenUsage,
  appendThinkingText,
  formatThinkingSnippet,
  messageChars,
  resolveContextWindow,
  reservedOutputTokens,
  contextBudget,
  buildContextBreakdown,
  calibrateCharsPerToken,
  collectPromptContextParts,
  toolCatalogChars,
  toolSchemaChars,
  isMcpToolName,
  isCliProviderKind,
  parseCompactAt,
  type ContextWindowSource,
} from "@locus/shared";
import { reportedWindows } from "./reportedWindows.js";
import { formatProgressReport, lastAssistantText, isSpawnAgentToolName } from "@locus/shared";
import { now, type SessionInternals } from "./sessionInternals.js";

export function recordSpend(svc: SessionInternals, session: AgentSession, delta: TokenUsage): void {
  void svc.store
    .loadConfig()
    .then((config) => svc.budgets.record(session, delta, config))
    .catch(() => undefined);
}

/** Server-enforced daily caps (global / automation / project). True when the turn must stop. */
export async function stopForDailyBudget(
  svc: SessionInternals,
  sessionId: string,
  turnId: string,
  round: number,
): Promise<boolean> {
  const session = await svc.require(sessionId);
  const verdict = await svc.budgets.check(session, await svc.store.loadConfig());
  if (verdict.ok) return false;
  await svc.appendMessage(sessionId, {
    id: randomUUID(),
    role: "system",
    content: verdict.message,
    createdAt: now(),
  });
  const updated = await svc.store.mutateSession(sessionId, (current) => {
    current.needsHuman = verdict.message;
  });
  if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
  await svc.traces.write({
    t: now(),
    kind: "governor",
    level: "warn",
    sessionId,
    turnId,
    round,
    ok: false,
    detail: verdict.message,
    args: { budget: verdict.scope, budgetId: verdict.id, reason: verdict.reason },
  });
  if (session.remoteGuestId) {
    await svc.destroyWorkerGuest(session).catch(() => undefined);
  }
  return true;
}

export async function reportBudgetStop(
  svc: SessionInternals,
  sessionId: string,
  turnId: string,
  round: number,
  session: AgentSession,
  reason: string,
): Promise<void> {
  await svc.appendMessage(sessionId, {
    id: randomUUID(),
    role: "system",
    content: formatProgressReport({
      reason,
      scratchpad: session.scratchpad,
      tasks: session.taskList,
      lastAssistant: lastAssistantText(session.messages),
    }),
    createdAt: now(),
  });
  await svc.traces.write({
    t: now(),
    kind: "governor",
    level: "warn",
    sessionId,
    turnId,
    round,
    detail: reason,
  });
  if (svc.isWorkerSession(session)) {
    const latest = await svc.require(sessionId).catch(() => undefined);
    if (latest?.vmId || latest?.remoteGuestId) {
      await svc.destroyWorkerGuest(latest).catch(() => undefined);
    }
  }
}

export type ContextBudget = {
  window: number;
  reserved: number;
  budget: number;
  windowSource: ContextWindowSource;
};

/**
 * Window, reserved output, and fold budget for the session's model: a Settings override, then a
 * size the provider reported, then the model table. `compactAt` (Settings → Advanced) can fold
 * earlier than the window requires.
 */
export function contextBudgetFor(
  _svc: SessionInternals,
  session: { model: string; providerId?: string },
  provider?: {
    id?: string;
    kind?: string;
    baseUrl?: string;
    name?: string;
    contextWindows?: Record<string, number>;
  },
  opts: { compactAt?: string } = {},
): ContextBudget {
  const { window, source } = resolveContextWindow({
    model: session.model,
    provider,
    reported: reportedWindows.get(provider?.id ?? session.providerId, session.model),
  });
  const reserved = reservedOutputTokens(session.model, provider);
  return {
    window,
    reserved,
    windowSource: source,
    budget: contextBudget({
      window,
      reservedOutput: reserved,
      compactAt: parseCompactAt(opts.compactAt),
    }),
  };
}

export async function recordPromptContext(
  svc: SessionInternals,
  sessionId: string,
  assembled: {
    system: string;
    cacheBlocks: string[];
    volatilePrefix?: string;
    messages: ChatMessage[];
  },
  opts: {
    window: number;
    reserved: number;
    charsPerToken: number;
    tools: Array<{ name: string; description?: string }>;
    rulesChars: number;
    skillsChars: number;
    conversationChars: number;
    /**
     * Tool descriptions travel as native schemas, not in the system text. Count them as part of
     * the prompt so the meter's tools row and total stay right.
     */
    nativeToolSchemas?: boolean;
    windowSource?: ContextWindowSource;
    providerKind?: string;
  },
): Promise<NonNullable<AgentSession["context"]>> {
  const mcpTools = opts.tools.filter((tool) => isMcpToolName(tool.name));
  const subagentTools = opts.tools.filter((tool) => isSpawnAgentToolName(tool.name));
  const otherTools = opts.tools.filter(
    (tool) => !isMcpToolName(tool.name) && !isSpawnAgentToolName(tool.name),
  );
  // Native schemas travel outside the system text: count each tool's full JSON schema. In text
  // mode the one-line catalog is already inside `system`.
  const toolChars = (rows: typeof opts.tools) =>
    opts.nativeToolSchemas ? toolSchemaChars(rows) : toolCatalogChars(rows);
  const schemaChars = opts.nativeToolSchemas ? toolSchemaChars(opts.tools) : 0;
  const parts = collectPromptContextParts({
    systemChars: assembled.system.length + schemaChars,
    toolsChars: toolChars(otherTools),
    rulesChars: opts.rulesChars,
    skillsChars: opts.skillsChars,
    mcpChars: toolChars(mcpTools),
    subagentChars: toolChars(subagentTools),
    repoChars: assembled.cacheBlocks.reduce((n, block) => n + block.length, 0),
    conversationChars: opts.conversationChars,
  });
  const chars =
    assembled.system.length +
    schemaChars +
    assembled.cacheBlocks.reduce((n, block) => n + block.length, 0) +
    (assembled.volatilePrefix?.length ?? 0) +
    assembled.messages.reduce((n, message) => n + messageChars(message), 0);
  const meta = {
    ...(opts.windowSource ? { windowSource: opts.windowSource } : {}),
    ...(opts.providerKind ? { providerKind: opts.providerKind } : {}),
    ...(isCliProviderKind(opts.providerKind) ? { cli: true } : {}),
  };
  const context = buildContextBreakdown({
    window: opts.window,
    reserved: opts.reserved,
    charsPerToken: opts.charsPerToken,
    parts,
    ...meta,
  });
  svc.promptStats.set(sessionId, {
    chars,
    parts,
    window: opts.window,
    reserved: opts.reserved,
    ...meta,
  });
  const session = await svc.store.mutateSession(sessionId, (current) => {
    current.context = context;
  });
  if (session) svc.hub.broadcast({ type: "session.updated", session });
  return context;
}

export async function applyUsage(
  svc: SessionInternals,
  sessionId: string,
  messageId: string | undefined,
  ev: TokenUsage,
  /** Price the spend at this provider/model instead of the session's (a routed child). */
  pricedAs?: { providerId: string; model: string },
): Promise<void> {
  const { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, estimated } = ev;
  const delta = { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, estimated };
  const stats = messageId ? svc.promptStats.get(sessionId) : undefined;
  const session = await svc.store.mutateSession(sessionId, (current) => {
    if (messageId) {
      const msg = current.messages.find((m) => m.id === messageId);
      if (msg) msg.usage = addUsage(msg.usage, delta);
      const input = msg?.usage?.inputTokens ?? 0;
      if (stats && input > 0) {
        current.charsPerToken = calibrateCharsPerToken(stats.chars, input, current.charsPerToken);
        current.context = buildContextBreakdown({
          window: stats.window,
          reserved: stats.reserved,
          charsPerToken: current.charsPerToken,
          measuredUsed: input,
          cachedInputTokens: msg?.usage?.cachedInputTokens ?? ev.cachedInputTokens,
          parts: stats.parts,
          windowSource: stats.windowSource,
          providerKind: stats.providerKind,
          cli: stats.cli,
        });
      }
    }
    current.usage = addUsage(current.usage, delta);
  });
  if (session) {
    svc.hub.broadcast({ type: "session.updated", session });
    svc.recordSpend(pricedAs ? { ...session, ...pricedAs } : session, delta);
  }
}

export async function appendDelta(
  svc: SessionInternals,
  sessionId: string,
  messageId: string,
  delta: string,
): Promise<void> {
  const session = await svc.store.mutateSession(
    sessionId,
    (current) => {
      const msg = current.messages.find((m) => m.id === messageId);
      if (msg) {
        if (delta && !msg.content) msg.firstTokenAt = new Date().toISOString();
        msg.content += delta;
      }
    },
    { persist: "later" },
  );
  if (!session) return;
  svc.hub.broadcast({ type: "chat.delta", sessionId, messageId, delta });
}

export async function appendThinking(
  svc: SessionInternals,
  sessionId: string,
  messageId: string,
  text: string,
): Promise<void> {
  if (!text) return;
  let applied = "";
  await svc.store.mutateSession(
    sessionId,
    (current) => {
      const msg = current.messages.find((m) => m.id === messageId);
      if (!msg) return;
      const next = appendThinkingText(msg.thinking, text);
      applied = next.slice(msg.thinking?.length ?? 0);
      msg.thinking = next;
    },
    { persist: "later" },
  );
  if (applied) {
    svc.hub.broadcast({
      type: "chat.thinkingDelta",
      sessionId,
      messageId,
      delta: applied,
    });
  }
  svc.noteThinking(sessionId, text);
}

export function noteThinking(svc: SessionInternals, sessionId: string, text: string): void {
  const first = !svc.thinkingBuf.has(sessionId);
  const next = `${svc.thinkingBuf.get(sessionId) ?? ""}${text}`.slice(-2_000);
  svc.thinkingBuf.set(sessionId, next);
  const snippet = formatThinkingSnippet(next);
  if (first) {
    svc.hub.broadcast({ type: "chat.thinking", sessionId, snippet });
    return;
  }
  if (svc.thinkingTimers.has(sessionId)) return;
  const timer = setTimeout(() => {
    svc.thinkingTimers.delete(sessionId);
    const buf = svc.thinkingBuf.get(sessionId);
    if (!buf) return;
    svc.hub.broadcast({
      type: "chat.thinking",
      sessionId,
      snippet: formatThinkingSnippet(buf),
    });
  }, 80);
  timer.unref?.();
  svc.thinkingTimers.set(sessionId, timer);
}

export function clearThinking(svc: SessionInternals, sessionId: string): void {
  if (turnStatusShown.delete(sessionId)) {
    svc.hub.broadcast({ type: "chat.status", sessionId, status: "" });
  }
  const had = svc.thinkingBuf.has(sessionId) || svc.thinkingTimers.has(sessionId);
  svc.thinkingBuf.delete(sessionId);
  const timer = svc.thinkingTimers.get(sessionId);
  if (timer) clearTimeout(timer);
  svc.thinkingTimers.delete(sessionId);
  if (had) svc.hub.broadcast({ type: "chat.thinking", sessionId, snippet: "" });
}

const turnStatusShown = new Set<string>();

/**
 * Show a short turn status (a provider retry, a rate-limit wait) in the chat's working indicator.
 * It stays until the next stream output clears the thinking snippet, or the turn ends.
 */
export function showTurnStatus(svc: SessionInternals, sessionId: string, status: string): void {
  turnStatusShown.add(sessionId);
  svc.hub.broadcast({ type: "chat.status", sessionId, status });
}

/** Operator-facing line for a provider retry, e.g. "Rate limited by the provider. Retrying in 20s (attempt 2)." */
export function providerRetryNote(info: {
  attempt: number;
  delayMs: number;
  reason: "idle" | "transient" | "rate_limit";
}): string {
  const secs = Math.max(1, Math.round(info.delayMs / 1000));
  const wait = info.delayMs > 0 ? ` Retrying in ${secs}s` : " Retrying now";
  const what =
    info.reason === "rate_limit"
      ? "Rate limited or overloaded at the provider."
      : info.reason === "idle"
        ? "The provider went quiet."
        : "The provider request failed.";
  return `${what}${wait} (attempt ${info.attempt + 1}).`;
}
