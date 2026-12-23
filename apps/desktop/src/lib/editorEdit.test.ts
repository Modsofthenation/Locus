import { describe, expect, it } from "vitest";
import {
  detectIndent,
  findMatches,
  minimalChange,
  offsetAtLine,
  offsetAtLineCol,
  offsetToLineCol,
  replaceEvery,
  suggestedChildPath,
} from "./editorEdit";

describe("find and replace", () => {
  const found = (text: string, query: string, opts = {}) =>
    findMatches(text, query, opts).matches.map((match) => match.from);

  it("matches any case unless asked not to, and whole words on request", () => {
    expect(found("Foo foo FOO", "foo")).toEqual([0, 4, 8]);
    expect(found("Foo foo FOO", "foo", { caseSensitive: true })).toEqual([4]);
    expect(found("foo food _foo", "foo", { wholeWord: true })).toEqual([0]);
    expect(found("a.b axb", "a.b")).toEqual([0]);
  });

  it("takes a regex, and reports a broken one instead of throwing", () => {
    expect(found("a.b axb", "a.b", { regex: true })).toEqual([0, 4]);
    expect(findMatches("x", "(", { regex: true })).toEqual({
      matches: [],
      error: "Invalid regex",
    });
  });

  it("replaces every match, with groups only for a regex", () => {
    expect(replaceEvery("Foo foo FOO", "foo", "x")).toBe("x x x");
    expect(replaceEvery("a1 b2", "(\\w)(\\d)", "$2$1", { regex: true })).toBe("1a 2b");
    expect(replaceEvery("cost", "cost", "$1")).toBe("$1");
  });

  it("finds the smallest change between two texts", () => {
    expect(minimalChange("abcd", "abXcd")).toEqual({ from: 2, to: 2, insert: "X" });
    expect(minimalChange("aaa", "aa")).toEqual({ from: 2, to: 3, insert: "" });
  });
});

describe("line helpers", () => {
  it("maps offsets and line numbers", () => {
    expect(offsetToLineCol("a\nbc", 3)).toEqual({ line: 2, col: 2 });
    expect(offsetAtLine("a\nbc\nd", 2)).toBe(2);
    expect(offsetAtLine("a\nbc\nd", 3)).toBe(5);
    expect(offsetAtLineCol("a\nbc", 1, 1)).toBe(3);
    expect(offsetToLineCol("a\nbc", 3)).toEqual({ line: 2, col: 2 });
  });

  it("detects indent from the file", () => {
    expect(detectIndent("def f():\n    return 1\n", "python")).toBe("    ");
    expect(detectIndent("function f() {\n  return 1;\n}\n", "ts")).toBe("  ");
    const padded = `${"  const x = 1;\n"}${"x".repeat(20_000)}\n`;
    expect(detectIndent(padded, "ts")).toBe("  ");
  });

  it("joins a new file under the current folder", () => {
    expect(suggestedChildPath("src", "app.ts")).toBe("src/app.ts");
    expect(suggestedChildPath("", "README.md")).toBe("README.md");
    expect(suggestedChildPath("src", "../etc/passwd")).toBe("src/etc/passwd");
  });
});
