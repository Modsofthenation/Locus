import {
  toolCallCommand,
  toolCallState,
  chatMessageImages,
  type AgentSession,
  type ChatMessage,
  isHiddenChatMessage,
  operatorVisibleText,
} from "@locus/shared";
import { dialogue } from "./conversation";

export type Artifact = {
  id: string;
  language: string;
  source: string;
  name: string;
  messageId: string;
};
export function artifacts(messages: ChatMessage[]) {
  const result: Artifact[] = [];
  for (const m of messages) {
    if (m.role !== "assistant" || isHiddenChatMessage(m)) continue;
    const content = operatorVisibleText(m.role, m.content);
    let i = 0;
    for (const block of content.matchAll(/^```([\w.+-]*)[ \t]*([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm)) {
      const language = block[1]?.toLowerCase() || "txt";
      const path =
        block[2]?.trim() || content.slice(0, block.index).match(/`([\w./-]+\.\w+)`[:\s]*$/)?.[1];
      result.push({
        id: m.id + "-" + i++,
        messageId: m.id,
        language,
        source: block[3]!,
        name: path || "Snippet " + (result.length + 1) + "." + language,
      });
    }
    for (const img of chatMessageImages(m)) {
      if (img.base64)
        result.push({
          id: m.id + "-img" + i++,
          messageId: m.id,
          language: "image",
          name: "Image " + i,
          source: img.base64,
        });
    }
  }
  return result;
}
export function csvRows(input: string) {
  const rows: string[][] = [];
  let field = "",
    quoted = false,
    row: string[] = [];
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (c === '"') {
      if (quoted && input[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === "," || c === "\n")) {
      row.push(field);
      field = "";
      if (c === "\n") {
        rows.push(row);
        row = [];
      }
    } else if (c !== "\r") field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}
export function revision(messages: ChatMessage[], id: string) {
  const rows = dialogue(messages);
  const at = rows.findIndex((m) => m.id === id);
  if (at < 0) return;
  let i = at;
  while (i >= 0 && rows[i]?.role !== "user") i--;
  if (i < 0) return;
  return { prompt: rows[i]!, before: rows[i - 1]?.id };
}
export function transcript(session: AgentSession, kind: string) {
  const rows = dialogue(session.messages).map(({ role, content, createdAt }) => ({
    role,
    content,
    createdAt,
  }));
  if (kind === "json") return JSON.stringify({ title: session.title, messages: rows }, null, 2);
  const md = [
    "# " + session.title,
    ...rows.map((m) => "## " + m.role + " · " + m.createdAt + "\n\n" + m.content),
  ].join("\n\n");
  if (kind !== "html") return md;
  return (
    '<!doctype html><meta charset="utf-8"><title>Chat</title><style>pre{white-space:pre-wrap;font:16px/1.6 system-ui;max-width:760px;margin:auto}</style><pre>' +
    md.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
    "</pre>"
  );
}
export function download(name: string, text: string | Blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    typeof text === "string" ? new Blob([text], { type: "text/plain;charset=utf-8" }) : text,
  );
  link.download = name.replace(/[^\w.-]/g, "_");
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export function segments(rows: ChatMessage[], marks: string[]) {
  const events: { id: string; label: string; type: string; time: string }[] = [];
  for (const m of rows) {
    if (isHiddenChatMessage(m)) continue;
    const calls = m.toolCalls ?? [];
    const command = calls.map(toolCallCommand).find(Boolean);
    const type = m.compact
      ? "Compaction"
      : marks.includes(m.id)
        ? "Bookmark"
        : m.role === "user"
          ? m.steer
            ? "Steer"
            : "Prompt"
          : calls.some((c) => toolCallState(c) === "failed") ||
              (m.role === "system" && /error|failed/i.test(m.content))
            ? "Error"
            : calls.some((c) => c.approval === "needed" && !c.finishedAt)
              ? "Approval"
              : calls.some((c) => /write|edit|patch/.test(c.name))
                ? "Change"
                : command
                  ? "Command"
                  : /\b(decided|decision|recommendation)\b/i.test(m.content)
                    ? "Decision"
                    : "";
    if (type)
      events.push({
        id: m.id,
        label:
          operatorVisibleText(m.role, m.content).slice(0, 120) ||
          command?.slice(0, 120) ||
          calls[0]?.name ||
          type,
        type,
        time: m.createdAt,
      });
  }
  return events;
}
