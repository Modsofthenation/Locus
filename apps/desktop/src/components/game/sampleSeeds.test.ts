import { describe, expect, it } from "vitest";
import type { GameRunStats } from "@locus/shared";
import { SAMPLE_NO_STATS, sampleSeeds, type SamplePort } from "./sampleSeeds";

/** A game that kills the player at `dieAt(seed)` seconds and counts deaths across restarts. */
function fakeGame(dieAt: (seed: number) => number) {
  let now = 0;
  let seed = 0;
  let started = 0;
  let deaths = 3;
  let dead = false;
  const posts: Array<Record<string, unknown>> = [];
  const port: SamplePort = {
    post(data) {
      posts.push(data);
      if (data.type === "locus-game-seed") seed = Number(data.seed);
      if (data.type === "locus-game-reset") {
        started = now;
        dead = false;
      }
    },
    async stats(): Promise<GameRunStats> {
      const time = (now - started) / 1000;
      if (!dead && time >= dieAt(seed)) {
        dead = true;
        deaths += 1;
      }
      return { score: Math.floor(time), deaths, time };
    },
    targets: async () => ({ buttons: [] }),
    async wait(ms) {
      now += ms;
    },
    now: () => now,
    stopped: () => false,
  };
  return { port, posts };
}

describe("sampleSeeds", () => {
  it("plays each seed for real and tells hard seeds from easy ones", async () => {
    const { port, posts } = fakeGame((seed) => (seed === 0 ? 1 : 60));
    const curve = await sampleSeeds(port);
    expect(curve).toHaveLength(5);
    expect(curve[0]).toMatchObject({ seed: 0, deaths: 1 });
    expect(curve[1]).toMatchObject({ seed: 1, deaths: 0 });
    expect(curve[1]!.time).toBeGreaterThan(8);
    expect(curve[0]!.verdict).not.toBe(curve[1]!.verdict);
    const keys = posts.filter((row) => row.type === "locus-game-input");
    expect(keys.every((row) => row.silent)).toBe(true);
    expect(keys.filter((row) => row.down)).toHaveLength(keys.filter((row) => !row.down).length);
  });

  it("calls a game too easy only when pressing nothing scores as well", async () => {
    const { port, posts } = fakeGame(() => 60);
    const curve = await sampleSeeds(port, "endless-drive");
    expect(curve.map((row) => row.verdict)).toEqual(Array(5).fill("too-easy"));
    expect(posts.some((row) => row.code === "ArrowUp")).toBe(true);
    const plain = await sampleSeeds(fakeGame(() => 60).port, "cards");
    expect(plain[0]!.verdict).toBe("playable");
  });

  it("waits for a game that reloads to restart, and seeds it again", async () => {
    const { port, posts } = fakeGame(() => 60);
    const read = port.stats;
    let missed = 0;
    port.stats = async () => (missed++ < 2 ? undefined : read());
    const curve = await sampleSeeds(port, "cards");
    expect(curve).toHaveLength(5);
    expect(posts.filter((row) => row.type === "locus-game-seed" && row.seed === 0)).toHaveLength(3);
  });

  it("refuses to guess when the game reports nothing", async () => {
    const { port } = fakeGame(() => 1);
    await expect(sampleSeeds({ ...port, stats: async () => undefined })).rejects.toThrow(
      SAMPLE_NO_STATS,
    );
  });

  it("stops when asked", async () => {
    const { port } = fakeGame(() => 60);
    expect(await sampleSeeds({ ...port, stopped: () => true })).toEqual([]);
  });
});
