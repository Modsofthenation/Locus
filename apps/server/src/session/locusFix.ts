import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  LOCUS_GITHUB_OWNER,
  LOCUS_GITHUB_REPO,
  LOCUS_GITHUB_URL,
  buildLocusFixPrompt,
  gitHttpsAuthUser,
  locusFixTitle,
  type AgentSession,
  type CreateSessionInput,
  type LocusConfig,
  type LocusFixInput,
  type TraceEvent,
} from "@locus/shared";
import { pickSampleProvider } from "./sampleTask.js";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT_PACKAGE_NAME = "locus";

async function git(
  cwd: string,
  args: string[],
  timeout = 30_000,
  env?: Record<string, string>,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.hooksPath=", "-c", "advice.detachedHead=false", ...args],
      {
        cwd,
        timeout,
        maxBuffer: 4_000_000,
        windowsHide: true,
        // Never wait on a username prompt nobody can see; fail and explain instead.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", ...env },
      },
    );
    return stdout.trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Git is not installed");
    const stderr = (err as { stderr?: string }).stderr?.trim();
    throw new Error(stderr || (err instanceof Error ? err.message : "git failed"));
  }
}

/**
 * The GitHub token as an HTTP header in env-only git config: never on argv, never written to
 * `.git/config`, so the managed clone holds no secret.
 */
export function locusSourceAuthEnv(token?: string, url = LOCUS_GITHUB_URL): Record<string, string> {
  if (!token?.trim()) return {};
  const basic = Buffer.from(`${gitHttpsAuthUser(url, token)}:${token.trim()}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}

const AUTH_FAILURE =
  /could not read username|authentication failed|repository not found|not found|403|401|terminal prompts disabled|permission denied/i;

/** A clone failure in words the operator can act on. */
export function locusSourceCloneError(message: string, hadToken: boolean): string {
  const repo = `${LOCUS_GITHUB_OWNER}/${LOCUS_GITHUB_REPO}`;
  if (AUTH_FAILURE.test(message)) {
    return hadToken
      ? `Your GitHub account in Settings → Git can't read ${repo}. Ask for access to the repository, or set LOCUS_SOURCE_DIR to a Locus checkout.`
      : `The Locus source (${repo}) needs a GitHub sign-in. Connect a GitHub account that can read it in Settings → Git, or set LOCUS_SOURCE_DIR to a Locus checkout.`;
  }
  return `Could not download the Locus source from ${LOCUS_GITHUB_URL}: ${message}`;
}

function isLocusCheckout(dir: string): boolean {
  if (!existsSync(join(dir, ".git"))) return false;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string };
    return pkg.name === ROOT_PACKAGE_NAME && existsSync(join(dir, "apps", "server"));
  } catch {
    return false;
  }
}

/** The Locus repository this server runs from (`npm run dev`), or undefined in a packaged app. */
export function findRunningLocusCheckout(start = HERE): string | undefined {
  let dir = resolve(start);
  for (let i = 0; i < 8; i++) {
    if (isLocusCheckout(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export function managedLocusSourceDir(dataDir: string): string {
  return join(dataDir, "locus-source");
}

/**
 * Clone the Locus repository under the Locus home, or fetch it and move its checkout to the
 * remote default branch, so fixes target current code. The folder belongs to Locus; agents
 * work on worktrees of it, never on it directly. `token` signs in to GitHub for a private repo.
 */
export async function ensureManagedLocusSource(
  dataDir: string,
  opts: { token?: string; url?: string } = {},
): Promise<string> {
  const url = opts.url ?? LOCUS_GITHUB_URL;
  const auth = locusSourceAuthEnv(opts.token, url);
  const dir = managedLocusSourceDir(dataDir);
  if (!existsSync(join(dir, ".git"))) {
    await mkdir(dirname(dir), { recursive: true });
    try {
      await git(dirname(dir), ["clone", "--filter=blob:none", "--quiet", url, dir], 300_000, auth);
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(locusSourceCloneError(message, Boolean(opts.token?.trim())));
    }
    return dir;
  }
  try {
    await git(dir, ["fetch", "--quiet", "--prune", "origin"], 120_000, auth);
    await git(dir, ["remote", "set-head", "origin", "--auto"], 30_000, auth).catch(() => "");
    const head =
      (await git(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(
        () => "origin/main",
      )) || "origin/main";
    const branch = head.replace(/^origin\//, "");
    await git(dir, ["checkout", "--quiet", "-f", "-B", branch, head]);
  } catch {
    /* offline or signed out: keep the last checkout, it is still a working tree of Locus */
  }
  return dir;
}

/** `LOCUS_SOURCE_DIR`, else the checkout this server runs from, else a managed clone. */
export async function resolveLocusSource(
  dataDir: string,
  opts: {
    env?: NodeJS.ProcessEnv;
    running?: string | undefined;
    /** GitHub token for the managed clone; only asked for when a clone is needed. */
    token?: () => Promise<string | undefined>;
    ensure?: (dataDir: string, opts: { token?: string }) => Promise<string>;
  } = {},
): Promise<string> {
  const env = opts.env ?? process.env;
  const override = env.LOCUS_SOURCE_DIR?.trim();
  if (override) {
    if (!existsSync(join(override, ".git"))) {
      throw new Error(`LOCUS_SOURCE_DIR (${override}) is not a git checkout`);
    }
    return override;
  }
  const running = "running" in opts ? opts.running : findRunningLocusCheckout();
  if (running) return running;
  const token = await opts.token?.().catch(() => undefined);
  return (opts.ensure ?? ensureManagedLocusSource)(dataDir, token ? { token } : {});
}

export function locusVersion(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LOCUS_APP_VERSION) return env.LOCUS_APP_VERSION;
  for (const candidate of [
    join(HERE, "..", "..", "package.json"),
    join(HERE, "..", "package.json"),
  ]) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, "utf8")) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      /* try the next */
    }
  }
  return env.npm_package_version ?? "unknown";
}

export interface LocusFixDeps {
  dataDir: string;
  loadConfig: () => Promise<LocusConfig>;
  getSession: (id: string) => Promise<AgentSession | undefined>;
  readTrace: (sessionId: string) => Promise<TraceEvent[]>;
  /** SessionService.create with a trusted worktree source. */
  create: (input: CreateSessionInput, worktreeSource: string) => Promise<AgentSession>;
  /** Token of the GitHub account that can read the Locus repository, freshened if OAuth. */
  githubToken?: () => Promise<string | undefined>;
  resolveSource?: (dataDir: string) => Promise<string>;
  version?: string;
  platform?: string;
}

/**
 * Start a Host agent on a new worktree of the Locus source with a triage-then-fix prompt built
 * from the failed run. The agent only edits Locus when the cause is in Locus.
 */
export async function startLocusFix(
  deps: LocusFixDeps,
  input: LocusFixInput,
): Promise<AgentSession> {
  const failed = input.sessionId ? await deps.getSession(input.sessionId) : undefined;
  if (input.sessionId && !failed) throw new Error("Agent not found");
  if (!failed && !input.error?.trim() && !input.context?.trim()) {
    throw new Error("Nothing to investigate: pass an agent, an error, or context");
  }
  const config = await deps.loadConfig();
  const { providerId, model } = pickSampleProvider(config, {
    providerId: input.providerId ?? failed?.providerId,
    model: input.providerId ? input.model : (input.model ?? failed?.model),
  });
  const source = await (
    deps.resolveSource ??
    ((dir) => resolveLocusSource(dir, deps.githubToken ? { token: deps.githubToken } : {}))
  )(deps.dataDir);
  const sourceRef = await git(source, ["rev-parse", "--short", "HEAD"]).catch(() => undefined);
  const trace = failed ? await deps.readTrace(failed.id).catch(() => [] as TraceEvent[]) : [];
  const prompt = buildLocusFixPrompt({
    facts: {
      // A packaged server has no package.json beside it; the desktop knows its own version.
      version: input.appVersion?.trim() || deps.version || locusVersion(),
      platform: deps.platform ?? `${process.platform} ${process.arch}`,
      ...(sourceRef ? { sourceRef } : {}),
    },
    ...(failed ? { session: failed } : {}),
    trace,
    error: input.error,
    context: input.context,
    source: input.source,
    note: input.note,
  });
  return deps.create(
    {
      title: locusFixTitle({ title: failed?.title, error: input.error, source: input.source }),
      os: "ubuntu",
      templateId: config.templates.find((row) => row.os === "ubuntu")?.id ?? "host",
      runtime: "host",
      providerId,
      model,
      startVm: false,
      worktree: true,
      prompt,
      ...(input.surface ? { surface: input.surface } : {}),
    },
    source,
  );
}
