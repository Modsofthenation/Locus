// Photo to mesh, in the browser. Landed by Locus at vendor/reconstruct.js.
//
//   const hull = await reconstructFromPhoto();      // reads ./source.png and the extra views
//   studio.setModel(photoHullMesh(hull));           // studio3d.js
//
// The mesh is a closed, inflated silhouette: it follows the outline of the front photo, takes
// its depth from the side photo and its back texture from the back photo when they exist. It is
// a starting block to sculpt, not a scan: a front photo cannot show what is behind the subject.
import { BUILD, VIEWS } from "./asset-build.js";

function luma(r, g, b) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) | 0;
}
function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}
function chroma(r, g, b, pr, pg, pb) {
  return Math.hypot(r - pr, g - pg, b - pb);
}
function median(values) {
  if (!values.length) return 255;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[(sorted.length / 2) | 0];
}

/** Stretch contrast in place. */
export function enhanceRgba(data, width, height) {
  const n = width * height;
  if (n < 2) return;
  const hist = new Uint32Array(256);
  let counted = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (data[o + 3] < 8) continue;
    hist[luma(data[o], data[o + 1], data[o + 2])]++;
    counted++;
  }
  if (counted < 8) return;
  const pct = (p) => {
    const target = Math.max(1, (counted * p) | 0);
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  };
  const lo = pct(0.02);
  const scale = 255 / (Math.max(lo + 8, pct(0.98)) - lo);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (data[o + 3] < 8) continue;
    for (let c = 0; c < 3; c++) data[o + c] = clampByte((data[o + c] - lo) * scale);
  }
}

/** Clear the alpha of the backdrop in place. An existing cutout is kept. */
export function cutoutRgba(data, width, height) {
  const n = width * height;
  let opaque = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] >= 128) opaque++;
  const existing = n ? opaque / n : 0;
  if (existing > 0.04 && existing < 0.92) {
    return { subjectRatio: existing, confidence: "high", usedExistingAlpha: true };
  }
  const edge = Math.max(1, Math.min(6, (Math.min(width, height) / 16) | 0));
  const rs = [];
  const gs = [];
  const bs = [];
  for (let y = 0; y < height; y++) {
    const rim = y < edge || y >= height - edge;
    for (let x = 0; x < width; x++) {
      if (!rim && x === edge) x = Math.max(x, width - edge);
      const o = (y * width + x) * 4;
      rs.push(data[o]);
      gs.push(data[o + 1]);
      bs.push(data[o + 2]);
    }
  }
  const pr = median(rs);
  const pg = median(gs);
  const pb = median(bs);
  let spread = 0;
  let count = 0;
  const step = Math.max(1, (rs.length / 400) | 0);
  for (let i = 0; i < rs.length; i += step) {
    spread += chroma(rs[i], gs[i], bs[i], pr, pg, pb);
    count++;
  }
  const threshold = Math.max(28, (count ? spread / count : 24) * 1.15);
  const keep = new Uint8Array(n).fill(1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const push = (i) => {
    if (!keep[i]) return;
    const o = i * 4;
    if (chroma(data[o], data[o + 1], data[o + 2], pr, pg, pb) > threshold) return;
    keep[i] = 0;
    queue[tail++] = i;
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    if (x > 0) push(i - 1);
    if (x + 1 < width) push(i + 1);
    if (i >= width) push(i - width);
    if (i + width < n) push(i + width);
  }
  // Close pinholes: grow by one pixel, then shrink back.
  for (const grow of [1, 0]) {
    const before = keep.slice();
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        if (before[i] === grow) continue;
        if (
          before[i - 1] === grow ||
          before[i + 1] === grow ||
          before[i - width] === grow ||
          before[i + width] === grow
        )
          keep[i] = grow;
      }
    }
  }
  // Keep only the largest piece.
  const label = new Int32Array(n);
  let labels = 0;
  let best = 0;
  let bestSize = 0;
  for (let start = 0; start < n; start++) {
    if (!keep[start] || label[start]) continue;
    labels++;
    head = 0;
    tail = 0;
    label[start] = labels;
    queue[tail++] = start;
    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      for (const j of [
        x > 0 ? i - 1 : -1,
        x + 1 < width ? i + 1 : -1,
        i - width,
        i + width < n ? i + width : -1,
      ]) {
        if (j < 0 || label[j] || !keep[j]) continue;
        label[j] = labels;
        queue[tail++] = j;
      }
    }
    if (tail > bestSize) {
      bestSize = tail;
      best = labels;
    }
  }
  const ratio = n ? bestSize / n : 0;
  if (ratio < 0.04 || ratio > 0.94) {
    for (let i = 0; i < n; i++) data[i * 4 + 3] = 255;
    return { subjectRatio: 1, confidence: "low", usedExistingAlpha: false };
  }
  for (let i = 0; i < n; i++) if (label[i] !== best) data[i * 4 + 3] = 0;
  return { subjectRatio: ratio, confidence: "high", usedExistingAlpha: false };
}

function subjectBounds(data, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let area = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 128) continue;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return area
    ? { minX, minY, maxX: maxX + 1, maxY: maxY + 1, area }
    : { minX: 0, minY: 0, maxX: width, maxY: height, area: width * height };
}

/**
 * Front and back depth per row of a side-view photo, as fractions of the subject's height.
 * The subject is assumed to face right; pass `facing: "left"` when it faces left.
 */
function sideProfile(side, rows, facing) {
  const { data, width, height } = side;
  const box = subjectBounds(data, width, height);
  const tall = box.maxY - box.minY;
  const mid = (box.minX + box.maxX) / 2;
  const front = new Float32Array(rows);
  const back = new Float32Array(rows);
  let last = [0, 0];
  for (let row = 0; row < rows; row++) {
    const y = Math.min(box.maxY - 1, box.minY + Math.round((row / Math.max(1, rows - 1)) * tall));
    let lo = -1;
    let hi = -1;
    for (let x = box.minX; x < box.maxX; x++) {
      if (data[(y * width + x) * 4 + 3] < 128) continue;
      if (lo < 0) lo = x;
      hi = x + 1;
    }
    if (lo >= 0) {
      last =
        facing === "left"
          ? [(mid - lo) / tall, (mid - hi) / tall]
          : [(hi - mid) / tall, (lo - mid) / tall];
    }
    front[row] = last[0];
    back[row] = last[1];
  }
  const radius = Math.max(1, Math.round(rows * 0.02));
  const smooth = (src) =>
    src.map((_, row) => {
      let sum = 0;
      let count = 0;
      for (let k = Math.max(0, row - radius); k <= Math.min(rows - 1, row + radius); k++) {
        sum += src[k];
        count++;
      }
      return sum / count;
    });
  return { front: smooth(front), back: smooth(back) };
}

/** Coverage of the subject at each grid node, 0..1. One empty node surrounds the photo. */
function coverageGrid(data, width, height, cell) {
  const cols = Math.ceil(width / cell) + 3;
  const rows = Math.ceil(height / cell) + 3;
  const field = new Float32Array(cols * rows);
  const half = Math.max(0.5, cell / 2);
  for (let j = 1; j < rows - 1; j++) {
    for (let i = 1; i < cols - 1; i++) {
      const cx = (i - 1) * cell;
      const cy = (j - 1) * cell;
      const x0 = Math.floor(cx - half);
      const y0 = Math.floor(cy - half);
      const x1 = Math.max(x0 + 1, Math.ceil(cx + half));
      const y1 = Math.max(y0 + 1, Math.ceil(cy + half));
      let sum = 0;
      for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
        for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
          sum += data[(y * width + x) * 4 + 3];
        }
      }
      field[j * cols + i] = sum / (255 * (x1 - x0) * (y1 - y0));
    }
  }
  return { field, cols, rows };
}

/**
 * Marching squares over the grid. Every triangle has at least one interior node, so once the
 * front and back sheets are inflated they meet only along the outline and the mesh is closed.
 */
function silhouetteSheet(grid, cell) {
  const { field, cols, rows } = grid;
  const inside = (k) => field[k] > 0.5;
  const points = [];
  const tris = [];
  const nodes = new Map();
  const crossings = new Map();
  const node = (i, j) => {
    const k = j * cols + i;
    let id = nodes.get(k);
    if (id === undefined) {
      id = points.length;
      nodes.set(k, id);
      points.push({ x: (i - 1) * cell, y: (j - 1) * cell, k, rim: false });
    }
    return id;
  };
  const crossing = (i0, j0, i1, j1) => {
    const a = j0 * cols + i0;
    const b = j1 * cols + i1;
    const key = a < b ? a * 2 + (b - a === 1 ? 0 : 1) : b * 2 + (a - b === 1 ? 0 : 1);
    let id = crossings.get(key);
    if (id === undefined) {
      const t = Math.min(0.9, Math.max(0.1, (0.5 - field[a]) / (field[b] - field[a])));
      id = points.length;
      crossings.set(key, id);
      points.push({
        x: (i0 - 1 + (i1 - i0) * t) * cell,
        y: (j0 - 1 + (j1 - j0) * t) * cell,
        k: -1,
        rim: true,
      });
    }
    return id;
  };
  const rim = new Map();
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      // Corners in order around the cell, so each polygon keeps one winding.
      const ring = [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ];
      const inn = ring.map(([x, y]) => inside(y * cols + x));
      const count = inn.filter(Boolean).length;
      if (!count) continue;
      const cut = (a, b) => crossing(ring[a][0], ring[a][1], ring[b][0], ring[b][1]);
      if (count === 2 && inn[0] === inn[2]) {
        // Two opposite corners: keep them apart, so no vertex joins two outlines.
        for (let c = 0; c < 4; c++) {
          if (!inn[c]) continue;
          const next = cut(c, (c + 1) % 4);
          const prev = cut((c + 3) % 4, c);
          tris.push([node(...ring[c]), next, prev]);
          rim.set(next, prev);
        }
        continue;
      }
      // Start at the inside corner whose fan reaches every other point of the polygon.
      const start = [0, 1, 2, 3].find((c) =>
        count === 3 ? !inn[(c + 2) % 4] : inn[c] && (count !== 2 || inn[(c + 1) % 4]),
      );
      const poly = [];
      for (let s = 0; s < 4; s++) {
        const c = (start + s) % 4;
        const next = (c + 1) % 4;
        if (inn[c]) poly.push(node(...ring[c]));
        if (inn[c] !== inn[next]) poly.push(cut(c, next));
      }
      for (let p = 1; p < poly.length - 1; p++) tris.push([poly[0], poly[p], poly[p + 1]]);
      for (let p = 0; p < poly.length; p++) {
        const q = poly[(p + 1) % poly.length];
        if (points[poly[p]].rim && points[q].rim) rim.set(poly[p], q);
      }
    }
  }
  return { points, tris, rim };
}

/** Round thickness: the solution of a membrane pinned at the outline. A limb gets a round section. */
function inflate(grid, cell) {
  const { field, cols, rows } = grid;
  const u = new Float32Array(cols * rows);
  const active = [];
  for (let k = 0; k < field.length; k++) if (field[k] > 0.5) active.push(k);
  const push = 2 * cell * cell;
  const omega = 1.9;
  const passes = Math.min(600, 60 + 4 * Math.max(cols, rows));
  for (let pass = 0; pass < passes; pass++) {
    for (const k of active) {
      const next = (u[k - 1] + u[k + 1] + u[k - cols] + u[k + cols] + push) / 4;
      u[k] = Math.max(0, u[k] + omega * (next - u[k]));
    }
  }
  return u.map((v) => Math.sqrt(Math.max(v, 0)));
}

function outline(points, rim) {
  let best = [];
  const left = new Set(rim.keys());
  while (left.size) {
    const loop = [];
    let at = left.values().next().value;
    while (left.has(at)) {
      left.delete(at);
      loop.push({ x: points[at].x, y: points[at].y });
      at = rim.get(at);
    }
    if (loop.length > best.length) best = loop;
  }
  return best;
}

/**
 * Closed mesh from a cutout. `data` is RGBA; its alpha is set to the subject in place.
 *
 * opts.faces      most triangles to use (default: the poly budget)
 * opts.depth      deepest half-thickness as a fraction of the longest side (default: natural)
 * opts.side       { data, width, height } of the side view: sets the depth of every row
 * opts.sideFacing "right" (default) or "left": which way the subject looks in the side view
 * opts.flatBase   flatten the bottom so it stands and prints
 */
export function buildPhotoHull(data, width, height, opts = {}) {
  const cut = cutoutRgba(data, width, height);
  const box = subjectBounds(data, width, height);
  const budget = Math.max(200, opts.faces || BUILD.faces || 8000);
  const target = budget * (BUILD.topology === "high-detail" ? 0.95 : 0.7);
  let cell = Math.max(1, Math.sqrt((4 * box.area) / target));
  let grid = coverageGrid(data, width, height, cell);
  let sheet = silhouetteSheet(grid, cell);
  for (let tries = 0; tries < 24 && sheet.tris.length * 2 > budget; tries++) {
    cell *= 1.06;
    grid = coverageGrid(data, width, height, cell);
    sheet = silhouetteSheet(grid, cell);
  }
  const { points, tris, rim } = sheet;
  const thick = inflate(grid, cell);
  const tall = box.maxY - box.minY;
  const span = Math.max(box.maxX - box.minX, tall, 1);
  const midX = (box.minX + box.maxX) / 2;
  const midY = (box.minY + box.maxY) / 2;

  let peak = 0;
  const rowPeak = new Float32Array(grid.rows);
  for (const p of points) {
    if (p.rim) continue;
    const row = (p.k / grid.cols) | 0;
    peak = Math.max(peak, thick[p.k]);
    rowPeak[row] = Math.max(rowPeak[row], thick[p.k]);
  }
  const natural = Math.min(0.35, peak / span);
  const scale = peak ? ((opts.depth || natural) * span) / peak : 1;
  const profile = opts.side
    ? sideProfile(opts.side, grid.rows, opts.sideFacing === "left" ? "left" : "right")
    : null;
  const profileAt = (list, y) => {
    const t = Math.min(1, Math.max(0, (y - box.minY) / Math.max(1, tall))) * (grid.rows - 1);
    const i = Math.min(grid.rows - 2, Math.floor(t));
    return (list[i] + (list[i + 1] - list[i]) * (t - i)) * tall;
  };
  const depths = points.map((p) => {
    if (!profile) return p.rim ? [0, 0] : [thick[p.k] * scale, -thick[p.k] * scale];
    const front = profileAt(profile.front, p.y);
    const back = profileAt(profile.back, p.y);
    const mid = (front + back) / 2;
    if (p.rim) return [mid, mid];
    const shape = thick[p.k] / (rowPeak[(p.k / grid.cols) | 0] || 1);
    const half = Math.max(cell * 0.25, (front - back) / 2) * shape;
    return [mid + half, mid - half];
  });

  const n = points.length;
  const base = opts.flatBase ? -(box.maxY - midY) / span + 0.025 * (tall / span) : -Infinity;
  const at = (p, z) => ({
    x: (p.x - midX) / span,
    y: Math.max(base, -(p.y - midY) / span),
    z: z / span,
  });
  const verts = [];
  for (const side of [0, 1]) {
    points.forEach((p, i) => {
      verts.push({ ...at(p, depths[i][side]), u: p.x / width, v: p.y / height, back: side === 1 });
    });
  }
  // Photo rows run down and mesh y runs up, so the sheet's winding flips for the front.
  const faces = [];
  for (const [a, b, c] of tris) faces.push([a, c, b]);
  for (const [a, b, c] of tris) faces.push([a + n, b + n, c + n]);

  // Normals are shared across the seam, so the outline shades as one smooth surface.
  const shared = (i) => (i >= n && points[i - n].rim ? i - n : i);
  const sums = verts.map(() => [0, 0, 0]);
  for (const face of faces) {
    const [a, b, c] = face.map((i) => verts[i]);
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const uz = b.z - a.z;
    const vx = c.x - a.x;
    const vy = c.y - a.y;
    const vz = c.z - a.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const i of face) {
      const sum = sums[shared(i)];
      sum[0] += nx;
      sum[1] += ny;
      sum[2] += nz;
    }
  }
  verts.forEach((v, i) => {
    const [x, y, z] = sums[shared(i)];
    const len = Math.hypot(x, y, z) || 1;
    v.nx = x / len;
    v.ny = y / len;
    v.nz = z / len;
  });

  return {
    contour: outline(points, rim),
    verts,
    faces,
    width,
    height,
    box,
    subjectRatio: cut.subjectRatio,
    confidence: cut.confidence,
    depthFrom: profile ? "side photo" : "estimated",
    cutout: data,
  };
}

function sized(img, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(8, Math.round(img.width * scale));
  canvas.height = Math.max(8, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: maxEdge <= 1024 });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

/** Load a photo. `image` is a copy for tracing; `full` keeps the photo's own pixels for texture. */
export async function loadPhoto(src, opts = {}) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = src;
  await img.decode();
  const natural = { width: img.naturalWidth, height: img.naturalHeight };
  const full = sized(Object.assign(img, natural), opts.textureSize || BUILD.textureSize || 1024);
  const trace = sized(full.canvas, opts.traceSize || (BUILD.quality === "flagship" ? 1024 : 640));
  const image = trace.ctx.getImageData(0, 0, trace.canvas.width, trace.canvas.height);
  return { image, canvas: trace.canvas, full: full.canvas, img };
}

/** Pull the cutout in, so edge pixels that mix subject and backdrop never reach the texture. */
function shrunk(cutout, width, height, pixels) {
  const out = new Uint8ClampedArray(cutout);
  for (let pass = 0; pass < pixels; pass++) {
    const before = out.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4 + 3;
        if (
          (x > 0 && before[o - 4] < 128) ||
          (x + 1 < width && before[o + 4] < 128) ||
          (y > 0 && before[o - width * 4] < 128) ||
          (y + 1 < height && before[o + width * 4] < 128)
        )
          out[o] = 0;
      }
    }
  }
  return out;
}

/** The photo cut to its subject, with the subject's own colors spread over the backdrop. */
function subjectTexture(photo, cutout, width, height, enhance) {
  const mask = document.createElement("canvas");
  mask.width = width;
  mask.height = height;
  mask
    .getContext("2d")
    .putImageData(new ImageData(shrunk(cutout, width, height, 2), width, height), 0, 0);
  const out = document.createElement("canvas");
  out.width = photo.width;
  out.height = photo.height;
  const ctx = out.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(photo, 0, 0);
  if (enhance) {
    const image = ctx.getImageData(0, 0, out.width, out.height);
    enhanceRgba(image.data, out.width, out.height);
    ctx.putImageData(image, 0, 0);
  }
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(mask, 0, 0, out.width, out.height);
  // Without this, the backdrop's color shows as a fringe around the outline.
  ctx.globalCompositeOperation = "destination-over";
  for (let edge = 256; edge >= 1; edge = edge >> 1) {
    const small = sized(out, edge).canvas;
    ctx.drawImage(small, 0, 0, out.width, out.height);
  }
  ctx.globalCompositeOperation = "source-over";
  return out;
}

/** A soft version of the front, so the back is colored but does not repeat the face. */
function softened(texture) {
  const small = document.createElement("canvas");
  small.width = small.height = 12;
  const ctx = small.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(texture, 0, 0, 12, 12);
  return small;
}

async function optionalPhoto(src, enhance, opts) {
  if (!src) return null;
  try {
    const photo = await loadPhoto(src, opts);
    const { data, width, height } = photo.image;
    if (enhance) enhanceRgba(data, width, height);
    const cut = cutoutRgba(data, width, height);
    return cut.confidence === "high" ? { photo, data, width, height } : null;
  } catch {
    return null;
  }
}

/**
 * Front photo, plus side and back photos when attached, to a closed textured hull.
 * Build settings come from asset-build.js; `opts` overrides them.
 */
export async function reconstructFromPhoto(src = VIEWS.front, opts = {}) {
  const enhance = opts.enhance ?? BUILD.enhance;
  const loaded = await loadPhoto(src, opts);
  const { data, width, height } = loaded.image;
  if (enhance) enhanceRgba(data, width, height);
  const [side, back] = await Promise.all([
    optionalPhoto(opts.side === undefined ? VIEWS.side : opts.side, enhance, opts),
    optionalPhoto(opts.back === undefined ? VIEWS.back : opts.back, enhance, opts),
  ]);
  const hull = buildPhotoHull(data, width, height, {
    flatBase: BUILD.printable,
    ...opts,
    side: side || undefined,
  });

  // One texture: front on the left half, back on the right.
  const front = subjectTexture(loaded.full, data, width, height, enhance);
  const albedo = document.createElement("canvas");
  albedo.width = front.width * 2;
  albedo.height = front.height;
  const ctx = albedo.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(front, 0, 0);
  const box = hull.box;
  if (back) {
    // Line the two outlines up. The back view is mirrored: its left is the subject's right.
    const rear = subjectTexture(back.photo.full, back.data, back.width, back.height, enhance);
    const from = subjectBounds(back.data, back.width, back.height);
    const kx = front.width / width;
    const ky = front.height / height;
    const rx = rear.width / back.width;
    const ry = rear.height / back.height;
    const sx = ((box.maxX - box.minX) * kx) / ((from.maxX - from.minX) * rx);
    const sy = ((box.maxY - box.minY) * ky) / ((from.maxY - from.minY) * ry);
    ctx.drawImage(softened(rear), front.width, 0, front.width, front.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(front.width, 0, front.width, front.height);
    ctx.clip();
    ctx.translate(front.width + box.maxX * kx, box.minY * ky);
    ctx.scale(-sx, sy);
    ctx.drawImage(rear, -from.minX * rx, -from.minY * ry);
    ctx.restore();
  } else {
    ctx.drawImage(softened(front), front.width, 0, front.width, front.height);
  }
  for (const v of hull.verts) v.u = v.back ? 0.5 + v.u / 2 : v.u / 2;
  hull.albedo = albedo;
  hull.backFrom = back ? "back photo" : "estimated";
  return hull;
}

function projectVert(v, cam, w, h) {
  const yaw = cam.yaw || 0;
  const pitch = cam.pitch || 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const x = v.x * cy + v.z * sy;
  const depth = -v.x * sy + v.z * cy;
  const y = v.y * cx - depth * sx;
  const z = v.y * sx + depth * cx;
  const f = Math.min(w, h) * 0.8 * (cam.zoom || 1) * (2.4 / (2.4 - z));
  return { x: w / 2 + x * f, y: h / 2 - y * f, z, u: v.u, v: v.v };
}

function texturedTriangle(ctx, img, p0, p1, p2) {
  const u0 = p0.u * img.width;
  const v0 = p0.v * img.height;
  const u1 = p1.u * img.width;
  const v1 = p1.v * img.height;
  const u2 = p2.u * img.width;
  const v2 = p2.v * img.height;
  const det = u0 * (v1 - v2) + u1 * (v2 - v0) + u2 * (v0 - v1);
  if (Math.abs(det) < 1e-4) return;
  const solve = (a, b, c) => [
    (a * (v1 - v2) + b * (v2 - v0) + c * (v0 - v1)) / det,
    (a * (u2 - u1) + b * (u0 - u2) + c * (u1 - u0)) / det,
    (a * (u1 * v2 - u2 * v1) + b * (u2 * v0 - u0 * v2) + c * (u0 * v1 - u1 * v0)) / det,
  ];
  const [a, c, e] = solve(p0.x, p1.x, p2.x);
  const [b, d, f] = solve(p0.y, p1.y, p2.y);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.lineTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/** Canvas 2D preview for studios without WebGL. Prefer studio3d.js. */
export function paintPhotoHull(ctx, hull, cam = {}) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  const verts = hull.verts.map((v) => projectVert(v, cam, w, h));
  const depth = (f) => verts[f[0]].z + verts[f[1]].z + verts[f[2]].z;
  const faces = hull.faces
    .filter(([a, b, c]) => {
      const p = verts[a];
      const q = verts[b];
      const r = verts[c];
      return cam.wireframe || (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) < 0;
    })
    .sort((a, b) => depth(a) - depth(b));
  ctx.strokeStyle = "rgba(20,16,12,0.45)";
  ctx.fillStyle = "#c4b8a4";
  for (const [a, b, c] of faces) {
    if (hull.albedo && !cam.wireframe) {
      texturedTriangle(ctx, hull.albedo, verts[a], verts[b], verts[c]);
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(verts[a].x, verts[a].y);
    ctx.lineTo(verts[b].x, verts[b].y);
    ctx.lineTo(verts[c].x, verts[c].y);
    ctx.closePath();
    if (!cam.wireframe) ctx.fill();
    ctx.stroke();
  }
}
