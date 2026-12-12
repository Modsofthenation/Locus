import {
  canonicalToolName,
  clipFact,
  estimateUsd,
  sessionDisplayName,
  type AgentSession,
  type Automation,
  type AutomationRun,
  type PullCheckRollup,
  type PullState,
  type SlackReviewActive,
  type TokenUsage,
  type ToolCall,
  type UsageRates,
} from "@locus/shared";
import { agentActivity, agentRuntimeLabel, isActiveSession, sessionOutcome } from "./dashboard";

/**
 * Live swarm: every run in flight (agent turns, review chats, Slack reviews, jobs) as a flock
 * around the Locus hive. Pure model here; `swarmSim` moves it and `AgentSwarm` draws it.
 */

/** What kind of work a tool call is, coloured on foragers and the roster trail. */
export type ToolLane = "read" | "search" | "edit" | "shell" | "test" | "web" | "agent" | "other";

export type SwarmKind = "agent" | "design" | "review" | "slack-review" | "job";

export type SwarmPhase =
  | "booting"
  | "thinking"
  | "tool"
  | "testing"
  | "reviewing"
  | "needs-you"
  | "queued"
  | "error"
  | "done";

/** How far from the hive a flock forages: 0 = agents (close), 1 = reviews, 2 = jobs (far). */
export type SwarmRange = 0 | 1 | 2;

export type SwarmTarget =
  | { type: "session"; id: string }
  | { type: "run"; automationId: string; runId: string }
  | { type: "slack"; channelId: string; threadTs: string };

export type SwarmBeadStatus = "open" | "ok" | "failed";

export type SwarmBead = {
  id: string;
  lane: ToolLane;
  label: string;
  status?: SwarmBeadStatus;
  /** How long the call took, once it finished. */
  ms?: number;
  /** When the call started. */
  at?: string;
  /** Held for your approval, not running. */
  awaiting?: boolean;
};

/** Why a run is waiting on you: a tool call to approve, or a question to answer. */
export type SwarmWaitReason = "approval" | "question";

/** Numbers about one run, all read from what the session already records. */
export type SwarmRunStats = {
  /** LLM spend for the whole chat, when the provider has rates. */
  usd?: number;
  /** Tokens (in + out) for the whole chat. */
  tokens?: number;
  /** LLM spend per minute over this turn. */
  burnUsdPerMin?: number;
  /** Tokens (in + out) over this turn, and per minute. */
  turnTokens?: number;
  burnTokensPerMin?: number;
  /** How full the context window was at the last prompt. */
  context?: { pct: number; used: number; window: number };
  /** Set when the chat compacted its context during this turn. */
  compactedAt?: string;
  /** Tool calls this turn: how many, how many failed, average time of the finished ones. */
  calls?: { total: number; failed: number; avgMs?: number };
  /** The open tool call, once it has run for SLOW_CALL_MS. */
  slow?: { label: string; ms: number };
  pull?: {
    number: number;
    url: string;
    title: string;
    state?: PullState;
    checks?: PullCheckRollup;
  };
  /** Files read and edited this turn. */
  files?: { read: number; edited: number; editedPaths: string[] };
  /** Edited paths another live run in the same folder is also editing, and that run's key. */
  collisions?: Array<{ path: string; with: string; withKey: string }>;
  /** Tokens spent by subagents, and the hungriest one. */
  subagentTokens?: { total: number; top?: { task: string; tokens: number } };
  /** Guest processes still running (dev servers, watchers). */
  processes?: number;
  waitReason?: SwarmWaitReason;
  /** When it started waiting on you. */
  waitingSince?: string;
  /** Latest sign of life this turn: a message, or a tool call starting or finishing. */
  lastActivityAt?: string;
};

export type SwarmRun = {
  key: string;
  kind: SwarmKind;
  range: SwarmRange;
  title: string;
  /**
   * Short name tag on the canvas when titles alike would clip to the same text: a parallel
   * attempt is `#2 · model`. The roster still shows the full title.
   */
  tag?: string;
  phase: SwarmPhase;
  /** One line on what it is doing now. */
  activity?: string;
  /** Lane of the tool call still open, if any. */
  lane?: ToolLane;
  /** Recent tool calls this turn, oldest first, at most TRAIL_MAX. */
  trail: SwarmBead[];
  progress?: { done: number; total: number };
  subagents: number;
  /** When this run started (or was queued). */
  since: string;
  meta: string[];
  target?: SwarmTarget;
  model?: string;
  /** Host folder the run edits in, when it shares this machine's files. */
  workspace?: string;
  stats?: SwarmRunStats;
};

export const TRAIL_MAX = 8;
/** An open tool call counts as slow after this long. */
export const SLOW_CALL_MS = 60_000;
/** Finished runs linger in the swarm this long before they leave. */
export const SETTLE_MS = 90_000;

export const LANE_LABEL: Record<ToolLane, string> = {
  read: "Read",
  search: "Search",
  edit: "Edit",
  shell: "Shell",
  test: "Tests",
  web: "Browser",
  agent: "Subagent",
  other: "Other",
};

export const PHASE_LABEL: Record<SwarmPhase, string> = {
  booting: "Starting",
  thinking: "Thinking",
  tool: "Working",
  testing: "Running tests",
  reviewing: "Reviewing",
  "needs-you": "Needs you",
  queued: "Queued",
  error: "Stalled",
  done: "Done",
};

const TEST_RE = /\b(test|tests|pytest|vitest|jest|mocha|playwright|cargo test|go test|rspec)\b/i;

function commandOf(args: Record<string, unknown>): string {
  const pick = (value: unknown) => (typeof value === "string" ? value : "");
  const cmds = Array.isArray(args.commands) ? args.commands.map(pick).join(" ") : "";
  return pick(args.command) || pick(args.cmd) || cmds;
}

export function toolLane(name: string, args: Record<string, unknown> = {}): ToolLane {
  const canon = canonicalToolName(name);
  if (canon === "exec" || canon === "powershell" || canon === "start_process") {
    return TEST_RE.test(commandOf(args)) ? "test" : "shell";
  }
  if (canon === "file_read" || canon === "file_list" || canon === "canvas_read") return "read";
  if (canon === "grep" || canon === "glob" || /search|find|lookup/i.test(canon)) return "search";
  if (
    canon === "file_write" ||
    canon === "apply_patch" ||
    canon === "canvas_write" ||
    /write|patch|edit|rename|delete/i.test(canon)
  ) {
    return "edit";
  }
  if (/test/i.test(canon)) return "test";
  if (/browser|chrome|playwright|web|fetch|navigate|screenshot|click/i.test(canon)) return "web";
  if (/agent|subagent|delegate/i.test(canon)) return "agent";
  return "other";
}

/** Tool calls since the operator's last message, oldest first. */
function turnToolCalls(session: AgentSession): ToolCall[] {
  const calls: ToolCall[] = [];
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]!;
    if (message.hidden) continue;
    if (message.role === "user") break;
    const own = message.toolCalls ?? [];
    for (let at = own.length - 1; at >= 0; at--) calls.push(own[at]!);
  }
  return calls.reverse();
}

/** When the chat's current (or last) turn started: its latest visible user message. */
export function turnStart(session: AgentSession): string {
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]!;
    if (message.role === "user" && !message.hidden) return message.createdAt;
  }
  return session.updatedAt;
}

function beadLabel(call: ToolCall): string {
  const cmd = commandOf(call.arguments);
  const path = typeof call.arguments.path === "string" ? call.arguments.path : "";
  return clipFact([canonicalToolName(call.name), cmd || path].filter(Boolean).join(" · "), 80);
}

export function sessionKind(session: AgentSession): { kind: SwarmKind; range: SwarmRange } {
  if (session.kind === "review") return { kind: "review", range: 1 };
  if (session.automationId) return { kind: "job", range: 2 };
  if (session.kind === "design" || session.kind === "game" || session.kind === "assets") {
    return { kind: "design", range: 0 };
  }
  return { kind: "agent", range: 0 };
}

function sessionPhase(
  session: AgentSession,
  needsYou: boolean,
  open: ToolCall | undefined,
  kind: SwarmKind,
): SwarmPhase {
  if (session.workerInterrupted || session.status === "error") return "error";
  if (needsYou) return "needs-you";
  if (session.status === "provisioning") return "booting";
  if (session.status !== "running") return "done";
  if (open) {
    const lane = toolLane(open.name, open.arguments);
    if (lane === "test") return "testing";
    return kind === "review" ? "reviewing" : "tool";
  }
  return kind === "review" ? "reviewing" : "thinking";
}

function pathsIn(call: ToolCall): string[] {
  const args = call.arguments;
  const out: string[] = [];
  for (const key of ["path", "file_path", "filePath", "target"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) out.push(value.trim());
  }
  if (Array.isArray(args.paths)) {
    for (const value of args.paths) if (typeof value === "string" && value.trim()) out.push(value);
  }
  const patch = [args.patch, args.input, args.diff].find((v) => typeof v === "string") as
    string | undefined;
  if (patch) {
    for (const match of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) {
      out.push(match[1]!.trim());
    }
  }
  return [...new Set(out)];
}

function usageTokens(usage?: TokenUsage): number {
  return usage ? Math.max(0, usage.inputTokens) + Math.max(0, usage.outputTokens) : 0;
}

/** Everything the roster and stats strip say about a chat beyond its phase. */
export function sessionStats(
  session: AgentSession,
  calls: ToolCall[],
  open: ToolCall | undefined,
  needsYou: boolean,
  rates: UsageRates | undefined,
  now: number,
): SwarmRunStats {
  const stats: SwarmRunStats = {};
  const start = Date.parse(turnStart(session)) || now;
  const minutes = Math.max(1 / 60, (now - start) / 60_000);

  // Spend: the whole chat, and this turn's rate from the per-reply usage.
  if (session.usage) {
    const usd = estimateUsd(session.usage, rates);
    if (usd != null) stats.usd = usd;
    const tokens = usageTokens(session.usage);
    if (tokens) stats.tokens = tokens;
  }
  let turnTokens = 0;
  let turnUsd: number | undefined;
  let compactedAt: string | undefined;
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]!;
    if (message.role === "user" && !message.hidden) break;
    if (message.compact) compactedAt ??= message.createdAt;
    if (!message.usage) continue;
    turnTokens += usageTokens(message.usage);
    const usd = estimateUsd(message.usage, rates);
    if (usd != null) turnUsd = (turnUsd ?? 0) + usd;
  }
  if (turnTokens) {
    stats.turnTokens = turnTokens;
    stats.burnTokensPerMin = turnTokens / minutes;
  }
  if (turnUsd != null) stats.burnUsdPerMin = turnUsd / minutes;
  if (compactedAt) stats.compactedAt = compactedAt;

  const ctx = session.context;
  if (ctx && ctx.window > 0 && ctx.used > 0) {
    stats.context = {
      pct: Math.min(100, Math.round((ctx.used / ctx.window) * 100)),
      used: ctx.used,
      window: ctx.window,
    };
  }

  if (calls.length) {
    const finished = calls.filter((call) => call.finishedAt);
    const times = finished
      .map((call) => (Date.parse(call.finishedAt!) || 0) - (Date.parse(call.startedAt) || 0))
      .filter((ms) => ms >= 0);
    stats.calls = {
      total: calls.length,
      failed: calls.filter((call) => call.error || call.approval === "denied").length,
      ...(times.length ? { avgMs: times.reduce((a, b) => a + b, 0) / times.length } : {}),
    };
  }
  if (open) {
    const ms = now - (Date.parse(open.startedAt) || now);
    if (ms >= SLOW_CALL_MS && open.approval !== "needed") {
      stats.slow = { label: beadLabel(open), ms };
    }
  }

  if (session.pull?.url) {
    const pull = session.pull;
    stats.pull = {
      number: pull.number,
      url: pull.url,
      title: pull.title,
      ...(pull.state ? { state: pull.state } : {}),
      ...(pull.checkState ? { checks: pull.checkState } : {}),
    };
  }

  const read = new Set<string>();
  const edited = new Set<string>();
  for (const call of calls) {
    if (call.error) continue;
    const lane = toolLane(call.name, call.arguments);
    if (lane !== "read" && lane !== "edit") continue;
    for (const path of pathsIn(call)) (lane === "edit" ? edited : read).add(path);
  }
  if (read.size || edited.size) {
    stats.files = { read: read.size, edited: edited.size, editedPaths: [...edited].sort() };
  }

  let subTotal = 0;
  let top: { task: string; tokens: number } | undefined;
  for (const agent of session.subagents ?? []) {
    const tokens = Math.max(0, agent.inputTokens ?? 0) + Math.max(0, agent.outputTokens ?? 0);
    subTotal += tokens;
    if (tokens && (!top || tokens > top.tokens)) top = { task: clipFact(agent.task, 60), tokens };
  }
  if (subTotal) stats.subagentTokens = { total: subTotal, ...(top ? { top } : {}) };

  const processes = session.backgroundProcesses?.length ?? 0;
  if (processes) stats.processes = processes;

  let last = Date.parse(turnStart(session)) || 0;
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]!;
    if (message.role === "user" && !message.hidden) break;
    last = Math.max(last, Date.parse(message.createdAt) || 0);
  }
  for (const call of calls) {
    last = Math.max(last, Date.parse(call.startedAt) || 0, Date.parse(call.finishedAt ?? "") || 0);
  }
  if (last) stats.lastActivityAt = new Date(last).toISOString();

  if (needsYou) {
    const asking = [...calls].reverse().find((call) => call.approval === "needed");
    stats.waitReason = asking ? "approval" : "question";
    let since = asking?.startedAt;
    if (!since) {
      for (let index = session.messages.length - 1; index >= 0; index--) {
        const message = session.messages[index]!;
        if (message.hidden) continue;
        since = message.createdAt;
        break;
      }
    }
    stats.waitingSince = since ?? session.updatedAt;
  }
  return stats;
}

function beadStatus(call: ToolCall): SwarmBeadStatus {
  if (call.error || call.approval === "denied") return "failed";
  return call.finishedAt ? "ok" : "open";
}

export function swarmFromSession(
  session: AgentSession,
  needsYou: boolean,
  now = Date.now(),
  rates?: UsageRates,
): SwarmRun | undefined {
  if (session.archived || session.status === "draft") return undefined;
  const active = isActiveSession(session);
  const outcome = active || needsYou ? undefined : sessionOutcome(session);
  if (!active && !needsYou) {
    if (!outcome || now - (Date.parse(outcome.at) || 0) > SETTLE_MS) return undefined;
  }
  const { kind, range } = sessionKind(session);
  const calls = turnToolCalls(session);
  const open = [...calls].reverse().find((call) => !call.finishedAt);
  const tasks = session.taskList ?? [];
  const done = tasks.filter((task) => task.status === "done").length;
  const phase = sessionPhase(session, needsYou, open, kind);
  const stats = sessionStats(session, calls, open, needsYou, rates, now);
  const approving =
    stats.waitReason === "approval" ? calls.find((c) => c.approval === "needed") : undefined;
  return {
    key: `session:${session.id}`,
    kind,
    range,
    title: sessionDisplayName(session),
    ...(session.compare?.parentId && session.compare.role
      ? { tag: `#${session.compare.role} · ${session.model}` }
      : {}),
    phase,
    activity:
      phase === "needs-you"
        ? approving
          ? `Waiting for approval · ${beadLabel(approving)}`
          : "Waiting for your answer"
        : phase === "done" || phase === "error"
          ? outcome?.detail
          : agentActivity(session),
    lane: open ? toolLane(open.name, open.arguments) : undefined,
    trail: calls.slice(-TRAIL_MAX).map((call) => {
      const ms = call.finishedAt
        ? (Date.parse(call.finishedAt) || 0) - (Date.parse(call.startedAt) || 0)
        : -1;
      return {
        id: call.id,
        lane: toolLane(call.name, call.arguments),
        label: beadLabel(call),
        status: beadStatus(call),
        at: call.startedAt,
        ...(ms >= 0 ? { ms } : {}),
        ...(call.approval === "needed" && !call.finishedAt ? { awaiting: true } : {}),
      };
    }),
    progress: tasks.length ? { done, total: tasks.length } : undefined,
    subagents: (session.subagents ?? []).filter((row) => row.status === "running").length,
    since: turnStart(session),
    meta: [agentRuntimeLabel(session), session.model].filter(Boolean),
    target: { type: "session", id: session.id },
    ...(session.model ? { model: session.model } : {}),
    ...(session.hostDir ? { workspace: session.hostDir } : {}),
    stats,
  };
}

export function swarmFromSlack(row: SlackReviewActive): SwarmRun {
  return {
    key: `slack:${row.reviewerId}:${row.url}:${row.kind}`,
    kind: "slack-review",
    range: 1,
    title: row.pr,
    phase: row.status === "running" ? "reviewing" : "queued",
    activity:
      row.kind === "answer" ? "Answering a question in Slack" : "Reviewing the pull request",
    trail: [],
    subagents: 0,
    since: row.since,
    meta: ["Slack reviewer"],
    target:
      row.channelId && row.threadTs
        ? { type: "slack", channelId: row.channelId, threadTs: row.threadTs }
        : undefined,
  };
}

export function swarmFromRun(
  run: AutomationRun,
  name: string,
  now = Date.now(),
): SwarmRun | undefined {
  const finished = run.status === "succeeded" || run.status === "failed";
  if (finished && now - (Date.parse(run.finishedAt ?? run.startedAt) || 0) > SETTLE_MS) {
    return undefined;
  }
  const phase: SwarmPhase | undefined =
    run.status === "running"
      ? "tool"
      : run.status === "queued"
        ? "queued"
        : run.status === "succeeded"
          ? "done"
          : run.status === "failed"
            ? "error"
            : run.status === "needs_you"
              ? "needs-you"
              : undefined;
  if (!phase) return undefined;
  return {
    key: `run:${run.id}`,
    kind: "job",
    range: 2,
    title: name,
    phase,
    activity: clipFact(run.error || run.summary || run.reason || "", 100) || undefined,
    trail: [],
    subagents: 0,
    since: run.startedAt,
    meta: ["Job", run.trigger],
    target: { type: "run", automationId: run.automationId, runId: run.id },
  };
}

const PHASE_ORDER: Record<SwarmPhase, number> = {
  "needs-you": 0,
  error: 1,
  testing: 2,
  tool: 2,
  reviewing: 2,
  thinking: 2,
  booting: 3,
  queued: 4,
  done: 5,
};

export function buildSwarm(input: {
  sessions: AgentSession[];
  waitingIds: Set<string | undefined>;
  slackActive?: SlackReviewActive[];
  runs?: AutomationRun[];
  automations?: Automation[];
  now?: number;
  /** Per-chat token prices, for spend. Without it spend is left out. */
  rates?: (session: AgentSession) => UsageRates | undefined;
}): SwarmRun[] {
  const now = input.now ?? Date.now();
  const rows: SwarmRun[] = [];
  const sessionIds = new Set<string>();
  for (const session of input.sessions) {
    const row = swarmFromSession(
      session,
      input.waitingIds.has(session.id),
      now,
      input.rates?.(session),
    );
    if (!row) continue;
    rows.push(row);
    sessionIds.add(session.id);
  }
  for (const row of input.slackActive ?? []) {
    if (!row.dryRun) rows.push(swarmFromSlack(row));
  }
  const names = new Map((input.automations ?? []).map((job) => [job.id, job.name]));
  for (const run of input.runs ?? []) {
    // A job run with a live chat is already in the swarm as that chat.
    if (run.sessionId && sessionIds.has(run.sessionId)) continue;
    const name = names.get(run.automationId);
    if (!name) continue;
    const row = swarmFromRun(run, name, now);
    if (row) rows.push(row);
  }
  markCollisions(rows);
  // Stable key order keeps each body on the same slot of its range between renders.
  return rows.sort((a, b) => a.range - b.range || a.key.localeCompare(b.key));
}

/**
 * Two live runs editing the same file in the same host folder will trip over each other.
 * Runs in their own VM or worktree have their own copy, so only a shared folder counts.
 */
export function markCollisions(rows: SwarmRun[]): void {
  const editors = new Map<string, SwarmRun[]>();
  for (const row of rows) {
    if (!row.workspace || row.phase === "done" || row.phase === "error") continue;
    for (const path of row.stats?.files?.editedPaths ?? []) {
      const key = `${row.workspace}\u0000${path}`;
      editors.set(key, [...(editors.get(key) ?? []), row]);
    }
  }
  for (const [key, group] of editors) {
    if (group.length < 2) continue;
    const path = key.split("\u0000")[1]!;
    for (const row of group) {
      const other = group.find((item) => item !== row)!;
      row.stats ??= {};
      row.stats.collisions = [
        ...(row.stats.collisions ?? []),
        { path, with: other.title, withKey: other.key },
      ];
    }
  }
}

/** Roster order: what needs you first, then live work, then queued, then settled. */
export function rosterOrder(rows: SwarmRun[]): SwarmRun[] {
  return [...rows].sort(
    (a, b) =>
      PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] ||
      (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0),
  );
}

export type SwarmFilter = "all" | "agents" | "reviews" | "jobs";

export function filterSwarm(rows: SwarmRun[], filter: SwarmFilter): SwarmRun[] {
  if (filter === "all") return rows;
  const ranges: Record<Exclude<SwarmFilter, "all">, SwarmRange> = {
    agents: 0,
    reviews: 1,
    jobs: 2,
  };
  return rows.filter((row) => row.range === ranges[filter]);
}

export function isLive(row: SwarmRun): boolean {
  return row.phase !== "done" && row.phase !== "error" && row.phase !== "queued";
}

/** "4m 12s" style elapsed time. */
export function formatElapsed(since: string, now = Date.now()): string {
  const ms = Math.max(0, now - (Date.parse(since) || now));
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** "Running tests · npm test", without repeating the phase when the activity says the same. */
export function swarmStatusLine(row: SwarmRun): string {
  const phase = PHASE_LABEL[row.phase];
  if (!row.activity || row.activity.toLowerCase() === phase.toLowerCase()) return phase;
  return `${phase} · ${row.activity}`;
}

/** Plain-language label for a flock in the swarm, for screen readers and tooltips. */
export function swarmLabel(row: SwarmRun, now = Date.now()): string {
  return [
    row.title,
    swarmStatusLine(row),
    row.progress ? `${row.progress.done} of ${row.progress.total} tasks` : "",
    row.subagents ? `${row.subagents} subagent${row.subagents === 1 ? "" : "s"}` : "",
    isLive(row) ? formatElapsed(row.since, now) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const SWARM_HIDDEN_KEY = "locus.home.swarmHidden";

export function readSwarmHidden(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): boolean {
  try {
    return storage?.getItem(SWARM_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSwarmHidden(
  hidden: boolean,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(SWARM_HIDDEN_KEY, hidden ? "1" : "0");
  } catch {
    // Private mode or quota: the toggle just will not persist.
  }
}
