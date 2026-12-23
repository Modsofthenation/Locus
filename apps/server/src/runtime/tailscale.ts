import type { CommandRunner } from "@locus/hypervisor";

export interface TailscaleStatus {
  installed: boolean;
  running: boolean;
  loggedIn: boolean;
  funnelEnabled: boolean;
  funnelUrl?: string;
  /** Public address of play links, without the token. Unset while they are not public. */
  playUrl?: string;
  error?: string;
}

const HOOKS_PATH = "/api/hooks";
const PLAY_PATH = "/play";

function isUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(`${base}/`);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function hostnameFromStatus(json: unknown): string | undefined {
  const self = asRecord(asRecord(json)?.Self);
  const dns = typeof self?.DNSName === "string" ? self.DNSName.replace(/\.$/, "") : "";
  return dns || undefined;
}

/** Paths a host table serves. Newer Tailscale nests them under Handlers. */
function servedPaths(routes: unknown): string[] {
  const table = asRecord(routes);
  return Object.keys(asRecord(table?.Handlers) ?? table ?? {});
}

/** Whether Tailscale serves anything here that Locus did not put there. */
function servesSomethingElse(json: unknown): boolean {
  return Object.values(asRecord(asRecord(json)?.Web) ?? {}).some((routes) =>
    servedPaths(routes).some((path) => !isUnder(path, HOOKS_PATH) && !isUnder(path, PLAY_PATH)),
  );
}

function publicUrlFromServe(json: unknown, base: string, hostname?: string): string | undefined {
  const web = asRecord(asRecord(json)?.Web);
  if (!web) return undefined;
  for (const [host, routes] of Object.entries(web)) {
    const paths = servedPaths(routes);
    if (!paths.some((path) => isUnder(path, base))) continue;
    if (paths.some((path) => !isUnder(path, HOOKS_PATH) && !isUnder(path, PLAY_PATH))) continue;
    const hostOnly = host.replace(/:\d+$/, "").replace(/\.$/, "") || hostname;
    if (!hostOnly) continue;
    return `https://${hostOnly}${base}`;
  }
  return undefined;
}

async function tailscaleJson(runner: CommandRunner, args: string[]): Promise<unknown> {
  const bin = await runner.which("tailscale");
  if (!bin) throw new Error("Tailscale is not installed");
  const result = await runner.exec(bin, args);
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `tailscale ${args[0]} failed`);
  }
  const text = result.stdout.trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}

export async function readTailscaleStatus(
  runner: CommandRunner,
  _bindPort: number,
): Promise<TailscaleStatus> {
  const bin = await runner.which("tailscale");
  if (!bin) {
    return {
      installed: false,
      running: false,
      loggedIn: false,
      funnelEnabled: false,
      error: "Tailscale is not installed",
    };
  }
  try {
    const status = await tailscaleJson(runner, ["status", "--json"]);
    const backend =
      typeof asRecord(status)?.BackendState === "string"
        ? String(asRecord(status)?.BackendState)
        : "";
    const running = backend === "Running";
    const loggedIn = running && Boolean(hostnameFromStatus(status));
    let funnelUrl: string | undefined;
    let playUrl: string | undefined;
    try {
      const serve = await tailscaleJson(runner, ["serve", "status", "--json"]);
      funnelUrl = publicUrlFromServe(serve, HOOKS_PATH, hostnameFromStatus(status));
      // `serve` alone only reaches the tailnet, which is not what "public" promises.
      const open = Object.values(asRecord(asRecord(serve)?.AllowFunnel) ?? {}).includes(true);
      if (open) playUrl = publicUrlFromServe(serve, PLAY_PATH, hostnameFromStatus(status));
    } catch {
      /* serve may be unset */
    }
    return {
      installed: true,
      running,
      loggedIn,
      funnelEnabled: Boolean(funnelUrl),
      funnelUrl,
      playUrl,
      error: running ? undefined : backend ? `Tailscale is ${backend}` : "Tailscale is not running",
    };
  } catch (err) {
    return {
      installed: true,
      running: false,
      loggedIn: false,
      funnelEnabled: false,
      error: err instanceof Error ? err.message : "Tailscale status failed",
    };
  }
}

export async function setTailscaleFunnel(
  runner: CommandRunner,
  bindPort: number,
  enabled: boolean,
): Promise<TailscaleStatus> {
  const bin = await runner.which("tailscale");
  if (!bin) {
    return {
      installed: false,
      running: false,
      loggedIn: false,
      funnelEnabled: false,
      error: "Tailscale is not installed",
    };
  }
  const port = Number.isInteger(bindPort) && bindPort > 0 && bindPort < 65536 ? bindPort : 7420;
  const target = `http://127.0.0.1:${port}${HOOKS_PATH}`;
  // The reset below clears everything, so public play links are put back afterwards.
  const play = Boolean((await readTailscaleStatus(runner, port)).playUrl);
  if (enabled) {
    await runner.exec(bin, ["funnel", "off"]);
    await runner.exec(bin, ["serve", "reset"]);
    const serve = await runner.exec(bin, [
      "serve",
      "--bg",
      "--https=443",
      `--set-path=${HOOKS_PATH}`,
      target,
    ]);
    if (serve.code !== 0) {
      const fallback = await runner.exec(bin, [
        "funnel",
        "--bg",
        "--https=443",
        `--set-path=${HOOKS_PATH}`,
        target,
      ]);
      if (fallback.code !== 0) {
        return {
          installed: true,
          running: false,
          loggedIn: false,
          funnelEnabled: false,
          error:
            fallback.stderr.trim() || serve.stderr.trim() || "Failed to start Tailscale Funnel",
        };
      }
    } else {
      await runner.exec(bin, ["funnel", "--bg", "--https=443", "on"]);
    }
  } else {
    await runner.exec(bin, ["funnel", "off"]);
    await runner.exec(bin, ["serve", "reset"]);
  }
  if (play) await runner.exec(bin, playFunnelArgs(port));
  return readTailscaleStatus(runner, port);
}

function playFunnelArgs(port: number): string[] {
  return [
    "funnel",
    "--bg",
    "--https=443",
    `--set-path=${PLAY_PATH}`,
    `http://127.0.0.1:${port}${PLAY_PATH}`,
  ];
}

/**
 * Make play links reachable from the internet, or stop. Only /play is exposed. Refused when
 * Tailscale already serves something else here: Funnel works per port, so that would become
 * public too.
 */
export async function setPlayFunnel(
  runner: CommandRunner,
  bindPort: number,
  enabled: boolean,
): Promise<TailscaleStatus> {
  const status = await readTailscaleStatus(runner, bindPort);
  const bin = await runner.which("tailscale");
  if (!bin || !status.loggedIn) return status;
  const port = Number.isInteger(bindPort) && bindPort > 0 && bindPort < 65536 ? bindPort : 7420;
  if (enabled) {
    const serve = await tailscaleJson(runner, ["serve", "status", "--json"]).catch(() => undefined);
    if (!serve) return { ...status, error: "Could not check what Tailscale already serves here" };
    if (servesSomethingElse(serve)) {
      return {
        ...status,
        error:
          "Tailscale already serves something else on this computer, and that would become public too. Turn it off first.",
      };
    }
  }
  const result = await runner.exec(
    bin,
    enabled ? playFunnelArgs(port) : ["funnel", "--https=443", `--set-path=${PLAY_PATH}`, "off"],
  );
  const next = await readTailscaleStatus(runner, bindPort);
  if (result.code !== 0 && Boolean(next.playUrl) !== enabled) {
    return {
      ...next,
      error: result.stderr.trim() || result.stdout.trim() || "Tailscale Funnel did not change",
    };
  }
  return next;
}

export function hooksUrl(baseUrl: string | undefined, automationId: string): string | undefined {
  const base = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return undefined;
  return `${base}/api/hooks/automations/${automationId}`;
}
