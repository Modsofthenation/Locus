import type { SwarmPhase, SwarmRange, SwarmRun, ToolLane } from "./agentSwarm";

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
};

export type SwarmForager = {
  flock: string;
  lane: ToolLane;
  /** Sim time it set out. */
  t0: number;
  side: number;
};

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
  rand: () => number;
};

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
const SUBAGENT_MAX = 4;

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
  return { width, height, time: 0, flocks: new Map(), foragers: [], pulse: 0, rand };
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
  for (const run of runs) perRange.set(run.range, [...(perRange.get(run.range) ?? []), run]);
  for (const [range, rows] of perRange) {
    rows.forEach((run, index) => {
      const slot = RANGE_OFFSET[range] + (index * Math.PI * 2) / rows.length;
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
        flock.run = run;
        flock.slot = slot;
        flock.leaving = false;
      }
      fillFlock(sim, flock, initial);
    });
  }
  for (const flock of sim.flocks.values()) {
    if (!keys.has(flock.key)) {
      flock.leaving = true;
      for (const p of flock.particles) p.homing = true;
    }
  }
}

function fillFlock(sim: SwarmSim, flock: SwarmFlock, initial: boolean): void {
  const behave = behaviour(flock);
  const spread = behave.spread * halfSize(sim);
  const subs = Math.min(SUBAGENT_MAX, flock.run.subagents);
  const want = new Map<number, number>([[-1, behave.count]]);
  for (let sub = 0; sub < subs; sub++) want.set(sub, behave.count ? SUBAGENT_PARTICLES : 0);
  const have = new Map<number, SwarmParticle[]>();
  for (const p of flock.particles) {
    if (p.homing) continue;
    have.set(p.sub, [...(have.get(p.sub) ?? []), p]);
  }
  // Splinters of subagents that finished fly home.
  for (const [sub, rows] of have) {
    if (!want.has(sub)) for (const p of rows) p.homing = true;
  }
  for (const [sub, count] of want) {
    const rows = have.get(sub) ?? [];
    for (let index = count; index < rows.length; index++) rows[index]!.homing = true;
    for (let index = rows.length; index < count; index++) {
      const from = initial ? { x: flock.ax, y: flock.ay } : { x: 0, y: 0 };
      flock.particles.push(spawn(sim, flock, sub, from, initial ? spread : hiveRadius(sim) * 0.5));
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
      p.trail.push(p.x, p.y);
      if (p.trail.length > 10) p.trail.splice(0, 2);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    // Homing particles that reach the hive are absorbed into it.
    const before = parts.length;
    flock.particles = parts.filter((p) => !(p.homing && Math.hypot(p.x, p.y) < hive * 0.7));
    if (flock.particles.length < before) sim.pulse = Math.min(1, sim.pulse + 0.15);
    const live = flock.particles.filter((p) => !p.homing && p.sub < 0);
    const shown = live.length ? live : flock.particles;
    if (shown.length) {
      flock.cx = shown.reduce((sum, p) => sum + p.x, 0) / shown.length;
      flock.cy = shown.reduce((sum, p) => sum + p.y, 0) / shown.length;
      flock.radius = Math.max(
        10,
        ...shown
          .map((p) => Math.hypot(p.x - flock.cx, p.y - flock.cy))
          .sort((a, b) => a - b)
          .slice(Math.floor(shown.length * 0.8)),
      );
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
    return u <= 1 && sim.flocks.has(forager.flock);
  });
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
