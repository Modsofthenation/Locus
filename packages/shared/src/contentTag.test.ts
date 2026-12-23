import { describe, expect, it } from "vitest";
import { contentTag } from "./contentTag.js";

describe("contentTag", () => {
  it("is stable for the same text and differs for a small edit", () => {
    expect(contentTag("const a = 1;\n")).toBe(contentTag("const a = 1;\n"));
    expect(contentTag("const a = 1;\n")).not.toBe(contentTag("const a = 2;\n"));
    expect(contentTag("a\r\n")).not.toBe(contentTag("a\n"));
    expect(contentTag("")).toMatch(/^0-/);
  });
});
