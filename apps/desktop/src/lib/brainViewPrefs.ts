/** Host-global: Brain is one shared document, not per Host checkout. */
export const BRAIN_VIEW_PREFS_KEY = "locus.brainView";

export type BrainView = "knowledge" | "review" | "map";

export interface BrainViewPrefs {
  view: BrainView;
  /** Indexed checkout key, or null for all repos. */
  repoKey: string | null;
}

const VIEWS: readonly BrainView[] = ["knowledge", "review", "map"];
const FALLBACK: BrainViewPrefs = { view: "knowledge", repoKey: null };

export function loadBrainViewPrefs(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): BrainViewPrefs {
  if (!storage) return FALLBACK;
  try {
    const parsed = JSON.parse(storage.getItem(BRAIN_VIEW_PREFS_KEY) ?? "{}") as {
      view?: unknown;
      segment?: unknown;
      repoKey?: unknown;
    };
    // Earlier builds saved a `segment`. Only its inbox still has a view of its own.
    const view = VIEWS.find((row) => row === parsed.view);
    return {
      view: view ?? (parsed.segment === "inbox" ? "review" : "knowledge"),
      repoKey:
        typeof parsed.repoKey === "string" && parsed.repoKey.trim() ? parsed.repoKey.trim() : null,
    };
  } catch {
    return FALLBACK;
  }
}

export function saveBrainViewPrefs(
  prefs: BrainViewPrefs,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  storage?.setItem(BRAIN_VIEW_PREFS_KEY, JSON.stringify(prefs));
}

/** Open Brain on Review the next time the pane mounts. */
export function rememberBrainInbox(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage,
): void {
  saveBrainViewPrefs({ ...loadBrainViewPrefs(storage), view: "review" }, storage);
}
