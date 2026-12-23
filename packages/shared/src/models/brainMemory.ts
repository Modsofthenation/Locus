import {
  claimsConflict,
  cleanBrainScope,
  contradictMemory,
  isBrainMemoryKind,
  memoryFilePaths,
  stampBrain,
  type BrainDocument,
  type BrainJournalRow,
  type BrainMemory,
  type BrainMemoryKind,
} from "./brain.js";
import { looksLikeRememberedSecret } from "./memory.js";

export const BRAIN_MEMORY_ACTIONS = [
  "edit",
  "delete",
  "keep",
  "pin",
  "unpin",
  "wrong",
  "restore",
  /** Its source files changed and it still holds. */
  "confirm",
  /** Settle a disagreement in favour of this memory: the other one is deleted. */
  "prefer",
  /** Settle a disagreement by keeping both. */
  "keepBoth",
] as const;
export type BrainMemoryAction = (typeof BRAIN_MEMORY_ACTIONS)[number];

export function isBrainMemoryAction(value: unknown): value is BrainMemoryAction {
  return typeof value === "string" && (BRAIN_MEMORY_ACTIONS as readonly string[]).includes(value);
}

export interface BrainMemoryEdit {
  claim?: string;
  kind?: BrainMemoryKind;
  /** Empty string or null applies it to every repo. */
  repo?: string | null;
}

type Result = { doc: BrainDocument; output: string; ok: boolean };

const FORGOTTEN_CAP = 200;

function without(doc: BrainDocument, id: string, at: string): BrainDocument {
  const row = doc.memories.find((item) => item.id === id);
  if (!row) return doc;
  return {
    ...doc,
    memories: doc.memories
      .filter((item) => item.id !== id)
      .map((item) => {
        if (item.conflictsWith !== id) return item;
        const { conflictsWith: _settled, ...rest } = item;
        return rest;
      }),
    corrections: (doc.corrections ?? []).map((item) =>
      item.memoryId === id && item.status === "open"
        ? { ...item, status: "dismissed" as const, resolvedAt: at }
        : item,
    ),
    forgotten: [
      ...(doc.forgotten ?? []),
      { claim: row.claim, ...(row.repo ? { repo: row.repo } : {}), at },
    ].slice(-FORGOTTEN_CAP),
  };
}

function edited(doc: BrainDocument, row: BrainMemory, edit: BrainMemoryEdit, at: string) {
  const claim = edit.claim === undefined ? row.claim : edit.claim.trim().slice(0, 800);
  const next: BrainMemory = {
    ...row,
    claim,
    kind: isBrainMemoryKind(edit.kind) ? edit.kind : row.kind,
    repo: edit.repo === undefined ? row.repo : cleanBrainScope(edit.repo ?? "") || undefined,
    updatedAt: at,
  };
  if (claim !== row.claim) {
    // Someone just wrote this, so it is reviewed and right as far as they know.
    delete next.status;
    delete next.staleFiles;
    next.contradictionCount = 0;
    const paths = memoryFilePaths(claim);
    next.files = paths.length ? paths.map((path) => ({ path })) : undefined;
    const other = doc.memories.find((item) => item.id === row.conflictsWith);
    if (other && !claimsConflict(other.claim, claim)) delete next.conflictsWith;
  } else if (next.repo !== row.repo && next.files) {
    // The same path is a different file in another repo.
    next.files = next.files.map((file) => ({ path: file.path }));
    delete next.staleFiles;
  }
  return next;
}

/** Everything a person can do to one memory. */
export function applyBrainMemoryAction(
  doc: BrainDocument,
  id: string,
  action: BrainMemoryAction,
  edit: BrainMemoryEdit = {},
  at = new Date().toISOString(),
): Result {
  const row = doc.memories.find((item) => item.id === id);
  if (!row) return { doc, output: `Unknown memory ${id || "(none)"}`, ok: false };
  const done = (next: BrainDocument, output: string): Result => ({
    doc: stampBrain(next, {}, "operator", action, id, at),
    output,
    ok: true,
  });
  const swap = (next: BrainMemory, output: string): Result =>
    done({ ...doc, memories: doc.memories.map((item) => (item.id === id ? next : item)) }, output);
  const { status: _status, conflictsWith, ...kept } = row;
  const conflict = conflictsWith ? { conflictsWith } : {};

  switch (action) {
    case "edit": {
      if (edit.claim !== undefined && !edit.claim.trim())
        return { doc, output: "text is required", ok: false };
      if (edit.claim && looksLikeRememberedSecret(edit.claim)) {
        return { doc, output: "Refusing to store a secret. Keep tokens in Settings.", ok: false };
      }
      return swap(edited(doc, row, edit, at), "Saved.");
    }
    case "delete":
      return done(without(doc, id, at), "Deleted.");
    case "keep":
      return swap({ ...kept, ...conflict, ambient: true }, "Kept. Agents can use it now.");
    case "pin":
      return swap({ ...kept, ...conflict, pinned: true }, "Agents always get this.");
    case "unpin":
      return swap({ ...row, pinned: undefined }, "Sent when there is room.");
    case "wrong":
      return done(contradictMemory(doc, id, at), "Marked as wrong. Agents no longer see it.");
    case "restore":
      return swap({ ...row, contradictionCount: 0, ambient: true }, "Restored.");
    case "confirm":
      return swap(
        {
          ...row,
          staleFiles: undefined,
          files: row.files?.map((file) => ({ path: file.path })),
        },
        "Confirmed.",
      );
    case "keepBoth":
      return swap({ ...kept, ambient: true }, "Kept both.");
    case "prefer": {
      const rivals = doc.memories
        .filter((item) => item.id === conflictsWith || item.conflictsWith === id)
        .map((item) => item.id);
      let next: BrainDocument = {
        ...doc,
        memories: doc.memories.map((item) => (item.id === id ? { ...kept, ambient: true } : item)),
      };
      for (const rival of rivals) next = without(next, rival, at);
      return done(next, "Kept this one.");
    }
  }
}

const HISTORY: Record<string, string> = {
  remember: "Came up again",
  edit: "Edited",
  keep: "Kept after review",
  pin: "Set to always send",
  unpin: "No longer always sent",
  wrong: "Marked as wrong",
  restore: "Restored",
  confirm: "Confirmed after its files changed",
  prefer: "Chosen over a memory that disagreed",
  keepBoth: "Kept alongside a memory that disagreed",
  correct: "Review decision",
};

/** What happened to one memory, newest first. */
export function brainMemoryHistory(
  doc: Pick<BrainDocument, "journal">,
  id: string,
): Array<Pick<BrainJournalRow, "at" | "actor"> & { text: string }> {
  return doc.journal
    .filter((row) => HISTORY[row.verb] && row.detail.split(" ").includes(id))
    .map((row, i) => ({
      at: row.at,
      actor: row.actor,
      text: i === 0 && row.verb === "remember" ? "Saved" : HISTORY[row.verb]!,
    }))
    .reverse();
}
