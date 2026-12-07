import { describe, expect, it } from "vitest";
import type { AgentSession } from "./session.js";
import {
  buildLocusFixPrompt,
  canFixLocusFailure,
  locusFixTitle,
  parseFixLocusCommand,
  sessionFailureText,
} from "./locusFix.js";
import { slashCommandFromInput } from "./slash.js";

const facts = { version: "0.34.0", platform: "linux x64", sourceRef: "abc1234" };

function failed(over: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s1",
    title: "Fix login",
    status: "error",
    runtime: "docker",
    providerId: "anthropic",
    model: "claude-test",
    error: "TypeError: Cannot read properties of undefined (reading 'path')",
    messages: [
      { id: "m1", role: "user", content: "Fix the login page", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "m2",
        role: "assistant",
        content: "Reading files",
        createdAt: "2026-01-01T00:00:01Z",
        toolCalls: [
          {
            id: "t1",
            name: "read_file",
            arguments: { path: "src/app.ts" },
            error: "ENOENT: no such file",
            startedAt: "2026-01-01T00:00:01Z",
          },
        ],
      },
      {
        id: "m3",
        role: "assistant",
        content: "hidden note",
        hidden: true,
        createdAt: "2026-01-01T00:00:02Z",
      },
    ],
    ...over,
  } as AgentSession;
}

describe("buildLocusFixPrompt", () => {
  it("puts triage before any fix and carries the failed run's evidence", () => {
    const prompt = buildLocusFixPrompt({
      facts,
      session: failed(),
      trace: [
        { t: "2026-01-01T00:00:00Z", kind: "turn.start", sessionId: "s1" },
        {
          t: "2026-01-01T00:00:01Z",
          kind: "tool.result",
          sessionId: "s1",
          name: "read_file",
          ok: true,
        },
        { t: "2026-01-01T00:00:02Z", kind: "error", sessionId: "s1", detail: "turn crashed" },
      ],
      note: "It worked yesterday",
    });
    expect(prompt.indexOf("Triage first")).toBeLessThan(prompt.indexOf("Write a failing test"));
    expect(prompt).toContain("If it is **not** a Locus bug, stop. Do not change code.");
    expect(prompt).toContain("Locus version: 0.34.0");
    expect(prompt).toContain("Source checkout: abc1234");
    expect(prompt).toContain("Runtime: docker");
    expect(prompt).toContain("Provider / model: anthropic / claude-test");
    expect(prompt).toContain("reading 'path'");
    expect(prompt).toContain('read_file({"path":"src/app.ts"}) → ENOENT: no such file');
    expect(prompt).toContain("It worked yesterday");
    expect(prompt).toContain("turn crashed");
    // Successful tool results are noise; hidden messages are not the operator's transcript.
    expect(prompt).not.toContain("tool.result");
    expect(prompt).not.toContain("hidden note");
  });

  it("redacts secrets and keeps evidence inside its fence", () => {
    const prompt = buildLocusFixPrompt({
      facts,
      error: "401 with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 ```oops```",
    });
    expect(prompt).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(prompt).toContain("````\n");
  });

  it("works without a session from raw error and context", () => {
    const prompt = buildLocusFixPrompt({
      facts,
      error: "Slack reviewer crashed",
      context: "step 3: tool failed",
      source: "Slack reviewer run",
    });
    expect(prompt).toContain("Source: Slack reviewer run");
    expect(prompt).toContain("step 3: tool failed");
    expect(prompt).not.toContain("- Agent:");
  });
});

describe("sessionFailureText / canFixLocusFailure", () => {
  it("prefers session.error, then the last failed tool", () => {
    expect(sessionFailureText(failed())).toContain("TypeError");
    expect(sessionFailureText(failed({ error: undefined }))).toBe(
      "read_file: ENOENT: no such file",
    );
    expect(sessionFailureText(failed({ error: undefined, messages: [] }))).toBeUndefined();
  });

  it("is true for errored agents or a failed tool", () => {
    expect(canFixLocusFailure(failed())).toBe(true);
    expect(canFixLocusFailure(failed({ status: "idle", error: undefined, messages: [] }))).toBe(
      false,
    );
  });
});

describe("locusFixTitle", () => {
  it("names the failed agent, else the first error line", () => {
    expect(locusFixTitle({ title: "Fix login" })).toBe("Fix Locus: Fix login");
    expect(locusFixTitle({ error: "boom\nstack" })).toBe("Fix Locus: boom");
    expect(locusFixTitle({})).toBe("Fix Locus: failed run");
  });
});

describe("/fix-locus", () => {
  it("parses an optional note", () => {
    expect(parseFixLocusCommand("/fix-locus")).toBeNull();
    expect(parseFixLocusCommand("  /fix-locus hangs on boot ")).toBe("hangs on boot");
    expect(parseFixLocusCommand("/fix-locusx")).toBeUndefined();
    expect(parseFixLocusCommand("fix locus")).toBeUndefined();
  });

  it("is a slash command on every runtime", () => {
    for (const runtime of ["vm", "docker", "host"] as const) {
      expect(slashCommandFromInput("/fix-locus", runtime)?.id).toBe("fix-locus");
    }
  });
});
