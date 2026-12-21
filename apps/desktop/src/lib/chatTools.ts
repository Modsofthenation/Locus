import {
  type AgentSession,
  type ChatMessage,
  isHiddenChatMessage,
  operatorVisibleText,
} from "@locus/shared";

import { pref } from "./chatWorkspace";

export type Note = {
  id: string;
  scope: string;
  topic: string;
  text: string;
  at: number;
  session: string;
  message?: string;
};
export function notesFor(session: AgentSession) {
  if (session.chatLibrary?.temporary) return [];
  const scopes = [
    "personal",
    "chat." + session.id,
    ...(session.projectId ? ["project." + session.projectId] : []),
  ];
  return pref<Note[]>("knowledge", []).filter((n) => scopes.includes(n.scope));
}
export function latestCommands(messages: ChatMessage[]) {
  const calls = new Map<string, string>();
  for (let i = messages.length - 1; i >= 0 && calls.size < 6; i--) {
    const row = messages[i]!;
    if (isHiddenChatMessage(row)) continue;
    for (const c of row.toolCalls ?? []) {
      if (!c.arguments?.command || calls.has(c.id)) continue;
      calls.set(
        c.id,
        ("$ " + String(c.arguments.command) + "\n" + (c.error || c.result || "")).slice(-4000),
      );
    }
  }
  return [...calls.values()].reverse().join("\n\n");
}
export function failures(messages: ChatMessage[]) {
  return messages
    .filter((m) => !isHiddenChatMessage(m))
    .flatMap((m) =>
      m.role === "system" && /failed|error/i.test(m.content)
        ? [operatorVisibleText(m.role, m.content)]
        : (m.toolCalls?.flatMap((t) => (t.error ? [t.name + " · " + t.error] : [])) ?? []),
    )
    .slice(-5)
    .join("\n")
    .slice(-5000);
}
export function classifyPaste(text: string) {
  if (/^https?:\/\/\S+$/i.test(text.trim())) return "URL";
  if (/^(?:\$ |PS [^>]+> |[\w.-]+@[^ ]+[$#] )/m.test(text)) return "Terminal";
  if (/^\s*[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return "JSON";
    } catch {
      /* incomplete */
    }
  }
  if (/traceback|exception|\berror[: ]|\bfailed\b|^\s+at \w+\./im.test(text)) return "Error";
  if (/^\[?\d{4}-\d\d-\d\d|\b(INFO|WARN|DEBUG)\b/m.test(text)) return "Log";
  if (/^(export |import |const |function |class |def |\s*<\w+.*>)/m.test(text)) return "Code";
  return "Text";
}
export function suggestions(session: AgentSession, text: string) {
  const q = text.trim().toLowerCase();
  if (q.length < 3) return [];
  const matches = new Set<string>();
  for (let i = session.messages.length - 1; i >= 0 && matches.size < 3; i--) {
    const m = session.messages[i]!;
    if (m.role !== "user" || isHiddenChatMessage(m)) continue;
    const value = operatorVisibleText(m.role, m.content).trim();
    if (value.length < 500 && value.length > q.length && value.toLowerCase().startsWith(q))
      matches.add(value);
  }
  return [...matches];
}
export function groupsFor(session: AgentSession, unread: string[]) {
  return [
    session.status === "running" ? "Running" : "",
    session.needsHuman ||
    session.messages
      .slice(-10)
      .some((m) => m.toolCalls?.some((c) => c.approval === "needed" && !c.finishedAt))
      ? "Needs attention"
      : "",
    unread.includes(session.id) ? "Unread" : "",
  ].filter(Boolean);
}
export function relativeDate(iso: string) {
  const age = Math.max(0, Date.now() - Date.parse(iso));
  if (!Number.isFinite(age)) return "";
  return age < 60000
    ? "Now"
    : age < 3600000
      ? Math.floor(age / 60000) + "m ago"
      : age < 86400000
        ? Math.floor(age / 3600000) + "h ago"
        : Math.floor(age / 86400000) + "d ago";
}
export function plainText(markdown: string) {
  return markdown
    .replace(/^```[^\n]*$/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__|`)(.+?)\1/g, "$2")
    .trim();
}
