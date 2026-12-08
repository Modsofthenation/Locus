/**
 * Which parallel attempt the operator merged, per repository. Compare shows each entrant's
 * record ("Won 3 of 4 races here") and Run in parallel suggests the models that keep winning.
 */

export interface WorkerPickEntrant {
  providerId: string;
  model: string;
}

export interface WorkerPickRecord {
  /** Stable key for the checkout the race ran on (see the server's `pickRepoKey`). */
  repo: string;
  at: string;
  winner: WorkerPickEntrant;
  /** Every attempt in the race, the winner included. */
  entrants: WorkerPickEntrant[];
}

export interface WorkerPickStat extends WorkerPickEntrant {
  wins: number;
  races: number;
}

/** Keep the history file small; old races say little about today's models. */
export const WORKER_PICKS_MAX = 500;

export function pickEntrantKey(entrant: WorkerPickEntrant): string {
  return `${entrant.providerId}\u0000${entrant.model}`;
}

function isEntrant(value: unknown): value is WorkerPickEntrant {
  const row = value as Partial<WorkerPickEntrant> | null;
  return Boolean(
    row &&
    typeof row.providerId === "string" &&
    row.providerId &&
    typeof row.model === "string" &&
    row.model,
  );
}

/** Drop malformed rows from a saved file; keep the newest `WORKER_PICKS_MAX`. */
export function parseWorkerPicks(raw: unknown): WorkerPickRecord[] {
  if (!Array.isArray(raw)) return [];
  const rows = raw.filter((value): value is WorkerPickRecord => {
    const row = value as Partial<WorkerPickRecord> | null;
    return Boolean(
      row &&
      typeof row.repo === "string" &&
      row.repo &&
      typeof row.at === "string" &&
      isEntrant(row.winner) &&
      Array.isArray(row.entrants) &&
      row.entrants.every(isEntrant),
    );
  });
  return rows.slice(-WORKER_PICKS_MAX);
}

/** Append one race; an entrant listed twice (two attempts on one model) counts once. */
export function addWorkerPick(
  rows: readonly WorkerPickRecord[],
  pick: WorkerPickRecord,
): WorkerPickRecord[] {
  const seen = new Set<string>();
  const entrants = [pick.winner, ...pick.entrants].filter((row) => {
    const key = pickEntrantKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...rows, { ...pick, entrants }].slice(-WORKER_PICKS_MAX);
}

/** Wins and races entered per provider + model in one repository. */
export function workerPickStats(
  rows: readonly WorkerPickRecord[],
  repo: string,
): Map<string, WorkerPickStat> {
  const stats = new Map<string, WorkerPickStat>();
  for (const row of rows) {
    if (row.repo !== repo) continue;
    const winner = pickEntrantKey(row.winner);
    for (const entrant of row.entrants) {
      const key = pickEntrantKey(entrant);
      const stat = stats.get(key) ?? { ...entrant, wins: 0, races: 0 };
      stat.races += 1;
      if (key === winner) stat.wins += 1;
      stats.set(key, stat);
    }
  }
  return stats;
}

/** "Won 3 of 4 races here", or undefined before this model has raced in the repository. */
export function formatWorkerPickStat(stat: WorkerPickStat | undefined): string | undefined {
  if (!stat?.races) return undefined;
  if (stat.races === 1) return stat.wins ? "Won its only race here" : "Lost its only race here";
  return `Won ${stat.wins} of ${stat.races} races here`;
}

/**
 * Models to race next in this repository, best record first: win rate with one imaginary
 * loss (so 1 of 1 does not outrank 4 of 5), then more wins. Only models that have won.
 */
export function suggestWorkerMix(
  rows: readonly WorkerPickRecord[],
  repo: string,
  limit: number,
): WorkerPickStat[] {
  return [...workerPickStats(rows, repo).values()]
    .filter((stat) => stat.wins > 0)
    .sort((a, b) => {
      const ra = a.wins / (a.races + 1);
      const rb = b.wins / (b.races + 1);
      if (ra !== rb) return rb - ra;
      return b.wins - a.wins;
    })
    .slice(0, Math.max(0, limit));
}

/**
 * How long an attempt has worked: its first message to its last, or to `nowMs` while it
 * runs. Undefined without timestamps.
 */
export function attemptDurationMs(
  messages: readonly { createdAt?: string }[],
  running: boolean,
  nowMs: number = Date.now(),
): number | undefined {
  const times = messages
    .map((row) => (row.createdAt ? Date.parse(row.createdAt) : Number.NaN))
    .filter((value) => Number.isFinite(value));
  if (!times.length) return undefined;
  const start = Math.min(...times);
  const end = running ? nowMs : Math.max(...times);
  return Math.max(0, end - start);
}

/** "45s", "3m 20s", "1h 5m". */
export function formatAttemptDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
