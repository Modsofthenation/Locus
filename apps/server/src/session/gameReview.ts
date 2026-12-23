/**
 * Server side of the game review: read the authored game source (index.html plus the local
 * scripts it boots, such as game.js), the GDD, and the latest live playtest of this turn, then
 * hand them to the shared `reviewGame` scorer.
 */
import {
  EXPLORE_DIRECTION_IDS,
  GAME_BALANCE_PREFIX,
  GAME_BALANCE_RUNS,
  GAME_GDD_PATH,
  briefGameGenre,
  formatGameReviewNudge,
  gameReviewHasFindings,
  gameRuntimeBroken,
  genreAwarePlaytestSteps,
  genreGamePlaytestSteps,
  parseGameRuntimeReport,
  readGameSource,
  type GameReadPort,
  looksJuicyGame,
  looksPlayableGame,
  reviewGame,
  scoreGameVariant,
  type AgentSession,
  type ChatMessage,
  type GameGenre,
  type GameReview,
  type ToolCall,
} from "@locus/shared";
import { calledPlaywright, canonicalToolName, wroteLiveCanvas } from "./agentTurn.js";

export { localGameScriptPaths, readGameSource, type GameReadPort } from "@locus/shared";

function lastUserIndex(messages: Array<Pick<ChatMessage, "role">>): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") return i;
  }
  return -1;
}

/** A write that changes what the game runs: the canvas, or a local script such as game.js. */
export function wroteGameSource(call: ToolCall): boolean {
  if (wroteLiveCanvas([call])) return true;
  if (call.error) return false;
  const name = canonicalToolName(call.name);
  const args = call.arguments ?? {};
  if (name === "file_write") {
    const path = typeof args.path === "string" ? args.path : "";
    const rel = path.replace(/^\/workspace\//, "");
    return /\.js$/i.test(rel) && !/(?:^|\/)vendor\//i.test(rel);
  }
  if (name === "apply_patch") {
    const patch = typeof args.patch === "string" ? args.patch : "";
    return /^(?:\+\+\+|\*\*\* (?:Update|Add) File:)\s*\S*\.js\b/m.test(patch);
  }
  return false;
}

/**
 * Walk this turn's tool calls in order: a playwright result after the last game-source write.
 * Undefined when the game changed after its last playtest (the report is stale).
 */
export function latestGamePlaytest(
  messages: Array<Pick<ChatMessage, "role" | "toolCalls">>,
): string | undefined {
  const start = lastUserIndex(messages);
  let report: string | undefined;
  for (const message of messages.slice(start + 1)) {
    for (const call of message.toolCalls ?? []) {
      if (wroteGameSource(call)) {
        report = undefined;
        continue;
      }
      if (calledPlaywright([call]) && typeof call.result === "string") report = call.result;
    }
  }
  return report;
}

/** Balance runs once per game-source change in a turn. */
export function wantsGameBalance(
  messages: Array<Pick<ChatMessage, "role" | "toolCalls">>,
): boolean {
  const start = lastUserIndex(messages);
  let balanced = false;
  for (const message of messages.slice(start + 1)) {
    for (const call of message.toolCalls ?? []) {
      if (wroteGameSource(call)) {
        balanced = false;
        continue;
      }
      if (
        calledPlaywright([call]) &&
        typeof call.result === "string" &&
        call.result.includes(`\n${GAME_BALANCE_PREFIX}seed=`)
      ) {
        balanced = true;
      }
    }
  }
  return !balanced;
}

/** Seeds for the extra balance runs: the main run counts as the first. */
export function gameBalanceSeeds(base = 0): number[] {
  return Array.from({ length: Math.max(0, GAME_BALANCE_RUNS - 1) }, (_, i) => base + i + 1);
}

const GENERIC_DRIVE = [
  "press ArrowRight",
  "press Space",
  "press ArrowRight",
  "press Space",
  "wait 800ms",
];

export function gameBalanceSteps(genre: GameGenre | undefined): string[] {
  return genreGamePlaytestSteps(genre) ?? GENERIC_DRIVE;
}

/** Genre from the brief (first operator message), title, and GDD. */
export function sessionGameGenre(
  session: Pick<AgentSession, "messages" | "title">,
  gdd?: string,
): GameGenre | undefined {
  return briefGameGenre(session, gdd);
}

export type StudioGameReview = { review: GameReview; detail: string; source: string };

/** Review the live game. Undefined when the canvas is empty or there is nothing to fix. */
export async function studioGameReview(
  read: GameReadPort,
  session: AgentSession,
  html?: string | null,
): Promise<StudioGameReview | undefined> {
  if (!html?.trim()) return undefined;
  const source = await readGameSource(read, html);
  const gdd = await read(GAME_GDD_PATH).catch(() => undefined);
  const review = reviewGame({
    source,
    gdd,
    genre: sessionGameGenre(session, gdd),
    playtest: latestGamePlaytest(session.messages),
    styled: Boolean(session.gameStyleId),
    linkedAssets: (session.assetRefs ?? []).length > 0,
  });
  if (!gameReviewHasFindings(review)) return undefined;
  return { review, detail: formatGameReviewNudge(review), source };
}

/** Play a direction in a browser and return its report, or undefined without a browser. */
export type GameVariantPlayer = (
  id: string,
  html: string,
  steps: string[],
) => Promise<string | undefined>;

/** Rank explored directions once all three exist; the agent copies the strongest. */
export async function gameVariantRankNote(
  read: GameReadPort,
  session: AgentSession,
  play?: GameVariantPlayer,
): Promise<string | undefined> {
  const gdd = await read(GAME_GDD_PATH).catch(() => undefined);
  const genre = sessionGameGenre(session, gdd);
  const pages: Array<{ id: string; html: string }> = [];
  for (const id of EXPLORE_DIRECTION_IDS) {
    const html = await read(`.locus-variants/${id}.html`).catch(() => undefined);
    if (!html?.trim()) return undefined;
    pages.push({ id, html });
  }
  const rows: Array<{ id: string; score: number; notes: string[]; played: boolean }> = [];
  for (const { id, html } of pages) {
    const source = await readGameSource(read, html);
    const playable = looksPlayableGame(source);
    const juicy = looksJuicyGame(source);
    const playtest = await play?.(id, html, genreAwarePlaytestSteps(source, genre)).catch(
      () => undefined,
    );
    const played = Boolean(parseGameRuntimeReport(playtest)?.live);
    const score = scoreGameVariant({ html: source, genre, playable, juicy, playtest });
    const review = reviewGame({ source, genre, playtest });
    const notes = [
      playable ? "playable" : "not playable",
      juicy ? "juicy" : "dry",
      ...(played ? [gameRuntimeBroken(playtest) ? "breaks when played" : "runs when played"] : []),
      ...review.issues.slice(0, 2),
    ];
    rows.push({ id, score, notes, played });
  }
  const ranked = [...rows].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best) return undefined;
  return [
    rows.every((row) => row.played)
      ? "Direction ranking (each one played in a browser, plus a review of its code):"
      : "Direction ranking (static review: playable, juice, genre checks, art):",
    ...ranked.map((row) => `- ${row.id}: ${row.score}/100 — ${row.notes.join("; ")}`),
    best.score > 0
      ? `Copy ${best.id} to /workspace/index.html unless the playtest shows another plays better; say which you picked and why.`
      : "No direction is playable yet. Fix the strongest one before copying it to /workspace/index.html.",
  ].join("\n");
}
