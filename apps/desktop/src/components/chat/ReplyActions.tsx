import { useContext, useEffect, useRef, useState } from "react";
import { ConversationContext } from "./ConversationControls";

export type DiscussionSeed = {
  messageId?: string;
  text: string;
  mode: "Solo" | "Team" | "Debate" | "Consensus" | "Review";
  roles?: string[];
};

export function ReplyActions({ text, messageId }: { text: string; messageId?: string }) {
  const ctx = useContext(ConversationContext);
  const [reading, setReading] = useState(false);
  const speech = useRef<SpeechSynthesisUtterance | null>(null);
  const [error, setError] = useState("");
  useEffect(
    () => () => {
      if (speech.current) {
        speech.current = null;
        window.speechSynthesis.cancel();
      }
    },
    [],
  );
  if (!ctx) return null;
  function read() {
    const engine = window.speechSynthesis;
    if (speech.current) {
      engine.cancel();
      speech.current = null;
      setReading(false);
      return;
    }
    const voice = engine
      .getVoices()
      .find((v) => v.localService && v.lang.split("-")[0] === navigator.language.split("-")[0]);
    if (!voice) {
      setError("No local voice available for this language.");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.onend = utterance.onerror = () => {
      if (speech.current === utterance) {
        speech.current = null;
        setReading(false);
      }
    };
    speech.current = utterance;
    setReading(true);
    setError("");
    engine.speak(utterance);
  }
  return (
    <details className="reply-actions">
      <summary>Explore reply</summary>
      <div className="chat-row">
        {ctx.discuss &&
          (
            [
              ["Ask another model", "Solo", "Give a second opinion."],
              ["Challenge", "Debate", "Challenge this approach and propose alternatives."],
              [
                "Review",
                "Team",
                "Review the proposed work independently. Identify missing evidence.",
              ],
              [
                "Combine approaches",
                "Consensus",
                "Compare alternatives and combine their strongest parts.",
              ],
            ] as const
          ).map(([label, mode, brief]) => (
            <button
              type="button"
              className="btn small"
              key={label}
              onClick={() =>
                ctx.discuss?.({
                  mode,
                  messageId,
                  text: brief + "\n\nQuoted answer:\n" + text,
                  roles: mode === "Team" ? ["Security", "Performance"] : undefined,
                })
              }
            >
              {label}
            </button>
          ))}
        {typeof window !== "undefined" && window.speechSynthesis && (
          <button type="button" className="btn small" onClick={read}>
            {reading ? "Stop reading" : "Read aloud"}
          </button>
        )}
        {error && <span role="status">{error}</span>}
      </div>
    </details>
  );
}

export function SelectionActions({
  excerpt,
  id,
  insert,
  copy,
  discuss,
  jump,
}: {
  excerpt: string;
  id: string;
  insert: (s: string) => void;
  copy: (s: string) => void;
  discuss: (seed: DiscussionSeed) => void;
  jump: (id: string) => void;
}) {
  const quote = "> Reply to [" + id + "]\n> " + excerpt.replaceAll("\n", "\n> ");
  function draft(prompt: string) {
    insert(quote + "\n\n" + prompt);
    window.getSelection()?.removeAllRanges();
  }
  return (
    <div className="chat-row selection-actions" onMouseDown={(e) => e.preventDefault()}>
      <button
        type="button"
        className="btn small"
        title="Reply to selection (Ctrl/⌘+Shift+R)"
        onClick={() => draft("")}
      >
        Reply to selection
      </button>
      <button
        type="button"
        className="btn small"
        onClick={() => discuss({ mode: "Solo", messageId: id, text: quote + "\n\n" })}
      >
        Ask separately
      </button>
      <button
        type="button"
        className="btn small"
        onClick={() => draft("Explain this in plain language.")}
      >
        Explain
      </button>
      <button type="button" className="btn small" onClick={() => draft("Change this to ")}>
        Change
      </button>
      <button type="button" className="btn small" onClick={() => copy(excerpt)}>
        Copy
      </button>
      <button type="button" className="btn small" onClick={() => jump(id)}>
        Source
      </button>
    </div>
  );
}
export function ReplySource({ text }: { text: string }) {
  const ctx = useContext(ConversationContext);
  const id = text.match(/^> Reply to \[([\w.-]+)\]$/m)?.[1];
  if (!id || !ctx?.jump) return null;
  return (
    <button type="button" className="btn small ghost" onClick={() => ctx.jump?.(id)}>
      ↩ Original reply
    </button>
  );
}
