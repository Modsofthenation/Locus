import { formatFrameBrief, objectsInFrame, type BoardDocument } from "@locus/shared";
import { downloadTextFile, printHtmlDocument } from "@/lib/chatExport";
import { showNotice } from "@/lib/notice";
import { boardSvg } from "./boardSvg";

/** Browsers refuse canvases past roughly this many pixels a side. */
const MAX_SIDE = 12_000;

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image"));
    reader.readAsDataURL(blob);
  });
}

/** Pictures have to travel inside the file; a link to this machine would not open elsewhere. */
async function embedImages(board: BoardDocument, frameId?: string): Promise<Map<string, string>> {
  const rows = frameId ? objectsInFrame(board, frameId) : board.objects;
  const ids = new Set(rows.flatMap((row) => (row.assetId ? [row.assetId] : [])));
  const out = new Map<string, string>();
  await Promise.all(
    [...ids].map(async (assetId) => {
      try {
        const res = await fetch(`/api/boards/${board.id}/assets/${encodeURIComponent(assetId)}`);
        if (res.ok) out.set(assetId, await asDataUrl(await res.blob()));
      } catch {
        /* the drawing shows the image's name in its place */
      }
    }),
  );
  return out;
}

function fileName(board: BoardDocument, frameId?: string): string {
  const frame = frameId ? board.objects.find((row) => row.id === frameId) : undefined;
  return slug(frame?.text ? `${board.title} ${frame.text}` : board.title);
}

function report(err: unknown) {
  showNotice(err instanceof Error ? err.message : "Could not export this board");
}

export function exportBoardJson(board: BoardDocument): void {
  downloadTextFile(JSON.stringify(board, null, 2), `${slug(board.title)}.json`, "application/json");
}

export function exportBoardMarkdown(board: BoardDocument): void {
  downloadTextFile(formatFrameBrief(board), `${slug(board.title)}.md`, "text/markdown");
}

export async function exportBoardSvg(board: BoardDocument, frameId?: string): Promise<void> {
  const { svg } = boardSvg(board, { frameId, images: await embedImages(board, frameId) });
  downloadTextFile(svg, `${fileName(board, frameId)}.svg`, "image/svg+xml");
}

async function pngBlob(board: BoardDocument, frameId?: string): Promise<Blob> {
  const drawn = boardSvg(board, { frameId, images: await embedImages(board, frameId) });
  const url = URL.createObjectURL(new Blob([drawn.svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Could not draw this board"));
      image.src = url;
    });
    const scale = Math.min(2, MAX_SIDE / Math.max(drawn.width, drawn.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(drawn.width * scale));
    canvas.height = Math.max(1, Math.round(drawn.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not draw this board");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    if (!blob) throw new Error("This board is too large for one PNG. Export SVG or one frame.");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function exportBoardPng(board: BoardDocument, frameId?: string): Promise<void> {
  try {
    const url = URL.createObjectURL(await pngBlob(board, frameId));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${fileName(board, frameId)}.png`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    report(err);
  }
}

export async function exportBoardPdf(board: BoardDocument): Promise<void> {
  try {
    const { svg, width, height } = boardSvg(board, { images: await embedImages(board) });
    const title = board.title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    printHtmlDocument(
      `<!DOCTYPE html><html><head><title>${title}</title><style>@page{size:${width > height ? "landscape" : "portrait"};margin:10mm}body{margin:0}svg{display:block;width:100%;height:auto;max-height:100vh}</style></head><body>${svg}</body></html>`,
    );
  } catch (err) {
    report(err);
  }
}

function slug(title: string): string {
  return (
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "board"
  );
}
