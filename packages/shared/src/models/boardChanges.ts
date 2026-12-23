/** Per-object board edits, so an operator save and an agent write can land on the same board. */

import type { BoardComment, BoardDocument, BoardObject } from "./board.js";

export interface BoardObjectPatch {
  id: string;
  set: Partial<BoardObject>;
  unset?: string[];
}

export interface BoardChanges {
  add: BoardObject[];
  patch: BoardObjectPatch[];
  remove: string[];
  /** Comments that are new or edited. Comments go away with the object they sit on. */
  comments: BoardComment[];
}

/** `undefined` and `""` are the same value on disk, so they are the same value here. */
function blank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (blank(a) && blank(b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((row, i) => sameValue(row, b[i]));
  }
  if (typeof a !== "object" || typeof b !== "object" || blank(a) || blank(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (!sameValue(left[key], right[key])) return false;
  }
  return true;
}

function patchBetween(before: BoardObject, after: BoardObject): BoardObjectPatch | undefined {
  const from = before as unknown as Record<string, unknown>;
  const to = after as unknown as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (key === "id" || sameValue(from[key], to[key])) continue;
    if (blank(to[key])) unset.push(key);
    else set[key] = to[key];
  }
  if (!unset.length && !Object.keys(set).length) return undefined;
  return { id: after.id, set: set as Partial<BoardObject>, ...(unset.length ? { unset } : {}) };
}

export function diffBoard(before: BoardDocument, after: BoardDocument): BoardChanges {
  const changes: BoardChanges = { add: [], patch: [], remove: [], comments: [] };
  if (before.objects !== after.objects) {
    const prev = new Map(before.objects.map((row) => [row.id, row]));
    const kept = new Set<string>();
    for (const row of after.objects) {
      kept.add(row.id);
      const old = prev.get(row.id);
      if (!old) changes.add.push(row);
      else if (old !== row) {
        const patch = patchBetween(old, row);
        if (patch) changes.patch.push(patch);
      }
    }
    for (const row of before.objects) if (!kept.has(row.id)) changes.remove.push(row.id);
  }
  if (before.comments !== after.comments) {
    const prev = new Map(before.comments.map((row) => [row.id, row]));
    for (const row of after.comments) {
      if (!sameValue(prev.get(row.id), row)) changes.comments.push(row);
    }
  }
  return changes;
}

export function boardChangesEmpty(changes: BoardChanges): boolean {
  return (
    !changes.add.length &&
    !changes.patch.length &&
    !changes.remove.length &&
    !changes.comments.length
  );
}

/**
 * Apply edits to a board that may have moved on since they were made. Only the fields that
 * changed are written, and an edit to an object someone else deleted is dropped.
 */
export function applyBoardChanges(board: BoardDocument, changes: BoardChanges): BoardDocument {
  if (boardChangesEmpty(changes)) return board;
  const remove = new Set(changes.remove);
  const add = new Map(changes.add.map((row) => [row.id, row]));
  const patches = new Map(changes.patch.map((row) => [row.id, row]));
  const objects: BoardObject[] = [];
  for (const row of board.objects) {
    if (remove.has(row.id)) continue;
    if (row.type === "connector" && (remove.has(row.fromId ?? "") || remove.has(row.toId ?? ""))) {
      continue;
    }
    const replaced = add.get(row.id);
    if (replaced) {
      add.delete(row.id);
      objects.push(replaced);
      continue;
    }
    const patch = patches.get(row.id);
    if (!patch) {
      objects.push(row);
      continue;
    }
    const next = { ...row, ...patch.set, id: row.id } as BoardObject;
    for (const key of patch.unset ?? []) {
      if (key !== "id" && key !== "type") delete (next as unknown as Record<string, unknown>)[key];
    }
    objects.push(next);
  }
  objects.push(...add.values());
  const ids = new Set(objects.map((row) => row.id));
  const edited = new Map(changes.comments.map((row) => [row.id, row]));
  const comments: BoardComment[] = [];
  for (const row of board.comments) {
    const next = edited.get(row.id) ?? row;
    edited.delete(row.id);
    if (!remove.has(next.objectId)) comments.push(next);
  }
  for (const row of edited.values()) if (ids.has(row.objectId)) comments.push(row);
  return { ...board, objects, comments };
}
