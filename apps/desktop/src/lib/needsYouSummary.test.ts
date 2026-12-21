import { describe, expect, it } from "vitest";
import type { AgentSession } from "@locus/shared";
import { needsYouIn, selectNeedsYou } from "./needsYouSummary";

function attempt(id: string, over: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    title: "Sample race: fix the receipt",
    status: "idle",
    model: "qwen2.5",
    messages: [
      {
        id: "m",
        role: "assistant",
        content: "",
        createdAt: "2026-01-01T00:00:00.000Z",
        toolCalls: [
          {
            id: "call_0",
            name: "exec",
            arguments: { command: "npm test" },
            startedAt: "2026-01-01T00:00:00.000Z",
            approval: "needed",
          },
        ],
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  } as AgentSession;
}

describe("selectNeedsYou", () => {
  it("counts three attempts waiting on the same call id as three", () => {
    const sessions = [attempt("a"), attempt("b"), attempt("c"), attempt("d", { messages: [] })];
    const needs = selectNeedsYou({ sessions });
    expect(needs.count).toBe(3);
    expect([...needs.sessionIds]).toEqual(["a", "b", "c"]);
    expect(needs.rows.map((row) => row.callId)).toEqual(["call_0", "call_0", "call_0"]);
    expect(needsYouIn(needs, sessions.slice(0, 2))).toBe(2);
  });
});
