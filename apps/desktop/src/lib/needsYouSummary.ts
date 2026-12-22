import type { AgentSession, Automation, AutomationRun, BoardSummary } from "@locus/shared";
import { buildInboxRows, type InboxRow } from "./inboxList";
import { inboxDismissalId, type InboxBrain } from "./needsYou";

/** One stopped job run. The inbox lists a job's latest run; the Live swarm lists each of them. */
export function runDismissalId(runId: string): string {
  return JSON.stringify(["run", runId]);
}

type InboxInput = Parameters<typeof buildInboxRows>[0];

/** Hide or restore dismissals, dropping ids whose request was resolved or run is gone. */
export function updateDismissedInbox(
  current: string[],
  input: InboxInput,
  change: { hide?: string[]; restore?: string[] },
): string[] {
  const live = new Set(buildInboxRows(input).map(inboxDismissalId));
  for (const run of input.runs ?? []) {
    if (run.status === "needs_you") live.add(runDismissalId(run.id));
  }
  const ids = new Set([...current, ...(change.hide ?? [])].filter((id) => live.has(id)));
  for (const id of change.restore ?? []) ids.delete(id);
  return [...ids];
}

/** Every id that can hide this inbox row, so a restore clears a swarm dismissal too. */
export function rowDismissalIds(row: InboxRow): string[] {
  return [inboxDismissalId(row), ...(row.runId ? [runDismissalId(row.runId)] : [])];
}

export function partitionInbox(all: InboxRow[], ids: string[] = []) {
  const hidden = new Set(ids);
  const rows: InboxRow[] = [];
  const dismissed: InboxRow[] = [];
  for (const row of all) {
    const hide = hidden.size > 0 && rowDismissalIds(row).some((id) => hidden.has(id));
    (hide ? dismissed : rows).push(row);
  }
  return { rows, dismissed };
}

const storageKey = "locus.dismissedInbox";
export function loadDismissedInbox(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return ids;
  } catch {
    // Storage may be unavailable.
  }
  return [];
}

export function saveDismissedInbox(ids: string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(ids));
  } catch {
    // Dismissals still work for this visit.
  }
}

export type NeedsYouSummary = {
  /** Every item waiting on the operator: approvals, questions, boards, Brain, failing jobs. */
  rows: InboxRow[];
  dismissed: InboxRow[];
  /** Chats with at least one item waiting (an approval, a question or a human stop). */
  sessionIds: Set<string>;
  /** Job runs that stopped for you and were dismissed, directly or through their chat or job. */
  dismissedRunIds: Set<string>;
  /** Items waiting: Home's heading, the Home sidebar subtitle and the rail badge. */
  count: number;
};

/**
 * The one source for "needs you" numbers. Home's queue, the Live swarm, the Home sidebar
 * subtitle, the rail badge and a section header's "N needs you" all derive from this, so they
 * agree. Count chats with `sessionIds` (a run that waits is one run) and items with `count`.
 */
export function selectNeedsYou(input: {
  dismissedInbox?: string[];
  sessions: AgentSession[];
  boards?: BoardSummary[];
  brain?: InboxBrain | null;
  automations?: Automation[];
  runs?: AutomationRun[];
}): NeedsYouSummary {
  const { rows, dismissed } = partitionInbox(buildInboxRows(input), input.dismissedInbox);
  const sessionIds = new Set<string>();
  for (const row of rows) if (row.sessionId) sessionIds.add(row.sessionId);
  const dismissedRunIds = new Set<string>();
  if (input.dismissedInbox?.length) {
    const ids = new Set(input.dismissedInbox);
    const jobRuns = new Set(dismissed.map((row) => row.runId));
    const chats = new Set(dismissed.map((row) => row.sessionId));
    for (const run of input.runs ?? []) {
      if (run.status !== "needs_you") continue;
      const viaChat = run.sessionId && chats.has(run.sessionId) && !sessionIds.has(run.sessionId);
      if (ids.has(runDismissalId(run.id)) || jobRuns.has(run.id) || viaChat) {
        dismissedRunIds.add(run.id);
      }
    }
  }
  return { rows, dismissed, sessionIds, dismissedRunIds, count: rows.length };
}

/** How many of `sessions` are waiting on you, by the shared selector's chats. */
export function needsYouIn(
  summary: Pick<NeedsYouSummary, "sessionIds">,
  sessions: Array<Pick<AgentSession, "id">>,
): number {
  return sessions.filter((session) => summary.sessionIds.has(session.id)).length;
}
