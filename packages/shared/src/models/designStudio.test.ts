import { describe, expect, it } from "vitest";
import { parseStudioWorkspace } from "./designStudio.js";

const board = { name: "A", html: "<p>A</p>", x: 40, y: 50, width: 1440, links: {} };

describe("parseStudioWorkspace", () => {
  it("keeps boards and drops links to boards that do not exist", () => {
    const parsed = parseStudioWorkspace({
      source: "<p>A</p>",
      boards: [{ ...board, links: { l1: 1, l2: 9, "x]": 0 } }, board],
      index: 7,
      scale: 90,
      checkpoints: [
        { name: " First ", html: "<p>1</p>" },
        { name: "Empty", html: "" },
      ],
      revision: "r1",
    });
    expect(parsed?.boards[0]?.links).toEqual({ l1: 1 });
    expect(parsed).toMatchObject({ index: 1, scale: 3, revision: "r1" });
    expect(parsed?.checkpoints).toEqual([{ name: "First", html: "<p>1</p>" }]);
  });

  it("refuses a workspace with an unusable board instead of dropping it", () => {
    expect(parseStudioWorkspace({ source: "", boards: [board, { name: "B" }] })).toBeUndefined();
    expect(parseStudioWorkspace({ source: "", boards: [] })).toBeUndefined();
    expect(parseStudioWorkspace(null)).toBeUndefined();
  });
});
