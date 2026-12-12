import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  resolveUsageRates,
  type AgentSession,
  type Automation,
  type AutomationRun,
  type LocusConfig,
  type SlackReviewActive,
} from "@locus/shared";
import {
  LANE_LABEL,
  buildSwarm,
  filterSwarm,
  isLive,
  readSwarmHidden,
  rosterOrder,
  swarmLabel,
  swarmStatusLine,
  writeSwarmHidden,
  type SwarmFilter,
  type SwarmKind,
  type SwarmRange,
  type SwarmRun,
  type SwarmTarget,
  type ToolLane,
} from "@/lib/agentSwarm";
import {
  FORAGER_S,
  MARK_S,
  RIPPLE_S,
  SCAR_S,
  createSwarm,
  foragerPoint,
  hitFlock,
  hiveRadius,
  linkSwarm,
  rangeOrbit,
  resizeSwarm,
  stepSwarm,
  syncSwarm,
  type SwarmFlock,
  type SwarmRippleKind,
  type SwarmSim,
} from "@/lib/swarmSim";
import { collisionLinks, swarmHistory, swarmLinks, type SwarmLink } from "@/lib/swarmMetrics";
import {
  isStalled,
  readAlertSettings,
  runAlerts,
  swarmBudget,
  writeAlertSettings,
  type SwarmAlert,
  type SwarmAlertSettings,
} from "@/lib/swarmAlerts";
import { useClock } from "@/lib/useClock";
import { SwarmStats, SwarmRunChips } from "./SwarmStats";
import { Elapsed, SwarmDetailCard, SwarmQuickActions } from "./SwarmDetail";
import { SwarmTimeline } from "./SwarmTimeline";
import { SwarmAlertsMenu, playWaitingChime } from "./SwarmAlertsMenu";
import { showErrorNotice, showNotice } from "@/lib/notice";
import {
  SWARM_CLIP_MS,
  canRecordCanvas,
  clipFileName,
  recordCanvas,
  saveClip,
  type CanvasClip,
} from "@/lib/swarmRecord";

const LANES: ToolLane[] = ["read", "search", "edit", "shell", "test", "web", "agent"];
const RANGE_NAME: Record<SwarmRange, string> = { 0: "Agents", 1: "Reviews", 2: "Jobs" };
const FILTERS: Array<{ id: SwarmFilter; label: string; range?: SwarmRange }> = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents", range: 0 },
  { id: "reviews", label: "Reviews", range: 1 },
  { id: "jobs", label: "Jobs", range: 2 },
];
const MAX_CANVAS_H = 380;

/**
 * Scouts for an empty hive: loose, nameless flocks drifting around it so first-run Home shows
 * what the swarm is before anything runs. They are never targets and never in the roster.
 */
const DORMANT_ROWS: SwarmRun[] = [0, 1, 2].map((n) => ({
  key: `dormant-${n}`,
  kind: n === 2 ? "review" : "agent",
  range: n === 2 ? 1 : 0,
  title: "",
  phase: "thinking",
  trail: [],
  subagents: 0,
  since: new Date(0).toISOString(),
  meta: [],
}));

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
function readPalette(probe: HTMLElement): Palette {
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
  for (const link of links.slice(0, 8)) {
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
type DrawExtra = {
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
  for (const hit of sim.collisions.slice(0, 6)) {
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

function drawSwarm(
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
  ctx.translate(w / 2, h / 2);
  const hive = hiveRadius(sim);
  const flocks = [...sim.flocks.values()];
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
    for (const p of flock.particles) {
      const color = p.homing ? palette.ok : p.tint && isLive(flock.run) ? lane : body;
      const fade = p.sub >= 0 ? 0.7 : 1;
      const tail = trails ? p.trail : [];
      ctx.strokeStyle = color;
      // Tapered trail: older segments fainter and thinner, ending in the particle's head.
      for (let k = 0; k + 3 < tail.length; k += 2) {
        const f = k / tail.length;
        ctx.globalAlpha = (0.1 + f * 0.5) * fade;
        ctx.lineWidth = width * (0.4 + f * 0.6);
        ctx.beginPath();
        ctx.moveTo(tail[k]!, tail[k + 1]!);
        ctx.lineTo(tail[k + 2]!, tail[k + 3]!);
        ctx.stroke();
      }
      const v = Math.hypot(p.vx, p.vy) || 1;
      const len = Math.min(4, 1.2 + v * 0.04);
      ctx.globalAlpha = 0.95 * fade;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(
        tail.length >= 2 ? tail[tail.length - 2]! : p.x - (p.vx / v) * len,
        tail.length >= 2 ? tail[tail.length - 1]! : p.y - (p.vy / v) * len,
      );
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, width * 0.75, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  drawAgeRings(ctx, flocks, palette, now);
  drawAlertRings(ctx, sim, flocks, palette, extra.alerts);
  drawRipples(ctx, sim, palette);
  drawHiveLabel(ctx, palette, hive, live);

  // Name tags: a pill above each flock with its colour, and the hover ring.
  ctx.font = `500 11px Outfit, system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const flock of flocks) {
    if (flock.leaving || !flock.particles.length || flock.run.phase === "needs-you") continue;
    const isHot = flock.key === hot || flock.key === extra.pinned;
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

function RosterRow(props: {
  row: SwarmRun;
  hot: boolean;
  pinned: boolean;
  session?: AgentSession;
  alerts: SwarmAlert[];
  onHover: (key: string | null) => void;
  onOpen?: (target: SwarmTarget) => void;
  onPin: (key: string) => void;
  onSession?: (session: AgentSession) => void;
}) {
  const { row } = props;
  const live = isLive(row);
  const content = (
    <>
      <span className={`swarm-roster-dot phase-${row.phase} kind-${row.kind}`} aria-hidden="true" />
      <span className="swarm-roster-main">
        <span className="swarm-roster-title">{row.title}</span>
        <span className="swarm-roster-meta">{swarmStatusLine(row)}</span>
        {row.trail.length || row.progress ? (
          <span className="swarm-roster-extras" aria-hidden="true">
            {row.trail.map((bead) => (
              <i
                key={bead.id}
                className={`swarm-bead lane-${bead.lane}${bead.status === "failed" ? " is-failed" : ""}${bead.status === "open" ? " is-open" : ""}`}
              />
            ))}
            {row.progress ? (
              <span className="swarm-roster-progress">
                <span
                  style={{
                    width: `${Math.round((row.progress.done / Math.max(1, row.progress.total)) * 100)}%`,
                  }}
                />
              </span>
            ) : null}
          </span>
        ) : null}
        <RowChips row={row} alerts={props.alerts} />
      </span>
      <span
        className="swarm-roster-time"
        title={row.phase === "needs-you" ? "Time waiting on you" : undefined}
      >
        {row.phase === "needs-you" ? (
          <Elapsed since={row.stats?.waitingSince ?? row.since} prefix="waiting " />
        ) : live ? (
          <Elapsed since={row.since} />
        ) : (
          RANGE_NAME[row.range]
        )}
      </span>
    </>
  );
  const shared = {
    className: `swarm-roster-row${props.hot ? " is-hot" : ""}${props.pinned ? " is-pinned" : ""}${
      props.alerts.some((a) => a.level === "danger") ? " has-alert" : ""
    }`,
    onMouseEnter: () => props.onHover(row.key),
    onMouseLeave: () => props.onHover(null),
    onFocus: () => props.onHover(row.key),
    onBlur: () => props.onHover(null),
  };
  return (
    <li className="swarm-roster-item">
      {row.target && props.onOpen ? (
        <button
          type="button"
          {...shared}
          aria-label={swarmLabel(row)}
          onClick={() => props.onOpen!(row.target!)}
        >
          {content}
        </button>
      ) : (
        <div {...shared}>{content}</div>
      )}
      <div className="swarm-roster-side">
        <button
          type="button"
          className="swarm-roster-pin"
          aria-pressed={props.pinned}
          aria-label={`Details: ${row.title}`}
          title="Show details"
          onClick={() => props.onPin(row.key)}
        >
          ⓘ
        </button>
      </div>
      <SwarmQuickActions
        row={row}
        session={props.session}
        compact
        alerting={props.alerts.length > 0}
        onSession={props.onSession}
        onOpen={props.onOpen}
        onPin={props.onPin}
      />
    </li>
  );
}

/** Chips that tick with a five-second clock, so the row only re-renders when its run changes. */
function RowChips(props: { row: SwarmRun; alerts: SwarmAlert[] }) {
  const now = useClock(5000);
  return <SwarmRunChips row={props.row} now={now} alerts={props.alerts} />;
}

/** Recording countdown, ticking on its own. */
function Countdown(props: { until: number }) {
  const now = useClock(1000);
  return <>{Math.max(0, Math.ceil((props.until - now) / 1000))}s</>;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/** How long the wall display holds each run's card. */
export const WALL_CYCLE_MS = 8000;

/**
 * Home's live swarm. Locus is the hive; every run in flight is a flock around it. Agents forage
 * close, reviews further out, jobs at the edge. A flock's behaviour is its state: tight and fast
 * while it uses tools, loose while it thinks, sweeping while it reviews, swarming the hive when it
 * needs you, scattered and still when it stalls, and flying home when it is done. Each tool call
 * sends a forager to the hive and back in the colour of the work. Subagents splinter off as small
 * satellite flocks. Runs sharing a folder fly side by side, and a red arc joins two editing the
 * same file. Finished runs leave a fading mark, and the timeline below keeps the last hour.
 *
 * Click a flock (or Tab to the sky, arrow keys, Enter) to pin its detail card; waiting runs can
 * be approved, answered or replied to there or in the roster, and live ones steered or stopped.
 * The roster beside it says the same in words and is the keyboard path to each run.
 */
export function AgentSwarm(props: {
  sessions: AgentSession[];
  waitingIds: Set<string | undefined>;
  slackActive?: SlackReviewActive[];
  runs?: AutomationRun[];
  automations?: Automation[];
  onOpen?: (target: SwarmTarget) => void;
  /** A chat changed by an action taken from the swarm (an approval or an answer). */
  onSessionUpdate?: (session: AgentSession) => void;
  agentWord?: string;
  /** Settings, for token prices. Without it the swarm shows tokens but no spend. */
  config?: LocusConfig | null;
  /**
   * Shown beside a dormant hive when nothing has run yet: the first-run call to action. Without
   * it a quiet swarm still shows the resting hive, with a note in place of the roster.
   */
  idle?: ReactNode;
}) {
  // Rows are rebuilt from data on every change, and on a five-second clock for anything timed
  // (slow calls, stalls, settling runs). Per-second labels tick on their own.
  const now = useClock(5000);
  const [hidden, setHidden] = useState(() => readSwarmHidden());
  const [filter, setFilter] = useState<SwarmFilter>("all");
  const [hot, setHot] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [recording, setRecording] = useState<{ stop: () => void; until: number } | null>(null);
  /** "native": the browser's full screen; "overlay": the window, where that is refused. */
  const [full, setFull] = useState<"native" | "overlay" | null>(null);
  /** Wall display: full screen, no controls, the detail card cycling through live runs. */
  const [wall, setWall] = useState(false);
  const [alertSettings, setAlertSettings] = useState(() => readAlertSettings());
  const providers = props.config?.providers;
  const rates = useMemo(
    () =>
      providers
        ? (session: AgentSession) =>
            resolveUsageRates(
              providers.find((provider) => provider.id === session.providerId),
              session.model,
            )
        : undefined,
    [providers],
  );
  const all = useMemo(
    () =>
      buildSwarm({
        sessions: props.sessions,
        waitingIds: props.waitingIds,
        slackActive: props.slackActive,
        runs: props.runs,
        automations: props.automations,
        now,
        rates,
      }),
    [
      props.sessions,
      props.waitingIds,
      props.slackActive,
      props.runs,
      props.automations,
      now,
      rates,
    ],
  );
  const links = useMemo(() => swarmLinks(props.sessions, all, now), [props.sessions, all, now]);
  const sessionsById = useMemo(
    () => new Map(props.sessions.map((session) => [session.id, session])),
    [props.sessions],
  );
  const sessionOf = (row: SwarmRun) =>
    row.target?.type === "session" ? sessionsById.get(row.target.id) : undefined;
  const alertsByKey = useMemo(() => {
    const out = new Map<string, SwarmAlert[]>();
    for (const row of all) {
      const list = runAlerts(row, alertSettings, now);
      if (list.length) out.set(row.key, list);
    }
    return out;
  }, [all, alertSettings, now]);
  const budget = swarmBudget(all, alertSettings);
  const stalled = all.filter((row) => isStalled(row, alertSettings, now)).length;
  const activeAlerts = alertsByKey.size + (budget?.near ? 1 : 0);
  const history = useMemo(
    () =>
      swarmHistory({
        sessions: props.sessions,
        runs: props.runs,
        automations: props.automations,
        now,
        rates,
      }),
    [props.sessions, props.runs, props.automations, now, rates],
  );
  const hasRows = all.length > 0;
  // Nothing in flight: the hive rests with a few idle bees, but the swarm stays on Home.
  const dormant = !hasRows;
  const firstRun = dormant && Boolean(props.idle);
  // The first-run call to action never hides with the swarm.
  const collapsed = hidden && !firstRun;

  const ranges = new Set(all.map((row) => row.range));
  const shownFilter =
    filter !== "all" && !FILTERS.some((f) => f.id === filter && ranges.has(f.range!))
      ? "all"
      : filter;
  const rows = filterSwarm(all, shownFilter);
  const ordered = useMemo(() => rosterOrder(rows), [rows]);
  const collisions = useMemo(() => collisionLinks(rows), [rows]);
  const simRows = dormant ? DORMANT_ROWS : rows;
  const needsYou = all.filter((row) => row.phase === "needs-you").length;
  const live = all.filter(isLive).length - needsYou;
  const alertLevels = useMemo(() => {
    const out = new Map<string, "warn" | "danger">();
    for (const [key, list] of alertsByKey) out.set(key, list[0]!.level);
    return out;
  }, [alertsByKey]);

  // The wall display cycles its card through what is in flight, waiting runs first.
  const wallTick = useClock(WALL_CYCLE_MS, wall);
  const wallRows = ordered.filter((row) => isLive(row) || row.phase === "needs-you");
  const wallRow =
    wall && wallRows.length
      ? wallRows[Math.floor(wallTick / WALL_CYCLE_MS) % wallRows.length]
      : undefined;
  const pinnedRow = wall ? wallRow : rows.find((row) => row.key === pinned);
  // A pinned run that left the swarm closes its card.
  useEffect(() => {
    if (pinned && !all.some((row) => row.key === pinned)) setPinned(null);
  }, [all, pinned]);

  // Chime when another run starts waiting on you.
  const waitedRef = useRef(needsYou);
  useEffect(() => {
    if (needsYou > waitedRef.current && alertSettings.sound) playWaitingChime();
    waitedRef.current = needsYou;
  }, [needsYou, alertSettings.sound]);

  const sectionRef = useRef<HTMLElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef(false);
  fullRef.current = Boolean(full) && !collapsed;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const simRef = useRef<SwarmSim | null>(null);
  const extra: DrawExtra = { pinned: pinnedRow?.key ?? null, alerts: alertLevels };
  const drawRef = useRef({ hot, live, rows: simRows, clip: false, links, collisions, extra });
  drawRef.current = {
    hot,
    live,
    rows: simRows,
    clip: Boolean(recording),
    links,
    collisions,
    extra,
  };

  // Keep the flocks in step with the runs.
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    syncSwarm(sim, simRows);
    linkSwarm(sim, links, collisions);
  }, [simRows, links, collisions]);

  // Canvas lifecycle: size, palette, and the animation loop.
  useEffect(() => {
    if (collapsed) return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const probe = probeRef.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !wrap || !probe || !ctx) return;
    const reduced = prefersReducedMotion();
    let palette = readPalette(probe);
    let size = { w: 0, h: 0 };
    const fit = () => {
      const w = Math.max(200, Math.round(wrap.clientWidth));
      // Full screen: the sky takes whatever height the layout gives it.
      const h = fullRef.current
        ? Math.max(200, Math.round(wrap.clientHeight))
        : Math.min(MAX_CANVAS_H, Math.round(w * 0.82));
      if (w === size.w && h === size.h) return;
      size = { w, h };
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = fullRef.current ? "" : `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!simRef.current) {
        simRef.current = createSwarm(w, h);
        syncSwarm(simRef.current, drawRef.current.rows, true);
        linkSwarm(simRef.current, drawRef.current.links, drawRef.current.collisions);
        // Let the flocks settle into shape before the first frame.
        for (let i = 0; i < 90; i++) stepSwarm(simRef.current, 1 / 30);
      } else resizeSwarm(simRef.current, w, h);
    };
    fit();
    const paint = (trails: boolean) =>
      simRef.current &&
      drawSwarm(
        ctx,
        simRef.current,
        palette,
        drawRef.current.hot,
        drawRef.current.live,
        trails,
        drawRef.current.clip,
        simRef.current.links,
        drawRef.current.extra,
      );
    const resizer = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    resizer?.observe(wrap);

    if (reduced) {
      // Still frames: settle, draw, and redraw now and then as runs change.
      paint(false);
      const timer = window.setInterval(() => {
        palette = readPalette(probe);
        if (simRef.current) for (let i = 0; i < 30; i++) stepSwarm(simRef.current, 1 / 30);
        paint(false);
      }, 1000);
      return () => {
        resizer?.disconnect();
        window.clearInterval(timer);
        simRef.current = null;
      };
    }

    // Animate only while the sky is on screen: scrolled away (or a hidden tab), the loop stops
    // and the flocks hold still until it is back.
    let frame = 0;
    let running = false;
    let last = performance.now();
    let sincePalette = 0;
    const tick = (at: number) => {
      const dt = (at - last) / 1000;
      last = at;
      sincePalette += dt;
      if (sincePalette > 2) {
        // Theme switches happen without a remount; pick up new tokens cheaply.
        palette = readPalette(probe);
        sincePalette = 0;
      }
      if (simRef.current) stepSwarm(simRef.current, dt);
      paint(true);
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      if (running) return;
      running = true;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    let onScreen = true;
    const sync = () => (onScreen && !document.hidden ? start() : stop());
    const viewer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            onScreen = entries.some((entry) => entry.isIntersecting);
            sync();
          })
        : null;
    viewer?.observe(wrap);
    document.addEventListener("visibilitychange", sync);
    start();
    return () => {
      stop();
      resizer?.disconnect();
      viewer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      // A re-show starts a fresh sky.
      simRef.current = null;
    };
  }, [collapsed]);

  // A clip outlives neither the swarm nor Home.
  useEffect(() => () => recording?.stop(), [recording]);

  const record = () => {
    const canvas = canvasRef.current;
    if (!canvas || recording) return;
    let clip: CanvasClip;
    try {
      clip = recordCanvas(canvas, SWARM_CLIP_MS);
    } catch (err) {
      showErrorNotice(err, "Could not record the swarm");
      return;
    }
    setRecording({ stop: clip.stop, until: Date.now() + SWARM_CLIP_MS });
    void clip.done
      .then((blob) => {
        if (!blob.size) throw new Error("The clip came out empty");
        saveClip(blob, clipFileName(blob.type));
        showNotice("Saved a swarm clip to your downloads");
      })
      .catch((err: unknown) => showErrorNotice(err, "Could not record the swarm"))
      .finally(() => setRecording(null));
  };

  const pointAt = (event: MouseEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    if (!sim) return undefined;
    const rect = event.currentTarget.getBoundingClientRect();
    return hitFlock(
      sim,
      event.clientX - rect.left - sim.width / 2,
      event.clientY - rect.top - sim.height / 2,
    );
  };
  const togglePin = (key: string) => setPinned((value) => (value === key ? null : key));

  /** Arrow keys walk the flocks in roster order, Enter pins one, Esc lets go. */
  const onSkyKey = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (dormant || !ordered.length) return;
    const index = ordered.findIndex((row) => row.key === hot);
    const go = (next: number) => {
      event.preventDefault();
      setHot(ordered[(next + ordered.length) % ordered.length]!.key);
    };
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        return go(index < 0 ? 0 : index + 1);
      case "ArrowLeft":
      case "ArrowUp":
        return go(index < 0 ? ordered.length - 1 : index - 1);
      case "Home":
        return go(0);
      case "End":
        return go(ordered.length - 1);
      case "Enter":
      case " ":
        if (hot) {
          event.preventDefault();
          togglePin(hot);
        }
        return;
      case "Escape":
        if (pinned || hot) {
          event.preventDefault();
          event.stopPropagation();
          if (pinned) setPinned(null);
          else setHot(null);
        }
        return;
    }
  };

  // Leaving full screen by Esc or the browser's own controls.
  useEffect(() => {
    if (!full) return;
    if (full === "native") {
      const sync = () => {
        if (document.fullscreenElement !== sectionRef.current) {
          setFull(null);
          setWall(false);
        }
      };
      document.addEventListener("fullscreenchange", sync);
      return () => document.removeEventListener("fullscreenchange", sync);
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        setFull(null);
        setWall(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);
  // Unmounting while in full screen (leaving Home) gives the screen back.
  useEffect(
    () => () => {
      if (sectionRef.current && document.fullscreenElement === sectionRef.current) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
    },
    [],
  );

  const enterFull = () => {
    const section = sectionRef.current;
    if (section && typeof section.requestFullscreen === "function") {
      setFull("native");
      section.requestFullscreen().catch(() => setFull("overlay"));
    } else setFull("overlay");
  };
  const exitFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    setFull(null);
    setWall(false);
  };
  const toggleFull = () => (full ? exitFull() : enterFull());
  const toggleWall = () => {
    if (wall) {
      exitFull();
      return;
    }
    setWall(true);
    if (!full) enterFull();
  };

  const toggleHidden = () => {
    setHidden((value) => {
      writeSwarmHidden(!value);
      return !value;
    });
  };
  const changeAlerts = (next: SwarmAlertSettings) => {
    setAlertSettings(next);
    writeAlertSettings(next);
  };
  const count = [
    live ? `${live} live` : "",
    needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const hotRow = rows.find((row) => row.key === hot);
  const showWall = wall && fullRef.current;

  return (
    <section
      ref={sectionRef}
      className={`dash-panel agent-swarm${collapsed ? " is-collapsed" : ""}${dormant ? " is-dormant" : ""}${needsYou ? " has-waiting" : ""}${fullRef.current ? " is-full" : ""}${showWall ? " is-wall" : ""}`}
      data-testid="dash-swarm"
      id="dash-swarm"
      aria-labelledby="dash-swarm-title"
    >
      <header className="dash-panel-head">
        <h3 id="dash-swarm-title">
          {firstRun ? "Your hive is quiet" : "Live swarm"}
          {count ? <span className="dash-panel-count">{count}</span> : null}
        </h3>
        <div className="swarm-head-actions">
          {!collapsed && !showWall && ranges.size > 1 ? (
            <div className="swarm-filters" role="group" aria-label="Show in the swarm">
              {FILTERS.filter((f) => f.id === "all" || ranges.has(f.range!)).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="swarm-filter"
                  aria-pressed={shownFilter === f.id}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          ) : null}
          {!collapsed && !showWall && !firstRun ? (
            <SwarmAlertsMenu
              settings={alertSettings}
              onChange={changeAlerts}
              active={activeAlerts}
            />
          ) : null}
          {!dormant && !collapsed && !showWall && canRecordCanvas(canvasRef.current) ? (
            <button
              type="button"
              className={`btn small${recording ? " primary" : " ghost"}`}
              data-testid="swarm-record"
              title="Save a 15 second clip of the swarm to share"
              onClick={() => (recording ? recording.stop() : record())}
            >
              {recording ? (
                <>
                  Stop · <Countdown until={recording.until} />
                </>
              ) : (
                "Record 15s"
              )}
            </button>
          ) : null}
          {collapsed || dormant ? null : (
            <button
              type="button"
              className="btn small ghost"
              data-testid="swarm-wall"
              aria-pressed={showWall}
              title={
                showWall
                  ? "Leave the wall display (Esc)"
                  : "Full screen with large type and no controls, cycling through the runs in flight. For a second screen."
              }
              onClick={toggleWall}
            >
              {showWall ? "Exit wall display" : "Wall display"}
            </button>
          )}
          {collapsed || showWall ? null : (
            <button
              type="button"
              className="btn small ghost"
              data-testid="swarm-fullscreen"
              aria-pressed={Boolean(full)}
              title={full ? "Exit full screen (Esc)" : "Show the swarm full screen"}
              onClick={toggleFull}
            >
              {full ? "Exit full screen" : "Full screen"}
            </button>
          )}
          {firstRun || full ? null : (
            <button
              type="button"
              className="btn small ghost"
              aria-expanded={!hidden}
              aria-controls="dash-swarm-body"
              onClick={toggleHidden}
            >
              {hidden ? "Show" : "Hide"}
            </button>
          )}
        </div>
      </header>
      {fullRef.current && needsYou ? (
        <p className="swarm-banner" role="status" data-testid="swarm-banner">
          {needsYou === 1 ? "1 run needs you" : `${needsYou} runs need you`}
        </p>
      ) : null}
      {collapsed ? null : (
        <SwarmStats
          rows={all}
          sessions={props.sessions}
          runs={props.runs}
          now={now}
          dormant={dormant}
          budget={budget}
          stalled={stalled}
        />
      )}
      {collapsed ? null : (
        <div className="swarm-layout" id="dash-swarm-body">
          <div className="swarm-stage">
            <div className="swarm-sky" ref={wrapRef}>
              <canvas
                ref={canvasRef}
                className={hotRow ? "is-pointing" : undefined}
                role="application"
                aria-roledescription="swarm"
                tabIndex={dormant ? -1 : 0}
                aria-label={
                  firstRun
                    ? "The Locus hive, waiting for its first run."
                    : dormant
                      ? "The Locus hive, resting. Nothing is running right now."
                      : `Live swarm: ${live} ${props.agentWord ?? "agents"} and runs working around the Locus hive${
                          needsYou ? `, ${needsYou} waiting for you` : ""
                        }. Arrow keys move between them, Enter shows details. The list beside it describes each one.`
                }
                onKeyDown={onSkyKey}
                onBlur={() => setHot(null)}
                onPointerMove={(event) => setHot(pointAt(event)?.key ?? null)}
                onPointerLeave={() => setHot(null)}
                onClick={(event) => {
                  const flock = pointAt(event);
                  if (flock && flock.run.title) togglePin(flock.key);
                  else setPinned(null);
                }}
                onDoubleClick={(event) => {
                  const target = pointAt(event)?.run.target;
                  if (target) props.onOpen?.(target);
                }}
              />
              <span ref={probeRef} className="swarm-probe" aria-hidden="true" />
              {hotRow ? (
                <p className="swarm-tip" role="status">
                  <strong>{hotRow.title}</strong> · {swarmStatusLine(hotRow)}
                  {alertsByKey.get(hotRow.key)?.[0]
                    ? ` · ${alertsByKey.get(hotRow.key)![0]!.text}`
                    : ""}
                </p>
              ) : null}
            </div>
            {showWall ? null : (
              <SwarmTimeline
                entries={history}
                sessions={props.sessions}
                now={now}
                onOpen={props.onOpen}
              />
            )}
            <ul className="swarm-legend" aria-label="Forager colours">
              {LANES.map((lane) => (
                <li key={lane}>
                  <i className={`swarm-bead lane-${lane}`} aria-hidden="true" />
                  {LANE_LABEL[lane]}
                </li>
              ))}
            </ul>
          </div>
          {firstRun ? (
            <div className="swarm-idle" data-testid="swarm-idle">
              {props.idle}
            </div>
          ) : dormant ? (
            <div className="swarm-idle swarm-quiet" data-testid="swarm-quiet">
              <p>Nothing in flight. Agents, reviews and jobs show up here as soon as they start.</p>
            </div>
          ) : (
            <div className="swarm-side">
              {pinnedRow ? (
                <SwarmDetailCard
                  key={pinnedRow.key}
                  row={pinnedRow}
                  session={sessionOf(pinnedRow)}
                  alerts={alertsByKey.get(pinnedRow.key) ?? []}
                  passive={showWall}
                  onClose={() => setPinned(null)}
                  onOpen={props.onOpen}
                  onSession={props.onSessionUpdate}
                />
              ) : null}
              {showWall ? null : (
                <ol className="swarm-roster" aria-label="Runs in the swarm">
                  {ordered.map((row) => (
                    <RosterRow
                      key={row.key}
                      row={row}
                      hot={hot === row.key}
                      pinned={pinned === row.key}
                      session={sessionOf(row)}
                      alerts={alertsByKey.get(row.key) ?? []}
                      onHover={setHot}
                      onOpen={props.onOpen}
                      onPin={togglePin}
                      onSession={props.onSessionUpdate}
                    />
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
