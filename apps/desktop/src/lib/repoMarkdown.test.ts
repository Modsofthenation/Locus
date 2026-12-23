import { describe, expect, it } from "vitest";
import { repoMarkdown } from "./repoMarkdown";

const repo = { checkout: { url: "https://github.com/acme/cafe.git", forge: "github" as const } };
const md = (text: string, path = "README.md") => repoMarkdown(text, repo, "main", path);

describe("repoMarkdown", () => {
  it("points links to repo files at the forge and leaves the others", () => {
    expect(md("[Guide](docs/guide.md#start) [Site](https://x.dev) [Below](#below)")).toBe(
      "[Guide](https://github.com/acme/cafe/blob/main/docs/guide.md#start) [Site](https://x.dev) [Below](#below)",
    );
    expect(md("[Up](../src/a.ts)", "docs/guide.md")).toBe(
      "[Up](https://github.com/acme/cafe/blob/main/src/a.ts)",
    );
  });

  it("drops layout HTML and keeps the words and image links", () => {
    expect(
      md('<p align="center">\n  <img src="a.png" alt="Till">\n</p>\n<!-- note -->\n\nHello'),
    ).toBe("[Till](https://github.com/acme/cafe/blob/main/a.png)\n\nHello");
    expect(md("[![CI](https://x.dev/b.svg)](https://x.dev/ci)")).toBe("[CI](https://x.dev/ci)");
    expect(md('<a href="https://x.dev"><img src="b.svg" alt="Docs"></a>')).toBe(
      "[Docs](https://x.dev)",
    );
  });

  it("leaves code alone, and text that only looks like HTML", () => {
    const code = "```html\n<p>\n  [a](b.md)\n</p>\n```";
    expect(md(code)).toBe(code);
    expect(md("Use `<div>` when a < b and Map<string, T>")).toBe(
      "Use `<div>` when a < b and Map<string, T>",
    );
  });
});
