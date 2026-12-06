import { describe, expect, it } from "vitest";
import type { SwarmRun } from "./agentSwarm";
import {
  FORAGER_S,
  PHASE_BEHAVIOUR,
  createSwarm,
  foragerPoint,
  hitFlock,
  hiveRadius,
  stepSwarm,
  syncSwarm,
} from "./swarmSim";

function run(over: Partial<SwarmRun>): SwarmRun {
  return {
    key: "session:a",
    kind: "agent",
    range: 0,
    title: "Fix login",
    phase: "tool",
    trail: [],
    subagents: 0,
    since: "2026-01-01T00:00:00.000Z",
    meta: [],
    ...over,
  };
}

function settle(sim: ReturnType<typeof createSwarm>, seconds: number) {
  for (let i = 0; i < seconds * 30; i++) stepSwarm(sim, 1 / 30);
}

const live = (sim: ReturnType<typeof createSwarm>, key: string) =>
  sim.flocks.get(key)!.particles.filter((p) => !p.homing);

describe("swarmSim", () => {
  it("sizes a flock by phase and adds a splinter per subagent", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ subagents: 2 })], true);
    const parts = live(sim, "session:a");
    expect(parts.filter((p) => p.sub < 0)).toHaveLength(PHASE_BEHAVIOUR.tool.count);
    expect(parts.filter((p) => p.sub >= 0)).toHaveLength(12);
  });

  it("keeps a working flock out at its range and brings a needy one to the hive", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({})], true);
    settle(sim, 3);
    const flock = sim.flocks.get("session:a")!;
    expect(Math.hypot(flock.cx, flock.cy)).toBeGreaterThan(hiveRadius(sim) * 2);

    const meanDistance = () =>
      flock.particles.reduce((sum, p) => sum + Math.hypot(p.x, p.y), 0) / flock.particles.length;
    const away = meanDistance();
    syncSwarm(sim, [run({ phase: "needs-you" })]);
    settle(sim, 4);
    expect(meanDistance()).toBeLessThan(away * 0.85);
    expect(meanDistance()).toBeLessThan(hiveRadius(sim) * 3);
  });

  it("flies a finished run home and drops its flock once it leaves", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({})], true);
    settle(sim, 1);
    syncSwarm(sim, []);
    expect(sim.flocks.get("session:a")!.leaving).toBe(true);
    settle(sim, 8);
    expect(sim.flocks.has("session:a")).toBe(false);
  });

  it("sends one forager per new tool call, out to the hive and back", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ trail: [{ id: "c1", lane: "read", label: "" }] })], true);
    expect(sim.foragers).toHaveLength(0);
    syncSwarm(sim, [
      run({
        trail: [
          { id: "c1", lane: "read", label: "" },
          { id: "c2", lane: "edit", label: "" },
        ],
      }),
    ]);
    expect(sim.foragers.map((f) => f.lane)).toEqual(["edit"]);
    const forager = sim.foragers[0]!;
    const mid = foragerPoint(sim, forager, 0.5)!;
    expect(Math.hypot(mid.x, mid.y)).toBeLessThan(0.001);
    settle(sim, FORAGER_S + 0.2);
    expect(sim.foragers).toHaveLength(0);
  });

  it("finds the flock under the pointer", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({})], true);
    settle(sim, 2);
    const flock = sim.flocks.get("session:a")!;
    expect(hitFlock(sim, flock.cx, flock.cy)?.key).toBe("session:a");
    expect(hitFlock(sim, -flock.cx, -flock.cy)).toBeUndefined();
  });
});
