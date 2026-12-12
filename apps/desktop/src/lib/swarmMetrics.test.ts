import { describe, expect, it } from "vitest";
import type { AgentSession, AutomationRun, ChatMessage } from "@locus/shared";
import type { SwarmRun } from "./agentSwarm";
import {
  collisionLinks,
  swarmHistory,
  formatDuration,
  formatSpend,
  formatTokens,
  notePeak,
  readPeak,
  swarmLinks,
  swarmPulse,
  swarmToday,
  swarmTotals,
} from "./swarmMetrics";

const NOW = new Date(2026, 0, 1, 12, 0, 0).getTime();
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function session(over: Partial<AgentSession>): AgentSession {
  return {
    id: "s",
    title: "Fix login",
    status: "running",
    model: "m",
    messages: [],
    createdAt: at(3_600_000),
    updatedAt: at(1000),
    ...over,
  } as AgentSession;
}

function msg(over: Partial<ChatMessage>): ChatMessage {
  return { id: "m", role: "assistant", content: "", createdAt: at(60_000), ...over } as ChatMessage;
}

function row(over: Partial<SwarmRun>): SwarmRun {
  return {
    key: "session:a",
    kind: "agent",
    range: 0,
    title: "A",
    phase: "tool",
    trail: [],
    subagents: 0,
    since: at(60_000),
    meta: [],
    ...over,
  };
}

describe("swarmPulse", () => {
  it("buckets recent tool calls by lane and leaves out old ones", () => {
    const pulse = swarmPulse(
      [
        session({
          messages: [
            msg({
              toolCalls: [
                { id: "1", name: "file_read", arguments: {}, startedAt: at(10_000) },
                { id: "2", name: "apply_patch", arguments: {}, startedAt: at(20_000) },
                { id: "3", name: "file_read", arguments: {}, startedAt: at(10 * 60_000) },
              ],
            }),
          ],
        }),
        session({ id: "stale", updatedAt: at(60 * 60_000), messages: [] }),
      ],
      NOW,
    );
    expect(pulse.total).toBe(2);
    expect(pulse.perMin).toBeCloseTo(0.4);
    expect(pulse.mix.read).toBe(1);
    expect(pulse.mix.edit).toBe(1);
    expect(pulse.buckets).toHaveLength(20);
    // 15s buckets: 10s ago is in the last, 20s ago in the one before.
    expect(pulse.buckets.at(-1)!.total).toBe(1);
    expect(pulse.buckets.at(-2)!.lanes.edit).toBe(1);
  });
});

describe("swarmTotals", () => {
  it("adds up spend, burn, waits and models", () => {
    const totals = swarmTotals(
      [
        row({
          key: "a",
          model: "opus",
          stats: { usd: 1, burnUsdPerMin: 0.1, burnTokensPerMin: 1000 },
        }),
        row({ key: "b", model: "opus", stats: { usd: 0.5 } }),
        row({
          key: "c",
          model: "haiku",
          phase: "needs-you",
          stats: { waitingSince: at(120_000), waitReason: "question" },
        }),
        row({ key: "d", model: "old", phase: "done" }),
      ],
      NOW,
    );
    expect(totals.usd).toBeCloseTo(1.5);
    expect(totals.burnUsdPerMin).toBeCloseTo(0.1);
    expect(totals.burnTokensPerMin).toBe(1000);
    expect(totals).toMatchObject({ waiting: 1, waitMs: 120_000, longestWaitMs: 120_000 });
    expect(totals.models).toEqual([
      { model: "opus", runs: 2, usd: 1.5 },
      { model: "haiku", runs: 1 },
    ]);
  });
});

describe("swarmToday", () => {
  it("counts what finished, failed and opened a PR today", () => {
    const today = swarmToday(
      [
        session({ id: "ok", status: "idle", messages: [msg({ content: "Done, all green." })] }),
        session({ id: "bad", status: "error", error: "boom" }),
        session({ id: "pr", status: "running", pull: { number: 1, url: "u", title: "t" } }),
        session({ id: "old", status: "error", updatedAt: at(48 * 3_600_000) }),
      ],
      [
        {
          id: "r",
          automationId: "j",
          status: "succeeded",
          startedAt: at(5000),
          finishedAt: at(1000),
        },
      ] as AutomationRun[],
      NOW,
    );
    expect(today).toEqual({ finished: 2, failed: 1, pulls: 1, successRate: 2 / 3 });
  });
});

describe("peak", () => {
  it("keeps today's highest count and starts over tomorrow", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(notePeak(3, NOW, storage)).toBe(3);
    expect(notePeak(2, NOW, storage)).toBe(3);
    expect(readPeak(NOW, storage)).toBe(3);
    expect(readPeak(NOW + 86_400_000, storage)).toBe(0);
  });
});

describe("swarmLinks", () => {
  it("links a teammate's recent message in another chat, once per pair", () => {
    const rows = [row({ key: "session:lead" }), row({ key: "session:dev" })];
    const links = swarmLinks(
      [
        session({
          id: "lead",
          messages: [
            msg({
              speaker: { sessionId: "dev", displayName: "Dev" },
              teamEvent: "handoff",
              createdAt: at(5000),
            }),
            msg({ speaker: { sessionId: "dev", displayName: "Dev" }, createdAt: at(4000) }),
            msg({ speaker: { sessionId: "ghost", displayName: "G" }, createdAt: at(3000) }),
          ],
        }),
        session({
          id: "dev",
          messages: [
            msg({ speaker: { sessionId: "lead", displayName: "Lead" }, createdAt: at(5 * 60_000) }),
          ],
        }),
      ],
      rows,
      NOW,
    );
    expect(links).toEqual([
      { from: "session:dev", to: "session:lead", kind: "message", at: at(4000) },
    ]);
  });
});

describe("formatting", () => {
  it("formats spend, tokens and durations", () => {
    expect(formatSpend(0)).toBe("$0");
    expect(formatSpend(0.0004)).toBe("<$0.001");
    expect(formatSpend(0.042)).toBe("$0.042");
    expect(formatSpend(1.837)).toBe("$1.84");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(12_400)).toBe("12k");
    expect(formatTokens(1_200_000)).toBe("1.2M");
    expect(formatDuration(850)).toBe("850ms");
    expect(formatDuration(4200)).toBe("4.2s");
    expect(formatDuration(130_000)).toBe("2m 10s");
  });
});

describe("swarmHistory", () => {
  it("lists chats and job runs that ended in the last hour, oldest first", () => {
    const entries = swarmHistory({
      now: NOW,
      sessions: [
        session({
          id: "ok",
          status: "idle",
          pull: { number: 7 } as AgentSession["pull"],
          messages: [
            msg({ role: "user", content: "go", createdAt: at(20 * 60_000) }),
            msg({ content: "All done", createdAt: at(10 * 60_000) }),
          ],
        }),
        session({ id: "bad", status: "error", error: "boom", updatedAt: at(5 * 60_000) }),
        session({
          id: "old",
          status: "idle",
          messages: [msg({ content: "Done", createdAt: at(2 * 3_600_000) })],
        }),
        session({ id: "live" }),
      ],
      runs: [
        {
          id: "r1",
          automationId: "j",
          status: "succeeded",
          startedAt: at(40 * 60_000),
          finishedAt: at(30 * 60_000),
        } as AutomationRun,
      ],
      automations: [{ id: "j", name: "Nightly" } as never],
    });
    expect(entries.map((e) => [e.key, e.ok])).toEqual([
      ["run:r1", true],
      ["session:ok", true],
      ["session:bad", false],
    ]);
    expect(entries[0]!.title).toBe("Nightly");
    expect(entries[1]).toMatchObject({ pull: 7, detail: "All done", start: NOW - 20 * 60_000 });
  });
});

describe("collisionLinks", () => {
  it("joins each pair of runs editing the same file once", () => {
    const rows = [
      row({ key: "a", stats: { collisions: [{ path: "x.ts", with: "B", withKey: "b" }] } }),
      row({ key: "b", stats: { collisions: [{ path: "x.ts", with: "A", withKey: "a" }] } }),
      row({ key: "c", stats: { collisions: [{ path: "y.ts", with: "Gone", withKey: "z" }] } }),
    ];
    expect(collisionLinks(rows)).toEqual([{ from: "a", to: "b", path: "x.ts" }]);
  });
});
