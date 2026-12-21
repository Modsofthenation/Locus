import type { AgentSession } from "@locus/shared";
import { sessionHasNeedsYou } from "@/lib/needsYou";

/** A parallel attempt (not the race's parent): `compare.kind === "workers"` with a parent. */
export function isRaceAttempt(session: AgentSession): boolean {
  return (
    session.compare?.kind === "workers" &&
    session.compare.role !== "parent" &&
    Boolean(session.compare.parentId)
  );
}

/** "#2 · mistral" for a race attempt; undefined for any other chat. */
export function raceAttemptLabel(session: AgentSession): string | undefined {
  if (!isRaceAttempt(session)) return undefined;
  return [`#${session.compare!.role}`, session.model].filter(Boolean).join(" · ");
}

/** A racer's title without its " · 2 Provider" suffix: the task it shares with its siblings. */
export function raceTaskTitle(session: AgentSession): string {
  const role = session.compare?.role;
  if (!role || !isRaceAttempt(session)) return session.title;
  const suffix = new RegExp(` · ${role.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: .*)?$`);
  return session.title.replace(suffix, "") || session.title;
}

export type RaceRow = { session: AgentSession; attempts: AgentSession[] };

/**
 * Nest each race's attempts under their parent when the parent is in `rows`, in attempt order.
 * Attempts whose parent is filtered out stay top-level (they still read "#2 · model").
 */
export function nestRaceAttempts(rows: AgentSession[]): RaceRow[] {
  const ids = new Set(rows.map((row) => row.id));
  const byParent = new Map<string, AgentSession[]>();
  for (const row of rows) {
    const parentId = row.compare?.parentId;
    if (!isRaceAttempt(row) || !parentId || !ids.has(parentId)) continue;
    byParent.set(parentId, [...(byParent.get(parentId) ?? []), row]);
  }
  const order = (row: AgentSession) => Number(row.compare?.role) || 0;
  return rows
    .filter((row) => !(isRaceAttempt(row) && ids.has(row.compare?.parentId ?? "")))
    .map((session) => ({
      session,
      attempts: [...(byParent.get(session.id) ?? [])].sort((a, b) => order(a) - order(b)),
    }));
}

/** Short state of one attempt for its sidebar row. */
export function raceAttemptStatus(session: AgentSession): string {
  if (sessionHasNeedsYou(session)) return "Needs you";
  if (session.status === "running" || session.status === "provisioning") return "Running";
  if (session.status === "error" || session.error) return "Error";
  return session.messages.some((m) => m.role === "assistant") ? "Done" : "Waiting";
}

/** "Race · 3 attempts · 2 need you" for a parent row. */
export function raceParentMeta(attempts: AgentSession[]): string {
  const waiting = attempts.filter(sessionHasNeedsYou).length;
  const running = attempts.filter(
    (row) => row.status === "running" || row.status === "provisioning",
  ).length;
  return [
    `Race · ${attempts.length} attempts`,
    waiting ? `${waiting} need${waiting === 1 ? "s" : ""} you` : null,
    running ? `${running} running` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
