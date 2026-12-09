import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The CPU-heavy half of the grep index: read every file, collect trigram posting lists, and write
 * the on-disk index. It runs on a worker thread through `cpuPool` (see `grepIndex.ts`), so the
 * control plane's event loop is not blocked while a large checkout is indexed. It must stay free of
 * imports that only make sense on the main thread.
 */

export const GREP_INDEX_VERSION = 2;
export const GREP_NGRAM = 3;
/** `{ files, grams, counts }`; posting ids live in the binary file, in gram order. */
export const INDEX_FILE = "grep-index.json";
export const POSTINGS_FILE = "grep-postings.bin";
export const GREP_META_FILE = "grep-meta.json";
/** v1 kept every posting list in one JSON file that had to be re-parsed on every grep. */
export const LEGACY_POSTINGS_FILE = "grep-postings.json";
export const MAX_FILE_BYTES = 1_500_000;
/** Inline builds yield to the event loop this often so HTTP and agent turns keep moving. */
const INLINE_YIELD_EVERY = 16;

export type GrepIndexMeta = {
  version: number;
  fileCount: number;
  builtAt: string;
  /** HEAD the index was built from. Dirty files are searched directly, so edits never stale it. */
  head?: string;
  unindexed?: string[];
};

export type GrepPostingsInput = {
  root: string;
  cacheDir: string;
  /** Repo-relative paths, already filtered and capped. A file's id is its position here. */
  files: string[];
  head?: string;
};

export type GrepPostingsOutput = {
  meta: GrepIndexMeta;
  /** Every gram is exactly GREP_NGRAM ASCII chars, so they travel as one string, not 100k+ small ones. */
  gramsPacked: string;
  counts: Uint32Array;
  ids: Uint32Array;
};

export function trigrams(text: string): string[] {
  const grams = new Set<string>();
  const tokens = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  for (const tok of tokens) {
    if (tok.length < GREP_NGRAM) continue;
    for (let i = 0; i <= tok.length - GREP_NGRAM; i += 1) {
      grams.add(tok.slice(i, i + GREP_NGRAM));
    }
  }
  return [...grams];
}

/** Split `gramsPacked` back into the posting map, as views over one shared id buffer. */
export function unpackPostings(out: GrepPostingsOutput): Map<string, Uint32Array> {
  const postings = new Map<string, Uint32Array>();
  let at = 0;
  for (let i = 0; i < out.counts.length; i += 1) {
    const n = out.counts[i]!;
    const gram = out.gramsPacked.slice(i * GREP_NGRAM, (i + 1) * GREP_NGRAM);
    postings.set(gram, out.ids.subarray(at, at + n));
    at += n;
  }
  return postings;
}

async function writeAtomic(dir: string, name: string, data: string | Uint8Array): Promise<void> {
  const tmp = join(dir, `.${name}.tmp`);
  await writeFile(tmp, data);
  try {
    await rename(tmp, join(dir, name));
  } catch {
    await unlink(join(dir, name)).catch(() => undefined);
    await rename(tmp, join(dir, name));
  }
}

const yieldLoop = () => new Promise<void>((done) => setImmediate(done));

export async function buildGrepPostings(
  input: GrepPostingsInput,
  opts: { inline?: boolean } = {},
): Promise<GrepPostingsOutput> {
  const { root, cacheDir, files } = input;
  const lists = new Map<string, number[]>();
  const unindexed: string[] = [];
  for (let i = 0; i < files.length; i += 1) {
    if (opts.inline && i % INLINE_YIELD_EVERY === 0) await yieldLoop();
    const rel = files[i]!;
    let text = "";
    try {
      const buf = await readFile(join(root, rel));
      if (buf.subarray(0, 800).includes(0)) continue;
      if (buf.length > MAX_FILE_BYTES) {
        unindexed.push(rel);
        continue;
      }
      text = buf.toString("utf8");
    } catch {
      continue;
    }
    for (const gram of trigrams(text)) {
      const row = lists.get(gram);
      if (row) row.push(i);
      else lists.set(gram, [i]);
    }
  }
  if (opts.inline) await yieldLoop();
  const grams = [...lists.keys()];
  const counts = new Uint32Array(grams.length);
  let total = 0;
  for (let i = 0; i < grams.length; i += 1) {
    counts[i] = lists.get(grams[i]!)!.length;
    total += counts[i]!;
  }
  const ids = new Uint32Array(total);
  let at = 0;
  for (const gram of grams) {
    const row = lists.get(gram)!;
    ids.set(row, at);
    at += row.length;
  }
  lists.clear();
  const meta: GrepIndexMeta = {
    version: GREP_INDEX_VERSION,
    fileCount: files.length,
    builtAt: new Date().toISOString(),
    head: input.head,
    ...(unindexed.length ? { unindexed } : {}),
  };
  await mkdir(cacheDir, { recursive: true });
  await writeAtomic(cacheDir, POSTINGS_FILE, new Uint8Array(ids.buffer));
  await writeAtomic(
    cacheDir,
    INDEX_FILE,
    JSON.stringify({ files, grams, counts: Array.from(counts) }),
  );
  await writeAtomic(cacheDir, GREP_META_FILE, `${JSON.stringify(meta)}\n`);
  await unlink(join(cacheDir, LEGACY_POSTINGS_FILE)).catch(() => undefined);
  return { meta, gramsPacked: grams.join(""), counts, ids };
}
