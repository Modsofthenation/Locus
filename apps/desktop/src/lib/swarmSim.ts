import type { SwarmPhase, SwarmRange, SwarmRun, ToolLane } from "./agentSwarm";
import type { SwarmCollisionLink, SwarmLink } from "./swarmMetrics";

/**
 * Flocking for the Home live swarm. Locus is the hive at the centre. Each run is a flock of
 * tiny particles that mills around its own anchor, the anchor foraging at a distance from the
 * hive that depends on the kind of run. Behaviour follows the run's phase: a busy flock is
 * tight and fast, a thinking one loose and slow, a flock that needs you leaves its anchor and
 * swarms the hive, a stalled one scatters and drifts, and a finished one flies home and is
 * absorbed. Every new tool call sends one forager from the flock to the hive and back.
 *
 * Units are CSS pixels; the centre of the canvas is the hive. No DOM here.
 */

export type SwarmParticle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Preferred distance from the anchor, as a fraction of the phase spread. */
  orbit: number;
  /** -1 for the main flock, else which subagent splinter this particle flies with. */
  sub: number;
  /** Takes the colour of the open tool call's lane instead of the flock's body colour. */
  tint: boolean;
  /** Flying home to be absorbed. */
  homing: boolean;
  /** Last few positions, oldest first, for the short trail behind the dart. */
  trail: number[];
};

export type SwarmFlock = {
  key: string;
  run: SwarmRun;
  particles: SwarmParticle[];
  /** Base angle of the flock's slot around the hive, radians. */
  slot: number;
  /** Anchor the particles mill around this frame. */
  ax: number;
  ay: number;
  /** Centroid and spread of the particles, for labels and hit tests. */
  cx: number;
  cy: number;
  radius: number;
  /** +1 or -1: which way this flock mills. */
  spin: number;
  /** Tool calls already turned into foragers. */
  seen: Set<string>;
  /** Left the list: absorb, then delete. */
  leaving: boolean;
  /** Tool calls already seen finish, so each finish ripples once. */
  settled: Set<string>;
  /** Tasks done, pull request number and compaction last seen, to celebrate changes. */
  tasksDone: number;
  pull?: number;
  compactedAt?: string;
  /** Lane of the latest tool call, so tinted particles keep it between calls. */
  lane?: ToolLane;
  /**
   * Sim time a busy flock may shed particles it no longer needs. Busy phases swap on every tool
   * call; holding the surplus a while keeps the flock from flinging particles home each step.
   */
  shrinkAt?: number;
};

/**
 * A one-off effect at a flock: a test passing or failing, a tool call failing, a task done,
 * a pull request opened, or the context compacting.
 */
export type SwarmRippleKind = "test-ok" | "test-fail" | "fail" | "task" | "pull" | "compact";

export type SwarmRipple = {
  flock: string;
  kind: SwarmRippleKind;
  t0: number;
  x: number;
  y: number;
};

/** Where a forager came home to, kept a while so busy paths glow brighter. */
export type SwarmScar = { x: number; y: number; lane: ToolLane; side: number; t0: number };

export type SwarmForager = {
  flock: string;
  lane: ToolLane;
  /** Sim time it set out. */
  t0: number;
  side: number;
};

/**
 * Where a finished run's flock last was: a faint hex that fades over the hour, so the sky keeps
 * a memory of what ran there.
 */
export type SwarmMark = { key: string; x: number; y: number; ok: boolean; t0: number };

export type SwarmSim = {
  width: number;
  height: number;
  time: number;
  flocks: Map<string, SwarmFlock>;
  foragers: SwarmForager[];
  /** 0–1 glow on the hive, set when a particle or forager arrives. */
  pulse: number;
  /** Lane of the latest forager to reach the hive, for the pulse colour. */
  pulseLane?: ToolLane;
  ripples: SwarmRipple[];
  scars: SwarmScar[];
  links: SwarmLink[];
  /** Pairs of flocks editing the same file in the same folder. */
  collisions: SwarmCollisionLink[];
  marks: SwarmMark[];
  rand: () => number;
};

export const RIPPLE_S: Record<SwarmRippleKind, number> = {
  "test-ok": 1.6,
  "test-fail": 1.8,
  fail: 1.1,
  task: 1.4,
  pull: 2.6,
  compact: 1.6,
};
/** Heat trails fade over this long. */
export const SCAR_S = 24;
const SCAR_MAX = 90;
const RIPPLE_MAX = 30;

export type PhaseBehaviour = {
  /** Particles in the main flock. */
  count: number;
  /** Cruising speed, px/s at a 150px hive radius. */
  speed: number;
  /** Tangential push: how hard the flock mills around its anchor. */
  swirl: number;
  /** Size of the flock, as a fraction of the half-size of the canvas. */
  spread: number;
  /** Random buzz. */
  jitter: number;
};

export const PHASE_BEHAVIOUR: Record<SwarmPhase, PhaseBehaviour> = {
  booting: { count: 14, speed: 70, swirl: 0.7, spread: 0.1, jitter: 0.6 },
  thinking: { count: 22, speed: 42, swirl: 0.8, spread: 0.12, jitter: 0.35 },
  tool: { count: 30, speed: 82, swirl: 1.4, spread: 0.085, jitter: 0.55 },
  testing: { count: 32, speed: 96, swirl: 1.9, spread: 0.075, jitter: 0.7 },
  reviewing: { count: 24, speed: 58, swirl: 0.75, spread: 0.12, jitter: 0.3 },
  "needs-you": { count: 22, speed: 112, swirl: 2.3, spread: 0.24, jitter: 1.5 },
  queued: { count: 6, speed: 18, swirl: 0.4, spread: 0.05, jitter: 0.2 },
  error: { count: 12, speed: 12, swirl: 0.08, spread: 0.17, jitter: 0.12 },
  done: { count: 0, speed: 130, swirl: 0.3, spread: 0, jitter: 0.2 },
};

/** Distance of each range from the hive, as a fraction of the half-size of the canvas. */
export const RANGE_DISTANCE: Record<SwarmRange, number> = { 0: 0.54, 1: 0.8, 2: 0.95 };
const RANGE_OFFSET: Record<SwarmRange, number> = { 0: -Math.PI / 2, 1: -0.4, 2: 0.5 };
/** Radians per second each range's anchors drift around the hive. */
const RANGE_DRIFT: Record<SwarmRange, number> = { 0: 0.05, 1: 0.034, 2: 0.022 };
export const FORAGER_S = 1.8;
const FORAGER_MAX = 40;
const SUBAGENT_PARTICLES = 6;
/** How long a busy flock keeps particles it no longer needs, in case the next step wants them. */
export const SHRINK_HOLD_S = 6;
/** Phases an agent flips between from step to step. */
const BUSY: ReadonlySet<SwarmPhase> = new Set([
  "booting",
  "thinking",
  "tool",
  "testing",
  "reviewing",
]);
const SUBAGENT_MAX = 4;
/** How long a finished run's mark stays on the sky, in sim seconds, and how many are kept. */
export const MARK_S = 60 * 60;
const MARK_MAX = 24;
/** Gap between neighbouring flocks that share a folder, as a fraction of a normal gap. */
const SHARED_GAP = 0.45;

export function hiveRadius(sim: Pick<SwarmSim, "width" | "height">): number {
  return Math.max(14, halfSize(sim) * 0.13);
}

function halfSize(sim: Pick<SwarmSim, "width" | "height">): number {
  return Math.max(60, Math.min(sim.width, sim.height) / 2);
}

/** Small seeded PRNG so tests and reduced-motion frames are repeatable. */
export function seededRandom(seed = 7): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 100_000) / 100_000;
  };
}

export function createSwarm(width: number, height: number, rand = seededRandom()): SwarmSim {
  return {
    width,
    height,
    time: 0,
    flocks: new Map(),
    foragers: [],
    pulse: 0,
    ripples: [],
    scars: [],
    links: [],
    collisions: [],
    marks: [],
    rand,
  };
}

export function resizeSwarm(sim: SwarmSim, width: number, height: number): void {
  const sx = width / Math.max(1, sim.width);
  const sy = height / Math.max(1, sim.height);
  for (const flock of sim.flocks.values()) {
    for (const p of flock.particles) {
      p.x *= sx;
      p.y *= sy;
      p.trail = [];
    }
  }
  for (const scar of sim.scars) {
    scar.x *= sx;
    scar.y *= sy;
  }
  for (const ripple of sim.ripples) {
    ripple.x *= sx;
    ripple.y *= sy;
  }
  for (const mark of sim.marks) {
    mark.x *= sx;
    mark.y *= sy;
  }
  sim.width = width;
  sim.height = height;
}

function behaviour(flock: SwarmFlock): PhaseBehaviour {
  return PHASE_BEHAVIOUR[flock.leaving ? "done" : flock.run.phase];
}

/** The ellipse a range's anchors travel on, hive-centred. Drawn as the range's orbit ring. */
export function rangeOrbit(
  sim: Pick<SwarmSim, "width" | "height">,
  range: SwarmRange,
  reachScale = 1,
): { rx: number; ry: number } {
  const reach = RANGE_DISTANCE[range] * reachScale;
  // Ranges are ellipses that fill the canvas, so a wide panel is not one clump in the middle.
  return {
    rx: Math.max(halfSize(sim), sim.width / 2 - 34) * reach,
    ry: Math.max(40, sim.height / 2 - 30) * reach,
  };
}

function anchorFor(sim: SwarmSim, flock: SwarmFlock): { x: number; y: number } {
  const phase = flock.leaving ? "done" : flock.run.phase;
  // Needing you or finished: the flock comes home to the hive.
  if (phase === "needs-you" || phase === "done") return { x: 0, y: 0 };
  const range = flock.run.range;
  const { rx, ry } = rangeOrbit(
    sim,
    range,
    phase === "queued" ? 0.55 : phase === "error" ? 1.04 : 1,
  );
  let angle = flock.slot + sim.time * RANGE_DRIFT[range];
  // Reviewers sweep back and forth across their patch, like a scan.
  if (phase === "reviewing") angle += 0.32 * Math.sin(sim.time * 0.7 + flock.slot * 3);
  return { x: rx * Math.cos(angle), y: ry * Math.sin(angle) };
}

function spawn(
  sim: SwarmSim,
  flock: SwarmFlock,
  sub: number,
  at: { x: number; y: number },
  scatter: number,
): SwarmParticle {
  const angle = sim.rand() * Math.PI * 2;
  const r = sim.rand() * scatter;
  return {
    x: at.x + r * Math.cos(angle),
    y: at.y + r * Math.sin(angle),
    vx: (sim.rand() - 0.5) * 30,
    vy: (sim.rand() - 0.5) * 30,
    orbit: sub >= 0 ? 0.25 + sim.rand() * 0.35 : 0.35 + sim.rand() * 0.65,
    sub,
    tint: sim.rand() < 0.35,
    homing: false,
    trail: [],
  };
}

/**
 * Match the flocks to the runs: new runs get a flock, changed runs keep theirs (and adjust its
 * size), runs that left fly home. `initial` places new particles at their anchor, not the hive,
 * so the first frame is not one clump.
 */
export function syncSwarm(sim: SwarmSim, runs: SwarmRun[], initial = false): void {
  const keys = new Set(runs.map((run) => run.key));
  const perRange = new Map<SwarmRange, SwarmRun[]>();
  for (const run of runs) {
    const group = perRange.get(run.range);
    if (group) group.push(run);
    else perRange.set(run.range, [run]);
  }
  for (const [range, unsorted] of perRange) {
    const rows = groupByWorkspace(unsorted);
    const slots = slotAngles(rows);
    rows.forEach((run, index) => {
      const slot = RANGE_OFFSET[range] + slots[index]!;
      let flock = sim.flocks.get(run.key);
      if (!flock) {
        flock = {
          key: run.key,
          run,
          particles: [],
          slot,
          ax: 0,
          ay: 0,
          cx: 0,
          cy: 0,
          radius: 0,
          spin: sim.rand() < 0.5 ? -1 : 1,
          seen: new Set(run.trail.map((bead) => bead.id)),
          leaving: false,
          settled: new Set(
            run.trail.filter((bead) => bead.status && bead.status !== "open").map((b) => b.id),
          ),
          tasksDone: run.progress?.done ?? 0,
          pull: run.stats?.pull?.number,
          compactedAt: run.stats?.compactedAt,
          lane: run.lane,
        };
        sim.flocks.set(run.key, flock);
        const anchor = anchorFor(sim, flock);
        flock.ax = anchor.x;
        flock.ay = anchor.y;
      } else {
        for (const bead of run.trail) {
          if (flock.seen.has(bead.id)) continue;
          flock.seen.add(bead.id);
          if (run.phase === "done") continue;
          sim.foragers.push({
            flock: run.key,
            lane: bead.lane,
            t0: sim.time,
            side: sim.rand() < 0.5 ? -1 : 1,
          });
        }
        if (sim.foragers.length > FORAGER_MAX)
          sim.foragers.splice(0, sim.foragers.length - FORAGER_MAX);
        noteMilestones(sim, flock, run);
        if (!ended(flock.run) && ended(run)) leaveMark(sim, flock, run.phase === "done");
        flock.run = run;
        if (run.lane) flock.lane = run.lane;
        flock.slot = slot;
        flock.leaving = false;
      }
      // Budget against the complete incoming roster, including the first flock.
      fillFlock(sim, flock, initial, runs.length);
    });
  }
  for (const flock of sim.flocks.values()) {
    if (!keys.has(flock.key)) {
      flock.leaving = true;
      for (const p of flock.particles) p.homing = true;
    }
  }
}

function ended(run: SwarmRun): boolean {
  return run.phase === "done" || run.phase === "error";
}

/** A run that just finished marks the spot where it worked, before it flies home. */
function leaveMark(sim: SwarmSim, flock: SwarmFlock, ok: boolean): void {
  if (!flock.run.title || !flock.particles.length) return;
  sim.marks = sim.marks.filter((mark) => mark.key !== flock.key);
  sim.marks.push({ key: flock.key, x: flock.cx, y: flock.cy, ok, t0: sim.time });
  if (sim.marks.length > MARK_MAX) sim.marks.splice(0, sim.marks.length - MARK_MAX);
}

/**
 * Runs in the same host folder sit next to each other on their range, so work that can collide
 * is visibly close. Groups keep the order of their first run; runs keep their order in a group.
 */
export function groupByWorkspace(rows: SwarmRun[]): SwarmRun[] {
  const groups = new Map<string, SwarmRun[]>();
  for (const run of rows) {
    const id = run.workspace ? `w:${run.workspace}` : `k:${run.key}`;
    groups.set(id, [...(groups.get(id) ?? []), run]);
  }
  return [...groups.values()].flat();
}

/** Angle of each slot from the range's start: even gaps, closer between folder-mates. */
export function slotAngles(rows: SwarmRun[]): number[] {
  if (!rows.length) return [];
  const gaps = rows.map((run, index) => {
    const next = rows[(index + 1) % rows.length]!;
    return rows.length > 1 && run.workspace && run.workspace === next.workspace ? SHARED_GAP : 1;
  });
  const total = gaps.reduce((a, b) => a + b, 0);
  let at = 0;
  return gaps.map((gap) => {
    const angle = (at / total) * Math.PI * 2;
    at += gap;
    return angle;
  });
}

function ripple(sim: SwarmSim, flock: SwarmFlock, kind: SwarmRippleKind): void {
  sim.ripples.push({ flock: flock.key, kind, t0: sim.time, x: flock.cx, y: flock.cy });
  if (sim.ripples.length > RIPPLE_MAX) sim.ripples.splice(0, sim.ripples.length - RIPPLE_MAX);
}

/** Ripple once for each thing that changed since the last sync. */
function noteMilestones(sim: SwarmSim, flock: SwarmFlock, run: SwarmRun): void {
  for (const bead of run.trail) {
    if (!bead.status || bead.status === "open" || flock.settled.has(bead.id)) continue;
    flock.settled.add(bead.id);
    if (bead.lane === "test") ripple(sim, flock, bead.status === "ok" ? "test-ok" : "test-fail");
    else if (bead.status === "failed") ripple(sim, flock, "fail");
  }
  const done = run.progress?.done ?? 0;
  if (done > flock.tasksDone) ripple(sim, flock, "task");
  flock.tasksDone = done;
  const pull = run.stats?.pull?.number;
  if (pull != null && pull !== flock.pull) ripple(sim, flock, "pull");
  flock.pull = pull;
  const compacted = run.stats?.compactedAt;
  if (compacted && compacted !== flock.compactedAt) ripple(sim, flock, "compact");
  flock.compactedAt = compacted;
}

/** Links between flocks: work passing between teammates. Links to flocks not here are dropped. */
export function linkSwarm(
  sim: SwarmSim,
  links: SwarmLink[],
  collisions: SwarmCollisionLink[] = [],
): void {
  sim.links = links.filter((link) => sim.flocks.has(link.from) && sim.flocks.has(link.to));
  sim.collisions = collisions.filter((c) => sim.flocks.has(c.from) && sim.flocks.has(c.to));
}

function fillFlock(
  sim: SwarmSim,
  flock: SwarmFlock,
  initial: boolean,
  count = sim.flocks.size,
): void {
  const behave = behaviour(flock);
  const spread = behave.spread * halfSize(sim);
  const subs = Math.min(SUBAGENT_MAX, flock.run.subagents);
  const scale = Math.min(1, 24 / Math.max(1, count));
  const want = new Map<number, number>([[-1, Math.ceil(behave.count * scale)]]);
  for (let sub = 0; sub < subs; sub++)
    want.set(sub, behave.count ? Math.ceil(SUBAGENT_PARTICLES * scale) : 0);
  const have = new Map<number, SwarmParticle[]>();
  for (const p of flock.particles) {
    if (p.homing) continue;
    const bucket = have.get(p.sub);
    if (bucket) bucket.push(p);
    else have.set(p.sub, [p]);
  }
  // A busy flock stepping to a phase that wants fewer particles keeps them a while: the next
  // step usually wants them back, and shedding sends a stream of particles to the hive and back.
  const main = have.get(-1)?.length ?? 0;
  const busy = !flock.leaving && BUSY.has(flock.run.phase);
  if (busy && behave.count < main) {
    flock.shrinkAt ??= sim.time + SHRINK_HOLD_S;
    if (sim.time < flock.shrinkAt) want.set(-1, main);
    else flock.shrinkAt = undefined;
  } else flock.shrinkAt = undefined;
  // A flock already out foraging grows where it is (a new splinter breaks off the main flock).
  // Only a new flock flies out of the hive.
  const centre = (rows: SwarmParticle[] | undefined) =>
    rows?.length
      ? {
          x: rows.reduce((sum, p) => sum + p.x, 0) / rows.length,
          y: rows.reduce((sum, p) => sum + p.y, 0) / rows.length,
        }
      : undefined;
  const mainCentre = centre(have.get(-1));
  // Splinters of subagents that finished fly home.
  for (const [sub, rows] of have) {
    if (!want.has(sub)) for (const p of rows) p.homing = true;
  }
  for (const [sub, count] of want) {
    const rows = have.get(sub) ?? [];
    for (let index = count; index < rows.length; index++) rows[index]!.homing = true;
    const home = centre(rows) ?? mainCentre;
    for (let index = rows.length; index < count; index++) {
      const from = initial ? { x: flock.ax, y: flock.ay } : (home ?? { x: 0, y: 0 });
      const scatter = initial ? spread : home ? spread * 0.5 : hiveRadius(sim) * 0.5;
      flock.particles.push(spawn(sim, flock, sub, from, scatter));
    }
  }
}

/** Where a forager is, `u` 0→1 over its round trip; undefined once it is home. */
export function foragerPoint(
  sim: SwarmSim,
  forager: SwarmForager,
  u: number,
): { x: number; y: number } | undefined {
  const flock = sim.flocks.get(forager.flock);
  if (!flock || u < 0 || u > 1) return undefined;
  const out = u < 0.5;
  const s = out ? u * 2 : (u - 0.5) * 2;
  const from = out ? { x: flock.cx, y: flock.cy } : { x: 0, y: 0 };
  const to = out ? { x: 0, y: 0 } : { x: flock.cx, y: flock.cy };
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const bend = 0.28 * forager.side * (out ? 1 : -1);
  const qx = mx - dy * bend;
  const qy = my + dx * bend;
  const a = (1 - s) * (1 - s);
  const b = 2 * (1 - s) * s;
  const c = s * s;
  return { x: a * from.x + b * qx + c * to.x, y: a * from.y + b * qy + c * to.y };
}

/** Advance the swarm by `dt` seconds. */
export function stepSwarm(sim: SwarmSim, dtRaw: number): void {
  const dt = Math.min(0.05, Math.max(0, dtRaw));
  sim.time += dt;
  sim.pulse = Math.max(0, sim.pulse - dt * 1.6);
  const scale = halfSize(sim) / 150;
  const hive = hiveRadius(sim);
  for (const flock of [...sim.flocks.values()]) {
    // A held surplus is shed once the flock has stayed in the leaner phase.
    if (flock.shrinkAt != null && sim.time >= flock.shrinkAt) fillFlock(sim, flock, false);
    const behave = behaviour(flock);
    const anchor = anchorFor(sim, flock);
    flock.ax = anchor.x;
    flock.ay = anchor.y;
    const spread = Math.max(behave.spread * halfSize(sim), 2);
    const subR = 0.17 * halfSize(sim);
    const speed = behave.speed * scale;
    const parts = flock.particles;
    for (let index = 0; index < parts.length; index++) {
      const p = parts[index]!;
      let tx = anchor.x;
      let ty = anchor.y;
      let want = p.orbit * spread;
      let swirl = behave.swirl;
      if (p.homing) {
        tx = 0;
        ty = 0;
        want = 0;
        swirl = 0.2;
      } else if (p.sub >= 0) {
        const subs = Math.max(1, Math.min(SUBAGENT_MAX, flock.run.subagents));
        const angle = sim.time * 1.1 * flock.spin + (p.sub * Math.PI * 2) / subs;
        tx += subR * Math.cos(angle);
        ty += subR * Math.sin(angle);
        want = p.orbit * spread * 0.35;
        swirl *= 1.4;
      } else if (flock.run.phase === "needs-you") {
        // Mill around the hive just outside its wall.
        want = hive * 1.25 + p.orbit * spread * 0.6;
      }
      const dx = tx - p.x;
      const dy = ty - p.y;
      const d = Math.hypot(dx, dy) || 0.001;
      const ux = dx / d;
      const uy = dy / d;
      // Steering: aim for a velocity (mill around the anchor at the wanted distance, plus buzz)
      // and turn toward it, so flocks keep their size whatever their speed.
      const radial = Math.max(-1, Math.min(1, (d - want) / Math.max(6, want))) * speed * 1.4;
      const tangent = speed * swirl * 0.5 * flock.spin;
      let wx = ux * radial - uy * tangent;
      let wy = uy * radial + ux * tangent;
      if (p.homing) {
        wx = ux * PHASE_BEHAVIOUR.done.speed * scale;
        wy = uy * PHASE_BEHAVIOUR.done.speed * scale;
      }
      wx += (sim.rand() - 0.5) * 2 * behave.jitter * speed;
      wy += (sim.rand() - 0.5) * 2 * behave.jitter * speed;
      // Separation from a few neighbours, so the flock reads as individuals.
      for (let other = index + 1; other < Math.min(parts.length, index + 6); other++) {
        const q = parts[other]!;
        const sx = p.x - q.x;
        const sy = p.y - q.y;
        const sd = sx * sx + sy * sy;
        if (sd > 0 && sd < 25) {
          const push = (25 - sd) * 0.8;
          wx += sx * push;
          wy += sy * push;
          q.vx -= sx * push * dt;
          q.vy -= sy * push * dt;
        }
      }
      const steer = Math.min(1, (p.homing ? 4 : 7) * dt);
      p.vx += (wx - p.vx) * steer;
      p.vy += (wy - p.vy) * steer;
      if (p.trail.length === 10) {
        for (let j = 0; j < 8; j++) p.trail[j] = p.trail[j + 2]!;
        p.trail[8] = p.x;
        p.trail[9] = p.y;
      } else p.trail.push(p.x, p.y);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    // Homing particles that reach the hive are absorbed into it.
    // Compact in place and measure the main flock without allocating or sorting distances.
    let kept = 0,
      main = 0,
      x = 0,
      y = 0;
    for (const p of parts) {
      if (p.homing && Math.hypot(p.x, p.y) < hive * 0.7) continue;
      parts[kept++] = p;
      if (!p.homing && p.sub < 0) {
        main++;
        x += p.x;
        y += p.y;
      }
    }
    if (kept < parts.length) sim.pulse = Math.min(1, sim.pulse + 0.15);
    parts.length = kept;
    if (kept) {
      if (!main)
        for (const p of parts) {
          x += p.x;
          y += p.y;
        }
      flock.cx = x / (main || kept);
      flock.cy = y / (main || kept);
      let radius2 = 100;
      for (const p of parts) {
        if (main && (p.homing || p.sub >= 0)) continue;
        const dx = p.x - flock.cx,
          dy = p.y - flock.cy;
        radius2 = Math.max(radius2, dx * dx + dy * dy);
      }
      flock.radius = Math.sqrt(radius2);
    } else {
      flock.cx = anchor.x;
      flock.cy = anchor.y;
      flock.radius = 10;
    }
    if ((flock.leaving || flock.run.phase === "done") && !flock.particles.length) {
      if (flock.leaving) sim.flocks.delete(flock.key);
    }
  }
  sim.foragers = sim.foragers.filter((forager) => {
    const u = (sim.time - forager.t0) / FORAGER_S;
    if (u >= 0.5 && u - dt / FORAGER_S < 0.5) {
      sim.pulse = 1;
      sim.pulseLane = forager.lane;
    }
    const flock = sim.flocks.get(forager.flock);
    if (u > 1 && flock) {
      // Home again: leave a fading heat trail along the path it flew.
      sim.scars.push({
        x: flock.cx,
        y: flock.cy,
        lane: forager.lane,
        side: forager.side,
        t0: sim.time,
      });
    }
    return u <= 1 && Boolean(flock);
  });
  if (sim.scars.length > SCAR_MAX) sim.scars.splice(0, sim.scars.length - SCAR_MAX);
  sim.scars = sim.scars.filter((scar) => sim.time - scar.t0 < SCAR_S);
  sim.ripples = sim.ripples.filter((r) => sim.time - r.t0 < RIPPLE_S[r.kind]);
  if (sim.marks.length && sim.time - sim.marks[0]!.t0 >= MARK_S) {
    sim.marks = sim.marks.filter((mark) => sim.time - mark.t0 < MARK_S);
  }
  for (const r of sim.ripples) {
    // Ripples ride along with their flock while it is still here.
    const flock = sim.flocks.get(r.flock);
    if (flock && !flock.leaving) {
      r.x = flock.cx;
      r.y = flock.cy;
    }
  }
}

/** The flock under a point (hive-centred coordinates), if any. */
export function hitFlock(sim: SwarmSim, x: number, y: number): SwarmFlock | undefined {
  let best: SwarmFlock | undefined;
  let bestD = Infinity;
  for (const flock of sim.flocks.values()) {
    if (flock.leaving) continue;
    const d = Math.hypot(x - flock.cx, y - flock.cy);
    if (d < Math.max(18, flock.radius + 8) && d < bestD) {
      best = flock;
      bestD = d;
    }
  }
  return best;
}

/** Retain the fractional frame budget on faster displays. After a stall, resume
 * from the current frame without trying to paint every missed frame. */
export function nextSwarmFrame(deadline: number, now: number, fps: number) {
  const interval = 1000 / fps;
  return Math.max(deadline + interval, now + interval * 0.5);
}
