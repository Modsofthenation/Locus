import {
  clipFact,
  operatorVisibleText,
  sessionRuntime,
  toolActivityLabel,
  toolChipLabel,
  type AgentSession,
  type Automation,
  type AutomationRun,
  type SlackReviewActive,
  type SlackReviewOutcome,
  type SlackReviewRun,
  type SlackReviewer,
} from "@locus/shared";

/** A chat that is booting or mid-turn right now. */
export function isActiveSession(session: AgentSession): boolean {
  return session.status === "running" || session.status === "provisioning";
}

export function isReviewSession(session: AgentSession): boolean {
  return session.kind === "review";
}

function newestFirst<T>(rows: T[], at: (row: T) => string | undefined): T[] {
  return [...rows].sort((a, b) => (Date.parse(at(b) ?? "") || 0) - (Date.parse(at(a) ?? "") || 0));
}

export type DashboardAgent = {
  session: AgentSession;
  /** spawn_agent children still working. */
  subagents: number;
};

/** Coding / design / board chats working now (not review chats, which get their own panel). */
export function activeAgents(sessions: AgentSession[]): DashboardAgent[] {
  return newestFirst(
    sessions.filter((s) => !s.archived && isActiveSession(s) && !isReviewSession(s)),
    (s) => s.updatedAt,
  ).map((session) => ({
    session,
    subagents: (session.subagents ?? []).filter((row) => row.status === "running").length,
  }));
}

export function agentRuntimeLabel(session: AgentSession): string {
  if (session.cursorCloud) return "Cursor Cloud";
  return { host: "Host", docker: "Docker", vm: "VM" }[sessionRuntime(session)];
}

export function agentActivity(session: AgentSession): string | undefined {
  if (session.workerInterrupted) return "Worker connection interrupted";
  if (session.status === "provisioning") return `Provisioning ${agentRuntimeLabel(session)}`;
  if (session.status !== "running") return undefined;
  const task = session.taskList?.find((item) => item.status === "in_progress");
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]!;
    if (message.hidden) continue;
    if (message.role === "user") break;
    const tool = message.toolCalls?.at(-1);
    if (tool) {
      const label = toolActivityLabel(tool.name, tool.arguments);
      if (
        !tool.finishedAt &&
        /^(Ran|Executed)\b.*\b(test|pytest|vitest|jest|playwright)\b/i.test(label)
      ) {
        return "Running tests";
      }
      if (task) return clipFact(task.text, 100);
      if (tool.finishedAt) return clipFact(label, 100);
      return clipFact(`Using ${toolChipLabel(tool.name, tool.arguments)}`, 100);
    }
  }
  return task ? clipFact(task.text, 100) : undefined;
}

export function sessionOutcome(session: AgentSession): { at: string; detail: string } | undefined {
  if (session.archived || session.automationId || session.needsHuman) return undefined;
  if (session.status === "error" && session.error) {
    return { at: session.updatedAt, detail: clipFact(session.error, 140) };
  }
  if (session.status !== "idle") return undefined;
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]!;
    if (message.hidden) continue;
    if (message.role === "user") break;
    if (message.role !== "assistant" || message.toolCalls?.length) continue;
    const detail = operatorVisibleText(message.role, message.content).trim();
    if (detail) return { at: message.createdAt, detail: clipFact(detail, 140) };
  }
  return undefined;
}

/** Review chats: running ones first, then the most recently touched. */
export function reviewSessions(sessions: AgentSession[], limit = 4): AgentSession[] {
  const rows = sessions.filter((s) => !s.archived && isReviewSession(s));
  const running = newestFirst(rows.filter(isActiveSession), (s) => s.updatedAt);
  const rest = newestFirst(
    rows.filter((s) => !isActiveSession(s)),
    (s) => s.updatedAt,
  );
  return [...running, ...rest].slice(0, Math.max(limit, running.length));
}

/** Idle chats touched most recently, to pick back up. */
export function recentSessions(sessions: AgentSession[], limit = 5): AgentSession[] {
  return dedupeRecent(
    newestFirst(
      sessions.filter((s) => !s.archived && !isActiveSession(s) && s.status !== "draft"),
      (s) => s.updatedAt,
    ),
  ).slice(0, limit);
}

/**
 * What a Recent row stands for: a project or board chat is that project / board (kind + id),
 * a named workspace chat (IDE, design, …) without one falls back to kind + name, and a plain
 * agent chat is itself.
 */
export function recentIdentity(
  session: Pick<AgentSession, "id" | "kind" | "title" | "projectId" | "boardId">,
): string {
  const kind = session.kind ?? "agent";
  const owner =
    kind === "project" ? session.projectId : kind === "board" ? session.boardId : undefined;
  if (owner) return `${kind}:${owner}`;
  if (kind !== "agent" && kind !== "review" && session.title.trim()) {
    return `${kind}:name:${session.title.trim().toLowerCase()}`;
  }
  return `${kind}:${session.id}`;
}

/** Drops repeat rows for the same item, keeping the first (callers sort newest first). */
export function dedupeRecent<T extends Parameters<typeof recentIdentity>[0]>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = recentIdentity(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type DashboardRun = { run: AutomationRun; name: string };

/** Job runs queued or running now, then the latest finished ones. */
export function automationActivity(
  automations: Automation[],
  runs: AutomationRun[],
  limit = 4,
): { live: DashboardRun[]; recent: DashboardRun[] } {
  const names = new Map(automations.map((row) => [row.id, row.name]));
  const named = (run: AutomationRun): DashboardRun => ({
    run,
    name: names.get(run.automationId) ?? "Job",
  });
  const sorted = newestFirst(runs, (run) => run.startedAt);
  const live = sorted.filter((r) => r.status === "running" || r.status === "queued").map(named);
  const recent = sorted
    .filter((r) => r.status !== "running" && r.status !== "queued")
    .slice(0, limit)
    .map(named);
  return { live, recent };
}

/** The next clock runs among enabled jobs, including any overdue run. */
export function nextScheduledRuns(automations: Automation[], limit = 3) {
  return automations
    .flatMap((row) =>
      row.enabled && row.nextRunAt && Number.isFinite(Date.parse(row.nextRunAt))
        ? [{ id: row.id, name: row.name, at: row.nextRunAt }]
        : [],
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(0, limit);
}

export const REVIEW_OUTCOME_LABEL: Record<SlackReviewOutcome, string> = {
  approved: "Approved",
  commented: "Commented",
  changesRequested: "Changes requested",
  clean: "No findings",
  skipped: "Skipped",
  failed: "Failed",
  answered: "Answered",
};

export function reviewOutcomeTone(outcome: SlackReviewOutcome): "ok" | "warn" | "danger" | "muted" {
  if (outcome === "approved" || outcome === "clean") return "ok";
  if (outcome === "changesRequested") return "warn";
  if (outcome === "failed") return "danger";
  if (outcome === "skipped") return "muted";
  return "ok";
}

export function reviewerName(reviewers: SlackReviewer[], id: string): string {
  return reviewers.find((row) => row.id === id)?.name || "Reviewer";
}

/** Slack reviews queued or running, plus the latest real (not dry-run) finished ones. */
export function slackReviewActivity(
  runs: SlackReviewRun[],
  active: SlackReviewActive[],
  limit = 4,
): { active: SlackReviewActive[]; recent: SlackReviewRun[] } {
  return {
    active: newestFirst(active, (row) => row.since),
    recent: newestFirst(
      runs.filter((row) => !row.dryRun),
      (row) => row.at,
    ).slice(0, limit),
  };
}
