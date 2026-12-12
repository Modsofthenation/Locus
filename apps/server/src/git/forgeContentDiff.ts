/**
 * PR files with patches for forges whose API names the changed files but not their diff (Azure
 * DevOps, the Gitea / Forgejo compare API): read each file before and after and diff the texts
 * here (`unifiedPatchFromTexts`). Bounded: only the first `CONTENT_DIFF_MAX_FILES` files are read,
 * the rest are listed without a patch, like a binary file.
 */
import { unifiedPatchFromTexts, type PullCommit, type PullFile } from "@locus/shared";

/** Files whose two versions are read per diff (two reads each). */
export const CONTENT_DIFF_MAX_FILES = 50;
const CONTENT_DIFF_CONCURRENCY = 4;

export interface ContentChange {
  path: string;
  status: PullFile["status"];
  previousPath?: string;
}

/**
 * Patches for `changes`. `read` gets a file's text on one side, or undefined when it is missing,
 * binary or too large; a file neither side of which can be read gets no patch.
 */
export async function filesFromContents(
  changes: readonly ContentChange[],
  read: (path: string, side: "base" | "head") => Promise<string | undefined>,
  max = CONTENT_DIFF_MAX_FILES,
): Promise<PullFile[]> {
  const out: PullFile[] = changes.map((row) => ({
    path: row.path,
    status: row.status,
    ...(row.previousPath && row.previousPath !== row.path
      ? { previousPath: row.previousPath }
      : {}),
  }));
  const safeRead = (path: string, side: "base" | "head") => read(path, side).catch(() => undefined);
  let next = 0;
  const work = async () => {
    while (next < Math.min(changes.length, max)) {
      const i = next++;
      const row = changes[i]!;
      const before =
        row.status === "added" ? "" : await safeRead(row.previousPath ?? row.path, "base");
      const after = row.status === "removed" ? "" : await safeRead(row.path, "head");
      if (before === undefined && after === undefined) continue;
      if (before === undefined && row.status !== "added") continue;
      if (after === undefined && row.status !== "removed") continue;
      const patch = unifiedPatchFromTexts(before ?? "", after ?? "");
      if (patch) out[i]!.patch = patch;
    }
  };
  await Promise.all(Array.from({ length: CONTENT_DIFF_CONCURRENCY }, work));
  return out;
}

/**
 * Commits oldest first, by their parents where the forge reports them (a commit whose parent is
 * not in the list comes first), else by date. Forges list PR commits newest first.
 */
export function oldestFirst(commits: readonly PullCommit[]): PullCommit[] {
  const bySha = new Map(commits.map((row) => [row.sha, row]));
  const withParents = commits.every((row) => row.parents?.length);
  if (withParents) {
    const children = new Map<string, PullCommit>();
    for (const row of commits) {
      const parent = row.parents!.find((sha) => bySha.has(sha));
      if (parent) children.set(parent, row);
    }
    const roots = commits.filter((row) => !row.parents!.some((sha) => bySha.has(sha)));
    if (roots.length === 1) {
      const out: PullCommit[] = [];
      let at: PullCommit | undefined = roots[0];
      while (at && out.length < commits.length) {
        out.push(at);
        at = children.get(at.sha);
      }
      if (out.length === commits.length) return out;
    }
  }
  return [...commits].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}
