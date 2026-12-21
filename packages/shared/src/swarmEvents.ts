import { toolCallPassed } from "./models/workerCompare.js";
import { canonicalToolName } from "./models/toolChip.js";
import type { AgentSession } from "./models/session.js";
export type ToolLane = "read" | "search" | "edit" | "shell" | "test" | "web" | "agent" | "other";

const TEST_RE = /\b(test|tests|pytest|vitest|jest|mocha|playwright|cargo test|go test|rspec)\b/i;

export function commandOf(args: Record<string, unknown>): string {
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

// Persist only categories and identifiers. Tool input, paths and chat text stay in the session.
export type SwarmEvent = {
  session: string;
  id: string;
  at: number;
  kind: ToolLane | "overlap" | "approval" | "message" | "turn" | "reply" | "error" | "complete";
  state: "start" | "finish" | "failed" | "waiting";
  peer?: string;
};
export function swarmEvents(s: AgentSession, tail = false) {
  const events: SwarmEvent[] = [];
  const add = (
    id: string,
    time: string,
    kind: SwarmEvent["kind"],
    state: SwarmEvent["state"],
    peer?: string,
  ) => {
    const at = Date.parse(time);
    if (Number.isFinite(at))
      events.push({ session: s.id, id, at, kind, state, ...(peer ? { peer } : {}) });
  };
  for (const m of tail ? s.messages.slice(-4) : s.messages) {
    if (m.hidden) continue;
    const peer = m.speaker?.sessionId;
    if (peer && peer !== s.id) add(m.id, m.createdAt, "message", "finish", peer);
    else if (m.role === "user") add(m.id, m.createdAt, "turn", "start");
    else if (m.role === "assistant" && !m.toolCalls?.length)
      add(m.id, m.createdAt, "reply", "finish");
    for (const c of m.toolCalls ?? []) {
      const lane = toolLane(c.name, c.arguments);
      const id = JSON.stringify([m.id, c.id]);
      add(id, c.startedAt, lane, "start");
      if (c.approval === "needed" && !c.finishedAt) add(id, c.startedAt, "approval", "waiting");
      if (c.finishedAt) add(id, c.finishedAt, lane, toolCallPassed(c) ? "finish" : "failed");
    }
  }
  if (s.status === "error" || s.workerInterrupted) add(s.updatedAt, s.updatedAt, "error", "failed");
  else if (
    s.status === "idle" &&
    !s.needsHuman &&
    s.messages.at(-1)?.role === "assistant" &&
    !s.messages.at(-1)?.hidden &&
    !s.messages.at(-1)?.toolCalls?.length
  )
    add(s.messages.at(-1)!.id, s.messages.at(-1)!.createdAt, "complete", "finish");
  return events;
}
