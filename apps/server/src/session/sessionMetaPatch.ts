/**
 * Operator-facing session metadata: patchMeta, Needs you flags, and operator approval requests.
 */
import { randomUUID } from "node:crypto";
import type { AgentSession, LocusConfig, PatchSessionInput } from "@locus/shared";
import {
  isSessionViewMode,
  isCanvasSession,
  isGameSession,
  isAssetSession,
  resolveGameKit,
  resolveAssetKit,
  isCodexCliProvider,
  isCodexReasoningEffort,
  normalizeCodexCliModel,
  parseToolAllowlist,
  parseSessionCompare,
  parseSessionPreview,
  parseDesignPalette,
  parseDesignTune,
  resolveAssetBuild,
  sessionRuntime,
  isNetworkJail,
  isVisionMode,
  isPlanStepStatus,
  policyForcedJail,
  policyAllowsAutonomous,
  policyAllowsLiveChrome,
  normalizePromptQueue,
  isAgentRole,
  parseSessionAssetRefs,
  resolveDesignSystem,
  resolveAssetStyle,
  resolveGameStyle,
  tuneFromFeel,
  GAME_FEEL_PRESETS,
  isSubagentKind,
} from "@locus/shared";
import { type ToolResult } from "@locus/guest-agent";
import {
  normalizeSubscriptions,
  isAutonomyTier,
  parseHarnessGates,
  policyRejectsGateBypass,
} from "@locus/shared";
import { now, type SessionInternals } from "./sessionInternals.js";

export async function flagNeedsHuman(
  svc: SessionInternals,
  id: string,
  message: string,
): Promise<AgentSession> {
  const detail = message.trim() || "Needs you";
  const updated = await svc.store.mutateSession(id, (current) => {
    current.needsHuman = detail;
  });
  if (!updated) throw new Error("Session not found");
  svc.hub.broadcast({ type: "session.updated", session: updated });
  if (updated.projectId) {
    await svc.projects?.relayMemberNeedsHuman(id, detail).catch(() => undefined);
  }
  return updated;
}

/**
 * Queue a Needs-you approval for an action that is not a model tool call (a risk-gated
 * merge from Codebase, Compare, or the CLI). Approve (Inbox, chat, `locus agent approve`)
 * runs `run`; Deny or the approval timeout records the refusal on the card.
 */
export async function requestOperatorApproval(
  svc: SessionInternals,
  sessionId: string,
  call: { name: string; arguments: Record<string, unknown> },
  run: () => Promise<ToolResult>,
): Promise<{ toolCallId: string }> {
  await svc.require(sessionId);
  const id = randomUUID();
  const pending = svc.awaitApproval(sessionId, id, new AbortController().signal);
  await svc.appendMessage(sessionId, {
    id: randomUUID(),
    role: "assistant",
    content: "",
    toolCalls: [{ id, ...call, approval: "needed", startedAt: now() }],
    createdAt: now(),
  });
  void pending.then(async ({ decision }) => {
    let result: ToolResult = { ok: false, output: `Operator ${decision} ${call.name}.` };
    if (decision === "approved") {
      result = await run().catch((err: unknown) => ({
        ok: false,
        output: err instanceof Error ? err.message : String(err),
      }));
    }
    const updated = await svc.store.mutateSession(sessionId, (current) => {
      const row = current.messages.flatMap((m) => m.toolCalls ?? []).find((t) => t.id === id);
      if (!row) return;
      row.finishedAt = now();
      row.result = result.output;
      if (!result.ok) row.error = result.output;
    });
    if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
  });
  return { toolCallId: id };
}

export async function patchMeta(
  svc: SessionInternals,
  id: string,
  patch: PatchSessionInput,
): Promise<AgentSession> {
  const session = await svc.require(id);
  let config: LocusConfig | undefined;
  const loadConfig = async () => (config ??= await svc.store.loadConfig());
  const next: Partial<
    Pick<
      AgentSession,
      | "title"
      | "pinned"
      | "archived"
      | "providerId"
      | "model"
      | "reasoningEffort"
      | "instructions"
      | "allowedTools"
      | "network"
      | "vision"
      | "webSearch"
      | "liveChrome"
      | "playbook"
      | "palette"
      | "paletteOff"
      | "designSystemId"
      | "assetStyleId"
      | "gameStyleId"
      | "playToken"
      | "assetBuild"
      | "assetPack"
      | "assetRefs"
      | "assetAppliedBuild"
      | "designTune"
      | "plan"
      | "queue"
      | "pauseAfterRound"
      | "queuePaused"
      | "chatLibrary"
      | "compare"
      | "preview"
      | "role"
      | "maxUsd"
      | "maxMs"
      | "autonomy"
      | "defaultSubagent"
      | "bypassGates"
      | "subscriptions"
      | "needsHuman"
      | "viewMode"
    >
  > = {};
  if (typeof patch.title === "string") {
    const title = patch.title.trim();
    if (!title) throw new Error("Title is required");
    next.title = title;
  }
  if (
    session.offline &&
    (patch.providerId !== undefined ||
      patch.model !== undefined ||
      (patch.network !== undefined && patch.network !== "none") ||
      patch.webSearch ||
      patch.liveChrome)
  )
    throw new Error("Offline project sessions use the saved local model and network settings");
  if (typeof patch.pinned === "boolean") next.pinned = patch.pinned;
  if (typeof patch.archived === "boolean") next.archived = patch.archived;
  if (typeof patch.providerId === "string") {
    const loaded = await loadConfig();
    if (!loaded.providers.some((p) => p.id === patch.providerId)) {
      throw new Error("Unknown provider");
    }
    next.providerId = patch.providerId;
  }
  if (typeof patch.model === "string") {
    const model = patch.model.trim();
    if (!model) throw new Error("Model is required");
    const providerId = typeof patch.providerId === "string" ? patch.providerId : session.providerId;
    const provider = (await loadConfig()).providers.find((row) => row.id === providerId);
    next.model = provider && isCodexCliProvider(provider) ? normalizeCodexCliModel(model) : model;
  }
  if (patch.providerId !== undefined || patch.model !== undefined) {
    const effectiveProvider = (await loadConfig()).providers.find(
      (row) => row.id === (next.providerId ?? session.providerId),
    );
    if (effectiveProvider && isCodexCliProvider(effectiveProvider)) {
      const effectiveModel = next.model ?? session.model;
      if (effectiveModel) next.model = normalizeCodexCliModel(effectiveModel);
    }
  }
  if (patch.reasoningEffort === null) next.reasoningEffort = undefined;
  else if (patch.reasoningEffort !== undefined) {
    if (!isCodexReasoningEffort(patch.reasoningEffort)) {
      throw new Error("Unknown Codex reasoning effort");
    }
    next.reasoningEffort = patch.reasoningEffort;
  }
  if (patch.instructions === null) next.instructions = undefined;
  else if (typeof patch.instructions === "string") {
    next.instructions = patch.instructions.trim() || undefined;
  }
  if (patch.allowedTools === null) next.allowedTools = undefined;
  else if (Array.isArray(patch.allowedTools)) {
    const names = parseToolAllowlist(session.os, patch.allowedTools, sessionRuntime(session));
    next.allowedTools = names.length ? names : undefined;
  }
  if (patch.network !== undefined) {
    if (!isNetworkJail(patch.network)) throw new Error("Unknown network jail");
    const config = await svc.store.loadConfig();
    const forced = policyForcedJail(config.managedPolicy);
    if (forced && patch.network === "open") {
      throw new Error(`Managed policy requires the ${forced} network jail`);
    }
    next.network = patch.network;
  }
  if (patch.vision !== undefined) {
    if (!isVisionMode(patch.vision)) throw new Error("Unknown vision mode");
    next.vision = patch.vision;
  }
  if (typeof patch.webSearch === "boolean") next.webSearch = patch.webSearch;
  if (typeof patch.liveChrome === "boolean") {
    if (patch.liveChrome) {
      const config = await svc.store.loadConfig();
      if (!policyAllowsLiveChrome(config.managedPolicy)) {
        throw new Error("Managed policy does not allow Use my Chrome");
      }
    }
    next.liveChrome = patch.liveChrome;
  }
  if (patch.playbook === null) next.playbook = undefined;
  else if (typeof patch.playbook === "string") {
    next.playbook = patch.playbook.trim() || undefined;
  }
  if (patch.palette === null) next.palette = undefined;
  else if (patch.palette !== undefined) {
    const parsed = parseDesignPalette(patch.palette);
    if (!parsed) throw new Error("Invalid color palette");
    next.palette = parsed;
  }
  if (typeof patch.paletteOff === "boolean") next.paletteOff = patch.paletteOff || undefined;
  if (patch.designSystemId === null) next.designSystemId = undefined;
  else if (typeof patch.designSystemId === "string") {
    const id = patch.designSystemId.trim();
    if (!id) next.designSystemId = undefined;
    else {
      const system = resolveDesignSystem(id, await svc.store.loadDesignSystems());
      const kit = isGameSession(session)
        ? resolveGameKit(id)
        : isAssetSession(session)
          ? resolveAssetKit(id)
          : undefined;
      if (kit) next.designSystemId = kit.id;
      else if (!system) throw new Error("Design system not found");
      else {
        next.designSystemId = system.id;
        if (patch.palette === undefined) next.palette = system.palette;
      }
    }
  }
  if (patch.assetStyleId === null) next.assetStyleId = undefined;
  else if (typeof patch.assetStyleId === "string") {
    const id = patch.assetStyleId.trim();
    if (!id) next.assetStyleId = undefined;
    else {
      const style = resolveAssetStyle(id, await svc.store.loadAssetStyles());
      if (!style) throw new Error("Asset style not found");
      next.assetStyleId = style.id;
      if (patch.palette === undefined && style.palette) next.palette = style.palette;
    }
  }
  if (patch.gameStyleId === null) next.gameStyleId = undefined;
  else if (typeof patch.gameStyleId === "string") {
    const id = patch.gameStyleId.trim();
    if (!id) next.gameStyleId = undefined;
    else {
      const style = resolveGameStyle(id, await svc.store.loadGameStyles());
      if (!style) throw new Error("Game style not found");
      next.gameStyleId = style.id;
      if (patch.palette === undefined && style.palette) next.palette = style.palette;
      if (patch.designTune === undefined) {
        next.designTune = tuneFromFeel(GAME_FEEL_PRESETS[style.juice], session.designTune);
      }
    }
  }
  if (patch.playToken === null) next.playToken = undefined;
  else if (typeof patch.playToken === "string" && patch.playToken.trim()) {
    next.playToken = patch.playToken.trim();
  }
  if (patch.assetBuild === null) next.assetBuild = undefined;
  else if (patch.assetBuild !== undefined) {
    next.assetBuild = resolveAssetBuild(patch.assetBuild);
  }
  if (patch.assetPack === null) next.assetPack = undefined;
  else if (patch.assetPack !== undefined) next.assetPack = patch.assetPack;
  if (patch.assetRefs === null) next.assetRefs = undefined;
  else if (patch.assetRefs !== undefined) {
    next.assetRefs = parseSessionAssetRefs(patch.assetRefs) ?? [];
  }
  if (patch.assetAppliedBuild === null) next.assetAppliedBuild = undefined;
  else if (patch.assetAppliedBuild !== undefined) {
    next.assetAppliedBuild = resolveAssetBuild(patch.assetAppliedBuild);
  }
  if (patch.designTune === null) next.designTune = undefined;
  else if (patch.designTune !== undefined) {
    next.designTune = parseDesignTune(patch.designTune);
  }
  if (patch.plan === null) next.plan = undefined;
  else if (patch.plan && Array.isArray(patch.plan.items)) {
    const items = patch.plan.items
      .map((item, index) => ({
        id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `p${index + 1}`,
        text: typeof item.text === "string" ? item.text.trim() : "",
        status: isPlanStepStatus(item.status) ? item.status : undefined,
        owner: item.owner === "operator" || item.owner === "model" ? item.owner : undefined,
        ...(typeof item.sourceId === "string" && item.sourceId.trim()
          ? { sourceId: item.sourceId.trim().slice(0, 120) }
          : {}),
      }))
      .filter((item) => item.text);
    const { files, risks } = session.plan ?? {};
    next.plan =
      items.length || files?.length || risks?.length
        ? {
            items,
            files,
            risks,
            messageId: patch.plan.messageId,
            phase: patch.plan.phase === "proposed" ? "proposed" : "accepted",
          }
        : undefined;
  }
  if (patch.chatLibrary) {
    const { folder, tags, bookmarks, teamPlan } = patch.chatLibrary;
    next.chatLibrary = { ...session.chatLibrary };
    if (typeof teamPlan === "string") {
      if (teamPlan.length > 64000) throw Error("Team board exceeds 64,000 characters.");
      const board = JSON.parse(teamPlan);
      if (
        !Array.isArray(board?.tasks) ||
        board.tasks.length > 100 ||
        !Number.isInteger(board.parallel) ||
        board.parallel < 1 ||
        board.parallel > 8 ||
        !Number.isFinite(board.budget) ||
        board.budget < 0 ||
        board.tasks.some(
          (t: Record<string, unknown>) =>
            !t ||
            !["id", "owner", "title", "paths", "state", "report"].every(
              (k) => typeof t[k] === "string",
            ) ||
            !Number.isFinite(t.limit) ||
            !Array.isArray(t.depends) ||
            !t.depends.every((id: unknown) => typeof id === "string"),
        )
      )
        throw Error("Invalid team board.");
      next.chatLibrary.teamPlan = teamPlan;
    }
    if (patch.chatLibrary.temporary === true) next.chatLibrary.temporary = true;
    if (typeof folder === "string") next.chatLibrary.folder = folder.trim().slice(0, 80);
    if (Array.isArray(tags))
      next.chatLibrary.tags = [
        ...new Set(
          tags
            .filter((t) => typeof t === "string")
            .map((t) => t.trim().slice(0, 40))
            .filter(Boolean),
        ),
      ].slice(0, 32);
    if (Array.isArray(bookmarks)) {
      const valid = new Set(session.messages.map((m) => m.id));
      next.chatLibrary.bookmarks = bookmarks
        .filter((b) => b && valid.has(b.id) && typeof b.label === "string")
        .slice(0, 500)
        .map((b) => ({ id: b.id, label: b.label.trim().slice(0, 120) }));
    }
  }
  if (patch.queue === null) {
    next.queue = undefined;
    next.queuePaused = undefined;
  } else if (patch.queue !== undefined) {
    const queue = normalizePromptQueue(patch.queue);
    next.queue = queue.length ? queue : undefined;
    if (!queue.length) next.queuePaused = undefined;
  }
  if (typeof patch.pauseAfterRound === "boolean") {
    if (patch.pauseAfterRound && session.status !== "running")
      throw new Error("This turn has finished.");
    next.pauseAfterRound = patch.pauseAfterRound || undefined;
  }
  if (patch.queuePaused === false) next.queuePaused = undefined;
  else if (patch.queuePaused === true) next.queuePaused = true;
  if (patch.compare === null) next.compare = undefined;
  else if (patch.compare !== undefined) {
    const parsed = parseSessionCompare(patch.compare);
    if (!parsed) throw new Error("Invalid compare");
    next.compare = parsed;
  }
  if (patch.preview === null) next.preview = undefined;
  else if (patch.preview !== undefined) {
    const parsed = parseSessionPreview(patch.preview);
    if (!parsed) throw new Error("Invalid preview");
    next.preview = parsed;
  }
  if (patch.role === null) next.role = undefined;
  else if (patch.role !== undefined) {
    if (!isAgentRole(patch.role)) throw new Error("Unknown role");
    next.role = patch.role;
  }
  if (patch.maxUsd === null) next.maxUsd = undefined;
  else if (typeof patch.maxUsd === "number") {
    next.maxUsd = patch.maxUsd > 0 ? patch.maxUsd : undefined;
  }
  if (patch.maxMs === null) next.maxMs = undefined;
  else if (typeof patch.maxMs === "number") {
    next.maxMs = patch.maxMs > 0 ? Math.round(patch.maxMs) : undefined;
  }
  if (patch.autonomy === null) next.autonomy = undefined;
  else if (patch.autonomy !== undefined) {
    if (!isAutonomyTier(patch.autonomy)) throw new Error("Unknown autonomy tier");
    if (patch.autonomy === "autonomous") {
      const config = await svc.store.loadConfig();
      if (!policyAllowsAutonomous(config.managedPolicy)) {
        throw new Error("Managed policy does not allow Autonomous mode");
      }
    }
    next.autonomy = patch.autonomy;
  }
  if (patch.bypassGates !== undefined) {
    const gates = parseHarnessGates(patch.bypassGates);
    const denied = policyRejectsGateBypass(gates, (await loadConfig()).managedPolicy);
    if (denied) throw new Error(denied);
    next.bypassGates = gates;
  }
  if (patch.defaultSubagent !== undefined) {
    if (!isSubagentKind(patch.defaultSubagent)) throw new Error("Unknown sub-agent kind");
    next.defaultSubagent = patch.defaultSubagent;
  }
  if (patch.subscriptions === null) next.subscriptions = undefined;
  else if (patch.subscriptions !== undefined) {
    const rows = normalizeSubscriptions(patch.subscriptions);
    next.subscriptions = rows.length ? rows : undefined;
  }
  if (patch.needsHuman === null) next.needsHuman = undefined;
  if (patch.viewMode === null || patch.viewMode === "chat") next.viewMode = undefined;
  else if (patch.viewMode !== undefined) {
    if (!isSessionViewMode(patch.viewMode)) throw new Error("Unknown view mode");
    next.viewMode = patch.viewMode;
  }
  const saved = await svc.patch(id, next);
  if (typeof next.designSystemId === "string") {
    if (isGameSession(session)) {
      await svc.design.landGameKit(id, next.designSystemId);
    } else if (isAssetSession(session)) {
      await svc.design.landAssetKit(id, next.designSystemId);
    } else {
      await svc.design.landKit(id, next.designSystemId);
    }
  }
  if (typeof next.assetStyleId === "string" && isAssetSession(session)) {
    await svc.design.applyAssetStyleBrief(id, next.assetStyleId);
  }
  if (typeof next.gameStyleId === "string" && isGameSession(session)) {
    await svc.design.applyGameStyleBrief(id, next.gameStyleId);
  }
  if (next.assetBuild && isAssetSession(session)) {
    await svc.design.applyAssetBuildBrief(id, next.assetBuild);
  }
  if (
    isCanvasSession(session) &&
    session.status !== "running" &&
    (next.palette !== undefined ||
      patch.paletteOff === false ||
      next.designSystemId !== undefined ||
      next.designTune !== undefined)
  ) {
    await svc.design.paintLive(id);
  }
  if (patch.queuePaused === false) await svc.drainQueue(id);
  return svc.get(id).then((row) => row ?? saved);
}
