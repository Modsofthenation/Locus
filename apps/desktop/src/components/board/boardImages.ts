import { BOARD_GRID, BOARD_IMAGE_MIMES, snapBoardCoord } from "@locus/shared";

export function isBoardImageFile(file: File): boolean {
  if ((BOARD_IMAGE_MIMES as readonly string[]).includes(file.type)) return true;
  return /\.(png|jpe?g|gif|webp)$/i.test(file.name);
}

export function filesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<File>();
  const push = (file: File | null) => {
    if (!file || seen.has(file) || !isBoardImageFile(file)) return;
    seen.add(file);
    out.push(file);
  };
  if (data.files) for (const file of Array.from(data.files)) push(file);
  if (data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === "file") push(item.getAsFile());
    }
  }
  return out;
}

export function boardImageSize(file: File): Promise<{ w: number; h: number }> {
  const fallback = { w: 240, h: 180 };
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(fallback);
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    let settled = false;
    const done = (w: number, h: number) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve({ w, h });
    };
    const fromNatural = () => {
      const nw = img.naturalWidth || img.width;
      const nh = img.naturalHeight || img.height;
      if (!nw || !nh) {
        done(fallback.w, fallback.h);
        return;
      }
      const scale = Math.min(1, 480 / Math.max(nw, nh));
      done(
        Math.max(BOARD_GRID * 4, snapBoardCoord(nw * scale)),
        Math.max(BOARD_GRID * 3, snapBoardCoord(nh * scale)),
      );
    };
    img.onload = fromNatural;
    img.onerror = () => done(fallback.w, fallback.h);
    img.src = url;
    // jsdom marks blob URLs complete with no decode; keep that fast path.
    if (img.complete) {
      if (img.naturalWidth > 0) fromNatural();
      else done(fallback.w, fallback.h);
    }
  });
}
