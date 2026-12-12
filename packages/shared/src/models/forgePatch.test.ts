import { describe, expect, it } from "vitest";
import { unifiedPatchFromTexts } from "./forgePatch.js";

describe("unifiedPatchFromTexts", () => {
  it("writes hunks with three lines of context", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].join("\n") + "\n";
    const after = ["a", "b", "c", "d", "E", "f", "g", "h", "i", "j"].join("\n") + "\n";
    expect(unifiedPatchFromTexts(before, after)).toBe(
      ["@@ -2,7 +2,7 @@", " b", " c", " d", "-e", "+E", " f", " g", " h"].join("\n"),
    );
  });

  it("handles new, deleted and unchanged files", () => {
    expect(unifiedPatchFromTexts("", "x\ny\n")).toBe("@@ -0,0 +1,2 @@\n+x\n+y");
    expect(unifiedPatchFromTexts("x\n", "")).toBe("@@ -1,1 +0,0 @@\n-x");
    expect(unifiedPatchFromTexts("same\n", "same\n")).toBe("");
  });

  it("splits distant edits into separate hunks and anchors an append", () => {
    const lines = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
    const after = [...lines];
    after[1] = "X";
    after.push("tail");
    const patch = unifiedPatchFromTexts(lines.join("\n"), after.join("\n"));
    expect(patch.split("\n").filter((row) => row.startsWith("@@"))).toEqual([
      "@@ -1,5 +1,5 @@",
      "@@ -18,3 +18,4 @@",
    ]);
  });
});
