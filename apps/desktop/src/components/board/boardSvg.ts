import {
  boardConnectorShape,
  boardContentBounds,
  boardDayUtc,
  boardShapePath,
  boardTimelineSpan,
  objectsInFrame,
  type BoardDocument,
  type BoardObject,
} from "@locus/shared";
import { mermaidSvg } from "@/lib/mermaidDiagram";

/** Colours a board is drawn with outside the live canvas. */
export type BoardInkSet = {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  line: string;
  accent: string;
};

/** Exports always use these, so a file reads the same whatever theme made it. */
export const BOARD_PAPER: BoardInkSet = {
  bg: "#f8f6f1",
  surface: "#ffffff",
  text: "#1f2226",
  muted: "#666d76",
  line: "#c9c2b5",
  accent: "#b4691f",
};

/** Previews inside the app follow the theme. */
export const BOARD_THEMED: BoardInkSet = {
  bg: "transparent",
  surface: "var(--bg-2)",
  text: "var(--text)",
  muted: "var(--muted)",
  line: "color-mix(in srgb, var(--text) 32%, transparent)",
  accent: "var(--accent)",
};

const FILL: Record<string, { fill: string; text: string; stroke: string }> = {
  amber: { fill: "#f5d48a", text: "#3a2a00", stroke: "#c48a00" },
  mint: { fill: "#b7e0c3", text: "#143322", stroke: "#2f8a55" },
  sky: { fill: "#b7d4ea", text: "#10283c", stroke: "#3a7ca8" },
  rose: { fill: "#f0c1c8", text: "#4a1520", stroke: "#b8475d" },
  violet: { fill: "#d4c2ea", text: "#2c1844", stroke: "#7d54b0" },
  paper: { fill: "#f4efe6", text: "#2b2418", stroke: "#8a8375" },
};

const FONT = "Outfit, ui-sans-serif, system-ui, sans-serif";

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let ruler: CanvasRenderingContext2D | null | undefined;

function widthOf(text: string, size: number): number {
  if (ruler === undefined) {
    try {
      ruler = document.createElement("canvas").getContext("2d");
    } catch {
      ruler = null;
    }
  }
  if (!ruler) return text.length * size * 0.54;
  ruler.font = `${size}px ${FONT}`;
  return ruler.measureText(text).width;
}

function wrap(text: string, width: number, size: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      let rest = word;
      const next = line ? `${line} ${rest}` : rest;
      if (widthOf(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      while (rest.length > 1 && widthOf(rest, size) > width) {
        let cut = rest.length - 1;
        while (cut > 1 && widthOf(rest.slice(0, cut), size) > width) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

function textBlock(
  text: string,
  box: { x: number; y: number; w: number; h: number },
  opts: { size: number; fill: string; center?: boolean; weight?: number; strike?: boolean },
): string {
  if (!text) return "";
  const step = opts.size * 1.4;
  const room = Math.max(1, Math.floor((box.h + 2) / step));
  const all = wrap(text, Math.max(8, box.w), opts.size);
  const lines = all.slice(0, room);
  if (all.length > room) lines[room - 1] = `${lines[room - 1]!.replace(/.$/, "")}…`;
  const x = opts.center ? box.x + box.w / 2 : box.x;
  const top = opts.center ? box.y + (box.h - lines.length * step) / 2 : box.y;
  const spans = lines
    .map((line, i) => `<tspan x="${x}" y="${top + step * i + opts.size}">${esc(line)}</tspan>`)
    .join("");
  return `<text font-size="${opts.size}" fill="${opts.fill}"${opts.center ? ' text-anchor="middle"' : ""}${opts.weight ? ` font-weight="${opts.weight}"` : ""}${opts.strike ? ' text-decoration="line-through"' : ""}>${spans}</text>`;
}

function tableSvg(obj: BoardObject, ink: BoardInkSet): string {
  const table = obj.table;
  if (!table) return "";
  const colW = obj.w / Math.max(1, table.columns.length);
  const rowH = 28;
  const head = obj.y + 30;
  const cell = (text: string, col: number, y: number, weight?: number) =>
    textBlock(
      text,
      { x: obj.x + col * colW + 8, y: y + 5, w: colW - 14, h: 16 },
      { size: 12, fill: ink.text, weight },
    );
  let out = `<rect x="${obj.x}" y="${head}" width="${obj.w}" height="${rowH}" fill="${ink.line}" opacity="0.25"/>`;
  out += table.columns.map((col, i) => cell(col.name, i, head, 600)).join("");
  const rows = table.rows.slice(0, Math.max(0, Math.floor((obj.h - 58) / rowH)));
  rows.forEach((row, r) => {
    const y = head + rowH * (r + 1);
    out += `<line x1="${obj.x}" x2="${obj.x + obj.w}" y1="${y}" y2="${y}" stroke="${ink.line}"/>`;
    out += table.columns.map((col, i) => cell(row.cells[col.id] ?? "", i, y)).join("");
  });
  return out;
}

function timelineSvg(obj: BoardObject): string {
  const items = obj.timeline?.items ?? [];
  if (!items.length) return "";
  const span = boardTimelineSpan(items);
  const start = boardDayUtc(span.start);
  const total = Math.max(1, (boardDayUtc(span.end) - start) / 86_400_000 + 1);
  const rows = items.slice(0, Math.max(1, Math.floor((obj.h - 44) / 32)));
  return rows
    .map((item, i) => {
      const from = ((boardDayUtc(item.start) - start) / 86_400_000 / total) * (obj.w - 20);
      const days = (boardDayUtc(item.end) - boardDayUtc(item.start)) / 86_400_000 + 1;
      const w = Math.max(40, (days / total) * (obj.w - 20));
      const y = obj.y + 42 + i * 32;
      const tone = FILL[item.color ?? "amber"] ?? FILL.amber!;
      const x = obj.x + 10 + Math.max(0, from);
      return `<rect x="${x}" y="${y}" width="${w}" height="24" rx="8" fill="${tone.fill}"/>${textBlock(item.title, { x: x + 8, y: y + 3, w: w - 12, h: 16 }, { size: 12, fill: tone.text })}`;
    })
    .join("");
}

function mermaidPart(obj: BoardObject, ink: BoardInkSet): string {
  const svg = mermaidSvg(obj.text ?? "");
  if (!svg) {
    return textBlock(
      obj.text ?? "",
      { x: obj.x + 12, y: obj.y + 10, w: obj.w - 24, h: obj.h - 20 },
      { size: 12, fill: ink.muted },
    );
  }
  return svg.replace(
    /^<svg([^>]*?) width="[^"]*" height="[^"]*"/,
    `<svg$1 x="${obj.x + 8}" y="${obj.y + 8}" width="${Math.max(1, obj.w - 16)}" height="${Math.max(1, obj.h - 16)}"`,
  );
}

function objectSvg(obj: BoardObject, ink: BoardInkSet, images: Map<string, string>): string {
  const tone = FILL[obj.color ?? ""] ?? undefined;
  const box = `x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}"`;
  const inner = (pad: number) => ({
    x: obj.x + pad,
    y: obj.y + pad,
    w: obj.w - pad * 2,
    h: obj.h - pad * 2,
  });
  const panel = `<rect ${box} rx="8" fill="${ink.surface}" stroke="${ink.line}"/>`;
  const title = (text: string) =>
    textBlock(
      text,
      { x: obj.x + 10, y: obj.y + 6, w: obj.w - 20, h: 18 },
      { size: 13, fill: ink.text, weight: 600 },
    );
  switch (obj.type) {
    case "sticky": {
      const fill = tone ?? FILL.amber!;
      return `<rect ${box} rx="6" fill="${fill.fill}"/>${textBlock(obj.text ?? "", inner(10), { size: obj.fontSize ?? 14, fill: fill.text, strike: obj.done })}`;
    }
    case "text":
      return textBlock(obj.text ?? "", inner(6), {
        size: obj.fontSize ?? 20,
        fill: ink.text,
        weight: 600,
      });
    case "shape": {
      const d = boardShapePath(obj.shape ?? "rect");
      const face = tone && obj.color !== "paper" ? tone : undefined;
      return `<svg ${box} viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible"><path d="${d}" fill="${ink.surface}"/><path d="${d}" fill="${face?.fill ?? "none"}" fill-opacity="${face ? 0.3 : 0}" stroke="${face?.stroke ?? ink.muted}" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>${textBlock(obj.text ?? "", inner(12), { size: obj.fontSize ?? 14, fill: ink.text, center: true })}`;
    }
    case "card":
      return `${panel}<rect x="${obj.x}" y="${obj.y}" width="4" height="${obj.h}" rx="2" fill="${ink.accent}"/>${textBlock(obj.cite?.kind ?? "card", { x: obj.x + 14, y: obj.y + 8, w: obj.w - 24, h: 14 }, { size: 11, fill: ink.muted })}${textBlock(obj.cite?.label || obj.text || "Card", { x: obj.x + 14, y: obj.y + 26, w: obj.w - 24, h: obj.h - 32 }, { size: 13, fill: ink.text, weight: 600 })}`;
    case "image": {
      const href = obj.assetId ? images.get(obj.assetId) : undefined;
      return href
        ? `<image ${box} href="${esc(href)}" preserveAspectRatio="xMidYMid meet"/>`
        : `${panel}${textBlock(obj.text || "Image", inner(10), { size: 12, fill: ink.muted, center: true })}`;
    }
    case "table":
      return `${panel}${title(obj.text || "Table")}${tableSvg(obj, ink)}`;
    case "timeline":
      return `${panel}${title(obj.text || "Timeline")}${timelineSvg(obj)}`;
    case "mermaid":
      return `${panel}${mermaidPart(obj, ink)}`;
    case "ink":
      return `<polyline points="${(obj.ink?.points ?? []).map((pt) => `${obj.x + pt.x},${obj.y + pt.y}`).join(" ")}" fill="none" stroke="${tone && obj.color !== "paper" ? tone.stroke : ink.text}" stroke-width="${obj.ink?.width ?? 2.5}" stroke-linecap="round" stroke-linejoin="round"/>`;
    default:
      return "";
  }
}

function frameSvg(obj: BoardObject, ink: BoardInkSet): string {
  const tone = obj.color && obj.color !== "paper" ? FILL[obj.color] : undefined;
  return `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="12" fill="${tone?.fill ?? ink.surface}" fill-opacity="${tone ? 0.16 : 0.45}" stroke="${tone?.stroke ?? ink.line}" stroke-width="1.5"/>${textBlock(obj.text || "Frame", { x: obj.x + 14, y: obj.y + 9, w: obj.w - 28, h: 18 }, { size: 13, fill: ink.text, weight: 600 })}`;
}

function wireSvg(obj: BoardObject, byId: Map<string, BoardObject>, ink: BoardInkSet): string {
  const from = byId.get(obj.fromId ?? "");
  const to = byId.get(obj.toId ?? "");
  if (!from || !to) return "";
  const shape = boardConnectorShape(from, to, obj);
  const stroke = obj.color ? (FILL[obj.color]?.stroke ?? ink.muted) : ink.muted;
  const size = 12;
  const width = obj.label ? widthOf(obj.label, size) + 12 : 0;
  const tag = obj.label
    ? `<rect x="${shape.mid.x - width / 2}" y="${shape.mid.y - 10}" width="${width}" height="20" rx="5" fill="${ink.surface}"/><text x="${shape.mid.x}" y="${shape.mid.y + 4}" text-anchor="middle" font-size="${size}" fill="${ink.text}">${esc(obj.label)}</text>`
    : "";
  return `<path d="${shape.d}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"${obj.dashed ? ' stroke-dasharray="7 6"' : ""}/>${shape.heads.map((d) => `<path d="${d}" fill="${stroke}"/>`).join("")}${tag}`;
}

const MERMAID_CSS = (ink: BoardInkSet) =>
  `.pr-stack-node,.pr-stack-pill{fill:${ink.bg};stroke:${ink.muted};stroke-width:1.25}.pr-stack-start,.pr-stack-mermaid polygon,.pr-stack-mermaid text{fill:${ink.text}}.pr-stack-edge,.pr-stack-life{stroke:${ink.muted};stroke-width:1.5}.pr-stack-life{stroke-dasharray:3 5}`;

export type BoardSvg = { svg: string; width: number; height: number };

/** Draw a board, or one of its frames, as a standalone SVG. */
export function boardSvg(
  board: Pick<BoardDocument, "objects"> & Partial<BoardDocument>,
  opts: { frameId?: string; ink?: BoardInkSet; images?: Map<string, string>; pad?: number } = {},
): BoardSvg {
  const ink = opts.ink ?? BOARD_PAPER;
  const images = opts.images ?? new Map<string, string>();
  const objects = opts.frameId
    ? objectsInFrame(board as BoardDocument, opts.frameId)
    : board.objects;
  const byId = new Map(board.objects.map((row) => [row.id, row]));
  const box = boardContentBounds(
    opts.frameId ? objects.filter((row) => row.id === opts.frameId) : objects,
    opts.pad ?? 40,
  );
  const layer = (rows: BoardObject[]) =>
    rows
      .map((row, i) => ({ row, i }))
      .sort((a, b) => (a.row.z ?? 0) - (b.row.z ?? 0) || a.i - b.i)
      .map(({ row }) => row);
  const body = [
    ...layer(objects.filter((row) => row.type === "frame")).map((row) => frameSvg(row, ink)),
    ...objects.filter((row) => row.type === "connector").map((row) => wireSvg(row, byId, ink)),
    ...layer(objects.filter((row) => row.type !== "frame" && row.type !== "connector")).map((row) =>
      objectSvg(row, ink, images),
    ),
  ].join("");
  const standalone = ink === BOARD_PAPER;
  const style =
    standalone && objects.some((row) => row.type === "mermaid")
      ? `<style>${MERMAID_CSS(ink)}</style>`
      : "";
  const back = standalone
    ? `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="${ink.bg}"/>`
    : "";
  return {
    width: box.w,
    height: box.h,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" width="${box.w}" height="${box.h}" font-family="${FONT}">${style}${back}${body}</svg>`,
  };
}
