import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { AgentSession, Automation, AutomationRun, SlackReviewActive } from "@locus/shared";
import {
  LANE_LABEL,
  buildSwarm,
  filterSwarm,
  formatElapsed,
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
  createSwarm,
  foragerPoint,
  hitFlock,
  hiveRadius,
  rangeOrbit,
  resizeSwarm,
  stepSwarm,
  syncSwarm,
  type SwarmFlock,
  type SwarmSim,
} from "@/lib/swarmSim";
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

function drawSwarm(
  ctx: CanvasRenderingContext2D,
  sim: SwarmSim,
  palette: Palette,
  hot: string | null,
  live: number,
  trails: boolean,
  /** Recording: paint the page colour (video has no transparency) and a caption. */
  filming = false,
) {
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

  // Auras: each flock sits in a soft glow of its colour.
  for (const flock of flocks) {
    if (!flock.particles.length) continue;
    const isHot = flock.key === hot;
    const strength = (palette.dark ? 0.1 : 0.06) * (isHot ? 1.8 : 1) * (flock.leaving ? 0.5 : 1);
    glow(ctx, flock.cx, flock.cy, flock.radius * 1.7 + 8, flockColor(flock, palette), strength);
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
    const lane = flock.run.lane ? palette.lane[flock.run.lane] : body;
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

  drawHiveLabel(ctx, palette, hive, live);

  // Name tags: a pill above each flock with its colour, and the hover ring.
  ctx.font = `500 11px Outfit, system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const flock of flocks) {
    if (flock.leaving || !flock.particles.length || flock.run.phase === "needs-you") continue;
    const isHot = flock.key === hot;
    const color = flockColor(flock, palette);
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
  now: number;
  onHover: (key: string | null) => void;
  onOpen?: (target: SwarmTarget) => void;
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
              <i key={bead.id} className={`swarm-bead lane-${bead.lane}`} />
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
      </span>
      <span className="swarm-roster-time">
        {live || row.phase === "needs-you"
          ? formatElapsed(row.since, props.now)
          : RANGE_NAME[row.range]}
      </span>
    </>
  );
  const shared = {
    className: `swarm-roster-row${props.hot ? " is-hot" : ""}`,
    onMouseEnter: () => props.onHover(row.key),
    onMouseLeave: () => props.onHover(null),
    onFocus: () => props.onHover(row.key),
    onBlur: () => props.onHover(null),
  };
  return (
    <li>
      {row.target && props.onOpen ? (
        <button
          type="button"
          {...shared}
          aria-label={swarmLabel(row, props.now)}
          onClick={() => props.onOpen!(row.target!)}
        >
          {content}
        </button>
      ) : (
        <div {...shared}>{content}</div>
      )}
    </li>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * Home's live swarm. Locus is the hive; every run in flight is a flock around it. Agents forage
 * close, reviews further out, jobs at the edge. A flock's behaviour is its state: tight and fast
 * while it uses tools, loose while it thinks, sweeping while it reviews, swarming the hive when it
 * needs you, scattered and still when it stalls, and flying home when it is done. Each tool call
 * sends a forager to the hive and back in the colour of the work. Subagents splinter off as small
 * satellite flocks. The roster beside it says the same in words and is the keyboard path.
 */
export function AgentSwarm(props: {
  sessions: AgentSession[];
  waitingIds: Set<string | undefined>;
  slackActive?: SlackReviewActive[];
  runs?: AutomationRun[];
  automations?: Automation[];
  onOpen?: (target: SwarmTarget) => void;
  agentWord?: string;
  /**
   * Shown beside a dormant hive when nothing has run yet: the first-run call to action. Without
   * it a quiet swarm still shows the resting hive, with a note in place of the roster.
   */
  idle?: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [hidden, setHidden] = useState(() => readSwarmHidden());
  const [filter, setFilter] = useState<SwarmFilter>("all");
  const [hot, setHot] = useState<string | null>(null);
  const [recording, setRecording] = useState<{ stop: () => void; until: number } | null>(null);
  /** "native": the browser's full screen; "overlay": the window, where that is refused. */
  const [full, setFull] = useState<"native" | "overlay" | null>(null);
  const all = useMemo(
    () =>
      buildSwarm({
        sessions: props.sessions,
        waitingIds: props.waitingIds,
        slackActive: props.slackActive,
        runs: props.runs,
        automations: props.automations,
        now,
      }),
    [props.sessions, props.waitingIds, props.slackActive, props.runs, props.automations, now],
  );
  const hasRows = all.length > 0;
  // Nothing in flight: the hive rests with a few idle bees, but the swarm stays on Home.
  const dormant = !hasRows;
  const firstRun = dormant && Boolean(props.idle);
  // The first-run call to action never hides with the swarm.
  const collapsed = hidden && !firstRun;
  useEffect(() => {
    if (!hasRows) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRows]);

  const ranges = new Set(all.map((row) => row.range));
  const shownFilter =
    filter !== "all" && !FILTERS.some((f) => f.id === filter && ranges.has(f.range!))
      ? "all"
      : filter;
  const rows = filterSwarm(all, shownFilter);
  const simRows = dormant ? DORMANT_ROWS : rows;
  const needsYou = all.filter((row) => row.phase === "needs-you").length;
  const live = all.filter(isLive).length - needsYou;

  const sectionRef = useRef<HTMLElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef(false);
  fullRef.current = Boolean(full) && !collapsed;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const simRef = useRef<SwarmSim | null>(null);
  const drawRef = useRef({ hot, live, rows: simRows, clip: false });
  drawRef.current = { hot, live, rows: simRows, clip: Boolean(recording) };

  // Keep the flocks in step with the runs.
  useEffect(() => {
    const sim = simRef.current;
    if (sim) syncSwarm(sim, simRows);
  }, [simRows]);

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
      );
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    observer?.observe(wrap);

    if (reduced) {
      // Still frames: settle, draw, and redraw now and then as runs change.
      paint(false);
      const timer = window.setInterval(() => {
        palette = readPalette(probe);
        if (simRef.current) for (let i = 0; i < 30; i++) stepSwarm(simRef.current, 1 / 30);
        paint(false);
      }, 1000);
      return () => {
        observer?.disconnect();
        window.clearInterval(timer);
        simRef.current = null;
      };
    }

    let frame = 0;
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
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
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
    const started = Date.now();
    setNow(started);
    setRecording({ stop: clip.stop, until: started + SWARM_CLIP_MS });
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
  // Leaving full screen by Esc or the browser's own controls.
  useEffect(() => {
    if (!full) return;
    if (full === "native") {
      const sync = () => {
        if (document.fullscreenElement !== sectionRef.current) setFull(null);
      };
      document.addEventListener("fullscreenchange", sync);
      return () => document.removeEventListener("fullscreenchange", sync);
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFull(null);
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

  const toggleFull = () => {
    const section = sectionRef.current;
    if (full) {
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
      setFull(null);
      return;
    }
    if (section && typeof section.requestFullscreen === "function") {
      setFull("native");
      section.requestFullscreen().catch(() => setFull("overlay"));
    } else setFull("overlay");
  };

  const toggleHidden = () => {
    setHidden((value) => {
      writeSwarmHidden(!value);
      return !value;
    });
  };
  const count = [
    live ? `${live} live` : "",
    needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const hotRow = rows.find((row) => row.key === hot);

  return (
    <section
      ref={sectionRef}
      className={`dash-panel agent-swarm${collapsed ? " is-collapsed" : ""}${dormant ? " is-dormant" : ""}${needsYou ? " has-waiting" : ""}${fullRef.current ? " is-full" : ""}`}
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
          {!collapsed && ranges.size > 1 ? (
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
          {!dormant && !collapsed && canRecordCanvas(canvasRef.current) ? (
            <button
              type="button"
              className={`btn small${recording ? " primary" : " ghost"}`}
              data-testid="swarm-record"
              title="Save a 15 second clip of the swarm to share"
              onClick={() => (recording ? recording.stop() : record())}
            >
              {recording
                ? `Stop · ${Math.max(0, Math.ceil((recording.until - now) / 1000))}s`
                : "Record 15s"}
            </button>
          ) : null}
          {collapsed ? null : (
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
      {collapsed ? null : (
        <div className="swarm-layout" id="dash-swarm-body">
          <div className="swarm-stage">
            <div className="swarm-sky" ref={wrapRef}>
              <canvas
                ref={canvasRef}
                className={hotRow?.target ? "is-pointing" : undefined}
                role="img"
                aria-label={
                  firstRun
                    ? "The Locus hive, waiting for its first run."
                    : dormant
                      ? "The Locus hive, resting. Nothing is running right now."
                      : `Live swarm: ${live} ${props.agentWord ?? "agents"} and runs working around the Locus hive${
                          needsYou ? `, ${needsYou} waiting for you` : ""
                        }. The list beside it describes each one.`
                }
                onPointerMove={(event) => setHot(pointAt(event)?.key ?? null)}
                onPointerLeave={() => setHot(null)}
                onClick={(event) => {
                  const target = pointAt(event)?.run.target;
                  if (target) props.onOpen?.(target);
                }}
              />
              <span ref={probeRef} className="swarm-probe" aria-hidden="true" />
              {hotRow ? (
                <p className="swarm-tip" role="status">
                  <strong>{hotRow.title}</strong> · {swarmStatusLine(hotRow)}
                </p>
              ) : null}
            </div>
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
            <ol className="swarm-roster" aria-label="Runs in the swarm">
              {rosterOrder(rows).map((row) => (
                <RosterRow
                  key={row.key}
                  row={row}
                  hot={hot === row.key}
                  now={now}
                  onHover={setHot}
                  onOpen={props.onOpen}
                />
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
