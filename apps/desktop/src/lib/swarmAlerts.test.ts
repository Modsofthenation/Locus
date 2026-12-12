import { describe, expect, it } from "vitest";
import type { SwarmRun } from "./agentSwarm";
import {
  DEFAULT_ALERTS,
  isStalled,
  readAlertSettings,
  runAlerts,
  swarmBudget,
  writeAlertSettings,
} from "./swarmAlerts";

const NOW = Date.parse("2026-01-01T01:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

function row(over: Partial<SwarmRun>): SwarmRun {
  return {
    key: "session:a",
    kind: "agent",
    range: 0,
    title: "Fix login",
    phase: "thinking",
    trail: [],
    subagents: 0,
    since: ago(30),
    meta: [],
    ...over,
  };
}

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe("swarm alert settings", () => {
  it("defaults to a ten-minute stall and no budgets, and round-trips", () => {
    const store = memory();
    expect(readAlertSettings(store)).toEqual(DEFAULT_ALERTS);
    writeAlertSettings({ runUsd: 2, hourUsd: 10, stallMin: 5, sound: true }, store);
    expect(readAlertSettings(store)).toEqual({ runUsd: 2, hourUsd: 10, stallMin: 5, sound: true });
  });

  it("ignores junk", () => {
    const store = memory();
    store.setItem("locus.home.swarmAlerts", '{"runUsd":-1,"stallMin":"x","sound":"yes"}');
    expect(readAlertSettings(store)).toEqual(DEFAULT_ALERTS);
    store.setItem("locus.home.swarmAlerts", "{not json");
    expect(readAlertSettings(store)).toEqual(DEFAULT_ALERTS);
  });
});

describe("runAlerts", () => {
  const settings = { runUsd: 1, stallMin: 10, sound: false };

  it("warns near the budget, ahead of it at the current burn, and once over", () => {
    expect(runAlerts(row({ stats: { usd: 0.2 } }), settings, NOW)).toEqual([]);
    expect(runAlerts(row({ stats: { usd: 0.85 } }), settings, NOW)[0]).toMatchObject({
      kind: "budget",
      level: "warn",
      text: expect.stringContaining("85%"),
    });
    expect(
      runAlerts(row({ stats: { usd: 0.5, burnUsdPerMin: 0.1 } }), settings, NOW)[0],
    ).toMatchObject({ level: "warn", text: expect.stringContaining("in ~5 min") });
    expect(runAlerts(row({ stats: { usd: 1.2 } }), settings, NOW)[0]).toMatchObject({
      level: "danger",
      text: expect.stringContaining("Over budget"),
    });
  });

  it("flags a live run gone quiet, but not one in a tool call, waiting, or finished", () => {
    const quiet = { lastActivityAt: ago(12) };
    expect(isStalled(row({ stats: quiet }), settings, NOW)).toBe(true);
    expect(runAlerts(row({ stats: quiet }), settings, NOW)[0]).toMatchObject({
      kind: "stall",
      level: "warn",
    });
    expect(runAlerts(row({ stats: { lastActivityAt: ago(25) } }), settings, NOW)[0]!.level).toBe(
      "danger",
    );
    expect(isStalled(row({ stats: quiet, lane: "shell" }), settings, NOW)).toBe(false);
    expect(isStalled(row({ stats: quiet, phase: "needs-you" }), settings, NOW)).toBe(false);
    expect(isStalled(row({ stats: quiet, phase: "done" }), settings, NOW)).toBe(false);
    expect(isStalled(row({ stats: quiet }), { ...settings, stallMin: 0 }, NOW)).toBe(false);
    expect(isStalled(row({ stats: { lastActivityAt: ago(2) } }), settings, NOW)).toBe(false);
  });
});

describe("swarmBudget", () => {
  it("projects the live runs' burn over an hour", () => {
    const rows = [
      row({ stats: { burnUsdPerMin: 0.1 } }),
      row({ key: "b", stats: { burnUsdPerMin: 0.05 } }),
      row({ key: "c", phase: "done", stats: { burnUsdPerMin: 5 } }),
    ];
    expect(swarmBudget(rows, { stallMin: 10, sound: false })).toBeUndefined();
    const budget = swarmBudget(rows, { hourUsd: 10, stallMin: 10, sound: false })!;
    expect(budget.usdPerHour).toBeCloseTo(9);
    expect(budget).toMatchObject({ limit: 10, over: false, near: true });
  });
});
