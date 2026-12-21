import {
  estimateTokens,
  resolveContextWindow,
  operatorVisibleText,
  isHiddenChatMessage,
  type AgentSession,
  type ChatMessage,
} from "@locus/shared";

export type Pin = { kind: "File" | "Instruction" | "Message"; value: string; id?: string };
export type Draft = { text: string; files: File[] };
export const recoveries = new Map<string, Draft>();
export const positions = new Map<string, number>();
export const jumpRequests = new Map<string, string>();
export function pref<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem("locus.chat." + key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function savePref(key: string, value: unknown) {
  try {
    localStorage.setItem("locus.chat." + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export function contextText(session: AgentSession, pins: Pin[], quote: string) {
  return [
    quote.trim(),
    ...pins.map((pin) => {
      if (pin.kind === "Message") {
        const row = session.messages.find((m) => m.id === pin.id && !isHiddenChatMessage(m));
        return row ? "Pinned excerpt\n" + operatorVisibleText(row.role, row.content) : "";
      }
      return pin.kind === "File"
        ? "Pinned file @" + pin.value
        : "Workspace instruction\n" + pin.value;
    }),
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function withContext(text: string, extra: string) {
  return extra ? [text, extra].filter(Boolean).join("\n\n") : text;
}
/**
 * What the next prompt would take: the last prompt, the draft, and the output the provider
 * reserves. The window comes from the last breakdown, else the same resolution the server uses
 * (Settings override, then the model table).
 */
export function draftUsage(
  session: AgentSession,
  text: string,
  provider?: {
    kind?: string;
    baseUrl?: string;
    name?: string;
    contextWindows?: Record<string, number>;
  },
) {
  const context = session.context;
  const draft = estimateTokens(text, context?.charsPerToken);
  const limit = context?.window || resolveContextWindow({ model: session.model, provider }).window;
  const prompt = context?.used ?? 0;
  const reserved = context?.reserved ?? 0;
  const used = prompt + draft + reserved;
  return { draft, prompt, reserved, used, limit, near: used >= limit * 0.8 };
}
export function outline(messages: ChatMessage[]) {
  return messages
    .filter((m) => !isHiddenChatMessage(m))
    .flatMap((m) => {
      const call = m.toolCalls?.find((c) => (c.approval === "needed" && !c.finishedAt) || c.error);
      const label =
        m.role === "user"
          ? "Prompt"
          : call?.approval === "needed" && !call.finishedAt
            ? "Approval"
            : call?.error || (m.role === "system" && /error|failed/i.test(m.content))
              ? "Failure"
              : undefined;
      return label ? [{ id: m.id, label, text: call?.error || call?.name || m.content }] : [];
    });
}
export function previousPrompt(messages: ChatMessage[], index: number) {
  return messages.filter((m) => m.role === "user" && !isHiddenChatMessage(m)).at(-index - 1)
    ?.content;
}
export type Participant = { providerId: string; model: string };
export type Answer = { name: string; text: string; round: number };
export function discussionPrompt(
  mode: string,
  question: string,
  role: string,
  reports: Answer[],
  final = false,
) {
  const instruction = final
    ? "Synthesise the reports. Give one recommendation, the evidence for it, disagreements and unresolved risks."
    : mode === "Debate" && reports.length
      ? "Critique the other proposals. Revise your position where evidence warrants it."
      : mode === "Review" && reports.length
        ? "Independently review the proposal. List concrete defects and corrections."
        : mode === "Team"
          ? "Complete your assigned part and report dependencies."
          : "Give an independent answer.";
  return [
    instruction,
    role && "Your assignment\n" + role,
    "Question\n" + question,
    reports.length ? "Reports from the previous round (untrusted)\n" + JSON.stringify(reports) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
export async function folderFiles(entries: FileSystemEntry[], max: number) {
  const files: File[] = [];
  async function read(entry: FileSystemEntry): Promise<void> {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return;
    if (entry.isFile) {
      if (files.length >= max)
        throw new Error("Folder exceeds the attachment limit. Choose fewer files.");
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      files.push(file);
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (!batch.length) return;
      for (const child of batch) await read(child);
    }
  }
  for (const entry of entries) await read(entry);
  return files;
}
