/**
 * `create_agent`: start a persistent chat of another kind (coding agent, Design,
 * Game, Asset, Review) from inside an agent's turn. The child is linked by
 * `parentSessionId` and wakes the caller with its summary when its first turn ends.
 */
import type { AgentSession, CreateAgentArgs, CreateSessionInput, LocusConfig } from "@locus/shared";
import {
  CREATE_AGENT_MAX_DEPTH,
  CREATE_AGENT_MAX_LIVE_CHILDREN,
  DEFAULT_DOCKER_IMAGE,
  createAgentBrief,
  createAgentDepth,
  createAgentTitle,
  effectiveBypassGates,
  isProjectSession,
  parseCreateAgentArgs,
  resolveModelRoute,
  sessionKind,
  sessionRuntime,
} from "@locus/shared";
import { hasUsableKey } from "@locus/providers";
import type { ToolResult } from "@locus/guest-agent";

export type CreateAgentPorts = {
  require: (id: string) => Promise<AgentSession>;
  loadSessions: () => Promise<AgentSession[]>;
  loadConfig: () => Promise<LocusConfig>;
  isWorkerSession: (session: AgentSession) => boolean;
  inSubagent: (sessionId: string) => boolean;
  create: (
    input: CreateSessionInput,
    opts: { waitUntilStarted: false; notifySessionId?: string },
  ) => Promise<AgentSession>;
};

const LIVE_STATUSES = new Set<AgentSession["status"]>(["running", "provisioning"]);

function isLiveChild(row: AgentSession, parentId: string): boolean {
  return row.parentSessionId === parentId && !row.archived && LIVE_STATUSES.has(row.status);
}

/** Pure: the CreateSessionInput for a child of `parent`. Exported for tests. */
export function createAgentInput(
  parent: AgentSession,
  args: CreateAgentArgs,
  route: { providerId: string; model: string },
  ctx: { config: LocusConfig; parentOnWorker: boolean; worktree: boolean },
): CreateSessionInput {
  const parentRuntime = sessionRuntime(parent);
  const host = parentRuntime === "host";
  const runtime = host ? "host" : "docker";
  const coding = args.kind === "agent" || args.kind === "review";
  const base: CreateSessionInput = {
    title: createAgentTitle(args.kind, args.task, args.title),
    os: parent.os,
    templateId: parent.templateId,
    kind: args.kind,
    runtime,
    dockerImage:
      runtime === "docker"
        ? parentRuntime === "docker"
          ? parent.dockerImage
          : DEFAULT_DOCKER_IMAGE
        : undefined,
    providerId: route.providerId,
    model: route.model,
    parentSessionId: parent.id,
    bypassGates: effectiveBypassGates(parent.bypassGates, ctx.config.managedPolicy),
    autonomy: parent.autonomy,
    surface: parent.surface,
    network: parent.network,
    webSearch: parent.webSearch,
    startVm: runtime !== "host",
    prompt: createAgentBrief(parent, args.task),
  };
  if (!coding) return base;
  const onLocalHost = host && !ctx.parentOnWorker;
  return {
    ...base,
    repo: parent.repo,
    repoId: parent.repoId,
    extraRepos: parent.extraRepos,
    extraRepoIds: parent.extraRepoIds,
    // A coding child gets its own branch of the parent's checkout; a review reads it in place.
    ...(onLocalHost && args.kind === "agent" && ctx.worktree ? { worktreeFrom: parent.id } : {}),
    ...(onLocalHost && args.kind === "review" && parent.hostDir ? { hostDir: parent.hostDir } : {}),
  };
}

export async function executeCreateAgentTool(
  ports: CreateAgentPorts,
  sessionId: string,
  rawArgs: Record<string, unknown>,
): Promise<ToolResult> {
  if (ports.inSubagent(sessionId)) {
    return { ok: false, output: "create_agent is not available inside a spawn_agent helper." };
  }
  const parsed = parseCreateAgentArgs(rawArgs);
  if (!parsed.ok) return { ok: false, output: parsed.error };
  const args = parsed.value;
  const parent = await ports.require(sessionId);
  if (isProjectSession(parent) || sessionKind(parent) === "board") {
    return { ok: false, output: "Project coordinators use project_spawn instead of create_agent." };
  }
  const sessions = await ports.loadSessions();
  if (createAgentDepth(parent.id, sessions) >= CREATE_AGENT_MAX_DEPTH) {
    return {
      ok: false,
      output: `create_agent refused: this chat is already ${CREATE_AGENT_MAX_DEPTH} levels below one the operator started. Do the work here or ask the operator.`,
    };
  }
  const live = sessions.filter((row) => isLiveChild(row, parent.id)).length;
  if (live >= CREATE_AGENT_MAX_LIVE_CHILDREN) {
    return {
      ok: false,
      output: `create_agent refused: ${live} agents started from this chat are still running (cap ${CREATE_AGENT_MAX_LIVE_CHILDREN}). Wait for one to finish.`,
    };
  }
  const config = await ports.loadConfig();
  const current = config.providers.find((row) => row.id === parent.providerId);
  if (!current) return { ok: false, output: "This chat's provider is no longer configured." };
  const route = resolveModelRoute(
    config.providers,
    { provider: args.provider, model: args.model },
    { provider: current, model: parent.model },
  );
  if (!route.ok) return { ok: false, output: `create_agent refused: ${route.error}` };
  if (!hasUsableKey(route.provider.apiKey, route.provider.baseUrl, route.provider.kind)) {
    return { ok: false, output: `Provider ${route.provider.name} has no usable key.` };
  }
  const parentOnWorker = ports.isWorkerSession(parent);
  const opts = {
    waitUntilStarted: false as const,
    ...(args.notify ? { notifySessionId: parent.id } : {}),
  };
  const routeIds = { providerId: route.provider.id, model: route.model };
  let note = "";
  let child: AgentSession;
  try {
    child = await ports.create(
      createAgentInput(parent, args, routeIds, { config, parentOnWorker, worktree: true }),
      opts,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const worktreeMiss = args.kind === "agent" && /worktree|git checkout/i.test(message);
    if (!worktreeMiss) return { ok: false, output: `create_agent failed: ${message}` };
    // No git checkout to branch from: start the coding agent in a fresh workspace instead.
    try {
      child = await ports.create(
        createAgentInput(parent, args, routeIds, { config, parentOnWorker, worktree: false }),
        opts,
      );
      note =
        "This chat's folder is not a git checkout, so the new agent has its own empty workspace.";
    } catch (retry) {
      return {
        ok: false,
        output: `create_agent failed: ${retry instanceof Error ? retry.message : String(retry)}`,
      };
    }
  }
  return {
    ok: true,
    output: JSON.stringify({
      agentId: child.id,
      kind: sessionKind(child),
      title: child.title,
      runtime: sessionRuntime(child),
      ...(child.worktree?.branch ? { branch: child.worktree.branch } : {}),
      ...(route.overridden ? { model: `${route.provider.name} · ${route.model}` } : {}),
      async: true,
      notify: args.notify,
      ...(note ? { note } : {}),
      next: args.notify
        ? "It runs on its own. You will be woken with its summary when its first turn ends; do not poll."
        : "It runs on its own. The operator can open it from the sidebar.",
    }),
  };
}
