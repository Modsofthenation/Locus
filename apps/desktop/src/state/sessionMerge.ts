import type { AgentSession, ChatImage, ChatMessage, SubagentLive, ToolCall } from "@locus/shared";

function argsEqual(a: ToolCall["arguments"], b: ToolCall["arguments"]): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** Same tool call for rendering: id, status, timing and output size. */
export function sameToolCall(a: ToolCall, b: ToolCall): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.approval === b.approval &&
    a.startedAt === b.startedAt &&
    a.finishedAt === b.finishedAt &&
    a.error === b.error &&
    a.result === b.result &&
    argsEqual(a.arguments, b.arguments)
  );
}

/** Keep the previous tool call array (and each call) when nothing a row renders changed. */
export function reuseToolCalls(
  prev: ToolCall[] | undefined,
  next: ToolCall[] | undefined,
): ToolCall[] | undefined {
  if (prev === next || !prev || !next) return next;
  let same = prev.length === next.length;
  const out = next.map((call, i) => {
    const old = prev[i];
    if (old && sameToolCall(old, call)) return old;
    same = false;
    return call;
  });
  return same ? prev : out;
}

function sameImages(a: ChatImage[] | undefined, b: ChatImage[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((img, i) => {
    const other = b[i]!;
    return img.mime === other.mime && img.name === other.name && img.base64 === other.base64;
  });
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * True when two snapshots of one message render the same. Cheap field checks; anything
 * unexpected counts as changed.
 */
export function sameChatMessage(a: ChatMessage, b: ChatMessage): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ChatMessage>;
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    if (key === "toolCalls") {
      const xs = x as ToolCall[] | undefined;
      const ys = y as ToolCall[] | undefined;
      if (!xs || !ys || xs.length !== ys.length) return false;
      if (!xs.every((call, i) => sameToolCall(call, ys[i]!))) return false;
      continue;
    }
    if (key === "images") {
      if (!sameImages(x as ChatImage[] | undefined, y as ChatImage[] | undefined)) return false;
      continue;
    }
    if (typeof x === "object" && typeof y === "object") {
      if (!sameJson(x, y)) return false;
      continue;
    }
    return false;
  }
  return true;
}

/** Reuse `prev` (or its tool calls) when `next` renders the same, so memoised rows can skip. */
export function reuseChatMessage(prev: ChatMessage, next: ChatMessage): ChatMessage {
  if (prev === next) return prev;
  if (sameChatMessage(prev, next)) return prev;
  const toolCalls = reuseToolCalls(prev.toolCalls, next.toolCalls);
  return toolCalls === next.toolCalls ? next : { ...next, toolCalls };
}

function reuseMessageList(prev: ChatMessage[], next: ChatMessage[]): ChatMessage[] {
  if (prev.length !== next.length) return next;
  return next.every((row, i) => row === prev[i]) ? prev : next;
}

function preferFullerMessage(local: ChatMessage, incoming: ChatMessage): ChatMessage {
  const nextMsg: ChatMessage = {
    ...incoming,
    content: local.content.length >= incoming.content.length ? local.content : incoming.content,
  };
  const oldThink = local.thinking ?? "";
  const newThink = incoming.thinking ?? "";
  if (oldThink.length >= newThink.length && local.thinking != null) {
    nextMsg.thinking = local.thinking;
  }
  const localTools = local.toolCalls;
  const incomingTools = incoming.toolCalls;
  if (
    localTools?.length &&
    (!incomingTools?.length ||
      localTools.some((call, i) => {
        const other = incomingTools[i];
        if (!other) return true;
        return (
          (call.result?.length ?? 0) > (other.result?.length ?? 0) ||
          JSON.stringify(call.arguments).length > JSON.stringify(other.arguments).length
        );
      }))
  ) {
    nextMsg.toolCalls = localTools;
  }
  if (local.images?.some((img) => img.base64)) nextMsg.images = local.images;
  if (local.screenshotBase64) nextMsg.screenshotBase64 = local.screenshotBase64;
  return nextMsg;
}

function mergeSubagentRows(
  prev: SubagentLive[] | undefined,
  next: SubagentLive[] | undefined,
): SubagentLive[] | undefined {
  if (!next?.length) return prev;
  if (!prev?.length) return next;
  const prevById = new Map(prev.map((row) => [row.id, row]));
  return next.map((row) => {
    const old = prevById.get(row.id);
    if (!old?.messages?.length) return row;
    const oldById = new Map(old.messages.map((message) => [message.id, message]));
    const messages = (row.messages ?? []).map((message) => {
      const prevMsg = oldById.get(message.id);
      return prevMsg ? preferFullerMessage(prevMsg, message) : message;
    });
    return { ...old, ...row, messages };
  });
}

function listViewNeedsRefetch(prev: AgentSession, next: AgentSession): boolean {
  const prevIds = new Set(prev.messages.map((row) => row.id));
  if (next.messages.length !== prev.messages.length) return true;
  if (next.messages.some((row) => !prevIds.has(row.id))) return true;
  const prevAgents = new Map((prev.subagents ?? []).map((row) => [row.id, row]));
  for (const row of next.subagents ?? []) {
    const old = prevAgents.get(row.id);
    if (!old) return true;
    const oldIds = new Set((old.messages ?? []).map((message) => message.id));
    if ((row.messages ?? []).some((message) => !oldIds.has(message.id))) return true;
  }
  return false;
}

/** Merge a streaming Session snapshot into the fuller local transcript. */
export function mergeSession(prev: AgentSession, next: AgentSession): AgentSession {
  if (next.listView && !prev.listView && prev.messages.length > 0) {
    const { listView: _drop, messages: _messages, subagents: _subagents, ...meta } = next;
    const prevById = new Map(prev.messages.map((row) => [row.id, row]));
    const messages = next.messages.map((message) => {
      const old = prevById.get(message.id);
      return old ? reuseChatMessage(old, preferFullerMessage(old, message)) : message;
    });
    const merged: AgentSession = {
      ...prev,
      ...meta,
      messages: reuseMessageList(prev.messages, messages),
      subagents: mergeSubagentRows(prev.subagents, next.subagents),
    };
    if (listViewNeedsRefetch(prev, next)) merged.listView = true;
    else delete merged.listView;
    return merged;
  }
  const prevById = new Map(prev.messages.map((row) => [row.id, row]));
  const messages = next.messages.map((m) => {
    const old = prevById.get(m.id);
    if (!old) return m;
    let nextMsg = m;
    if (old.content.length > m.content.length && old.content.startsWith(m.content)) {
      nextMsg = { ...nextMsg, content: old.content };
    }
    const oldThink = old.thinking ?? "";
    const newThink = m.thinking ?? "";
    if (oldThink.length > newThink.length && oldThink.startsWith(newThink)) {
      nextMsg = { ...nextMsg, thinking: oldThink };
    }
    return reuseChatMessage(old, nextMsg);
  });
  const merged = { ...next, messages: reuseMessageList(prev.messages, messages) };
  if (!next.listView) delete merged.listView;
  return merged;
}
