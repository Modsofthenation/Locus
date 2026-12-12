import { describe, expect, it } from "vitest";
import type { AgentSession } from "@locus/shared";
import { canSteer, swarmAsk } from "./swarmActions";

function session(over: Partial<AgentSession>, calls: unknown[] = []): AgentSession {
  return {
    id: "s",
    title: "Fix login",
    status: "idle",
    model: "m",
    messages: [
      {
        id: "m",
        role: "assistant",
        content: "",
        createdAt: "2026-01-01T00:00:00.000Z",
        toolCalls: calls,
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  } as AgentSession;
}

const pending = (id: string, name: string, args: Record<string, unknown>) => ({
  id,
  name,
  arguments: args,
  startedAt: "2026-01-01T00:00:00.000Z",
  approval: "needed",
});

describe("swarmAsk", () => {
  it("finds a tool call to approve", () => {
    expect(
      swarmAsk(session({}, [pending("c1", "exec", { command: "rm -rf dist" })])),
    ).toMatchObject({ type: "approval", callId: "c1" });
  });

  it("finds a single question with its choices, or a form to answer in the chat", () => {
    expect(
      swarmAsk(
        session({}, [
          pending("q1", "ask_user", { question: "Which DB?", choices: ["pg", "sqlite"] }),
        ]),
      ),
    ).toEqual({
      type: "question",
      callId: "q1",
      question: "Which DB?",
      choices: ["pg", "sqlite"],
      allowFreeText: false,
    });
    expect(
      swarmAsk(
        session({}, [
          pending("q2", "ask_user", { questions: [{ question: "One?" }, { question: "Two?" }] }),
        ]),
      ),
    ).toEqual({ type: "form", callId: "q2", count: 2 });
  });

  it("offers a reply to a needs-a-human stop, and nothing otherwise", () => {
    expect(swarmAsk(session({ needsHuman: "Need the API key" }))).toEqual({
      type: "reply",
      reason: "Need the API key",
    });
    expect(swarmAsk(session({}))).toBeUndefined();
    expect(swarmAsk(undefined)).toBeUndefined();
  });

  it("steers only a chat mid-turn", () => {
    expect(canSteer(session({ status: "running" }))).toBe(true);
    expect(canSteer(session({ status: "idle" }))).toBe(false);
    expect(canSteer(session({ status: "running", archived: true }))).toBe(false);
  });
});
