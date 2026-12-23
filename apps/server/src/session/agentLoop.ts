/**
 * The model-driven agent turn loop: prompt assembly, streaming, tool rounds, and the post-turn follow-ups that close a turn.
 */
import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  AiProvider,
  ComputerUseToolName,
  LocusConfig,
  TraceEvent,
  TaskItem,
  ToolCall,
} from "@locus/shared";
import {
  usageSince,
  isCanvasSession,
  isCodingLoopSession,
  isDesignSession,
  isGameSession,
  isAssetSession,
  isReviewSession,
  isProjectToolName,
  isProjectSession,
  isGuestReady,
  isMutatingBrowserTool,
  turnUserPrompt,
  spawnAgentRunsInParallel,
  isCursorProvider,
  isCursorCliProvider,
  isClaudeCodeProvider,
  isCodexCliProvider,
  isKiroCliProvider,
  isGenericCliProvider,
  resolveAssetBuild,
  redactText,
  stripSensitiveListing,
  wrapHostileToolOutput,
  canonicalToolCall,
  toolResultForCall,
  CANCELLED_TURN_NOTE,
  sessionKind,
  sessionRuntime,
  sessionLiveChrome,
  workerComputeUsd,
  configuredToolsForRuntime,
  isBlenderScriptCall,
  toolNeedsApproval,
  toolNeedsGuest,
  compactMessages,
  foldOldTurns,
  messageChars,
  shouldAttemptLlmCompact,
  slimToolContent,
  fileMentions,
  sessionVision,
  sessionWebSearch,
  agentRoundLimit,
  DEFAULT_CHARS_PER_TOKEN,
  estimateTokensFromChars,
  toolSchemaChars,
  isLocalOpenAiBase,
  isMcpToolName,
  isMcpMetaToolName,
  isAskUserToolName,
  isRequestIntegrationToolName,
  parseIntegrationSetupArgs,
  integrationKindConnected,
  integrationSetupOutcome,
  INTEGRATION_KINDS,
  planFromAssistant,
  planFromTurnTasks,
  planFromCursorToolCalls,
  shouldFinishCursorPlanTurn,
  tasksTrackedThisTurn,
  isPlanReadTool,
  formatCompactNotice,
  PROJECT_MEMBER_TOOLS,
  resolveUsageRates,
  composePersonaInstructions,
  isCoordinatorHubRole,
  parseSessionSurface,
  isSwarmTeamToolName,
  formatSkillPrompt,
  formatSkillCatalog,
  mergeSkills,
  sessionRepoCheckouts,
  isIntegrationToolName,
  automationAllowsIntegration,
  formatPluginCatalog,
  applySlackPostApprovalText,
  applyBrainBriefApprovalBody,
  canvasHtmlIncomplete,
  canvasLooksWiped,
  canvasHtmlUnchanged,
  gameFollowUpMissingFromCanvas,
  looksPlayableGame,
  looksDryGame,
  looksUnwiredAsset,
  looksPlaceholderAsset,
  codeRenameRefusal,
  sessionOffersHostSessions,
  looksLikeUnusedLinkedAssets,
  resolveDesignSystem,
  resolveAssetStyle,
  resolveGameStyle,
  type ExtraToolDef,
  openDesignPins,
} from "@locus/shared";
import { mockAssistantReply, EMPTY_MODEL_REPLY, mockChunks } from "./sessionMockLlm.js";
import { compactLoopWallNotes } from "./sessionBootNotes.js";
import {
  llmResponseDetail,
  llmResponseText,
  parkedStatus,
  reviewTurnEndArgs,
  sessionRulesChars,
} from "./sessionTurnHelpers.js";
import {
  buildSystemPromptParts,
  formatProviderError,
  hasUsableKey,
  runChatTurn,
} from "@locus/providers";
import { configSecretValues } from "../core/redact.js";
import { riskGatedPolicy } from "./riskGate.js";
import { loadWorkspaceRules } from "../workspace/workspaceMeta.js";
import { saveFailedEval } from "./traces.js";
import {
  approvalToolOutcome,
  decideAfterModelRound,
  decideAfterToolRound,
  hideHarvestedCanvasChat,
  impliedToolCallsFromReply,
  freezePromptTools,
  cachedTurnAllowedTools,
  parentExtraTools,
  stablePromptExtraTools,
  parentModelToolChoice,
  canonicalToolName,
  parentToolKind,
  planToolRefusal,
  runParentToolCalls,
  calledPlaywright,
  calledFakeGamePlaytest,
  calledFakeAssetPlaytest,
  calledHudOnlyGamePlaytest,
  wroteLiveCanvas,
  refundLastRoundSlot,
} from "./agentTurn.js";
import {
  applyPlannedNudge,
  emptyTurnNudgeCounts,
  planModelNudge,
  planToolNudge,
} from "./turnNudge.js";
import {
  assemblePrompt,
  checkBudget,
  providerRoundTimeoutMs,
  taskSpendNow,
  formatWorkingState,
  sessionWorkingState,
  formatSubscriptionsPrompt,
  sessionOffersRemember,
  sessionOffersBrain,
  taskListFromPlan,
  isParallelSafeToolCall,
  sessionAutonomy,
  resolveSpendCapUsd,
  isPublishTool,
  isTestGatePromptMessage,
  parseTestGateAnswer,
  type TestGateChoice,
  pickFixableFailure,
  looksHostFallbackCanvas,
  looksGenericDesign,
  firedNudgeCounts,
  foldCodingVerifyFlags,
  nudgesOffFromEnv,
  nudgesOffList,
  wroteAgentCanvas,
  MAX_CANVAS_NUDGES,
  looksLikeOpsPrompt,
  isOpsProgressTool,
  isWorkspaceSearchTool,
  parseReviewSessionVerdict,
  shouldApplyReviewVerdict,
  isReviewProgressTool,
  sawNoRepoAttached,
  forgeToolNameFromCall,
  redactedTraceArgs,
} from "@locus/shared";
import { WorkerCliDisconnectError } from "./workerCliConnection.js";
import {
  offlineProjectProvider,
  offlineProjectTool,
  offlineProviderFetch,
} from "../projects/offlineProject.js";
import { now, type SessionInternals } from "./sessionInternals.js";
import { readBlenderScript } from "../blender/runner.js";
import { providerRetryNote, showTurnStatus } from "./turnUsage.js";
import { reportedWindows } from "./reportedWindows.js";

export async function runAgentLoop(
  svc: SessionInternals,
  sessionId: string,
  userText: string,
  abort: AbortController,
  epoch: number,
  planTurn = false,
  focusPath?: string,
): Promise<void> {
  let lastReplyId = "";
  let usedAllRounds = false;
  const nudges = emptyTurnNudgeCounts();
  let canvasMutatedThisTurn = false;
  let approvals = 0;
  let searchRounds = 0;
  let calledOps = false;
  let mutatedThisTurn = false;
  let verifiedThisTurn = false;
  let verifyFailedThisTurn = false;
  let calledPlaywrightThisTurn = false;
  let calledReview = false;
  let forgeUnavailable = false;
  let workerInterrupted = false;
  const namedOps = looksLikeOpsPrompt(userText);
  const startedAtMs = Date.now();
  const turnId = `${epoch}`;
  svc.turnSubagents.set(sessionId, 0);
  svc.turnStartedAt.set(sessionId, startedAtMs);
  const stale = () => svc.turnEpoch.get(sessionId) !== epoch;
  const stop = () => stale() || abort.signal.aborted;
  try {
    const bootConfig = await svc.store.loadConfig();
    const session0 = await svc.require(sessionId);
    // The spend cap is per turn, but session.usage and compute time run for the whole session.
    const usageAtStart = session0.usage;
    const computeUsdAtStart = workerComputeUsd(
      session0,
      (bootConfig.workers ?? []).find((row) => row.id === session0.backendId),
    );
    /** This turn's spend, time and rounds against its caps (model and CLI rounds alike). */
    const turnBudgetVerdict = (
      session: AgentSession,
      config: LocusConfig,
      provider: AiProvider | undefined,
      round: number,
    ) =>
      checkBudget(
        taskSpendNow({
          startedAtMs,
          round: round + 1,
          usage: usageSince(session.usage, usageAtStart),
          rates: resolveUsageRates(provider, session.model),
          subagents: svc.turnSubagents.get(sessionId) ?? 0,
          computeUsd: Math.max(
            0,
            workerComputeUsd(
              session,
              (config.workers ?? []).find((row) => row.id === session.backendId),
            ) - computeUsdAtStart,
          ),
        }),
        {
          maxUsd: resolveSpendCapUsd(
            sessionAutonomy(session.autonomy, config.advanced.autonomy),
            session.maxUsd,
            config.advanced.maxUsdPerTurn,
          ),
          maxMs: session.maxMs ?? config.advanced.maxMsPerTurn,
          maxRounds: agentRoundLimit(config.advanced.maxAgentRounds),
        },
      );
    /** Stop a CLI agent's nudge rounds on the same caps the model loop uses. */
    const cliBudgetStop = async (round: number): Promise<boolean> => {
      const session = await svc.require(sessionId);
      const config = await svc.store.loadConfig();
      const provider = config.providers.find((p) => p.id === session.providerId);
      const verdict = turnBudgetVerdict(session, config, provider, round);
      if (!verdict.ok) {
        await svc.reportBudgetStop(sessionId, turnId, round, session, verdict.message);
        return true;
      }
      return svc.stopForDailyBudget(sessionId, turnId, round);
    };
    let verifyOptsPromise: Promise<{ verifyCommands: string[] }> | undefined;
    const verifyOpts = () => (verifyOptsPromise ??= svc.codingVerifyOptions(session0));
    const taskListAtPlanStart = (session0.taskList ?? []).map((row) => ({ ...row }));
    if (session0.offline) offlineProjectProvider(bootConfig, session0.providerId);
    const cursorProvider = bootConfig.providers.find((p) => p.id === session0.providerId);
    const cursorCloud = Boolean(cursorProvider && isCursorProvider(cursorProvider));
    const cursorCli = Boolean(cursorProvider && isCursorCliProvider(cursorProvider));
    const claudeCode = Boolean(cursorProvider && isClaudeCodeProvider(cursorProvider));
    const codexCli = Boolean(cursorProvider && isCodexCliProvider(cursorProvider));
    const kiroCli = Boolean(cursorProvider && isKiroCliProvider(cursorProvider));
    const genericCli = Boolean(cursorProvider && isGenericCliProvider(cursorProvider));
    if (!planTurn && !cursorCloud) {
      await svc.startGuestIfNeeded(sessionId);
      await svc.waitForGuestIfStarting(sessionId, abort);
      await svc.cloneRepoIfNeeded(sessionId);
      await svc.syncChatAttachments(sessionId);
    }
    if (stop()) return;
    await svc.traces.write({
      t: now(),
      kind: "turn.start",
      sessionId,
      turnId,
      detail: userText.slice(0, 500),
    });
    if (!planTurn) await svc.design.beginTurn(sessionId).catch(() => undefined);
    if (await svc.stopForDailyBudget(sessionId, turnId, 0)) return;
    if (cursorCloud) {
      lastReplyId = await svc.runCursorCloudTurn({
        sessionId,
        userText,
        abort,
        turnId,
        planTurn,
        stop,
      });
      if (!stop()) {
        await svc.finishPlanTurnIfNeeded(sessionId, lastReplyId, planTurn, taskListAtPlanStart);
      }
      if (!stop() && !planTurn) await svc.design.finishTurn(sessionId);
      return;
    }
    // Before CLI turns too: they drive the guest through Locus tools, so a failed
    // container start must stop the turn instead of letting the agent run blind.
    if (!planTurn && !stop()) {
      const booted = await svc.require(sessionId);
      const docker = sessionRuntime(booted) === "docker";
      const machine = booted.vmId ? svc.getMachine(booted.vmId) : undefined;
      const expectedGuest = docker || Boolean(booted.vmId) || svc.guestBoot.hasInflight(sessionId);
      if (expectedGuest && !isGuestReady(machine?.status)) {
        const detail = booted.error || machine?.error;
        await svc.appendMessage(sessionId, {
          id: randomUUID(),
          role: "system",
          content: docker
            ? `The container did not become ready, so this turn did not run.${detail ? ` ${detail}` : ""}`
            : `The VM did not become ready, so this turn did not run.${detail ? ` ${detail}` : " Start it from the toolbar and send the prompt again."}`,
          createdAt: now(),
        });
        return;
      }
    }
    if (cursorCli || claudeCode || codexCli || kiroCli || genericCli) {
      lastReplyId = await svc.runHostCliTurn({
        sessionId,
        userText,
        abort,
        turnId,
        planTurn,
        stop,
        kind: cursorCli
          ? "cursor"
          : claudeCode
            ? "claude"
            : kiroCli
              ? "kiro"
              : genericCli
                ? "generic"
                : "codex",
        budgetStop: cliBudgetStop,
      });
      if (!stop()) {
        await svc.finishPlanTurnIfNeeded(sessionId, lastReplyId, planTurn, taskListAtPlanStart);
      }
      if (!stop() && !planTurn) await svc.design.finishTurn(sessionId);
      return;
    }
    if (!planTurn && isGameSession(await svc.require(sessionId))) {
      const prefix = await svc.primeGameTurn(sessionId, userText);
      await svc.appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: prefix,
        hidden: true,
        createdAt: now(),
      });
    } else if (!planTurn && isAssetSession(await svc.require(sessionId))) {
      await svc.snapshotStudioBaseline(sessionId);
      const prefix = await svc.primeAssetTurn(sessionId, userText);
      await svc.appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: prefix,
        hidden: true,
        createdAt: now(),
      });
    } else if (!planTurn && isDesignSession(await svc.require(sessionId))) {
      const prefix = await svc.primeDesignTurn(sessionId);
      await svc.appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: prefix,
        hidden: true,
        createdAt: now(),
      });
    }
    const opened = await svc.store.loadConfig();
    const MAX_ROUNDS = agentRoundLimit(opened.advanced.maxAgentRounds);
    const mentionFocus = fileMentions(userText)[0];
    const repoFocus = mentionFocus || focusPath;
    let turnMemories: ReturnType<typeof svc.sessionMemoryPrompt> | undefined;
    let turnRepoMap: ReturnType<typeof svc.repoMapPrefix> | undefined;
    let advertisedPromptTools: Array<{ name: string; description: string }> | undefined;
    let advertisedExtraTools: ExtraToolDef[] | undefined;
    for (let round = 0; MAX_ROUNDS == null || round < MAX_ROUNDS; round++) {
      if (stop()) break;
      if (!planTurn) await svc.pollBackgroundProcesses(sessionId);
      let session = await svc.require(sessionId);
      // Finish the current tool batch before pausing. Stop and turn replacement still cancel the wait.
      if (session.pauseAfterRound) {
        showTurnStatus(svc, sessionId, "Paused between model rounds");
        while (!stop() && session.pauseAfterRound) {
          await new Promise<void>((resolve) => setTimeout(resolve, 500));
          if (!stop()) session = await svc.require(sessionId);
        }
        if (stop()) break;
        svc.clearThinking(sessionId);
      }

      const vm = session.vmId ? svc.getMachine(session.vmId) : undefined;
      const config = await svc.store.loadConfig();
      const provider = session.offline
        ? offlineProjectProvider(config, session.providerId)
        : config.providers.find((p) => p.id === session.providerId);
      const guestReady = isGuestReady(vm?.status);
      const runtime = sessionRuntime(session);
      const toolsReady = runtime === "host" || guestReady;
      const allTools = configuredToolsForRuntime(session.os, runtime, config.integrations).filter(
        (t) => {
          if (session.offline && !offlineProjectTool(t.name, isProjectSession(session)))
            return false;
          if (session.allowedTools?.length && !session.allowedTools.includes(t.name)) return false;
          if (isIntegrationToolName(t.name) && !automationAllowsIntegration(session, t.name))
            return false;
          if (isProjectToolName(t.name)) {
            if (isProjectSession(session)) return true;
            if (!session.projectId) return false;
            return (PROJECT_MEMBER_TOOLS as readonly string[]).includes(t.name);
          }
          if (isSwarmTeamToolName(t.name)) {
            if (session.compare || parseSessionSurface(session.surface) !== "swarm") return false;
            if (t.name === "team_add_teammate") {
              return isCoordinatorHubRole(session.persona?.hubRole) || isProjectSession(session);
            }
            return true;
          }
          return true;
        },
      );
      const tools = allTools.filter((t) => {
        if (planTurn && !isPlanReadTool(t.name) && t.name !== "exec" && t.name !== "powershell")
          return false;
        if (!toolsReady && toolNeedsGuest(t.name)) return false;
        return true;
      });
      const policy = await riskGatedPolicy(
        svc.store,
        session,
        config,
        svc.policyFor(session, config),
      );
      const timeCap = session.maxMs ?? config.advanced.maxMsPerTurn;
      const verdict = turnBudgetVerdict(session, config, provider, round);
      if (!verdict.ok) {
        await svc.reportBudgetStop(sessionId, turnId, round, session, verdict.message);
        break;
      }
      if (round > 0 && (await svc.stopForDailyBudget(sessionId, turnId, round))) break;
      // Loaded once per round: the design-kit lookup below reuses it.
      const repoSkillRows = await svc.repoSkills(session);
      const skills = mergeSkills(config.skills, repoSkillRows);
      // The canvas does not change between prompt assembly and the model call; read it once.
      let roundCanvas: Promise<string | null> | undefined;
      const readRoundCanvas = () =>
        (roundCanvas ??= svc.design
          .readCanvas(sessionId)
          .then((row) => row.html)
          .catch(() => null));
      const allowAskUser = !session.automationId && !svc.inSubagent.has(sessionId);
      const mcpPromptTools = svc.mcp.promptTools(sessionId).filter((t) => {
        if (session.automationId) {
          if (isMcpMetaToolName(t.name)) return (session.allowedMcpTools ?? []).length > 0;
          return (session.allowedMcpTools ?? []).includes(t.name);
        }
        if (session.allowedTools?.length && !session.allowedTools.includes(t.name)) {
          if (isMcpMetaToolName(t.name) && session.allowedTools.some((name) => isMcpToolName(name)))
            return true;
          return false;
        }
        return true;
      });
      const extraInput = {
        planTurn,
        isDesign: isCanvasSession(session),
        isProject: isProjectSession(session),
        isHost: sessionOffersHostSessions(session),
        inSubagent: svc.inSubagent.has(sessionId),
        webSearch: sessionWebSearch(session),
        hasSkills: skills.length > 0,
        allowAskUser,
        persistMemory: sessionOffersRemember(session),
        offerBrain: sessionOffersBrain(session),
        mcpTools: mcpPromptTools,
        pluginTools: svc.pluginPromptTools(session, config),
        codeIntel: !isCanvasSession(session),
        codeRename: !codeRenameRefusal({
          runtime: sessionRuntime(session),
          worker: svc.isWorkerSession(session),
          kind: session.kind,
          allowedTools: session.allowedTools,
        }),
      };
      const extraFrozen = freezePromptTools(advertisedExtraTools, parentExtraTools(extraInput));
      advertisedExtraTools = extraFrozen.advertised;
      const extraTools = session.offline
        ? extraFrozen.tools.filter((tool) =>
            offlineProjectTool(tool.name, isProjectSession(session)),
          )
        : extraFrozen.tools;
      // Memories and the repo map sit in the cached prompt prefix. Reloading them each round
      // re-wrote the whole cache after every `remember` or file write; the model already knows
      // what it saved or changed this turn, so keep the turn-start copies.
      const memories = await (turnMemories ??= svc.sessionMemoryPrompt(session));
      const rules = await loadWorkspaceRules(svc.repoContextRoot(session));
      const pins = openDesignPins(session.designPins)
        .map((pin) => `- ${pin.selector}${pin.text ? `: ${pin.text}` : ""} (${pin.viewport})`)
        .join("\n");
      const designSystem = isDesignSession(session)
        ? resolveDesignSystem(session.designSystemId, await svc.store.loadDesignSystems())
        : undefined;
      const assetStyle = isAssetSession(session)
        ? resolveAssetStyle(session.assetStyleId, await svc.store.loadAssetStyles())
        : undefined;
      const gameStyle = isGameSession(session)
        ? resolveGameStyle(session.gameStyleId, await svc.store.loadGameStyles())
        : undefined;
      const assetBuild = isAssetSession(session)
        ? resolveAssetBuild(session.assetBuild)
        : undefined;
      let kitSkill = "";
      if (designSystem?.kit?.skillName) {
        const hit = repoSkillRows.find((row) => row.name === designSystem.kit?.skillName);
        if (hit) kitSkill = formatSkillPrompt(hit).slice(0, 12_000);
      }
      const promptToolsRaw = [
        ...allTools,
        ...stablePromptExtraTools(extraInput),
        ...mcpPromptTools,
      ];
      const frozen = freezePromptTools(advertisedPromptTools, promptToolsRaw);
      advertisedPromptTools = frozen.advertised;
      const promptParts = buildSystemPromptParts({
        // This loop always sends native tool schemas (Anthropic / OpenAI-compatible engines).
        nativeToolSchemas: true,
        os: session.os,
        runtime,
        kind: sessionKind(session),
        dockerImage: session.dockerImage,
        vmStatus: vm?.status,
        repoUrl: session.repo?.url,
        repoRef: session.repo?.ref,
        repos: sessionRepoCheckouts(session),
        tools: frozen.tools,
        instructions: composePersonaInstructions(session.instructions, session.persona, {
          surface: session.surface,
        }),
        rules,
        playbook: session.playbook,
        palette: session.palette,
        paletteOff: session.paletteOff,
        designSystem,
        assetStyle,
        gameStyle,
        assetBuild,
        kitSkill,
        skillCatalog: formatSkillCatalog(skills),
        pluginCatalog: session.offline ? undefined : formatPluginCatalog(config.integrationPlugins),
        mcpCatalog: session.offline ? undefined : svc.mcp.connectorCards(sessionId),
        vision: sessionVision(session),
        webSearch: sessionWebSearch(session),
        liveChrome: sessionLiveChrome(session),
        plan: planTurn,
        memories,
        persistMemory: sessionOffersRemember(session),
        brainHint: sessionOffersBrain(session),
        designPins: pins,
        automation: Boolean(session.automationId),
        mcpAutoAllow: Boolean(session.automationId && session.allowedMcpTools?.length),
        model: session.model,
        autonomy: sessionAutonomy(session.autonomy, config.advanced.autonomy),
        defaultSubagent: session.defaultSubagent,
        linkedAssets: await svc.linkedAssetsPrompt(session),
      });
      const system =
        promptParts.stable +
        "\nFor a user choice you may offer a fenced locus-form JSON block with a question string and an options array of strings, or a steps array of strings for a checklist. Never request secrets or treat a form as tool approval.";

      const replyId = randomUUID();
      lastReplyId = replyId;
      let thoughtThisRound = false;
      if (stop()) break;
      await svc.appendMessage(sessionId, {
        id: replyId,
        role: "assistant",
        replyModel: session.model,
        replyProviderId: session.providerId,
        content: "",
        createdAt: now(),
      });

      const compacted = compactMessages(
        await svc.hydrateScreenshots(
          sessionId,
          (await svc.require(sessionId)).messages.filter(
            (m) => m.id !== replyId && !m.compact && !isTestGatePromptMessage(m),
          ),
          sessionVision(session),
        ),
        {
          vision: sessionVision(session),
          maxShots: session.visionFrames ?? 1,
        },
      );
      const workingState = sessionWorkingState(session);
      let projectContext = "";
      if (session.projectId && svc.projects) {
        try {
          projectContext = await svc.projects.contextPrompt(session.projectId);
        } catch {
          /* deleted or unreadable project */
        }
      }
      const workingText = [
        formatWorkingState(workingState),
        formatSubscriptionsPrompt(session.subscriptions),
        projectContext,
      ]
        .filter(Boolean)
        .join("\n\n");
      const repoMap = isProjectSession(session)
        ? undefined
        : await (turnRepoMap ??= svc.repoMapPrefix(session, userText, repoFocus));
      const charsPerToken = session.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
      if (provider && (!session.offline || isLocalOpenAiBase(provider.baseUrl))) {
        // Ollama / LM Studio / OpenRouter say how large the window really is (cached per model).
        await reportedWindows.refresh(
          provider,
          session.model,
          (input, init) => svc.fetchFn(input, init),
          isLocalOpenAiBase(provider.baseUrl),
        );
      }
      const { window, reserved, budget, windowSource } = svc.contextBudgetFor(session, provider, {
        compactAt: config.advanced.compactAt,
      });
      // Everything that rides in front of the conversation: system text, repo map, native tool
      // schemas, working state, and the volatile prompt section. Leaving the schemas out let the
      // conversation take tokens the tools already used, and the fold triggered a round late.
      const prefixTokens = estimateTokensFromChars(
        system.length +
          (repoMap?.length ?? 0) +
          toolSchemaChars([...tools, ...extraTools]) +
          workingText.length +
          (promptParts.volatile?.length ?? 0),
        charsPerToken,
      );
      const folded = foldOldTurns(compacted, budget, {
        workingState,
        charsPerToken,
        prefixTokens,
        measuredInputTokens: session.context?.measured ? session.context.used : undefined,
        inspectedFiles: session.inspectedFiles,
      });
      if (
        folded.inspectedFiles &&
        folded.inspectedFiles.join("\0") !== (session.inspectedFiles ?? []).join("\0")
      ) {
        await svc.patch(sessionId, { inspectedFiles: folded.inspectedFiles });
      }
      let compactBody = folded.note;
      let compactSource: "llm" | "heuristic" | undefined;
      const throughMessageId = folded.dropped?.at(-1)?.id;
      const reuse =
        folded.note &&
        throughMessageId &&
        session.compactSummary?.throughMessageId === throughMessageId
          ? session.compactSummary
          : undefined;
      if (reuse) {
        // Same messages dropped as last time: keep that summary, no model call or new notice.
        if (reuse.source === "llm") compactBody = reuse.body;
        compactSource = reuse.source;
      } else if (folded.note) {
        compactSource = "heuristic";
        if (
          !session.offline &&
          folded.dropped &&
          shouldAttemptLlmCompact(folded.dropped) &&
          provider &&
          hasUsableKey(provider.apiKey, provider.baseUrl, provider.kind) &&
          !stop()
        ) {
          const llmNote = await svc.tryLlmCompact({
            session,
            provider,
            dropped: folded.dropped,
            workingState,
            inspectedFiles: folded.inspectedFiles,
            abort,
          });
          if (llmNote) {
            compactBody = llmNote;
            compactSource = "llm";
          }
        }
        await svc.traces.write({
          t: now(),
          kind: "compact",
          sessionId,
          turnId,
          round,
          inputTokens: folded.beforeTokens,
          outputTokens: folded.afterTokens,
          detail: compactBody,
          args: {
            beforeTokens: folded.beforeTokens,
            afterTokens: folded.afterTokens,
            source: compactSource,
          },
        });
        const notice = {
          dropped: folded.dropped?.length ?? 0,
          beforeTokens: folded.beforeTokens,
          afterTokens: folded.afterTokens,
          source: compactSource,
        };
        await svc.patch(sessionId, {
          lastCompact: notice,
          ...(throughMessageId && compactBody
            ? { compactSummary: { throughMessageId, body: compactBody, source: compactSource } }
            : {}),
        });
        await svc.appendMessage(sessionId, {
          id: randomUUID(),
          role: "system",
          content: formatCompactNotice(notice),
          compact: notice,
          createdAt: now(),
        });
      }
      const compactNote = [
        promptParts.volatile,
        compactBody,
        verdict.warn && verdict.message ? verdict.message : "",
        compactLoopWallNotes({
          canvasSnapshot:
            !planTurn && isCanvasSession(session) ? await svc.liveCanvasSnapshot(session) : "",
          canvasNudges: nudges.canvasNudges,
          canvasIncompleteNudges: nudges.canvasIncompleteNudges,
          designMutateNudges: nudges.designMutateNudges,
          gamePlaywrightNudges: nudges.gamePlaywrightNudges,
          gameUnplayableNudges: nudges.gameUnplayableNudges,
          designQualityNudges: nudges.designQualityNudges,
          hostFallback:
            !planTurn && isCanvasSession(session)
              ? looksHostFallbackCanvas(await readRoundCanvas())
              : false,
          unusedLinkedAssetNudges: nudges.unusedLinkedAssetNudges,
          unusedAssetSlugs: (session.assetRefs ?? []).map((row) => row.slug),
          gameJuiceNudges: nudges.gameJuiceNudges,
          assetSculptNudges: nudges.assetSculptNudges,
          adherenceNote: nudges.adherenceNudges ? (svc.canvasAdherence.get(sessionId) ?? "") : "",
          gameWipeNudges: nudges.gameWipeNudges,
          searchWanderNudges: nudges.searchWanderNudges,
          verifyNudges: nudges.verifyNudges,
          reviewVerdictNudges: nudges.reviewVerdictNudges,
          reviewRoutingNudges: nudges.reviewRoutingNudges,
          opsRoutingNudges: nudges.opsRoutingNudges,
          isAsset: isAssetSession(session),
          isDesignOnly:
            isDesignSession(session) && !isGameSession(session) && !isAssetSession(session),
        }),
      ]
        .filter(Boolean)
        .join("\n\n");
      const assembled = assemblePrompt({
        system,
        repoMap,
        workingState: workingText,
        compactNote,
        brain:
          sessionOffersBrain(session) && svc.brain
            ? await svc
                .brainScope(session)
                .then((scope) => svc.brain?.orient(scope))
                .catch(() => "")
            : undefined,
        messages: folded.messages,
      });
      const promptContext = await svc.recordPromptContext(sessionId, assembled, {
        nativeToolSchemas: true,
        window,
        reserved,
        windowSource,
        providerKind: provider?.kind,
        charsPerToken,
        tools: [...tools, ...extraTools],
        rulesChars: sessionRulesChars({
          instructions: composePersonaInstructions(session.instructions, session.persona, {
            surface: session.surface,
          }),
          playbook: session.playbook,
          memories,
          pins,
          rules,
        }),
        skillsChars: kitSkill.length,
        conversationChars:
          workingText.length +
          compactNote.length +
          assembled.messages.reduce((n, message) => n + messageChars(message), 0),
      });
      await svc.traces.write({
        t: now(),
        kind: "llm.request",
        sessionId,
        turnId,
        round,
        name: session.model,
        detail: assembled.system.slice(0, 200),
      });
      const canvasHtml = isCanvasSession(session) && guestReady ? await readRoundCanvas() : null;
      // Game checks read index.html plus the scripts it boots, so a loop in game.js still counts.
      const gameHtml = isGameSession(session) ? await svc.gameSource(sessionId, canvasHtml) : null;
      const roundReview =
        isGameSession(session) && guestReady && !planTurn
          ? await svc.studioGameReview(session, canvasHtml)
          : undefined;
      const canvasEmpty = isCanvasSession(session) && guestReady && !canvasHtml?.trim();
      const canvasIncomplete =
        isCanvasSession(session) && guestReady && canvasHtmlIncomplete(canvasHtml);
      const remainingMs =
        timeCap != null && timeCap > 0
          ? providerRoundTimeoutMs(timeCap, Date.now() - startedAtMs)
          : undefined;
      const streamAbort = new AbortController();
      svc.llmStreamAborts.set(sessionId, streamAbort);
      const onTurnAbort = () => streamAbort.abort();
      abort.signal.addEventListener("abort", onTurnAbort);
      if (abort.signal.aborted) streamAbort.abort();
      const stream =
        provider && hasUsableKey(provider.apiKey, provider.baseUrl, provider.kind)
          ? runChatTurn(
              (req) =>
                svc.chatEngine(
                  req,
                  session.offline ? offlineProviderFetch(svc.fetchFn) : undefined,
                ),
              {
                provider,
                model: session.model,
                system: assembled.system,
                cacheBlocks: assembled.cacheBlocks,
                volatilePrefix: assembled.volatilePrefix,
                messages: assembled.messages,
                guestOs: session.os,
                runtime,
                allowedTools: cachedTurnAllowedTools({
                  planTurn,
                  planToolNames: [...tools.map((t) => t.name), ...extraTools.map((t) => t.name)],
                  sessionAllowedTools: session.offline
                    ? tools.map((tool) => tool.name)
                    : session.allowedTools,
                }),
                extraTools,
                signal: streamAbort.signal,
                ...(parentModelToolChoice({
                  canvasEmpty,
                  canvasIncomplete,
                  canvasNudges: nudges.canvasNudges,
                  canvasIncompleteNudges: nudges.canvasIncompleteNudges,
                  designMutateNudges: nudges.designMutateNudges,
                  isDesign: isCanvasSession(session),
                  guestReady,
                  planTurn,
                  canvasMutatedThisTurn,
                  calledPlaywrightThisTurn,
                  gamePlaywrightNudges: nudges.gamePlaywrightNudges,
                  isCoding: isCodingLoopSession(session),
                  mutatedThisTurn,
                  verifiedThisTurn,
                  verifyNudges: nudges.verifyNudges,
                  searchWanderNudges: nudges.searchWanderNudges,
                  genericDesign:
                    isDesignSession(session) &&
                    !isGameSession(session) &&
                    !isAssetSession(session) &&
                    looksGenericDesign(canvasHtml),
                  hostFallback: isCanvasSession(session) && looksHostFallbackCanvas(canvasHtml),
                  designQualityNudges: nudges.designQualityNudges,
                  isGame: isGameSession(session),
                  isAsset: isAssetSession(session),
                  dryGame: isGameSession(session) && looksDryGame(gameHtml),
                  gameJuiceNudges: nudges.gameJuiceNudges,
                  gameReviewIssues: Boolean(roundReview),
                  gameReviewNudges: nudges.gameReviewNudges,
                  placeholderAsset: isAssetSession(session) && looksPlaceholderAsset(canvasHtml),
                  assetSculptNudges: nudges.assetSculptNudges,
                  adherenceIssues: svc.canvasAdherence.has(sessionId),
                  adherenceNudges: nudges.adherenceNudges,
                  unusedLinkedAssets:
                    isGameSession(session) &&
                    looksLikeUnusedLinkedAssets(
                      gameHtml,
                      (session.assetRefs ?? []).map((row) => row.slug),
                    ),
                  unusedLinkedAssetNudges: nudges.unusedLinkedAssetNudges,
                  gameUnplayable: isGameSession(session) && !looksPlayableGame(gameHtml),
                  assetUnwired: isAssetSession(session) && looksUnwiredAsset(canvasHtml),
                  gameUnplayableNudges: nudges.gameUnplayableNudges,
                  isReview: isReviewSession(session),
                  calledReview,
                  forgeUnavailable,
                  reviewRoutingNudges: nudges.reviewRoutingNudges,
                })
                  ? { toolChoice: "required" as const }
                  : {}),
              },
              {
                ...(remainingMs != null ? { timeoutMs: remainingMs } : {}),
                promptTokens: promptContext.used,
                contextWindow: promptContext.window,
                hasImages: assembled.messages.some((message) => Boolean(message.screenshotBase64)),
                onRetry: ({ attempt, delayMs, error, reason }) => {
                  void svc.traces.write({
                    t: now(),
                    kind: "llm.retry",
                    sessionId,
                    turnId,
                    round,
                    detail: `${attempt} ${delayMs}ms ${error instanceof Error ? error.message : "retry"}`,
                  });
                  showTurnStatus(svc, sessionId, providerRetryNote({ attempt, delayMs, reason }));
                  // Reasoning from the failed attempt already streamed; mark where the retry starts.
                  if (thoughtThisRound) {
                    thoughtThisRound = false;
                    void svc.appendThinking(
                      sessionId,
                      replyId,
                      "\n\n— Retried after a provider error —\n\n",
                    );
                  }
                },
              },
            )
          : mockChunks(mockAssistantReply(userText, session, vm?.status, planTurn));

      const toolCalls: ToolCall[] = [];
      try {
        for await (const ev of stream) {
          if (stop()) break;
          if (ev.type === "reasoning" && ev.text) {
            thoughtThisRound = true;
            await svc.appendThinking(sessionId, replyId, ev.text);
          }
          if (ev.type === "text" && ev.text) {
            svc.clearThinking(sessionId);
            await svc.appendDelta(sessionId, replyId, ev.text);
          }
          if (ev.type === "usage") await svc.applyUsage(sessionId, replyId, ev);
          if (ev.type === "tool_call_delta") {
            svc.design.paintStreaming(sessionId, canonicalToolName(ev.name), ev.argumentsRaw);
            continue;
          }
          if (ev.type === "tool_call") {
            const mapped = canonicalToolCall(ev.name, ev.arguments ?? {});
            toolCalls.push({
              id: ev.id,
              name: mapped.name,
              arguments: mapped.arguments,
              startedAt: now(),
            });
          }
        }
      } catch (err) {
        if (stop()) break;
        if (await svc.hasSteerAfter(sessionId, replyId)) {
          nudges.emptyRetries = 0;
          continue;
        }
        const message = formatProviderError(err);
        await svc.traces.write({
          t: now(),
          kind: "error",
          level: "error",
          sessionId,
          turnId,
          round,
          detail: message,
        });
        await svc.appendDelta(
          sessionId,
          replyId,
          `\n\n${message}${await svc.turnRecoveryFooter(sessionId)}`,
        );
        break;
      } finally {
        abort.signal.removeEventListener("abort", onTurnAbort);
        if (svc.llmStreamAborts.get(sessionId) === streamAbort) {
          svc.llmStreamAborts.delete(sessionId);
        }
        svc.clearThinking(sessionId);
        await svc.store.flushSession(sessionId).catch(() => undefined);
      }

      await svc.design.flushStreaming(sessionId);
      const replyUsage = (await svc.require(sessionId)).messages.find(
        (m) => m.id === replyId,
      )?.usage;
      if (planTurn) {
        for (const call of toolCalls) {
          const refused = planToolRefusal(call.name, true);
          if (refused) call.error = refused;
        }
      }
      const liveAfterModel = await svc.require(sessionId);
      const modelReview =
        isGameSession(session) && guestReady && !planTurn
          ? await svc.studioGameReview(liveAfterModel, canvasHtml)
          : undefined;
      let replyNow = liveAfterModel.messages.find((m) => m.id === replyId);
      const impliedCalls = impliedToolCallsFromReply({
        planTurn,
        hasToolCalls: toolCalls.length > 0,
        isDesign: isCanvasSession(session),
        guestReady,
        canvasEmpty,
        content: replyNow?.content,
      });
      for (const implied of impliedCalls) {
        toolCalls.push({
          id: randomUUID(),
          name: implied.name,
          arguments: implied.arguments,
          startedAt: now(),
        });
      }
      const harvestedChat =
        replyNow?.content != null
          ? hideHarvestedCanvasChat(replyNow.content, impliedCalls)
          : undefined;
      if (replyNow && harvestedChat != null && harvestedChat !== replyNow.content) {
        await svc.store.mutateSession(sessionId, (current) => {
          const msg = current.messages.find((m) => m.id === replyId);
          if (msg) msg.content = harvestedChat;
        });
        replyNow = { ...replyNow, content: harvestedChat };
      }
      await svc.traces.write({
        t: now(),
        kind: "llm.response",
        sessionId,
        turnId,
        round,
        name: session.model,
        inputTokens: replyUsage?.inputTokens,
        outputTokens: replyUsage?.outputTokens,
        detail: llmResponseDetail(replyNow, toolCalls),
        ...llmResponseText(replyNow),
      });
      const afterModel = decideAfterModelRound({
        toolCallCount: toolCalls.length,
        hasText: Boolean(replyNow?.content.trim()),
        planTurn,
        stopped: stop(),
        emptyRetries: nudges.emptyRetries,
        isDesign: isCanvasSession(session),
        guestReady,
        canvasEmpty,
        canvasIncomplete,
        canvasNudges: nudges.canvasNudges,
        canvasIncompleteNudges: nudges.canvasIncompleteNudges,
        canvasMutatedThisTurn,
        designMutateNudges: nudges.designMutateNudges,
        isGame: isGameSession(session),
        isAsset: isAssetSession(session),
        isReview: isReviewSession(session),
        hasReviewVerdict: Boolean(parseReviewSessionVerdict(liveAfterModel.messages)),
        applyReviewVerdict: shouldApplyReviewVerdict(liveAfterModel.messages),
        reviewVerdictNudges: nudges.reviewVerdictNudges,
        calledReview,
        forgeUnavailable,
        reviewRoutingNudges: nudges.reviewRoutingNudges,
        isCoding: isCodingLoopSession(session),
        mutatedThisTurn,
        verifiedThisTurn,
        verifyNudges: nudges.verifyNudges,
        verifyFailedThisTurn,
        redVerifyNudges: nudges.redVerifyNudges,
        namedOps,
        searchPrompt: turnUserPrompt(liveAfterModel.messages) ?? userText,
        searchRounds,
        searchWanderNudges: nudges.searchWanderNudges,
        calledPlaywrightThisTurn,
        gamePlaywrightNudges: nudges.gamePlaywrightNudges,
        genericDesign:
          isDesignSession(session) &&
          !isGameSession(session) &&
          !isAssetSession(session) &&
          looksGenericDesign(canvasHtml),
        hostFallback: isCanvasSession(session) && looksHostFallbackCanvas(canvasHtml),
        designQualityNudges: nudges.designQualityNudges,
        dryGame: isGameSession(session) && looksDryGame(gameHtml),
        gameJuiceNudges: nudges.gameJuiceNudges,
        gameReviewIssues: Boolean(modelReview),
        gameReviewBlocking: Boolean(modelReview?.review.blocking.length),
        gameReviewNudges: nudges.gameReviewNudges,
        placeholderAsset: isAssetSession(session) && looksPlaceholderAsset(canvasHtml),
        assetSculptNudges: nudges.assetSculptNudges,
        adherenceIssues: svc.canvasAdherence.has(sessionId),
        adherenceNudges: nudges.adherenceNudges,
        unusedLinkedAssets:
          isGameSession(session) &&
          looksLikeUnusedLinkedAssets(
            gameHtml,
            (session.assetRefs ?? []).map((row) => row.slug),
          ),
        unusedLinkedAssetNudges: nudges.unusedLinkedAssetNudges,
        gameUnplayable: isGameSession(session) && !looksPlayableGame(gameHtml),
        assetUnwired: isAssetSession(session) && looksUnwiredAsset(canvasHtml),
        gameUnplayableNudges: nudges.gameUnplayableNudges,
      });
      const modelNudge = planModelNudge(afterModel, {
        isAsset: isAssetSession(session),
        isDesign: isDesignSession(session) && !isGameSession(session) && !isAssetSession(session),
        hostFallback: looksHostFallbackCanvas(canvasHtml),
        unusedSlugs: (session.assetRefs ?? []).map((row) => row.slug),
        adherenceDetail: svc.canvasAdherence.get(sessionId),
        gameReviewDetail: modelReview?.detail,
      });
      if (modelNudge) {
        await applyPlannedNudge(
          {
            traces: svc.traces,
            appendMessage: (id, message) => svc.appendMessage(id, message),
            now,
            dropAssistantMessage: (id, reply) => svc.dropAssistantMessage(id, reply),
          },
          modelNudge,
          {
            sessionId,
            turnId,
            round,
            replyId,
            replyHasThinking: Boolean(replyNow?.thinking?.trim()),
            counts: nudges,
          },
        );
        if (modelNudge.waitGuest) await svc.waitForGuestIfStarting(sessionId, abort);
        if (modelNudge.fillEmpty) {
          await svc.appendDelta(sessionId, replyId, EMPTY_MODEL_REPLY);
          break;
        }
        if (modelNudge.loop === "continue") {
          round -= 1;
          continue;
        }
        if (modelNudge.loop === "break") {
          if (
            modelNudge.steerThenContinue &&
            !stop() &&
            !planTurn &&
            !toolCalls.length &&
            (await svc.hasSteerAfter(sessionId, replyId))
          ) {
            continue;
          }
          break;
        }
      }

      if (!stop() && !planTurn && (await svc.hasSteerAfter(sessionId, replyId))) {
        // Keep the calls the model asked for and tell it they did not run, so it does not assume
        // their results or silently lose the plan when it reads the operator's message.
        if (toolCalls.length) await recordSkippedForSteer(svc, sessionId, replyId, toolCalls);
        continue;
      }

      await svc.store.mutateSession(sessionId, (current) => {
        const msg = current.messages.find((m) => m.id === replyId);
        if (msg) msg.toolCalls = toolCalls;
      });
      svc.hub.broadcast({ type: "session.updated", session: await svc.require(sessionId) });

      const roundPrompt = turnUserPrompt(session.messages);
      await runParentToolCalls(toolCalls, {
        stop,
        stale,
        // Reads run side by side; a write or a call that waits on approval runs on its own.
        // Read-only spawn_agent helpers (explore, review) count as reads, so several run at once;
        // an implement helper runs alone (and the slot gate in toolExecution enforces that too).
        parallel: (call) =>
          (isParallelSafeToolCall(call) ||
            spawnAgentRunsInParallel(call, {
              prompt: roundPrompt,
              sessionDefault: session.defaultSubagent,
            })) &&
          !toolNeedsApproval(call.name, policy, call.arguments),
        now,
        priorResult: async (callId) =>
          toolResultForCall((await svc.require(sessionId)).messages, callId),
        execute: async (call) => {
          try {
            const name = canonicalToolName(call.name);
            if (session.offline && !offlineProjectTool(name, isProjectSession(session))) {
              return { ok: false, output: "Tool unavailable in an offline project" };
            }
            const kind = parentToolKind(name, {
              planTurn,
              needsApproval:
                isAskUserToolName(name) ||
                isRequestIntegrationToolName(name) ||
                toolNeedsApproval(name, policy, call.arguments),
              args: call.arguments,
            });
            if (kind === "planRefuse") {
              return { ok: false, output: planToolRefusal(name, true, call.arguments)! };
            }
            let testGate: TestGateChoice | undefined;
            let approvedScript: string | undefined;
            if (kind === "approval") {
              if (stop()) return undefined;
              if (name === "brain_brief") {
                const prepared = await svc.prepareBrainBrief(sessionId, call.arguments);
                if (!prepared.ok) return { ok: false, output: prepared.output };
                call.arguments = prepared.args;
              }
              if (isBlenderScriptCall(name, call.arguments)) {
                approvedScript = await readBlenderScript(
                  await svc.blenderProjectRoot(sessionId),
                  call.arguments.script,
                );
              }
              approvals += 1;
              const setup = isRequestIntegrationToolName(name)
                ? parseIntegrationSetupArgs(call.arguments)
                : undefined;
              if (isRequestIntegrationToolName(name) && !setup) {
                return {
                  ok: false,
                  output: `request_integration needs kind: one of ${INTEGRATION_KINDS.join(", ")}`,
                };
              }
              if (setup && integrationKindConnected(setup.kind, config.integrations)) {
                return integrationSetupOutcome({
                  kind: setup.kind,
                  decision: "approved",
                  rows: config.integrations,
                });
              }
              if (!isAskUserToolName(call.name) && !setup) {
                try {
                  if (approvedScript !== undefined) {
                    call.result = approvedScript;
                  } else if (
                    isMutatingBrowserTool(name, call.arguments) ||
                    name === "desktop_action"
                  ) {
                    call.result = `Computer action awaiting approval: ${JSON.stringify({ tool: name, effect: call.arguments.effect ?? "unspecified", ref: call.arguments.ref, action: call.arguments.action })}`;
                  } else {
                    const preview = await svc.executeTool(
                      sessionId,
                      { name: "git_diff", args: {} },
                      { ignoreAllowlist: true },
                    );
                    if (preview.ok && preview.output.trim()) {
                      call.result = preview.output.slice(0, 8000);
                    }
                  }
                } catch {
                  /* preview is optional */
                }
              }
              const pending = svc.awaitApproval(sessionId, call.id, abort.signal);
              call.approval = "needed";
              await svc.store.mutateSession(sessionId, (current) => {
                const msg = current.messages.find((m) => m.id === replyId);
                if (msg) msg.toolCalls = toolCalls;
              });
              svc.hub.broadcast({
                type: "session.updated",
                session: await svc.require(sessionId),
              });
              const { decision, answer } = await pending;
              if (stale()) return undefined;
              if (setup) {
                const rows = (await svc.store.loadConfig()).integrations;
                const result = integrationSetupOutcome({ kind: setup.kind, decision, rows });
                call.approval = decision === "approved" ? "approved" : "denied";
                if (result.ok) {
                  // Re-advertise the catalog so the new integration's tools reach the prompt.
                  advertisedPromptTools = undefined;
                  advertisedExtraTools = undefined;
                }
                return result;
              }
              const outcome = approvalToolOutcome({
                askUser: isAskUserToolName(call.name),
                decision,
                answer,
              });
              call.approval = outcome.approval;
              if (outcome.kind !== "run") return outcome.result;
              if (isPublishTool(name)) testGate = parseTestGateAnswer(answer) ?? "run";
              const slackArgs = applySlackPostApprovalText(name, call.arguments, answer);
              const nextArgs = applyBrainBriefApprovalBody(name, slackArgs, answer);
              if (nextArgs) call.arguments = nextArgs;
            }
            return svc.executeTool(
              sessionId,
              {
                name: name as ComputerUseToolName,
                args: call.arguments,
              },
              {
                fence: false,
                toolCallId: call.id,
                ...(testGate ? { testGate } : {}),
                ...(approvedScript !== undefined ? { approvedScript } : {}),
              },
            );
          } catch (err) {
            return { ok: false, output: err instanceof Error ? err.message : "tool failed" };
          }
        },
        hooks: {
          start: async (call) => {
            const publicCall = {
              ...call,
              arguments: redactedTraceArgs(call.arguments ?? {}),
            };
            svc.hub.broadcast({ type: "tool.updated", sessionId, toolCall: publicCall });
            await svc.traces.write({
              t: now(),
              kind: "tool.call",
              sessionId,
              turnId,
              round,
              id: call.id,
              name: call.name,
              args: publicCall.arguments,
            });
          },
          finish: async (call, result) => {
            const sessionNow = await svc.require(sessionId);
            const secrets = configSecretValues(await svc.store.loadConfig());
            const offloaded = await svc.offloadToolOutput(
              sessionNow,
              call.id,
              redactText(stripSensitiveListing(call.name, result.output ?? ""), secrets),
            );
            const output = wrapHostileToolOutput(call.name, offloaded);
            const hooked = { ...result, output };
            call.result = slimToolContent(hooked.output);
            call.error = hooked.ok ? undefined : hooked.output;
            call.failureCategory = hooked.ok ? undefined : result.category;
            call.finishedAt = now();
            svc.hub.broadcast({ type: "tool.updated", sessionId, toolCall: call });
            await svc.traces.write({
              t: now(),
              kind: "tool.result",
              sessionId,
              turnId,
              round,
              id: call.id,
              name: call.name,
              ok: hooked.ok,
              detail: hooked.output,
            });
            await svc.appendMessage(sessionId, {
              id: randomUUID(),
              role: "tool",
              toolCallId: call.id,
              content: slimToolContent(hooked.output ?? ""),
              toolCalls: [{ ...call, arguments: redactedTraceArgs(call.arguments ?? {}) }],
              screenshotBase64: hooked.screenshotBase64,
              recordingName: hooked.recordingName,
              artifactName: hooked.artifactName,
              artifactKind: hooked.artifactKind,
              createdAt: now(),
            });
            if (!planTurn && hooked.ok) await svc.advancePlan(sessionId, call.name);
          },
        },
      });

      if (stop()) break;
      await svc.store.mutateSession(sessionId, (current) => {
        const msg = current.messages.find((m) => m.id === replyId);
        if (msg) msg.toolCalls = toolCalls;
      });
      svc.hub.broadcast({ type: "session.updated", session: await svc.require(sessionId) });
      const afterTools = await svc.require(sessionId);
      const afterConfig = await svc.store.loadConfig();
      const afterProvider = afterConfig.providers.find((p) => p.id === afterTools.providerId);
      const afterVerdict = turnBudgetVerdict(afterTools, afterConfig, afterProvider, round);
      const failed = pickFixableFailure(toolCalls);
      if (toolCalls.some((call) => isOpsProgressTool(call.name))) calledOps = true;
      else if (
        toolCalls.length > 0 &&
        toolCalls.every((call) => isWorkspaceSearchTool(call.name, call.arguments))
      ) {
        searchRounds += 1;
      }
      if (wroteAgentCanvas(toolCalls)) searchRounds = 0;
      ({
        mutated: mutatedThisTurn,
        verified: verifiedThisTurn,
        verifyFailed: verifyFailedThisTurn,
      } = foldCodingVerifyFlags(
        toolCalls,
        {
          mutated: mutatedThisTurn,
          verified: verifiedThisTurn,
          verifyFailed: verifyFailedThisTurn,
        },
        await verifyOpts(),
      ));
      if (
        calledPlaywright(toolCalls) &&
        !(isAssetSession(session) && calledFakeAssetPlaytest(toolCalls)) &&
        !(isGameSession(session) && calledHudOnlyGamePlaytest(toolCalls))
      ) {
        calledPlaywrightThisTurn = true;
      }
      if (wroteLiveCanvas(toolCalls)) canvasMutatedThisTurn = true;
      if (
        toolCalls.some(
          (call) =>
            isReviewProgressTool(call.name) || isReviewProgressTool(forgeToolNameFromCall(call)),
        )
      ) {
        calledReview = true;
      }
      if (sawNoRepoAttached(toolCalls)) forgeUnavailable = true;
      const afterCanvasHtml = isCanvasSession(session)
        ? (await svc.design.readCanvas(sessionId).catch(() => ({ html: null }))).html
        : null;
      const isGame = isGameSession(session);
      const isAsset = isAssetSession(session);
      const afterGameHtml = isGame ? await svc.gameSource(sessionId, afterCanvasHtml) : null;
      const toolReview =
        isGame && !planTurn ? await svc.studioGameReview(afterTools, afterCanvasHtml) : undefined;
      const afterTool = decideAfterToolRound({
        isDesign: isCanvasSession(session),
        isGame,
        isAsset,
        wroteCanvas: wroteLiveCanvas(toolCalls),
        canvasIncomplete: canvasHtmlIncomplete(afterCanvasHtml),
        canvasIncompleteNudges: nudges.canvasIncompleteNudges,
        gameUnplayable: isGame && !looksPlayableGame(afterGameHtml),
        gameUnplayableNudges: nudges.gameUnplayableNudges,
        assetUnwired: isAsset && looksUnwiredAsset(afterCanvasHtml),
        calledPlaywright:
          calledPlaywright(toolCalls) &&
          !(isAsset && calledFakeAssetPlaytest(toolCalls)) &&
          !(isGame && calledHudOnlyGamePlaytest(toolCalls)),
        fakePlaytest:
          calledFakeGamePlaytest(toolCalls) ||
          (isAsset && calledFakeAssetPlaytest(toolCalls)) ||
          (isGame && calledHudOnlyGamePlaytest(toolCalls)),
        gamePlaywrightNudges: nudges.gamePlaywrightNudges,
        canvasWiped:
          (isGame || isAsset) &&
          canvasLooksWiped(svc.gameCanvasBaseline.get(sessionId), afterCanvasHtml),
        canvasUnchanged:
          (isGame || isAsset) &&
          canvasHtmlUnchanged(svc.gameCanvasBaseline.get(sessionId), afterCanvasHtml),
        followUpMissing: isGame && gameFollowUpMissingFromCanvas(userText, afterCanvasHtml),
        iterateUnchanged: svc.studioIterateUnchanged(
          isGame,
          isAsset,
          isDesignSession(session) && !isGame && !isAsset,
          turnUserPrompt(afterTools.messages) ?? userText,
          afterCanvasHtml,
          sessionId,
        ),
        designMutateNudges: nudges.designMutateNudges,
        gameWipeNudges: nudges.gameWipeNudges,
        hasToolError: toolCalls.some((call) => Boolean(call.error)),
        planTurn,
        stopped: stop(),
        budgetOk: afterVerdict.ok,
        budgetMessage: afterVerdict.message ?? "",
        selfCorrects: nudges.selfCorrects,
        fixableFailure: failed?.error
          ? { name: failed.name, id: failed.id, error: failed.error }
          : undefined,
        lastRound: MAX_ROUNDS != null && round === MAX_ROUNDS - 1,
        namedOps,
        calledOps,
        searchPrompt: turnUserPrompt(afterTools.messages) ?? userText,
        searchRounds,
        opsRoutingNudges: nudges.opsRoutingNudges,
        adherenceIssues: svc.canvasAdherence.has(sessionId),
        adherenceNudges: nudges.adherenceNudges,
        isReview: isReviewSession(session),
        calledReview,
        forgeUnavailable,
        applyThisTurn: shouldApplyReviewVerdict(afterTools.messages),
        reviewRoutingNudges: nudges.reviewRoutingNudges,
        unusedLinkedAssets:
          isGame &&
          looksLikeUnusedLinkedAssets(
            afterGameHtml,
            (afterTools.assetRefs ?? []).map((row) => row.slug),
          ),
        unusedLinkedAssetNudges: nudges.unusedLinkedAssetNudges,
        isCoding: isCodingLoopSession(session),
        mutatedThisTurn,
        verifiedThisTurn,
        verifyNudges: nudges.verifyNudges,
        searchWanderNudges: nudges.searchWanderNudges,
        genericDesign:
          isCanvasSession(session) && !isGame && !isAsset && looksGenericDesign(afterCanvasHtml),
        hostFallback: isCanvasSession(session) && looksHostFallbackCanvas(afterCanvasHtml),
        designQualityNudges: nudges.designQualityNudges,
        dryGame: isGame && looksDryGame(afterGameHtml),
        gameJuiceNudges: nudges.gameJuiceNudges,
        gameReviewIssues: Boolean(toolReview),
        gameReviewBlocking: Boolean(toolReview?.review.blocking.length),
        gameReviewNudges: nudges.gameReviewNudges,
        placeholderAsset: isAsset && looksPlaceholderAsset(afterCanvasHtml),
        assetSculptNudges: nudges.assetSculptNudges,
      });
      if (
        (isGame || isAsset) &&
        afterCanvasHtml &&
        !canvasLooksWiped(svc.gameCanvasBaseline.get(sessionId), afterCanvasHtml)
      ) {
        svc.rememberGoodStudioCanvas(sessionId, afterCanvasHtml);
      }
      if (wroteLiveCanvas(toolCalls) && isCanvasSession(session)) {
        await svc.design.syncExploredVariants(sessionId).catch(() => undefined);
      }
      const toolNudge = planToolNudge(afterTool, {
        isAsset: isAssetSession(session),
        isDesign: isDesignSession(session) && !isGame && !isAsset,
        hostFallback: looksHostFallbackCanvas(afterCanvasHtml),
        unusedSlugs: (afterTools.assetRefs ?? []).map((row) => row.slug),
        adherenceDetail: svc.canvasAdherence.get(sessionId),
        gameReviewDetail: toolReview?.detail,
      });
      if (toolNudge) {
        await applyPlannedNudge(
          {
            traces: svc.traces,
            appendMessage: (id, message) => svc.appendMessage(id, message),
            now,
          },
          toolNudge,
          {
            sessionId,
            turnId,
            round,
            replyId,
            replyHasThinking: false,
            counts: nudges,
          },
        );
        if (toolNudge.restoreWiped) await svc.restoreWipedCanvas(sessionId);
        if (toolNudge.canvasMutated) canvasMutatedThisTurn = true;
        if (toolNudge.usedAllRounds) usedAllRounds = true;
        if (toolNudge.budgetMessage) {
          await svc.reportBudgetStop(sessionId, turnId, round, afterTools, toolNudge.budgetMessage);
          break;
        }
        if (toolNudge.breakIfWipeMax && nudges.gameWipeNudges >= MAX_CANVAS_NUDGES) break;
        if (toolNudge.loop === "continue") {
          round = refundLastRoundSlot(round, MAX_ROUNDS);
          continue;
        }
        if (toolNudge.loop === "break") break;
      }
    }
    if (!stop() && planTurn) await svc.finishPlanTurn(sessionId, taskListAtPlanStart);
    if (!stop() && usedAllRounds && MAX_ROUNDS != null) {
      const current = await svc.require(sessionId);
      await svc
        .reportBudgetStop(
          sessionId,
          turnId,
          MAX_ROUNDS,
          current,
          `Stopped: round limit reached (${MAX_ROUNDS} / ${MAX_ROUNDS}). Reporting progress instead of continuing.`,
        )
        .catch(() => undefined);
    }
    if (!stop() && !planTurn) await svc.design.finishTurn(sessionId);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Agent failed";
    if (!stale() && !abort.signal.aborted) {
      workerInterrupted = err instanceof WorkerCliDisconnectError;
      if (workerInterrupted) {
        await svc.patch(sessionId, { workerInterrupted: true }).catch(() => undefined);
      }
      await svc
        .appendMessage(sessionId, {
          id: randomUUID(),
          role: "system",
          content: message,
          createdAt: now(),
        })
        .catch(() => undefined);
    }
  } finally {
    await svc.store.flushSession(sessionId).catch(() => undefined);
    if (svc.aborts.get(sessionId)?.signal === abort.signal) svc.aborts.delete(sessionId);
    if (!stale()) {
      svc.clearThinking(sessionId);
      svc.turnSubagents.delete(sessionId);
      svc.turnStartedAt.delete(sessionId);
    }
    let turnSelfCorrects = nudges.selfCorrects;
    // One read of this turn's events serves the self-correct count and the failed-eval fixture.
    const turnEvents = await svc.traces.readTurn(sessionId, turnId).catch(() => []);
    const counted = turnEvents.filter((event) => event.kind === "selfCorrect").length;
    if (counted > turnSelfCorrects) turnSelfCorrects = counted;
    const turnEnd: TraceEvent = {
      t: now(),
      kind: "turn.end",
      sessionId,
      turnId,
      ms: Date.now() - startedAtMs,
      args: {
        selfCorrects: turnSelfCorrects,
        canvasNudges:
          nudges.canvasNudges +
          nudges.canvasIncompleteNudges +
          nudges.gameWipeNudges +
          nudges.gamePlaywrightNudges +
          nudges.gameUnplayableNudges +
          nudges.designMutateNudges +
          nudges.unusedLinkedAssetNudges,
        approvals,
        nudges: firedNudgeCounts(nudges),
        ...(nudgesOffFromEnv().size ? { nudgesOff: nudgesOffList(nudgesOffFromEnv()) } : {}),
        ...reviewTurnEndArgs(await svc.get(sessionId)),
      },
    };
    await svc.traces.write(turnEnd).catch(() => undefined);
    try {
      await saveFailedEval(svc.store.dataDir, sessionId, [...turnEvents, turnEnd]);
    } catch {
      /* eval flywheel is optional */
    }
    if (!stale()) {
      try {
        const session = await svc.get(sessionId);
        if (session) {
          if (!planTurn) await svc.resetRunningPlanSteps(sessionId);
          if (!planTurn && !abort.signal.aborted && !workerInterrupted) {
            await svc.applyReviewVerdict(sessionId, session);
            await svc.applyGenerationQuality(sessionId, (await svc.get(sessionId)) ?? session);
            await svc.applyDesignAdherence(sessionId, (await svc.get(sessionId)) ?? session);
            await svc.applyStudioFollowUp(sessionId, (await svc.get(sessionId)) ?? session);
            await svc.applyCodingVerify(sessionId, (await svc.get(sessionId)) ?? session);
          }
          await svc.runStopHooks(session);
          const parked = await svc.store.mutateSession(sessionId, (current) => {
            if (current.status === "stopped" || current.status === "error") return;
            current.pauseAfterRound = undefined;
            current.status = parkedStatus(current);
          });
          if (parked) svc.hub.broadcast({ type: "session.updated", session: parked });
          if (abort.signal.aborted && !stale()) {
            await svc
              .appendMessage(sessionId, {
                id: randomUUID(),
                role: "system",
                content: CANCELLED_TURN_NOTE,
                createdAt: now(),
              })
              .catch(() => undefined);
          }
          if (!abort.signal.aborted && svc.brain && sessionOffersBrain(session)) {
            svc.scheduleBrainDistill(sessionId, session);
          }
          svc.hub.broadcast({ type: "chat.done", sessionId, messageId: lastReplyId });
          const handoffKind = session.needsHuman
            ? ("needs_you" as const)
            : abort.signal.aborted || workerInterrupted
              ? ("blocked" as const)
              : ("done" as const);
          await svc
            .deliverPeerHandoff(sessionId, session, {
              kind: handoffKind,
              detail: session.needsHuman,
            })
            .catch(() => undefined);
        }
      } catch {
        /* store may already be torn down in tests */
      }
      if (!abort.signal.aborted && !workerInterrupted) await svc.drainQueue(sessionId);
    }
  }
}

/** Merge this /plan turn's prose, Cursor createPlan todos, and new task_list rows. */
export const STEER_SKIPPED_TOOL_NOTE =
  "Not run: the operator sent a message before this call started. Read it, then call the tool again if it is still needed.";

/** Save a round's tool calls as not run because the operator steered before they started. */
export async function recordSkippedForSteer(
  svc: Pick<SessionInternals, "store" | "appendMessage">,
  sessionId: string,
  replyId: string,
  toolCalls: ToolCall[],
): Promise<void> {
  const finishedAt = now();
  const skipped = toolCalls.map((call) => ({
    ...call,
    error: STEER_SKIPPED_TOOL_NOTE,
    finishedAt,
  }));
  await svc.store.mutateSession(sessionId, (current) => {
    const msg = current.messages.find((m) => m.id === replyId);
    if (msg) msg.toolCalls = skipped;
  });
  for (const call of skipped) {
    await svc.appendMessage(sessionId, {
      id: randomUUID(),
      role: "tool",
      toolCallId: call.id,
      content: STEER_SKIPPED_TOOL_NOTE,
      toolCalls: [{ ...call, arguments: redactedTraceArgs(call.arguments ?? {}) }],
      createdAt: finishedAt,
    });
  }
}

export async function finishPlanTurn(
  svc: SessionInternals,
  sessionId: string,
  taskListAtStart: ReadonlyArray<Pick<TaskItem, "id" | "text" | "status">>,
): Promise<void> {
  const current = await svc.require(sessionId);
  let lastUser = -1;
  for (let i = current.messages.length - 1; i >= 0; i -= 1) {
    if (current.messages[i]?.role === "user") {
      lastUser = i;
      break;
    }
  }
  let plan: ReturnType<typeof planFromAssistant> = undefined;
  for (let i = current.messages.length - 1; i > lastUser; i -= 1) {
    const message = current.messages[i];
    if (message?.role !== "assistant") continue;
    const fromCursor = planFromCursorToolCalls(message.toolCalls, message.id);
    if (fromCursor?.items.length) {
      plan = fromCursor;
      break;
    }
  }
  if (!plan) {
    for (let i = current.messages.length - 1; i > lastUser; i -= 1) {
      const message = current.messages[i];
      if (message?.role !== "assistant" || !message.content.trim()) continue;
      plan = planFromAssistant(message.content, message.id);
      if (plan) break;
    }
  }
  const merged = planFromTurnTasks(plan, tasksTrackedThisTurn(taskListAtStart, current.taskList));
  if (!merged.items.length) return;
  await svc.patch(sessionId, {
    plan: merged,
    taskList: taskListFromPlan(merged),
  });
}

export async function finishPlanTurnIfNeeded(
  svc: SessionInternals,
  sessionId: string,
  lastReplyId: string,
  planTurn: boolean,
  taskListAtStart: ReadonlyArray<Pick<TaskItem, "id" | "text" | "status">>,
): Promise<void> {
  if (planTurn) {
    await svc.finishPlanTurn(sessionId, taskListAtStart);
    return;
  }
  const current = await svc.require(sessionId);
  const reply = current.messages.find((message) => message.id === lastReplyId);
  if (!shouldFinishCursorPlanTurn(false, reply)) return;
  await svc.finishPlanTurn(sessionId, taskListAtStart);
}
