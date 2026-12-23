import { describe, expect, it } from "vitest";
import {
  DEFAULT_GAME_DECK,
  DEFAULT_GAME_ROOMS,
  DEFAULT_GAME_WAVES,
  GAME_CONTENT_DEFAULTS,
  GAME_CONTENT_FILES,
  applyGameContentEdits,
  editableEnemies,
  formatGameContentPrompt,
  nextContentId,
  resizeRoomTiles,
  parseGameDeckFile,
  parseGameRoomsFile,
  parseGameWavesFile,
  upsertGameContentSection,
} from "./models/gameContent.js";

describe("game content files", () => {
  it("parses the default rooms, waves, and deck", () => {
    expect(parseGameRoomsFile(DEFAULT_GAME_ROOMS)?.rooms.map((row) => row.id)).toEqual([
      "start",
      "hall",
    ]);
    expect(parseGameWavesFile(DEFAULT_GAME_WAVES)?.waves).toHaveLength(3);
    expect(parseGameDeckFile(DEFAULT_GAME_DECK)?.cards[0]?.id).toBe("strike");
    expect(GAME_CONTENT_DEFAULTS[GAME_CONTENT_FILES.rooms]).toContain('"start"');
  });

  it("adds, reorders and removes rooms, and closes doors that led to a removed one", () => {
    const next = JSON.parse(
      applyGameContentEdits(JSON.stringify(DEFAULT_GAME_ROOMS), "rooms", [
        { op: "add", kind: "rooms", id: "room-3", row: { tiles: [["."]] } },
        { op: "move", kind: "rooms", id: "room-3", by: -1 },
        { op: "remove", kind: "rooms", id: "hall" },
      ]),
    );
    expect(next.rooms.map((row: { id: string }) => row.id)).toEqual(["start", "room-3"]);
    expect(next.rooms[0].exits).toEqual({});
    expect(nextContentId("rooms", ["a", "room-3"])).toBe("room-4");
  });

  it("reads rows written as text and writes them back as text", () => {
    const file = JSON.stringify({ version: 1, rooms: [{ id: "a", tiles: ["##", "#."] }] });
    expect(parseGameRoomsFile(JSON.parse(file))?.rooms[0]?.tiles).toEqual([
      ["#", "#"],
      ["#", "."],
    ]);
    const set = (value: string[][]) =>
      applyGameContentEdits(file, "rooms", [
        { op: "set", kind: "rooms", id: "a", field: "tiles", value },
      ]);
    expect(JSON.parse(set([["#", "e"]])).rooms[0].tiles).toEqual(["#e"]);
    expect(() => set([["wall"]])).toThrow(/one character/);
    const numbers = applyGameContentEdits('{"rooms":[{"id":"a","tiles":[[1,0]]}]}', "rooms", [
      { op: "set", kind: "rooms", id: "a", field: "tiles", value: [["0", "1"]] },
    ]);
    expect(JSON.parse(numbers).rooms[0].tiles).toEqual([[0, 1]]);
  });

  it("keeps enemy entries it cannot show", () => {
    const enemies = [{ type: "boss" }, { kind: "bat", speed: 3 }];
    expect(editableEnemies(enemies)).toEqual([{ kind: "bat", count: 1, from: 1 }]);
    const next = applyGameContentEdits(JSON.stringify({ waves: [{ id: "w", enemies }] }), "waves", [
      {
        op: "set",
        kind: "waves",
        id: "w",
        field: "enemies",
        value: [
          { kind: "rat", count: 2 },
          { kind: "bat", count: 4, from: 1 },
        ],
      },
    ]);
    expect(JSON.parse(next).waves[0].enemies).toEqual([
      { kind: "rat", count: 2 },
      { kind: "bat", count: 4, speed: 3 },
      { type: "boss" },
    ]);
  });

  it("keeps a free card free and squares off a resized room", () => {
    expect(parseGameDeckFile(DEFAULT_GAME_DECK)?.cards[2]?.cost).toBe(0);
    expect(resizeRoomTiles([["#"], ["#", "e"]], 2, 3)).toEqual([
      ["#", "."],
      ["#", "e"],
      [".", "."],
    ]);
  });

  it("rejects empty or junk payloads", () => {
    expect(parseGameRoomsFile({ rooms: [] })).toBeUndefined();
    expect(parseGameWavesFile({ waves: [{ id: "w1" }] })).toBeUndefined();
    expect(parseGameDeckFile({ cards: [{ id: "x" }] })).toBeUndefined();
  });

  it("upserts a Content section before Persistence", () => {
    const next = upsertGameContentSection("# Game\n\n## Persistence\n\nlocalStorage.\n");
    expect(next).toContain("## Content");
    expect(next).toContain(GAME_CONTENT_FILES.rooms);
    expect(formatGameContentPrompt()).toContain(GAME_CONTENT_FILES.waves);
    expect(next.indexOf("## Content")).toBeLessThan(next.indexOf("## Persistence"));
  });
});
