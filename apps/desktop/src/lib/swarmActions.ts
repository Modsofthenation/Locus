import {
  askUserItems,
  canonicalToolCall,
  clipFact,
  isAskUserToolName,
  toolActivityLabel,
  type AgentSession,
} from "@locus/shared";

/**
 * What the live swarm can do for a waiting chat without opening it. The same requests the
 * Inbox decision card makes: resolve a pending approval, answer a single question, or reply
 * to a "Needs a human" stop with the next chat message.
 */
export type SwarmAsk =
  | { type: "approval"; callId: string; label: string }
  | {
      type: "question";
      callId: string;
      question: string;
      choices: string[];
      allowFreeText: boolean;
    }
  /** An ask_user form with several questions: answered in the chat. */
  | { type: "form"; callId: string; count: number }
  | { type: "reply"; reason: string };

/** The first thing the chat is waiting on you for, if any. */
export function swarmAsk(session: AgentSession | undefined): SwarmAsk | undefined {
  if (!session || session.archived) return undefined;
  for (const message of session.messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.approval !== "needed" || call.finishedAt) continue;
      const canonical = canonicalToolCall(call.name, call.arguments);
      if (!isAskUserToolName(canonical.name)) {
        return {
          type: "approval",
          callId: call.id,
          label: clipFact(toolActivityLabel(call.name, call.arguments), 90),
        };
      }
      const items = askUserItems(canonical.arguments);
      if (items.length > 1) return { type: "form", callId: call.id, count: items.length };
      const item = items[0];
      return {
        type: "question",
        callId: call.id,
        question: item?.question ?? "The agent has a question",
        choices: item?.choices ?? [],
        allowFreeText: item ? item.allowFreeText : true,
      };
    }
  }
  const reason = session.needsHuman?.trim();
  return reason ? { type: "reply", reason: clipFact(reason, 140) } : undefined;
}

/** A chat mid-turn can be stopped, or steered with a note it reads before its next step. */
export function canSteer(session: AgentSession | undefined): boolean {
  return Boolean(session && !session.archived && session.status === "running");
}
