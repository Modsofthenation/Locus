/**
 * Live game eval: run each genre recipe as a real Game session against each model, then
 * score what shipped with the same checks the Studio uses (playable gate, runtime errors,
 * seeded balance, genre acceptance, art, GDD). The runner talks to a port so the CLI can drive
 * a running control plane over HTTP and tests can drive a scripted one.
 */
import { scoreGenerationEval } from "./generationEval.js";
import { GAME_RECIPES, type AgentRecipe } from "./models/recipes.js";
import { GAME_GDD_PATH } from "./models/gameCanvas.js";
import {
  detectGameGenre,
  genreAwarePlaytestSteps,
  readGameSource,
  reviewGame,
  type GameGenre,
} from "./models/gameReview.js";

export type GameEvalTarget = { providerId: string; model: string };

export type GameEvalSessionView = {
  status?: string;
  needsHuman?: string | null;
};

export type GameEvalPort = {
  createSession(input: {
    recipe: AgentRecipe;
    target: GameEvalTarget;
    title: string;
  }): Promise<{ id: string }>;
  getSession(id: string): Promise<GameEvalSessionView | undefined>;
  readFile(id: string, path: string): Promise<string | undefined>;
  /** A live playwright drive on the session's canvas, with balance runs. */
  playtest(id: string, steps: string[]): Promise<{ ok: boolean; output: string } | undefined>;
  deleteSession?(id: string): Promise<void>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
};

export type GameEvalResult = {
  recipeId: string;
  target: GameEvalTarget;
  genre?: GameGenre;
  sessionId?: string;
  status: "passed" | "failed" | "timeout" | "error";
  /** 0–100: 0 when the gate fails, otherwise 100 minus review findings. */
  score: number;
  reason: string;
  blocking: string[];
  issues: string[];
  needsHuman?: string;
  ms: number;
};

/** Recipes that start a game from a brief (not iteration passes such as Juice or Speedrun). */
export const GAME_EVAL_RECIPE_IDS = [
  "arcade",
  "platformer",
  "puzzle",
  "card-table",
  "arena",
  "match-3",
  "trivia",
  "tower-defense",
  "racing",
  "maze",
  "roguelike",
  "endless-drive",
] as const;

export function gameEvalRecipes(ids?: string[]): AgentRecipe[] {
  const wanted = ids?.length ? ids : [...GAME_EVAL_RECIPE_IDS];
  return wanted
    .map((id) => GAME_RECIPES.find((row) => row.id === id))
    .filter((row): row is AgentRecipe => Boolean(row));
}

/** Score one finished game: the shipping gate first, then one point off per ten for findings. */
export function scoreGameRun(input: {
  source: string;
  gdd?: string;
  genre?: GameGenre;
  playtest?: string;
}): { passed: boolean; score: number; reason: string; blocking: string[]; issues: string[] } {
  const gate = scoreGenerationEval({
    id: "game-eval",
    kind: "game",
    html: input.source,
    playtest: input.playtest,
  });
  const review = reviewGame({
    source: input.source,
    gdd: input.gdd,
    genre: input.genre,
    playtest: input.playtest,
  });
  if (!gate.passed) {
    return { passed: false, score: 0, reason: gate.reason, ...review };
  }
  const score = Math.max(0, 100 - 25 * review.blocking.length - 10 * review.issues.length);
  return { passed: true, score, reason: gate.reason, ...review };
}

const IDLE = new Set(["idle", "stopped", "error", "failed"]);

export async function runGameEvalCase(
  port: GameEvalPort,
  input: { recipe: AgentRecipe; target: GameEvalTarget; timeoutMs: number; pollMs?: number },
): Promise<GameEvalResult> {
  const now = port.now ?? (() => Date.now());
  const sleep = port.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const genre = detectGameGenre(input.recipe.prompt, input.recipe.title);
  const base = { recipeId: input.recipe.id, target: input.target, genre };
  let sessionId: string | undefined;
  try {
    const created = await port.createSession({
      recipe: input.recipe,
      target: input.target,
      title: `Game eval · ${input.recipe.title} · ${input.target.model}`,
    });
    sessionId = created.id;
    let view: GameEvalSessionView | undefined;
    // A turn may not have started yet on the first poll; require one non-idle sighting or a wait.
    let sawBusy = false;
    while (now() - started < input.timeoutMs) {
      await sleep(input.pollMs ?? 3000);
      view = await port.getSession(sessionId);
      const idle = IDLE.has(view?.status ?? "");
      if (!idle) sawBusy = true;
      if (idle && (sawBusy || now() - started > 15_000)) break;
    }
    if (!view || !IDLE.has(view.status ?? "")) {
      return {
        ...base,
        sessionId,
        status: "timeout",
        score: 0,
        reason: "timeout",
        blocking: [],
        issues: [],
        ms: now() - started,
      };
    }
    const read = (path: string) => port.readFile(sessionId!, path);
    const html = await read("index.html");
    const source = await readGameSource(read, html);
    const gdd = await read(GAME_GDD_PATH);
    // The eval's own drive, independent of whatever the agent chose to test.
    const playtest = source.trim()
      ? await port
          .playtest(sessionId, genreAwarePlaytestSteps(source, genre))
          .catch(() => undefined)
      : undefined;
    const scored = scoreGameRun({ source, gdd, genre, playtest: playtest?.output });
    return {
      ...base,
      sessionId,
      status: scored.passed ? "passed" : "failed",
      score: scored.score,
      reason: scored.reason,
      blocking: scored.blocking,
      issues: scored.issues,
      needsHuman: view.needsHuman ?? undefined,
      ms: now() - started,
    };
  } catch (err) {
    return {
      ...base,
      sessionId,
      status: "error",
      score: 0,
      reason: err instanceof Error ? err.message : String(err),
      blocking: [],
      issues: [],
      ms: now() - started,
    };
  }
}

export async function runGameEval(
  port: GameEvalPort,
  input: {
    targets: GameEvalTarget[];
    recipeIds?: string[];
    timeoutMs: number;
    pollMs?: number;
    keepSessions?: boolean;
    onResult?: (row: GameEvalResult) => void;
  },
): Promise<GameEvalResult[]> {
  const results: GameEvalResult[] = [];
  for (const recipe of gameEvalRecipes(input.recipeIds)) {
    for (const target of input.targets) {
      const row = await runGameEvalCase(port, {
        recipe,
        target,
        timeoutMs: input.timeoutMs,
        pollMs: input.pollMs,
      });
      results.push(row);
      input.onResult?.(row);
      if (!input.keepSessions && row.sessionId && port.deleteSession) {
        await port.deleteSession(row.sessionId).catch(() => undefined);
      }
    }
  }
  return results;
}

export type GameEvalSummary = {
  target: GameEvalTarget;
  runs: number;
  passed: number;
  meanScore: number;
};

export function gameEvalTargetKey(target: GameEvalTarget): string {
  return `${target.providerId}/${target.model}`;
}

export function summarizeGameEval(results: GameEvalResult[]): GameEvalSummary[] {
  const byTarget = new Map<string, GameEvalResult[]>();
  for (const row of results) {
    const key = gameEvalTargetKey(row.target);
    byTarget.set(key, [...(byTarget.get(key) ?? []), row]);
  }
  return [...byTarget.values()].map((rows) => ({
    target: rows[0]!.target,
    runs: rows.length,
    passed: rows.filter((row) => row.status === "passed").length,
    meanScore: Math.round(rows.reduce((sum, row) => sum + row.score, 0) / rows.length),
  }));
}

export function formatGameEvalReport(results: GameEvalResult[]): string {
  const lines = ["Game eval", ""];
  for (const sum of summarizeGameEval(results)) {
    lines.push(
      `${gameEvalTargetKey(sum.target)}: ${sum.passed}/${sum.runs} shipped, mean score ${sum.meanScore}`,
    );
  }
  lines.push("");
  for (const row of results) {
    const mark = row.status === "passed" ? "✓" : "✗";
    lines.push(
      `${mark} ${row.recipeId} · ${gameEvalTargetKey(row.target)} · ${row.score} · ${row.reason}`,
    );
    for (const item of [...row.blocking, ...row.issues].slice(0, 4)) lines.push(`    - ${item}`);
  }
  return lines.join("\n");
}

/** Recipes the weekly run plays: one real-time, one physics, one turn-based. */
export const GAME_EVAL_WEEKLY_IDS = ["arcade", "platformer", "puzzle"];

export type GameEvalBaseline = {
  meanScore: number;
  /** Points the mean score may fall before the run fails. */
  maxDrop: number;
  /** The score is a guess, not a measured run. Clear it by saving a real run. */
  placeholder?: boolean;
};

/** A measured run as the next baseline. Undefined when nothing was scored. */
export function gameEvalBaselineFrom(
  results: GameEvalResult[],
  from: { model: string; maxDrop: number; at: string },
): (GameEvalBaseline & { model: string; updatedAt: string }) | undefined {
  // A run that could not start says nothing about how good the games are.
  const scored = results.filter((row) => row.status !== "error");
  if (!scored.length || scored.length < results.length) return undefined;
  return {
    meanScore: Math.round(scored.reduce((sum, row) => sum + row.score, 0) / scored.length),
    maxDrop: from.maxDrop,
    model: from.model,
    updatedAt: from.at.slice(0, 10),
  };
}

export function gameEvalGate(
  results: GameEvalResult[],
  baseline: GameEvalBaseline,
  maxDrop = baseline.maxDrop,
): { ok: boolean; message: string } {
  if (!results.length) return { ok: false, message: "No game was built." };
  const mean = Math.round(results.reduce((sum, row) => sum + row.score, 0) / results.length);
  const floor = baseline.meanScore - maxDrop;
  const ok = mean >= floor;
  return {
    ok,
    message: `mean score ${mean}, ${ok ? "at or above" : "below"} the floor of ${floor} (baseline ${baseline.meanScore}, allowed drop ${maxDrop})${
      baseline.placeholder ? ". The baseline is a placeholder, not a measured score." : ""
    }`,
  };
}
