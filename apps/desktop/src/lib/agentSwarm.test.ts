import { describe, expect, it } from "vitest";
import type { AgentSession, Automation, AutomationRun, ChatMessage } from "@locus/shared";
import {
  buildSwarm,
  filterSwarm,
  formatElapsed,
  swarmLabel,
  readSwarmHidden,
  rosterOrder,
  toolLane,
  writeSwarmHidden,
} from "./agentSwarm";

const NOW = Date.parse("2026-01-01T00:10:00.000Z");

function session(over: Partial<AgentSession>): AgentSession {
  return {
    id: "s",
    title: "Fix login",
    status: "running",
    model: "m",
    messages: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:09:00.000Z",
    ...over,
  } as AgentSession;
}

function msg(over: Partial<ChatMessage>): ChatMessage {
  return {
    id: "m",
    role: "assistant",
    content: "",
    createdAt: "2026-01-01T00:05:00.000Z",
    ...over,
  } as ChatMessage;
}

const call = (id: string, name: string, args: Record<string, unknown>, finished = true) => ({
  id,
  name,
  arguments: args,
  startedAt: "2026-01-01T00:06:00.000Z",
  finishedAt: finished ? "2026-01-01T00:06:01.000Z" : undefined,
});

describe("toolLane", () => {
  it("sorts tool calls into lanes, catching test commands", () => {
    expect(toolLane("Read", {})).toBe("read");
    expect(toolLane("grep", {})).toBe("search");
    expect(toolLane("apply_patch", {})).toBe("edit");
    expect(toolLane("exec", { command: "ls -la" })).toBe("shell");
    expect(toolLane("Bash", { command: "npx vitest run" })).toBe("test");
    expect(toolLane("browser_navigate", {})).toBe("web");
    expect(toolLane("spawn_agent", {})).toBe("agent");
    expect(toolLane("remember", {})).toBe("other");
  });
});

describe("buildSwarm", () => {
  it("turns a running agent into a body with a trail, progress, and the open tool's lane", () => {
    const rows = buildSwarm({
      now: NOW,
      waitingIds: new Set(),
      sessions: [
        session({
          id: "a",
          taskList: [
            { id: "1", text: "Read", status: "done" },
            { id: "2", text: "Patch", status: "in_progress" },
          ],
          subagents: [{ id: "x", task: "t", status: "running" }],
          messages: [
            msg({ role: "user", content: "go", createdAt: "2026-01-01T00:04:00.000Z" }),
            msg({
              toolCalls: [call("c1", "file_read", { path: "a.ts" }), call("c2", "apply_patch", {})],
            }),
            msg({ toolCalls: [call("c3", "exec", { command: "npm test" }, false)] }),
          ],
        }),
      ],
    });
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      key: "session:a",
      range: 0,
      phase: "testing",
      lane: "test",
      progress: { done: 1, total: 2 },
      subagents: 1,
      since: "2026-01-01T00:04:00.000Z",
      target: { type: "session", id: "a" },
    });
    expect(row!.trail.map((bead) => bead.lane)).toEqual(["read", "edit", "test"]);
  });

  it("places reviews, Slack reviews, and jobs at their own range and skips idle chats", () => {
    const runs = [
      {
        id: "r1",
        automationId: "j",
        status: "running",
        trigger: "schedule",
        startedAt: "2026-01-01T00:08:00.000Z",
      },
      {
        id: "r2",
        automationId: "j",
        status: "succeeded",
        trigger: "manual",
        startedAt: "2025-12-31T00:00:00.000Z",
        finishedAt: "2025-12-31T00:01:00.000Z",
      },
      {
        id: "r3",
        automationId: "j",
        status: "running",
        trigger: "manual",
        sessionId: "rev",
        startedAt: "2026-01-01T00:08:00.000Z",
      },
    ] as AutomationRun[];
    const rows = buildSwarm({
      now: NOW,
      waitingIds: new Set(["wait"]),
      sessions: [
        session({ id: "rev", kind: "review" }),
        session({ id: "idle", status: "idle", updatedAt: "2025-01-01T00:00:00.000Z" }),
        session({ id: "wait", status: "idle" }),
        session({ id: "gone", archived: true }),
      ],
      slackActive: [
        {
          reviewerId: "bot",
          pr: "acme#4",
          url: "u",
          kind: "review",
          status: "queued",
          since: "2026-01-01T00:09:00.000Z",
        },
        {
          reviewerId: "bot",
          pr: "dry",
          url: "d",
          kind: "review",
          status: "running",
          since: "2026-01-01T00:09:00.000Z",
          dryRun: true,
        },
      ],
      runs,
      automations: [{ id: "j", name: "Nightly" } as Automation],
    });
    expect(rows.map((row) => [row.key, row.range, row.phase])).toEqual([
      ["session:wait", 0, "needs-you"],
      ["session:rev", 1, "reviewing"],
      ["slack:bot:u:review", 1, "queued"],
      ["run:r1", 2, "tool"],
    ]);
  });

  it("keeps a just-finished chat in the swarm briefly, then lets it go", () => {
    const done = session({
      id: "d",
      status: "idle",
      messages: [msg({ content: "All green.", createdAt: "2026-01-01T00:09:30.000Z" })],
    });
    expect(buildSwarm({ now: NOW, waitingIds: new Set(), sessions: [done] })[0]).toMatchObject({
      phase: "done",
      activity: "All green.",
    });
    expect(buildSwarm({ now: NOW + 5 * 60_000, waitingIds: new Set(), sessions: [done] })).toEqual(
      [],
    );
  });
});

describe("roster helpers", () => {
  const rows = buildSwarm({
    now: NOW,
    waitingIds: new Set(["w"]),
    sessions: [
      session({ id: "a", kind: "review" }),
      session({ id: "w", status: "idle" }),
      session({ id: "e", status: "error", error: "boom" }),
    ],
  });

  it("tags parallel attempts by role and model so alike titles stay apart", () => {
    const rows = buildSwarm({
      now: NOW,
      waitingIds: new Set(),
      sessions: [
        session({
          id: "r2",
          title: "Sample race: fix the receipt · 2 OpenAI",
          model: "gpt-4.1",
          compare: { groupId: "g", kind: "workers", role: "2", memberIds: [], parentId: "p" },
        }),
        session({ id: "solo", title: "Fix login" }),
      ],
    });
    expect(rows.find((row) => row.key === "session:r2")?.tag).toBe("#2 · gpt-4.1");
    expect(rows.find((row) => row.key === "session:solo")?.tag).toBeUndefined();
  });

  it("puts what needs you first", () => {
    expect(rosterOrder(rows).map((row) => row.key)).toEqual([
      "session:w",
      "session:e",
      "session:a",
    ]);
  });

  it("filters by range", () => {
    expect(filterSwarm(rows, "reviews").map((row) => row.key)).toEqual(["session:a"]);
    expect(filterSwarm(rows, "all")).toHaveLength(3);
  });

  it("formats elapsed time and a readable label", () => {
    expect(formatElapsed("2026-01-01T00:09:55.000Z", NOW)).toBe("5s");
    expect(formatElapsed("2026-01-01T00:05:50.000Z", NOW)).toBe("4m 10s");
    expect(formatElapsed("2025-12-31T22:05:00.000Z", NOW)).toBe("2h 05m");
    expect(
      swarmLabel(
        rows.find((row) => row.key === "session:w")!,
        NOW,
      ),
    ).toBe("Fix login · Needs you · Waiting for your answer · 1m 00s");
  });

  it("remembers whether the swarm is hidden", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(readSwarmHidden(storage)).toBe(false);
    writeSwarmHidden(true, storage);
    expect(readSwarmHidden(storage)).toBe(true);
  });
});

describe("run stats", () => {
  const rates = () => ({ inputUsdPerMillion: 3, outputUsdPerMillion: 15 });

  it("reads spend, burn, context, calls, files, PR, subagents and processes off the chat", () => {
    const [row] = buildSwarm({
      now: NOW,
      waitingIds: new Set(),
      rates,
      sessions: [
        session({
          id: "a",
          usage: { inputTokens: 1_000_000, outputTokens: 100_000 },
          context: {
            window: 200_000,
            used: 170_000,
            reserved: 0,
            charsPerToken: 4,
            measured: true,
            parts: [],
          },
          pull: {
            number: 42,
            url: "https://github.com/o/r/pull/42",
            title: "Fix",
            checkState: "failure",
          },
          subagents: [
            { id: "x", task: "scan", status: "done", inputTokens: 900, outputTokens: 100 },
            { id: "y", task: "hunt", status: "done", inputTokens: 4000, outputTokens: 1000 },
          ],
          backgroundProcesses: [
            { pid: 1, command: "npm run dev", startedAt: "2026-01-01T00:05:00.000Z" },
          ],
          messages: [
            msg({ role: "user", content: "go", createdAt: "2026-01-01T00:05:00.000Z" }),
            msg({
              usage: { inputTokens: 100_000, outputTokens: 10_000 },
              toolCalls: [
                call("c1", "file_read", { path: "a.ts" }),
                call("c2", "file_read", { path: "b.ts" }),
                { ...call("c3", "exec", { command: "ls" }), error: "boom" },
                call("c4", "apply_patch", { patch: "*** Update File: src/x.ts\n@@" }),
              ],
            }),
            msg({ compact: { dropped: 3 }, createdAt: "2026-01-01T00:07:00.000Z" }),
          ],
        }),
      ],
    });
    const stats = row!.stats!;
    expect(stats.usd).toBeCloseTo(3 + 1.5);
    // 0.3 + 0.15 = $0.45 over 5 minutes of this turn.
    expect(stats.burnUsdPerMin).toBeCloseTo(0.09);
    expect(stats.turnTokens).toBe(110_000);
    expect(stats.context).toEqual({ pct: 85, used: 170_000, window: 200_000 });
    expect(stats.compactedAt).toBe("2026-01-01T00:07:00.000Z");
    expect(stats.calls).toEqual({ total: 4, failed: 1, avgMs: 1000 });
    expect(stats.files).toEqual({ read: 2, edited: 1, editedPaths: ["src/x.ts"] });
    expect(stats.pull).toMatchObject({ number: 42, checks: "failure" });
    expect(stats.subagentTokens).toEqual({ total: 6000, top: { task: "hunt", tokens: 5000 } });
    expect(stats.processes).toBe(1);
    expect(row!.trail.map((bead) => bead.status)).toEqual(["ok", "ok", "failed", "ok"]);
  });

  it("flags a slow open call and tells an approval apart from a question", () => {
    const slow = session({
      id: "slow",
      messages: [
        msg({ role: "user", content: "go", createdAt: "2026-01-01T00:05:00.000Z" }),
        msg({ toolCalls: [call("c1", "exec", { command: "npm run build" }, false)] }),
      ],
    });
    const asking = session({
      id: "ask",
      messages: [
        msg({ role: "user", content: "go", createdAt: "2026-01-01T00:05:00.000Z" }),
        msg({
          toolCalls: [
            { ...call("c1", "exec", { command: "rm -rf dist" }, false), approval: "needed" },
          ],
        }),
      ],
    });
    const question = session({
      id: "q",
      status: "idle",
      messages: [msg({ content: "Which one?", createdAt: "2026-01-01T00:08:00.000Z" })],
    });
    const rows = buildSwarm({
      now: NOW,
      waitingIds: new Set(["ask", "q"]),
      sessions: [slow, asking, question],
    });
    const by = (id: string) => rows.find((row) => row.key === `session:${id}`)!;
    expect(by("slow").stats?.slow).toMatchObject({ ms: 4 * 60_000 });
    expect(by("ask").stats).toMatchObject({
      waitReason: "approval",
      waitingSince: "2026-01-01T00:06:00.000Z",
    });
    expect(by("ask").stats?.slow).toBeUndefined();
    expect(by("ask").activity).toContain("Waiting for approval · exec · rm -rf dist");
    expect(by("q").stats).toMatchObject({
      waitReason: "question",
      waitingSince: "2026-01-01T00:08:00.000Z",
    });
  });

  it("flags two live runs editing the same file in the same folder, not in separate ones", () => {
    const editing = (id: string, hostDir?: string) =>
      session({
        id,
        title: id,
        hostDir,
        messages: [
          msg({ role: "user", content: "go", createdAt: "2026-01-01T00:05:00.000Z" }),
          msg({ toolCalls: [call(`${id}1`, "file_write", { path: "src/a.ts" })] }),
        ],
      });
    const rows = buildSwarm({
      now: NOW,
      waitingIds: new Set(),
      sessions: [
        editing("one", "/repo"),
        editing("two", "/repo"),
        editing("three", "/other"),
        editing("vm"),
      ],
    });
    const by = (id: string) => rows.find((row) => row.key === `session:${id}`)!;
    expect(by("one").stats?.collisions).toEqual([
      { path: "src/a.ts", with: "two", withKey: "session:two" },
    ]);
    expect(by("two").stats?.collisions).toEqual([
      { path: "src/a.ts", with: "one", withKey: "session:one" },
    ]);
    expect(by("three").stats?.collisions).toBeUndefined();
    expect(by("vm").stats?.collisions).toBeUndefined();
  });

  it("times each finished call and notes the latest sign of life", () => {
    const rows = buildSwarm({
      now: NOW,
      waitingIds: new Set(),
      sessions: [
        session({
          messages: [
            msg({ role: "user", content: "go", createdAt: "2026-01-01T00:05:00.000Z" }),
            msg({
              createdAt: "2026-01-01T00:05:30.000Z",
              toolCalls: [
                call("c1", "Read", { path: "a.ts" }),
                call("c2", "Bash", { command: "ls" }, false),
              ],
            }),
          ],
        }),
      ],
    });
    const row = rows[0]!;
    expect(row.trail.map((bead) => bead.ms)).toEqual([1000, undefined]);
    expect(row.trail[1]!.at).toBe("2026-01-01T00:06:00.000Z");
    expect(row.stats?.lastActivityAt).toBe("2026-01-01T00:06:01.000Z");
  });
});
