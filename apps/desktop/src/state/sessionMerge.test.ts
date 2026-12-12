import { describe, expect, it } from "vitest";
import type { AgentSession, ChatMessage, ToolCall } from "@locus/shared";
import { mergeSession, reuseChatMessage, sameChatMessage } from "./sessionMerge";

function call(over: Partial<ToolCall> = {}): ToolCall {
  return {
    id: "c1",
    name: "shell",
    arguments: { cmd: "ls" },
    startedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function msg(over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    role: "assistant",
    content: "hello",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function session(messages: ChatMessage[], over: Partial<AgentSession> = {}): AgentSession {
  return { id: "s1", title: "t", messages, status: "idle", ...over } as AgentSession;
}

describe("sameChatMessage", () => {
  it("treats structurally equal snapshots as the same", () => {
    const a = msg({ toolCalls: [call()], attachments: [] });
    const b = msg({ toolCalls: [call()], attachments: [] });
    expect(sameChatMessage(a, b)).toBe(true);
  });

  it("notices content, thinking, finish and tool changes", () => {
    const base = msg({ toolCalls: [call()] });
    expect(sameChatMessage(base, { ...base, content: "hello!" })).toBe(false);
    expect(sameChatMessage(base, { ...base, thinking: "hm" })).toBe(false);
    expect(sameChatMessage(base, msg({ toolCalls: [call({ finishedAt: "x" })] }))).toBe(false);
    expect(sameChatMessage(base, msg({ toolCalls: [call({ result: "out" })] }))).toBe(false);
    expect(sameChatMessage(base, msg({ toolCalls: [call({ approval: "needed" })] }))).toBe(false);
    expect(sameChatMessage(base, msg({ toolCalls: [call(), call({ id: "c2" })] }))).toBe(false);
    expect(
      sameChatMessage(
        msg({ attachments: [] }),
        msg({ attachments: [{ name: "a", mime: "text/plain", bytes: 1, storedName: "a" }] }),
      ),
    ).toBe(false);
  });
});

describe("reuseChatMessage", () => {
  it("keeps unchanged tool calls when only content changed", () => {
    const first = call();
    const prev = msg({ toolCalls: [first] });
    const next = reuseChatMessage(prev, msg({ content: "hello world", toolCalls: [call()] }));
    expect(next).not.toBe(prev);
    expect(next.toolCalls).toBe(prev.toolCalls);
  });

  it("keeps unchanged calls inside a changed array", () => {
    const first = call();
    const prev = msg({ toolCalls: [first] });
    const next = reuseChatMessage(prev, msg({ toolCalls: [call(), call({ id: "c2" })] }));
    expect(next.toolCalls).not.toBe(prev.toolCalls);
    expect(next.toolCalls?.[0]).toBe(first);
  });
});

describe("mergeSession identity", () => {
  it("reuses message objects and the array when nothing changed", () => {
    const prev = session([msg(), msg({ id: "m2", role: "user", content: "hi" })]);
    const next = session([msg(), msg({ id: "m2", role: "user", content: "hi" })], {
      title: "renamed",
    });
    const merged = mergeSession(prev, next);
    expect(merged.title).toBe("renamed");
    expect(merged.messages).toBe(prev.messages);
  });

  it("replaces only the message that changed", () => {
    const prev = session([msg(), msg({ id: "m2", toolCalls: [call()] })]);
    const next = session([
      msg(),
      msg({ id: "m2", toolCalls: [call({ finishedAt: "2026-01-01T00:00:01.000Z" })] }),
    ]);
    const merged = mergeSession(prev, next);
    expect(merged.messages[0]).toBe(prev.messages[0]);
    expect(merged.messages[1]).not.toBe(prev.messages[1]);
    expect(merged.messages[1]?.toolCalls?.[0]?.finishedAt).toBe("2026-01-01T00:00:01.000Z");
  });

  it("still prefers longer streamed local content", () => {
    const prev = session([msg({ content: "hello there" })]);
    const merged = mergeSession(prev, session([msg({ content: "hello" })]));
    expect(merged.messages[0]).toBe(prev.messages[0]);
  });

  it("reuses identities when merging a list-view snapshot", () => {
    const prev = session([msg({ toolCalls: [call({ result: "long output" })] })]);
    const next = session([msg({ toolCalls: [call({ result: "long output" })] })], {
      listView: true,
    });
    const merged = mergeSession(prev, next);
    expect(merged.messages[0]).toBe(prev.messages[0]);
  });
});
