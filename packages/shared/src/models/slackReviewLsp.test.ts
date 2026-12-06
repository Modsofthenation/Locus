import { describe, expect, it } from "vitest";
import {
  filterSlackDiagnostics,
  formatSlackDiagnostics,
  isSlackUnresolvedDiagnostic,
  slackAddedLines,
  slackDiagnosticsAsHits,
  slackLspSymbolKind,
  slackReviewLspLanguage,
  SLACK_REVIEW_LSP_NOTE,
  type SlackReviewDiagnostic,
} from "./slackReviewLsp.js";
import { slackReviewExtraTools } from "./slackReviewTools.js";
import { buildSlackReviewSystem, slackReviewCheckoutToolsNote } from "./slackReviewPrompt.js";
import { newSlackReviewer } from "./slackReviewerConfig.js";

describe("slackReviewLspLanguage", () => {
  it("maps extensions to the servers a review can start", () => {
    expect(slackReviewLspLanguage("src/a.tsx")).toBe("typescript");
    expect(slackReviewLspLanguage("lib/x.mjs")).toBe("typescript");
    expect(slackReviewLspLanguage("app.py")).toBe("python");
    expect(slackReviewLspLanguage("main.go")).toBe("go");
    expect(slackReviewLspLanguage("lib.rs")).toBe("rust");
    expect(slackReviewLspLanguage("Main.java")).toBeUndefined();
    expect(slackReviewLspLanguage("README.md")).toBeUndefined();
  });
});

describe("slackAddedLines", () => {
  it("collects new-file numbers of added lines", () => {
    const patch =
      "@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e\n\\ No newline at end of file\n@@ -10 +11,2 @@\n+x\n y";
    const map = slackAddedLines([
      { path: "f.ts", status: "modified", patch },
      { path: "gone.ts", status: "removed", patch: "@@ -1 +0,0 @@\n-a" },
    ]);
    expect([...map.get("f.ts")!]).toEqual([2, 3, 11]);
    expect(map.has("gone.ts")).toBe(false);
  });
});

const diag = (over: Partial<SlackReviewDiagnostic>): SlackReviewDiagnostic => ({
  path: "a.ts",
  line: 2,
  severity: "error",
  message: "Type 'number' is not assignable to type 'string'.",
  code: "TS2322",
  ...over,
});

describe("filterSlackDiagnostics", () => {
  const changed = new Map([["a.ts", new Set([2, 3])]]);

  it("drops dependency noise, style, infos and unchanged lines", () => {
    const out = filterSlackDiagnostics(
      [
        diag({}),
        diag({ line: 1, code: "TS2307", message: "Cannot find module 'x'" }),
        diag({ code: "TS2580", message: "Cannot find name 'process'" }),
        diag({ code: undefined, message: "unresolved import `serde`" }),
        diag({
          code: undefined,
          message: "could not import foo (no required module provides package)",
        }),
        diag({ source: "pycodestyle", severity: "warning", message: "E501" }),
        diag({ severity: "info", message: "hint" }),
        diag({ line: 9 }),
        diag({ line: 1, endLine: 3, severity: "warning", code: "TS6133", message: "unused" }),
        diag({}),
      ],
      { changed },
    );
    expect(out.kept.map((row) => `${row.line}:${row.code}`)).toEqual(["2:TS2322", "1:TS6133"]);
    expect(out).toMatchObject({ unresolved: 4, style: 2, unchanged: 1 });
  });

  it("keeps every line with allLines", () => {
    expect(
      filterSlackDiagnostics([diag({ line: 9 })], { changed, allLines: true }).kept,
    ).toHaveLength(1);
  });

  it("recognizes unresolved imports", () => {
    expect(isSlackUnresolvedDiagnostic({ code: "7016", message: "x" })).toBe(true);
    expect(isSlackUnresolvedDiagnostic({ message: "No module named 'yaml'" })).toBe(true);
    expect(isSlackUnresolvedDiagnostic({ code: "TS2322", message: "Type mismatch" })).toBe(false);
  });
});

describe("formatSlackDiagnostics", () => {
  it("lists rows and what was left out", () => {
    const text = formatSlackDiagnostics(
      { kept: [diag({})], unresolved: 2, unchanged: 1, style: 0 },
      { files: 3, notes: ["No diagnostics from Go (gopls): gopls is not on PATH."] },
    );
    expect(text).toBe(
      [
        "1 diagnostic(s) in 3 file(s) on changed lines:",
        "a.ts:2 [error TS2322] Type 'number' is not assignable to type 'string'.",
        "Left out: 2 about dependencies that aren't installed, 1 on lines the PR didn't change.",
        "No diagnostics from Go (gopls): gopls is not on PATH.",
      ].join("\n"),
    );
    expect(
      formatSlackDiagnostics(
        { kept: [], unresolved: 0, unchanged: 0, style: 0 },
        { files: 1, allLines: true },
      ),
    ).toBe("No diagnostics in 1 file(s).");
  });

  it("caps the rows", () => {
    const many = Array.from({ length: 80 }, (_v, i) => diag({ line: i + 1 }));
    const text = formatSlackDiagnostics(
      { kept: many, unresolved: 0, unchanged: 0, style: 0 },
      { files: 1 },
    );
    expect(text).toContain("… 20 more not shown");
  });
});

describe("diagnostics as double-check evidence", () => {
  it("become analyzer-style hits", () => {
    expect(slackDiagnosticsAsHits([diag({ endLine: 4 })])).toEqual([
      {
        tool: "diagnostics",
        rule: "TS2322",
        path: "a.ts",
        line: 2,
        endLine: 4,
        severity: "error",
        message: "Type 'number' is not assignable to type 'string'.",
      },
    ]);
  });
});

describe("tools and prompt with languageServers", () => {
  it("adds diagnostics and describes the symbol tools as language-server backed", () => {
    const off = slackReviewExtraTools({ history: true }).map((tool) => tool.name);
    const on = slackReviewExtraTools({ history: true, lsp: true });
    expect(off).not.toContain("diagnostics");
    expect(on.map((tool) => tool.name)).toEqual([...off, "diagnostics"]);
    expect(on.find((tool) => tool.name === "find_references")!.description).toContain(
      "language server",
    );
  });

  it("puts the note in the system prompt only when on, and keeps it stable", () => {
    expect(slackReviewCheckoutToolsNote({ lsp: true })).toContain(SLACK_REVIEW_LSP_NOTE);
    expect(slackReviewCheckoutToolsNote({})).not.toContain(SLACK_REVIEW_LSP_NOTE);
    const reviewer = { ...newSlackReviewer("r"), languageServers: true };
    const a = buildSlackReviewSystem(reviewer, [], { checkout: "tools" });
    expect(a).toContain("diagnostics");
    expect(buildSlackReviewSystem(reviewer, [], { checkout: "tools" })).toBe(a);
    expect(
      buildSlackReviewSystem({ ...reviewer, languageServers: false }, [], { checkout: "tools" }),
    ).not.toContain(SLACK_REVIEW_LSP_NOTE);
  });

  it("maps symbol kinds", () => {
    expect(slackLspSymbolKind(12)).toBe("function");
    expect(slackLspSymbolKind(5)).toBe("class");
    expect(slackLspSymbolKind(999)).toBe("variable");
  });
});
