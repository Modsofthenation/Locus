/**
 * `find_definition` and `find_references` over a review clone. Definitions come from a heuristic,
 * dependency-free index (line regexes per language, see `extractSlackSymbols`), built on first use
 * and cached per repo and commit as `symbols-<hash>.json` next to the clones, where the clone
 * sweep removes it like a leftover clone. References are `git grep -w` with declarations and
 * comment lines left out, grouped by file.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  extractSlackSymbols,
  formatSlackDefinitions,
  formatSlackReferences,
  slackSymbolLanguage,
  slackSymbolName,
  SLACK_REVIEW_SYMBOL_TOOLS,
  type SlackSymbolDef,
  type SlackSymbolKind,
} from "@locus/shared";
import { git, REVIEW_TOOL_OUTPUT_MAX, resolveCheckoutPath } from "./reviewCheckout.js";

export const REVIEW_SYMBOL_TOOL_NAMES: ReadonlySet<string> = new Set(
  SLACK_REVIEW_SYMBOL_TOOLS.map((tool) => tool.name),
);
/** File name prefix of a cached index in the checkouts folder. */
export const SYMBOL_INDEX_PREFIX = "symbols-";
const INDEX_VERSION = 1;
/** Files larger than this are not indexed (generated bundles, fixtures). */
const INDEX_FILE_MAX_BYTES = 512 * 1024;
const INDEX_FILES_MAX = 20_000;
const INDEX_DEFS_MAX = 300_000;
/** Folders whose files are someone else's code: never indexed. */
const SKIP_DIRS =
  /(?:^|\/)(?:node_modules|vendor|third_party|third-party|dist|build|out|target|\.next|__pycache__|Pods)\//;
const GREP_ROWS_MAX = 5_000;

type ToolResult = { ok: boolean; output: string; note?: string };
type Row = [name: string, kind: SlackSymbolKind, path: string, line: number, text: string];

interface SymbolIndexFile {
  v: number;
  repo: string;
  sha: string;
  files: number;
  defs: Row[];
}

export interface ReviewSymbolsOptions {
  root: string;
  /** Commit the clone is at: the cache key, with `repoKey`. */
  sha: string;
  /** `host/owner/repo`. */
  repoKey: string;
  /** Folder for the cached index (the checkouts folder). Without it nothing is cached. */
  cacheDir?: string;
}

/** Cache file for one repo at one commit. */
export function symbolIndexPath(cacheDir: string, repoKey: string, sha: string): string {
  const hash = createHash("sha256").update(`${repoKey}@${sha}`).digest("hex").slice(0, 32);
  return join(cacheDir, `${SYMBOL_INDEX_PREFIX}${hash}.json`);
}

/** Read and index the tracked source files of a clone. */
export async function buildSymbolIndex(root: string): Promise<{ files: number; defs: Row[] }> {
  const listed = await git(["ls-files", "-z"], { cwd: root });
  if (listed.code !== 0) throw new Error("git ls-files failed");
  const paths = listed.stdout
    .split("\0")
    .filter((path) => path && slackSymbolLanguage(path) && !SKIP_DIRS.test(path))
    .slice(0, INDEX_FILES_MAX);
  const defs: Row[] = [];
  let files = 0;
  for (const path of paths) {
    if (defs.length >= INDEX_DEFS_MAX) break;
    const abs = join(root, path);
    let text: string;
    try {
      const info = await stat(abs);
      if (!info.isFile() || info.size > INDEX_FILE_MAX_BYTES) continue;
      const handle = await open(abs, "r");
      try {
        const buf = await handle.readFile();
        if (buf.subarray(0, 8_000).includes(0)) continue;
        text = buf.toString("utf8");
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }
    files++;
    for (const def of extractSlackSymbols(path, text)) {
      defs.push([def.name, def.kind, def.path, def.line, def.text]);
    }
  }
  return { files, defs: defs.slice(0, INDEX_DEFS_MAX) };
}

export class ReviewSymbols {
  private index: Promise<Map<string, SlackSymbolDef[]>> | undefined;
  private pendingNote: string | undefined;

  constructor(private readonly opts: ReviewSymbolsOptions) {}

  private load(): Promise<Map<string, SlackSymbolDef[]>> {
    this.index ??= this.loadOrBuild().then(({ rows, note }) => {
      this.pendingNote = note;
      const byName = new Map<string, SlackSymbolDef[]>();
      for (const [name, kind, path, line, text] of rows) {
        const list = byName.get(name) ?? [];
        list.push({ name, kind, path, line, text });
        byName.set(name, list);
      }
      return byName;
    });
    return this.index;
  }

  private async loadOrBuild(): Promise<{ rows: Row[]; note: string }> {
    const { cacheDir, repoKey, sha, root } = this.opts;
    const file = cacheDir ? symbolIndexPath(cacheDir, repoKey, sha) : undefined;
    if (file) {
      try {
        const cached = JSON.parse(await readFile(file, "utf8")) as SymbolIndexFile;
        if (cached.v === INDEX_VERSION && cached.sha === sha && cached.repo === repoKey) {
          // A cache in use is not stale: the clone sweep goes by this time.
          const now = new Date();
          await utimes(file, now, now).catch(() => undefined);
          return {
            rows: cached.defs,
            note: `Symbol index from cache: ${cached.defs.length} declarations in ${cached.files} files`,
          };
        }
      } catch {
        /* no cache yet, or unreadable: build it */
      }
    }
    const started = Date.now();
    const built = await buildSymbolIndex(root);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (file && cacheDir) {
      const body: SymbolIndexFile = {
        v: INDEX_VERSION,
        repo: repoKey,
        sha,
        files: built.files,
        defs: built.defs,
      };
      const tmp = `${file}.${randomUUID()}.tmp`;
      try {
        await mkdir(cacheDir, { recursive: true });
        await writeFile(tmp, JSON.stringify(body));
        await rename(tmp, file);
      } catch {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
    }
    return {
      rows: built.defs,
      note: `Built the symbol index: ${built.defs.length} declarations in ${built.files} files (${seconds}s)`,
    };
  }

  /** Declarations of `symbol` in the index; empty when it can't be built. */
  async definitions(symbol: string): Promise<SlackSymbolDef[]> {
    try {
      return (await this.load()).get(symbol) ?? [];
    } catch {
      this.index = undefined;
      return [];
    }
  }

  async run(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const symbol = slackSymbolName(args.symbol);
    if (!symbol) return { ok: false, output: "symbol must be one identifier, e.g. refreshToken" };
    let index: Map<string, SlackSymbolDef[]>;
    try {
      index = await this.load();
    } catch (err) {
      this.index = undefined;
      return {
        ok: false,
        output: `The symbol index couldn't be built (${err instanceof Error ? err.message : String(err)}); use grep.`,
      };
    }
    const note = this.pendingNote;
    this.pendingNote = undefined;
    const withNote = (result: ToolResult): ToolResult => (note ? { ...result, note } : result);
    try {
      if (name === "find_definition") return withNote(this.definition(index, symbol));
      if (name === "find_references") return withNote(await this.references(index, symbol, args));
      return withNote({ ok: false, output: `Unknown tool ${name}.` });
    } catch (err) {
      return withNote({ ok: false, output: err instanceof Error ? err.message : String(err) });
    }
  }

  private definition(index: Map<string, SlackSymbolDef[]>, symbol: string): ToolResult {
    const exact = index.get(symbol) ?? [];
    if (exact.length) return { ok: true, output: formatSlackDefinitions(symbol, exact) };
    const lower = symbol.toLowerCase();
    const near = [...index.keys()].filter((key) => key.toLowerCase() === lower).slice(0, 5);
    const text = formatSlackDefinitions(symbol, []);
    return {
      ok: true,
      output: near.length ? `${text}\nSame name in another case: ${near.join(", ")}` : text,
    };
  }

  private async references(
    index: Map<string, SlackSymbolDef[]>,
    symbol: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    const gitArgs = ["grep", "-n", "-I", "-w", "-F", "--no-color", "--full-name", "-e", symbol];
    gitArgs.push("--");
    const raw = typeof args.path === "string" ? args.path.trim() : "";
    if (raw) {
      const target = await resolveCheckoutPath(this.opts.root, raw);
      if ("error" in target) return { ok: false, output: target.error };
      gitArgs.push(`:(literal)${target.rel || "."}`);
    }
    const res = await git(gitArgs, { cwd: this.opts.root });
    if (res.code === 1) return { ok: true, output: `No references to ${symbol}.` };
    if (res.code !== 0) {
      return { ok: false, output: (res.stderr || "git grep failed").trim().slice(0, 400) };
    }
    const rows = res.stdout.split("\n").filter(Boolean).slice(0, GREP_ROWS_MAX);
    const text = formatSlackReferences(symbol, rows, index.get(symbol) ?? []);
    return {
      ok: true,
      output:
        text.length > REVIEW_TOOL_OUTPUT_MAX
          ? `${text.slice(0, REVIEW_TOOL_OUTPUT_MAX)}\n… (output cut at ${REVIEW_TOOL_OUTPUT_MAX} characters)`
          : text,
    };
  }
}
