/** Photo clean-up for the asset studio. The mesh itself is built in vendor/reconstruct.js. */

export const ASSET_RECONSTRUCT_FILE = "vendor/reconstruct.js";
export const ASSET_MASK_FILE = "source-mask.png";

export const ASSET_PHOTO_RECONSTRUCT_PROMPT = [
  "Photo reconstruct when ./source.png exists: ./vendor/reconstruct.js reconstructFromPhoto() punches out the backdrop, traces the silhouette, and returns a closed rounded hull with albedo only on the subject. It takes depth from ./source-side.png and back texture from ./source-back.png by itself, and honors the build settings.",
  "The hull is a starting block: it cannot show what the photo hides. Sculpt or add the forms it misses.",
  'The side photo is read as facing right; pass { sideFacing: "left" } when the subject looks left in it.',
  "Do not billboard the whole photo, do not paint the studio backdrop onto the mesh, and do not use CSS preserve-3d or a photo-on-a-div as the model.",
  "Side/back photos are extra views of the same subject, not a second character.",
].join(" ");

export type AssetRgba = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export function enhanceAssetRgba(data: Uint8ClampedArray, width: number, height: number): void {
  const n = width * height;
  if (n < 2) return;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (data[o + 3]! < 8) continue;
    const bin = luma(data[o]!, data[o + 1]!, data[o + 2]!);
    hist[bin] = (hist[bin] ?? 0) + 1;
  }
  const counted = hist.reduce((sum, v) => sum + v, 0);
  if (counted < 8) return;
  const lo = percentileFromHist(hist, counted, 0.02);
  const hi = Math.max(lo + 8, percentileFromHist(hist, counted, 0.98));
  const scale = 255 / (hi - lo);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (data[o + 3]! < 8) continue;
    data[o] = clampByte((data[o]! - lo) * scale);
    data[o + 1] = clampByte((data[o + 1]! - lo) * scale);
    data[o + 2] = clampByte((data[o + 2]! - lo) * scale);
  }
}

export function cutoutAssetRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { subjectRatio: number; confidence: "high" | "low"; usedExistingAlpha: boolean } {
  const n = width * height;
  let opaque = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3]! >= 128) opaque += 1;
  const existing = n ? opaque / n : 0;
  if (existing > 0.04 && existing < 0.92) {
    return { subjectRatio: existing, confidence: "high", usedExistingAlpha: true };
  }

  const border = sampleBorderMedian(data, width, height);
  const threshold = Math.max(28, border.spread * 0.9);
  const keep = new Uint8Array(n);
  keep.fill(1);
  floodBackground(data, width, height, keep, border.r, border.g, border.b, threshold * 1.15);
  closeMask(keep, width, height);
  keepLargest(keep, width, height);

  let subject = 0;
  for (let i = 0; i < n; i++) {
    if (keep[i]) subject += 1;
    else data[i * 4 + 3] = 0;
  }
  const ratio = n ? subject / n : 0;
  if (ratio < 0.04 || ratio > 0.94) {
    for (let i = 0; i < n; i++) data[i * 4 + 3] = 255;
    return { subjectRatio: 1, confidence: "low", usedExistingAlpha: false };
  }
  featherMask(data, keep, width, height);
  return { subjectRatio: ratio, confidence: "high", usedExistingAlpha: false };
}

function luma(r: number, g: number, b: number): number {
  return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function percentileFromHist(hist: Uint32Array, total: number, p: number): number {
  const target = Math.max(1, Math.floor(total * p));
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i]!;
    if (acc >= target) return i;
  }
  return 255;
}

function sampleBorderMedian(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { r: number; g: number; b: number; spread: number } {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const edge = Math.max(1, Math.min(6, Math.floor(Math.min(width, height) / 16)));
  const take = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    rs.push(data[o]!);
    gs.push(data[o + 1]!);
    bs.push(data[o + 2]!);
  };
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < edge; y++) take(x, y);
    for (let y = height - edge; y < height; y++) take(x, y);
  }
  for (let y = edge; y < height - edge; y++) {
    for (let x = 0; x < edge; x++) take(x, y);
    for (let x = width - edge; x < width; x++) take(x, y);
  }
  const r = median(rs);
  const g = median(gs);
  const b = median(bs);
  let spread = 0;
  const n = Math.min(rs.length, 400);
  const step = Math.max(1, Math.floor(rs.length / n));
  let count = 0;
  for (let i = 0; i < rs.length; i += step) {
    spread += chroma(rs[i]!, gs[i]!, bs[i]!, r, g, b);
    count += 1;
  }
  return { r, g, b, spread: count ? spread / count : 24 };
}

function median(values: number[]): number {
  if (!values.length) return 255;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function chroma(r: number, g: number, b: number, pr: number, pg: number, pb: number): number {
  const dr = r - pr;
  const dg = g - pg;
  const db = b - pb;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function floodBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  keep: Uint8Array,
  pr: number,
  pg: number,
  pb: number,
  threshold: number,
): void {
  const n = width * height;
  const seen = new Uint8Array(n);
  const qx = new Int32Array(n);
  const qy = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const push = (x: number, y: number) => {
    const i = y * width + x;
    if (seen[i]) return;
    const o = i * 4;
    if (chroma(data[o]!, data[o + 1]!, data[o + 2]!, pr, pg, pb) > threshold) return;
    seen[i] = 1;
    keep[i] = 0;
    qx[tail] = x;
    qy[tail] = y;
    tail += 1;
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    push(0, y);
    push(width - 1, y);
  }
  while (head < tail) {
    const x = qx[head]!;
    const y = qy[head]!;
    head += 1;
    if (x > 0) push(x - 1, y);
    if (x + 1 < width) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < height) push(x, y + 1);
  }
}

function closeMask(keep: Uint8Array, width: number, height: number): void {
  dilate(keep, width, height);
  erode(keep, width, height);
}

function dilate(keep: Uint8Array, width: number, height: number): void {
  const next = keep.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (keep[y * width + x]) continue;
      if (
        keep[y * width + x - 1] ||
        keep[y * width + x + 1] ||
        keep[(y - 1) * width + x] ||
        keep[(y + 1) * width + x]
      ) {
        next[y * width + x] = 1;
      }
    }
  }
  keep.set(next);
}

function erode(keep: Uint8Array, width: number, height: number): void {
  const next = keep.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (!keep[y * width + x]) continue;
      if (
        !keep[y * width + x - 1] ||
        !keep[y * width + x + 1] ||
        !keep[(y - 1) * width + x] ||
        !keep[(y + 1) * width + x]
      ) {
        next[y * width + x] = 0;
      }
    }
  }
  keep.set(next);
}

function keepLargest(keep: Uint8Array, width: number, height: number): void {
  const n = width * height;
  const seen = new Uint8Array(n);
  let best: number[] = [];
  const qx = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (!keep[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    const cells: number[] = [];
    seen[start] = 1;
    qx[tail++] = start;
    while (head < tail) {
      const i = qx[head++]!;
      cells.push(i);
      const x = i % width;
      const y = (i / width) | 0;
      const neigh = [
        x > 0 ? i - 1 : -1,
        x + 1 < width ? i + 1 : -1,
        y > 0 ? i - width : -1,
        y + 1 < height ? i + width : -1,
      ];
      for (const j of neigh) {
        if (j < 0 || seen[j] || !keep[j]) continue;
        seen[j] = 1;
        qx[tail++] = j;
      }
    }
    if (cells.length > best.length) best = cells;
  }
  if (!best.length) return;
  keep.fill(0);
  for (const i of best) keep[i] = 1;
}

function featherMask(
  data: Uint8ClampedArray,
  keep: Uint8Array,
  width: number,
  height: number,
): void {
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!keep[i]) continue;
      const edge = !keep[i - 1] || !keep[i + 1] || !keep[i - width] || !keep[i + width];
      if (edge) data[i * 4 + 3] = 220;
    }
  }
}
