import { createContext, useContext, useState } from "react";
import { type ChatMessage } from "@locus/shared";
export type ActivityMode = "Clean" | "Standard" | "Detailed";
export const ActivityContext = createContext<ActivityMode>("Standard");
export const SearchContext = createContext("");
export type ConversationPanel =
  | { kind: "context" | "bookmarks" | "team" | "handover" }
  | { kind: "message"; message: ChatMessage; selection: string }
  | { kind: "edit"; id: string; text: string; paused?: boolean };
export const ConversationContext = createContext<{
  reviewChanges?: () => void;
  previewApp?: () => void;
  discuss?: (seed: import("./ReplyActions").DiscussionSeed) => void;
  jump?: (id: string) => void;
  folded?: string[];
  toggleFold?: (id: string) => void;
  preview?: (id: string) => void;
  open: (panel: ConversationPanel) => void;
  insert: (content: string) => void;
  marks: string[];
  provider?: import("@locus/shared").AiProvider;
  model: string;
  openPath: (path: string, line?: number) => void;
} | null>(null);

export function MessageOptions({ message, visible }: { message: ChatMessage; visible: string }) {
  const controls = useContext(ConversationContext);
  const [selection, setSelection] = useState("");
  if (!controls) return null;
  return (
    <>
      {message.role === "user" && controls.toggleFold && (
        <button
          className="btn small ghost"
          aria-label={controls.folded?.includes(message.id) ? "Expand turn" : "Collapse turn"}
          onClick={() => controls.toggleFold?.(message.id)}
        >
          {controls.folded?.includes(message.id) ? "Show reply" : "−"}
        </button>
      )}
      <button
        type="button"
        className="btn small ghost"
        data-bookmarked={controls.marks.includes(message.id) || undefined}
        aria-label="Message actions"
        title="Reply, bookmark or branch"
        onPointerDown={(e) => {
          const range = window.getSelection();
          const node = e.currentTarget.closest(".msg");
          setSelection(
            range?.anchorNode &&
              range.focusNode &&
              node?.contains(range.anchorNode) &&
              node.contains(range.focusNode)
              ? range.toString().trim()
              : "",
          );
        }}
        onClick={(e) => {
          controls.open({
            kind: "message",
            message: { ...message, content: visible },
            selection: e.detail ? selection : "",
          });
          setSelection("");
        }}
      >
        {controls.marks.includes(message.id) ? "★" : "•••"}
      </button>
    </>
  );
}

export function Suggestions({ items }: { items: string[][] }) {
  const controls = useContext(ConversationContext);
  if (!controls) return null;
  return (
    <div className="conversation-actions followup-actions">
      {items.map(([label, prompt]) => (
        <button
          className="btn small ghost"
          type="button"
          key={label}
          onClick={() => controls.insert(prompt!)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function readBookmarks(id?: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem("locus.bookmarks." + id) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
