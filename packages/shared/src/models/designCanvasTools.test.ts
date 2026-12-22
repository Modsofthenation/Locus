import { describe, expect, it } from "vitest";
import {
  applyCanvasStyleOverride,
  formatStyleChangePrompt,
  parseCanvasStyleOverrides,
  parseCanvasTokens,
  parseInspectorBox,
  parseInspectorStyles,
  safeCssValue,
  setCanvasToken,
} from "./designTokens.js";
import {
  DESIGN_AUDIT_FN,
  contrastRatio,
  contrastTarget,
  cssContrast,
  designAuditEval,
  formatContrast,
  formatDesignAuditReport,
  parseCssColor,
  parseDesignAuditIssues,
  summarizeDesignAudit,
} from "./designAudit.js";
import {
  DESIGN_HISTORY_MAX_STEPS,
  agentHistoryLabel,
  capDesignHistory,
  emptyDesignHistory,
  parseDesignHistory,
  pushDesignHistory,
} from "./designHistory.js";
import {
  formatDesignCommentGroup,
  hashCanvasHtml,
  openDesignPins,
  parseDesignComment,
  parseDesignCommentGroup,
  resolvePinsAfterTurn,
  summarizeDesignPins,
  type DesignComment,
} from "./designComment.js";
import { decorateCanvasHtml, withCanvasToolsHook, withPickHook, withPinHook } from "./preview.js";

const palette = {
  bg: "#101418",
  surface: "#1a2026",
  text: "#f2f4f6",
  muted: "#9aa4ad",
  primary: "#e0a040",
  accent: "#40a0e0",
};

function scripts(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!);
}

describe("design history", () => {
  it("pushes, drops the redo tail, and skips identical snapshots", () => {
    let h = emptyDesignHistory();
    h = pushDesignHistory(h, { html: "<p>a</p>", palette, label: "First", source: "initial" });
    h = pushDesignHistory(h, { html: "<p>b</p>", palette, label: "B", source: "agent" });
    h = pushDesignHistory(h, { html: "<p>c</p>", palette, label: "C", source: "edit" });
    expect(h.steps).toHaveLength(3);
    expect(h.at).toBe(2);
    const same = pushDesignHistory(h, { html: "<p>c</p>", palette, label: "C2", source: "edit" });
    expect(same).toBe(h);
    const rewound = { ...h, at: 0 };
    const branched = pushDesignHistory(rewound, {
      html: "<p>d</p>",
      palette,
      label: "D",
      source: "palette",
    });
    expect(branched.steps.map((s) => s.label)).toEqual(["First", "D"]);
    expect(branched.at).toBe(1);
  });

  it("caps step count and keeps at on the same step", () => {
    let h = emptyDesignHistory();
    for (let i = 0; i < DESIGN_HISTORY_MAX_STEPS + 5; i++) {
      h = pushDesignHistory(h, { html: `<p>${i}</p>`, palette, label: `${i}`, source: "agent" });
    }
    expect(h.steps).toHaveLength(DESIGN_HISTORY_MAX_STEPS);
    expect(h.steps[h.at]!.label).toBe(`${DESIGN_HISTORY_MAX_STEPS + 4}`);
    const capped = capDesignHistory({ steps: h.steps, at: 99 });
    expect(capped.at).toBe(h.steps.length - 1);
  });

  it("parses stored history and drops junk rows", () => {
    const parsed = parseDesignHistory({
      at: 1,
      steps: [
        { html: "<p>a</p>", palette, label: "a", source: "agent", at: "2026-01-01T00:00:00.000Z" },
        { html: "", palette, label: "empty" },
        { html: "<p>b</p>", palette: { bg: "nope" }, label: "bad palette" },
        { html: "<p>c</p>", palette, label: "c", source: "weird", tune: { spacePx: 8, x: "y" } },
      ],
    });
    expect(parsed.steps.map((s) => s.label)).toEqual(["a", "c"]);
    expect(parsed.steps[1]!.source).toBe("edit");
    expect(parsed.steps[1]!.tune).toEqual({ spacePx: 8 });
    expect(parsed.at).toBe(1);
    expect(parseDesignHistory("junk")).toEqual(emptyDesignHistory());
  });

  it("labels agent steps from the prompt", () => {
    expect(agentHistoryLabel("make the   hero calmer")).toBe("After: make the hero calmer");
    expect(agentHistoryLabel("")).toBe("Agent turn");
    expect(agentHistoryLabel("x".repeat(200)).length).toBeLessThanOrEqual(80);
  });
});

describe("design audit helpers", () => {
  it("parses css colours", () => {
    expect(parseCssColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor("rgb(10, 20, 30)")).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseCssColor("rgba(10 20 30 / 50%)")).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseCssColor("transparent")?.a).toBe(0);
    expect(parseCssColor("hotpink")).toBeUndefined();
  });

  it("computes WCAG contrast", () => {
    const black = parseCssColor("#000")!;
    const white = parseCssColor("#fff")!;
    expect(contrastRatio(black, white)).toBeCloseTo(21, 0);
    expect(cssContrast("#777", "#fff")).toBeCloseTo(4.48, 1);
    expect(formatContrast(4.4999)).toBe("4.49:1");
    expect(contrastTarget(16, 400)).toBe(4.5);
    expect(contrastTarget(19, 700)).toBe(3);
    expect(contrastTarget(24, 400)).toBe(3);
  });

  it("builds a parseable audit function and eval expression", () => {
    expect(() => new Function(`return ${DESIGN_AUDIT_FN}`)).not.toThrow();
    expect(() => new Function(`return ${designAuditEval({ minTarget: 44 })}`)).not.toThrow();
    expect(designAuditEval({ minTarget: 44 })).toContain('{"minTarget":44}');
  });

  it("parses, summarizes, and formats issues", () => {
    const issues = parseDesignAuditIssues([
      { kind: "contrast", severity: "error", selector: "p.lede", message: "Low" },
      { kind: "target", severity: "warn", selector: "a.x", message: "Small" },
      { kind: "nope", severity: "error", selector: "x", message: "y" },
      null,
    ]);
    expect(issues).toHaveLength(2);
    expect(summarizeDesignAudit(issues)).toEqual({
      errors: 1,
      warnings: 1,
      byKind: { contrast: 1, target: 1 },
    });
    const report = formatDesignAuditReport(issues);
    expect(report).toContain("1 error, 1 warning");
    expect(report).toContain("[error] Contrast p.lede: Low");
    expect(formatDesignAuditReport([])).toContain("no contrast");
  });
});

describe("design tokens", () => {
  const html = `<html><head><style>
:root { --bg: #000; --line: #333; /* note */ --font-display: "Fraunces", serif; }
.card { --local: 1px; }
</style></head><body><p>hi</p></body></html>`;

  it("parses :root custom properties", () => {
    expect(parseCanvasTokens(html)).toEqual([
      { name: "--bg", value: "#000" },
      { name: "--line", value: "#333" },
      { name: "--font-display", value: '"Fraunces", serif' },
    ]);
  });

  it("rewrites an existing token and adds a missing one", () => {
    const edited = setCanvasToken(html, "--line", "#444")!;
    expect(edited).toContain("--line: #444;");
    expect(edited).not.toContain("--line: #333");
    const added = setCanvasToken(html, "--gap", "12px")!;
    expect(added).toContain("<style data-locus-tokens>");
    expect(parseCanvasTokens(added).find((t) => t.name === "--gap")?.value).toBe("12px");
    const again = setCanvasToken(added, "--gap-2", "4px")!;
    expect(again.match(/data-locus-tokens/g)).toHaveLength(1);
  });

  it("refuses unsafe tokens", () => {
    expect(setCanvasToken(html, "--x", "red; } body { display:none")).toBeUndefined();
    expect(setCanvasToken(html, "x", "red")).toBeUndefined();
    expect(safeCssValue("</style><script>")).toBeUndefined();
  });

  it("merges, removes, and parses style overrides", () => {
    const one = applyCanvasStyleOverride(html, "main > h1", {
      color: "#fff",
      "font-size": "40px",
    })!;
    expect(one).toContain("<style data-locus-overrides>");
    const two = applyCanvasStyleOverride(one, "main > h1", { color: "", "line-height": "1.1" })!;
    expect(parseCanvasStyleOverrides(two)).toEqual({
      "main > h1": { "font-size": "40px", "line-height": "1.1" },
    });
    const cleared = applyCanvasStyleOverride(two, "main > h1", {
      "font-size": "",
      "line-height": "",
    })!;
    expect(cleared).not.toContain("data-locus-overrides");
    expect(applyCanvasStyleOverride(html, "h1 { x", { color: "red" })).toBeUndefined();
    expect(applyCanvasStyleOverride(html, "h1", { "co lor": "red" })).toBeUndefined();
  });

  it("formats a style change for the agent", () => {
    expect(formatStyleChangePrompt("h1.hero", { "font-size": "40px", color: "" })).toContain(
      "On h1.hero: set font-size: 40px.",
    );
  });

  it("parses inspector payloads", () => {
    expect(parseInspectorStyles({ color: "rgb(0, 0, 0)", bogus: "x", width: 3 })).toEqual({
      color: "rgb(0, 0, 0)",
    });
    expect(
      parseInspectorBox({ width: 10.04, height: 5, margin: [1, 2, 3, 4], padding: "x" }),
    ).toEqual({
      width: 10,
      height: 5,
      margin: [1, 2, 3, 4],
      padding: [0, 0, 0, 0],
      border: [0, 0, 0, 0],
    });
    expect(parseInspectorBox({})).toBeUndefined();
  });
});

describe("design comment threads", () => {
  it("parses status fields and groups", () => {
    const pin = parseDesignComment({
      selector: "h1",
      viewport: "desktop",
      status: "resolved",
      resolvedBy: "agent",
      resolvedAt: "2026-01-01T00:00:00.000Z",
      canvasHash: "abc",
      group: "g1",
    });
    expect(pin).toMatchObject({ status: "resolved", resolvedBy: "agent", canvasHash: "abc" });
    expect(parseDesignComment({ selector: "h1", viewport: "desktop", resolvedBy: "you" })).toEqual({
      selector: "h1",
      viewport: "desktop",
    });
    const group = parseDesignCommentGroup({
      selectors: ["h1", "h1", "p.lede", ""],
      texts: ["Title", "Again", "Lede"],
      viewport: "phone",
    });
    expect(group.map((p) => p.selector)).toEqual(["h1", "p.lede"]);
    expect(group[1]!.text).toBe("Lede");
    expect(parseDesignCommentGroup({ selector: "a", viewport: "tablet" })).toHaveLength(1);
  });

  it("resolves only open pins placed on an older canvas", () => {
    const pins: DesignComment[] = [
      { id: "1", selector: "h1", viewport: "desktop", canvasHash: "old" },
      { id: "2", selector: "p", viewport: "desktop", canvasHash: "new" },
      { id: "3", selector: "a", viewport: "desktop" },
      { id: "4", selector: "b", viewport: "desktop", canvasHash: "old", status: "resolved" },
    ];
    const next = resolvePinsAfterTurn(pins, "new", "2026-02-02T00:00:00.000Z")!;
    expect(next.map((p) => p.status ?? "open")).toEqual(["resolved", "open", "open", "resolved"]);
    expect(next[0]!.resolvedBy).toBe("agent");
    expect(resolvePinsAfterTurn(pins.slice(1, 3), "new", "x")).toBeUndefined();
    expect(openDesignPins(next).map((p) => p.id)).toEqual(["2", "3"]);
    expect(summarizeDesignPins(next)).toEqual({ open: 2, resolved: 2 });
  });

  it("hashes canvas html stably", () => {
    expect(hashCanvasHtml("<p>a</p>")).toBe(hashCanvasHtml("<p>a</p>"));
    expect(hashCanvasHtml("<p>a</p>")).not.toBe(hashCanvasHtml("<p>b</p>"));
  });

  it("formats one message for a group", () => {
    const text = formatDesignCommentGroup([
      { id: "a", selector: "h1", viewport: "desktop", text: "Hi" },
      { id: "b", selector: "p", viewport: "desktop" },
    ]);
    expect(text).toContain("Design comment on 2 elements");
    expect(text).toContain("1. pin a selector: h1 — text: Hi");
    expect(text).toContain("2. pin b selector: p");
  });
});

describe("canvas hooks", () => {
  it("emits valid scripts for pick and tools hooks", () => {
    for (const html of [withPickHook("<body></body>"), withCanvasToolsHook("<body></body>")]) {
      const bodies = scripts(html);
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) expect(() => new Function(body)).not.toThrow();
    }
  });

  it("adds tools to design canvases only", () => {
    expect(decorateCanvasHtml("<body></body>")).toContain("data-locus-tools-hook");
    expect(decorateCanvasHtml("<body></body>", { game: true })).not.toContain(
      "data-locus-tools-hook",
    );
    expect(decorateCanvasHtml("<body></body>", { guard: false })).not.toContain(
      "data-locus-tools-hook",
    );
  });

  it("hides resolved pins", () => {
    const html = withPinHook("<body></body>", [
      { id: "1", selector: "h1", viewport: "desktop", status: "resolved" },
    ]);
    expect(html).not.toContain("data-locus-pin-hook");
  });
});
