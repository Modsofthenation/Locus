import { expect, it } from "vitest";
import type { ChatMessage, ToolCall } from "@locus/shared";
import { chatSubagent, currentSubagent, isChatSubagent, parentChatCalls } from "./chatSubagents";

it("refreshes an open provider card from its own reply, including missing completion", () => {
  const call: ToolCall = {
    id: "same",
    name: "context-gatherer",
    arguments: { prompt: "Find usages" },
    startedAt: "2026-01-01T00:00:00Z",
  };
  const reply: ChatMessage = {
    id: "r",
    role: "assistant",
    content: "",
    createdAt: call.startedAt,
    toolCalls: [call],
  };
  const open = chatSubagent(call, reply.id, true);
  expect(isChatSubagent(call)).toBe(true);
  expect(isChatSubagent({ ...call, arguments: {} })).toBe(false);
  expect(currentSubagent(open, undefined, [reply], false).status).toBe("unknown");
  const next = { ...reply, id: "next", toolCalls: [{ ...call, result: "another agent" }] };
  expect(currentSubagent(open, undefined, [reply, next], true).status).toBe("unknown");
  call.finishedAt = "2026-01-01T00:00:05Z";
  call.result = "Found 3 usages";
  const done = currentSubagent(open, undefined, [reply, next], true);
  expect(done.status).toBe("done");
  expect(done.messages?.at(-1)?.content).toBe(call.result);
  call.error = "failed";
  call.result = undefined;
  expect(currentSubagent(open, undefined, [reply], false)).toMatchObject({
    status: "error",
    lastLine: "failed",
  });
});

it("reconstructs only the linked transcript, even when sibling commands are identical", () => {
  const startedAt = "2026-12-14T01:00:00Z";
  const a: ToolCall = {
    id: "a",
    name: "general-task-execution",
    arguments: { prompt: "review A" },
    startedAt,
    subagentProgress: "Inspecting A",
  };
  const b = { ...a, id: "b", arguments: { prompt: "review B" } };
  const cmd: ToolCall = {
    id: "one",
    parentToolCallId: "a",
    name: "exec",
    arguments: { command: "pwd" },
    startedAt,
    finishedAt: "2026-12-14T01:02:00Z",
    result: "directory A",
  };
  const calls = [
    a,
    b,
    cmd,
    {
      ...cmd,
      id: "two",
      parentToolCallId: "b",
      result: "directory B",
      finishedAt: "2026-12-14T01:03:00Z",
    },
    { ...cmd, id: "other", parentToolCallId: undefined },
  ];
  expect(parentChatCalls(calls).map((c) => c.id)).toEqual(["a", "b", "other"]);
  const reply: ChatMessage = {
    id: "r",
    role: "assistant",
    content: "",
    createdAt: startedAt,
    toolCalls: calls,
  };
  const agent = currentSubagent(chatSubagent(a, "r", true), undefined, [reply], true);
  expect(agent.messages?.flatMap((m) => m.toolCalls ?? [])).toEqual([cmd]);
  expect(agent.messages?.at(-1)?.content).toBe("Inspecting A");
  expect(agent.providerCall?.lastActivityAt).toBe(cmd.finishedAt);
  a.finishedAt = cmd.finishedAt;
  const done = currentSubagent(agent, undefined, [reply], false);
  expect(done.messages?.at(-1)?.content).toContain("without a summary");
  expect(done.messages?.at(-1)?.role).toBe("system");
  expect(done.status).toBe("done");
});

it("keeps orphaned tools and approvals accessible and stops stale timers", () => {
  const startedAt = "2026-12-14T01:00:00Z";
  const a: ToolCall = {
    id: "a",
    name: "context-gatherer",
    arguments: { prompt: "look" },
    startedAt,
  };
  const child: ToolCall = {
    id: "one",
    name: "exec",
    parentToolCallId: "a",
    arguments: { command: "pwd" },
    startedAt,
  };
  expect(parentChatCalls([child])).toEqual([child]);
  expect(parentChatCalls([a, { ...child, approval: "needed" }])).toHaveLength(2);
  const done = chatSubagent(a, "r", false, undefined, undefined, [a, child]);
  expect(done.messages?.[1]?.content).toContain("No result reported");
  expect(done.messages?.[1]?.toolCalls).toBeUndefined();
});
