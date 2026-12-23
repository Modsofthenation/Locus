import { useState } from "react";

// Keep unsent text in memory only. A completed request may belong to a
// different conversation, or the author may already have edited the text.
export function useSlackDraft(channelId: string | null, threadTs?: string | null) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const key = JSON.stringify([channelId, threadTs]);
  const draft = drafts[key] ?? "";
  function update(text: string) {
    setDrafts((current) => ({ ...current, [key]: text }));
  }
  function sent() {
    setDrafts((current) => {
      if (current[key] !== draft) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }
  return [draft, update, sent] as const;
}
