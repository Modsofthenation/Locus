import { describe, expect, it } from "vitest";
import { createGameBot, parseGameBotTargets, type GameBotTargets } from "./models/gameBot.js";
import type { GameGenre } from "./models/gameReview.js";

const board: GameBotTargets = { buttons: [], canvas: { x: 0.5, y: 0.5, w: 1, h: 1 } };

function moves(genre: GameGenre | undefined, seed: number, targets?: GameBotTargets, count = 40) {
  const bot = createGameBot(genre, seed);
  return Array.from({ length: count }, () => bot(targets).codes);
}

describe("game bot", () => {
  it("plays a seed the same way each time, and seeds differently", () => {
    expect(moves("arena", 3)).toEqual(moves("arena", 3));
    expect(moves("arena", 3)).not.toEqual(moves("arena", 4));
  });

  it("plays each genre in its own way", () => {
    expect(moves("platformer", 0).some((codes) => codes.join() === "ArrowRight,Space")).toBe(true);
    expect(moves("racing", 0).every((codes) => codes[0] === "ArrowUp")).toBe(true);
    expect(moves("match-3", 0, board).every((codes) => codes[0]!.startsWith("Pointer:"))).toBe(
      true,
    );
    expect(moves("puzzle", 0).every((codes) => codes[0]!.startsWith("Arrow"))).toBe(true);
  });

  it("presses Start once and never taps Restart or Menu", () => {
    const targets = {
      buttons: [
        { x: 0.1, y: 0.1, label: "Restart" },
        { x: 0.2, y: 0.2, label: "Start game" },
        { x: 0.3, y: 0.3, label: "Menu" },
        { x: 0.4, y: 0.4, label: "Ace" },
      ],
    };
    const codes = moves("cards", 1, targets).flat();
    expect(codes[0]).toBe("Pointer:0.200,0.200");
    expect(codes).not.toContain("Pointer:0.100,0.100");
    expect(codes).not.toContain("Pointer:0.300,0.300");
    expect(codes).toContain("Pointer:0.400,0.400");
  });

  it("ignores targets that are not on the page", () => {
    expect(
      parseGameBotTargets({ buttons: [{ x: 4, y: 0, label: "a" }, null], canvas: { x: "1" } }),
    ).toEqual({ buttons: [] });
  });
});
