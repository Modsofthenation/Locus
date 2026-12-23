import type { PatchHunk, PullComment } from "@locus/shared";

export interface PullThread {
  id: string;
  path: string;
  line?: number;
  side: "LEFT" | "RIGHT";
  comments: PullComment[];
}

/** Inline comments grouped into threads, in the order the threads started. */
export function pullThreads(comments: readonly PullComment[]): PullThread[] {
  const threads = new Map<string, PullThread>();
  for (const row of comments) {
    if (!row.path) continue;
    const side = row.side === "LEFT" ? "LEFT" : "RIGHT";
    // A forge without thread ids still groups comments on the same line.
    const id = row.threadId ?? (row.line ? `${row.path}:${side}:${row.line}` : row.id);
    const thread = threads.get(id);
    if (thread) {
      thread.comments.push(row);
      thread.line ??= row.line;
    } else {
      threads.set(id, { id, path: row.path, line: row.line, side, comments: [row] });
    }
  }
  return [...threads.values()];
}

/** Whether a line on one side of the diff is inside this hunk. */
export function hunkHasLine(
  hunk: Pick<PatchHunk, "rows" | "oldStart" | "newStart">,
  line: number | undefined,
  side: "LEFT" | "RIGHT",
): boolean {
  if (!line) return false;
  const start = side === "LEFT" ? hunk.oldStart : hunk.newStart;
  const skip = side === "LEFT" ? "add" : "del";
  const count = hunk.rows.filter((row) => row.kind !== skip).length;
  return line >= start && line < start + count;
}
