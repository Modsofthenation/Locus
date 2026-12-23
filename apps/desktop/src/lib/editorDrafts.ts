const PREFIX = "locus.ideDrafts.";
const MAX_FILES = 12;
const MAX_BYTES = 200_000;

/** `base` is the tag of the file the draft was started from, so a later open can spot a newer one. */
export type EditorDraft = { content: string; base?: string };

export function draftStorageKey(sessionId: string): string {
  return `${PREFIX}${sessionId}`;
}

export function loadEditorDrafts(
  sessionId: string,
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): Record<string, EditorDraft> {
  if (!storage || !sessionId) return {};
  try {
    const parsed = JSON.parse(storage.getItem(draftStorageKey(sessionId)) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, EditorDraft> = {};
    for (const [path, content] of Object.entries(parsed as Record<string, unknown>)) {
      if (!path.trim()) continue;
      // Drafts saved before `base` existed are plain strings.
      if (typeof content === "string") out[path] = { content };
      const row = content as { content?: unknown; base?: unknown } | null;
      if (typeof row?.content !== "string") continue;
      out[path] = {
        content: row.content,
        base: typeof row.base === "string" ? row.base : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveEditorDrafts(
  sessionId: string,
  drafts: Record<string, EditorDraft>,
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined = globalThis.localStorage,
): void {
  if (!storage || !sessionId) return;
  const entries = Object.entries(drafts)
    .filter(([, draft]) => draft.content.length <= MAX_BYTES)
    .slice(0, MAX_FILES);
  if (!entries.length) {
    try {
      storage.removeItem(draftStorageKey(sessionId));
    } catch {
      /* quota / private mode */
    }
    return;
  }
  try {
    storage.setItem(draftStorageKey(sessionId), JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* quota / private mode */
  }
}
