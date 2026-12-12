import { describe, expect, it } from "vitest";
import type { AgentSession, ChatMessage } from "@locus/shared";
import { recordSkippedForSteer, STEER_SKIPPED_TOOL_NOTE } from "./agentLoop.js";

describe("recordSkippedForSteer", () => {
  it("keeps the round's tool calls and answers each with a not-run note", async () => {
    const reply: ChatMessage = {
      id: "r1",
      role: "assistant",
      content: "Let me look.",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const session = { messages: [reply] } as unknown as AgentSession;
    const appended: ChatMessage[] = [];
    const svc = {
      store: {
        mutateSession: async (_id: string, fn: (s: AgentSession) => void) => fn(session),
      },
      appendMessage: async (_id: string, message: ChatMessage) => {
        appended.push(message);
      },
    } as unknown as Parameters<typeof recordSkippedForSteer>[0];
    await recordSkippedForSteer(svc, "s1", "r1", [
      { id: "c1", name: "file_read", arguments: { path: "a.ts" }, startedAt: "t" },
      { id: "c2", name: "exec", arguments: { command: "npm test" }, startedAt: "t" },
    ]);
    expect(reply.toolCalls?.map((call) => [call.id, call.error])).toEqual([
      ["c1", STEER_SKIPPED_TOOL_NOTE],
      ["c2", STEER_SKIPPED_TOOL_NOTE],
    ]);
    expect(reply.toolCalls?.every((call) => call.finishedAt)).toBe(true);
    expect(appended.map((m) => [m.role, m.toolCallId, m.content])).toEqual([
      ["tool", "c1", STEER_SKIPPED_TOOL_NOTE],
      ["tool", "c2", STEER_SKIPPED_TOOL_NOTE],
    ]);
  });
});
