/**
 * A unified-diff patch (hunks only, the shape GitHub's `patch` field has) built from a file's text
 * before and after. For forges whose API lists a change's files but not their diff (Azure DevOps,
 * the Gitea / Forgejo compare API): the server reads both versions and diffs them here.
 */
import { lineDiff, type LineDiffRow } from "../workspaceChanges.js";

const PATCH_CONTEXT = 3;

/** `@@ -a,b +c,d @@` hunks from `before` to `after`; "" when nothing changed. */
export function unifiedPatchFromTexts(
  before: string,
  after: string,
  context = PATCH_CONTEXT,
): string {
  const rows = lineDiff(before, after);
  const changed = rows.map((row, i) => (row.kind === "eq" ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return "";
  // Group edits whose context windows touch into one hunk.
  const groups: Array<[number, number]> = [];
  for (const i of changed) {
    const start = Math.max(0, i - context);
    const end = Math.min(rows.length - 1, i + context);
    const last = groups.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else groups.push([start, end]);
  }
  const out: string[] = [];
  for (const [start, end] of groups) {
    const slice = rows.slice(start, end + 1);
    const oldCount = slice.filter((row) => row.kind !== "add").length;
    const newCount = slice.filter((row) => row.kind !== "del").length;
    const oldStart = firstLine(rows, start, "oldLine", oldCount);
    const newStart = firstLine(rows, start, "newLine", newCount);
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const row of slice) {
      out.push(`${row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}${row.text}`);
    }
  }
  return out.join("\n");
}

/**
 * The hunk's first line on one side. A side with no lines in the hunk (pure add or delete) starts
 * at the line before it, as `diff -u` writes it (`-0,0` for a new file).
 */
function firstLine(
  rows: LineDiffRow[],
  start: number,
  key: "oldLine" | "newLine",
  count: number,
): number {
  for (let i = start; i < rows.length; i += 1) {
    const n = rows[i]![key];
    if (n) return count ? n : n - 1;
  }
  for (let i = start - 1; i >= 0; i -= 1) {
    const n = rows[i]![key];
    if (n) return n;
  }
  return 0;
}
