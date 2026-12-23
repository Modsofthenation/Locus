import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { containedPath } from "@locus/guest-agent";
import {
  BRAIN_INDEX_VERSION,
  BRAIN_MEMORY_ACTIONS,
  applyBrainIndex,
  applyBrainMemoryAction,
  brainAgentContext,
  brainAutoIndexEnabled,
  brainIndexedRepoKey,
  brainIngestPaused,
  brainNodeMatchesIndexedRepo,
  brainReviewLearned,
  brainSummary,
  cleanBrainScope,
  consolidateObservations,
  distillSessionText,
  emptyBrain,
  extractBrainClaims,
  findEntities,
  formatBrainHits,
  formatFindEntities,
  getEntity,
  isBrainSourcePath,
  isSensitivePath,
  looksLikeRememberedSecret,
  queueBrainCorrection,
  redactHookSecrets,
  rememberObservation,
  removeBrainRepo,
  repairBrainScopes,
  resolveBrainCorrection,
  sameBrainScope,
  searchBrain,
  stampBrain,
  wrapUntrusted,
  WORKSPACE_SKIP_DIR_SET,
  DEFAULT_BRAIN_ID,
  type BrainCorpusRow,
  type BrainDocument,
  type BrainIndexedRepo,
  type BrainMemory,
  type BrainMemoryAction,
  type BrainMemoryEdit,
  type BrainRepoFreshness,
  type BrainSearchHit,
  type BrainSummary,
  type LocusConfig,
} from "@locus/shared";
import type { Hub } from "../core/hub.js";
import type { JsonStore } from "../core/store.js";
import { buildWorkspaceIndex, getWorkspaceIndex } from "../workspace/repoIndex.js";
import { gitHead, gitOriginUrl, hashRepoFile, repoFreshness } from "./checkout.js";
import {
  distillSessionBlob,
  type DistilledObservation,
  type DistillerComplete,
} from "./distiller.js";
import { BrainSqliteStore } from "./store.js";

/** Matches the workspace index, so Brain never silently reads less than it lists. */
const INDEX_FILE_CAP = 20_000;
const INDEX_TOTAL_BYTES = 128 * 1024 * 1024;
const INDEX_FILE_MAX_BYTES = 1_000_000;
const INDEX_READS = 16;
/** How often a memory's "last sent" time is written while agents run. */
const SENT_NOTE_MS = 10 * 60_000;

type Reply = { output: string; ok: boolean };

export class BrainService {
  private sqlite: BrainSqliteStore | undefined;
  private distillComplete: DistillerComplete | undefined;
  private corpusCollectors: Array<() => Promise<BrainCorpusRow[]>> = [];
  private writes: Promise<unknown> = Promise.resolve();
  private repaired = false;
  private readonly sentAt = new Map<string, number>();

  constructor(
    private readonly store: JsonStore,
    private readonly hub: Hub,
  ) {}

  setCorpusCollectors(collectors: Array<() => Promise<BrainCorpusRow[]>>): void {
    this.corpusCollectors = collectors;
  }

  private db(): BrainSqliteStore {
    if (!this.sqlite) this.sqlite = new BrainSqliteStore(this.store.dataDir);
    return this.sqlite;
  }

  setDistillerComplete(complete: DistillerComplete | undefined): void {
    this.distillComplete = complete;
  }

  async get(id = DEFAULT_BRAIN_ID): Promise<BrainDocument> {
    if (id !== DEFAULT_BRAIN_ID) return emptyBrain(id);
    if (!this.repaired) {
      this.repaired = true;
      // Earlier versions stored part of .git/config in repo tags. Clean them once.
      await this.locked(async () => {
        const { doc, changed } = repairBrainScopes(await this.db().load());
        if (changed) await this.db().save(doc);
      });
    }
    return this.db().load();
  }

  async summary(id = DEFAULT_BRAIN_ID): Promise<BrainSummary> {
    return brainSummary(await this.get(id));
  }

  /** Writes run one at a time: each rewrites the snapshot it read. */
  private locked<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writes.then(work, work);
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** Read, change, and save the brain. Return the document unchanged to skip the save. */
  private async mutate<T>(
    change: (doc: BrainDocument) => Promise<{ doc: BrainDocument; result: T }>,
  ): Promise<T> {
    await this.get();
    return this.locked(async () => {
      const before = await this.db().load();
      const { doc, result } = await change(before);
      if (doc !== before) {
        await this.db().save(doc);
        this.hub.broadcast({ type: "brain.updated", brain: brainSummary(doc) });
      }
      return result;
    });
  }

  /**
   * The repo tag for an agent: its remote, or the indexed checkout its folder sits in.
   * Agents in a folder nobody indexed get the memories that apply everywhere.
   */
  async scopeFor(repo?: string, folder?: string): Promise<string | undefined> {
    if (repo?.trim()) return cleanBrainScope(repo);
    if (!folder) return undefined;
    const real = await realpath(folder).catch(() => resolve(folder));
    const row = (await this.get()).repos.find(
      (item) => item.path && (real === item.path || real.startsWith(`${item.path}${sep}`)),
    );
    return row ? brainIndexedRepoKey(row) : undefined;
  }

  async orient(repo?: string, id = DEFAULT_BRAIN_ID): Promise<string> {
    const context = brainAgentContext(await this.get(id), repo);
    const now = Date.now();
    const due = context.sent
      .map((row) => row.id)
      .filter((key) => now - (this.sentAt.get(key) ?? 0) >= SENT_NOTE_MS);
    for (const key of due) this.sentAt.set(key, now);
    this.db().noteUse(due, "sent");
    return context.text;
  }

  async find(args: Record<string, unknown>, id = DEFAULT_BRAIN_ID): Promise<string> {
    const doc = await this.get(id);
    const q = typeof args.q === "string" ? args.q : "";
    const type = typeof args.type === "string" ? args.type : undefined;
    const limit = typeof args.limit === "number" ? args.limit : Number(args.limit);
    return formatFindEntities(
      findEntities(doc, { q, type, limit: Number.isFinite(limit) ? limit : undefined }),
    );
  }

  async entity(id: string, brainId = DEFAULT_BRAIN_ID): Promise<string> {
    return getEntity(await this.get(brainId), id);
  }

  async searchHits(q: string, repo?: string): Promise<BrainSearchHit[]> {
    return searchBrain(await this.get(), q, { repo, limit: 24 });
  }

  /** Search on behalf of an agent, noting which memories it found. */
  async search(q: string, repo?: string): Promise<string> {
    if (!q.trim()) return "q is required";
    const hits = await this.searchHits(q, repo);
    this.db().noteUse(
      hits.filter((hit) => hit.kind === "memory").map((hit) => hit.id),
      "found",
    );
    return formatBrainHits(hits, repo);
  }

  private async brainSettings(): Promise<LocusConfig["brain"]> {
    return (await this.store.loadConfig()).brain;
  }

  async remember(input: {
    text: string;
    repo?: string;
    sessionId?: string;
    actor?: string;
    source?: BrainMemory["source"];
  }): Promise<Reply> {
    if (brainIngestPaused(await this.brainSettings())) {
      return { ok: false, output: "Brain ingest is paused in Settings." };
    }
    return this.mutate(async (doc) => {
      const next = rememberObservation(doc, {
        text: input.text,
        source: input.source ?? (input.sessionId ? "agent" : "user_stated"),
        ambient: true,
        repo: input.repo,
        sessionId: input.sessionId,
        actor: input.actor ?? "session",
      });
      const reply = { ok: next.ok, output: next.output };
      if (!next.ok) return { doc, result: reply };
      const noted = noteActivity(next.doc, "remember", next.output, input.repo);
      return { doc: await this.withFiles(noted), result: reply };
    });
  }

  /** Edit, delete, keep, pin, and the rest of what a person can do to one memory. */
  async memoryAction(
    id: string,
    action: BrainMemoryAction,
    edit: BrainMemoryEdit = {},
  ): Promise<Reply> {
    if (!BRAIN_MEMORY_ACTIONS.includes(action))
      return { ok: false, output: `Unknown action ${String(action)}` };
    return this.mutate(async (doc) => {
      const next = applyBrainMemoryAction(doc, id, action, edit);
      return {
        doc: next.ok ? await this.withFiles(next.doc) : doc,
        result: { ok: next.ok, output: next.output },
      };
    });
  }

  /** Hide an indexed package or route from agents, or bring it back. */
  async markNode(id: string, wrong: boolean): Promise<Reply> {
    return this.mutate<Reply>(async (doc) => {
      if (!doc.nodes.some((row) => row.id === id))
        return { doc, result: { ok: false, output: `Unknown node ${id || "(none)"}` } };
      const nodes = doc.nodes.map((row) => {
        if (row.id !== id) return row;
        const { wrong: _was, ...rest } = row;
        return wrong ? { ...rest, wrong: true } : { ...rest, confidence: "high" as const };
      });
      return {
        doc: stampBrain(doc, { nodes }, "operator", wrong ? "wrong" : "restore", id, now()),
        result: { ok: true, output: wrong ? "Hidden from agents." : "Restored." },
      };
    });
  }

  async correct(input: {
    nodeId?: string;
    memoryId?: string;
    reason: string;
    claim?: string;
    actor?: string;
  }): Promise<Reply> {
    return this.mutate(async (doc) => {
      const next = queueBrainCorrection(doc, input);
      return {
        doc: next.ok ? noteActivity(next.doc, "correct", next.output) : doc,
        result: { ok: next.ok, output: next.output },
      };
    });
  }

  async resolveCorrection(
    correctionId: string,
    action: "accepted" | "dismissed",
    replacement?: string,
  ): Promise<Reply> {
    return this.mutate(async (doc) => {
      const next = resolveBrainCorrection(doc, correctionId, action, replacement);
      return {
        doc: next.ok ? noteActivity(next.doc, "correct", next.output) : doc,
        result: { ok: next.ok, output: next.output },
      };
    });
  }

  async ingestCorpus(): Promise<{ output: string; added: number }> {
    if (brainIngestPaused(await this.brainSettings())) {
      return { output: "Brain ingest is paused.", added: 0 };
    }
    const incoming: BrainCorpusRow[] = [];
    for (const collect of this.corpusCollectors) {
      try {
        incoming.push(...(await collect()));
      } catch {
        /* fail open */
      }
    }
    return this.mutate(async (doc) => {
      const seen = new Set(doc.corpus.map((row) => row.id));
      const extra = incoming.filter((row) => row.id && row.text.trim() && !seen.has(row.id));
      if (!extra.length) return { doc, result: { output: "Corpus already current.", added: 0 } };
      const next = {
        ...doc,
        corpus: [...doc.corpus, ...extra].slice(-2000),
        updatedAt: now(),
      };
      const output = `Ingested ${extra.length} corpus row(s).`;
      return { doc: noteActivity(next, "index", output), result: { output, added: extra.length } };
    });
  }

  async distillText(
    text: string,
    opts: {
      repo?: string;
      sessionId?: string;
      actor?: string;
      origin?: BrainMemory["origin"];
    } = {},
  ): Promise<{ output: string; count: number }> {
    const settings = await this.brainSettings();
    if (brainIngestPaused(settings)) {
      return { output: "Brain ingest is paused.", count: 0 };
    }
    const config = await this.store.loadConfig();
    let rows: DistilledObservation[] = [];
    try {
      rows = await distillSessionBlob({ text, config, complete: this.distillComplete });
    } catch {
      /* fall back to the heuristics below */
    }
    if (!rows.length) rows = distillSessionText(text);
    // Suggestions from Compare always wait for a yes, whatever the setting says.
    const review = brainReviewLearned(settings) || opts.origin === "compare";
    const count = await this.mutate(async (doc) => {
      const learned = consolidateObservations(doc, rows, {
        repo: opts.repo,
        sessionId: opts.sessionId,
        actor: opts.actor ?? "distiller",
        origin: opts.origin,
        review,
      });
      if (!learned.count) return { doc, result: 0 };
      const noted = noteActivity(
        learned.doc,
        "distill",
        `Learned ${learned.count} thing(s) from a session${
          learned.contradicted ? ` · contradicted ${learned.contradicted}` : ""
        }`,
        opts.repo,
      );
      return { doc: await this.withFiles(noted), result: learned.count };
    });
    void this.ingestCorpus().catch(() => undefined);
    return {
      output: count ? `Distilled ${count} observation(s).` : "Nothing durable to keep.",
      count,
    };
  }

  /** Distill a transcript tail from a CLI hook. The distiller is the only writer. */
  async ingestTranscript(input: {
    text: string;
    source?: string;
    repo?: string;
  }): Promise<{ output: string; ok: boolean; count: number }> {
    const source = (input.source ?? "hook").trim().slice(0, 40) || "hook";
    const text = redactHookSecrets(input.text ?? "").trim();
    if (!text) return { ok: false, output: "Empty transcript.", count: 0 };
    if (looksLikeRememberedSecret(text) && text.length < 240) {
      return {
        ok: false,
        output: "Refusing to store a secret. Keep tokens in Settings.",
        count: 0,
      };
    }
    const fenced = wrapUntrusted({
      kind: "operator-notes",
      source: `hook:${source}`,
      text,
      maxBytes: 12_000,
    });
    const repo = input.repo?.trim().slice(0, 500) || undefined;
    const result = await this.distillText(fenced, { repo, actor: `hook:${source}` });
    return { ok: true, output: result.output, count: result.count };
  }

  async indexPath(
    root: string,
    opts: { repo?: string; actor?: string; force?: boolean } = {},
  ): Promise<{ output: string; nodeCount: number }> {
    const resolved = await resolveIndexRoot(root);
    const head = await gitHead(resolved);
    const url =
      (opts.repo?.trim() ? cleanBrainScope(opts.repo) : undefined) ||
      (await gitOriginUrl(resolved));
    const repo: BrainIndexedRepo = {
      ...(url ? { url } : {}),
      path: resolved,
      ...(head ? { head } : {}),
      indexedAt: now(),
      version: BRAIN_INDEX_VERSION,
    };
    const before = await this.get();
    const existing = before.repos.find(
      (row) => row.path === resolved || (url && row.url && sameBrainScope(row.url, url)),
    );
    if (
      !opts.force &&
      head &&
      existing?.head === head &&
      existing.path === resolved &&
      existing.version === BRAIN_INDEX_VERSION
    ) {
      return { output: `Unchanged HEAD ${head.slice(0, 8)}.`, nodeCount: before.nodes.length };
    }
    const cacheDir = join(this.store.dataDir, "indexes", "brain", hashPath(resolved));
    const { files, truncated } = await loadBrainSourceFiles(resolved, cacheDir, opts.force);
    repo.fileCount = files.length;
    if (truncated) repo.truncated = true;
    // Tag claims with the remote when known, else the checkout path.
    const scope = url || resolved;
    const claims = extractBrainClaims(files, { repo: scope, name: basename(resolved) });
    const packages = claims.filter((row) => row.type !== "APIEndpoint").length;
    const routes = claims.length - packages;
    return this.mutate(async (doc) => {
      // A checkout that had no remote last time is still the same checkout.
      const moved = doc.repos.find((row) => row.path === resolved && !row.url);
      const base =
        moved && url
          ? {
              ...doc,
              memories: doc.memories.map((row) =>
                brainNodeMatchesIndexedRepo(row, moved) ? { ...row, repo: url } : row,
              ),
            }
          : doc;
      const next = applyBrainIndex(base, {
        repo,
        scope,
        claims,
        actor: opts.actor ?? "indexer:build",
      });
      const output = `Indexed ${files.length} files: ${packages} packages and services, ${routes} routes.${
        next.removed ? ` Removed ${next.removed} that are gone.` : ""
      }${truncated ? " The repo is larger than one index reads, so some files may be missing." : ""}`;
      const noted = noteActivity(next.doc, "index", output, scope);
      return {
        doc: await this.withFiles(noted, true),
        result: { output, nodeCount: noted.nodes.length },
      };
    }).finally(() => void this.ingestCorpus().catch(() => undefined));
  }

  /**
   * Indexed checkouts compared with the disk. Also refreshes which memories are about
   * files that changed, so opening Brain shows what needs another look.
   */
  async freshness(): Promise<BrainRepoFreshness[]> {
    await this.mutate(async (doc) => ({ doc: await this.withFiles(doc, true), result: undefined }));
    return Promise.all((await this.get()).repos.map(repoFreshness));
  }

  async removeRepo(key: string): Promise<Reply> {
    return this.mutate<Reply>(async (doc) => {
      const repo = doc.repos.find((row) => brainIndexedRepoKey(row) === key);
      if (!repo) return { doc, result: { ok: false, output: "That repo is not indexed." } };
      return {
        doc: removeBrainRepo(doc, repo),
        result: { ok: true, output: "Removed. Its memories are still here." },
      };
    });
  }

  /**
   * Hash the files memories name. A memory with no hash yet gets a baseline; with
   * `compare`, one whose files differ from the baseline is marked stale.
   * Returns the same document when nothing changed.
   */
  private async withFiles(doc: BrainDocument, compare = false): Promise<BrainDocument> {
    const roots = doc.repos.filter((row) => row.path);
    const hashes = new Map<string, Promise<string | null | undefined>>();
    const read = (root: string, path: string) => {
      const key = `${root}\0${path}`;
      const known = hashes.get(key) ?? hashRepoFile(root, path);
      hashes.set(key, known);
      return known;
    };
    const present = new Map<string, Promise<boolean>>();
    const exists = (root: string) => {
      const known =
        present.get(root) ??
        stat(root).then(
          (info) => info.isDirectory(),
          () => false,
        );
      present.set(root, known);
      return known;
    };
    let changed = false;
    const memories = await Promise.all(
      doc.memories.map(async (row) => {
        if (!row.files?.length || !row.repo) return row;
        const root = roots.find((repo) => brainNodeMatchesIndexedRepo(row, repo))?.path;
        // A checkout on an unplugged drive is not evidence that its files are gone.
        if (!root || !(await exists(root))) return row;
        if (!compare && row.files.every((file) => file.hash)) return row;
        const stale: string[] = [];
        const files: NonNullable<BrainMemory["files"]> = [];
        for (const file of row.files) {
          const hash = await read(root, file.path);
          if (!file.hash) {
            // Never seen on disk: a name that is not a path here is not tracked.
            if (hash) files.push({ path: file.path, hash });
            continue;
          }
          files.push(file);
          if (compare && hash !== undefined && hash !== file.hash) stale.push(file.path);
        }
        const before = row.staleFiles ?? [];
        const sameStale = !compare || before.join("\n") === stale.join("\n");
        const sameFiles =
          files.length === row.files.length && files.every((file, i) => file === row.files![i]);
        if (sameStale && sameFiles) return row;
        changed = true;
        const next: BrainMemory = { ...row, files: files.length ? files : undefined };
        if (compare) next.staleFiles = stale.length ? stale : undefined;
        return next;
      }),
    );
    return changed ? { ...doc, memories, updatedAt: now() } : doc;
  }

  async buildCwd(repo?: string): Promise<{ output: string }> {
    const cwd = process.cwd();
    try {
      await stat(join(cwd, ".git"));
    } catch {
      return {
        output:
          "No folder to index. Run `locus brain build /path/to/repo` or index a folder in Brain.",
      };
    }
    const result = await this.indexPath(cwd, { repo, actor: "indexer:build", force: true });
    return { output: result.output };
  }

  async buildForRepo(repoUrl: string): Promise<Reply> {
    const doc = await this.get();
    const known = doc.repos.find(
      (row) => row.path && (row.path === repoUrl || (row.url && sameBrainScope(row.url, repoUrl))),
    );
    if (known?.path) {
      const result = await this.indexPath(known.path, {
        repo: known.url,
        actor: "indexer:codebase",
        force: true,
      });
      return { ok: true, output: result.output };
    }
    return {
      ok: false,
      output:
        "No indexed checkout for this remote yet. Open a Host agent on the repo, or choose its folder in Brain → Index a folder.",
    };
  }

  async exportJson(id = DEFAULT_BRAIN_ID): Promise<string> {
    const doc = await this.get(id);
    const path = join(this.store.dataDir, "brain", id, `brain-export-${Date.now()}.json`);
    await mkdir(join(this.store.dataDir, "brain", id), { recursive: true });
    await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    return path;
  }

  async setIngestPaused(paused: boolean): Promise<LocusConfig> {
    const config = await this.store.loadConfig();
    await this.store.saveConfig({
      ...config,
      brain: {
        ...config.brain,
        ingestPaused: paused,
      },
    });
    return this.store.loadConfig();
  }

  shouldAutoIndex(): Promise<boolean> {
    return this.brainSettings().then((settings) => brainAutoIndexEnabled(settings));
  }

  close(): void {
    this.sqlite?.close();
    this.sqlite = undefined;
  }
}

function noteActivity(
  doc: BrainDocument,
  kind: "index" | "remember" | "distill" | "build" | "correct",
  text: string,
  repo?: string,
): BrainDocument {
  const scope = typeof repo === "string" ? repo.trim() : "";
  return {
    ...doc,
    activity: [
      {
        id: `a${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
        kind,
        text,
        at: new Date().toISOString(),
        ...(scope ? { repo: scope } : {}),
      },
      ...doc.activity,
    ].slice(0, 80),
  };
}

function now(): string {
  return new Date().toISOString();
}

async function resolveIndexRoot(root: string): Promise<string> {
  const resolved = resolve(root);
  try {
    const info = await stat(resolved);
    if (!info.isDirectory()) throw new Error("Brain index root must be a directory");
  } catch (err) {
    if (err instanceof Error && /must be a directory/.test(err.message)) throw err;
    throw new Error(`Brain index root not found: ${root}`);
  }
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

function hashPath(root: string): string {
  let h = 2166136261;
  for (let i = 0; i < root.length; i += 1) {
    h ^= root.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Files worth extracting from: manifests, compose files, and route sources outside tests.
 * Lists through the workspace index (which honours .gitignore), or a jailed walk without it.
 */
export async function loadBrainSourceFiles(
  root: string,
  cacheDir?: string,
  fresh = false,
): Promise<{ files: Array<{ path: string; text: string }>; truncated: boolean }> {
  let paths: string[] = [];
  let truncated = false;
  try {
    const built = fresh
      ? await buildWorkspaceIndex(root, { cacheDir, force: true })
      : await getWorkspaceIndex(root, { cacheDir });
    paths = built.map.files.map((file) => file.path);
    truncated = Boolean(built.map.truncated);
  } catch {
    /* fall through to the walk */
  }
  if (!paths.length) {
    paths = await walkSourcePaths(root);
    truncated = paths.length >= INDEX_FILE_CAP;
  }
  const wanted = paths
    .map((path) => path.split(sep).join("/"))
    .filter((path) => isBrainSourcePath(path) && !isSensitivePath(path));
  const read = new Array<{ path: string; text: string } | undefined>(wanted.length);
  let cursor = 0;
  let bytes = 0;
  await Promise.all(
    Array.from({ length: INDEX_READS }, async () => {
      while (cursor < wanted.length) {
        const i = cursor;
        cursor += 1;
        const path = wanted[i]!;
        const real = await containedPath(root, join(root, ...path.split("/")));
        if (!real) continue;
        try {
          const size = (await stat(real)).size;
          if (size <= 0 || size > INDEX_FILE_MAX_BYTES) continue;
          if (bytes + size > INDEX_TOTAL_BYTES) {
            truncated = true;
            continue;
          }
          bytes += size;
          read[i] = { path, text: await readFile(real, "utf8") };
        } catch {
          /* skip unreadable */
        }
      }
    }),
  );
  return { files: read.filter((row) => row !== undefined), truncated };
}

async function walkSourcePaths(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= INDEX_FILE_CAP) return;
      if (entry.name.startsWith(".") || WORKSPACE_SKIP_DIR_SET.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(relative(root, full));
    }
  }
  await walk(root);
  return out;
}

export type { BrainDocument, BrainSummary };
