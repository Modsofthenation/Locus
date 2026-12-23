import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { containedPath } from "@locus/guest-agent";
import {
  BRAIN_INDEX_VERSION,
  brainIndexedRepoKey,
  cleanBrainScope,
  isSensitivePath,
  type BrainIndexedRepo,
  type BrainRepoFreshness,
} from "@locus/shared";

const HASH_MAX_BYTES = 1_000_000;

/** The folder with this checkout's HEAD, and the one with its config and refs. */
async function gitDirs(root: string): Promise<{ head: string; common: string } | undefined> {
  const dot = join(root, ".git");
  try {
    if ((await stat(dot)).isDirectory()) return { head: dot, common: dot };
    // A worktree has a `.git` file pointing into the main checkout.
    const target = (await readFile(dot, "utf8")).match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
    if (!target) return undefined;
    const head = isAbsolute(target) ? target : resolve(root, target);
    const common = await readFile(join(head, "commondir"), "utf8").catch(() => "");
    return { head, common: common.trim() ? resolve(head, common.trim()) : head };
  } catch {
    return undefined;
  }
}

/** The origin URL alone: one line, no credentials. */
export async function gitOriginUrl(root: string): Promise<string | undefined> {
  const dirs = await gitDirs(root);
  if (!dirs) return undefined;
  const config = await readFile(join(dirs.common, "config"), "utf8").catch(() => "");
  let inOrigin = false;
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      inOrigin = /^\s*\[remote\s+"origin"\]/i.test(line);
      continue;
    }
    const url = inOrigin ? line.match(/^\s*url\s*=\s*(.+)$/i)?.[1] : undefined;
    if (url) return cleanBrainScope(url) || undefined;
  }
  return undefined;
}

export async function gitHead(root: string): Promise<string | undefined> {
  const dirs = await gitDirs(root);
  if (!dirs) return undefined;
  try {
    const head = (await readFile(join(dirs.head, "HEAD"), "utf8")).trim();
    if (!head.startsWith("ref: ")) return head || undefined;
    const ref = head.slice(5).trim();
    const loose = await readFile(join(dirs.common, ref), "utf8").catch(() => "");
    if (loose.trim()) return loose.trim();
    const packed = await readFile(join(dirs.common, "packed-refs"), "utf8").catch(() => "");
    return packed
      .split("\n")
      .find((line) => line.endsWith(` ${ref}`))
      ?.split(" ")[0];
  } catch {
    return undefined;
  }
}

export async function repoFreshness(row: BrainIndexedRepo): Promise<BrainRepoFreshness> {
  const key = brainIndexedRepoKey(row);
  if (!row.path) return { ...row, key, state: "unknown" };
  const there = await stat(row.path).then(
    (info) => info.isDirectory(),
    () => false,
  );
  if (!there) return { ...row, key, state: "missing" };
  if ((row.version ?? 1) < BRAIN_INDEX_VERSION) return { ...row, key, state: "outdated" };
  const head = await gitHead(row.path);
  if (!head || !row.head) return { ...row, key, state: "unknown" };
  return { ...row, key, state: head === row.head ? "current" : "changed" };
}

/**
 * Content hash of a repo file. `null` when it is gone, `undefined` when it must not or
 * cannot be read (outside the checkout, sensitive, too large).
 */
export async function hashRepoFile(root: string, path: string): Promise<string | null | undefined> {
  if (isSensitivePath(path)) return undefined;
  const abs = join(root, ...path.split("/"));
  try {
    if ((await stat(abs)).size > HASH_MAX_BYTES) return undefined;
  } catch {
    return null;
  }
  const real = await containedPath(root, abs);
  if (!real) return undefined;
  try {
    return createHash("sha256")
      .update(await readFile(real))
      .digest("hex")
      .slice(0, 16);
  } catch {
    return undefined;
  }
}
