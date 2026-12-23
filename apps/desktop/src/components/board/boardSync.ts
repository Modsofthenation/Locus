import {
  applyBoardChanges,
  boardChangesEmpty,
  diffBoard,
  type BoardChanges,
  type BoardDocument,
} from "@locus/shared";
import { api } from "@/lib/api";
import { HttpError } from "@/lib/net";

export type BoardSaveStatus = "saved" | "saving" | "error";

type Entry = {
  /** The board as the server last described it. */
  server: BoardDocument;
  /** What the operator sees: `server` plus edits that are not saved yet. */
  local: BoardDocument;
  /** `local` at the moment the save in flight was sent. */
  sent?: BoardDocument;
  timer?: ReturnType<typeof setTimeout>;
  status: BoardSaveStatus;
  error?: string;
};

export type BoardSnapshot = { board: BoardDocument; status: BoardSaveStatus; error?: string };

const SAVE_DELAY_MS = 400;
const RETRY_DELAY_MS = 4000;

const entries = new Map<string, Entry>();
const snapshots = new Map<string, BoardSnapshot>();
const listeners = new Set<() => void>();

function publish(id: string) {
  const entry = entries.get(id);
  if (entry) {
    snapshots.set(id, { board: entry.local, status: entry.status, error: entry.error });
  } else snapshots.delete(id);
  for (const listener of listeners) listener();
}

/** Reuse objects that did not change, so a save does not redraw the whole canvas. */
function keepRefs(prev: BoardDocument, next: BoardDocument): BoardDocument {
  const changes = diffBoard(prev, next);
  const touched = new Set([...changes.add, ...changes.patch].map((row) => row.id));
  const old = new Map(prev.objects.map((row) => [row.id, row]));
  const objects = next.objects.map((row) => (touched.has(row.id) ? row : (old.get(row.id) ?? row)));
  return { ...next, objects };
}

export function subscribeBoards(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function boardSnapshot(id: string): BoardSnapshot | undefined {
  return snapshots.get(id);
}

/** Take a board from the server and put unsaved edits back on top of it. */
export function receiveBoard(doc: BoardDocument): void {
  const entry = entries.get(doc.id);
  if (!entry) {
    entries.set(doc.id, { server: doc, local: doc, status: "saved" });
    publish(doc.id);
    return;
  }
  if (doc === entry.server || doc.updatedAt < entry.server.updatedAt) return;
  const unsaved = diffBoard(entry.server, entry.local);
  if (entry.sent) {
    entry.sent = applyBoardChanges(doc, diffBoard(entry.server, entry.sent));
  }
  entry.local = keepRefs(entry.local, applyBoardChanges(doc, unsaved));
  entry.server = doc;
  publish(doc.id);
}

export function editBoard(id: string, changes: BoardChanges): void {
  const entry = entries.get(id);
  if (!entry || boardChangesEmpty(changes)) return;
  entry.local = applyBoardChanges(entry.local, changes);
  entry.status = "saving";
  schedule(id, SAVE_DELAY_MS);
  publish(id);
}

function schedule(id: string, delay: number) {
  const entry = entries.get(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => void flushBoard(id), delay);
}

/** Save now. Called on a timer, when the board closes, and from Retry. */
export async function flushBoard(id: string): Promise<void> {
  const entry = entries.get(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = undefined;
  // The save in flight schedules the next one when it lands.
  if (entry.sent) return;
  const changes = diffBoard(entry.server, entry.local);
  if (boardChangesEmpty(changes)) {
    if (entry.status !== "saved") {
      entry.status = "saved";
      entry.error = undefined;
      publish(id);
    }
    return;
  }
  entry.sent = entry.local;
  entry.status = "saving";
  publish(id);
  try {
    const saved = await api.patchBoard(id, { changes });
    if (entries.get(id) !== entry) return;
    const later = diffBoard(entry.sent, entry.local);
    entry.sent = undefined;
    // A broadcast from a newer write can beat this reply; that board already has these edits.
    const base = saved.updatedAt < entry.server.updatedAt ? entry.server : saved;
    entry.server = base;
    entry.local = keepRefs(entry.local, applyBoardChanges(base, later));
    entry.error = undefined;
    entry.status = boardChangesEmpty(later) ? "saved" : "saving";
    if (!boardChangesEmpty(later) && !entry.timer) schedule(id, SAVE_DELAY_MS);
  } catch (err) {
    if (entries.get(id) !== entry) return;
    entry.sent = undefined;
    entry.status = "error";
    entry.error = err instanceof Error ? err.message : "Could not save board";
    // A refused save will be refused again; a dropped connection is worth another try.
    if (!(err instanceof HttpError && err.status >= 400 && err.status < 500)) {
      schedule(id, RETRY_DELAY_MS);
    }
  }
  publish(id);
}

/** Drop a deleted board so nothing tries to save it again. */
export function forgetBoard(id: string): void {
  const entry = entries.get(id);
  if (entry?.timer) clearTimeout(entry.timer);
  entries.delete(id);
  publish(id);
}
