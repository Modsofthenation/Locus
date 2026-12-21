import { describe, expect, it } from "vitest";
import type { SwarmRun } from "./agentSwarm";
import {
  FORAGER_S,
  PHASE_BEHAVIOUR,
  SHRINK_HOLD_S,
  createSwarm,
  foragerPoint,
  hitFlock,
  RIPPLE_S,
  SCAR_S,
  hiveRadius,
  MARK_S,
  groupByWorkspace,
  linkSwarm,
  nextSwarmFrame,
  slotAngles,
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
  it("paces both rates on 60, 90, 120 and 144 Hz displays without catch-up bursts", () => {
    for (const hz of [60, 90, 120, 144])
      for (const fps of [30, 60]) {
        let deadline = 0,
          frames = 0;
        for (let i = 0; i < hz * 5; i++) {
          const now = (i * 1000) / hz;
          if (now + 0.5 < deadline) continue;
          frames++;
          deadline = nextSwarmFrame(deadline, now, fps);
        }
        expect(frames).toBe(fps * 5);
        expect(nextSwarmFrame(deadline, 8000, fps)).toBeGreaterThan(8000);
      }
  });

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

  it("steps between thinking and tool calls without the flock jumping or shedding to the hive", () => {
    const sim = createSwarm(500, 380);
    syncSwarm(sim, [run({ phase: "thinking" })], true);
    settle(sim, 4);
    const flock = sim.flocks.get("session:a")!;
    let jump = 0;
    for (let step = 0; step < 12; step++) {
      const tool = step % 2 === 0;
      syncSwarm(sim, [run({ phase: tool ? "tool" : "thinking", lane: tool ? "read" : undefined })]);
      for (let i = 0; i < 30; i++) {
        const [x, y] = [flock.cx, flock.cy];
        stepSwarm(sim, 1 / 30);
        jump = Math.max(jump, Math.hypot(flock.cx - x, flock.cy - y));
        expect(flock.particles.some((p) => p.homing)).toBe(false);
      }
    }
    // The name tag, aura and tether follow the centre: it glides, it does not snap to the hive.
    expect(jump).toBeLessThan(5);
    // Tinted particles keep the last tool's colour between calls.
    expect(flock.lane).toBe("read");
  });

  it("sheds a busy flock's surplus only once it stays in the leaner phase", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ phase: "tool" })], true);
    syncSwarm(sim, [run({ phase: "thinking" })]);
    settle(sim, SHRINK_HOLD_S - 1);
    expect(live(sim, "session:a")).toHaveLength(PHASE_BEHAVIOUR.tool.count);
    settle(sim, 2);
    expect(live(sim, "session:a")).toHaveLength(PHASE_BEHAVIOUR.thinking.count);
  });

  it("finds the flock under the pointer", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({})], true);
    settle(sim, 2);
    const flock = sim.flocks.get("session:a")!;
    expect(hitFlock(sim, flock.cx, flock.cy)?.key).toBe("session:a");
    expect(hitFlock(sim, -flock.cx, -flock.cy)).toBeUndefined();
  });

  it("ripples once when a test passes or fails, a call fails, a task is done or a PR opens", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(
      sim,
      [
        run({
          trail: [{ id: "t1", lane: "test", label: "", status: "open" }],
          progress: { done: 0, total: 2 },
        }),
      ],
      true,
    );
    expect(sim.ripples).toHaveLength(0);
    const next = run({
      trail: [
        { id: "t1", lane: "test", label: "", status: "failed" },
        { id: "e1", lane: "edit", label: "", status: "failed" },
      ],
      progress: { done: 1, total: 2 },
      stats: { pull: { number: 7, url: "u", title: "t" } },
    });
    syncSwarm(sim, [next]);
    expect(sim.ripples.map((r) => r.kind).sort()).toEqual(["fail", "pull", "task", "test-fail"]);
    syncSwarm(sim, [next]);
    expect(sim.ripples).toHaveLength(4);
    settle(sim, Math.max(...Object.values(RIPPLE_S)) + 0.1);
    expect(sim.ripples).toHaveLength(0);
  });

  it("does not celebrate what was already true when the swarm first draws", () => {
    const sim = createSwarm(400, 300);
    const first = run({
      trail: [{ id: "t1", lane: "test", label: "", status: "ok" }],
      progress: { done: 2, total: 2 },
      stats: { pull: { number: 7, url: "u", title: "t" }, compactedAt: "x" },
    });
    syncSwarm(sim, [first], true);
    syncSwarm(sim, [first]);
    expect(sim.ripples).toHaveLength(0);
  });

  it("leaves a fading heat trail where each forager flew", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ trail: [] })], true);
    syncSwarm(sim, [run({ trail: [{ id: "c1", lane: "edit", label: "" }] })]);
    settle(sim, FORAGER_S + 0.2);
    expect(sim.scars.map((s) => s.lane)).toEqual(["edit"]);
    settle(sim, SCAR_S);
    expect(sim.scars).toHaveLength(0);
  });

  it("links only flocks that are in the swarm", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ key: "session:a" }), run({ key: "session:b" })], true);
    linkSwarm(sim, [
      { from: "session:a", to: "session:b", kind: "handoff", at: "" },
      { from: "session:a", to: "session:gone", kind: "message", at: "" },
    ]);
    expect(sim.links.map((l) => l.kind)).toEqual(["handoff"]);
  });

  it("seats runs that share a folder next to each other, closer than the rest", () => {
    const rows = [
      run({ key: "a", workspace: "/repo" }),
      run({ key: "b" }),
      run({ key: "c", workspace: "/repo" }),
      run({ key: "d" }),
    ];
    const grouped = groupByWorkspace(rows);
    expect(grouped.map((r) => r.key)).toEqual(["a", "c", "b", "d"]);
    const angles = slotAngles(grouped);
    const gapAC = angles[1]! - angles[0]!;
    const gapCB = angles[2]! - angles[1]!;
    expect(gapAC).toBeLessThan(gapCB);
    // Without shared folders the slots are even, as before.
    expect(slotAngles([run({ key: "x" }), run({ key: "y" })])).toEqual([0, Math.PI]);
  });

  it("leaves a fading mark where a run finished, not where one was filtered away", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ key: "done" }), run({ key: "hid" })], true);
    settle(sim, 1);
    syncSwarm(sim, [run({ key: "done", phase: "done" }), run({ key: "hid" })]);
    settle(sim, 1);
    syncSwarm(sim, []);
    expect(sim.marks.map((mark) => [mark.key, mark.ok])).toEqual([["done", true]]);
    sim.time += MARK_S;
    stepSwarm(sim, 1 / 30);
    expect(sim.marks).toEqual([]);
  });

  it("keeps collision links only between flocks it has", () => {
    const sim = createSwarm(400, 300);
    syncSwarm(sim, [run({ key: "a" }), run({ key: "b" })], true);
    linkSwarm(
      sim,
      [],
      [
        { from: "a", to: "b", path: "src/x.ts" },
        { from: "a", to: "gone", path: "src/y.ts" },
      ],
    );
    expect(sim.collisions).toEqual([{ from: "a", to: "b", path: "src/x.ts" }]);
  });
});

it("keeps all 100 runs accessible while reducing particle work", () => {
  const sim = createSwarm(1200, 720);
  const runs = Array.from({ length: 100 }, (_, i) => run({ key: String(i) }));
  syncSwarm(sim, runs, true);
  settle(sim, 1);
  expect(sim.flocks.size).toBe(100);
  const counts = [...sim.flocks.values()].map((f) => f.particles.length);
  expect(Math.min(...counts)).toBeGreaterThan(0);
  expect(new Set(counts).size).toBe(1);
  expect(counts.reduce((a, b) => a + b)).toBeLessThan(100 * PHASE_BEHAVIOUR.tool.count * 0.7);
});
