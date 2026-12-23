/**
 * Tool execution for a session: gates, the runtime / host / control-plane catalogs, CLI git tools, and settling and publishing each result.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { executeUnityMcp } from "../unity/unityMcp.js";
import { annotateGitToolResult } from "./gitToolFeedback.js";
import { workspacePath } from "../core/guests.js";
import { fillGitForgeArgs } from "./gitForgeArgs.js";
import { executeGodotMcp } from "../godot/godotMcp.js";
import { executeUnrealMcp } from "../unreal/unrealMcp.js";
import { executeBlenderMcp } from "../blender/blenderMcp.js";
import { executeCreateAgentTool } from "./createAgentTool.js";
import type {
  AgentSession,
  ComputerUseToolName,
  LocusConfig,
  TeamEventKind,
  ToolCall,
  VmInstance,
} from "@locus/shared";
import {
  isCanvasSession,
  isGameSession,
  isAssetSession,
  isProjectSession,
  isMutatingBrowserTool,
  isOperatorDrivingBrowser,
  OPERATOR_HAS_BROWSER,
  turnUserPrompt,
  normalizeRepoUrl,
  redactText,
  stripSensitiveListing,
  wrapHostileToolOutput,
  canonicalToolCall,
  sessionRuntime,
  overlayFromTool,
  toolNeedsApproval,
  sessionWebSearch,
  guestToolResultPath,
  shouldOffloadToolResult,
  formatOffloadedResult,
  OFFLOAD_RESULT_CHARS,
  isWorkerLockPath,
  sessionDisplayName,
  shouldWakeGroupChatRequester,
  assignWorkspaceCloneDests,
  sanitizeCloneDirName,
  shortRepoName,
  forgeWebOrigin,
  matchLinkedRepo,
  parseRepoUrl,
  sessionRepoCheckouts,
  matchWorkspaceCheckout,
  isGitPathToolName,
  isCheckoutDirAlias,
  ASSET_RASTER_READ,
  isAssetRasterPath,
  isHostSessionsToolName,
  isDockerSwarmToolName,
  isCodeIntelToolName,
  isCodeRenameToolName,
  codeRenameRefusal,
  renameUnifiedDiff,
  CODE_INTEL_NO_WORKSPACE,
  fileReadPaths,
  resolveSubagentKind,
  parallelSubagentLimit,
  subagentKindIsReadOnly,
  resolveModelRoute,
} from "@locus/shared";
import { hasUsableKey } from "@locus/providers";
import { type ToolRequest, type ToolResult, runSsh, scpGetArgv } from "@locus/guest-agent";
import { configSecretValues, redactTool } from "../core/redact.js";
import { executeEarlyControlPlaneTool, executeLateControlPlaneTool } from "./controlPlaneTools.js";
import { executeGuestCatalogTool } from "./guestCatalogExecute.js";
import { swarmSpeakerFrom } from "./swarmTeamTools.js";
import { riskGatedPolicy } from "./riskGate.js";
import { postBrainIssueBrief } from "../brain/issueBrief.js";
import { recordingDest, writeMockRecording } from "../media/recordings.js";
import { isCliGitTool } from "../integrations/cliGitMcp.js";
import { executeHostSessions } from "./hostSessionsExec.js";
import { runAgentCanvasTool } from "./agentCanvases.js";
import { writeArtifactBytes } from "../media/artifacts.js";
import { indexCacheDir, indexWorkspace } from "../workspace/repoIndex.js";
import { appendPostEditDiagnostics, runCodeIntelTool } from "../workspace/agentCodeIntel.js";
import { grepIndexedWorkspace, grepContextLines } from "../workspace/grepIndex.js";
import { runIsolatedSubagent, subagentTimeoutMs } from "./subagent.js";
import { gateToolRequest } from "./toolGates.js";
import { ComputerControlChanged } from "./computerControl.js";
import { formatVerifyGateFailure, isBlockingVerifyFailure } from "../core/hooks.js";
import {
  applyScratchpad,
  applySubscribe,
  applyUnsubscribe,
  applyTaskList,
  isSubscribeToolName,
  sessionOffersBrain,
  isBrainToolName,
  lastAssistantText,
  harnessGateBypassed,
  isPublishTool,
  parseTestGateAnswer,
  type TestGateChoice,
  type RepoCheckout,
  effectiveBypassGates,
} from "@locus/shared";
import { offlineProjectTool } from "../projects/offlineProject.js";
import { asService, now, type SessionInternals } from "./sessionInternals.js";

export async function offloadToolOutput(
  svc: SessionInternals,
  session: AgentSession,
  callId: string,
  output: string,
): Promise<string> {
  if (!shouldOffloadToolResult(output)) return output;
  const root = svc.workspaceRoot(session);
  if (!root) {
    return `${output.slice(0, OFFLOAD_RESULT_CHARS)}\n\n[truncated: ${output.length} chars; no workspace to offload. Narrow the query; do not re-fetch with exec or curl.]`;
  }
  const guestPath = guestToolResultPath(callId);
  const rel = guestPath.replace(/^\/workspace\//, "");
  await mkdir(join(root, dirname(rel)), { recursive: true });
  await writeFile(join(root, rel), output, "utf8");
  return formatOffloadedResult(guestPath, output);
}

export async function executeRuntimeTool(
  svc: SessionInternals,
  sessionId: string,
  req: { name: string; args: Record<string, unknown> },
  opts?: { toolCallId?: string },
): Promise<ToolResult> {
  if (isHostSessionsToolName(req.name)) {
    const session = await svc.require(sessionId);
    return executeHostSessions(session, req.args, {
      loadSessions: () => svc.store.loadSessions(),
      workspaceRoot: (row) => svc.workspaceRoot(row),
    });
  }
  if (isDockerSwarmToolName(req.name)) {
    return svc.dockerInventory.executeSwarmTool(req.args);
  }
  if (req.name === "scratchpad") {
    let output = "";
    await svc.store.mutateSession(sessionId, (current) => {
      const next = applyScratchpad(current.scratchpad, req.args);
      current.scratchpad = next.text.trim() ? next.text : undefined;
      output = next.output;
    });
    return { ok: true, output };
  }
  if (req.name === "remember") {
    return svc.executeRemember(sessionId, req.args);
  }
  if (isBrainToolName(req.name)) {
    return svc.executeBrainTool(sessionId, req);
  }
  if (isSubscribeToolName(req.name)) {
    let output = "";
    const updated = await svc.store.mutateSession(sessionId, (current) => {
      if (req.name === "unsubscribe") {
        const next = applyUnsubscribe(current.subscriptions, req.args);
        current.subscriptions = next.subscriptions.length ? next.subscriptions : undefined;
        output = next.output;
        return;
      }
      const next = applySubscribe(current.subscriptions, req.args, {
        id: `s${randomUUID().replace(/-/g, "").slice(0, 10)}`,
        createdAt: now(),
        now: new Date(),
        sessionPull: current.pull,
        sessionRepoUrl: current.repo?.url,
      });
      current.subscriptions = next.subscriptions.length ? next.subscriptions : undefined;
      output = next.output;
    });
    if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
    return { ok: true, output };
  }
  if (req.name === "task_list") {
    let output = "";
    await svc.store.mutateSession(sessionId, (current) => {
      const next = applyTaskList(current.taskList, req.args);
      current.taskList = next.tasks.length ? next.tasks : undefined;
      output = next.output;
    });
    return { ok: true, output };
  }
  if (isCodeIntelToolName(req.name)) {
    return svc.executeCodeIntelTool(sessionId, req);
  }
  if (req.name === "repo_map") {
    const session = await svc.require(sessionId);
    const root = svc.workspaceRoot(session);
    if (!root) {
      return {
        ok: true,
        output:
          "No host workspace to index. Use glob and grep in the guest instead of stuffing files into context.",
      };
    }
    const query = typeof req.args.query === "string" ? req.args.query : undefined;
    const path = typeof req.args.path === "string" ? req.args.path : undefined;
    const text = await indexWorkspace(root, {
      query,
      path,
      cacheDir: indexCacheDir(svc.store.dataDir, session.id),
    });
    svc.repoMapCache.set(sessionId, { text, at: Date.now(), query: query ?? "" });
    return { ok: true, output: text };
  }
  if (req.name === "create_agent") {
    return executeCreateAgentTool(
      {
        require: (id) => svc.require(id),
        loadSessions: () => svc.store.loadSessions(),
        loadConfig: () => svc.store.loadConfig(),
        isWorkerSession: (session) => svc.isWorkerSession(session),
        inSubagent: (id) => svc.inSubagent.has(id),
        create: (input, createOpts) => svc.create(input, createOpts),
      },
      sessionId,
      req.args,
    );
  }
  if (req.name === "spawn_agent") {
    const session = await svc.require(sessionId);
    const config = await svc.store.loadConfig();
    const max = config.advanced.maxSubagentsPerTurn ?? 2;
    if ((svc.turnSubagents.get(sessionId) ?? 0) >= max) {
      return { ok: false, output: `Sub-agent cap ${max} reached.` };
    }
    const task = typeof req.args.task === "string" ? req.args.task.trim() : "";
    const focus = typeof req.args.focus === "string" ? req.args.focus : undefined;
    if (!task) return { ok: false, output: "task is required" };
    const kind = resolveSubagentKind({
      toolKind: req.args.kind,
      prompt: turnUserPrompt(session.messages),
      sessionDefault: session.defaultSubagent,
    });
    const turnMaxMs = session.maxMs ?? config.advanced.maxMsPerTurn;
    const noTimeLeft = () => {
      const left = svc.remainingTurnMs(sessionId, turnMaxMs);
      return left != null && left <= 0;
    };
    if (noTimeLeft()) {
      return { ok: false, output: "spawn_agent refused: no time remaining in this turn." };
    }
    const sessionProvider = config.providers.find((row) => row.id === session.providerId);
    if (
      !sessionProvider ||
      !hasUsableKey(sessionProvider.apiKey, sessionProvider.baseUrl, sessionProvider.kind)
    ) {
      return { ok: false, output: "A provider key is required to spawn a child agent." };
    }
    const route = resolveModelRoute(
      config.providers,
      {
        provider: typeof req.args.provider === "string" ? req.args.provider : undefined,
        model: typeof req.args.model === "string" ? req.args.model : undefined,
      },
      { provider: sessionProvider, model: session.model },
    );
    if (!route.ok) return { ok: false, output: `spawn_agent refused: ${route.error}` };
    const { provider, model } = route;
    const routeLabel = route.overridden ? `${provider.name} · ${model}` : undefined;
    // Reserve this helper's place under the per-turn cap with no await between the check and the
    // write, so sibling calls running in the same batch cannot both take the last place.
    const used = svc.turnSubagents.get(sessionId) ?? 0;
    if (used >= max) {
      return { ok: false, output: `Sub-agent cap ${max} reached.` };
    }
    svc.turnSubagents.set(sessionId, used + 1);
    // Only completed helpers count toward the cap, as before: give the place back on failure.
    let placeReleased = false;
    const releaseTurnPlace = () => {
      if (placeReleased) return;
      placeReleased = true;
      const n = svc.turnSubagents.get(sessionId);
      if (n != null) svc.turnSubagents.set(sessionId, Math.max(0, n - 1));
    };
    const signal = svc.aborts.get(sessionId)?.signal;
    const slot = {
      limit: parallelSubagentLimit(config.advanced.maxParallelSubagents),
      // An implement helper writes the workspace, so it runs alone.
      exclusive: !subagentKindIsReadOnly(kind),
      signal,
    };
    const liveId = randomUUID();
    const waits = svc.inSubagent.wouldWait(sessionId, slot);
    let releaseSlot: (() => void) | undefined;
    try {
      await svc.patchSubagent(sessionId, {
        id: liveId,
        task,
        status: "running",
        lastLine: waits ? "Waiting for another sub-agent to finish" : task,
        kind,
        model: routeLabel,
        toolCallId: opts?.toolCallId,
      });
      releaseSlot = await svc.inSubagent.acquire(sessionId, slot);
      if (!releaseSlot) {
        releaseTurnPlace();
        await svc.patchSubagent(sessionId, {
          id: liveId,
          task,
          status: "error",
          lastLine: "Subagent was cancelled.",
        });
        return { ok: false, output: "Subagent was cancelled." };
      }
      // Waiting for a slot can use up the turn's time; measure what is left once it starts.
      const remaining = svc.remainingTurnMs(sessionId, turnMaxMs);
      if (remaining != null && remaining <= 0) {
        releaseTurnPlace();
        await svc.patchSubagent(sessionId, {
          id: liveId,
          task,
          status: "error",
          lastLine: "No time remaining in this turn.",
        });
        return { ok: false, output: "spawn_agent refused: no time remaining in this turn." };
      }
      if (waits) {
        await svc.patchSubagent(sessionId, { id: liveId, task, status: "running", lastLine: task });
      }
      await svc.traces.write({
        t: now(),
        kind: "subagent.start",
        sessionId,
        name: "spawn_agent",
        detail: routeLabel ? `${task} [${routeLabel}]` : task,
      });
      const summary = await runIsolatedSubagent(task, focus, {
        kind,
        chatEngine: (complete) => svc.chatEngine(complete),
        complete: {
          provider,
          model,
          system: "",
          messages: [],
          guestOs: session.os,
          runtime: sessionRuntime(session),
          allowedTools: session.allowedTools,
          signal,
        },
        executeTool: async (name, args) => {
          // Helpers run under the parent's session, so the session-level state cannot tell a
          // helper's call from the parent's: refuse agent spawning here, whatever the tool set.
          if (name === "spawn_agent" || name === "create_agent") {
            return { ok: false, output: "Nested sub-agents are not allowed." };
          }
          return svc.executeTool(sessionId, { name: name as ComputerUseToolName, args });
        },
        webSearch: sessionWebSearch(session),
        signal,
        timeoutMs: subagentTimeoutMs(kind, remaining ?? undefined),
        onUsage: (ev) => {
          void svc.patchSubagent(sessionId, {
            id: liveId,
            task,
            status: "running",
            inputTokens: ev.inputTokens,
            outputTokens: ev.outputTokens,
          });
          return svc.applyUsage(
            sessionId,
            undefined,
            ev,
            route.overridden ? { providerId: provider.id, model } : undefined,
          );
        },
        onEvent: (kind, detail) =>
          svc.patchSubagent(sessionId, {
            id: liveId,
            task,
            status: kind === "end" ? "done" : "running",
            lastLine: detail,
            toolCallId: opts?.toolCallId,
          }),
        onTranscript: (messages) =>
          svc.patchSubagent(sessionId, {
            id: liveId,
            task,
            status: "running",
            messages,
            toolCallId: opts?.toolCallId,
          }),
      });
      await svc.patchSubagent(sessionId, {
        id: liveId,
        task,
        status: "done",
        lastLine: summary,
      });
      await svc.traces.write({ t: now(), kind: "subagent.end", sessionId, detail: summary });
      return { ok: true, output: summary };
    } catch (err) {
      releaseTurnPlace();
      const message = err instanceof Error ? err.message : "sub-agent failed";
      await svc.patchSubagent(sessionId, {
        id: liveId,
        task,
        status: "error",
        lastLine: message,
      });
      await svc.traces.write({
        t: now(),
        kind: "error",
        sessionId,
        name: "spawn_agent",
        detail: message,
      });
      return { ok: false, output: message };
    } finally {
      releaseSlot?.();
    }
  }
  return { ok: false, output: `Unknown runtime tool: ${req.name}` };
}

export async function executeBrainTool(
  svc: SessionInternals,
  sessionId: string,
  req: { name: string; args: Record<string, unknown> },
): Promise<ToolResult> {
  if (!svc.brain) return { ok: false, output: "Brain is not available." };
  const session = await svc.require(sessionId);
  if (!sessionOffersBrain(session)) {
    return { ok: false, output: "Brain tools are not available in this session." };
  }
  const scope = await svc.brainScope(session);
  if (req.name === "orient") {
    const asked = typeof req.args.repo === "string" ? req.args.repo.trim() : "";
    return { ok: true, output: await svc.brain.orient(asked || scope) };
  }
  if (req.name === "find_entity") {
    return { ok: true, output: await svc.brain.find(req.args) };
  }
  if (req.name === "get_entity") {
    const id = typeof req.args.id === "string" ? req.args.id : "";
    if (!id.trim()) return { ok: false, output: "id is required" };
    return { ok: true, output: await svc.brain.entity(id) };
  }
  if (req.name === "search_knowledge") {
    const q =
      typeof req.args.q === "string"
        ? req.args.q
        : typeof req.args.query === "string"
          ? req.args.query
          : "";
    return { ok: true, output: await svc.brain.search(q, scope) };
  }
  if (req.name === "correct_graph") {
    const reason = typeof req.args.reason === "string" ? req.args.reason : "";
    const nodeId = typeof req.args.nodeId === "string" ? req.args.nodeId : undefined;
    const memoryId = typeof req.args.memoryId === "string" ? req.args.memoryId : undefined;
    const claim = typeof req.args.claim === "string" ? req.args.claim : undefined;
    return svc.brain.correct({
      nodeId,
      memoryId,
      reason,
      claim,
      actor: `session:${sessionId}`,
    });
  }
  if (req.name === "brain_brief") {
    const prepared = await svc.prepareBrainBrief(sessionId, req.args);
    if (!prepared.ok) return prepared;
    const config = await svc.store.loadConfig();
    const posted = await postBrainIssueBrief(
      svc.integrations,
      {
        ok: true,
        issue: String(prepared.args.issue ?? ""),
        target: prepared.args.target === "linear" ? "linear" : "jira",
        title: typeof prepared.args.title === "string" ? prepared.args.title : undefined,
        body: String(prepared.args.body ?? ""),
      },
      config.integrations,
    );
    return posted;
  }
  return { ok: false, output: `Unknown brain tool ${req.name}.` };
}

/** code_* language-server tools; code_rename then settles like apply_patch (undo, index, lint, hooks). */
export async function executeCodeIntelTool(
  svc: SessionInternals,
  sessionId: string,
  req: { name: string; args: Record<string, unknown> },
): Promise<ToolResult> {
  const session = await svc.require(sessionId);
  const root = svc.workspaceRoot(session);
  if (!root) return { ok: false, output: CODE_INTEL_NO_WORKSPACE };
  const rename = isCodeRenameToolName(req.name);
  if (rename) {
    const refused = codeRenameRefusal({
      runtime: sessionRuntime(session),
      worker: svc.isWorkerSession(session),
      kind: session.kind,
      allowedTools: session.allowedTools,
    });
    if (refused) return { ok: false, output: refused };
  }
  const result = await runCodeIntelTool(req.name, req.args ?? {}, {
    root,
    indexCacheDir: indexCacheDir(svc.store.dataDir, session.id),
  });
  const edited = result.edited ?? [];
  if (!rename || !result.ok || !edited.length) return { ok: result.ok, output: result.output };
  await svc.store.mutateSession(sessionId, (current) => {
    current.fileUndo = [
      ...(current.fileUndo ?? []),
      ...edited.map((file) => ({ path: file.path, previous: file.before.slice(0, 200_000) })),
    ].slice(-8);
  });
  svc.hub.broadcast({
    type: "workspace.changed",
    sessionId,
    paths: edited.map((file) => file.path),
    agent: true,
  });
  return svc.settleExecutedTool(
    session,
    { name: "apply_patch", args: { patch: renameUnifiedDiff(edited) } },
    { ok: true, output: result.output },
  );
}

async function newCloneDest(svc: SessionInternals, session: AgentSession, clone: RepoCheckout) {
  const existing = sessionRepoCheckouts(session);
  const root = workspacePath(session.os, sessionRuntime(session)).replace(/\\/g, "/");
  if (existing.length) return assignWorkspaceCloneDests([...existing, clone], root).at(-1)?.dest;

  // A host folder may already contain work even without a session repo.
  const runtime = sessionRuntime(session);
  if (svc.isWorkerSession(session) || (runtime !== "host" && runtime !== "docker")) return;
  const local = svc.workspaceRoot(session);
  if (local && (await readdir(local).catch(() => [])).length) {
    return `${root}/${sanitizeCloneDirName(shortRepoName(clone.url))}`;
  }
}

export async function injectForgeGitArgs(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
): Promise<ToolRequest> {
  if (
    req.name !== "git_push" &&
    req.name !== "git_pr" &&
    req.name !== "git_clone" &&
    req.name !== "git_fetch" &&
    !isGitPathToolName(req.name)
  ) {
    return req;
  }
  const checkout = matchWorkspaceCheckout(session, {
    path: typeof req.args.path === "string" ? req.args.path : undefined,
    url: typeof req.args.url === "string" ? req.args.url : undefined,
    dest: typeof req.args.dest === "string" ? req.args.dest : undefined,
  });
  // A new binding must not inherit the primary checkout's account, dest or pull number.
  if (req.name === "git_clone" && typeof req.args.url === "string") {
    const clone = parseRepoUrl(req.args.url);
    if (clone && (!checkout || normalizeRepoUrl(checkout.url) !== normalizeRepoUrl(clone.url))) {
      const linked = matchLinkedRepo(await svc.store.loadRepos(), clone.url);
      const target = linked?.checkout ?? clone;
      const config = await svc.store.loadConfig();
      const forge = await svc.sessionForgeFresh(config, session, target);
      const account =
        forge && clone.url.startsWith(forgeWebOrigin(forge.kind, forge.apiBaseUrl) + "/")
          ? forge
          : undefined;
      const args = fillGitForgeArgs(
        req.name,
        { ...req.args, url: clone.url, fresh: true },
        target,
        account,
      );
      if (!args.dest) args.dest = await newCloneDest(svc, session, clone);
      return { ...req, args };
    }
  }
  // A host folder that already holds a clone has no attached repo. Resolve the forge from
  // that clone's origin (as git_pr does), so fetch/push get the right account and username
  // instead of the first saved token.
  const origin =
    !checkout && !session.repo && (req.name === "git_push" || req.name === "git_fetch")
      ? await svc.originCheckout(session)
      : undefined;
  const target = checkout ?? origin;
  const config = await svc.store.loadConfig();
  const forge = await svc.sessionForgeFresh(config, session, target);
  const next = fillGitForgeArgs(req.name, req.args, target, forge);
  if (isGitPathToolName(req.name) && !next.path && checkout?.dest) next.path = checkout.dest;
  if (
    checkout?.dest &&
    typeof next.path === "string" &&
    isCheckoutDirAlias(next.path, checkout.dest)
  ) {
    next.path = checkout.dest;
  }
  if (
    (req.name === "git_clone" || req.name === "git_fetch") &&
    session.pull?.number &&
    next.pull == null &&
    next.pull_number == null &&
    (!checkout || checkout.url === session.repo?.url)
  ) {
    next.pull = session.pull.number;
  }
  if (req.name === "git_clone" && checkout?.dest && !next.dest) {
    const url = typeof next.url === "string" ? next.url : "";
    if (url && normalizeRepoUrl(url) === normalizeRepoUrl(checkout.url)) {
      next.dest = checkout.dest;
    }
  }
  return { ...req, args: next };
}

export function broadcastToolOverlay(
  svc: SessionInternals,
  sessionId: string,
  req: ToolRequest,
): void {
  const overlay = overlayFromTool(sessionId, req.name, req.args);
  if (overlay) svc.hub.broadcast({ type: "tool.overlay", ...overlay });
}

export async function snapshotFileUndo(
  svc: SessionInternals,
  session: AgentSession,
  guest: { execute: (req: ToolRequest) => Promise<ToolResult> },
  req: ToolRequest,
  opts?: { ignoreAllowlist?: boolean },
): Promise<void> {
  if (req.name !== "file_write" || typeof req.args.path !== "string" || opts?.ignoreAllowlist) {
    return;
  }
  try {
    const prior = await guest.execute({ name: "file_read", args: { path: req.args.path } });
    if (prior.ok) {
      await svc.store.mutateSession(session.id, (current) => {
        current.fileUndo = [
          ...(current.fileUndo ?? []),
          { path: req.args.path as string, previous: prior.output.slice(0, 200_000) },
        ].slice(-8);
      });
    }
  } catch {
    /* undo log is optional */
  }
}

/** After the last explored direction lands, rank all three so the agent copies the strongest. */
async function rankGameVariants(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  result: ToolResult,
): Promise<ToolResult> {
  if (!result.ok || req.name !== "file_write" || !isGameSession(session)) return result;
  const path = typeof req.args.path === "string" ? req.args.path : "";
  if (!/\.locus-variants\/direction-\d\.html$/.test(path)) return result;
  const note = await svc.gameVariantRankNote(session);
  if (!note) return result;
  return { ...result, output: result.output ? `${result.output}\n\n${note}` : note };
}

export async function settleExecutedTool(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  result: ToolResult,
  opts?: { ignoreAllowlist?: boolean },
): Promise<ToolResult> {
  result = annotateGitToolResult(req.name, result);
  const linted = await svc.appendLintFeedback(session, req, result, opts);
  const hooked = opts?.ignoreAllowlist
    ? linted
    : await appendPostEditDiagnostics(linted, {
        name: req.name,
        args: req.args,
        root: svc.workspaceRoot(session),
        key: session.id,
        enabled: (await svc.store.loadConfig()).advanced.postEditDiagnostics !== false,
        live:
          !svc.isWorkerSession(session) &&
          !isCanvasSession(session) &&
          (sessionRuntime(session) === "host" || sessionRuntime(session) === "docker"),
      });
  const adhered = await rankGameVariants(
    svc,
    session,
    req,
    await svc.appendDesignAdherence(session, req, hooked, opts),
  );
  if (adhered.ok) await svc.syncWorkspaceIndex(session, req);
  if (adhered.ok && (req.name === "file_write" || req.name === "apply_patch")) {
    await svc.design.publish(session);
    if (isAssetSession(session)) {
      void svc.design.buildAssetPack(session.id).catch(() => undefined);
    }
  }
  if (adhered.ok && (req.name === "git_clone" || req.name === "git_fetch")) {
    await svc.syncChatAttachments(session.id);
  }
  if (adhered.ok && req.name === "git_clone") {
    await svc.attachRepoAfterClone(session.id, req);
    const next = await svc.get(session.id);
    const root = next ? svc.workspaceRoot(next) : undefined;
    if (root && svc.brain && (await svc.brain.shouldAutoIndex())) {
      void svc.brain
        .indexPath(root, { repo: next?.repo?.url, actor: "indexer:clone" })
        .catch(() => undefined);
    }
  }
  if (adhered.ok && req.name === "git_branch") {
    const name = typeof req.args.name === "string" ? req.args.name : "";
    await svc.noteGitHead(session.id, name);
  }
  if (adhered.ok && req.name === "start_process") {
    await svc.rememberBackgroundProcess(session.id, req, adhered);
  }
  return adhered;
}

export async function publishToolResult(
  svc: SessionInternals,
  sessionId: string,
  req: ToolRequest,
  result: ToolResult,
): Promise<ToolResult> {
  const redacted = redactTool(req.name, req.args, result.output);
  const output = wrapHostileToolOutput(
    req.name,
    redactText(
      stripSensitiveListing(req.name, redacted.output),
      configSecretValues(await svc.store.loadConfig()),
    ),
  );
  svc.hub.broadcast({
    type: "tool.updated",
    sessionId,
    toolCall: {
      id: randomUUID(),
      name: redacted.name as import("@locus/shared").ComputerUseToolName,
      arguments: redacted.args,
      result: output,
      error: result.ok ? undefined : output,
      startedAt: now(),
      finishedAt: now(),
    },
  });
  return { ...result, output };
}

export async function tryIndexedGrep(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  config: LocusConfig,
  fenceHostile: (name: string, output: string) => string,
): Promise<ToolResult | undefined> {
  if (config.advanced.workspaceGrepIndex === false) return undefined;
  if (svc.isWorkerSession(session)) return undefined;
  const runtime = sessionRuntime(session);
  if (runtime !== "docker" && runtime !== "host") return undefined;
  const root = svc.workspaceRoot(session);
  if (!root) return undefined;
  const pattern = typeof req.args.pattern === "string" ? req.args.pattern : "";
  if (!pattern.trim()) return undefined;
  const glob = typeof req.args.glob === "string" ? req.args.glob : undefined;
  const path = typeof req.args.path === "string" ? req.args.path : undefined;
  const result = await grepIndexedWorkspace({
    root,
    pattern,
    path,
    glob,
    context: grepContextLines(req.args),
    regex: true,
    cacheDir: indexCacheDir(svc.store.dataDir, session.id),
  });
  if (!result) return undefined;
  return { ok: true, output: fenceHostile("grep", result.output) };
}

export async function executeHostTool(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  opts?: { ignoreAllowlist?: boolean; onOutput?: (chunk: string) => void },
): Promise<ToolResult> {
  req = await svc.injectForgeGitArgs(session, req);
  const guest = svc.hostGuest(session);
  svc.broadcastToolOverlay(session.id, req);
  await svc.snapshotFileUndo(session, guest, req, opts);
  const result = await guest.execute(req, svc.aborts.get(session.id)?.signal, opts?.onOutput);
  const hooked = await svc.settleExecutedTool(session, req, result, opts);
  return await svc.publishToolResult(session.id, req, hooked);
}

export async function executeCliGitTool(
  svc: SessionInternals,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
  /** The MCP HTTP request; when the CLI hangs up, its pending approval is cancelled. */
  requestSignal?: AbortSignal,
): Promise<ToolResult> {
  const signal = svc.cliGitTurns.get(sessionId);
  if (!isCliGitTool(name) || !signal || signal.aborted) {
    return {
      ok: false,
      output: "Locus Git tools require an active CLI coding turn on this host.",
    };
  }
  const session = await svc.require(sessionId);
  const config = await svc.store.loadConfig();
  const policy = await riskGatedPolicy(svc.store, session, config, svc.policyFor(session, config));
  if ((name === "git_push" || name === "git_pr") && typeof args.branch !== "string") {
    const branch = await svc.resolveGitHeadBranch(session, args);
    if (branch) args = { ...args, branch };
  }
  const gate = gateToolRequest(name, args, {
    policy,
    allowedTools: session.allowedTools,
    branchLock: session.branchLock === true,
    repoRef: session.repo?.ref,
    gitBranch: session.gitBranch,
    bypassGates: effectiveBypassGates(session.bypassGates, config.managedPolicy),
  });
  const blocked = await svc.applyToolGate(sessionId, name, gate);
  if (blocked) return blocked;
  let approvalCallId: string | undefined;
  let testGate: TestGateChoice | undefined;
  const finish = async (result: ToolResult): Promise<ToolResult> => {
    result = { ...result, output: redactText(result.output, configSecretValues(config)) };
    if (approvalCallId) {
      const updated = await svc.store.mutateSession(sessionId, (current) => {
        const call = current.messages
          .flatMap((m) => m.toolCalls ?? [])
          .find((t) => t.id === approvalCallId);
        if (call) {
          call.finishedAt = now();
          call.result = result.output;
          if (!result.ok) call.error = result.output;
          if (call.approval === "needed") call.approval = "denied";
        }
      });
      if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
    }
    return result;
  };
  if (toolNeedsApproval(name, policy, args)) {
    const call: ToolCall = {
      id: randomUUID(),
      name,
      arguments: args,
      approval: "needed",
      startedAt: now(),
    };
    const pending = svc.awaitApproval(
      sessionId,
      call.id,
      requestSignal ? AbortSignal.any([signal, requestSignal]) : signal,
    );
    approvalCallId = call.id;
    await svc.appendMessage(sessionId, {
      id: randomUUID(),
      role: "assistant",
      content: "",
      toolCalls: [call],
      createdAt: now(),
    });
    const { decision, answer } = await pending;
    if (decision !== "approved") return finish({ ok: false, output: `Git operation ${decision}.` });
    if (isPublishTool(name)) testGate = parseTestGateAnswer(answer) ?? "run";
  }
  if (requestSignal?.aborted) {
    return finish({ ok: false, output: "The Git tool caller disconnected." });
  }
  if (signal.aborted || svc.cliGitTurns.get(sessionId) !== signal) {
    return finish({ ok: false, output: "CLI turn has ended." });
  }
  try {
    return await finish(
      testGate
        ? await svc.executeTool(sessionId, { name, args }, { testGate })
        : await svc.executeTool(sessionId, { name, args }),
    );
  } catch (err) {
    return finish({ ok: false, output: err instanceof Error ? err.message : "Git tool failed" });
  }
}

/**
 * Ask the operator to approve one Blender script for a CLI agent. The card shows the text that
 * will run; `finish` records how the run went on that same card.
 */
export async function approveBlenderScript(
  svc: SessionInternals,
  sessionId: string,
  input: { file: string; script: string; source: string },
  requestSignal?: AbortSignal,
): Promise<{ approved: boolean; reason: string; finish: (result: ToolResult) => Promise<void> }> {
  const signal = svc.cliGitTurns.get(sessionId);
  if (!signal || signal.aborted) {
    return {
      approved: false,
      reason: "A Blender script needs an active agent turn so the operator can approve it.",
      finish: async () => undefined,
    };
  }
  const call: ToolCall = {
    id: randomUUID(),
    name: "blender_editor",
    arguments: { action: "script", file: input.file, script: input.script },
    approval: "needed",
    result: input.source,
    startedAt: now(),
  };
  const finish = async (result: ToolResult) => {
    const updated = await svc.store.mutateSession(sessionId, (current) => {
      const saved = current.messages
        .flatMap((m) => m.toolCalls ?? [])
        .find((t) => t.id === call.id);
      if (!saved) return;
      saved.finishedAt = now();
      saved.result = result.output;
      if (!result.ok) saved.error = result.output;
      if (saved.approval === "needed") saved.approval = "denied";
    });
    if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
  };
  const pending = svc.awaitApproval(
    sessionId,
    call.id,
    requestSignal ? AbortSignal.any([signal, requestSignal]) : signal,
  );
  await svc.appendMessage(sessionId, {
    id: randomUUID(),
    role: "assistant",
    content: "",
    toolCalls: [call],
    createdAt: now(),
  });
  const { decision, answer } = await pending;
  const reason = answer?.trim() ? `Script ${decision}: ${answer.trim()}` : `Script ${decision}.`;
  return { approved: decision === "approved", reason, finish };
}

/**
 * When a peer turn ends (or needs_you mid-turn), notify the requester without
 * holding their tool/HTTP call open. Clears the handoff so we notify once.
 */
export async function deliverPeerHandoff(
  svc: SessionInternals,
  peerId: string,
  peer: AgentSession,
  opts: { kind: TeamEventKind; detail?: string },
): Promise<void> {
  const handoff = svc.peerHandoffs.get(peerId);
  if (!handoff) return;
  svc.peerHandoffs.delete(peerId);
  const requester = await svc.get(handoff.requesterId);
  if (!requester || handoff.requesterId === peerId) return;

  const summaryRaw =
    opts.detail?.trim() ||
    lastAssistantText(peer.messages) ||
    peer.needsHuman?.trim() ||
    "(no summary yet)";
  const summary = summaryRaw.length > 1500 ? `${summaryRaw.slice(0, 1499)}…` : summaryRaw;
  const name = sessionDisplayName(peer);
  const content = `${name}: ${summary}`;
  const speaker = swarmSpeakerFrom(peer);

  if (opts.kind === "needs_you" && peer.projectId) {
    await svc.projects?.relayMemberNeedsHuman(peerId, summary).catch(() => undefined);
  }

  let threadId = handoff.requesterId;
  const requesterProject =
    requester.projectId && svc.projects ? await svc.projects.get(requester.projectId) : undefined;
  const requesterOwnsGroup =
    requesterProject?.groupChat && requesterProject.coordinatorSessionId === requester.id;
  if (!requesterOwnsGroup && peer.projectId && svc.projects) {
    const project = await svc.projects.get(peer.projectId);
    if (project?.coordinatorSessionId && project.coordinatorSessionId !== peerId) {
      threadId = project.coordinatorSessionId;
    }
  }
  if (svc.projects) {
    await svc.projects
      .appendTeamEvent(threadId, {
        content,
        speaker,
        teamEvent: opts.kind,
      })
      .catch(() => undefined);
  } else {
    await svc
      .appendMessage(handoff.requesterId, {
        id: randomUUID(),
        role: "assistant",
        content,
        speaker,
        teamEvent: opts.kind,
        createdAt: now(),
      })
      .catch(() => undefined);
  }

  if (!shouldWakeGroupChatRequester(opts.kind, handoff.wakeRequester !== false)) return;

  const wake = `Peer update from ${name} (${opts.kind}):\n${summary}\n\nReport this to the user if helpful. You can dispatch more work with team_message.`;
  const live = await svc.get(handoff.requesterId);
  if (!live) return;
  if (live.status === "running" || svc.aborts.has(handoff.requesterId)) {
    await svc.enqueuePrompt(handoff.requesterId, wake).catch(() => undefined);
    return;
  }
  void svc.sendChat(handoff.requesterId, wake).catch(() => undefined);
}

export async function executeAgentCanvasTool(
  svc: SessionInternals,
  session: AgentSession,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return runAgentCanvasTool(svc.agentCanvases, session, name, args, async (canvases) => {
    const updated = await svc.store.mutateSession(session.id, (current) => {
      current.agentCanvases = canvases;
    });
    if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
  });
}

export async function executeTool(
  svc: SessionInternals,
  sessionId: string,
  req: ToolRequest,
  opts?: {
    ignoreAllowlist?: boolean;
    fence?: boolean;
    onOutput?: (chunk: string) => void;
    toolCallId?: string;
    /**
     * git_push / git_pr: the operator's test-gate choice from the approval card.
     * Set (to `run` for a plain Approve) whenever an operator just approved the
     * publish, so the gate does not ask again; unset when no card was shown.
     */
    testGate?: TestGateChoice;
    approvedScript?: string;
  },
): Promise<ToolResult> {
  const canonical = canonicalToolCall(req.name, req.args ?? {});
  req = { name: canonical.name as ToolRequest["name"], args: canonical.arguments };
  const computer =
    isMutatingBrowserTool(req.name, req.args) ||
    req.name === "desktop_action" ||
    [
      "browser_snapshot",
      "browser_tabs",
      "screenshot",
      "a11y_tree",
      "uia_tree",
      "browser_wait",
    ].includes(req.name);
  let result: ToolResult;
  let failures = 0;
  try {
    if (
      (isMutatingBrowserTool(req.name, req.args) || req.name === "desktop_action") &&
      svc.computerControl.stalled(sessionId)
    ) {
      return {
        ok: false,
        category: "computer-stalled",
        retryable: false,
        output:
          "Computer actions are paused after repeated failures. Request human takeover and handback before retrying.",
      };
    }
    result = computer
      ? await svc.computerControl.run(sessionId, async () => {
          if (isMutatingBrowserTool(req.name, req.args) || req.name === "desktop_action") {
            const current = await svc.require(sessionId);
            if (isOperatorDrivingBrowser(current))
              return { ok: false, output: OPERATOR_HAS_BROWSER };
            if (current.control === "human")
              return { ok: false, output: "Operator has the guest. Wait for handback." };
            if (svc.computerControl.stalled(sessionId))
              return {
                ok: false,
                category: "computer-stalled",
                output: "Request human takeover after repeated computer failures.",
              };
            if (svc.computerControl.needsObservation(sessionId))
              return {
                ok: false,
                output:
                  "Control changed. Take a fresh screenshot or accessibility snapshot before acting.",
              };
          }
          const executed = await svc.executeToolRaw(sessionId, req, opts);
          if (isMutatingBrowserTool(req.name, req.args) || req.name === "desktop_action")
            failures = svc.computerControl.failed(sessionId, executed.ok);
          if (
            executed.ok &&
            ["screenshot", "browser_snapshot", "a11y_tree", "uia_tree"].includes(req.name)
          )
            svc.computerControl.observed(sessionId);
          return executed;
        })
      : await svc.executeToolRaw(sessionId, req, opts);
  } catch (error) {
    if (!(error instanceof ComputerControlChanged)) throw error;
    result = {
      ok: false,
      output: error instanceof Error ? error.message : "Computer action failed",
    };
  }
  if (
    (isMutatingBrowserTool(req.name, req.args) || req.name === "desktop_action") &&
    !/Operator has|Control changed|control changed/.test(result.output)
  ) {
    if (failures === 2)
      result.output +=
        "\nRecovery: take a fresh snapshot/screenshot and choose a different interaction. Do not repeat the same ineffective action.";
    if (failures >= 3) {
      result = {
        ...result,
        category: "computer-stalled",
        retryable: false,
        output:
          result.output +
          "\nComputer actions repeatedly failed. Request human takeover before continuing.",
      };
    }
  }
  const config = await svc.store.loadConfig();
  const output = redactText(
    stripSensitiveListing(req.name, result.output ?? ""),
    configSecretValues(config),
  );
  return { ...result, output };
}

export async function executeToolRaw(
  svc: SessionInternals,
  sessionId: string,
  req: ToolRequest,
  opts?: {
    ignoreAllowlist?: boolean;
    fence?: boolean;
    onOutput?: (chunk: string) => void;
    toolCallId?: string;
    testGate?: TestGateChoice;
    approvedScript?: string;
  },
): Promise<ToolResult> {
  const mapped = canonicalToolCall(req.name, req.args ?? {});
  if (mapped.name !== req.name || mapped.arguments !== req.args) {
    req = { ...req, name: mapped.name as ToolRequest["name"], args: mapped.arguments };
  }
  const fenceHostile = (name: string, output: string) =>
    opts?.fence === false ? output : wrapHostileToolOutput(name, output);
  const session = await svc.require(sessionId);
  if (session.offline && !offlineProjectTool(req.name, isProjectSession(session))) {
    return { ok: false, output: "Tool unavailable in an offline project" };
  }
  if (
    session.control === "human" &&
    (isMutatingBrowserTool(req.name, req.args) || req.name === "desktop_action")
  ) {
    return { ok: false, output: "Operator has the guest. Wait for handback." };
  }
  if (isOperatorDrivingBrowser(session) && isMutatingBrowserTool(req.name, req.args)) {
    return { ok: false, output: OPERATOR_HAS_BROWSER };
  }
  const runtime = sessionRuntime(session);
  const config = await svc.store.loadConfig();
  const policy = svc.policyFor(session, config);
  const bypassGates = effectiveBypassGates(session.bypassGates, config.managedPolicy);
  if (req.name === "git_push" && typeof req.args.branch !== "string") {
    const head = await svc.resolveGitHeadBranch(session, req.args);
    if (head) req = { ...req, args: { ...req.args, branch: head } };
  }
  const gateCtx = {
    policy,
    allowHosts: session.allowHosts,
    allowedTools: session.allowedTools,
    ignoreAllowlist: opts?.ignoreAllowlist,
    isDesign: isCanvasSession(session),
    branchLock: session.branchLock === true,
    repoRef: session.repo?.ref,
    gitBranch: session.gitBranch,
    bypassGates,
  };
  const policyGate = await svc.applyToolGate(
    sessionId,
    req.name,
    gateToolRequest(req.name, req.args, { ...gateCtx, stage: "policy" }),
  );
  if (policyGate) return policyGate;
  if (req.name === "git_push" || req.name === "git_pr") {
    await svc.prepareHostWorkspace(session);
  }
  if (
    !session.offline &&
    !opts?.ignoreAllowlist &&
    !harnessGateBypassed(bypassGates, "pre-tool-use-hooks")
  ) {
    const blocked = await svc.runPreToolUseHooks(session, req.name);
    if (blocked) return blocked;
  }
  const controlPlane = svc.controlPlanePorts();
  const early = await executeEarlyControlPlaneTool(controlPlane, session, req, opts, fenceHostile);
  if (early) return early;
  if (req.name === "preview") {
    if (isCanvasSession(session)) return svc.openDesignCanvasPreview(session);
    if (runtime === "host" && !svc.isWorkerSession(session)) {
      return { ok: false, output: "preview is only available on Docker agents" };
    }
  }
  const accessGate = await svc.applyToolGate(
    sessionId,
    req.name,
    gateToolRequest(req.name, req.args, { ...gateCtx, stage: "access" }),
  );
  if (accessGate) return accessGate;
  if (req.name === "blender_editor" || req.name === "blender_result") {
    const result = await executeBlenderMcp(asService(svc), sessionId, req.name, req.args, {
      approvedScript: opts?.approvedScript,
      signal: svc.aborts.get(sessionId)?.signal,
    });
    return {
      ok: result.ok,
      output: result.output,
      ...(result.screenshotBase64 ? { screenshotBase64: result.screenshotBase64 } : {}),
    };
  }
  if (req.name === "godot_editor" || req.name === "godot_result") {
    return executeGodotMcp(asService(svc), sessionId, req.name, req.args);
  }
  if (req.name === "unreal_editor" || req.name === "unreal_result") {
    return executeUnrealMcp(asService(svc), sessionId, req.name, req.args);
  }
  if (req.name === "unity_editor" || req.name === "unity_result") {
    const result = await executeUnityMcp(asService(svc), sessionId, req.name, req.args);
    return {
      ok: result.ok,
      output: result.output,
      ...(result.screenshotBase64 ? { screenshotBase64: result.screenshotBase64 } : {}),
    };
  }
  if (req.name === "file_read" && isAssetSession(session)) {
    const paths = fileReadPaths(req.args);
    if (paths.some((path) => isAssetRasterPath(path))) {
      return { ok: true, output: ASSET_RASTER_READ };
    }
  }
  if (req.name === "playwright") {
    return svc.runPlaywrightTool(session, req.args);
  }
  let deferTests: { checkout?: RepoCheckout } | undefined;
  let skippedTests = false;
  if (isPublishTool(req.name) && harnessGateBypassed(bypassGates, "test-gate")) {
    await svc.traceTestGate(
      session.id,
      true,
      `Test gate bypassed for ${req.name}: this session opted out (bypassGates).`,
    );
  } else if (isPublishTool(req.name)) {
    const checkout = matchWorkspaceCheckout(session, {
      path: typeof req.args.path === "string" ? req.args.path : undefined,
      url: typeof req.args.url === "string" ? req.args.url : undefined,
    });
    const choice =
      opts?.testGate ??
      (await svc.promptTestGateChoice(session, req.name, req.args, checkout, config));
    if (choice === "cancelled" || choice === "denied") {
      return {
        ok: false,
        output:
          choice === "denied"
            ? `Operator declined ${req.name} at the test-gate prompt.`
            : `${req.name} cancelled while waiting for the test-gate choice.`,
      };
    }
    if (choice === "skip") {
      skippedTests = true;
      await svc.traceTestGate(
        session.id,
        true,
        `Test gate skipped for ${req.name}: operator chose to skip tests.`,
      );
    } else if (choice === "defer") {
      deferTests = { checkout };
      await svc.traceTestGate(
        session.id,
        true,
        `Test gate deferred for ${req.name}: operator chose to publish now and test after.`,
      );
    } else {
      const tests = await svc.runPublishTestGate(session, checkout, {
        toolName: req.name,
        onOutput: opts?.onOutput,
      });
      if (isBlockingVerifyFailure(tests)) {
        return {
          ok: false,
          status: "blocked",
          category: "test-gate",
          retryable: tests.retryable,
          details: {
            script: "test",
            failureKind: tests.failureKind ?? "script-failure",
            failedTests: tests.failedTests ?? [],
            ...(tests.cwd ? { cwd: tests.cwd } : {}),
            ...(tests.command ? { command: tests.command } : {}),
            ...(tests.exitCode !== undefined ? { exitCode: tests.exitCode } : {}),
            ...(tests.durationMs !== undefined ? { durationMs: tests.durationMs } : {}),
            ...(tests.cached ? { cached: true } : {}),
            ...(tests.report ? { report: tests.report } : {}),
          },
          output: formatVerifyGateFailure(req.name, tests),
        };
      }
      if (tests.failureKind === "missing-toolchain") {
        // The host lacks the repo's toolchain: report it, but do not block the push.
        await svc.traceTestGate(
          session.id,
          true,
          `Test gate skipped: \`${tests.command ?? "verify"}\` is not available on the host.`,
        );
      }
    }
  }
  if (
    session.compare?.kind === "workers" &&
    (req.name === "file_write" || req.name === "apply_patch")
  ) {
    const path = typeof req.args.path === "string" ? req.args.path : "";
    if (path && isWorkerLockPath(path)) throw new Error(`Workers cannot rewrite lockfile ${path}`);
  }
  const late = await executeLateControlPlaneTool(
    controlPlane,
    session,
    req,
    opts,
    fenceHostile,
    config,
  );
  const result =
    late ??
    (await executeGuestCatalogTool(
      svc.guestCatalogPorts(),
      session,
      req,
      opts,
      fenceHostile,
      config,
    ));
  if (skippedTests && result.ok) {
    return {
      ...result,
      output: `${result.output}\n\nTest gate skipped: the operator chose to publish without running tests.`,
    };
  }
  if (deferTests && result.ok && isPublishTool(req.name)) {
    const started = svc.startDeferredTestGate(session, req.name, deferTests.checkout);
    return {
      ...result,
      output: `${result.output}\n\n${
        started
          ? "Tests deferred: the workspace tests are running in the background; the result will be posted to this chat."
          : "Tests deferred: a deferred test run for this checkout is already in progress; its result will be posted to this chat."
      }`,
    };
  }
  return result;
}

export async function persistRecording(
  svc: SessionInternals,
  sessionId: string,
  vm: VmInstance,
  result: ToolResult,
): Promise<ToolResult> {
  if (!result.ok || !result.recordingName) return result;
  const dest = recordingDest(svc.store.dataDir, sessionId, result.recordingName);
  await mkdir(dirname(dest), { recursive: true });
  if (result.recordingGuestPath && vm.ssh) {
    const pulled = await runSsh(
      scpGetArgv(
        {
          host: vm.ssh.host,
          port: vm.ssh.port,
          username: vm.ssh.username,
          identityFile: vm.ssh.identityFile,
        },
        result.recordingGuestPath,
        dest,
      ),
    );
    if (pulled.code !== 0) {
      return {
        ...result,
        ok: false,
        output:
          pulled.stderr.trim() || pulled.stdout.trim() || "failed to copy recording from guest",
      };
    }
    return result;
  }
  if (result.recordingGuestPath && !vm.ssh) {
    return {
      ...result,
      output: `${result.output}\nrecording left on guest at ${result.recordingGuestPath}`,
    };
  }
  await writeMockRecording(svc.store.dataDir, sessionId, result.recordingName);
  return result;
}

export async function persistArtifact(
  svc: SessionInternals,
  sessionId: string,
  result: ToolResult,
): Promise<ToolResult> {
  if (!result.ok || !result.artifactName || !result.artifactKind) return result;
  if (!result.artifactBase64) return result;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(result.artifactBase64, "base64");
  } catch {
    return { ...result, ok: false, output: "Invalid artifact data" };
  }
  if (!bytes.length) return { ...result, ok: false, output: "Artifact was empty" };
  await writeArtifactBytes(
    svc.store.dataDir,
    sessionId,
    result.artifactName,
    result.artifactKind,
    bytes,
  );
  const { artifactBase64: _drop, ...rest } = result;
  return rest;
}
