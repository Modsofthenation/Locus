import type {
  AgentSession,
  Automation,
  AutomationRun,
  BoardSummary,
  BrainSummary,
} from "@locus/shared";
import { buildInboxRows, type InboxRow } from "./inboxList";

export type NeedsYouSummary = {
  /** Every item waiting on the operator: approvals, questions, boards, Brain, failing jobs. */
  rows: InboxRow[];
  /** Chats with at least one item waiting (an approval, a question or a human stop). */
  sessionIds: Set<string>;
  /** Items waiting: Home's heading, the Home sidebar subtitle and the rail badge. */
  count: number;
};

/**
 * The one source for "needs you" numbers. Home's queue, the Live swarm, the Home sidebar
 * subtitle, the rail badge and a section header's "N needs you" all derive from this, so they
 * agree. Count chats with `sessionIds` (a run that waits is one run) and items with `count`.
 */
export function selectNeedsYou(input: {
  sessions: AgentSession[];
  boards?: BoardSummary[];
  brain?: Pick<BrainSummary, "inboxCount"> | null;
  automations?: Automation[];
  runs?: AutomationRun[];
}): NeedsYouSummary {
  const rows = buildInboxRows(input);
  const sessionIds = new Set<string>();
  for (const row of rows) if (row.sessionId) sessionIds.add(row.sessionId);
  return { rows, sessionIds, count: rows.length };
}

/** How many of `sessions` are waiting on you, by the shared selector's chats. */
export function needsYouIn(
  summary: Pick<NeedsYouSummary, "sessionIds">,
  sessions: Array<Pick<AgentSession, "id">>,
): number {
  return sessions.filter((session) => summary.sessionIds.has(session.id)).length;
}
