import { describe, expect, it, vi } from "vitest";
import { inspectExtraLspFile, extraLspLanguage, isExtraLspPath } from "./workspaceExtraLsp.js";

describe("extra language servers", () => {
  it("maps Go, Rust, and Java paths", () => {
    expect(extraLspLanguage("pkg/main.go")).toBe("go");
    expect(extraLspLanguage("src/lib.rs")).toBe("rust");
    expect(extraLspLanguage("src/App.java")).toBe("java");
    expect(extraLspLanguage("src/app.ts")).toBeUndefined();
    expect(isExtraLspPath("cmd/locus/main.go")).toBe(true);
    expect(isExtraLspPath("readme.md")).toBe(false);
  });

  it("names the missing server and how to install it", async () => {
    vi.stubEnv("LOCUS_GOPLS", "/nonexistent/gopls");
    try {
      const res = await inspectExtraLspFile({
        root: "/tmp",
        rel: "main.go",
        content: "package main\n",
        line: 0,
        character: 0,
      });
      expect(res.missingServer).toEqual({
        name: "gopls",
        install: "go install golang.org/x/tools/gopls@latest",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
