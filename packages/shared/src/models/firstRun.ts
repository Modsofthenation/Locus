/**
 * First-run timing for the product-focus target "first launch to merged sample fix in under
 * three minutes" (docs/product-focus.md). Each mark is set once and never moves.
 */
export interface FirstRunTimes {
  /** The control plane created a fresh config: a new install. */
  installedAt?: string;
  /** The first `POST /api/sample-task`. */
  sampleStartedAt?: string;
  /** The first merge of a sample race attempt. */
  sampleMergedAt?: string;
}

export type FirstRunMark = keyof FirstRunTimes;

export interface FirstRunReport extends FirstRunTimes {
  /** Install to sample start: setup wizard, provider key, mode. */
  setupMs?: number;
  /** Sample start to merge: race, Compare, Pick this one. */
  sampleMs?: number;
  /** Install to merge, the number the target is about. */
  totalMs?: number;
  targetMs: number;
  /** Set once the sample is merged on a new install. */
  metTarget?: boolean;
}

export const FIRST_RUN_TARGET_MS = 3 * 60_000;

const MARKS: readonly FirstRunMark[] = ["installedAt", "sampleStartedAt", "sampleMergedAt"];

export function parseFirstRun(raw: unknown): FirstRunTimes {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: FirstRunTimes = {};
  for (const key of MARKS) {
    const value = row[key];
    if (typeof value === "string" && Number.isFinite(Date.parse(value))) out[key] = value;
  }
  return out;
}

/** Set `key` to `at` unless it is already set. Returns the same object when unchanged. */
export function markFirstRun(times: FirstRunTimes, key: FirstRunMark, at: string): FirstRunTimes {
  if (times[key]) return times;
  return { ...times, [key]: at };
}

function between(from?: string, to?: string): number | undefined {
  if (!from || !to) return undefined;
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

export function firstRunReport(times: FirstRunTimes): FirstRunReport {
  const totalMs = between(times.installedAt, times.sampleMergedAt);
  return {
    ...times,
    setupMs: between(times.installedAt, times.sampleStartedAt),
    sampleMs: between(times.sampleStartedAt, times.sampleMergedAt),
    totalMs,
    targetMs: FIRST_RUN_TARGET_MS,
    ...(totalMs === undefined ? {} : { metTarget: totalMs <= FIRST_RUN_TARGET_MS }),
  };
}
