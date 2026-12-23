import {
  boardNeedsYouItems,
  askUserItems,
  canonicalToolCall,
  isAskUserToolName,
  isBlenderScriptCall,
  isRequestIntegrationToolName,
  type AgentSession,
  type BoardSummary,
  type BrainSummary,
} from "@locus/shared";

export type InboxBrain = Pick<BrainSummary, "inboxCount"> &
  Partial<Pick<BrainSummary, "updatedAt">>;

export type NeedsYouItem = {
  key: string;
  sessionId?: string;
  /** The pending tool call, for approval rows (`a:` keys). */
  callId?: string;
  boardId?: string;
  objectId?: string;
  commentId?: string;
  section?: "brain";
  title: string;
  detail: string;
  at?: string;
};

// Keys identify queue positions. A fresh run or a new stop in the same chat must resurface.
// Call IDs can repeat across chats, and the display key depends on their ordering.
export function inboxDismissalId(row: NeedsYouItem & { runId?: string; kind?: string }): string {
  return JSON.stringify([
    row.callId ? "approval" : row.key,
    row.sessionId,
    row.callId,
    row.runId,
    row.at,
    row.key === "brain:inbox" || row.kind === "automation" ? row.detail : undefined,
  ]);
}

/** Tool waits that can Approve / Deny without an answer (not ask_user). */
export function isBatchableApproval(name: string): boolean {
  return !isAskUserToolName(name) && !isRequestIntegrationToolName(name);
}

export function batchableApprovals<
  T extends { call: { name: string; arguments?: Record<string, unknown> } },
>(items: T[]): T[] {
  return items.filter(
    (item) =>
      isBatchableApproval(item.call.name) &&
      !isBlenderScriptCall(item.call.name, item.call.arguments),
  );
}

export function needsYouHumanItems(sessions: AgentSession[]): NeedsYouItem[] {
  return needsYouItems(sessions).filter((row) => row.key.startsWith("h:"));
}

function pendingCalls(session: AgentSession) {
  const out = [];
  const seen = new Set<string>();
  for (const message of session.messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.approval !== "needed" || call.finishedAt) continue;
      if (seen.has(call.id)) continue;
      seen.add(call.id);
      out.push(call);
    }
  }
  return out;
}

export function needsYouKeys(session: AgentSession): string[] {
  const keys = pendingCalls(session).map((call) => `a:${call.id}`);
  if (session.needsHuman?.trim()) keys.push(`h:${session.id}`);
  return keys;
}

export function sessionHasNeedsYou(session: AgentSession): boolean {
  if (session.archived) return false;
  return needsYouKeys(session).length > 0;
}

export function needsYouItems(
  sessions: AgentSession[],
  boards?: BoardSummary[],
  brain?: InboxBrain | null,
  dismissedInbox?: string[],
): NeedsYouItem[] {
  const out: NeedsYouItem[] = [];
  const seen = new Set<string>();
  for (const session of sessions) {
    if (session.archived) continue;
    for (const call of pendingCalls(session)) {
      // Call ids are only unique within a chat: parallel attempts on the same model often all
      // wait on `call_0`. Each chat's gate is its own row, so the counts match per-chat badges.
      let key = `a:${call.id}`;
      if (seen.has(key)) key = `a:${call.id}#${session.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const canonical = canonicalToolCall(call.name, call.arguments);
      const question = isAskUserToolName(canonical.name)
        ? askUserItems(canonical.arguments)[0]?.question
        : undefined;
      out.push({
        key,
        sessionId: session.id,
        callId: call.id,
        title: session.title,
        detail: question || call.name.replace(/_/g, " "),
        at: call.startedAt || undefined,
      });
    }
    const reason = session.needsHuman?.trim();
    if (reason) {
      const key = `h:${session.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let at: string | undefined;
      for (let index = session.messages.length - 1; index >= 0; index--) {
        const message = session.messages[index]!;
        if (message.role !== "system" || message.content.trim() !== reason) continue;
        at = message.createdAt;
        break;
      }
      out.push({
        key,
        sessionId: session.id,
        title: session.title,
        detail: reason,
        at: at ?? session.updatedAt,
      });
    }
  }
  for (const row of boardNeedsYouItems(boards ?? [])) {
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    out.push({
      key: row.key,
      boardId: row.boardId,
      objectId: row.objectId,
      commentId: row.commentId,
      title: row.title,
      detail: row.detail,
      at: row.at,
    });
  }
  const inbox = brain?.inboxCount ?? 0;
  if (inbox > 0) {
    out.push({
      key: "brain:inbox",
      section: "brain",
      at: brain?.updatedAt,
      title: "Brain",
      detail: inbox === 1 ? "1 graph correction" : `${inbox} graph corrections`,
    });
  }
  if (!dismissedInbox?.length) return out;
  const hidden = new Set(dismissedInbox);
  return out.filter((item) => !hidden.has(inboxDismissalId(item)));
}

export function needsYouSessions(sessions: AgentSession[]): AgentSession[] {
  return sessions.filter(sessionHasNeedsYou);
}

export function needsYouCount(
  sessions: AgentSession[],
  boards?: BoardSummary[],
  brain?: InboxBrain | null,
  dismissedInbox?: string[],
): number {
  const items = needsYouItems(sessions, boards, brain, dismissedInbox);
  const chats = new Set<string>();
  let count = 0;
  for (const item of items) {
    if (item.sessionId) chats.add(item.sessionId);
    else count += item.section === "brain" ? (brain?.inboxCount ?? 0) : 1;
  }
  return chats.size + count;
}
