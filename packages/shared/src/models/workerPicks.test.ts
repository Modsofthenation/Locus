import { describe, expect, it } from "vitest";
import {
  WORKER_PICKS_MAX,
  addWorkerPick,
  attemptDurationMs,
  formatAttemptDuration,
  formatWorkerPickStat,
  parseWorkerPicks,
  pickEntrantKey,
  suggestWorkerMix,
  workerPickStats,
  type WorkerPickRecord,
} from "./workerPicks.js";

const claude = { providerId: "claude-code", model: "opus" };
const codex = { providerId: "codex", model: "gpt-5" };
const kiro = { providerId: "kiro", model: "auto" };

function race(
  winner: typeof claude,
  entrants: (typeof claude)[],
  repo = "/src/app",
): WorkerPickRecord {
  return { repo, at: "2026-12-01T00:00:00Z", winner, entrants };
}

describe("workerPicks", () => {
  it("counts wins and races per model in one repository", () => {
    let rows: WorkerPickRecord[] = [];
    rows = addWorkerPick(rows, race(claude, [claude, codex, kiro]));
    rows = addWorkerPick(rows, race(claude, [claude, codex]));
    rows = addWorkerPick(rows, race(codex, [claude, codex]));
    rows = addWorkerPick(rows, race(kiro, [kiro, codex], "/src/other"));
    const stats = workerPickStats(rows, "/src/app");
    expect(stats.get(pickEntrantKey(claude))).toMatchObject({ wins: 2, races: 3 });
    expect(stats.get(pickEntrantKey(codex))).toMatchObject({ wins: 1, races: 3 });
    expect(stats.get(pickEntrantKey(kiro))).toMatchObject({ wins: 0, races: 1 });
  });

  it("counts a model that ran twice in one race once", () => {
    const rows = addWorkerPick([], race(claude, [claude, claude, codex]));
    expect(rows[0]!.entrants).toEqual([claude, codex]);
    expect(workerPickStats(rows, "/src/app").get(pickEntrantKey(claude))?.races).toBe(1);
  });

  it("phrases a record", () => {
    expect(formatWorkerPickStat(undefined)).toBeUndefined();
    expect(formatWorkerPickStat({ ...claude, wins: 1, races: 1 })).toBe("Won its only race here");
    expect(formatWorkerPickStat({ ...claude, wins: 0, races: 1 })).toBe("Lost its only race here");
    expect(formatWorkerPickStat({ ...claude, wins: 3, races: 4 })).toBe("Won 3 of 4 races here");
  });

  it("suggests proven winners before lucky one-offs", () => {
    let rows: WorkerPickRecord[] = [];
    for (let i = 0; i < 4; i += 1) rows = addWorkerPick(rows, race(claude, [claude, codex]));
    rows = addWorkerPick(rows, race(codex, [claude, codex]));
    rows = addWorkerPick(rows, race(kiro, [kiro]));
    const mix = suggestWorkerMix(rows, "/src/app", 3);
    expect(mix.map((row) => row.providerId)).toEqual(["claude-code", "kiro", "codex"]);
    expect(suggestWorkerMix(rows, "/elsewhere", 3)).toEqual([]);
  });

  it("parses saved history and drops bad rows", () => {
    const good = race(claude, [claude, codex]);
    expect(parseWorkerPicks([good, { repo: 1 }, null, { ...good, winner: {} }])).toEqual([good]);
    expect(parseWorkerPicks("nope")).toEqual([]);
    const many = Array.from({ length: WORKER_PICKS_MAX + 5 }, () => good);
    expect(parseWorkerPicks(many)).toHaveLength(WORKER_PICKS_MAX);
  });

  it("measures how long an attempt worked", () => {
    const messages = [
      { createdAt: "2026-12-01T00:00:00Z" },
      { createdAt: "2026-12-01T00:03:20Z" },
      {},
    ];
    expect(attemptDurationMs(messages, false)).toBe(200_000);
    expect(attemptDurationMs(messages, true, Date.parse("2026-12-01T00:10:00Z"))).toBe(600_000);
    expect(attemptDurationMs([], false)).toBeUndefined();
    expect(formatAttemptDuration(45_000)).toBe("45s");
    expect(formatAttemptDuration(200_000)).toBe("3m 20s");
    expect(formatAttemptDuration(3_900_000)).toBe("1h 5m");
    expect(formatAttemptDuration(undefined)).toBe("—");
  });
});
