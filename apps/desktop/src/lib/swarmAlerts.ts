import { isLive, type SwarmRun } from "./agentSwarm";
import { formatDuration, formatSpend } from "./swarmMetrics";

/**
 * Early warnings on Home's live swarm: a run on track to pass a spend limit, the whole swarm
 * burning faster than an hourly budget, a run that has gone quiet. Kept in this browser.
 */
export type SwarmAlertSettings = {
  /** Spend limit for one chat, in USD. Unset: no per-run budget. */
  runUsd?: number;
  /** Spend limit for the whole swarm per hour, at its current burn, in USD. Unset: none. */
  hourUsd?: number;
  /** Minutes without a sign of life before a live run counts as stalled. 0 turns it off. */
  stallMin: number;
  /** Chime when a run starts waiting on you. */
  sound: boolean;
};

export const DEFAULT_ALERTS: SwarmAlertSettings = { stallMin: 10, sound: false };

const ALERTS_KEY = "locus.home.swarmAlerts";

/** How far ahead a run's burn is projected for its budget warning. */
export const BUDGET_LOOKAHEAD_MIN = 10;

export function readAlertSettings(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): SwarmAlertSettings {
  try {
    const raw = storage?.getItem(ALERTS_KEY);
    if (!raw) return { ...DEFAULT_ALERTS };
    const parsed = JSON.parse(raw) as Partial<SwarmAlertSettings>;
    const positive = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
    const runUsd = positive(parsed.runUsd);
    const hourUsd = positive(parsed.hourUsd);
    return {
      ...(runUsd ? { runUsd } : {}),
      ...(hourUsd ? { hourUsd } : {}),
      stallMin:
        typeof parsed.stallMin === "number" && parsed.stallMin >= 0
          ? parsed.stallMin
          : DEFAULT_ALERTS.stallMin,
      sound: parsed.sound === true,
    };
  } catch {
    return { ...DEFAULT_ALERTS };
  }
}

export function writeAlertSettings(
  settings: SwarmAlertSettings,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(ALERTS_KEY, JSON.stringify(settings));
  } catch {
    // Private mode or full storage: settings last for this visit only.
  }
}

export type SwarmAlertKind = "budget" | "stall";

export type SwarmAlert = {
  kind: SwarmAlertKind;
  /** "danger" once the limit is passed or the stall is long; "warn" on the way there. */
  level: "warn" | "danger";
  text: string;
};

/** How long a live run has gone without a message or a tool call starting or finishing. */
export function quietMs(row: SwarmRun, now = Date.now()): number {
  const at = Date.parse(row.stats?.lastActivityAt ?? "") || 0;
  return at ? Math.max(0, now - at) : 0;
}

/**
 * A live run is stalled once it has been quiet for the stall threshold. Only slow tools without recent activity qualify.
 */
export function isStalled(row: SwarmRun, settings: SwarmAlertSettings, now = Date.now()): boolean {
  if (
    !settings.stallMin ||
    !isLive(row) ||
    row.phase === "needs-you" ||
    (row.lane && !row.stats?.slow)
  )
    return false;
  return quietMs(row, now) >= settings.stallMin * 60_000;
}

/** Warnings for one run, most serious first. */
export function runAlerts(
  row: SwarmRun,
  settings: SwarmAlertSettings,
  now = Date.now(),
): SwarmAlert[] {
  const out: SwarmAlert[] = [];
  const usd = row.stats?.usd;
  if (settings.runUsd && usd != null) {
    const burn = isLive(row) ? (row.stats?.burnUsdPerMin ?? 0) : 0;
    if (usd >= settings.runUsd) {
      out.push({
        kind: "budget",
        level: "danger",
        text: `Over budget: ${formatSpend(usd)} of ${formatSpend(settings.runUsd)}`,
      });
    } else if (burn > 0 && usd + burn * BUDGET_LOOKAHEAD_MIN >= settings.runUsd) {
      const min = Math.max(1, Math.ceil((settings.runUsd - usd) / burn));
      out.push({
        kind: "budget",
        level: "warn",
        text: `Passes ${formatSpend(settings.runUsd)} in ~${min} min`,
      });
    } else if (usd >= settings.runUsd * 0.8) {
      out.push({
        kind: "budget",
        level: "warn",
        text: `${Math.round((usd / settings.runUsd) * 100)}% of its ${formatSpend(settings.runUsd)} budget`,
      });
    }
  }
  if (isStalled(row, settings, now)) {
    const ms = quietMs(row, now);
    out.push({
      kind: "stall",
      level: ms >= settings.stallMin * 2 * 60_000 ? "danger" : "warn",
      text: `${row.lane ? "No tool progress" : "Quiet"} for ${formatDuration(ms)}`,
    });
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "danger" ? -1 : 1));
}

export type SwarmBudget = {
  /** The swarm's combined burn, projected over an hour. */
  usdPerHour: number;
  limit: number;
  over: boolean;
  /** At 80% or more of the hourly limit. */
  near: boolean;
};

/** The whole swarm's burn against the hourly budget, when one is set and anything is burning. */
export function swarmBudget(
  rows: SwarmRun[],
  settings: SwarmAlertSettings,
): SwarmBudget | undefined {
  if (!settings.hourUsd) return undefined;
  let perMin = 0;
  for (const row of rows) if (isLive(row)) perMin += row.stats?.burnUsdPerMin ?? 0;
  const usdPerHour = perMin * 60;
  return {
    usdPerHour,
    limit: settings.hourUsd,
    over: usdPerHour >= settings.hourUsd,
    near: usdPerHour >= settings.hourUsd * 0.8,
  };
}
