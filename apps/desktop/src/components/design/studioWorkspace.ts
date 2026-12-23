import { api } from "@/lib/api";
import type {
  StudioArtboard,
  StudioComponent,
  StudioSnapshot,
  StudioWorkspace,
} from "@locus/shared";

export type Artboard = StudioArtboard;
export type { StudioWorkspace };

// Studio first shipped with browser storage. Read those drafts once and move them to the server.
const DB = "locus.design-studio";
const TABLE = "workspaces";
const COMPONENTS = "locus.studio.components";
const checkpointsKey = (session: string) => "locus.studio." + session;

async function browserDraft(session: string, remove = false) {
  if (!("indexedDB" in window)) return undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(TABLE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? Error("Browser storage is unavailable"));
  });
  try {
    return await new Promise<Omit<StudioWorkspace, "checkpoints"> | undefined>(
      (resolve, reject) => {
        const tx = db.transaction(TABLE, remove ? "readwrite" : "readonly");
        const store = tx.objectStore(TABLE);
        const request = remove ? store.delete(session) : store.get(session);
        tx.oncomplete = () => resolve(request.result ?? undefined);
        tx.onabort = () => reject(tx.error ?? Error("Browser storage is unavailable"));
      },
    );
  } finally {
    db.close();
  }
}
function browserList(name: string): StudioSnapshot[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(name) ?? "[]");
    return Array.isArray(list) ? (list as StudioSnapshot[]) : [];
  } catch {
    return [];
  }
}

export interface LoadedStudio {
  workspace: StudioWorkspace | null;
  checkpoints: StudioSnapshot[];
  /** Call after the first save succeeds: the browser copy is no longer needed. */
  migrated?: () => void;
}
export async function loadStudio(session: string): Promise<LoadedStudio> {
  const { workspace } = await api.designStudio(session);
  if (workspace) return { workspace, checkpoints: workspace.checkpoints };
  const draft = await browserDraft(session).catch(() => undefined);
  const checkpoints = browserList(checkpointsKey(session));
  return {
    workspace: draft ? { ...draft, checkpoints, revision: "" } : null,
    checkpoints,
    migrated: () => {
      localStorage.removeItem(checkpointsKey(session));
      if (draft) void browserDraft(session, true).catch(() => undefined);
    },
  };
}
export async function loadComponents(): Promise<StudioComponent[]> {
  let { components } = await api.studioComponents();
  const local = browserList(COMPONENTS);
  // Oldest first, so the newest ends up on top. Drop each one as soon as it is saved.
  while (local.length) {
    ({ components } = await api.addStudioComponent(local.at(-1)!));
    local.pop();
    localStorage.setItem(COMPONENTS, JSON.stringify(local));
  }
  return components;
}

export function removeBoard<T extends Artboard>(boards: T[], index: number) {
  return boards
    .filter((_, i) => i !== index)
    .map((board) => ({
      ...board,
      links: Object.fromEntries(
        Object.entries(board.links)
          .filter(([, target]) => target !== index)
          .map(([id, target]) => [id, target > index ? target - 1 : target]),
      ),
    }));
}
