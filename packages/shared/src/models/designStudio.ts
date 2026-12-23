/** Design studio drafts: saved on the control plane, outside the design's workspace. */

export type StudioArtboard = {
  name: string;
  html: string;
  x: number;
  y: number;
  width: number;
  /** Layer id to destination board index, for the prototype mode. */
  links: Record<string, number>;
};

export interface StudioSnapshot {
  name: string;
  html: string;
}

export interface StudioComponent extends StudioSnapshot {
  id: string;
}

export interface StudioWorkspace {
  /** The canvas HTML these boards were started from. */
  source: string;
  boards: StudioArtboard[];
  index: number;
  scale: number;
  /** Named checkpoints, newest first. */
  checkpoints: StudioSnapshot[];
  /** Set by the server on each save. A save must send the revision it started from. */
  revision: string;
}

export const MAX_STUDIO_BOARDS = 60;
/** Checkpoints per design, and reusable components overall. */
export const MAX_STUDIO_SNAPSHOTS = 30;
export const MAX_STUDIO_BYTES = 32 * 1024 * 1024;
export const STUDIO_CONFLICT =
  "Another window saved this design. Export your changes before reopening Studio.";

const NAME_MAX = 120;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function parseStudioSnapshot(raw: unknown): StudioSnapshot | undefined {
  const row = record(raw);
  if (!row || typeof row.html !== "string" || !row.html.trim()) return undefined;
  const name = typeof row.name === "string" ? row.name.trim().slice(0, NAME_MAX) : "";
  return { name: name || "Untitled", html: row.html };
}

function parseBoard(raw: unknown, count: number): StudioArtboard | undefined {
  const row = record(raw);
  if (!row || typeof row.html !== "string") return undefined;
  const links = Object.entries(record(row.links) ?? {}).filter(
    (entry): entry is [string, number] =>
      /^l\d+$/.test(entry[0]) &&
      Number.isInteger(entry[1]) &&
      Number(entry[1]) >= 0 &&
      Number(entry[1]) < count,
  );
  return {
    name: typeof row.name === "string" ? row.name.slice(0, NAME_MAX) : "",
    html: row.html,
    x: finite(row.x, 0, 0, 1_000_000),
    y: finite(row.y, 0, 0, 1_000_000),
    width: finite(row.width, 1440, 280, 2400),
    links: Object.fromEntries(links),
  };
}

/** Undefined when any board is unusable: a partial save would lose work without saying so. */
export function parseStudioWorkspace(raw: unknown): StudioWorkspace | undefined {
  const row = record(raw);
  if (!row || typeof row.source !== "string" || !Array.isArray(row.boards)) return undefined;
  const count = row.boards.length;
  if (!count || count > MAX_STUDIO_BOARDS) return undefined;
  const boards: StudioArtboard[] = [];
  for (const item of row.boards) {
    const board = parseBoard(item, count);
    if (!board) return undefined;
    boards.push(board);
  }
  return {
    source: row.source,
    boards,
    index: Math.trunc(finite(row.index, 0, 0, count - 1)),
    scale: finite(row.scale, 0.65, 0.05, 3),
    checkpoints: (Array.isArray(row.checkpoints) ? row.checkpoints : [])
      .map(parseStudioSnapshot)
      .filter((item): item is StudioSnapshot => Boolean(item))
      .slice(0, MAX_STUDIO_SNAPSHOTS),
    revision: typeof row.revision === "string" ? row.revision.slice(0, 80) : "",
  };
}
