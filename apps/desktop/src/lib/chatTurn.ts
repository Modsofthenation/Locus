import {
  BUILTIN_SLASH_NAMES,
  formatSkillPrompt,
  lastUserMessage,
  isHiddenChatMessage,
  parseFixLocusCommand,
  parsePlanCommand,
  parseSkillCommand,
  pasteChipPromptMatches,
  pasteChipToken,
  promptMatchesQueue,
  slashCommandFromInput,
  type AgentRuntime,
  type AgentSkill,
  type ChatAttachment,
  type ChatMessage,
  type PromptQueueItem,
  type SlashCommand,
} from "@locus/shared";

export type ChatLandedSession = {
  status: string;
  messages: ChatMessage[];
  queue?: PromptQueueItem[];
};

export type ComposerIntent =
  | { kind: "noop" }
  | { kind: "plan-mode" }
  | { kind: "plan-task"; task: string }
  | { kind: "slash"; command: SlashCommand }
  | { kind: "fix-locus"; note?: string }
  | { kind: "skill"; prompt: string; skillName: string }
  | { kind: "chat"; content: string; plan: boolean; steer: boolean };

export type ChatPostOpts = {
  plan?: boolean;
  skill?: string;
  steer?: boolean;
  attachments?: Array<{ name: string; mime?: string; contentBase64: string }>;
  focusPath?: string;
  assetRefs?: string[];
};

export type EchoAttachment = { name: string; type?: string; size: number };

export const DROPPED_CHAT_ERROR =
  "Couldn't send — connection dropped. Your message is still in the box.";

/** Plan / slash / skill / steer vs a normal Turn send. Queue bypasses this and always chats. */
export function resolveComposerIntent(input: {
  text: string;
  fileCount: number;
  turning: boolean;
  planning: boolean;
  runtime: AgentRuntime;
  skills: AgentSkill[];
}): ComposerIntent {
  if (!input.text.trim() && input.fileCount === 0) return { kind: "noop" };
  const planTask = parsePlanCommand(input.text);
  if (planTask !== undefined) {
    return planTask ? { kind: "plan-task", task: planTask } : { kind: "plan-mode" };
  }
  const fixNote = parseFixLocusCommand(input.text);
  if (fixNote !== undefined)
    return fixNote ? { kind: "fix-locus", note: fixNote } : { kind: "fix-locus" };
  const command = slashCommandFromInput(input.text, input.runtime);
  if (command) return { kind: "slash", command };
  const skillHit = parseSkillCommand(input.text, input.skills, BUILTIN_SLASH_NAMES);
  if (skillHit) {
    return {
      kind: "skill",
      prompt: formatSkillPrompt(skillHit.skill, skillHit.rest),
      skillName: skillHit.skill.name,
    };
  }
  return {
    kind: "chat",
    content: input.text,
    plan: input.planning,
    steer: input.turning,
  };
}

/** True when POST /chat likely landed even though the client lost the response. */
export function chatPromptLanded(session: ChatLandedSession, content: string): boolean {
  const last = lastUserMessage(session.messages);
  if (!last) return false;
  if (!pasteChipPromptMatches(content, last.content)) return false;
  const index = session.messages.lastIndexOf(last);
  const after = session.messages.slice(index + 1);
  if (session.status === "running") return true;
  return !after.some((message) => message.role === "assistant" && message.content.trim());
}

export function outboundPromptLanded(session: ChatLandedSession, pending: ChatMessage): boolean {
  if (chatPromptLanded(session, pending.content)) return true;
  if (promptMatchesQueue(session.queue, pending.content)) return true;
  if (pending.content.trim()) return false;
  const last = lastUserMessage(session.messages);
  return Boolean(last && last.createdAt >= pending.createdAt);
}

export function echoUserMessage(
  content: string,
  opts?: { steer?: boolean; files?: EchoAttachment[] },
): ChatMessage {
  const files = opts?.files ?? [];
  return {
    id: `pending-${Date.now()}`,
    role: "user",
    content: content.trim(),
    steer: opts?.steer || undefined,
    attachments: files.length
      ? files.map((file) => ({
          name: file.name,
          mime: file.type || "application/octet-stream",
          bytes: file.size,
          storedName: file.name,
        }))
      : undefined,
    createdAt: new Date().toISOString(),
  };
}

export function chatPostBody(opts: ChatPostOpts): ChatPostOpts | undefined {
  const body: ChatPostOpts = {
    ...(opts.plan ? { plan: true } : {}),
    ...(opts.skill ? { skill: opts.skill } : {}),
    ...(opts.steer ? { steer: true } : {}),
    ...(opts.attachments ? { attachments: opts.attachments } : {}),
    ...(opts.focusPath ? { focusPath: opts.focusPath } : {}),
    ...(opts.assetRefs?.length ? { assetRefs: opts.assetRefs } : {}),
  };
  return Object.keys(body).length ? body : undefined;
}

export function recoverDroppedChat(
  fresh: ChatLandedSession | null,
  content: string,
): "landed" | "restore" {
  if (fresh && chatPromptLanded(fresh, content)) return "landed";
  return "restore";
}

/**
 * The prompt the operator typed, from a stored user message: the server rewrites clipboard
 * chips to "name at /workspace/.locus-attachments/stored" and appends an "Attached files:"
 * list. Undo both so Edit/Retry resend the original text with the files re-attached.
 */
export function editablePromptText(
  content: string,
  attachments: Pick<ChatAttachment, "name" | "storedName">[] = [],
): string {
  if (!attachments.length) return content;
  let text = content;
  const listAt = text.search(/(?:^|\n\n)Attached files:\n- /);
  if (listAt >= 0) {
    const list = text.slice(listAt).replace(/^\n\n/, "");
    const lines = list.split("\n").slice(1);
    const onlyFiles = lines.every((line) =>
      attachments.some((item) => line.startsWith(`- ${item.name} (`)),
    );
    if (onlyFiles) text = text.slice(0, listAt);
  }
  for (const item of attachments) {
    const note = `${item.name} at /workspace/.locus-attachments/${item.storedName}`;
    const at = text.indexOf(note);
    if (at < 0) continue;
    let start = at;
    let end = at + note.length;
    // The server pads a note with a newline when it touched non-space text.
    if (text[start - 1] === "\n" && start > 0 && !/\s/.test(text[start - 2] ?? " ")) start -= 1;
    if (text[end] === "\n" && end < text.length && !/\s/.test(text[end + 1] ?? " ")) end += 1;
    text = `${text.slice(0, start)}${pasteChipToken(item.name)}${text.slice(end)}`;
  }
  return text;
}

/** A tool call in the latest turn is waiting for the operator to approve it. */
export function awaitingApproval(messages: ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user") return false;
    if (message.toolCalls?.some((call) => call.approval === "needed" && !call.finishedAt)) {
      return true;
    }
  }
  return false;
}

/**
 * Screen-reader status for a turn: announced only when it changes state, never per token.
 * `wasTurning` is the previous `turning`; `stopped` says the operator pressed Stop.
 */
export function turnAnnouncement(args: {
  turning: boolean;
  wasTurning: boolean;
  approval: boolean;
  stopped: boolean;
  previous: string;
}): string {
  if (args.turning) return args.approval ? "Waiting for approval" : "Working";
  if (args.wasTurning) return args.stopped ? "Stopped" : "Done";
  return args.previous;
}

// A CLI can send reasoning and complete several tools before its first text delta.
export function turnProgress(messages: ChatMessage[], liveThought?: string) {
  let start = messages.length - 1;
  while (start > 0) {
    const row = messages[start]!;
    if (row.role === "user" && !row.steer && !isHiddenChatMessage(row)) break;
    start--;
  }
  const turn = messages.slice(Math.max(0, start)).filter((m) => !isHiddenChatMessage(m));
  const replies = turn.filter((m) => m.role === "assistant");
  const latest = replies.at(-1);
  const calls = [...new Map(turn.flatMap((m) => m.toolCalls ?? []).map((c) => [c.id, c])).values()];
  const first = replies.find((m) => m.firstTokenAt);
  function phase() {
    if (liveThought?.trim()) return "Thinking";
    if (latest?.content.trim() && !latest.toolCalls?.length) return "Generating response";
    if (calls.length) return "Working";
    if (replies.some((m) => m.thinking?.trim())) return "Thinking";
    if (first || replies.some((m) => m.content.trim() || m.usage?.outputTokens)) return "Working";
    return "Waiting for agent";
  }
  return { turn, latest, calls, first, phase: phase(), liveThought };
}
