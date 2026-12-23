import { describe, expect, it } from "vitest";
import { remapPathKeys, remapWorkspacePath } from "./editorHistory";

describe("editor history paths", () => {
  it("remaps a file and everything under a renamed folder", () => {
    expect(remapWorkspacePath("src/a.ts", "src/a.ts", "src/b.ts")).toBe("src/b.ts");
    expect(remapWorkspacePath("src/a.ts", "src", "lib")).toBe("lib/a.ts");
    expect(remapWorkspacePath("src2/a.ts", "src", "lib")).toBe("src2/a.ts");
    const map = new Map([
      ["src/a.ts", 1],
      ["docs/a.md", 2],
    ]);
    remapPathKeys(map, "src", "lib");
    expect([...map.entries()].sort()).toEqual([
      ["docs/a.md", 2],
      ["lib/a.ts", 1],
    ]);
  });
});
