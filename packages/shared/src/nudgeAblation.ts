/**
 * Turn nudges (verify, red_verify, search_wander, self_correct, …) are hidden prompts the
 * harness injects when an agent is about to stop early or wander. Each one is a guess about
 * what helps. This switch turns named nudges off so a benchmark run can measure what each
 * one is worth: run the suite with and without it and compare pass rates.
 *
 * `LOCUS_NUDGES_OFF=verify,search_wander` turns those two off; `all` turns every nudge off.
 * Names match the `name` on a turn's `selfCorrect` trace events.
 */
export const NUDGES_OFF_ENV = "LOCUS_NUDGES_OFF";

/** Parse a comma or space separated list of nudge names. Empty means every nudge is on. */
export function parseNudgesOff(raw: string | undefined | null): ReadonlySet<string> {
  return new Set(
    (raw ?? "")
      .split(/[\s,]+/)
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** The process-wide switch. Safe where `process` does not exist. */
export function nudgesOffFromEnv(
  env: Record<string, string | undefined> | undefined = typeof process === "undefined"
    ? undefined
    : process.env,
): ReadonlySet<string> {
  return parseNudgesOff(env?.[NUDGES_OFF_ENV]);
}

export function nudgeEnabled(name: string | undefined, off: ReadonlySet<string>): boolean {
  if (!name || !off.size) return true;
  return !off.has("all") && !off.has(name.toLowerCase());
}

/** Sorted, de-duplicated list for run metadata (`[]` when every nudge is on). */
export function nudgesOffList(off: ReadonlySet<string>): string[] {
  return [...off].sort();
}

/** Keep only the counters that fired this turn. */
export function firedNudgeCounts(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts)) {
    if (typeof value === "number" && value > 0) out[key] = value;
  }
  return out;
}
