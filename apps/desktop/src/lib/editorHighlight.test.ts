import { describe, expect, it } from "vitest";
import { highlightSource } from "./highlight";
import { tokenSpans } from "./editorHighlight";

describe("tokenSpans", () => {
  it("turns highlighter HTML into columns of the plain text", () => {
    expect(tokenSpans('<span class="tok-kw">if</span> a &lt; &amp;b')).toEqual({
      spans: [{ from: 0, to: 2, className: "tok-kw" }],
      length: 9,
    });
  });

  it("accounts for every character of real lines", () => {
    for (const [code, lang] of [
      ["const a = `x ${b} & <i>`; // done", "ts"],
      ['<a href="x">it\'s &amp; more</a>', "html"],
      ["def f(x): return x < 2 and '\"'", "python"],
    ] as const) {
      expect(tokenSpans(highlightSource(code, lang)).length).toBe(code.length);
    }
  });
});
