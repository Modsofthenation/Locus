import { describe, expect, it } from "vitest";
import {
  GAME_EVAL_RECIPE_IDS,
  formatGameEvalReport,
  gameEvalBaselineFrom,
  gameEvalGate,
  gameEvalRecipes,
  runGameEval,
  scoreGameRun,
  summarizeGameEval,
  type GameEvalPort,
} from "./gameEval.js";
import { GAME_RECIPES } from "./models/recipes.js";

const JUICY_PLATFORMER = `<!doctype html><html><body><canvas></canvas><script src="./game.js"></script></body></html>`;
const GAME_JS = [
  "addEventListener('keydown',()=>{}); let score=0, deaths=0; function restart(){}",
  "let coyote=0.1, jumpBuffer=0.1; if(!held && p.vy<0) p.vy *= 0.5;",
  "camera.x += (lookAhead - camera.x) * 0.1; const g = ctx.createLinearGradient(0,0,0,1); ctx.shadowBlur = 6;",
  "new AudioContext(); screenShake(); // game over",
].join("\n");
const HEALTHY_PLAYTEST = [
  "Playwright desktop 1280×800 (live)",
  "ok  press ArrowRight",
  "stats score=3 deaths=0 time=3.1",
  "stats before score=0 deaths=0 time=0.1",
  "balance seed=1 score=2 deaths=0 time=3",
  "balance seed=2 score=4 deaths=1 time=3.4",
].join("\n");

function fakePort(opts: {
  files?: Record<string, string>;
  playtest?: string;
  statuses?: string[];
}): GameEvalPort & { created: string[]; deleted: string[]; steps: string[][] } {
  let clock = 0;
  let polls = 0;
  const created: string[] = [];
  const deleted: string[] = [];
  const steps: string[][] = [];
  const statuses = opts.statuses ?? ["running", "idle"];
  return {
    created,
    deleted,
    steps,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    async createSession({ recipe, target }) {
      const id = `${recipe.id}-${target.model}`;
      created.push(id);
      return { id };
    },
    async getSession() {
      const status = statuses[Math.min(polls, statuses.length - 1)];
      polls += 1;
      return { status };
    },
    async readFile(_id, path) {
      return opts.files?.[path];
    },
    async playtest(_id, drive) {
      steps.push(drive);
      return { ok: true, output: opts.playtest ?? HEALTHY_PLAYTEST };
    },
    async deleteSession(id) {
      deleted.push(id);
    },
  };
}

describe("game eval", () => {
  it("covers every game-starting recipe", () => {
    expect(gameEvalRecipes().map((row) => row.id)).toEqual([...GAME_EVAL_RECIPE_IDS]);
    for (const id of GAME_EVAL_RECIPE_IDS) {
      expect(
        GAME_RECIPES.some((row) => row.id === id),
        id,
      ).toBe(true);
    }
    expect(gameEvalRecipes(["platformer", "nope"]).map((row) => row.id)).toEqual(["platformer"]);
  });

  it("scores a shipped game: gate first, then findings", () => {
    const source = `${JUICY_PLATFORMER}<script>${GAME_JS}</script>`;
    const healthy = scoreGameRun({ source, genre: "platformer", playtest: HEALTHY_PLAYTEST });
    expect(healthy.passed).toBe(true);
    expect(healthy.score).toBe(100);
    const broken = scoreGameRun({
      source,
      genre: "platformer",
      playtest: `${HEALTHY_PLAYTEST}\nruntime errors:\n  TypeError: boom`,
    });
    expect(broken).toMatchObject({ passed: false, score: 0, reason: "runtime error" });
    const flat = scoreGameRun({ source: JUICY_PLATFORMER });
    expect(flat).toMatchObject({ passed: false, score: 0, reason: "unplayable" });
  });

  it("runs each recipe per model, drives the genre steps, and cleans up", async () => {
    const port = fakePort({ files: { "index.html": JUICY_PLATFORMER, "game.js": GAME_JS } });
    const seen: string[] = [];
    const results = await runGameEval(port, {
      targets: [
        { providerId: "p", model: "a" },
        { providerId: "p", model: "b" },
      ],
      recipeIds: ["platformer"],
      timeoutMs: 60_000,
      pollMs: 10,
      onResult: (row) => seen.push(row.sessionId ?? ""),
    });
    expect(results.map((row) => row.status)).toEqual(["passed", "passed"]);
    expect(results[0]).toMatchObject({ genre: "platformer", score: 100 });
    expect(port.steps[0]?.slice(0, 3)).toEqual([
      "press ArrowRight",
      "press ArrowRight",
      "press ArrowRight",
    ]);
    expect(port.deleted).toEqual(port.created);
    expect(seen).toEqual(port.created);
    expect(summarizeGameEval(results)).toEqual([
      { target: { providerId: "p", model: "a" }, runs: 1, passed: 1, meanScore: 100 },
      { target: { providerId: "p", model: "b" }, runs: 1, passed: 1, meanScore: 100 },
    ]);
    expect(formatGameEvalReport(results)).toMatch(/p\/a: 1\/1 shipped, mean score 100/);
  });

  it("reports a timeout when the session never goes idle, and keeps sessions on request", async () => {
    const port = fakePort({ statuses: ["running"] });
    const [row] = await runGameEval(port, {
      targets: [{ providerId: "p", model: "a" }],
      recipeIds: ["arcade"],
      timeoutMs: 100,
      pollMs: 10,
      keepSessions: true,
    });
    expect(row).toMatchObject({ status: "timeout", score: 0 });
    expect(port.deleted).toEqual([]);
  });

  it("reports an error when the session cannot be created", async () => {
    const port = fakePort({});
    port.createSession = async () => {
      throw new Error("no provider");
    };
    const [row] = await runGameEval(port, {
      targets: [{ providerId: "p", model: "a" }],
      recipeIds: ["arcade"],
      timeoutMs: 100,
    });
    expect(row).toMatchObject({ status: "error", reason: "no provider" });
  });
});

describe("gameEvalGate", () => {
  const row = (score: number) => ({ score }) as Parameters<typeof gameEvalGate>[0][number];

  it("says when the baseline was never measured, and saves a full run as the next one", () => {
    const guess = { meanScore: 50, maxDrop: 20, placeholder: true };
    expect(gameEvalGate([row(60)], guess).message).toContain("placeholder");
    const from = { model: "m", maxDrop: 20, at: "2026-12-23T00:00:00.000Z" };
    expect(gameEvalBaselineFrom([row(60), row(71)], from)).toEqual({
      meanScore: 66,
      maxDrop: 20,
      model: "m",
      updatedAt: "2026-12-23",
    });
    expect(gameEvalBaselineFrom([row(60), { ...row(0), status: "error" }], from)).toBeUndefined();
  });

  it("fails when the mean falls further than allowed", () => {
    const baseline = { meanScore: 70, maxDrop: 15 };
    expect(gameEvalGate([row(80), row(40)], baseline).ok).toBe(true);
    expect(gameEvalGate([row(60), row(40)], baseline).ok).toBe(false);
    expect(gameEvalGate([row(60), row(40)], baseline, 20).ok).toBe(true);
    expect(gameEvalGate([], baseline).ok).toBe(false);
  });
});
