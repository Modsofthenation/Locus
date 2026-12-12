import { describe, expect, it } from "vitest";
import {
  countSearchMatches,
  stripExitTrailer,
  tokenizeJson,
  toolActivityBadges,
  toolActivityState,
  toolCallState,
  toolChipMeta,
  toolKind,
} from "./toolVisual.js";

describe("toolKind", () => {
  it("maps core tools and aliases to icon kinds", () => {
    expect(toolKind("Bash")).toBe("terminal");
    expect(toolKind("exec")).toBe("terminal");
    expect(toolKind("Read")).toBe("read");
    expect(toolKind("file_list")).toBe("list");
    expect(toolKind("Write")).toBe("write");
    expect(toolKind("Edit")).toBe("edit");
    expect(toolKind("grep")).toBe("search");
    expect(toolKind("Glob")).toBe("search");
    expect(toolKind("websearch")).toBe("web");
    expect(toolKind("WebFetch")).toBe("web");
    expect(toolKind("playwright")).toBe("browser");
    expect(toolKind("git_status")).toBe("git");
    expect(toolKind("spawn_agent")).toBe("agent");
    expect(toolKind("Agent")).toBe("agent");
    expect(toolKind("remember")).toBe("memory");
    expect(toolKind("ask_user")).toBe("ask");
    expect(toolKind("code_definition")).toBe("code");
    expect(toolKind("mcp_call")).toBe("mcp");
    expect(toolKind("mcp__atlassian__getJiraIssue")).toBe("mcp");
    expect(toolKind("something_else")).toBe("tool");
  });
});

describe("toolCallState / toolActivityState", () => {
  const done = { name: "grep", result: "x", finishedAt: "t" };
  const failed = { name: "grep", error: "boom", finishedAt: "t" };
  const running = { name: "grep" };
  const waiting = { name: "exec", approval: "needed" };

  it("reads each call's state", () => {
    expect(toolCallState(done)).toBe("done");
    expect(toolCallState(failed)).toBe("failed");
    expect(toolCallState(running)).toBe("running");
    expect(toolCallState(waiting)).toBe("approval");
  });

  it("treats a non-zero shell exit as a failure", () => {
    expect(toolCallState({ name: "exec", result: "boom\n(exit 1)", finishedAt: "t" })).toBe(
      "failed",
    );
    expect(toolCallState({ name: "exec", result: "ok\n(exit 0)", finishedAt: "t" })).toBe("done");
  });

  it("only marks a group failed when every call failed", () => {
    expect(toolActivityState([done, failed])).toBe("done");
    expect(toolActivityState([failed, failed])).toBe("failed");
    expect(toolActivityState([done, running])).toBe("running");
    expect(toolActivityState([running, waiting])).toBe("approval");
  });
});

describe("toolActivityBadges", () => {
  it("counts calls by kind, counting shell reads as reads", () => {
    const badges = toolActivityBadges([
      { name: "file_read", arguments: { path: "a.ts" } },
      { name: "file_read", arguments: { path: "b.ts" } },
      { name: "grep", arguments: { pattern: "x" } },
      { name: "exec", arguments: { command: "npm test" } },
      { name: "exec", arguments: { command: "cat README.md" } },
      { name: "mcp_call", arguments: { tool: "jira" } },
    ]);
    expect(badges.map((badge) => [badge.kind, badge.count])).toEqual([
      ["read", 3],
      ["search", 1],
      ["terminal", 1],
      ["mcp", 1],
    ]);
    expect(badges[0]!.label).toBe("3 file reads");
  });
});

describe("toolChipMeta", () => {
  it("pulls the exit code and commands from shell calls", () => {
    const meta = toolChipMeta("exec", { command: "npm test" }, "ok\n(exit 2)");
    expect(meta).toMatchObject({ kind: "terminal", exitCode: 2, commands: ["npm test"] });
  });

  it("counts lines an edit adds and removes", () => {
    const meta = toolChipMeta("Edit", {
      file_path: "src/a.ts",
      old_string: "one\ntwo",
      new_string: "one\nTWO\nthree",
    });
    expect(meta.kind).toBe("edit");
    expect(meta.path).toBe("src/a.ts");
    expect(meta.added).toBeGreaterThan(0);
    expect(meta.removed).toBeGreaterThan(0);
  });

  it("counts search matches", () => {
    expect(toolChipMeta("grep", { pattern: "x" }, "a.ts:1:x\nb.ts:4:x\n").matches).toBe(2);
    expect(toolChipMeta("grep", { pattern: "x" }, "No matches found").matches).toBe(0);
  });

  it("names the host of a web call", () => {
    expect(toolChipMeta("WebFetch", { url: "https://docs.example.com/a?b" }).host).toBe(
      "docs.example.com",
    );
  });

  it("gives a single read its path and first line", () => {
    expect(toolChipMeta("file_read", { path: "src/a.ts", offset: 40 })).toMatchObject({
      kind: "read",
      path: "src/a.ts",
      line: 40,
    });
  });
});

describe("stripExitTrailer", () => {
  it("drops only the trailing exit line", () => {
    expect(stripExitTrailer("FAIL x\n(exit 1)")).toBe("FAIL x");
    expect(stripExitTrailer("(exit 1) early\nok")).toBe("(exit 1) early\nok");
  });
});

describe("countSearchMatches", () => {
  it("ignores separators and truncation notes", () => {
    expect(countSearchMatches("a\n--\nb\n[truncated 10 lines]")).toBe(2);
    expect(countSearchMatches(undefined)).toBeUndefined();
  });
});

describe("tokenizeJson", () => {
  it("round-trips text and tags keys, strings, numbers and literals", () => {
    const text = JSON.stringify({ path: "a.ts", n: -1.5, ok: true, x: null }, null, 2);
    const tokens = tokenizeJson(text);
    expect(tokens.map((token) => token.text).join("")).toBe(text);
    expect(tokens.find((token) => token.text === '"path"')?.kind).toBe("key");
    expect(tokens.find((token) => token.text === '"a.ts"')?.kind).toBe("string");
    expect(tokens.find((token) => token.text === "-1.5")?.kind).toBe("number");
    expect(tokens.find((token) => token.text === "true")?.kind).toBe("literal");
    expect(tokens.find((token) => token.text === "null")?.kind).toBe("literal");
  });
});
