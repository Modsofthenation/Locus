import {
  applyBoardChanges,
  boardChangesEmpty,
  diffBoard,
  type BoardChanges,
  type BoardDocument,
} from "@locus/shared";
import { useRef, useState } from "react";

type Step = { undo: BoardChanges; redo: BoardChanges };

const MAX_STEPS = 200;

/**
 * The open board plus undo. Steps are stored as object changes, not whole boards, so undoing
 * your own edit leaves alone whatever an agent wrote in the meantime.
 */
export function useBoardHistory(
  board: BoardDocument,
  onChange: (next: BoardDocument, changes: BoardChanges) => void,
) {
  const current = useRef(board);
  /** True while a pointer drag or a held key is in progress; server updates wait for it. */
  const gesture = useRef(false);
  /** The board before the first unrecorded edit, so one drag is one undo step. */
  const base = useRef<BoardDocument | null>(null);
  const steps = useRef<Step[]>([]);
  const at = useRef(0);
  const [can, setCan] = useState({ undo: false, redo: false });
  if (!gesture.current) current.current = board;

  function sync() {
    const next = { undo: at.current > 0, redo: at.current < steps.current.length };
    setCan((cur) => (cur.undo === next.undo && cur.redo === next.redo ? cur : next));
  }

  function commit(next: BoardDocument, record = true) {
    const before = current.current;
    const changes = diffBoard(before, next);
    current.current = next;
    if (record) {
      const from = base.current ?? before;
      base.current = null;
      const redo = diffBoard(from, next);
      if (!boardChangesEmpty(redo)) {
        steps.current = [
          ...steps.current.slice(0, at.current),
          { undo: diffBoard(next, from), redo },
        ].slice(-MAX_STEPS);
        at.current = steps.current.length;
        sync();
      }
    } else base.current ??= before;
    if (!boardChangesEmpty(changes)) onChange(next, changes);
  }

  function step(dir: 1 | -1) {
    if (gesture.current) return;
    const entry = steps.current[dir < 0 ? at.current - 1 : at.current];
    if (!entry) return;
    at.current += dir;
    sync();
    const before = current.current;
    const next = applyBoardChanges(before, dir < 0 ? entry.undo : entry.redo);
    current.current = next;
    const changes = diffBoard(before, next);
    if (!boardChangesEmpty(changes)) onChange(next, changes);
  }

  return { current, gesture, commit, step, canUndo: can.undo, canRedo: can.redo };
}
