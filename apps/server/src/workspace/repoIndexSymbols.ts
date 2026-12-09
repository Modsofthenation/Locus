import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { extractSymbols, parseCtagsXOutput } from "@locus/shared";

/**
 * The CPU-heavy half of filling repo-index symbols: parse ctags output (up to 8 MB) and run the
 * regex symbol extractor over the files ctags did not cover. It runs on a worker thread through
 * `cpuPool` (see `repoIndex.ts`). It must stay free of imports that only make sense on the main thread.
 */

const BINARY_PEEK_BYTES = 800;

export type IndexSymbolsInput = {
  root: string;
  /** Repo-relative paths that still need symbols. */
  paths: string[];
  /** Raw `ctags -x` output for `paths`, when ctags ran. */
  ctagsStdout?: string;
  /** Epoch ms after which no further files are read. */
  deadline: number;
};

export type IndexSymbolsRow = {
  path: string;
  symbols: string[];
  /** True when the file was read and parsed here rather than taken from ctags. */
  read: boolean;
};

export function ctagsNames(stdout: string | undefined): Map<string, string[]> | undefined {
  if (!stdout) return undefined;
  const parsed = parseCtagsXOutput(stdout);
  if (!parsed.size) return undefined;
  const out = new Map<string, string[]>();
  for (const [file, rows] of parsed) {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.name)) continue;
      seen.add(row.name);
      names.push(row.name);
    }
    out.set(file, names);
  }
  return out;
}

/** Files read at once; matches the repo index's own file concurrency. */
const READ_CONCURRENCY = 32;

async function symbolsFor(
  root: string,
  path: string,
  fromCtags: Map<string, string[]> | undefined,
): Promise<IndexSymbolsRow | undefined> {
  const tagged = fromCtags?.get(path);
  if (tagged?.length) return { path, symbols: tagged, read: false };
  try {
    const buf = await readFile(join(root, path));
    if (buf.subarray(0, Math.min(BINARY_PEEK_BYTES, buf.length)).includes(0)) return undefined;
    return { path, symbols: extractSymbols(path, buf.toString("utf8")), read: true };
  } catch {
    return undefined;
  }
}

export async function indexSymbols(
  input: IndexSymbolsInput,
  opts: { inline?: boolean } = {},
): Promise<IndexSymbolsRow[]> {
  const fromCtags = ctagsNames(input.ctagsStdout);
  const rows: IndexSymbolsRow[] = [];
  for (let at = 0; at < input.paths.length; at += READ_CONCURRENCY) {
    if (Date.now() >= input.deadline) break;
    // Inline, each batch of reads already returns to the event loop; also yield after parsing one.
    if (opts.inline && at > 0) await new Promise<void>((done) => setImmediate(done));
    const batch = input.paths.slice(at, at + READ_CONCURRENCY);
    for (const row of await Promise.all(batch.map((p) => symbolsFor(input.root, p, fromCtags)))) {
      if (row) rows.push(row);
    }
  }
  return rows;
}
