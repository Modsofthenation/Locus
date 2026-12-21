import { describe, expect, it } from "vitest";
import { previewText } from "./previewText";

describe("previewText", () => {
  it("drops headings, emphasis, code, links and bullets", () => {
    expect(
      previewText(
        "## Summary\nI looked at the **project**. Here is what I found:\n- `total.ts` is _off_\n1. See [docs](https://x.y)",
      ),
    ).toBe("Summary: I looked at the project. Here is what I found: total.ts is off See docs");
  });

  it("flattens tables and fences", () => {
    expect(
      previewText("| File | Change |\n|---|---|\n| a.ts | +2 |\n```ts\nconst x = 1;\n```"),
    ).toBe("File · Change a.ts · +2 const x = 1;");
  });

  it("cleans markdown already folded onto one line", () => {
    expect(
      previewText("## Summary I looked at the project. Here is what I found: - total.ts"),
    ).toBe("Summary: I looked at the project. Here is what I found: total.ts");
    expect(previewText("Fixed **the total")).toBe("Fixed the total");
  });

  it("keeps snake_case and plain text, and clips", () => {
    expect(previewText("Ran npm_test in my_dir")).toBe("Ran npm_test in my_dir");
    expect(previewText("a".repeat(20), 10)).toBe(`${"a".repeat(9)}…`);
    expect(previewText(undefined)).toBe("");
  });
});
