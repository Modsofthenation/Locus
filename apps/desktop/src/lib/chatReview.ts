import {
  matchSlashMenu,
  sessionRuntime,
  type AgentSession,
  type AgentSkill,
  isHiddenChatMessage,
  operatorVisibleText,
  toolCallState,
  toolCallCommand,
  workspaceChangesFromMessages,
  type ChatMessage,
  type ToolCall,
} from "@locus/shared";
import { checkCategory, recordedChecks, latestChecks } from "./chatChecks";
import { latestTurnOutcome } from "./turnOutcome";

export function activityDigest(messages: ChatMessage[]) {
  const rows = messages.filter((row) => !isHiddenChatMessage(row));
  const calls = new Map<string, { call: ToolCall; id: string }>();
  for (const row of rows)
    for (const call of row.toolCalls ?? []) {
      calls.set(call.id, { call, id: calls.get(call.id)?.id ?? row.id });
    }
  const entries = [...calls.values()];
  const approvals = entries.filter(({ call }) => toolCallState(call) === "approval");
  const checks = latestChecks(recordedChecks(entries));
  return {
    approvals,
    checks,
    files: workspaceChangesFromMessages(rows),
    calls: entries.length,
    reply: [...rows].reverse().find((row) => row.role === "assistant" && row.content.trim()),
  };
}

export function repeatedFailures(calls: ToolCall[]) {
  const counts = new Map<string, number>();
  for (const call of calls) {
    const command = toolCallCommand(call);
    if (!command) continue;
    const state = toolCallState(call);
    if (state === "failed") counts.set(command, (counts.get(command) ?? 0) + 1);
    if (state === "done") counts.delete(command);
  }
  return [...counts].filter(([, count]) => count >= 2);
}

export function chapters(messages: ChatMessage[]) {
  const groups: { prompt: ChatMessage; messages: ChatMessage[] }[] = [];
  for (const row of messages) {
    if (isHiddenChatMessage(row)) continue;
    if (row.role === "user" && !row.steer) groups.push({ prompt: row, messages: [] });
    groups.at(-1)?.messages.push(row);
  }
  return groups.map(({ prompt, messages }, index) => ({
    prompt,
    reply: [...messages].reverse().find((m) => m.role === "assistant" && m.content.trim()),
    decisions: messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => operatorVisibleText(m.role, m.content))
      .filter((t) => /\b(decided|agreed|must|never|always|decision)\b/i.test(t))
      .map((t) => t.slice(0, 350)),
    title: operatorVisibleText(prompt.role, prompt.content).trim().slice(0, 120) || "Attachment",
    outcome:
      index === groups.length - 1 ? undefined : latestTurnOutcome({ messages, status: "idle" }),
    shots: messages.filter((m) => m.role !== "user" && (m.screenshotBase64 || m.screenshotName)),
  }));
}

export function taskBrief(session: AgentSession) {
  const rows = session.messages.filter((m) => !isHiddenChatMessage(m));
  const goal = rows.filter((m) => m.role === "user" && !m.steer).at(-1);
  const decisions = rows
    .filter(
      (m) =>
        (m.role === "user" || m.role === "assistant") &&
        /\b(decided|agreed|must|never|always|decision)\b/i.test(m.content),
    )
    .slice(-4);
  const remaining = (session.taskList ?? session.plan?.items ?? []).filter(
    (task) => task.status !== "done",
  );
  return [
    "Goal",
    goal ? operatorVisibleText(goal.role, goal.content).slice(0, 1200) : session.title,
    "Decisions and constraints",
    ...decisions.map((m) => "- " + operatorVisibleText(m.role, m.content).slice(0, 360)),
    "Remaining work",
    ...remaining.map((t) => "- " + t.text),
  ].join("\n");
}

export function contextHints(session: AgentSession, draft: string, paths: string[]) {
  if (draft.startsWith("/")) return [];
  const hints: string[] = [];
  if (/\b(?:last (?:file|edit)|file (?:you |we )?(?:just )?(?:changed|edited))\b/i.test(draft)) {
    for (const row of session.messages.slice(-100).reverse()) {
      if (isHiddenChatMessage(row)) continue;
      const path = workspaceChangesFromMessages([row]).at(-1)?.path;
      if (path) {
        if (!draft.includes("@" + path)) hints.push("@" + path);
        break;
      }
    }
  }
  if (/\b(?:failing|failed|broken) (?:test|check|build)\b/i.test(draft)) {
    const failed = activityDigest(session.messages.slice(-100))
      .checks.filter((c) => !c.passed)
      .at(-1);
    if (failed && !draft.includes(failed.command))
      hints.push("> Failed command: " + failed.command);
  }
  const words = draft.toLowerCase().match(/[a-z0-9_-]{4,}/g) ?? [];
  for (const path of paths) {
    if (
      !/\s/.test(path) &&
      !draft.includes("@" + path) &&
      words.some((w) => path.toLowerCase().includes(w))
    )
      hints.push("@" + path);
  }
  const match = draft.match(/(?:^|\s)@(message|commit|branch)(?::([^\s]*))?$/i);
  if (match) {
    const kind = match[1]?.toLowerCase();
    const q = (match[2] ?? "").toLowerCase();
    if (kind === "branch" && session.gitBranch) hints.push("Branch " + session.gitBranch);
    for (const row of session.messages.slice(-100).reverse()) {
      if (isHiddenChatMessage(row)) continue;
      const text = operatorVisibleText(row.role, row.content);
      if (
        kind === "message" &&
        (row.role === "user" || row.role === "assistant") &&
        text.trim() &&
        text.toLowerCase().includes(q)
      )
        hints.push("> " + row.role + " · " + text.trim().slice(0, 500).replaceAll("\n", "\n> "));
      if (kind === "commit")
        for (const id of text.match(/\b[0-9a-f]{7,40}\b/gi) ?? []) {
          if (/[a-f]/i.test(id) && id.toLowerCase().startsWith(q)) hints.push("Commit " + id);
        }
      if (hints.length >= 4) break;
    }
  }
  return [...new Set(hints)].slice(0, 4);
}

/** Keep display order and keyboard selection identical. Never promote destructive commands. */
export function rankedCommands(query: string, session: AgentSession, skills?: AgentSkill[]) {
  const items = matchSlashMenu(query, sessionRuntime(session), skills);
  if (items.length < 2) return items;
  const preferred = session.compactSummary
    ? "fork"
    : session.compare
      ? "workers"
      : !session.messages.length
        ? "plan"
        : undefined;
  if (!preferred) return items;
  const score = (item: (typeof items)[number]) =>
    Number(item.kind === "command" && item.command.id === preferred);
  return items.sort((a, b) => score(b) - score(a));
}

// Deliberately conservative. Only flag opposite directives with identical objects.
export function possibleConflict(draft: string, instructions: string) {
  function directives(text: string) {
    return Array.from(
      text
        .toLowerCase()
        .matchAll(
          /(?:^|[.!?\n]\s*)(always|never|do not|don't|must|must not)\s+([^.!?\n]{3,120})(?=[.!?\n]|$)/gm,
        ),
      (m) => ({ negative: /never|not|don't/.test(m[1]!), object: m[2]!.trim() }),
    );
  }
  const existing = directives(instructions);
  return directives(draft).find((d) =>
    existing.some((e) => e.object === d.object && e.negative !== d.negative),
  )?.object;
}

export function activityStages(calls: ToolCall[]) {
  const stages: { label: string; count: number }[] = [];
  for (const call of calls) {
    const command = toolCallCommand(call);
    const label = command
      ? checkCategory(command)
        ? "Checking the changes"
        : "Running commands"
      : /read|list|search|grep|glob/i.test(call.name)
        ? "Inspecting the workspace"
        : /write|patch|edit|rename/i.test(call.name)
          ? "Editing files"
          : /browser|screenshot/i.test(call.name)
            ? "Inspecting the interface"
            : "Using tools";
    const tail = stages.at(-1);
    if (tail?.label === label) tail.count++;
    else stages.push({ label, count: 1 });
  }
  return stages;
}

export function repeatedOperation(calls: ToolCall[]) {
  const last = calls.at(-1);
  if (!last || calls.length < 3 || toolCallState(last) !== "done") return;
  const path = last.arguments?.path;
  if (!path || !/read|write|edit|patch/i.test(last.name)) return;
  // A → B → A full-file writes can signal that an agent is undoing its own fixes.
  const [first, middle] = calls.slice(-3);
  if (
    last.name === "file_write" &&
    typeof last.arguments.content === "string" &&
    [first, middle].every(
      (c) => c?.name === last.name && c.arguments.path === path && toolCallState(c) === "done",
    ) &&
    first?.arguments.content === last.arguments.content &&
    typeof middle?.arguments.content === "string" &&
    middle.arguments.content !== last.arguments.content
  )
    return "Restored earlier content in " + String(path).slice(0, 100);
  const signature = JSON.stringify(last.arguments);
  const same = calls
    .slice(-3)
    .every(
      (c) =>
        c.name === last.name &&
        toolCallState(c) === "done" &&
        JSON.stringify(c.arguments) === signature,
    );
  if (same) return "Repeated " + last.name + " on " + String(path).slice(0, 100);
}
