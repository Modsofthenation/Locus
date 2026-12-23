/** Placement, tidy-up, snapping, and connector geometry for the planning canvas. */

import {
  BOARD_GRID,
  boardContentBounds,
  childrenOfFrame,
  rehomeBoardObjects,
  snapBoardCoord,
  type BoardObject,
  type BoardObjectType,
} from "./board.js";

type Box = { x: number; y: number; w: number; h: number };
type Point = { x: number; y: number };

export const BOARD_DEFAULT_SIZE: Record<BoardObjectType, { w: number; h: number }> = {
  sticky: { w: 160, h: 140 },
  text: { w: 280, h: 40 },
  shape: { w: 180, h: 80 },
  connector: { w: 0, h: 0 },
  frame: { w: 480, h: 320 },
  card: { w: 240, h: 80 },
  image: { w: 240, h: 180 },
  table: { w: 760, h: 300 },
  timeline: { w: 860, h: 280 },
  ink: { w: 160, h: 80 },
  mermaid: { w: 420, h: 280 },
};

const FRAME_HEAD = BOARD_GRID * 2;

function overlaps(a: Box, b: Box, gap = 0): boolean {
  return (
    a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
  );
}

/** A spot that covers nothing: inside `frame` when one is given, otherwise right of the content. */
export function boardFreeSlot(
  objects: BoardObject[],
  size: { w: number; h: number },
  frame?: BoardObject,
): Point {
  if (frame) {
    const taken = childrenOfFrame(objects, frame);
    const left = frame.x + BOARD_GRID;
    const top = frame.y + FRAME_HEAD;
    const right = Math.max(left, frame.x + frame.w - BOARD_GRID - size.w);
    // Past the bottom edge is still a slot; the caller grows the frame to hold it.
    const bottom = Math.max(top, ...taken.map((row) => row.y + row.h + BOARD_GRID));
    for (let y = top; y <= bottom; y += BOARD_GRID) {
      for (let x = left; x <= right; x += BOARD_GRID) {
        if (!taken.some((row) => overlaps({ x, y, ...size }, row, BOARD_GRID / 2))) return { x, y };
      }
    }
    return { x: left, y: snapBoardCoord(bottom) };
  }
  const boxes = objects.filter((row) => row.type !== "connector");
  if (!boxes.length) return { x: BOARD_GRID, y: BOARD_GRID };
  const bounds = boardContentBounds(boxes, 0);
  return { x: snapBoardCoord(bounds.x + bounds.w + BOARD_GRID * 3), y: snapBoardCoord(bounds.y) };
}

/** Grow a frame downwards and rightwards until it holds everything assigned to it. */
export function growBoardFrame(objects: BoardObject[], frameId: string): BoardObject[] {
  const frame = objects.find((row) => row.id === frameId && row.type === "frame");
  if (!frame) return objects;
  const inside = objects.filter((row) => row.frameId === frameId && row.type !== "connector");
  if (!inside.length) return objects;
  const w = Math.max(frame.w, ...inside.map((row) => row.x + row.w + BOARD_GRID - frame.x));
  const h = Math.max(frame.h, ...inside.map((row) => row.y + row.h + BOARD_GRID - frame.y));
  if (w === frame.w && h === frame.h) return objects;
  return objects.map((row) => (row.id === frameId ? { ...row, w, h } : row));
}

/**
 * Lay objects out in rows, in the order they already read. One selected frame tidies what is
 * inside it. A sticky stack moves as one block.
 */
export function tidyBoardObjects(objects: BoardObject[], ids: Iterable<string>): BoardObject[] {
  const selected = new Set(ids);
  const picked = objects.filter((row) => selected.has(row.id) && row.type !== "connector");
  const frame = picked.length === 1 && picked[0]!.type === "frame" ? picked[0]! : undefined;
  const rows = (
    frame ? childrenOfFrame(objects, frame) : picked.filter((row) => row.type !== "frame")
  ).filter((row) => !row.locked);
  const blocks = new Map<string, BoardObject[]>();
  for (const row of rows) {
    const key = row.stackId ? `stack:${row.stackId}` : row.id;
    blocks.set(key, [...(blocks.get(key) ?? []), row]);
  }
  if (blocks.size < (frame ? 1 : 2)) return objects;
  const items = [...blocks.values()].map((members) => ({
    members,
    box: boardContentBounds(members, 0),
  }));
  items.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const ordered: typeof items = [];
  while (items.length) {
    const first = items[0]!;
    const middle = first.box.y + first.box.h / 2;
    const band = items.filter((row) => row.box.y <= middle);
    ordered.push(...band.sort((a, b) => a.box.x - b.box.x));
    for (const row of band) items.splice(items.indexOf(row), 1);
  }
  const bounds = boardContentBounds(rows, 0);
  const widest = Math.max(...ordered.map((row) => row.box.w));
  const left = frame ? frame.x + BOARD_GRID : snapBoardCoord(bounds.x);
  const top = frame ? frame.y + FRAME_HEAD : snapBoardCoord(bounds.y);
  const columns = Math.ceil(Math.sqrt(ordered.length));
  const width = frame
    ? Math.max(widest, frame.w - BOARD_GRID * 2)
    : columns * widest + (columns - 1) * BOARD_GRID;
  const move = new Map<string, Point>();
  let x = left;
  let y = top;
  let rowHeight = 0;
  for (const item of ordered) {
    if (x > left && x + item.box.w > left + width) {
      x = left;
      y += rowHeight + BOARD_GRID;
      rowHeight = 0;
    }
    for (const row of item.members) {
      move.set(row.id, { x: x + row.x - item.box.x, y: y + row.y - item.box.y });
    }
    x += item.box.w + BOARD_GRID;
    rowHeight = Math.max(rowHeight, item.box.h);
  }
  const placed = objects.map((row) => {
    const at = move.get(row.id);
    if (!at) return row;
    return { ...row, x: at.x, y: at.y, ...(frame ? { frameId: frame.id } : {}) };
  });
  if (frame) return growBoardFrame(placed, frame.id);
  return rehomeBoardObjects(placed, new Set(move.keys()));
}

export interface BoardGuide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

/** Pull a dragged box onto the edges and centres of nearby objects. */
export function snapBoardBox(
  box: Box,
  others: Box[],
  threshold: number,
): { dx?: number; dy?: number; guides: BoardGuide[] } {
  const guides: BoardGuide[] = [];
  const find = (axis: "x" | "y"): number | undefined => {
    const size = axis === "x" ? "w" : "h";
    let best: { shift: number; at: number; other: Box } | undefined;
    for (const other of others) {
      const targets = [other[axis], other[axis] + other[size] / 2, other[axis] + other[size]];
      const edges = [box[axis], box[axis] + box[size] / 2, box[axis] + box[size]];
      for (const target of targets) {
        for (const edge of edges) {
          const shift = target - edge;
          if (Math.abs(shift) > threshold) continue;
          if (!best || Math.abs(shift) < Math.abs(best.shift)) best = { shift, at: target, other };
        }
      }
    }
    if (!best) return undefined;
    const cross = axis === "x" ? "y" : "x";
    const crossSize = axis === "x" ? "h" : "w";
    guides.push({
      axis,
      at: best.at,
      from: Math.min(box[cross], best.other[cross]),
      to: Math.max(box[cross] + box[crossSize], best.other[cross] + best.other[crossSize]),
    });
    return best.shift;
  };
  return { dx: find("x"), dy: find("y"), guides };
}

const LIST_LINE = /^\s*(?:[-*+•]|\d+[.)])\s+(?:\[([ xX])\]\s*)?(.+)$/;

/**
 * Pasted text as canvas objects: spreadsheet cells become a table, a list becomes one sticky
 * per item, and anything else becomes a single sticky.
 */
export function boardObjectsFromText(raw: string, at: Point): BoardObject[] {
  const text = raw.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
  if (!text) return [];
  const x = snapBoardCoord(at.x);
  const y = snapBoardCoord(at.y);
  const lines = text.split("\n").filter((line) => line.trim());
  const id = () => crypto.randomUUID();
  if (lines.length > 1 && lines.every((line) => line.includes("\t"))) {
    const rows = lines.slice(0, 201).map((line) => line.split("\t").slice(0, 24));
    const width = Math.max(...rows.map((row) => row.length));
    const columns = Array.from({ length: width }, (_, i) => ({
      id: `c${i + 1}`,
      name: rows[0]![i]?.trim() || `Column ${i + 1}`,
      kind: "text" as const,
    }));
    return [
      {
        id: id(),
        type: "table",
        x,
        y,
        w: Math.min(1200, Math.max(320, width * 120)),
        h: Math.min(600, Math.max(160, 80 + rows.length * 28)),
        text: "Pasted table",
        table: {
          columns,
          rows: rows.slice(1).map((row, r) => ({
            id: `r${r + 1}`,
            cells: Object.fromEntries(columns.map((col, i) => [col.id, row[i]?.trim() ?? ""])),
          })),
        },
      },
    ];
  }
  const sticky = (value: string, i: number, done = false): BoardObject => ({
    id: id(),
    type: "sticky",
    x: x + (i % 4) * (160 + BOARD_GRID),
    y: y + Math.floor(i / 4) * (140 + BOARD_GRID),
    w: 160,
    h: 140,
    text: value,
    color: "amber",
    ...(done ? { done } : {}),
  });
  const items = lines.map((line) => LIST_LINE.exec(line));
  if (lines.length > 1 && lines.length <= 60 && items.every(Boolean)) {
    return items.map((item, i) => sticky(item![2]!.trim(), i, /x/i.test(item![1] ?? "")));
  }
  const note = sticky(text.slice(0, 8000), 0);
  const rows = text.split("\n").reduce((sum, line) => sum + Math.ceil((line.length + 1) / 28), 0);
  if (rows > 5) return [{ ...note, w: 240, h: Math.min(600, snapBoardCoord(40 + rows * 20)) }];
  return [note];
}
