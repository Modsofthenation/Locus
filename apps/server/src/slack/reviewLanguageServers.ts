/**
 * Language servers over a review clone (`languageServers`): `find_definition` and
 * `find_references` answered by a real parse instead of the regex index, and `diagnostics`
 * (compiler and type errors on the changed lines).
 *
 * - TypeScript / JavaScript: `reviewTsServer.mjs`, the TypeScript language service bundled with
 *   Locus, in its own process. Python: `pylsp` (pyflakes only). Go: `gopls`. Rust:
 *   `rust-analyzer` with build scripts and proc macros off. Java is not started: jdtls runs the
 *   project's Gradle or Maven build.
 * - Each server runs in the same sandbox as the trusted analyzers (no home folder, no Locus data,
 *   own network namespace, credentials scrubbed), with caches under the clone's `.git`. Without
 *   a sandbox none starts (the regex index answers, and the usage line says so), unless the
 *   operator turned the CLI sandbox off (`LOCUS_CLI_SANDBOX=off`). Nothing is installed or built.
 * - Started on first use, one per language per review, shut down when the clone is disposed.
 *   Startup and every request have a time limit; a server that times out or exits is not used
 *   again in that review, and every call falls back to the index or grep with a trace note.
 */
import { spawn as spawnChild, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  filterSlackDiagnostics,
  formatSlackDefinitions,
  formatSlackDiagnostics,
  formatSlackReferences,
  slackLspSeverity,
  slackLspSymbolKind,
  slackReviewLspLanguage,
  slackSymbolName,
  type SlackReviewDiagnostic,
  type SlackReviewLspLanguage,
  type SlackSymbolDef,
} from "@locus/shared";
import { resolveCliSandbox, type detectCliSandboxBackend } from "@locus/shared/cliSandbox";
import { scrubCliEnv } from "@locus/providers";
import { LspClient } from "../workspace/workspaceLsp.js";
import { findOnPath } from "./reviewAnalyzers.js";
import { REVIEW_TOOL_OUTPUT_MAX, resolveCheckoutPath } from "./reviewCheckout.js";

export const REVIEW_LSP_TOOL_NAMES: ReadonlySet<string> = new Set([
  "find_definition",
  "find_references",
  "diagnostics",
]);

export const REVIEW_LSP_START_TIMEOUT_MS = 30_000;
export const REVIEW_LSP_REQUEST_TIMEOUT_MS = 20_000;
/** How long to wait for a server that pushes diagnostics (no pull support) after opening a file. */
const PUSH_WAIT_MS: Record<SlackReviewLspLanguage, number> = {
  typescript: 10_000,
  python: 8_000,
  go: 15_000,
  rust: 20_000,
};
/** Changed files a `diagnostics` call reads at most. */
export const REVIEW_LSP_DIAGNOSTIC_FILES_MAX = 24;
/** Declarations `find_references` asks the server about at most. */
const REFERENCE_DECLS_MAX = 3;
const REFERENCE_ROWS_MAX = 2_000;

export const REVIEW_LSP_PURPOSE =
  "The Slack reviewer runs language servers in a sandbox, because they read untrusted pull " +
  "requests: no home directory, no Locus config, no Locus control plane.";

const LANGUAGE_IDS: Record<SlackReviewLspLanguage, string> = {
  typescript: "typescript",
  python: "python",
  go: "go",
  rust: "rust",
};

const LANGUAGE_LABEL: Record<SlackReviewLspLanguage, string> = {
  typescript: "TypeScript",
  python: "Python (pylsp)",
  go: "Go (gopls)",
  rust: "Rust (rust-analyzer)",
};

/** What a review talks to: an `LspClient`, or a fake in tests. */
export interface ReviewLspConnection {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params: unknown): void;
  diagnosticsFor(uri: string): unknown[];
  hasDiagnostics(uri: string): boolean;
  shutdown(): Promise<void>;
  kill(): void;
}

/** How to start one server: the command (before the sandbox wraps it) and its LSP settings. */
export interface ReviewLspLaunch {
  language: SlackReviewLspLanguage;
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Folders bound read-only into the sandbox (the server's own install). */
  readOnly: string[];
  initializationOptions?: Record<string, unknown>;
  /** Sent as `workspace/didChangeConfiguration` after `initialized`. */
  settings?: Record<string, unknown>;
}

export interface ReviewLanguageServersOptions {
  /** The clone (real path). */
  root: string;
  /** Lines each changed file adds (`slackAddedLines`). */
  changed: Map<string, Set<number>>;
  /** Hidden from the servers. */
  locusHome: string;
  /** The regex index: declarations when no server answers, and the fallback for every call. */
  symbols: {
    definitions(symbol: string): Promise<SlackSymbolDef[]>;
    run(
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ ok: boolean; output: string; note?: string }>;
  };
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Tests: skip probing this machine for a sandbox. */
  detect?: typeof detectCliSandboxBackend;
  /** Tests: find a binary on PATH. */
  which?: (name: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  /** Tests: connect to a (fake) server instead of spawning the wrapped command. */
  connect?: (launch: ReviewLspLaunch) => Promise<ReviewLspConnection>;
  startTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Tests: shorter waits for pushed diagnostics. */
  pushWaitMs?: number;
}

type ToolResult = { ok: boolean; output: string; note?: string };

interface Server {
  conn: ReviewLspConnection;
  capabilities: Record<string, unknown>;
  opened: Set<string>;
}

type Started = { server: Server } | { error: string };

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200);
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)),
        ms,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/** The bundled TypeScript (`typescript-ls`) and this folder's TS server script. */
function typescriptLaunchFiles(): { script: string; typescript: string } {
  const here = dirname(fileURLToPath(import.meta.url));
  const typescript = createRequire(import.meta.url).resolve("typescript-ls");
  return { script: join(here, "reviewTsServer.mjs"), typescript };
}

interface LspRangeLike {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

function locationOf(raw: unknown): { uri: string; range: LspRangeLike } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as {
    uri?: string;
    range?: LspRangeLike;
    location?: { uri?: string; range?: LspRangeLike };
    targetUri?: string;
    targetSelectionRange?: LspRangeLike;
  };
  const uri = row.uri ?? row.location?.uri ?? row.targetUri;
  const range = row.range ?? row.location?.range ?? row.targetSelectionRange;
  if (typeof uri !== "string" || !range?.start) return undefined;
  return { uri, range };
}

/** Column of `symbol` as a whole word in `text`, or 0. */
function symbolColumn(text: string, symbol: string): number {
  const escaped = symbol.replace(/[$]/g, "\\$");
  const match = new RegExp(`(^|[^\\w$])(${escaped})(?![\\w$])`).exec(text);
  return match ? match.index + match[1]!.length : 0;
}

export class ReviewLanguageServers {
  private readonly started = new Map<SlackReviewLspLanguage, Promise<Started>>();
  private readonly failed = new Map<SlackReviewLspLanguage, string>();
  private readonly lines = new Map<string, string[] | undefined>();
  private readonly fileDiagnostics = new Map<string, Promise<SlackReviewDiagnostic[]>>();
  private changedDiagnostics: Promise<SlackReviewDiagnostic[]> | undefined;
  private pendingNotes: string[] = [];
  private usage: string | undefined;
  private disposed = false;
  private readonly env: NodeJS.ProcessEnv;
  private readonly startTimeoutMs: number;
  private readonly requestTimeoutMs: number;

  constructor(private readonly opts: ReviewLanguageServersOptions) {
    this.env = opts.env ?? process.env;
    this.startTimeoutMs = opts.startTimeoutMs ?? REVIEW_LSP_START_TIMEOUT_MS;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? REVIEW_LSP_REQUEST_TIMEOUT_MS;
  }

  /** For the usage line: set when the servers couldn't run at all (no sandbox). */
  usageNote(): string | undefined {
    return this.usage;
  }

  private note(text: string): void {
    this.pendingNotes.push(text);
  }

  private takeNotes(result: ToolResult): ToolResult {
    const notes = [...this.pendingNotes, ...(result.note ? [result.note] : [])];
    this.pendingNotes = [];
    return notes.length ? { ...result, note: notes.join("; ") } : result;
  }

  async run(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      if (name === "diagnostics") return this.takeNotes(await this.diagnostics(args));
      if (name === "find_definition") return this.takeNotes(await this.definition(args));
      if (name === "find_references") return this.takeNotes(await this.references(args));
    } catch (err) {
      this.note(`Language server call failed (${errorText(err)}); used the index`);
    }
    return this.takeNotes(await this.opts.symbols.run(name, args));
  }

  // --- servers

  private languagesOfChanged(): SlackReviewLspLanguage[] {
    const counts = new Map<SlackReviewLspLanguage, number>();
    for (const path of this.opts.changed.keys()) {
      const lang = slackReviewLspLanguage(path);
      if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([lang]) => lang);
  }

  private async launchFor(lang: SlackReviewLspLanguage): Promise<ReviewLspLaunch | string> {
    const root = this.opts.root;
    const state = join(root, ".git", "locus-lsp");
    const which = this.opts.which ?? findOnPath;
    const base: NodeJS.ProcessEnv = {
      ...scrubCliEnv(this.env),
      HOME: join(state, "home"),
      XDG_CACHE_HOME: join(state, "cache"),
      XDG_CONFIG_HOME: join(state, "config"),
      XDG_DATA_HOME: join(state, "data"),
    };
    const binary = async (envName: string, names: string[]): Promise<string | undefined> => {
      const override = this.env[envName]?.trim();
      if (override && isAbsolute(override)) return override;
      for (const name of names) {
        const found = await which(name, this.env);
        if (found) return found;
      }
      return undefined;
    };
    if (lang === "typescript") {
      const files = typescriptLaunchFiles();
      return {
        language: lang,
        command: process.execPath,
        args: [files.script, files.typescript],
        cwd: root,
        // In the desktop app execPath is Electron: run it as plain Node.
        env: { ...base, NODE_OPTIONS: "--max-old-space-size=2048", ELECTRON_RUN_AS_NODE: "1" },
        readOnly: [dirname(files.script), dirname(dirname(files.typescript))],
        initializationOptions: { files: [...this.opts.changed.keys()] },
      };
    }
    if (lang === "python") {
      const command = await binary("LOCUS_PYLSP", ["pylsp"]);
      if (!command) return "pylsp is not on PATH";
      const plugins = Object.fromEntries(
        [
          "pycodestyle",
          "pydocstyle",
          "mccabe",
          "autopep8",
          "yapf",
          "pylint",
          "flake8",
          "rope_autoimport",
          "rope_completion",
        ].map((name) => [name, { enabled: false }]),
      );
      return {
        language: lang,
        command,
        args: [],
        cwd: root,
        env: { ...base, PYTHONDONTWRITEBYTECODE: "1" },
        readOnly: [],
        settings: { pylsp: { plugins: { ...plugins, pyflakes: { enabled: true } } } },
      };
    }
    if (lang === "go") {
      const command = await binary("LOCUS_GOPLS", ["gopls"]);
      if (!command) return "gopls is not on PATH";
      return {
        language: lang,
        command,
        args: ["serve"],
        cwd: root,
        env: {
          ...base,
          GOPATH: join(state, "go"),
          GOMODCACHE: join(state, "go", "pkg", "mod"),
          GOCACHE: join(state, "go-build"),
          GOFLAGS: "-mod=mod",
          GOPROXY: "off",
          GOTOOLCHAIN: "local",
          GOWORK: "off",
          CGO_ENABLED: "0",
        },
        readOnly: [],
      };
    }
    const command = await binary("LOCUS_RUST_ANALYZER", ["rust-analyzer"]);
    if (!command) return "rust-analyzer is not on PATH";
    const options = {
      cargo: { buildScripts: { enable: false }, autoreload: false },
      procMacro: { enable: false },
      checkOnSave: false,
      check: { invocationStrategy: "once" },
      cachePriming: { enable: false },
      diagnostics: { enable: true, experimental: { enable: false } },
    };
    return {
      language: lang,
      command,
      args: [],
      cwd: root,
      env: { ...base, CARGO_HOME: join(state, "cargo"), CARGO_NET_OFFLINE: "true" },
      readOnly: [],
      initializationOptions: options,
      settings: { "rust-analyzer": options },
    };
  }

  private server(lang: SlackReviewLspLanguage): Promise<Started> {
    if (this.disposed) return Promise.resolve({ error: "the review is over" });
    const failed = this.failed.get(lang);
    if (failed) return Promise.resolve({ error: failed });
    let pending = this.started.get(lang);
    if (!pending) {
      pending = this.start(lang).then(
        (server): Started => ({ server }),
        (err): Started => {
          const reason = errorText(err);
          this.failed.set(lang, reason);
          this.note(`${LANGUAGE_LABEL[lang]} language server not used: ${reason}`);
          return { error: reason };
        },
      );
      this.started.set(lang, pending);
    }
    return pending;
  }

  private async start(lang: SlackReviewLspLanguage): Promise<Server> {
    const launch = await this.launchFor(lang);
    if (typeof launch === "string") throw new Error(launch);
    await mkdir(join(this.opts.root, ".git", "locus-lsp", "home"), { recursive: true });
    const begun = Date.now();
    let conn: ReviewLspConnection;
    let sandboxed = false;
    if (this.opts.connect) {
      conn = await this.opts.connect(launch);
    } else {
      const platform = this.opts.platform ?? process.platform;
      const home = this.opts.home ?? homedir();
      const hide: string[] = [];
      if (platform === "linux") {
        hide.push("/tmp");
        const runtime = this.env.XDG_RUNTIME_DIR?.trim();
        if (runtime && isAbsolute(runtime) && runtime !== "/") hide.push(runtime);
      }
      const sandbox = resolveCliSandbox(
        {
          locusHome: this.opts.locusHome,
          workspace: this.opts.root,
          isolateHome: { home, readWrite: [], readOnly: launch.readOnly, hide },
        },
        {
          env: this.env,
          platform,
          network: true,
          purpose: REVIEW_LSP_PURPOSE,
          ...(this.opts.detect ? { detect: this.opts.detect } : {}),
        },
      );
      if (sandbox && !sandbox.ok) {
        this.usage = "language servers skipped: no sandbox on this machine";
        throw new Error(
          `no sandbox on this machine: ${sandbox.reason.replace(REVIEW_LSP_PURPOSE, "").trim()}`,
        );
      }
      if (!sandbox) {
        this.note(
          "Language servers run unsandboxed: the CLI sandbox is off (LOCUS_CLI_SANDBOX=off)",
        );
      }
      sandboxed = Boolean(sandbox);
      const req = sandbox ? sandbox.wrap(launch) : launch;
      const child = spawnChild(req.command, req.args, {
        cwd: req.cwd,
        env: req.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }) as ChildProcessWithoutNullStreams;
      conn = new LspClient(child);
    }
    try {
      const result = (await withTimeout(
        conn.request(
          "initialize",
          {
            processId: null,
            rootUri: pathToFileURL(this.opts.root).href,
            rootPath: this.opts.root,
            capabilities: {
              textDocument: {
                synchronization: { dynamicRegistration: false },
                definition: {},
                references: {},
                publishDiagnostics: {},
                diagnostic: { dynamicRegistration: false },
              },
              workspace: { configuration: true, symbol: {} },
            },
            initializationOptions: launch.initializationOptions ?? {},
            workspaceFolders: [{ uri: pathToFileURL(this.opts.root).href, name: "review" }],
          },
          this.startTimeoutMs,
        ),
        this.startTimeoutMs,
        "startup",
      )) as { capabilities?: Record<string, unknown> } | null;
      conn.notify("initialized", {});
      if (launch.settings)
        conn.notify("workspace/didChangeConfiguration", { settings: launch.settings });
      this.note(
        `Started the ${LANGUAGE_LABEL[lang]} language server (${((Date.now() - begun) / 1000).toFixed(1)}s${sandboxed ? ", sandboxed" : ""})`,
      );
      return { conn, capabilities: result?.capabilities ?? {}, opened: new Set() };
    } catch (err) {
      conn.kill();
      throw err;
    }
  }

  /** A request that retires the server on a timeout or a crash (it isn't asked again). */
  private async ask(lang: SlackReviewLspLanguage, server: Server, method: string, params: unknown) {
    try {
      return await withTimeout(
        server.conn.request(method, params, this.requestTimeoutMs),
        this.requestTimeoutMs + 1_000,
        method,
      );
    } catch (err) {
      const reason = errorText(err);
      if (/timed out|exited|closed/i.test(reason)) {
        this.failed.set(lang, reason);
        server.conn.kill();
      }
      throw err;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const all = [...this.started.values()];
    this.started.clear();
    await Promise.all(
      all.map(async (pending) => {
        const started = await pending;
        if (!("server" in started)) return;
        await withTimeout(started.server.conn.shutdown(), 4_000, "shutdown").catch(() => undefined);
        started.server.conn.kill();
      }),
    );
  }

  // --- files

  private relOf(uri: string): string | undefined {
    try {
      const abs = fileURLToPath(uri);
      const rel = relative(this.opts.root, abs).replace(/\\/g, "/");
      if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.split("/").includes(".git")) {
        return undefined;
      }
      return rel;
    } catch {
      return undefined;
    }
  }

  private async fileLines(rel: string): Promise<string[] | undefined> {
    if (this.lines.has(rel)) return this.lines.get(rel);
    let lines: string[] | undefined;
    const target = await resolveCheckoutPath(this.opts.root, rel);
    if (!("error" in target)) {
      lines = await readFile(target.abs, "utf8")
        .then((text) => (text.length > 2_000_000 ? undefined : text.split("\n")))
        .catch(() => undefined);
    }
    this.lines.set(rel, lines);
    return lines;
  }

  private async open(lang: SlackReviewLspLanguage, server: Server, rel: string): Promise<string> {
    const uri = pathToFileURL(join(this.opts.root, rel)).href;
    if (!server.opened.has(uri)) {
      server.opened.add(uri);
      const lines = await this.fileLines(rel);
      server.conn.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: LANGUAGE_IDS[lang],
          version: 1,
          text: (lines ?? []).join("\n"),
        },
      });
    }
    return uri;
  }

  // --- find_definition

  private async serverDefinitions(
    symbol: string,
  ): Promise<{ defs: SlackSymbolDef[]; asked: number }> {
    const defs: SlackSymbolDef[] = [];
    let asked = 0;
    for (const lang of this.languagesOfChanged()) {
      const started = await this.server(lang);
      if (!("server" in started) || !started.server.capabilities.workspaceSymbolProvider) continue;
      asked++;
      const raw = await this.ask(lang, started.server, "workspace/symbol", { query: symbol }).catch(
        () => undefined,
      );
      if (!Array.isArray(raw)) continue;
      for (const item of raw as Array<{ name?: unknown; kind?: unknown }>) {
        const name = typeof item.name === "string" ? item.name.replace(/\(.*$/, "").trim() : "";
        if (name !== symbol && !name.endsWith(`.${symbol}`)) continue;
        const loc = locationOf(item);
        const rel = loc && this.relOf(loc.uri);
        if (!loc || !rel || slackReviewLspLanguage(rel) !== lang) continue;
        const line = loc.range.start.line + 1;
        const text = (await this.fileLines(rel))?.[line - 1]?.trim() ?? "";
        if (defs.some((row) => row.path === rel && row.line === line)) continue;
        defs.push({
          name: symbol,
          kind: slackLspSymbolKind(item.kind),
          path: rel,
          line,
          text: text.slice(0, 200),
        });
      }
    }
    return { defs, asked };
  }

  private async definition(args: Record<string, unknown>): Promise<ToolResult> {
    const symbol = slackSymbolName(args.symbol);
    if (!symbol) return this.opts.symbols.run("find_definition", args);
    const { defs, asked } = await this.serverDefinitions(symbol);
    if (!defs.length) {
      if (asked) this.note(`find_definition ${symbol}: no language-server match, used the index`);
      return this.opts.symbols.run("find_definition", args);
    }
    return {
      ok: true,
      output: `${formatSlackDefinitions(symbol, defs)}\n(from the language server)`,
    };
  }

  // --- find_references

  private async references(args: Record<string, unknown>): Promise<ToolResult> {
    const symbol = slackSymbolName(args.symbol);
    if (!symbol) return this.opts.symbols.run("find_references", args);
    let under = "";
    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    if (rawPath) {
      const target = await resolveCheckoutPath(this.opts.root, rawPath);
      if ("error" in target) return { ok: false, output: target.error };
      under = target.rel;
    }
    let decls = (await this.serverDefinitions(symbol)).defs;
    if (!decls.length) decls = await this.opts.symbols.definitions(symbol);
    const usable = decls
      .filter((def) => {
        const lang = slackReviewLspLanguage(def.path);
        return lang && !this.failed.has(lang);
      })
      .slice(0, REFERENCE_DECLS_MAX);
    if (!usable.length) {
      this.note(
        `find_references ${symbol}: no declaration a language server can answer for, used grep`,
      );
      return this.opts.symbols.run("find_references", args);
    }
    const rows = new Set<string>();
    let answered = 0;
    for (const def of usable) {
      const lang = slackReviewLspLanguage(def.path)!;
      const started = await this.server(lang);
      if (!("server" in started) || !started.server.capabilities.referencesProvider) continue;
      const server = started.server;
      const uri = await this.open(lang, server, def.path);
      const text = (await this.fileLines(def.path))?.[def.line - 1] ?? "";
      const raw = await this.ask(lang, server, "textDocument/references", {
        textDocument: { uri },
        position: { line: def.line - 1, character: symbolColumn(text, symbol) },
        context: { includeDeclaration: true },
      }).catch(() => undefined);
      if (!Array.isArray(raw)) continue;
      answered++;
      for (const item of raw) {
        if (rows.size >= REFERENCE_ROWS_MAX) break;
        const loc = locationOf(item);
        const rel = loc && this.relOf(loc.uri);
        if (!loc || !rel) continue;
        if (under && rel !== under && !rel.startsWith(`${under}/`)) continue;
        const line = loc.range.start.line + 1;
        const lineText = (await this.fileLines(rel))?.[line - 1] ?? "";
        rows.add(`${rel}:${line}:${lineText}`);
      }
    }
    if (!answered) {
      this.note(`find_references ${symbol}: the language server didn't answer, used grep`);
      return this.opts.symbols.run("find_references", args);
    }
    const text = `${formatSlackReferences(symbol, [...rows], decls)}\n(from the language server: real references, not same-named words)`;
    return {
      ok: true,
      output:
        text.length > REVIEW_TOOL_OUTPUT_MAX
          ? `${text.slice(0, REVIEW_TOOL_OUTPUT_MAX)}\n… (output cut at ${REVIEW_TOOL_OUTPUT_MAX} characters)`
          : text,
    };
  }

  // --- diagnostics

  private async readDiagnostics(
    lang: SlackReviewLspLanguage,
    rel: string,
  ): Promise<SlackReviewDiagnostic[]> {
    const key = `${lang}:${rel}`;
    let pending = this.fileDiagnostics.get(key);
    if (!pending) {
      pending = this.readDiagnosticsNow(lang, rel);
      this.fileDiagnostics.set(key, pending);
    }
    return pending;
  }

  private async readDiagnosticsNow(
    lang: SlackReviewLspLanguage,
    rel: string,
  ): Promise<SlackReviewDiagnostic[]> {
    const started = await this.server(lang);
    if (!("server" in started)) throw new Error(started.error);
    const server = started.server;
    const uri = await this.open(lang, server, rel);
    let items: unknown[] = [];
    if (server.capabilities.diagnosticProvider) {
      const raw = (await this.ask(lang, server, "textDocument/diagnostic", {
        textDocument: { uri },
      })) as { items?: unknown[] } | null;
      items = Array.isArray(raw?.items) ? raw.items : [];
    } else {
      const wait = this.opts.pushWaitMs ?? PUSH_WAIT_MS[lang];
      const until = Date.now() + wait;
      while (!server.conn.hasDiagnostics(uri) && Date.now() < until) await sleep(100);
      items = server.conn.diagnosticsFor(uri);
    }
    const out: SlackReviewDiagnostic[] = [];
    for (const raw of items) {
      const diag = raw as {
        range?: LspRangeLike;
        severity?: number;
        code?: unknown;
        source?: unknown;
        message?: unknown;
      };
      if (!diag.range?.start || typeof diag.message !== "string") continue;
      const line = diag.range.start.line + 1;
      const endRaw = diag.range.end ?? diag.range.start;
      const endLine =
        endRaw.character === 0 && endRaw.line > diag.range.start.line
          ? endRaw.line
          : endRaw.line + 1;
      const code =
        typeof diag.code === "string" || typeof diag.code === "number"
          ? String(diag.code)
          : undefined;
      out.push({
        path: rel,
        line,
        ...(endLine > line ? { endLine } : {}),
        severity: slackLspSeverity(diag.severity),
        ...(code ? { code } : {}),
        ...(typeof diag.source === "string" ? { source: diag.source } : {}),
        message: diag.message,
      });
    }
    return out;
  }

  /** Raw diagnostics for `files`, plus notes on files no server could read. */
  private async collect(
    files: string[],
  ): Promise<{ diags: SlackReviewDiagnostic[]; notes: string[]; read: number }> {
    const diags: SlackReviewDiagnostic[] = [];
    const notes: string[] = [];
    const noServer = new Set<string>();
    let read = 0;
    for (const rel of files.slice(0, REVIEW_LSP_DIAGNOSTIC_FILES_MAX)) {
      const lang = slackReviewLspLanguage(rel);
      if (!lang) continue;
      try {
        diags.push(...(await this.readDiagnostics(lang, rel)));
        read++;
      } catch (err) {
        noServer.add(`${LANGUAGE_LABEL[lang]}: ${this.failed.get(lang) ?? errorText(err)}`);
      }
    }
    if (files.length > REVIEW_LSP_DIAGNOSTIC_FILES_MAX) {
      notes.push(
        `Only the first ${REVIEW_LSP_DIAGNOSTIC_FILES_MAX} files were checked; pass path for others.`,
      );
    }
    for (const row of noServer) notes.push(`No diagnostics from ${row}.`);
    return { diags, notes, read };
  }

  private async diagnostics(args: Record<string, unknown>): Promise<ToolResult> {
    const allLines = args.all_lines === true;
    let files: string[];
    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    if (rawPath) {
      const target = await resolveCheckoutPath(this.opts.root, rawPath);
      if ("error" in target) return { ok: false, output: target.error };
      if (!slackReviewLspLanguage(target.rel)) {
        return {
          ok: true,
          output: `No language server runs for ${target.rel}. Languages with one: TypeScript/JavaScript, Python, Go, Rust.`,
        };
      }
      files = [target.rel];
    } else {
      files = [...this.opts.changed.keys()].filter((path) => slackReviewLspLanguage(path));
      if (!files.length) {
        return {
          ok: true,
          output:
            "No changed file is in a language with a language server (TypeScript/JavaScript, Python, Go, Rust).",
        };
      }
    }
    const { diags, notes, read } = await this.collect(files);
    if (!read) {
      return {
        ok: false,
        output: `No language server could read these files. ${notes.join(" ")}`.trim(),
      };
    }
    const filtered = filterSlackDiagnostics(diags, { changed: this.opts.changed, allLines });
    return { ok: true, output: formatSlackDiagnostics(filtered, { files: read, allLines, notes }) };
  }

  /**
   * Diagnostics on the lines the PR added, in every changed file a server reads, for the
   * double-check. Computed once per review; empty when no server runs.
   */
  changedLineDiagnostics(): Promise<SlackReviewDiagnostic[]> {
    this.changedDiagnostics ??= (async () => {
      const files = [...this.opts.changed.keys()].filter((path) => slackReviewLspLanguage(path));
      if (!files.length) return [];
      const { diags } = await this.collect(files);
      return filterSlackDiagnostics(diags, { changed: this.opts.changed }).kept.slice(0, 200);
    })().catch(() => []);
    return this.changedDiagnostics;
  }
}

/** Where `reviewTsServer.mjs` resolves TypeScript from (for docs and tests). */
export function reviewTypescriptPath(): string {
  return resolve(typescriptLaunchFiles().typescript);
}
