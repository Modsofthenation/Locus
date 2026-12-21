import { describe, expect, it } from "vitest";
import type { AgentSession, ToolCall } from "@locus/shared";
import { sessionVerdict, swarmTodayOutcomes, todaySummary } from "./swarmOutcomes";

const now = Date.parse("2026-06-01T12:00:00.000Z");
const at = (ms: number) => new Date(now - ms).toISOString();

function chat(id: string, calls: ToolCall[] = [], over: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    title: "Fix the total",
    status: "idle",
    model: "m",
    messages: [
      { id: "u", role: "user", content: "go", createdAt: at(60_000) },
      ...(calls.length
        ? [{ id: "t", role: "assistant", content: "", createdAt: at(50_000), toolCalls: calls }]
        : []),
      { id: "r", role: "assistant", content: "## Done\nAll good", createdAt: at(10_000) },
    ],
    createdAt: at(60_000),
    updatedAt: at(10_000),
    ...over,
  } as AgentSession;
}
const exec = (command: string, result: string): ToolCall => ({
  id: `c-${command}-${result}`,
  name: "exec",
  arguments: { command },
  startedAt: at(40_000),
  finishedAt: at(30_000),
  result,
});
const write: ToolCall = {
  id: "w",
  name: "file_write",
  arguments: { path: "src/total.ts", content: "x" },
  startedAt: at(45_000),
  finishedAt: at(44_000),
  result: "ok",
};

describe("swarm outcomes", () => {
  it("judges a run by evidence", () => {
    expect(sessionVerdict(chat("a"))).toBe("unchanged");
    expect(sessionVerdict(chat("b", [write]))).toBe("changed");
    expect(sessionVerdict(chat("c", [write, exec("npm test", "exit code: 0")]))).toBe("verified");
    expect(sessionVerdict(chat("d", [exec("npm test", "exit code: 1")]))).toBe("failed");
    expect(sessionVerdict(chat("e", [], { status: "error", error: "boom" }))).toBe("failed");
    expect(sessionVerdict(chat("f", [], { status: "running" }))).toBeUndefined();
    expect(sessionVerdict(chat("g", [], { title: "Sample race: fix the receipt" }))).toBe("missed");
  });

  it("never reports success without it", () => {
    const quiet = swarmTodayOutcomes([chat("a"), chat("b"), chat("c")], [], now);
    expect(todaySummary(quiet)).toEqual({
      value: "3 finished",
      sub: "0 verified · No changes in 3",
      tone: "neutral",
    });
    const mixed = swarmTodayOutcomes(
      [chat("a", [write, exec("npm test", "exit code: 0")]), chat("b", [write])],
      [],
      now,
    );
    expect(todaySummary(mixed)).toEqual({
      value: "2 finished",
      sub: "1 verified · 1 changed, not tested",
      tone: "good",
    });
    expect(todaySummary(swarmTodayOutcomes([], [], now))).toMatchObject({
      value: "0 finished",
      tone: "neutral",
    });
  });
});
