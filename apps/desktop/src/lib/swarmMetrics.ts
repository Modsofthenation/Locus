import {
  clipFact,
  estimateUsd,
  sessionDisplayName,
  type AgentSession,
  type Automation,
  type AutomationRun,
  type UsageRates,
} from "@locus/shared";
import {
  isLive,
  sessionKind,
  toolLane,
  turnStart,
  type SwarmKind,
  type SwarmRun,
  type SwarmTarget,
  type ToolLane,
} from "./agentSwarm";
import { sessionOutcome } from "./dashboard";

/**
 * Swarm-wide numbers for the strip above Home's live swarm: how busy the hive is, what kind of
 * work it is doing, what it costs, how long it has waited on you, and how today has gone.
 * Pure: every number is read from sessions, runs, and the swarm rows.
 */

export const LANE_ORDER: ToolLane[] = [
  "read",
  "search",
  "edit",
  "shell",
  "test",
  "web",
  "agent",
  "other",
];

export type LaneCounts = Record<ToolLane, number>;

export function emptyLanes(): LaneCounts {
  return { read: 0, search: 0, edit: 0, shell: 0, test: 0, web: 0, agent: 0, other: 0 };
}

export type PulseBucket = { start: number; total: number; lanes: LaneCounts };

export type SwarmPulse = {
  /** Oldest first. */
  buckets: PulseBucket[];
  bucketMs: number;
  total: number;
  /** Tool calls per minute over the window. */
  perMin: number;
  /** Lane totals over the window. */
  mix: LaneCounts;
};

export const PULSE_WINDOW_MS = 5 * 60_000;
export const PULSE_BUCKETS = 20;

/** Tool calls started across every chat in the last few minutes, bucketed for a sparkline. */
export function swarmPulse(
  sessions: AgentSession[],
  now = Date.now(),
  windowMs = PULSE_WINDOW_MS,
  bucketCount = PULSE_BUCKETS,
): SwarmPulse {
  const bucketMs = windowMs / bucketCount;
  const start = now - windowMs;
  const buckets: PulseBucket[] = Array.from({ length: bucketCount }, (_, index) => ({
    start: start + index * bucketMs,
    total: 0,
    lanes: emptyLanes(),
  }));
  const mix = emptyLanes();
  let total = 0;
  for (const session of sessions) {
    if (session.archived) continue;
    // A chat untouched since before the window has no calls in it.
    if ((Date.parse(session.updatedAt) || 0) < start) continue;
    for (let index = session.messages.length - 1; index >= 0; index--) {
      const message = session.messages[index]!;
      // A reply's calls start after the reply; anything this old is out of the window.
      if ((Date.parse(message.createdAt) || 0) < start - windowMs) break;
      for (const call of message.toolCalls ?? []) {
        const at = Date.parse(call.startedAt) || 0;
        if (at < start || at > now) continue;
        const slot = Math.min(bucketCount - 1, Math.floor((at - start) / bucketMs));
        const lane = toolLane(call.name, call.arguments);
        buckets[slot]!.total++;
        buckets[slot]!.lanes[lane]++;
        mix[lane]++;
        total++;
      }
    }
  }
  return { buckets, bucketMs, total, perMin: total / (windowMs / 60_000), mix };
}

export type ModelShare = { model: string; runs: number; usd?: number };

export type SwarmTotals = {
  /** Spend of the runs in the swarm right now (whole chats). */
  usd?: number;
  /** Combined burn of the live runs. */
  burnUsdPerMin?: number;
  burnTokensPerMin: number;
  /** Runs waiting on you, and how long they have waited between them. */
  waiting: number;
  waitMs: number;
  /** The longest single wait. */
  longestWaitMs: number;
  models: ModelShare[];
};

export function swarmTotals(rows: SwarmRun[], now = Date.now()): SwarmTotals {
  let usd: number | undefined;
  let burn: number | undefined;
  let burnTokens = 0;
  let waiting = 0;
  let waitMs = 0;
  let longest = 0;
  const models = new Map<string, ModelShare>();
  for (const row of rows) {
    const stats = row.stats;
    if (stats?.usd != null) usd = (usd ?? 0) + stats.usd;
    if (isLive(row)) {
      if (stats?.burnUsdPerMin != null) burn = (burn ?? 0) + stats.burnUsdPerMin;
      burnTokens += stats?.burnTokensPerMin ?? 0;
    }
    if (row.phase === "needs-you") {
      waiting++;
      const ms = Math.max(0, now - (Date.parse(stats?.waitingSince ?? row.since) || now));
      waitMs += ms;
      longest = Math.max(longest, ms);
    }
    if (row.model && row.phase !== "done") {
      const share = models.get(row.model) ?? { model: row.model, runs: 0 };
      share.runs++;
      if (stats?.usd != null) share.usd = (share.usd ?? 0) + stats.usd;
      models.set(row.model, share);
    }
  }
  return {
    ...(usd != null ? { usd } : {}),
    ...(burn != null ? { burnUsdPerMin: burn } : {}),
    burnTokensPerMin: burnTokens,
    waiting,
    waitMs,
    longestWaitMs: longest,
    models: [...models.values()].sort(
      (a, b) => b.runs - a.runs || (b.usd ?? 0) - (a.usd ?? 0) || a.model.localeCompare(b.model),
    ),
  };
}

export type SwarmToday = {
  finished: number;
  failed: number;
  /** Chats with a pull request that were active today. */
  pulls: number;
  /** finished / (finished + failed), when anything ended. */
  successRate?: number;
};

function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export function swarmToday(
  sessions: AgentSession[],
  runs: AutomationRun[] = [],
  now = Date.now(),
): SwarmToday {
  const from = startOfDay(now);
  const today = (at?: string) => (Date.parse(at ?? "") || 0) >= from;
  let finished = 0;
  let failed = 0;
  let pulls = 0;
  for (const session of sessions) {
    if (session.archived || session.status === "draft" || !today(session.updatedAt)) continue;
    if (session.pull?.url) pulls++;
    if (session.automationId) continue; // Counted from its job run below.
    if (session.status === "error" || session.workerInterrupted) failed++;
    else if (session.status === "idle" && sessionOutcome(session)) finished++;
  }
  for (const run of runs) {
    if (!today(run.finishedAt)) continue;
    if (run.status === "succeeded") finished++;
    else if (run.status === "failed") failed++;
  }
  const ended = finished + failed;
  return { finished, failed, pulls, ...(ended ? { successRate: finished / ended } : {}) };
}

/** The most runs in flight at once today, kept across reloads. */
const PEAK_KEY = "locus.home.swarmPeak";

function dayKey(now: number): string {
  const day = new Date(now);
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
}

export function readPeak(
  now = Date.now(),
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): number {
  try {
    const raw = JSON.parse(storage?.getItem(PEAK_KEY) ?? "null") as {
      day?: string;
      peak?: number;
    } | null;
    return raw?.day === dayKey(now) && typeof raw.peak === "number" ? raw.peak : 0;
  } catch {
    return 0;
  }
}

/** Record `count` if it beats today's peak; returns the peak. */
export function notePeak(
  count: number,
  now = Date.now(),
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage,
): number {
  const peak = readPeak(now, storage);
  if (count <= peak) return peak;
  try {
    storage?.setItem(PEAK_KEY, JSON.stringify({ day: dayKey(now), peak: count }));
  } catch {
    // Private mode or quota: the peak lasts until reload.
  }
  return count;
}

export type SwarmLink = { from: string; to: string; kind: string; at: string };

/** A teammate message counts as a live link for this long. */
export const LINK_MS = 60_000;

/**
 * Work passing between runs: a team thread message spoken by one teammate in another's chat
 * (a handoff, a mention, a reply) links the two flocks for a minute.
 */
export function swarmLinks(
  sessions: AgentSession[],
  rows: SwarmRun[],
  now = Date.now(),
): SwarmLink[] {
  const keys = new Set(rows.map((row) => row.key));
  const links = new Map<string, SwarmLink>();
  for (const session of sessions) {
    const here = `session:${session.id}`;
    if (!keys.has(here)) continue;
    for (let index = session.messages.length - 1; index >= 0; index--) {
      const message = session.messages[index]!;
      const at = Date.parse(message.createdAt) || 0;
      if (now - at > LINK_MS) break;
      const other = message.speaker?.sessionId;
      if (!other || other === session.id) continue;
      const there = `session:${other}`;
      if (!keys.has(there)) continue;
      const id = [here, there].sort().join("|");
      if (Date.parse(links.get(id)?.at ?? "") >= at) continue;
      links.set(id, {
        from: there,
        to: here,
        kind: message.teamEvent ?? "message",
        at: message.createdAt,
      });
    }
  }
  return [...links.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
}

export const HISTORY_MS = 60 * 60_000;

/** A run that finished in the last hour, for the timeline under the swarm. */
export type SwarmHistoryEntry = {
  key: string;
  title: string;
  kind: SwarmKind;
  ok: boolean;
  /** When it started and finished, epoch ms. */
  start: number;
  end: number;
  detail?: string;
  usd?: number;
  pull?: number;
  target: SwarmTarget;
};

/**
 * Chats and job runs that finished (or failed) within the window, oldest first. A chat counts
 * by its latest turn; a job's chat is counted by its run.
 */
export function swarmHistory(input: {
  sessions: AgentSession[];
  runs?: AutomationRun[];
  automations?: Automation[];
  now?: number;
  windowMs?: number;
  rates?: (session: AgentSession) => UsageRates | undefined;
}): SwarmHistoryEntry[] {
  const now = input.now ?? Date.now();
  const from = now - (input.windowMs ?? HISTORY_MS);
  const out: SwarmHistoryEntry[] = [];
  for (const session of input.sessions) {
    if (session.archived || session.status === "draft" || session.automationId) continue;
    if (session.status === "running" || session.status === "provisioning") continue;
    const failed = session.status === "error" || Boolean(session.workerInterrupted);
    const outcome = sessionOutcome(session);
    const at = Date.parse(outcome?.at ?? (failed ? session.updatedAt : "")) || 0;
    if (!at || at < from || at > now) continue;
    const start = Math.min(at, Date.parse(turnStart(session)) || at);
    const usd = session.usage ? estimateUsd(session.usage, input.rates?.(session)) : undefined;
    out.push({
      key: `session:${session.id}`,
      title: sessionDisplayName(session),
      kind: sessionKind(session).kind,
      ok: !failed,
      start,
      end: at,
      ...(outcome?.detail ? { detail: outcome.detail } : {}),
      ...(usd != null ? { usd } : {}),
      ...(session.pull?.number != null ? { pull: session.pull.number } : {}),
      target: { type: "session", id: session.id },
    });
  }
  const names = new Map((input.automations ?? []).map((job) => [job.id, job.name]));
  for (const run of input.runs ?? []) {
    if (run.status !== "succeeded" && run.status !== "failed") continue;
    const end = Date.parse(run.finishedAt ?? "") || 0;
    if (!end || end < from || end > now) continue;
    const detail = run.error || run.summary;
    out.push({
      key: `run:${run.id}`,
      title: names.get(run.automationId) ?? "Job",
      kind: "job",
      ok: run.status === "succeeded",
      start: Math.min(end, Date.parse(run.startedAt) || end),
      end,
      ...(detail ? { detail: clipFact(detail, 140) } : {}),
      target: { type: "run", automationId: run.automationId, runId: run.id },
    });
  }
  return out.sort((a, b) => a.end - b.end || a.key.localeCompare(b.key));
}

/** A shared file two flocks are both editing: drawn as a red arc between them. */
export type SwarmCollisionLink = { from: string; to: string; path: string };

/** One link per pair of runs editing the same file in the same folder (the first path wins). */
export function collisionLinks(rows: SwarmRun[]): SwarmCollisionLink[] {
  const keys = new Set(rows.map((row) => row.key));
  const out = new Map<string, SwarmCollisionLink>();
  for (const row of rows) {
    for (const hit of row.stats?.collisions ?? []) {
      if (!keys.has(hit.withKey)) continue;
      const [from, to] = [row.key, hit.withKey].sort() as [string, string];
      const id = `${from}|${to}`;
      if (!out.has(id)) out.set(id, { from, to, path: hit.path });
    }
  }
  return [...out.values()];
}

/** "$1.84", "$0.042", "<$0.001". */
export function formatSpend(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd < 0.001) return "<$0.001";
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** "12.4k", "1.2M". */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** "850ms", "4.2s", "2m 10s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const whole = Math.floor(s);
  const m = Math.floor(whole / 60);
  if (m < 60) return `${m}m ${String(whole % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
