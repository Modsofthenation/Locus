import {
  GAME_CURVE_SEEDS,
  GAME_SAMPLE_MS,
  createGameBot,
  createSeedSample,
  gameRunsByItself,
  parseGameBotTargets,
  parseGameStats,
  type GameBotTargets,
  type GameGenre,
  type GameRunStats,
  type GameSeedSample,
} from "@locus/shared";

export const SAMPLE_NO_STATS =
  "This game does not report its score, deaths and time, so its seeds cannot be sampled.";

export type SamplePort = {
  post: (data: Record<string, unknown>) => void;
  stats: () => Promise<GameRunStats | undefined>;
  /** What the bot can tap. Undefined when the page does not say. */
  targets: () => Promise<GameBotTargets | undefined>;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  stopped: () => boolean;
};

/** One run from a restart. Without a bot it presses nothing. */
async function playSeed(port: SamplePort, seed: number, bot?: ReturnType<typeof createGameBot>) {
  port.post({ type: "locus-game-seed", seed });
  port.post({ type: "locus-game-reset" });
  await port.wait(60);
  // Some games count deaths across restarts.
  let stats = await port.stats();
  // A game with no reset of its own reloads instead, which also forgets the seed.
  for (let tries = 0; !stats && tries < 6 && !port.stopped(); tries++) {
    port.post({ type: "locus-game-seed", seed });
    stats = await port.stats();
  }
  if (port.stopped()) return undefined;
  if (!stats) throw new Error(SAMPLE_NO_STATS);
  const deaths = stats.deaths ?? 0;
  const started = port.now();
  while (port.now() - started < GAME_SAMPLE_MS && (stats.deaths ?? 0) <= deaths) {
    if (port.stopped()) return undefined;
    if (bot) {
      const move = bot(await port.targets());
      for (const down of [true, false]) {
        for (const code of move.codes) {
          port.post({ type: "locus-game-input", code, down, silent: true });
        }
        await port.wait(down ? move.hold : move.wait);
      }
    } else await port.wait(300);
    stats = (await port.stats()) ?? stats;
  }
  return { ...stats, deaths: Math.max(0, (stats.deaths ?? 0) - deaths) };
}

/** Play each seed the way the genre is played, until the player dies or the time is up. */
export async function sampleSeeds(
  port: SamplePort,
  genre?: GameGenre,
  onProgress?: (done: number, total: number) => void,
): Promise<GameSeedSample[]> {
  const curve: GameSeedSample[] = [];
  port.post({ type: "locus-game-resume" });
  onProgress?.(0, GAME_CURVE_SEEDS.length);
  // A game that rewards doing nothing is too easy, whatever the bot manages.
  const idle = gameRunsByItself(genre) ? await playSeed(port, GAME_CURVE_SEEDS[0]!) : undefined;
  const idleScore = idle && !idle.deaths ? idle.score : undefined;
  for (const [index, seed] of GAME_CURVE_SEEDS.entries()) {
    onProgress?.(index, GAME_CURVE_SEEDS.length);
    const stats = await playSeed(port, seed, createGameBot(genre, seed));
    if (!stats) return curve;
    curve.push(createSeedSample({ ...stats, seed, idleScore }));
  }
  return curve;
}

function request<T>(
  post: (data: Record<string, unknown>) => void,
  type: string,
  read: (data: Record<string, unknown>) => T | undefined,
  timeoutMs: number,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => done(undefined), timeoutMs);
    function done(value: T | undefined) {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(value);
    }
    function onMessage(event: MessageEvent) {
      const data = event.data as Record<string, unknown> | null;
      if (data?.type === type) done(read(data));
    }
    window.addEventListener("message", onMessage);
    post({ type: `${type}-request` });
  });
}

/** Ask the canvas for its stats once. Undefined when the game has none. */
export function requestGameStats(post: (data: Record<string, unknown>) => void, timeoutMs = 450) {
  return request(post, "locus-game-stats", (data) => parseGameStats(data.stats), timeoutMs);
}

export function requestGameTargets(post: (data: Record<string, unknown>) => void, timeoutMs = 450) {
  return request(post, "locus-game-targets", parseGameBotTargets, timeoutMs);
}
