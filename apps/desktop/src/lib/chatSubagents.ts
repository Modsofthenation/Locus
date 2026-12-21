import {
  findLiveSubagent,
  formatSubagentKind,
  isSpawnAgentToolName,
  matchSubagent,
  parseSubagentKind,
  type ChatMessage,
  type SubagentLive,
  type ToolCall,
} from "@locus/shared";

export function isChatSubagent(call: ToolCall): boolean {
  return (
    isSpawnAgentToolName(call.name) ||
    ((call.name === "general-task-execution" || call.name === "context-gatherer") &&
      typeof call.arguments.prompt === "string" &&
      !!call.arguments.prompt.trim())
  );
}

// Only move calls with an explicit owner in this reply. Keep approvals accessible.
export function parentChatCalls(calls: ToolCall[]): ToolCall[] {
  if (!calls.some((call) => call.parentToolCallId)) return calls;
  const owners = new Set(
    calls
      .filter((call) => isChatSubagent(call) && !isSpawnAgentToolName(call.name))
      .map((call) => call.id),
  );
  return calls.filter(
    (call) =>
      !call.parentToolCallId ||
      !owners.has(call.parentToolCallId) ||
      call.approval === "needed" ||
      isChatSubagent(call),
  );
}

export function agentLabel(agent: SubagentLive): string {
  return agent.providerCall?.name ?? formatSubagentKind(agent.kind ?? "explore");
}

export function chatSubagent(
  call: ToolCall,
  replyId: string,
  active: boolean,
  agents?: SubagentLive[],
  result = call.result,
  calls: ToolCall[] = [],
): SubagentLive {
  const args = call.arguments;
  if (isSpawnAgentToolName(call.name)) {
    return (
      matchSubagent(agents, call) ?? {
        id: call.id,
        toolCallId: call.id,
        task: typeof args.task === "string" && args.task.trim() ? args.task.trim() : "Subagent",
        status: call.finishedAt ? (call.error ? "error" : "done") : "running",
        lastLine: result,
        kind: parseSubagentKind(args.kind),
      }
    );
  }

  const prompt = String(args.prompt).trim();
  const task = (typeof args.explanation === "string" && args.explanation.trim()) || prompt;
  const status = call.error ? "error" : call.finishedAt ? "done" : active ? "running" : "unknown";
  // Kiro can interleave sibling calls. Only show output linked to this delegation.
  const files = Array.isArray(args.contextFiles)
    ? args.contextFiles.flatMap((file) => (typeof file?.path === "string" ? [file.path] : []))
    : [];
  const messages: ChatMessage[] = [
    {
      id: call.id + "-prompt",
      role: "user",
      content: [
        task !== prompt ? task : "",
        prompt,
        files.length ? "Context files\n" + files.join("\n") : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      createdAt: call.startedAt,
    },
  ];
  const children = calls.filter(
    (child) => child.parentToolCallId === call.id && child.id !== call.id,
  );
  let lastActivityAt = call.lastActivityAt ?? call.startedAt;
  for (const child of children) {
    const time = child.finishedAt ?? child.lastActivityAt ?? child.startedAt;
    if (Date.parse(time) > Date.parse(lastActivityAt)) lastActivityAt = time;
    // Never start a perpetual timer for a child with no terminal event.
    const missing = status !== "running" && !child.finishedAt && !child.result && !child.error;
    messages.push({
      id: call.id + "-child-" + child.id,
      role: missing ? "system" : "assistant",
      content: missing
        ? "No result reported for " + child.name + "\n\n" + JSON.stringify(child.arguments)
        : "",
      toolCalls: missing ? undefined : [child],
      createdAt: child.startedAt,
    });
  }
  if (!children.length)
    messages.push({
      id: call.id + "-scope",
      role: "system",
      content:
        "Kiro has not linked any commands to this assignment. Unassigned commands appear in the parent chat.",
      createdAt: call.startedAt,
    });
  const output = result?.trim() || call.error?.trim();
  const progress = call.subagentProgress?.trim();
  if (progress && progress !== output)
    messages.push({
      id: call.id + "-progress",
      role: "assistant",
      content: progress,
      createdAt: lastActivityAt,
    });
  if (output || status !== "running")
    messages.push({
      id: call.id + "-output",
      role: output ? "assistant" : "system",
      content:
        output ||
        (status === "unknown"
          ? "The parent reply ended without a completion event."
          : "Kiro reported completion without a summary."),
      createdAt: call.finishedAt ?? lastActivityAt,
    });
  return {
    id: call.id,
    toolCallId: call.id,
    task,
    status,
    messages,
    providerCall: {
      lastActivityAt,
      replyId,
      name: call.name,
      startedAt: call.startedAt,
      finishedAt: call.finishedAt,
    },
    lastLine: (output ?? progress)?.split("\n")[0],
  };
}

export function currentSubagent(
  open: SubagentLive,
  agents: SubagentLive[] | undefined,
  messages: ChatMessage[],
  running: boolean,
): SubagentLive {
  if (!open.providerCall) return findLiveSubagent(agents, open) ?? open;
  const reply = messages.find((row) => row.id === open.providerCall?.replyId);
  const call = reply?.toolCalls?.find((item) => item.id === open.toolCallId);
  if (!reply || !call || !isChatSubagent(call))
    return { ...open, status: open.status === "running" ? "unknown" : open.status };
  return chatSubagent(
    call,
    reply.id,
    running && reply === messages.at(-1),
    agents,
    call.result,
    reply.toolCalls,
  );
}
