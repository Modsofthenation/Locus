/**
 * Creating an agent session and starting its first prompt.
 */
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  ChatAttachment,
  CreateSessionInput,
  IncomingAttachmentData,
} from "@locus/shared";
import {
  isCanvasSession,
  isDesignSession,
  isGameSession,
  isAssetSession,
  resolveGameKit,
  resolveAssetKit,
  isProjectSession,
  isWindows,
  lastUserPrompt,
  parseDockerImage,
  parseDesignPalette,
  resolveAssetBuild,
  resolveVmHardware,
  sessionKind,
  validateHardwareOverride,
  defaultNetworkJail,
  policyRejectsCreate,
  policyForcedJail,
  providerAllowedByPolicy,
  DEFAULT_DESIGN_PALETTE,
  sessionDisplayName,
  parseSessionSurface,
  parseProductMode,
  surfaceForProductMode,
} from "@locus/shared";
import { hostWorkspaceDir, validateTemplate } from "@locus/hypervisor";
import {
  isStartPromptResumeTail,
  lastUserMessageIndex,
  startPromptLooksIgnored,
} from "./sessionBootNotes.js";
import { resolveOptionalHostDir } from "../workspace/hostWorkspace.js";
import {
  dockerCreateAllowlist,
  hostCreateAllowlist,
  prepareCreateInput,
  sessionCreateBase,
} from "./sessionCreate.js";
import { persistChatAttachments, parseIncomingAttachments } from "../media/attachments.js";
import { parseHarnessGates } from "@locus/shared";
import { offlineProjectProvider } from "../projects/offlineProject.js";
import { now, type SessionInternals } from "./sessionInternals.js";

/** Named Swarm teammates join the project roster. Coordinators stay off memberIds. */
export async function enrollSwarmTeammate(
  svc: SessionInternals,
  session: AgentSession,
): Promise<void> {
  if (!svc.projects || session.surface !== "swarm" || !session.projectId) return;
  if (isProjectSession(session)) return;
  await svc.projects.attachSwarmMember({
    sessionId: session.id,
    projectId: session.projectId,
    role: session.persona?.hubRole,
  });
}

export async function create(
  svc: SessionInternals,
  input: CreateSessionInput,
  opts?: {
    waitUntilStarted?: boolean;
    /**
     * Server-only: git checkout to branch a Host worktree from, trusted as-is (it may sit
     * under the data directory, e.g. the bundled sample repo). Never taken from a request.
     */
    worktreeSource?: string;
    /** Server-only: wake this session when the first turn ends (create_agent parent). */
    notifySessionId?: string;
  },
): Promise<AgentSession> {
  const config = await svc.store.loadConfig();
  const offline = input.projectId
    ? (await svc.projects?.get(input.projectId))?.offlineProfile
    : undefined;
  if (offline) {
    const coordinator = sessionKind(input) === "project";
    if (!coordinator && !["agent", "design", "game", "assets"].includes(sessionKind(input))) {
      throw new Error("This session type requires services unavailable in an offline project");
    }
    offlineProjectProvider(config, offline.providerId);
    const jail = policyForcedJail(config.managedPolicy);
    if (!coordinator && jail && jail !== "none")
      throw new Error("Managed policy requires a different Docker network mode");
    input = {
      ...input,
      os: "ubuntu",
      providerId: offline.providerId,
      model: offline.model,
      runtime: coordinator ? "host" : "docker",
      startVm: !coordinator,
      dockerImage: coordinator ? undefined : offline.dockerImage,
      imageId: coordinator ? undefined : offline.imageId,
      placement: undefined,
      backendId: undefined,
      network: coordinator ? undefined : "none",
      repo: undefined,
      repoId: undefined,
      extraRepos: undefined,
      extraRepoIds: undefined,
      pull: undefined,
      webSearch: false,
      liveChrome: false,
      hostDir: undefined,
      worktree: undefined,
      worktreeFrom: undefined,
      guestEnv: undefined,
    };
  }
  const surface =
    input.surface === "swarm" || input.surface === "developer"
      ? input.surface
      : surfaceForProductMode(parseProductMode(config.productMode));
  const prep = prepareCreateInput(input, {
    config,
    repos: await svc.store.loadRepos(),
    designSystems: await svc.store.loadDesignSystems(),
    assetStyles: await svc.store.loadAssetStyles(),
    gameStyles: await svc.store.loadGameStyles(),
  });
  input = prep.input;
  const { kind, runtime, placement, backendId, cursorCloud } = prep;
  const policyErr = policyRejectsCreate({
    runtime,
    cloudTask: prep.cloudTask,
    autonomy: input.autonomy,
    network: input.network,
    liveChrome: input.liveChrome,
    bypassGates: parseHarnessGates(input.bypassGates),
    status: config.managedPolicy,
  });
  if (policyErr) throw new Error(policyErr);
  const forcedJail = policyForcedJail(config.managedPolicy);
  if (forcedJail && !offline) input.network = forcedJail;
  const provider = config.providers.find((row) => row.id === input.providerId);
  if (
    provider &&
    config.managedPolicy?.active &&
    !providerAllowedByPolicy(provider, config.managedPolicy.policy)
  ) {
    throw new Error("Managed policy does not allow that provider");
  }
  if (runtime === "host") {
    const os = isWindows(input.os) ? "ubuntu" : input.os;
    const template =
      config.templates.find((t) => t.id === input.templateId && !isWindows(t.os)) ??
      config.templates.find((t) => t.os === os && !isWindows(t.os)) ??
      config.templates.find((t) => t.os === "ubuntu") ??
      config.templates.find((t) => !isWindows(t.os));
    const workerHost = placement === "worker";
    const wantsWorktree = Boolean(input.worktree || input.worktreeFrom || opts?.worktreeSource);
    if (workerHost && wantsWorktree) {
      throw new Error("Worktrees are for Host agents on this machine, not on a worker");
    }
    const worktreeStartedAt = Date.now();
    const worktree =
      !workerHost && wantsWorktree
        ? await svc.prepareWorktree(input, opts?.worktreeSource)
        : undefined;
    const session: AgentSession = sessionCreateBase(input, {
      now: now(),
      os,
      templateId: template?.id ?? (input.templateId || "host"),
      kind,
      runtime: "host",
      placement: workerHost ? "worker" : undefined,
      backendId: workerHost ? backendId : undefined,
      allowedTools: hostCreateAllowlist(os, input.allowedTools),
      vision: "off",
      status: workerHost && input.startVm && !cursorCloud ? "provisioning" : "idle",
      titleRuntime: "host",
      hostDir: worktree
        ? worktree.hostDir
        : workerHost
          ? input.hostDir?.trim() || undefined
          : await resolveOptionalHostDir(input.hostDir, svc.store.dataDir),
      palette: isCanvasSession({ kind })
        ? (parseDesignPalette(input.palette) ?? DEFAULT_DESIGN_PALETTE)
        : parseDesignPalette(input.palette),
      designSystemId: isDesignSession({ kind })
        ? input.designSystemId
        : isGameSession({ kind })
          ? resolveGameKit(input.designSystemId)?.id
          : isAssetSession({ kind })
            ? resolveAssetKit(input.designSystemId)?.id
            : undefined,
      assetStyleId: isAssetSession({ kind }) ? input.assetStyleId : undefined,
      gameStyleId: isGameSession({ kind }) ? input.gameStyleId : undefined,
      parentSessionId: input.parentSessionId,
      assetBuild: isAssetSession({ kind }) ? resolveAssetBuild(input.assetBuild) : undefined,
      boardId: input.boardId,
      projectId: input.projectId,
      surface,
      reasoningEffort: input.reasoningEffort,
    });
    if (offline) session.offline = true;
    if (worktree) session.worktree = worktree.record;
    if (!session.hostDir && !workerHost) {
      await mkdir(hostWorkspaceDir(svc.store.dataDir, session.id), { recursive: true });
    }
    await svc.store.replaceSession(session);
    if (worktree) {
      await svc.finishWorktreeSetup(session.id, worktree.record, worktreeStartedAt);
    }
    svc.hub.broadcast({ type: "session.updated", session });
    await svc.enrollSwarmTeammate(session);
    if (!workerHost) {
      if (isDesignSession(session) && !session.repo?.url) {
        await svc.design.landKit(session.id, session.designSystemId);
      }
      if (isGameSession(session)) {
        await svc.design.landGameKit(session.id, session.designSystemId);
        await svc.linkCreateAssets(session.id, input.assetIds);
        if (session.gameStyleId) {
          await svc.design.applyGameStyleBrief(session.id, session.gameStyleId);
        }
      }
      if (isAssetSession(session)) {
        await svc.design.landAssetKit(session.id, session.designSystemId);
        if (session.assetStyleId) {
          await svc.design.applyAssetStyleBrief(session.id, session.assetStyleId);
        }
        if (session.assetBuild) {
          await svc.design.applyAssetBuildBrief(session.id, session.assetBuild);
        }
      }
    } else {
      svc.rememberCreateAssetIds(session.id, input.assetIds);
    }
    if (!cursorCloud) {
      if (workerHost) {
        if (input.startVm) await svc.bootGuest(session.id, opts?.waitUntilStarted !== false);
      } else {
        await svc.cloneRepoIfNeeded(session.id);
      }
    }
    await svc.startFirstPrompt(
      session.id,
      input.prompt,
      await svc.storedCreateAttachments(session, input.attachments),
      input.assetIds,
      opts?.notifySessionId,
    );
    return svc.require(session.id);
  }
  if (runtime === "docker") {
    if (isWindows(input.os)) throw new Error("Docker agents are Linux-only");
    const dockerImage = parseDockerImage(input.dockerImage ?? "");
    if (!dockerImage) throw new Error("Enter a Docker image such as ubuntu:24.04");
    const template =
      config.templates.find((t) => t.id === input.templateId && !isWindows(t.os)) ??
      config.templates.find((t) => t.os === input.os && !isWindows(t.os)) ??
      config.templates.find((t) => t.os === "ubuntu");
    if (!template) throw new Error("Unknown template");
    if (isWindows(template.os)) throw new Error("Docker agents need a Linux template");
    const session: AgentSession = sessionCreateBase(input, {
      now: now(),
      os: input.os,
      templateId: template.id,
      kind,
      runtime: "docker",
      placement: placement === "worker" ? "worker" : undefined,
      backendId: placement === "worker" ? backendId : undefined,
      allowedTools: dockerCreateAllowlist(input.os, input.allowedTools),
      vision: input.vision ?? "off",
      status: cursorCloud ? "idle" : input.startVm ? "provisioning" : "draft",
      titleRuntime: "docker",
      dockerImage,
      instanceSize: input.instanceSize,
      network: input.network ?? defaultNetworkJail(input.imageId),
      imageId: input.imageId,
      palette: isCanvasSession({ kind })
        ? (parseDesignPalette(input.palette) ?? DEFAULT_DESIGN_PALETTE)
        : parseDesignPalette(input.palette),
      designSystemId: isDesignSession({ kind })
        ? input.designSystemId
        : isGameSession({ kind })
          ? resolveGameKit(input.designSystemId)?.id
          : isAssetSession({ kind })
            ? resolveAssetKit(input.designSystemId)?.id
            : undefined,
      assetStyleId: isAssetSession({ kind }) ? input.assetStyleId : undefined,
      gameStyleId: isGameSession({ kind }) ? input.gameStyleId : undefined,
      parentSessionId: input.parentSessionId,
      assetBuild: isAssetSession({ kind }) ? resolveAssetBuild(input.assetBuild) : undefined,
      guestEnv: input.guestEnv,
      projectId: input.projectId,
      surface,
      reasoningEffort: input.reasoningEffort,
    });
    if (offline) session.offline = true;
    await svc.store.replaceSession(session);
    svc.hub.broadcast({ type: "session.updated", session });
    await svc.enrollSwarmTeammate(session);
    if (placement !== "worker") {
      if (!session.repo?.url) await svc.design.landKit(session.id, session.designSystemId);
      if (isGameSession(session)) {
        await svc.design.landGameKit(session.id, session.designSystemId);
        await svc.linkCreateAssets(session.id, input.assetIds);
        if (session.gameStyleId) {
          await svc.design.applyGameStyleBrief(session.id, session.gameStyleId);
        }
      }
      if (isAssetSession(session)) {
        await svc.design.landAssetKit(session.id, session.designSystemId);
        if (session.assetStyleId) {
          await svc.design.applyAssetStyleBrief(session.id, session.assetStyleId);
        }
        if (session.assetBuild) {
          await svc.design.applyAssetBuildBrief(session.id, session.assetBuild);
        }
      }
    } else {
      svc.rememberCreateAssetIds(session.id, input.assetIds);
    }
    if (input.startVm && !cursorCloud)
      await svc.bootGuest(session.id, opts?.waitUntilStarted !== false);
    const saved = await svc.require(session.id);
    svc.hub.broadcast({ type: "session.updated", session: saved });
    await svc.startFirstPrompt(
      saved.id,
      input.prompt,
      await svc.storedCreateAttachments(saved, input.attachments),
      input.assetIds,
      opts?.notifySessionId,
    );
    return svc.require(session.id);
  }

  const template = config.templates.find((t) => t.id === input.templateId);
  if (!template) throw new Error(`Unknown template: ${input.templateId}`);
  if (template.os !== input.os) throw new Error("Template OS does not match session OS");
  const overrideError = input.hardware ? validateHardwareOverride(input.hardware) : undefined;
  if (overrideError) throw new Error(overrideError);
  const hardware = resolveVmHardware(template.hardware, {
    os: input.os,
    profiles: config.hardwareProfiles,
    repoUrl: input.repo?.url,
    override: input.hardware,
  });
  const templateErrors = validateTemplate({ ...template, hardware });
  if (templateErrors.length) throw new Error(templateErrors.join("; "));

  const session: AgentSession = sessionCreateBase(input, {
    now: now(),
    os: input.os,
    templateId: input.templateId,
    kind,
    runtime: "vm",
    placement: placement === "worker" ? "worker" : undefined,
    backendId: placement === "worker" ? backendId : undefined,
    allowedTools: input.allowedTools,
    vision: input.vision ?? "latest",
    status: cursorCloud ? "idle" : input.startVm ? "provisioning" : "draft",
    network: input.network ?? defaultNetworkJail(input.imageId),
    imageId: input.imageId,
    hardware,
    guestEnv: input.guestEnv,
    projectId: input.projectId,
    surface,
    reasoningEffort: input.reasoningEffort,
  });

  await svc.store.replaceSession(session);
  svc.hub.broadcast({ type: "session.updated", session });
  await svc.enrollSwarmTeammate(session);

  if (input.startVm && !cursorCloud)
    await svc.bootGuest(session.id, opts?.waitUntilStarted !== false);

  const saved = await svc.require(session.id);
  svc.hub.broadcast({ type: "session.updated", session: saved });
  await svc.startFirstPrompt(
    saved.id,
    input.prompt,
    await svc.storedCreateAttachments(saved, input.attachments),
    input.assetIds,
    opts?.notifySessionId,
  );
  return svc.require(session.id);
}

export async function startFirstPrompt(
  svc: SessionInternals,
  sessionId: string,
  prompt?: string,
  attachments?: ChatAttachment[],
  extraAssetIds?: string[],
  notifySessionId?: string,
): Promise<void> {
  const text = prompt?.trim();
  if (!text && !attachments?.length) {
    await svc.seedSwarmWelcome(sessionId).catch(() => undefined);
    return;
  }
  try {
    await svc.sendChat(sessionId, text || "", {
      attachments,
      assetRefs: extraAssetIds?.length ? extraAssetIds : undefined,
      ...(notifySessionId ? { notifySessionId } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not start the first turn";
    await svc
      .appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: message,
        createdAt: now(),
      })
      .catch(() => undefined);
  }
}

/** First message for a new Swarm teammate — ask what their role on the team is. */
export async function seedSwarmWelcome(svc: SessionInternals, sessionId: string): Promise<void> {
  const session = await svc.require(sessionId);
  if (parseSessionSurface(session.surface) !== "swarm") return;
  if (isProjectSession(session) || isCanvasSession(session) || sessionKind(session) === "board")
    return;
  if (session.messages.some((row) => row.role === "user" || row.role === "assistant")) return;
  const name = sessionDisplayName(session);
  const role = session.persona?.hubRole?.trim();
  const content = role
    ? `Hi — I'm ${name}, set up as ${role}. What should I focus on for the team, or would you like to refine my role?`
    : `Hi — I'm ${name}. What should my role on the team be, and what should I focus on first?`;
  await svc.appendMessage(sessionId, {
    id: randomUUID(),
    role: "assistant",
    content,
    createdAt: now(),
  });
}

/**
 * Persist attachments sent with the create-session payload so the first
 * prompt can reference them. Failures surface as a system message instead of
 * failing the whole session create.
 */
export async function storedCreateAttachments(
  svc: SessionInternals,
  session: AgentSession,
  input?: IncomingAttachmentData[],
): Promise<ChatAttachment[] | undefined> {
  try {
    const incoming = parseIncomingAttachments(input);
    if (!incoming.length) return undefined;
    return await persistChatAttachments(
      svc.store.dataDir,
      session.id,
      incoming,
      svc.attachmentWorkspaceRoot(session),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not store the attachment";
    await svc
      .appendMessage(session.id, {
        id: randomUUID(),
        role: "system",
        content: message,
        createdAt: now(),
      })
      .catch(() => undefined);
    return undefined;
  }
}

export async function resumeIgnoredStartPrompt(
  svc: SessionInternals,
  sessionId: string,
): Promise<void> {
  if (svc.aborts.has(sessionId) || svc.startPromptResumed.has(sessionId)) return;
  svc.startPromptResumed.add(sessionId);
  try {
    const session = await svc.get(sessionId);
    if (!session || !svc.sessionNeedsGuest(session)) {
      svc.startPromptResumed.delete(sessionId);
      return;
    }
    const prompt = lastUserPrompt(session.messages);
    if (!prompt || !startPromptLooksIgnored(session)) {
      svc.startPromptResumed.delete(sessionId);
      return;
    }
    if (isCanvasSession(session) && !(await svc.design.isEmpty(sessionId))) {
      svc.startPromptResumed.delete(sessionId);
      return;
    }
    await svc.dropIgnoredStartTail(sessionId);
    await svc.continueExistingTurn(sessionId, prompt);
  } catch (err) {
    svc.startPromptResumed.delete(sessionId);
    throw err;
  }
}

export async function dropIgnoredStartTail(
  svc: SessionInternals,
  sessionId: string,
): Promise<void> {
  await svc.store.mutateSession(sessionId, (current) => {
    const lastUser = lastUserMessageIndex(current.messages);
    if (lastUser < 0) return;
    current.messages = current.messages.filter((message, index) => {
      if (index <= lastUser) return true;
      return !isStartPromptResumeTail(message);
    });
  });
  const session = await svc.get(sessionId);
  if (session) svc.hub.broadcast({ type: "session.updated", session });
}
