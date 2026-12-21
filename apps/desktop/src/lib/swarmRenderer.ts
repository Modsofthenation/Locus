import { isLive } from "./agentSwarm";
import {
  FORAGER_S,
  MARK_S,
  RIPPLE_S,
  SCAR_S,
  foragerPoint,
  hiveRadius,
  rangeOrbit,
  type SwarmFlock,
  type SwarmRippleKind,
  type SwarmSim,
} from "./swarmSim";
import type { SwarmKind, SwarmRange, ToolLane } from "./agentSwarm";
import type { SwarmLink } from "./swarmMetrics";
export const LANES: ToolLane[] = ["read", "search", "edit", "shell", "test", "web", "agent"];
type Palette = {
  bg: string;
  panel: string;
  line: string;
  text: string;
  muted: string;
  accent: string;
  warn: string;
  danger: string;
  ok: string;
  hiveFill: string;
  kind: Record<SwarmKind, string>;
  lane: Record<ToolLane, string>;
  dark: boolean;
};

const RANGES: SwarmRange[] = [0, 1, 2];
let scratchCtx: CanvasRenderingContext2D | null | undefined;

/** Resolve theme tokens (including color-mix) to colours a canvas accepts. */
export function readPalette(probe: HTMLElement): Palette {
  // Normalise every token to rgb() so it can take an alpha for glows and gradients.
  scratchCtx ??= document.createElement("canvas").getContext?.("2d", { willReadFrequently: true });
  const scratch = scratchCtx;
  const color = (token: string) => {
    probe.style.color = `var(${token})`;
    const raw = getComputedStyle(probe).color || "#888";
    if (!scratch) return raw;
    scratch.clearRect(0, 0, 1, 1);
    scratch.fillStyle = raw;
    scratch.fillRect(0, 0, 1, 1);
    const [r, g, b] = scratch.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  };
  const bg = color("--bg");
  const rgb = bg.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  const dark = (rgb[0]! * 299 + rgb[1]! * 587 + rgb[2]! * 114) / 1000 < 128;
  return {
    bg,
    panel: color("--bg-1"),
    line: color("--line"),
    text: color("--text"),
    muted: color("--muted"),
    accent: color("--accent"),
    warn: color("--warn"),
    danger: color("--danger"),
    ok: color("--ok"),
    hiveFill: color("--bg-2"),
    kind: {
      agent: color("--swarm-agent-body"),
      design: color("--swarm-design-body"),
      review: color("--swarm-review-body"),
      "slack-review": color("--swarm-review-body"),
      job: color("--swarm-job-body"),
    },
    lane: Object.fromEntries(
      LANES.concat("other").map((lane) => [lane, color(`--swarm-${lane}`)]),
    ) as Record<ToolLane, string>,
    dark,
  };
}

/** `rgb(r, g, b)` at an alpha. Colours that did not normalise come back unchanged. */
function alpha(color: string, a: number): string {
  const rgb = color.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
  return rgb ? `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${Math.max(0, Math.min(1, a))})` : color;
}

/** A soft round glow: `color` at `a` in the middle, fading to nothing at `r`. */
function glow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  a: number,
) {
  if (r <= 0 || a <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, alpha(color, a));
  g.addColorStop(0.45, alpha(color, a * 0.45));
  g.addColorStop(1, alpha(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function flockColor(flock: SwarmFlock, palette: Palette): string {
  if (flock.leaving || flock.run.phase === "done") return palette.ok;
  if (flock.run.phase === "needs-you") return palette.warn;
  if (flock.run.phase === "error") return palette.danger;
  return palette.kind[flock.run.kind];
}

function hexPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, turn = 0) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6 + turn;
    const px = x + r * Math.cos(a);
    const py = y + r * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function pillPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.closePath();
}

function clip(text: string, max = 24): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The sky behind everything: a glow around the hive and the three range orbits. */
function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  palette: Palette,
  hive: number,
) {
  const { width: w, height: h } = sim;
  const reach = Math.max(w, h) * 0.62;
  glow(ctx, 0, 0, reach, palette.accent, palette.dark ? 0.07 : 0.05);

  const busy = new Set<SwarmRange>();
  for (const flock of sim.flocks.values()) if (!flock.leaving) busy.add(flock.run.range);
  ctx.lineWidth = 1;
  for (const range of RANGES) {
    const { rx, ry } = rangeOrbit(sim, range);
    const on = busy.has(range);
    ctx.setLineDash(range === 0 ? [2, 6] : range === 1 ? [1, 7] : [1, 9]);
    ctx.lineDashOffset = -sim.time * (8 - range * 2);
    ctx.strokeStyle = alpha(on ? palette.accent : palette.muted, on ? 0.32 : 0.16);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;

  // A wide, slow ring of light turning around the hive.
  ctx.save();
  ctx.rotate(sim.time * 0.18);
  ctx.strokeStyle = alpha(palette.accent, 0.16);
  ctx.lineWidth = 1;
  ctx.setLineDash([hive * 0.5, hive * 0.35]);
  ctx.beginPath();
  ctx.arc(0, 0, hive * 2.85, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  ctx.setLineDash([]);
}

/** Locus at the centre: a honeycomb that breathes, lights a cell per run, and ripples on arrivals. */
function drawHive(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  palette: Palette,
  hive: number,
  live: number,
  wantsYou: boolean,
) {
  const tone = wantsYou ? palette.warn : palette.accent;
  const breathe = 0.5 + 0.5 * Math.sin(sim.time * (wantsYou ? 4 : 1.5));
  glow(ctx, 0, 0, hive * (2 + breathe * 0.3), tone, (palette.dark ? 0.13 : 0.08) + breathe * 0.04);

  // Six cells around the core; one lights per run in flight.
  const lit = Math.min(6, live + (wantsYou ? 1 : 0));
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 2;
    const x = Math.cos(a) * hive * 1.74;
    const y = Math.sin(a) * hive * 1.74;
    hexPath(ctx, x, y, hive * 0.86);
    if (i < lit) {
      const g = ctx.createLinearGradient(x, y - hive, x, y + hive);
      g.addColorStop(0, alpha(tone, palette.dark ? 0.22 : 0.16));
      g.addColorStop(1, alpha(tone, 0.04));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = alpha(tone, 0.5);
    } else {
      ctx.strokeStyle = alpha(palette.muted, 0.28);
    }
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Ripples as foragers and homecomers arrive.
  if (sim.pulse > 0) {
    const color = sim.pulseLane ? palette.lane[sim.pulseLane] : palette.accent;
    for (const lag of [0, 0.35]) {
      const p = Math.max(0, sim.pulse - lag);
      if (!p) continue;
      ctx.strokeStyle = alpha(color, p * 0.6);
      ctx.lineWidth = 1.5 + p * 1.5;
      hexPath(ctx, 0, 0, hive * (1.05 + (1 - p) * 1.9));
      ctx.stroke();
    }
    glow(ctx, 0, 0, hive * 1.4, color, sim.pulse * 0.18);
  }

  // The core cell.
  hexPath(ctx, 0, 0, hive);
  ctx.fillStyle = palette.hiveFill;
  ctx.fill();
  const face = ctx.createLinearGradient(0, -hive, 0, hive);
  face.addColorStop(0, alpha(tone, palette.dark ? 0.24 : 0.16));
  face.addColorStop(1, alpha(tone, 0.06));
  ctx.fillStyle = face;
  ctx.fill();
  ctx.save();
  ctx.shadowColor = alpha(tone, 0.5);
  ctx.shadowBlur = 3 + breathe * 3;
  ctx.strokeStyle = tone;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  // An inner rim, turned a little, for depth.
  hexPath(ctx, 0, 0, hive * 0.78, Math.PI / 6);
  ctx.strokeStyle = alpha(tone, 0.28);
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** The count and name on the hive, painted last so foragers never cover them. */
function drawHiveLabel(
  ctx: CanvasRenderingContext2D,
  palette: Palette,
  hive: number,
  live: number,
) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = alpha(palette.bg, 0.9);
  ctx.shadowBlur = 6;
  // Room across the core cell's middle band, with a margin inside its walls.
  const room = hive * 1.45;
  const spaced = "letterSpacing" in ctx;
  const fit = (text: string, weight: number, size: number, tracking = 0) => {
    const set = (px: number) => {
      ctx.font = `${weight} ${px}px Outfit, system-ui, sans-serif`;
      if (spaced) ctx.letterSpacing = `${(px * tracking).toFixed(2)}px`;
    };
    set(size);
    const scale = Math.min(1, room / Math.max(1, ctx.measureText(text).width));
    const px = Math.floor(size * scale * 10) / 10;
    set(px);
    return px;
  };
  const count = String(live);
  // The name shows only where it fits legibly inside the cell; a tiny hive keeps just the count.
  const nameSize = fit("LOCUS", 600, Math.max(7, hive * 0.28), 0.16);
  const showName = nameSize >= 6.5;
  ctx.fillStyle = palette.text;
  fit(count, 700, Math.round(hive * (showName ? 0.72 : 0.9)));
  ctx.fillText(count, 0, showName ? -hive * 0.14 : 0);
  if (showName) {
    ctx.fillStyle = alpha(palette.text, 0.65);
    fit("LOCUS", 600, nameSize, 0.16);
    ctx.fillText("LOCUS", 0, hive * 0.42);
  }
  ctx.restore();
}

/** A curve from the hive out to a point, bowed to one side like a forager's flight. */
function flightPath(ctx: CanvasRenderingContext2D, x: number, y: number, side: number) {
  const bend = 0.28 * side;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(x / 2 - y * bend, y / 2 + x * bend, x, y);
}

/** Heat trails: where foragers flew lately, fading, so the busiest paths glow brightest. */
function drawScars(ctx: CanvasRenderingContext2D, sim: SwarmSim, palette: Palette) {
  if (!sim.scars.length) return;
  ctx.save();
  ctx.lineCap = "round";
  for (const scar of sim.scars) {
    const life = 1 - (sim.time - scar.t0) / SCAR_S;
    if (life <= 0) continue;
    ctx.strokeStyle = alpha(palette.lane[scar.lane], 0.16 * life * life);
    ctx.lineWidth = 3;
    flightPath(ctx, scar.x, scar.y, scar.side);
    ctx.stroke();
  }
  ctx.restore();
}

/** Work passing between teammates: a bright arc with a spark travelling along it. */
function drawLinks(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  palette: Palette,
  links: SwarmLink[],
) {
  ctx.save();
  ctx.font = `500 10px Outfit, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const link of links.slice(0, 12)) {
    const a = sim.flocks.get(link.from);
    const b = sim.flocks.get(link.to);
    if (!a || !b || a.leaving || b.leaving) continue;
    const mx = (a.cx + b.cx) / 2;
    const my = (a.cy + b.cy) / 2;
    // Bow away from the hive so arcs do not cross it.
    const md = Math.hypot(mx, my) || 1;
    const lift = Math.hypot(b.cx - a.cx, b.cy - a.cy) * 0.25;
    const qx = mx + (mx / md) * lift;
    const qy = my + (my / md) * lift;
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -sim.time * 18;
    ctx.strokeStyle = alpha(palette.accent, 0.55);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(a.cx, a.cy);
    ctx.quadraticCurveTo(qx, qy, b.cx, b.cy);
    ctx.stroke();
    ctx.setLineDash([]);
    const s = (sim.time * 0.6) % 1;
    const px = (1 - s) * (1 - s) * a.cx + 2 * (1 - s) * s * qx + s * s * b.cx;
    const py = (1 - s) * (1 - s) * a.cy + 2 * (1 - s) * s * qy + s * s * b.cy;
    glow(ctx, px, py, 7, palette.accent, 0.5);
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(px, py, 2.2, 0, Math.PI * 2);
    ctx.fill();
    if (links.length > 3 || sim.width < 440) continue;
    // Midpoint of the curve, for the label.
    const lx = 0.25 * a.cx + 0.5 * qx + 0.25 * b.cx;
    const ly = 0.25 * a.cy + 0.5 * qy + 0.25 * b.cy;
    ctx.fillStyle = alpha(palette.text, 0.7);
    ctx.shadowColor = alpha(palette.bg, 0.9);
    ctx.shadowBlur = 4;
    ctx.fillText(link.kind, lx, ly - 7);
    ctx.shadowBlur = 0;
  }
  ctx.restore();
}

/** Long runs grow a faint ring per ten minutes, so a runaway is visible at a glance. */
export function ageRings(since: string, now = Date.now()): number {
  const minutes = (now - (Date.parse(since) || now)) / 60_000;
  return Math.max(0, Math.min(5, Math.floor(minutes / 10)));
}

function drawAgeRings(
  ctx: CanvasRenderingContext2D,
  flocks: SwarmFlock[],
  palette: Palette,
  now: number,
) {
  ctx.save();
  ctx.setLineDash([1, 4]);
  ctx.lineWidth = 1;
  for (const flock of flocks) {
    if (flock.leaving || !isLive(flock.run) || !flock.particles.length) continue;
    const rings = ageRings(flock.run.since, now);
    for (let i = 0; i < rings; i++) {
      ctx.strokeStyle = alpha(flockColor(flock, palette), 0.32 - i * 0.04);
      ctx.beginPath();
      ctx.arc(flock.cx, flock.cy, flock.radius + 12 + i * 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function rippleColor(kind: SwarmRippleKind, palette: Palette): string {
  if (kind === "test-ok" || kind === "pull") return palette.ok;
  if (kind === "test-fail" || kind === "fail") return palette.danger;
  if (kind === "compact") return palette.warn;
  return palette.accent;
}

/** Test results ripple, failures flash, finished tasks and new pull requests burst. */
function drawRipples(ctx: CanvasRenderingContext2D, sim: SwarmSim, palette: Palette) {
  ctx.save();
  for (const r of sim.ripples) {
    const t = (sim.time - r.t0) / RIPPLE_S[r.kind];
    if (t < 0 || t > 1) continue;
    const color = rippleColor(r.kind, palette);
    const ease = 1 - (1 - t) * (1 - t);
    const big = r.kind === "pull" ? 2.2 : r.kind.startsWith("test") ? 1.5 : 1;
    const reach = (18 + 42 * ease) * big;
    ctx.strokeStyle = alpha(color, (1 - t) * 0.85);
    ctx.lineWidth = 2 * (1 - t) + 0.5;
    ctx.beginPath();
    ctx.arc(r.x, r.y, reach, 0, Math.PI * 2);
    ctx.stroke();
    if (r.kind === "test-ok" || r.kind === "test-fail" || r.kind === "pull") {
      ctx.beginPath();
      ctx.arc(r.x, r.y, reach * 0.6, 0, Math.PI * 2);
      ctx.strokeStyle = alpha(color, (1 - t) * 0.45);
      ctx.stroke();
    }
    if (r.kind === "task" || r.kind === "pull") {
      // Sparks flying out.
      const sparks = r.kind === "pull" ? 14 : 8;
      ctx.fillStyle = alpha(color, 1 - t);
      for (let i = 0; i < sparks; i++) {
        const a = (Math.PI * 2 * i) / sparks + r.t0;
        const d = reach * (0.7 + 0.25 * Math.sin(i * 2.3));
        ctx.beginPath();
        ctx.arc(r.x + Math.cos(a) * d, r.y + Math.sin(a) * d, 1.8 * (1 - t) + 0.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (t < 0.35) glow(ctx, r.x, r.y, reach * 0.8, color, (0.35 - t) * 0.6);
  }
  ctx.restore();
}

/** 0–1: how hard a run is burning tokens, for the size of its aura. */
export type DrawExtra = {
  camera?: { x: number; y: number; zoom: number };
  /** The flock whose detail card is open. */
  pinned?: string | null;
  /** Flocks with a budget or stall warning, by key. */
  alerts?: Map<string, "warn" | "danger">;
};
const NO_EXTRA: DrawExtra = {};

/** Finished runs leave a faint hex where they worked, fading over the hour. */
function drawMarks(ctx: CanvasRenderingContext2D, sim: SwarmSim, palette: Palette) {
  if (!sim.marks.length) return;
  ctx.save();
  ctx.lineWidth = 1;
  for (const mark of sim.marks) {
    const age = (sim.time - mark.t0) / MARK_S;
    if (age >= 1) continue;
    // Bright for the first minutes, then a slow fade.
    const a =
      (palette.dark ? 0.34 : 0.28) * (1 - age) * Math.min(1, 0.4 + (sim.time - mark.t0) / 3);
    const color = mark.ok ? palette.ok : palette.danger;
    hexPath(ctx, mark.x, mark.y, 7);
    ctx.strokeStyle = alpha(color, a);
    ctx.stroke();
    ctx.fillStyle = alpha(color, a * 0.25);
    ctx.fill();
  }
  ctx.restore();
}

/** Two flocks editing the same file in the same folder: a red, jittering arc with the file. */
function drawCollisions(ctx: CanvasRenderingContext2D, sim: SwarmSim, palette: Palette) {
  if (!sim.collisions.length) return;
  ctx.save();
  ctx.font = `600 10px Outfit, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const hit of sim.collisions.slice(0, 12)) {
    const a = sim.flocks.get(hit.from);
    const b = sim.flocks.get(hit.to);
    if (!a || !b || a.leaving || b.leaving) continue;
    const mx = (a.cx + b.cx) / 2;
    const my = (a.cy + b.cy) / 2;
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const d = Math.hypot(dx, dy) || 1;
    // Bow away from the hive, with a nervous wobble.
    const md = Math.hypot(mx, my) || 1;
    const lift = d * 0.18 + 3 * Math.sin(sim.time * 9);
    const qx = mx + (mx / md) * lift;
    const qy = my + (my / md) * lift;
    const throb = 0.55 + 0.3 * Math.sin(sim.time * 5);
    glow(ctx, mx + (mx / md) * lift * 0.5, my + (my / md) * lift * 0.5, 16, palette.danger, 0.18);
    ctx.strokeStyle = alpha(palette.danger, throb);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(a.cx, a.cy);
    ctx.quadraticCurveTo(qx, qy, b.cx, b.cy);
    ctx.stroke();
    const lx = 0.25 * a.cx + 0.5 * qx + 0.25 * b.cx;
    const ly = 0.25 * a.cy + 0.5 * qy + 0.25 * b.cy;
    // The workspace and roster carry the filenames on crowded canvases.
    if (sim.collisions.length > 2 || sim.width < 440) continue;
    const name = clip(hit.path.split("/").pop() ?? hit.path, 22);
    const label = `⚠ ${name}`;
    const tw = ctx.measureText(label).width + 12;
    pillPath(ctx, lx - tw / 2, ly - 8, tw, 16);
    ctx.fillStyle = alpha(palette.panel, 0.92);
    ctx.fill();
    ctx.strokeStyle = alpha(palette.danger, 0.8);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = palette.danger;
    ctx.fillText(label, lx, ly + 0.5);
  }
  ctx.restore();
}

/** A flock over budget or gone quiet wears a pulsing ring in the warning's colour. */
function drawAlertRings(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  flocks: SwarmFlock[],
  palette: Palette,
  alerts: Map<string, "warn" | "danger"> | undefined,
) {
  if (!alerts?.size) return;
  ctx.save();
  for (const flock of flocks) {
    const level = alerts.get(flock.key);
    if (!level || flock.leaving || !flock.particles.length) continue;
    const color = level === "danger" ? palette.danger : palette.warn;
    const beat = (sim.time * 0.8 + flock.slot) % 1;
    ctx.strokeStyle = alpha(color, 0.7 * (1 - beat));
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(flock.cx, flock.cy, flock.radius + 6 + beat * 14, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function burnHeat(flock: SwarmFlock): number {
  const perMin = flock.run.stats?.burnTokensPerMin ?? 0;
  if (!isLive(flock.run) || perMin <= 0) return 0;
  // 50k tokens a minute is a hot run.
  return Math.min(1, perMin / 50_000);
}

export function drawSwarm(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  palette: Palette,
  hot: string | null,
  live: number,
  trails: boolean,
  /** Recording: paint the page colour (video has no transparency) and a caption. */
  filming = false,
  links: SwarmLink[] = [],
  extra: DrawExtra = NO_EXTRA,
) {
  const now = Date.now();
  const { width: w, height: h } = sim;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (filming) {
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, w, h);
  }
  const camera = extra.camera ?? { x: 0, y: 0, zoom: 1 };
  ctx.translate(w / 2 + camera.x, h / 2 + camera.y);
  ctx.scale(camera.zoom, camera.zoom);
  const hive = hiveRadius(sim);
  const flocks = [...sim.flocks.values()];
  // At high density the decorative rings, trails and tethers overlap. Keep the
  // full treatment on the two runs the user is inspecting.
  const dense = flocks.length > 12;
  const highlighted = (flock: SwarmFlock) => flock.key === hot || flock.key === extra.pinned;
  const wantsYou = flocks.some((f) => !f.leaving && f.run.phase === "needs-you");

  drawBackdrop(ctx, sim, palette, hive);
  drawMarks(ctx, sim, palette);
  drawScars(ctx, sim, palette);

  // Tethers: a faint thread from the hive to each flock, flowing inward.
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 5]);
  ctx.lineDashOffset = sim.time * 14;
  for (const flock of flocks) {
    if (flock.leaving || !flock.particles.length || flock.run.phase === "needs-you") continue;
    if (dense && !highlighted(flock)) continue;
    const d = Math.hypot(flock.cx, flock.cy);
    if (d < hive * 1.6) continue;
    const ux = flock.cx / d;
    const uy = flock.cy / d;
    const sx = ux * hive * 1.1;
    const sy = uy * hive * 1.1;
    const ex = flock.cx - ux * flock.radius;
    const ey = flock.cy - uy * flock.radius;
    const bend = 0.12 * flock.spin;
    const g = ctx.createLinearGradient(sx, sy, ex, ey);
    const color = flockColor(flock, palette);
    const strength = flock.key === hot ? 0.75 : 0.32;
    g.addColorStop(0, alpha(color, strength * 0.3));
    g.addColorStop(1, alpha(color, strength));
    ctx.strokeStyle = g;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(
      (sx + ex) / 2 - (ey - sy) * bend,
      (sy + ey) / 2 + (ex - sx) * bend,
      ex,
      ey,
    );
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;

  drawLinks(ctx, sim, palette, links);
  drawCollisions(ctx, sim, palette);

  // Auras: each flock sits in a soft glow of its colour, bigger and brighter as it burns tokens.
  for (const flock of flocks) {
    if (!flock.particles.length) continue;
    const isHot = flock.key === hot;
    const heat = burnHeat(flock);
    const { phase, lane, stats } = flock.run;
    const cycle = (sim.time * 0.65) % 1;
    const color = flockColor(flock, palette);
    if (
      phase === "testing" ||
      phase === "thinking" ||
      phase === "needs-you" ||
      phase === "error" ||
      phase === "done"
    ) {
      const tone =
        phase === "error"
          ? palette.danger
          : phase === "done"
            ? palette.ok
            : phase === "needs-you"
              ? palette.warn
              : color;
      const thinking = phase === "thinking";
      ctx.strokeStyle = alpha(tone, thinking ? 0.28 : 0.7 * (1 - cycle));
      ctx.beginPath();
      ctx.arc(
        flock.cx,
        flock.cy,
        flock.radius + 6 + (thinking ? 3 * Math.sin(sim.time * 3) : cycle * 22),
        0,
        2 * Math.PI,
      );
      ctx.stroke();
    }
    if (stats?.context) {
      ctx.beginPath();
      ctx.strokeStyle = alpha(stats.context.pct >= 90 ? palette.warn : color, 0.8);
      ctx.arc(
        flock.cx,
        flock.cy,
        flock.radius + 4,
        -Math.PI / 2,
        2 * Math.PI * (1 - stats.context.pct / 100) - Math.PI / 2,
      );
      ctx.stroke();
    }
    if (lane === "read" || lane === "edit") {
      const dir = flock.cx > 0 ? -1 : 1;
      const length = flock.radius + 24;
      ctx.fillStyle = palette.lane[lane];
      ctx.fillRect(flock.cx + dir * length - 3, flock.cy - 4, 6, 8);
      for (let n = 0; n < 3; n++) {
        const t = (cycle + n / 3) % 1;
        ctx.fillRect(flock.cx + dir * length * (lane === "read" ? 1 - t : t), flock.cy - 1, 2, 2);
      }
    }
    if (dense && !highlighted(flock) && !heat) continue;
    const strength =
      (palette.dark ? 0.1 : 0.06) * (isHot ? 1.8 : 1) * (flock.leaving ? 0.5 : 1) * (1 + heat);
    const throb = heat ? 1 + 0.06 * heat * Math.sin(sim.time * (3 + heat * 4)) : 1;
    glow(
      ctx,
      flock.cx,
      flock.cy,
      (flock.radius * 1.7 + 8) * (1 + heat * 0.7) * throb,
      flockColor(flock, palette),
      strength,
    );
  }

  drawHive(ctx, sim, palette, hive, live, wantsYou);

  // Foragers: one per tool call, out to the hive and back, a comet in the lane's colour.
  ctx.lineCap = "round";
  for (const forager of sim.foragers) {
    const u = (sim.time - forager.t0) / FORAGER_S;
    const head = foragerPoint(sim, forager, u);
    if (!head) continue;
    const color = palette.lane[forager.lane];
    let prev: { x: number; y: number } | undefined;
    for (let k = 10; k >= 0; k--) {
      const point = foragerPoint(sim, forager, Math.max(0, u - k * 0.01));
      if (!point) continue;
      if (prev) {
        ctx.strokeStyle = alpha(color, 0.08 + (1 - k / 10) * 0.7);
        ctx.lineWidth = 0.8 + (1 - k / 10) * 1.8;
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(point.x, point.y);
        ctx.stroke();
      }
      prev = point;
    }
    glow(ctx, head.x, head.y, 6, color, 0.3);
    ctx.fillStyle = palette.dark ? alpha(palette.text, 0.95) : color;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 2.8, 0, Math.PI * 2);
    ctx.stroke();
  }

  // The flocks: each particle a short dart along its heading with a bright head. Plain
  // blending keeps each flock its own colour over its aura (additive blending washes to white).
  for (const flock of flocks) {
    const body = flockColor(flock, palette);
    // Tinted particles keep the latest tool's colour between calls instead of flicking back to
    // the body colour on every step.
    const lane = flock.lane ? palette.lane[flock.lane] : body;
    const width = flock.key === hot ? 2.4 : 1.9;
    const segments = !dense || highlighted(flock) ? 4 : flocks.length > 32 ? 0 : 2;
    // Batch paths by colour and opacity. A flock needs a handful of strokes even
    // when dozens of particles each have four trail segments.
    const batches = new Map<string, typeof flock.particles>();
    const liveRun = isLive(flock.run);
    for (const p of flock.particles) {
      const color = p.homing ? palette.ok : p.tint && liveRun ? lane : body;
      const key = (p.sub >= 0 ? "s" : "m") + color;
      const batch = batches.get(key);
      if (batch) batch.push(p);
      else batches.set(key, [p]);
    }
    for (const [key, particles] of batches) {
      const fade = key[0] === "s" ? 0.7 : 1;
      ctx.strokeStyle = ctx.fillStyle = key.slice(1);
      if (trails)
        for (let age = segments; age > 0; age--) {
          const f = (4 - age) / 5;
          ctx.globalAlpha = (0.1 + f * 0.5) * fade;
          ctx.lineWidth = width * (0.4 + f * 0.6);
          ctx.beginPath();
          for (const { trail } of particles) {
            const k = trail.length - 2 * (age + 1);
            if (k < 0) continue;
            ctx.moveTo(trail[k]!, trail[k + 1]!);
            ctx.lineTo(trail[k + 2]!, trail[k + 3]!);
          }
          ctx.stroke();
        }
      ctx.globalAlpha = 0.95 * fade;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const p of particles) {
        const tail = p.trail;
        if (trails && tail.length >= 2) ctx.moveTo(tail[tail.length - 2]!, tail[tail.length - 1]!);
        else {
          const v = Math.hypot(p.vx, p.vy) || 1;
          const len = Math.min(4, 1.2 + v * 0.04);
          ctx.moveTo(p.x - (p.vx / v) * len, p.y - (p.vy / v) * len);
        }
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.beginPath();
      const radius = width * 0.75;
      for (const p of particles) {
        ctx.moveTo(p.x + radius, p.y);
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  drawAgeRings(ctx, dense ? flocks.filter(highlighted) : flocks, palette, now);
  drawAlertRings(ctx, sim, flocks, palette, extra.alerts);
  drawRipples(ctx, sim, palette);
  drawHiveLabel(ctx, palette, hive, live);

  // Name tags: a pill above each flock with its colour, and the hover ring.
  ctx.font = `500 11px Outfit, system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const tags: { x: number; y: number; right: number }[] = [];
  // Reserve space for the selected and hovered names before the other labels.
  const rank = (f: SwarmFlock) => (f.key === hot ? 2 : f.key === extra.pinned ? 1 : 0);
  if (hot || extra.pinned) flocks.sort((a, b) => rank(b) - rank(a));
  for (const flock of flocks) {
    if (flock.leaving || !flock.particles.length || flock.run.phase === "needs-you") continue;
    const isHot = flock.key === hot || flock.key === extra.pinned;
    if (flocks.length > 24 && !isHot && !extra.alerts?.has(flock.key)) continue;
    const color = flockColor(flock, palette);
    if (flock.key === extra.pinned) {
      ctx.strokeStyle = alpha(color, 0.95);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(flock.cx, flock.cy, flock.radius + 11, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (isHot) {
      ctx.setLineDash([3, 4]);
      ctx.lineDashOffset = -sim.time * 12;
      ctx.strokeStyle = alpha(color, 0.9);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(flock.cx, flock.cy, flock.radius + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }
    const label = clip(flock.run.tag ?? flock.run.title);
    // Dormant scouts have no name.
    if (!label) continue;
    const tw = ctx.measureText(label).width;
    const pw = tw + 22;
    const ph = 18;
    const px = Math.max(-w / 2 + 4, Math.min(w / 2 - pw - 4, flock.cx - pw / 2));
    const py = Math.max(-h / 2 + 4, flock.cy - flock.radius - ph - 8);
    // A tag never covers the hive's count; hover still names the flock.
    const nx = Math.max(px, Math.min(0, px + pw));
    const ny = Math.max(py, Math.min(0, py + ph));
    if (!isHot && Math.hypot(nx, ny) < hive * 1.1) continue;
    if (tags.some((t) => Math.abs(t.y - py) < ph + 3 && px < t.right + 4 && px + pw > t.x - 4))
      continue;
    tags.push({ x: px, y: py, right: px + pw });
    pillPath(ctx, px, py, pw, ph);
    ctx.fillStyle = alpha(palette.panel, isHot ? 0.95 : 0.78);
    ctx.fill();
    ctx.strokeStyle = alpha(color, isHot ? 0.9 : 0.4);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px + 9, py + ph / 2, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = isHot ? palette.text : alpha(palette.text, 0.82);
    ctx.fillText(label, px + 16, py + ph / 2 + 0.5);
  }

  if (filming) {
    ctx.fillStyle = palette.muted;
    ctx.font = `500 11px Outfit, system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(`Locus · ${live} live`, -w / 2 + 10, h / 2 - 8);
  }
  ctx.restore();
}
