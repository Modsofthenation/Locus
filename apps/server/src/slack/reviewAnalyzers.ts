/**
 * Trusted analyzers for a Slack review: Semgrep and ast-grep with rules the operator configured
 * (`analyzers`), run over the PR's changed files in the clone. Nothing from the PR configures or
 * runs them: the rules are copied from the operator's paths into the clone's `.git` folder (which
 * the PR can't write), the repo's own `.semgrep.yml` / `sgconfig.yml` are never used, and each
 * run is wrapped in the same sandbox as the reviewer's CLI agents (no home folder, no Locus data,
 * no host loopback). Without a working sandbox they are skipped with a note, unless the operator
 * turned the CLI sandbox off (`LOCUS_CLI_SANDBOX=off`). ESLint, tsc and similar tools are not run:
 * their config lives in the repo and can load and execute the PR's code.
 */
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, cp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, extname, isAbsolute, join } from "node:path";
import {
  parseAstGrepJson,
  parseSemgrepJson,
  slackReviewAnalyzersOn,
  type SlackAnalyzerHit,
  type SlackReviewAnalyzers,
} from "@locus/shared";
import { resolveCliSandbox, type detectCliSandboxBackend } from "@locus/shared/cliSandbox";
import { resolveCheckoutPath } from "./reviewCheckout.js";
import { scrubCliEnv } from "@locus/providers";

/** Per analyzer run. */
export const ANALYZER_TIMEOUT_MS = 120_000;
/** Output read from one analyzer. */
const ANALYZER_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;
/** Changed files passed to an analyzer at most. */
export const ANALYZER_FILES_MAX = 200;
/** Operator rules copied into the clone at most (bytes, files). */
const RULES_MAX_BYTES = 5 * 1024 * 1024;
const RULES_MAX_FILES = 2_000;

export const REVIEW_ANALYZER_PURPOSE =
  "The Slack reviewer runs Semgrep and ast-grep in a sandbox, because they read untrusted pull " +
  "requests: no home directory, no Locus config, no Locus control plane.";

export interface AnalyzerCommand {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export type AnalyzerExec = (
  cmd: AnalyzerCommand,
  opts: { timeoutMs: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface ReviewAnalyzerInput {
  analyzers: SlackReviewAnalyzers;
  /** The clone of the PR head. */
  dir: string;
  /** Changed paths, relative to the repo root. Deleted files are skipped. */
  files: string[];
  /** The Locus data dir: hidden from the analyzer. */
  locusHome: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Tests: skip probing this machine for a sandbox. */
  detect?: typeof detectCliSandboxBackend;
  /** Tests: find a binary on PATH. */
  which?: (name: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  /** Tests: run a (wrapped) command. */
  exec?: AnalyzerExec;
  timeoutMs?: number;
}

export interface ReviewAnalyzerResult {
  hits: SlackAnalyzerHit[];
  /** Trace notes, one per analyzer run or skip. */
  notes: string[];
  /** Set when nothing ran for a reason the operator should see on the usage line. */
  skipped?: string;
}

/** The first executable called `name` on PATH. */
export async function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const exts =
    process.platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((ext) => ext.toLowerCase())]
      : [""];
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${name}${ext}`);
      try {
        await access(candidate, constants.X_OK);
        const info = await stat(candidate);
        if (info.isFile()) return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return undefined;
}

export const defaultAnalyzerExec: AnalyzerExec = (cmd, opts) =>
  new Promise((resolvePromise, reject) => {
    execFile(
      cmd.command,
      cmd.args,
      {
        cwd: cmd.cwd,
        env: cmd.env,
        timeout: opts.timeoutMs,
        maxBuffer: ANALYZER_OUTPUT_MAX_BYTES,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? ((err as unknown as { code: number }).code as number)
            : err
              ? -1
              : 0;
        if (err && code === -1) {
          const killed = (err as { killed?: boolean }).killed;
          reject(
            new Error(
              killed
                ? `timed out after ${Math.round(opts.timeoutMs / 1000)}s`
                : String(stderr || err.message)
                    .trim()
                    .slice(0, 300),
            ),
          );
          return;
        }
        resolvePromise({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

/** Total bytes and files under `path`, stopping early once over the caps. */
async function sizeOf(path: string): Promise<{ bytes: number; files: number }> {
  const info = await stat(path);
  if (info.isFile()) return { bytes: info.size, files: 1 };
  let bytes = 0;
  let files = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (bytes > RULES_MAX_BYTES || files > RULES_MAX_FILES) return;
      const child = join(dir, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        bytes += (await stat(child)).size;
        files++;
      }
    }
  };
  await walk(path);
  return { bytes, files };
}

/** Copy operator rules into the clone's `.git` (unwritable by the PR), within the caps. */
async function copyRules(src: string, dest: string): Promise<void> {
  const size = await sizeOf(src);
  if (size.bytes > RULES_MAX_BYTES || size.files > RULES_MAX_FILES) {
    throw new Error(
      `${src} is over ${RULES_MAX_BYTES / 1024 / 1024} MB or ${RULES_MAX_FILES} files`,
    );
  }
  await cp(src, dest, { recursive: true, dereference: true, errorOnExist: false, force: true });
}

function lastLine(text: string): string {
  return (
    text
      .trim()
      .split("\n")
      .filter((line) => line.trim())
      .at(-1) ?? ""
  ).slice(0, 200);
}

/**
 * Run the configured analyzers over the changed files. Never throws: each failure or skip is a
 * note, and the review goes on without those hits.
 */
export async function runReviewAnalyzers(
  input: ReviewAnalyzerInput,
): Promise<ReviewAnalyzerResult> {
  const { analyzers } = input;
  const notes: string[] = [];
  if (!slackReviewAnalyzersOn(analyzers)) return { hits: [], notes };
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const home = input.home ?? homedir();
  const which = input.which ?? findOnPath;
  const exec = input.exec ?? defaultAnalyzerExec;
  const timeoutMs = input.timeoutMs ?? ANALYZER_TIMEOUT_MS;

  const files: string[] = [];
  for (const path of input.files) {
    if (files.length >= ANALYZER_FILES_MAX) break;
    const target = await resolveCheckoutPath(input.dir, path);
    if ("error" in target) continue;
    const info = await stat(target.abs).catch(() => undefined);
    if (info?.isFile()) files.push(target.rel);
  }
  if (!files.length) {
    notes.push("Analyzers: no changed files to scan");
    return { hits: [], notes };
  }

  const hide: string[] = [];
  if (platform === "linux") {
    hide.push("/tmp");
    const runtime = env.XDG_RUNTIME_DIR?.trim();
    if (runtime && isAbsolute(runtime) && runtime !== "/") hide.push(runtime);
  }
  const sandbox = resolveCliSandbox(
    {
      locusHome: input.locusHome,
      workspace: input.dir,
      isolateHome: { home, readWrite: [], hide },
    },
    {
      env,
      platform,
      // Own network namespace, as for CLI agents: registry rules (p/…) still download, but the
      // host loopback (the Locus control plane) is out of reach.
      network: true,
      purpose: REVIEW_ANALYZER_PURPOSE,
      ...(input.detect ? { detect: input.detect } : {}),
    },
  );
  if (sandbox && !sandbox.ok) {
    const skipped = "analyzers skipped: no sandbox on this machine";
    notes.push(`Analyzers skipped: ${sandbox.reason}`);
    return { hits: [], notes, skipped };
  }
  if (!sandbox)
    notes.push("Analyzers run unsandboxed: the CLI sandbox is off (LOCUS_CLI_SANDBOX=off)");
  const wrap = (cmd: AnalyzerCommand): AnalyzerCommand => (sandbox ? sandbox.wrap(cmd) : cmd);
  // Rules and generated config live in the clone's .git: inside the sandbox, out of the PR's reach.
  const work = join(input.dir, ".git", "locus-analyzers");
  await rm(work, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(work, { recursive: true });
  const targets = files.map((path) => `./${path}`);
  // Credentials out, even unsandboxed (the sandbox scrubs again).
  const runEnv: NodeJS.ProcessEnv = {
    ...scrubCliEnv(env),
    SEMGREP_SEND_METRICS: "off",
    SEMGREP_ENABLE_VERSION_CHECK: "0",
  };
  const hits: SlackAnalyzerHit[] = [];
  const changed = new Set(files);

  const run = async (
    label: string,
    command: string,
    args: string[],
    parse: (text: string) => SlackAnalyzerHit[],
  ) => {
    const started = Date.now();
    try {
      const res = await exec(wrap({ command, args, cwd: input.dir, env: runEnv }), { timeoutMs });
      // Both tools exit 1 when they found something; anything else is a failure.
      if (res.code !== 0 && res.code !== 1) {
        notes.push(`${label} failed (exit ${res.code}): ${lastLine(res.stderr || res.stdout)}`);
        return;
      }
      const found = parse(res.stdout).filter((hit) => changed.has(hit.path));
      hits.push(...found);
      const fileCount = new Set(found.map((hit) => hit.path)).size;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      notes.push(
        `${label}: ${found.length} hit(s)${found.length ? ` in ${fileCount} file(s)` : ""} over ${files.length} changed file(s) (${seconds}s${sandbox ? ", sandboxed" : ""})`,
      );
    } catch (err) {
      notes.push(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  if (analyzers.semgrep?.configs.length) {
    const binary = await which("semgrep", env);
    if (!binary) notes.push("Semgrep is not on PATH: skipped");
    else {
      const configArgs: string[] = [];
      try {
        for (const [index, config] of analyzers.semgrep.configs.entries()) {
          if (!isAbsolute(config)) {
            configArgs.push("--config", config);
            continue;
          }
          const isFile = (await stat(config)).isFile();
          const dest = join(work, `semgrep-${index}${isFile ? extname(config) || ".yml" : ""}`);
          await copyRules(config, dest);
          configArgs.push("--config", dest);
        }
        await run(
          "Semgrep",
          binary,
          [
            "scan",
            "--json",
            "--quiet",
            "--metrics=off",
            "--disable-version-check",
            ...configArgs,
            ...targets,
          ],
          parseSemgrepJson,
        );
      } catch (err) {
        notes.push(
          `Semgrep skipped: couldn't read its rules (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }
  }

  if (analyzers.astGrep?.rulesDir) {
    // `sg` is also the name of a setgroups tool on Linux: only use it when it says it is ast-grep.
    let binary = await which("ast-grep", env);
    if (!binary) {
      const sg = await which("sg", env);
      if (sg) {
        const version = await exec(
          { command: sg, args: ["--version"], cwd: input.dir, env: runEnv },
          {
            timeoutMs: 10_000,
          },
        ).catch(() => undefined);
        if (version && /ast-grep/i.test(`${version.stdout}${version.stderr}`)) binary = sg;
      }
    }
    if (!binary) notes.push("ast-grep is not on PATH: skipped");
    else {
      try {
        const rules = join(work, "ast-grep-rules");
        await copyRules(analyzers.astGrep.rulesDir, rules);
        // Our own sgconfig.yml, so ast-grep never picks up the repo's.
        const config = join(work, "sgconfig.yml");
        await writeFile(config, `ruleDirs:\n  - ${basename(rules)}\n`);
        await run(
          "ast-grep",
          binary,
          ["scan", "--config", config, "--json=compact", ...targets],
          parseAstGrepJson,
        );
      } catch (err) {
        notes.push(
          `ast-grep skipped: couldn't read its rules (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }
  }
  await rm(work, { recursive: true, force: true }).catch(() => undefined);
  return { hits, notes };
}
