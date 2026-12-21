import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { isLocalOpenAiBase, type AiProvider } from "@locus/shared";

/** One provider the first-run wizard can use without asking for an API key. */
export type DetectedProvider = {
  id: string;
  name: string;
  /** `local-server`: a model server answered on this machine. `cli`: a signed-in agent CLI. */
  source: "local-server" | "cli";
  /** Models the local server reported (empty when it is running with none pulled). */
  models?: string[];
};

export type SetupDetectDeps = {
  fetch?: typeof fetch;
  /** Per-probe budget; setup must not wait on a closed port. */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: string;
  exists?: (path: string) => boolean;
};

/** Short enough that a first run with nothing listening is not noticeably slower. */
export const SETUP_DETECT_TIMEOUT_MS = 800;

/**
 * CLIs whose sign-in leaves a credentials file we can see without spawning the CLI.
 * (macOS Claude Code keeps its token in the keychain, so it is not detected there.)
 */
const CLI_SIGN_IN: Partial<
  Record<
    AiProvider["kind"],
    { bin: string; files: (env: NodeJS.ProcessEnv, home: string) => string[] }
  >
> = {
  "claude-code": {
    bin: "claude",
    files: (env, home) => [
      join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude"), ".credentials.json"),
    ],
  },
  "codex-cli": {
    bin: "codex",
    files: (env, home) => [join(env.CODEX_HOME?.trim() || join(home, ".codex"), "auth.json")],
  },
};

function onPath(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: string,
  exists: (path: string) => boolean,
): boolean {
  const exts =
    platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)]
      : [""];
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) if (exists(join(dir, `${command}${ext}`))) return true;
  }
  return false;
}

async function probeModels(
  baseUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<string[] | null> {
  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, "")}/models`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
    const rows = Array.isArray(body?.data) ? body.data : [];
    return rows
      .map((row) => (row && typeof row === "object" ? (row as { id?: unknown }).id : undefined))
      .filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return null;
  }
}

/**
 * Which configured providers work here with no key: local OpenAI-compatible servers
 * (Ollama, LM Studio, …) that answer `/models`, then agent CLIs that are installed and
 * signed in. Local servers come first and, among them, ones that already have models.
 */
export async function detectSetupProviders(
  providers: AiProvider[],
  deps: SetupDetectDeps = {},
): Promise<DetectedProvider[]> {
  const fetchFn = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? SETUP_DETECT_TIMEOUT_MS;
  const env = deps.env ?? process.env;
  const home = deps.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;

  const local = providers.filter(
    (p) => p.kind === "openai-compatible" && isLocalOpenAiBase(p.baseUrl),
  );
  const probed = await Promise.all(
    local.map(async (p) => ({ p, models: await probeModels(p.baseUrl, fetchFn, timeoutMs) })),
  );
  const servers: DetectedProvider[] = probed
    .filter((row): row is { p: AiProvider; models: string[] } => row.models !== null)
    .sort((a, b) => Number(b.models.length > 0) - Number(a.models.length > 0))
    .map(({ p, models }) => ({ id: p.id, name: p.name, source: "local-server", models }));

  const clis: DetectedProvider[] = [];
  for (const p of providers) {
    const sign = CLI_SIGN_IN[p.kind];
    if (!sign) continue;
    if (!onPath(sign.bin, env, platform, exists)) continue;
    if (!sign.files(env, home).some((file) => exists(file))) continue;
    clis.push({ id: p.id, name: p.name, source: "cli" });
  }
  return [...servers, ...clis];
}
