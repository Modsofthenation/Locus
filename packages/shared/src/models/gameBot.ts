import { gameGenreSpec, type GameGenre } from "./gameReview.js";

/** What can be tapped on the page right now, as fractions of its size. */
export type GameBotTargets = {
  buttons: Array<{ x: number; y: number; label: string }>;
  canvas?: { x: number; y: number; w: number; h: number };
};

/** Inputs pressed together, how long to hold them, and the pause after. */
export type GameBotMove = { codes: string[]; hold: number; wait: number };

const START = /^\W*(?:start|play|begin|deal|new game|continue|ready|go|got it|ok|next)\b/i;
const AVOID =
  /restart|reset|menu|mute|sound|music|quit|exit|setting|option|pause|clear|undo|how to|help|share/i;

/** Repeatable randomness, so a seed is always played the same way. */
function dice(seed: number): () => number {
  let state = (seed + 1) * 0x9e3779b1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tapCode(x: number, y: number): string {
  return `Pointer:${x.toFixed(3)},${y.toFixed(3)}`;
}

/**
 * A simple player for one genre: it runs and jumps in a platformer, steers in a racer, and taps
 * cards, cells and buttons in turn-based games. It presses a visible Start button first.
 */
export function createGameBot(
  genre: GameGenre | undefined,
  seed: number,
): (targets?: GameBotTargets) => GameBotMove {
  const roll = dice(seed);
  const pick = <T>(rows: readonly T[]): T => rows[Math.floor(roll() * rows.length)]!;
  const key = (codes: string[], hold = 120, wait = 60): GameBotMove => ({ codes, hold, wait });
  const arrows = ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"];
  const started = new Set<string>();
  let last: { x: number; y: number } | undefined;
  let turn = 0;

  function tap(targets?: GameBotTargets): GameBotMove | undefined {
    const buttons = (targets?.buttons ?? []).filter((row) => !AVOID.test(row.label));
    const board = targets?.canvas;
    if (buttons.length && (!board || roll() < 0.4)) {
      const spot = pick(buttons);
      return key([tapCode(spot.x, spot.y)], 60, 240);
    }
    if (!board) return undefined;
    // Every other tap lands beside the one before it, which is how a swap or a drop is made.
    const step = 1 / 8;
    if (last) {
      const [dx, dy] = pick([
        [step, 0],
        [-step, 0],
        [0, step],
        [0, -step],
      ] as const);
      const near = { x: last.x + dx, y: last.y + dy };
      last = undefined;
      if (near.x > 0 && near.x < 1 && near.y > 0 && near.y < 1) return onBoard(board, near);
    }
    last = { x: (Math.floor(roll() * 8) + 0.5) * step, y: (Math.floor(roll() * 8) + 0.5) * step };
    return onBoard(board, last);
  }

  function onBoard(board: NonNullable<GameBotTargets["canvas"]>, at: { x: number; y: number }) {
    return key(
      [tapCode(board.x + (at.x - 0.5) * board.w, board.y + (at.y - 0.5) * board.h)],
      60,
      240,
    );
  }

  return (targets) => {
    const start = targets?.buttons.find(
      (row) => START.test(row.label) && !AVOID.test(row.label) && !started.has(row.label),
    );
    if (start) {
      started.add(start.label);
      return key([tapCode(start.x, start.y)], 60, 240);
    }
    turn += 1;
    switch (genre) {
      case "platformer":
        if (roll() < 0.12) return key(["ArrowLeft"], 200);
        return roll() < 0.45 ? key(["ArrowRight", "Space"], 260) : key(["ArrowRight"], 300);
      case "racing":
      case "endless-drive":
        return roll() < 0.55
          ? key(["ArrowUp", pick(["ArrowLeft", "ArrowRight"])], 180, 20)
          : key(["ArrowUp"], 300, 20);
      case "arena":
      case "roguelike":
        return roll() < 0.4 ? key([pick(arrows), "Space"], 160) : key([pick(arrows)], 260);
      case "arcade":
        return roll() < 0.35
          ? key(["Space"], 80)
          : key([pick(["ArrowLeft", "ArrowRight"])], 80 + roll() * 260);
      case "maze":
        return key([pick(arrows)], 300);
      case "puzzle":
        return (turn % 4 === 0 ? tap(targets) : undefined) ?? key([pick(arrows)], 60, 160);
      case "trivia":
        return (
          (turn % 2 ? tap(targets) : undefined) ??
          key([pick(["Digit1", "Digit2", "Digit3", "Digit4"])], 60, 300)
        );
      case "tower-defense":
        if (turn % 6 === 0) return key([pick(["Space", "Enter"])], 60, 200);
        return (turn % 5 === 0 ? undefined : tap(targets)) ?? key([pick(["Digit1", "Digit2"])]);
      case "cards":
      case "match-3":
        return tap(targets) ?? key([pick(["Digit1", "Digit2", "Digit3", "Space", "Enter"])]);
      default:
        return (
          (turn % 4 === 0 ? tap(targets) : undefined) ?? key([pick([...arrows, "Space"])], 160)
        );
    }
  };
}

/** Whether a run that presses nothing says anything about this game. */
export function gameRunsByItself(genre: GameGenre | undefined): boolean {
  return gameGenreSpec(genre)?.realtime === true;
}

export function parseGameBotTargets(raw: unknown): GameBotTargets {
  const data = (raw ?? {}) as { buttons?: unknown; canvas?: Record<string, unknown> | null };
  const unit = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1;
  const buttons = (Array.isArray(data.buttons) ? data.buttons : []).filter(
    (row): row is GameBotTargets["buttons"][number] =>
      Boolean(row) && unit(row.x) && unit(row.y) && typeof row.label === "string",
  );
  const board = data.canvas;
  return board && unit(board.x) && unit(board.y) && Number(board.w) > 0 && Number(board.h) > 0
    ? { buttons, canvas: board as GameBotTargets["canvas"] }
    : { buttons };
}
