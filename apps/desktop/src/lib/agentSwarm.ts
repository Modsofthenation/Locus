import {
  canonicalToolName,
  clipFact,
  sessionDisplayName,
  type AgentSession,
  type Automation,
  type AutomationRun,
  type SlackReviewActive,
  type ToolCall,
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

export type SwarmBead = { id: string; lane: ToolLane; label: string };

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
};

export const TRAIL_MAX = 8;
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

function turnStart(session: AgentSession): string {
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

function sessionKind(session: AgentSession): { kind: SwarmKind; range: SwarmRange } {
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

export function swarmFromSession(
  session: AgentSession,
  needsYou: boolean,
  now = Date.now(),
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
        ? "Waiting for your answer"
        : phase === "done" || phase === "error"
          ? outcome?.detail
          : agentActivity(session),
    lane: open ? toolLane(open.name, open.arguments) : undefined,
    trail: calls.slice(-TRAIL_MAX).map((call) => ({
      id: call.id,
      lane: toolLane(call.name, call.arguments),
      label: beadLabel(call),
    })),
    progress: tasks.length ? { done, total: tasks.length } : undefined,
    subagents: (session.subagents ?? []).filter((row) => row.status === "running").length,
    since: turnStart(session),
    meta: [agentRuntimeLabel(session), session.model].filter(Boolean),
    target: { type: "session", id: session.id },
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
}): SwarmRun[] {
  const now = input.now ?? Date.now();
  const rows: SwarmRun[] = [];
  const sessionIds = new Set<string>();
  for (const session of input.sessions) {
    const row = swarmFromSession(session, input.waitingIds.has(session.id), now);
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
  // Stable key order keeps each body on the same slot of its range between renders.
  return rows.sort((a, b) => a.range - b.range || a.key.localeCompare(b.key));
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
