import { lineChangeMarksFromText } from "@locus/shared";

/** One file the agent wrote since the last review: its text before, and as the agent left it. */
export type AgentEdit = { before: string; after: string };
export type AgentEdits = Record<string, AgentEdit>;

export type AgentChange = { path: string; line: number };

/**
 * Lines in `content` that came from the agent, as 1-based line numbers. Lines the user has changed
 * since the agent wrote the file are left out.
 */
export function agentLines(edit: AgentEdit, content: string): number[] {
  const mine = new Set<number>();
  if (content !== edit.after) {
    for (const mark of lineChangeMarksFromText(edit.after, content)) {
      if (mark.kind === "del") continue;
      for (let i = 0; i < mark.lineCount; i += 1) mine.add(mark.startLine + i);
    }
  }
  const lines: number[] = [];
  for (const mark of lineChangeMarksFromText(edit.before, content)) {
    if (mark.kind === "del") continue;
    for (let i = 0; i < mark.lineCount; i += 1) {
      if (!mine.has(mark.startLine + i)) lines.push(mark.startLine + i);
    }
  }
  return lines;
}

/** First line of each changed block, file by file, so Prev and Next can walk all of them. */
export function agentChangeStops(
  edits: AgentEdits,
  contentOf: (path: string) => string | undefined,
): AgentChange[] {
  const stops: AgentChange[] = [];
  for (const path of Object.keys(edits).sort()) {
    const edit = edits[path]!;
    const marks = lineChangeMarksFromText(edit.before, contentOf(path) ?? edit.after);
    for (const mark of marks) stops.push({ path, line: Math.max(1, mark.startLine) });
    if (!marks.length) stops.push({ path, line: 1 });
  }
  return stops;
}

/** The stop after (or before) the caret, wrapping at the ends. */
export function nextAgentChange(
  stops: AgentChange[],
  at: AgentChange,
  delta: 1 | -1,
): AgentChange | undefined {
  if (!stops.length) return undefined;
  const order = (stop: AgentChange) =>
    stop.path === at.path ? stop.line - at.line : stop.path < at.path ? -Infinity : Infinity;
  if (delta > 0) return stops.find((stop) => order(stop) > 0) ?? stops[0];
  return stops.filter((stop) => order(stop) < 0).at(-1) ?? stops.at(-1);
}

/** Keep the oldest `before` until the user marks the changes reviewed. */
export function noteAgentEdit(edits: AgentEdits, path: string, next: AgentEdit): AgentEdits {
  const before = edits[path]?.before ?? next.before;
  if (before === next.after) {
    const { [path]: _gone, ...rest } = edits;
    return rest;
  }
  return { ...edits, [path]: { before, after: next.after } };
}
