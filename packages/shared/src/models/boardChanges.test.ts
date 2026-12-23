import { describe, expect, it } from "vitest";
import type { BoardDocument, BoardObject } from "./board.js";
import {
  boardConnectorShape,
  boardStarterObjects,
  BOARD_STARTERS,
  formatFrameBrief,
} from "./board.js";
import { applyBoardChanges, boardChangesEmpty, diffBoard } from "./boardChanges.js";
import {
  boardFreeSlot,
  boardObjectsFromText,
  snapBoardBox,
  tidyBoardObjects,
} from "./boardLayout.js";

function sticky(id: string, x: number, y: number, more: Partial<BoardObject> = {}): BoardObject {
  return { id, type: "sticky", x, y, w: 160, h: 140, text: id, ...more };
}

function doc(objects: BoardObject[]): BoardDocument {
  return { id: "b", title: "B", createdAt: "t", updatedAt: "t", objects, comments: [] };
}

function overlaps(rows: BoardObject[]): boolean {
  return rows.some((a, i) =>
    rows
      .slice(i + 1)
      .some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y),
  );
}

describe("board changes", () => {
  it("round-trips adds, field edits, cleared fields, and removals", () => {
    const before = doc([sticky("a", 0, 0, { color: "mint" }), sticky("b", 200, 0)]);
    const after = doc([sticky("a", 40, 0, { color: undefined }), sticky("c", 400, 0)]);
    const changes = diffBoard(before, after);
    expect(changes).toEqual({
      add: [sticky("c", 400, 0)],
      patch: [{ id: "a", set: { x: 40 }, unset: ["color"] }],
      remove: ["b"],
      comments: [],
    });
    expect(boardChangesEmpty(diffBoard(applyBoardChanges(before, changes), after))).toBe(true);
  });

  it("merges two edits to different fields of one object", () => {
    const base = doc([sticky("a", 0, 0)]);
    const mine = diffBoard(base, doc([sticky("a", 40, 0)]));
    const theirs = doc([sticky("a", 0, 0, { text: "Agent" })]);
    expect(applyBoardChanges(theirs, mine).objects[0]).toMatchObject({ x: 40, text: "Agent" });
  });

  it("does not bring back an object someone else deleted", () => {
    const base = doc([sticky("a", 0, 0)]);
    const mine = diffBoard(base, doc([sticky("a", 40, 0)]));
    expect(applyBoardChanges(doc([]), mine).objects).toEqual([]);
  });
});

describe("board layout", () => {
  it("finds a free slot that covers nothing", () => {
    const rows = [sticky("a", 0, 0), sticky("b", 180, 0)];
    const at = boardFreeSlot(rows, { w: 160, h: 140 });
    expect(overlaps([...rows, sticky("c", at.x, at.y)])).toBe(false);
  });

  it("tidies a pile into a grid and leaves locked objects alone", () => {
    const rows = [
      sticky("a", 0, 0),
      sticky("b", 13, 7),
      sticky("c", 31, 22),
      sticky("d", 900, 900, { locked: true }),
    ];
    const next = tidyBoardObjects(
      rows,
      rows.map((row) => row.id),
    );
    expect(overlaps(next)).toBe(false);
    expect(next.find((row) => row.id === "d")).toMatchObject({ x: 900, y: 900 });
  });

  it("snaps a dragged box to a neighbour's edge", () => {
    const snap = snapBoardBox(
      { x: 103, y: 300, w: 50, h: 50 },
      [{ x: 100, y: 0, w: 80, h: 80 }],
      6,
    );
    expect(snap.dx).toBe(-3);
    expect(snap.dy).toBeUndefined();
    expect(snap.guides).toEqual([{ axis: "x", at: 100, from: 0, to: 350 }]);
  });

  it("reads pasted cells as a table, a list as stickies, and prose as one sticky", () => {
    const [table] = boardObjectsFromText("Name\tOwner\nAPI\tSam", { x: 0, y: 0 });
    expect(table?.table?.columns.map((row) => row.name)).toEqual(["Name", "Owner"]);
    expect(table?.table?.rows[0]?.cells).toEqual({ c1: "API", c2: "Sam" });
    const list = boardObjectsFromText("1. One\n2. Two", { x: 0, y: 0 });
    expect(list.map((row) => row.text)).toEqual(["One", "Two"]);
    expect(overlaps(list)).toBe(false);
    expect(boardObjectsFromText("Just a\nthought", { x: 0, y: 0 })).toHaveLength(1);
    expect(boardObjectsFromText("  \n", { x: 0, y: 0 })).toEqual([]);
  });
});

describe("board brief", () => {
  it("keeps each note under its own frame", () => {
    const board = doc([
      sticky("loose", 900, 0),
      { id: "f2", type: "frame", x: 400, y: 0, w: 300, h: 300, text: "Second" },
      { id: "f1", type: "frame", x: 0, y: 0, w: 300, h: 300, text: "First" },
      sticky("two", 420, 40, { frameId: "f2" }),
      sticky("one", 20, 40, { frameId: "f1", text: "one\nmore" }),
    ]);
    expect(formatFrameBrief(board)).toBe(
      "# B\n\n## First\n- Sticky: one\n  more\n\n## Second\n- Sticky: two\n\n## Outside frames\n- Sticky: loose",
    );
  });
});

describe("board drawing", () => {
  it("draws every line kind and arrow kind", () => {
    const from = sticky("a", 0, 0);
    const to = sticky("b", 400, 200);
    for (const line of ["elbow", "straight", "curved"] as const) {
      expect(boardConnectorShape(from, to, { line }).d).toMatch(/^M/);
      expect(boardConnectorShape(from, to, { line, arrows: "both" }).heads).toHaveLength(2);
      expect(boardConnectorShape(from, to, { line, arrows: "none" }).heads).toHaveLength(0);
    }
  });

  it("starts every template with connectors that have both ends", () => {
    for (const starter of BOARD_STARTERS) {
      const rows = boardStarterObjects(starter);
      const ids = new Set(rows.map((row) => row.id));
      for (const row of rows.filter((obj) => obj.type === "connector")) {
        expect(ids.has(row.fromId!) && ids.has(row.toId!), `${starter} ${row.id}`).toBe(true);
      }
    }
  });
});
