import { mkdir, rm, readFile, cp, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  BootProgress,
  ApprovalPolicy,
  ChatAttachment,
  ChatImage,
  ChatMessage,
  CreateSessionInput,
  SessionWorktree,
  WorkerBoardRow,
  WorkerRanking,
  GoldenImage,
  LocusConfig,
  PatchSessionInput,
  IncomingAttachmentData,
  SessionCheckpoint,
  TaskItem,
  TeamEventKind,
  VisionMode,
  VmInstance,
  ContextWindowSource,
} from "@locus/shared";
import {
  defaultAgentTerminalPresetId,
  isCanvasSession,
  isCodingLoopSession,
  isDesignSession,
  isGameSession,
  isAssetSession,
  isGuestReady,
  bootHistoryKey,
  isHumanDriving,
  LOCUS_CHROME_PROFILE_DIR,
  isLocusAgentImage,
  compareSessionsForList,
  lastUserMessage,
  parseDockerImage,
  parseOwnerRepo,
  parseRepoUrl,
  normalizeRepoUrl,
  resolveAssetBuild,
  type CloneProgress,
  type ImageBuildProgress,
  INTERRUPTED_TURN_NOTE,
  sessionKind,
  sessionRuntime,
  isWorkflowToolName,
  isIdeSession,
  applyPromptTitle,
  sessionPlacement,
  hostChromeProfileDir,
  sessionLiveChrome,
  workerProvisionsCompute,
  type WorkerBackend,
  runtimeNeedsGuest,
  addUsage,
  type TokenUsage,
  execArgCommands,
  canonicalToolCall,
  installCommandsNeedApproval,
  isBlenderScriptCall,
  forgeProviderAllowlist,
  formatLlmCompactNote,
  buildLlmCompactUserPrompt,
  LLM_COMPACT_SYSTEM,
  repoMapPromptQuery,
  patchFilesFromTool,
  normalizeRepoPath,
  rewindTargets,
  applyCheckpointWorkingState,
  canClearChat,
  clearSessionConversation,
  advancePlanOnTool,
  mirrorsPlan,
  taskListFromPlan,
  stickyAllowEntry,
  alwaysAskMinusSticky,
  policyAllowsHostAgents,
  parseStartProcessPid,
  backgroundPollCommand,
  backgroundKillCommand,
  parseBackgroundPoll,
  PROCESS_DONE_NUDGE,
  chatInputError,
  isHiddenChatMessage,
  operatorVisibleText,
  normalizePromptQueue,
  dropLandedQueueItems,
  pendingPromptQueue,
  guestBootTimeoutMs,
  approvalTimeoutMs,
  promptQueueLimit,
  MAX_CHECKPOINTS,
  DESIGN_REPO_CONTEXT_DIR,
  DOCKER_WORKSPACE,
  sanitizePreviewPath,
  DEFAULT_DOCKER_IMAGE,
  worktreeBranchName,
  worktreeDirName,
  parseApprovalPolicy,
  parseGitStatusBranch,
  cleanGitHeadName,
  nextAgentRole,
  rolePlaybook,
  parseSessionSurface,
  parseSkillCommand,
  formatSkillPrompt,
  mergeSkills,
  BUILTIN_SLASH_NAMES,
  LOCUS_CODE_SERVER_PORT,
  matchLinkedRepo,
  NO_REPO_ATTACHED,
  repoDisplayName,
  sessionRepoCheckouts,
  repoBoundNote,
  type RepoBoundSource,
  destRelativeToWorkspace,
  matchWorkspaceCheckout,
  resolveForgeAccount,
  boundPeerIds,
  findBoundAgent,
  automationAllowsPlugin,
  pluginReadToolNames,
  MANAGE_SKILL_TOOL,
  canvasLooksWiped,
  isCompleteHtmlDocument,
  gameIterateUnchangedNeedsHuman,
  assetIterateUnchangedNeedsHuman,
  designIterateUnchangedNeedsHuman,
  formatGameCanvasSnapshot,
  formatAssetCanvasSnapshot,
  formatDesignCanvasSnapshot,
  GAME_LAST_RUN_PATH,
  GAME_STUDIO_PATH,
  parseGameStudio,
  gameCanvasBrokenPrompt,
  assetCanvasBrokenPrompt,
  canLinkAssetSessions,
  isAssetPackKind,
  parseAssetMentions,
  parseAssetRefIds,
  parseLinkedAssetPrompt,
  resolveAssetMention,
  formatLinkedAssetsPrompt,
  LINKED_ASSETS_INDEX,
  parseGameLastRun,
  canvasFilesPreviewUrl,
  EXPLORE_DIRECTION_IDS,
  parseGameRuntimeReport,
  countPlaywrightCallsThisTurn,
  playwrightRepeatNote,
  playwrightReportFailed,
  type ExtraToolDef,
  type PromptQueueItem,
  type SessionPreviewStatus,
  type AgentSkill,
  type SubagentLive,
  keepSubagentsForMessages,
  isSubagentKind,
  type SessionPull,
  resolveModelRoute,
} from "@locus/shared";
import type { DockerEngine, Hypervisor } from "@locus/hypervisor";
import { WorkerClient } from "@locus/worker";
import { MockComputeBackend, type ComputeBackend } from "@locus/compute";
import {
  dockerWorkspaceDir,
  hostWorkspaceDir,
  sessionHostWorkspace,
  MockDockerEngine,
} from "@locus/hypervisor";
import {
  captureTurnCheckpoint,
  checkpointNeedsFullSnapshot,
  deleteCheckpointRef,
  diffCheckpointRefs,
  diffTurnCheckpoints,
  dropCheckpointArtifacts,
  fsRemoveCheckpointPath,
  restoreCheckpointRef,
  restoreMachineCheckpoint,
  restoreWorkspaceCheckpoint,
  snapshotMachineCheckpoint,
  writeCheckpointRef,
} from "./checkpoint.js";
import { attachmentWorkspaceRoot, repoWorkspaceClonePending } from "./sessionWorkspacePrep.js";
import { applyRequestedDefaultSubagent, parkedStatus } from "./sessionTurnHelpers.js";
import {
  completeChat,
  hasUsableKey,
  runChatTurn,
  spawnCursorCli,
  spawnClaudeCode,
  spawnCodexCli,
  spawnKiroCli,
  spawnGenericCli,
  type ChatEvent,
  type CompleteRequest,
  type CursorCloudEvent,
  type CursorCliSpawner,
  type CursorCliSpawnHandle,
  type CursorCliSpawnRequest,
  type ClaudeCodeSpawner,
  type CodexCliSpawner,
  type KiroCliSpawner,
  type GenericCliSpawner,
} from "@locus/providers";
import {
  type ToolRequest,
  type ToolResult,
  listenGuestLoopbackTunnel,
  type GuestLoopbackTunnel,
} from "@locus/guest-agent";
import { GuestHub, workspacePath } from "../core/guests.js";
import { BrowserStreams } from "../runtime/browserStream.js";
import { ChromeExtensionHub } from "../runtime/chromeExtensionHub.js";
import type { JsonStore } from "../core/store.js";
import type { Hub } from "../core/hub.js";
import { ForgeClient } from "../git/forge.js";
import { type ControlPlaneToolPorts } from "./controlPlaneTools.js";
import { type GuestCatalogExecutePorts } from "./guestCatalogExecute.js";
import { GuestBoot } from "./guestBoot.js";
import { MachineLifecycle, sessionBootReadiness } from "./machineLifecycle.js";
import { BootTracker } from "./bootSteps.js";
import { SessionPreview } from "./sessionPreview.js";
import { ParallelWorkers } from "./parallelWorkers.js";
import { continueAfterCliRound, type CliTurnContinuePorts } from "./cliTurnContinue.js";
import {
  gameBalanceSeeds,
  gameBalanceSteps,
  gameVariantRankNote,
  readGameSource,
  sessionGameGenre,
  studioGameReview,
  wantsGameBalance,
  type GameReadPort,
  type StudioGameReview,
} from "./gameReview.js";
import {
  mapCliSpawnControl,
  runHostCliTurn,
  type HostCliKind,
  type HostCliTurnPorts,
} from "./hostCliTurn.js";
import { executeSwarmTeamTool } from "./swarmTeamTools.js";
import type { ControlPlane } from "../core/controlPlane.js";
import { BRAIN_DISTILL_IDLE_MS } from "../brain/distiller.js";
import { withFreshForgeToken } from "../git/forgeOauth.js";
import { screenshotDest, writeScreenshot } from "../media/screenshots.js";
import { startAllowlistProxy, type AllowlistProxy } from "../runtime/netjail.js";
import { McpHub } from "../integrations/mcp.js";
import { cliGitMcpTools, cliSkillMcpTools } from "../integrations/cliGitMcp.js";
import { sessionMcpHandler } from "../http/mcpRoutes.js";
import { CliMcpGateway } from "../http/cliMcpGateway.js";
import { resolveOptionalHostDir } from "../workspace/hostWorkspace.js";
import { SessionWorkspace } from "../workspace/sessionWorkspace.js";
import type { AgentTerminalResolution } from "../workspace/agentTerminals.js";
import { DockerInventory } from "../runtime/dockerInventory.js";
import { hostSessionMentionNote } from "./hostSessionsExec.js";
import { isSampleCheckoutSession } from "./sampleTask.js";
import { loadRepoSkills, loadWorkspaceMemoryRows } from "../workspace/workspaceMeta.js";
import { DesignCanvas, EMPTY_CANVAS_NOTE } from "../design/designCanvas.js";
import { AgentCanvases } from "./agentCanvases.js";
import {
  canvasPlaytestUrl,
  launchCdpCanvasBrowser,
  runDesignPlaywright,
} from "../design/designPlaywright.js";
import { deleteDesignHistory } from "../design/designHistoryStore.js";
import { deleteDesignStudio } from "../design/designStudioStore.js";
import { copyPinnedGames, deleteGameShare } from "../design/gameShareStore.js";
import { writeWorkspaceFile, writeWorkspaceBytes } from "../workspace/workspaceFiles.js";
import {
  unpackWorkerMirror,
  vmTreeDir,
  VM_TREE_FIND,
  workerMirrorDir,
  writeGuestFiles,
} from "../workspace/guestTreeMirror.js";
import { gitCheckoutReady, workspaceOriginUrl } from "../workspace/workspaceGit.js";
import {
  addWorktree,
  gitToplevel,
  removeWorktree,
  runWorktreeSetup,
  seedWorktree,
  worktreeSetupCommand,
  worktreeStatus,
} from "../workspace/gitWorktree.js";
import { type PreviewTarget } from "../runtime/preview.js";
import {
  applyAttachmentPromptNote,
  firstImageBase64,
  landAssetSourceImage,
  materializeStoredAttachments,
  attachmentDest,
  storedAttachmentsDir,
  type WorkspaceAttachmentWriter,
  persistChatAttachments,
  storedImageBase64,
  type IncomingAttachment,
} from "../media/attachments.js";
import { persistIntegrationAccount } from "../integrations/googleOauth.js";
import { IntegrationsClient } from "../integrations/integrations.js";
import { SessionTraceLog, type TraceListener } from "./traces.js";
import { AuditLog } from "../core/auditLog.js";
import { BudgetService } from "../core/budgets.js";
import {
  dropWorkspaceIndex,
  indexCacheDir,
  indexWorkspace,
  updateIndexPaths,
} from "../workspace/repoIndex.js";
import { dropGrepIndex } from "../workspace/grepIndex.js";
import { type ToolGateDecision } from "./toolGates.js";
import { ComputerControl } from "./computerControl.js";
import { sessionWorkflowCatalog } from "../workflows/catalog.js";
import type { WorkflowCompletion } from "../workflows/run.js";
import { type WorkspaceScriptResult } from "../core/hooks.js";
import { workspaceVerifyCommands } from "../core/verify.js";
import { TestGateHistory } from "../core/testGateHistory.js";
import {
  sessionWorkingState,
  sessionOffersBrain,
  sessionDistillTail,
  mergeApprovalPolicy,
  approvalPolicyForTier,
  HOST_GUIDED_ALWAYS_ASK,
  sessionAutonomy,
  type TestGateChoice,
  type RepoCheckout,
  effectiveBypassGates,
  EMPTY_CANVAS_NUDGE,
  DESIGN_MUTATE_NUDGE,
  INCOMPLETE_CANVAS_NUDGE,
  GAME_CANVAS_IFRAME_NUDGE,
  ASSET_CANVAS_IFRAME_NUDGE,
  PROVIDER_TURN_RECOVERY,
} from "@locus/shared";

import { runAgentLoop, finishPlanTurn, finishPlanTurnIfNeeded } from "./agentLoop.js";
import {
  offloadToolOutput,
  executeRuntimeTool,
  executeBrainTool,
  executeCodeIntelTool,
  injectForgeGitArgs,
  broadcastToolOverlay,
  snapshotFileUndo,
  settleExecutedTool,
  publishToolResult,
  tryIndexedGrep,
  executeHostTool,
  approveBlenderScript,
  executeCliGitTool,
  deliverPeerHandoff,
  executeAgentCanvasTool,
  executeTool,
  executeToolRaw,
  persistRecording,
  persistArtifact,
} from "./toolExecution.js";
import {
  executeReadSkill,
  pluginPromptTools,
  executeManagePlugin,
  executeManageSkill,
  executeManageMcpServer,
  executeManageTheme,
  executeMcpMeta,
  sessionMemoryPrompt,
  executeRemember,
  funnelRememberToBrain,
  prepareBrainBrief,
} from "./sessionMemoryTools.js";
import {
  runCursorCloudTurn,
  workerCursorCliHandle,
  answerWorkerCliMcp,
  cursorCliAttachmentNote,
  cursorPromptImages,
  upsertCursorToolCall,
  applyCursorCreatePlan,
  applyCursorRunResult,
  cancelCursorCloudRun,
  recordCursorCliContext,
  applyCursorCliUsage,
} from "./cursorTurns.js";
import {
  testGateHistoryKeyFor,
  publishTestCacheKey,
  traceTestGate,
  runPublishTestGate,
  promptTestGateChoice,
  startDeferredTestGate,
} from "./publishTestGate.js";
import {
  applyWorkspaceEnvironment,
  installGuestGitAuth,
  onVmStatus,
  syncWindowsShare,
  cloneRepoIfNeeded,
  runCloneRepo,
  broadcastCloneProgress,
  clearCloneProgress,
  queueImageBuild,
  applyImageBuild,
  broadcastImageProgress,
  clearImageProgress,
} from "./guestProvisioning.js";
import {
  enrollSwarmTeammate,
  create,
  startFirstPrompt,
  seedSwarmWelcome,
  storedCreateAttachments,
  resumeIgnoredStartPrompt,
  dropIgnoredStartTail,
} from "./sessionCreateFlow.js";
import { flagNeedsHuman, requestOperatorApproval, patchMeta } from "./sessionMetaPatch.js";
import {
  leftoverAdherenceNudge,
  appendDesignAdherence,
  appendLintFeedback,
  runPreToolUseHooks,
  appendPostToolUseHooks,
  runStopHooks,
  applyReviewVerdict,
  applyGenerationQuality,
  applyDesignAdherence,
  applyStudioFollowUp,
  applyCodingVerify,
} from "./turnFollowUps.js";
import {
  recordSpend,
  stopForDailyBudget,
  reportBudgetStop,
  contextBudgetFor,
  type ContextBudget,
  recordPromptContext,
  applyUsage,
  appendDelta,
  appendThinking,
  noteThinking,
  clearThinking,
} from "./turnUsage.js";
import {
  requireWorker,
  pipeWorkerDisplay,
  startWorkerReaper,
  reapIdleWorkerGuests,
  assertSandboxWorkersRetained,
  reapOrphanCompute,
  destroyWorkerGuest,
  workerConnection,
  resumeWorkerCheckpoint,
} from "./workerGuests.js";
import { CLI_CANVAS_UNCHANGED_NOTE, now, type SessionInternals } from "./sessionInternals.js";
import { SubagentSlots } from "./subagentSlots.js";

export type ChatEngine = (
  req: CompleteRequest,
  fetchFn?: typeof fetch,
) => AsyncGenerator<ChatEvent>;

export class SessionService {
  /** This service, typed for the modules split out of this file. */
  private get internals(): SessionInternals {
    return this as unknown as SessionInternals;
  }

  private computerControl = new ComputerControl();
  private computerCapabilitiesProbed = new Set<string>();
  private aborts = new Map<string, AbortController>();
  private cloned = new Set<string>();
  private cloneInflight = new Map<string, Promise<void>>();
  private cloneProgressAt = new Map<
    string,
    {
      t: number;
      percent: number;
      phase: string;
      received?: number;
      rate?: string;
      phasePercent?: number;
      size?: string;
      total?: number;
    }
  >();
  private cloneOutputBuf = new Map<string, string>();
  private imageBuildNoted = new Set<string>();
  private imageBuildFinished = new Set<string>();
  private imageBuildAt = new Map<string, { t: number } & ImageBuildProgress>();
  private imageBuildChain = new Map<string, Promise<void>>();
  private envApplied = new Set<string>();
  private turnEpoch = new Map<string, number>();
  private approvals = new Map<
    string,
    (decision: "approved" | "denied" | "cancelled", answer?: string) => void
  >();
  private proxies = new Map<string, AllowlistProxy>();
  private ideTunnels = new Map<string, GuestLoopbackTunnel>();
  private hypervisor: Hypervisor;
  private docker: DockerEngine;
  readonly dockerInventory: DockerInventory;
  readonly plane: ControlPlane;
  private get boards() {
    return this.plane.boards;
  }
  private get projects() {
    return this.plane.projects;
  }
  private get brain() {
    return this.plane.brain;
  }
  private get workflows() {
    return this.plane.workflows;
  }
  private brainDistillTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private bound = new WeakSet<object>();
  private mcp = new McpHub();
  private readonly integrations = new IntegrationsClient(
    (input, init) => this.fetchFn(input, init),
    (id, patch) => persistIntegrationAccount(this.store)(id, patch),
  );
  private draining = new Set<string>();
  private pendingTurnPrompt = new Map<string, string>();
  /** Peer session id → requester to wake when the peer turn finishes / needs_you / fails. */
  private peerHandoffs = new Map<
    string,
    { requesterId: string; task: string; wakeRequester?: boolean }
  >();
  private readonly guestBoot: GuestBoot;
  private readonly machineLifecycle: MachineLifecycle;
  private readonly boots: BootTracker;
  /** Docker start paths that still owe workspace setup before the step list reaches Ready. */
  private bootSetupPending = new Set<string>();
  private readonly sessionPreview: SessionPreview;
  private readonly parallelWorkers: ParallelWorkers;
  private startPromptResumed = new Set<string>();
  /** Create-time Games `assetIds` to copy after a worker guest exists. */
  private pendingCreateAssetIds = new Map<string, string[]>();
  private canvasAdherence = new Map<string, string>();
  private thinkingBuf = new Map<string, string>();
  private thinkingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly traces: SessionTraceLog;
  private repoMapCache = new Map<string, { text: string; at: number; query?: string }>();
  private promptStats = new Map<
    string,
    {
      chars: number;
      parts: { id: string; label: string; chars: number }[];
      window: number;
      reserved: number;
      windowSource?: ContextWindowSource;
      providerKind?: string;
      cli?: boolean;
    }
  >();
  private turnSubagents = new Map<string, number>();
  /** Last canvas snapshot sent on a CLI nudge round, so an unchanged one is not resent. */
  private cliCanvasSnapshotSent = new Map<string, { turnId: string; snap: string }>();
  private turnStartedAt = new Map<string, number>();
  /** spawn_agent helpers running per session; read-only ones may share it (see subagentSlots.ts). */
  private inSubagent = new SubagentSlots();
  private reconnectingWorkerTurns = new Set<string>();
  private recoveringWorkerTurns = new Set<string>();
  private publishTestCache = new Map<string, WorkspaceScriptResult>();
  fetchFn: typeof fetch = fetch;
  cursorCliSpawner: CursorCliSpawner = spawnCursorCli;
  claudeCodeSpawner: ClaudeCodeSpawner = spawnClaudeCode;
  codexCliSpawner: CodexCliSpawner = spawnCodexCli;
  kiroCliSpawner: KiroCliSpawner = spawnKiroCli;
  genericCliSpawner: GenericCliSpawner = spawnGenericCli;
  private cliGitTurns = new Map<string, AbortSignal>();
  /** Session-scoped MCP listener for sandboxed Docker-session CLIs. Started on first use. */
  private cliMcpGatewayInstance?: CliMcpGateway;
  private get cliMcpGateway(): CliMcpGateway {
    const plane = this.plane;
    this.cliMcpGatewayInstance ??= new CliMcpGateway(
      sessionMcpHandler({
        store: this.store,
        sessions: this,
        // The brain is attached to the plane after construction (createApp).
        get brain() {
          return plane.brain;
        },
        fetchFn: (input, init) => this.fetchFn(input, init),
      }),
    );
    return this.cliMcpGatewayInstance;
  }

  private workers = new Map<string, WorkerClient>();
  /** How long a freshly provisioned compute worker may take to answer `/v1/info`. */
  computeReadyTimeoutMs = 4 * 60 * 1000;
  private cursorCliSpawnAborts = new Map<string, AbortController>();
  /** Last good complete index.html — used to detect snippet wipes and restore. */
  private gameCanvasBaseline = new Map<string, string>();
  /** index.html at the start of this Design/Games/Assets turn — not updated after writes. */
  private studioTurnStart = new Map<string, string>();
  private llmStreamAborts = new Map<string, AbortController>();
  private workerReaper?: ReturnType<typeof setInterval>;
  private workerReapInProgress = false;
  private readonly forge = new ForgeClient((input, init) => this.fetchFn(input, init));
  private readonly compute: ComputeBackend;
  private readonly browsers: BrowserStreams;
  readonly chromeExtension: ChromeExtensionHub;
  readonly workspace: SessionWorkspace;
  readonly design: DesignCanvas;
  readonly agentCanvases: AgentCanvases;
  /** Hash-chained audit log fed from this service's trace stream. */
  readonly audit: AuditLog;
  /** Daily spend ledger behind server-enforced budgets. */
  readonly budgets: BudgetService;

  constructor(
    private readonly store: JsonStore,
    hypervisor: Hypervisor,
    private readonly hub: Hub,
    private readonly chatEngine: ChatEngine = completeChat,
    private readonly guests: GuestHub = new GuestHub(),
    docker?: DockerEngine,
    compute?: ComputeBackend,
    plane: ControlPlane = {},
  ) {
    this.plane = plane;
    this.agentCanvases = new AgentCanvases(store.dataDir);
    this.hypervisor = hypervisor;
    this.docker = docker ?? new MockDockerEngine(store.dataDir);
    this.compute = compute ?? new MockComputeBackend();
    this.traces = new SessionTraceLog(store.dataDir);
    this.audit = new AuditLog(store.dataDir);
    this.budgets = new BudgetService(store.dataDir);
    this.traces.subscribe((event) => this.audit.fromTrace(event));
    this.chromeExtension = new ChromeExtensionHub();
    this.guests.setLiveBrowser((sessionId) => this.chromeExtension.driverFor(sessionId));
    this.guests.setLiveDocker(Boolean(this.docker.liveEngine));
    void this.store.loadConfig().then((config) => {
      this.chromeExtension.setToken(
        config.chromeExtension?.enabled ? config.chromeExtension.token : undefined,
      );
    });
    this.bindHypervisor(hypervisor);
    this.bindDocker(this.docker);
    this.dockerInventory = new DockerInventory({
      docker: this.docker,
      listSessions: () => this.list(),
      startAgentMachine: async (sessionId) => {
        await this.startVm(sessionId);
      },
      stopAgentMachine: async (sessionId) => {
        await this.stopVm(sessionId);
      },
    });
    this.workspace = new SessionWorkspace({
      require: (id) => this.require(id),
      isWorker: (session) => this.isWorkerSession(session),
      hostRoot: (session) => this.hostRoot(session),
      dockerWorkspaceRoot: (session) => this.dockerWorkspaceRoot(session),
      workspaceRoot: (session) => this.workspaceRoot(session),
      getMachine: (id) => this.getMachine(id),
      requireWorker: (session) => this.requireWorker(session),
      guests: this.guests,
      hub: this.hub,
      store: this.store,
      forge: this.forge,
      requireForge: (session, args) => this.requireForge(session, args),
      chatEngine: this.budgets.trackCompletion((req) => this.chatEngine(req)),
      invalidateRepoMap: (sessionId) => {
        this.repoMapCache.delete(sessionId);
      },
    });
    this.boots = new BootTracker({
      broadcast: (event) => this.hub.broadcast(event),
      loadHistory: () => this.store.loadBootHistory(),
      saveHistory: (history) => this.store.saveBootHistory(history),
    });
    this.guestBoot = new GuestBoot({
      require: (id) => this.require(id),
      get: (id) => this.get(id),
      sessionNeedsGuest: (session) => this.sessionNeedsGuest(session),
      isWorkerHost: (session) => this.isWorkerHost(session),
      isWorkerSession: (session) => this.isWorkerSession(session),
      runStartVm: (id) => this.machineLifecycle.runStartVm(id),
      ensureDocker: (id) => this.machineLifecycle.ensureDocker(id),
      ensureWorkerHost: (id) => this.machineLifecycle.ensureWorkerHost(id),
      provisionsCompute: async (session) => {
        if (!session.backendId) return false;
        const backend = (await this.store.loadConfig()).workers?.find(
          (row) => row.id === session.backendId,
        );
        return Boolean(backend && workerProvisionsCompute(backend));
      },
      getMachine: (id) => this.getMachine(id),
      workerClient: (backendId) => this.workers.get(backendId),
      onVmStatus: (id, status, error) => this.onVmStatus(id, status, error),
      resumeIgnoredStartPrompt: (id) => this.resumeIgnoredStartPrompt(id),
      bootTimeoutMs: async () => {
        const config = await this.store.loadConfig();
        return guestBootTimeoutMs(config.advanced.guestBootTimeoutMs);
      },
      onBootFailed: (id, message) => this.boots.fail(id, message),
      store: this.store,
      hub: this.hub,
    });
    this.machineLifecycle = new MachineLifecycle({
      require: (id) => this.require(id),
      get: (id) => this.get(id),
      list: () => this.list(),
      patch: (id, body) => this.patch(id, body),
      persistVm: (vm) => this.persistVm(vm),
      getMachine: (id) => this.getMachine(id),
      onVmStatus: (id, status, error) => this.onVmStatus(id, status, error),
      isWorkerSession: (session) => this.isWorkerSession(session),
      isWorkerHost: (session) => this.isWorkerHost(session),
      requireWorker: (session) => this.requireWorker(session),
      attachWorkerGuest: (session, client, vm) => this.attachWorkerGuest(session, client, vm),
      destroyWorkerGuest: (session) => this.destroyWorkerGuest(session),
      engine: (session) => this.engine(session),
      installGuestGitAuth: (vm) => this.installGuestGitAuth(vm),
      keepGuestOrDestroy: (id, vmId, engine) => this.keepGuestOrDestroy(id, vmId, engine),
      workspaceSetup: {
        landStudio: (id) => this.landStudioWorkspace(id),
        applyEnv: (id, vm) => this.applyWorkspaceEnvironment(id, vm),
      },
      sessionForge: (config, session) => this.sessionForge(config, session),
      network: {
        ensureProxy: (id) => this.ensureProxy(id),
        closeProxy: (id) => this.closeProxy(id),
        closeIdeTunnel: (id) => this.closeIdeTunnel(id),
      },
      hypervisor: () => this.hypervisor,
      docker: () => this.docker,
      fetchFn: () => this.fetchFn,
      compute: this.compute,
      assertComputeBudget: async (session) => {
        const verdict = await this.budgets.check(session, await this.store.loadConfig());
        if (!verdict.ok) throw new Error(verdict.message);
      },
      workers: this.workers,
      boots: this.boots,
      computeReadyTimeoutMs: () => this.computeReadyTimeoutMs,
      bootReadiness: sessionBootReadiness({
        cloned: this.cloned,
        cloneInflight: this.cloneInflight,
        envApplied: this.envApplied,
        bootSetupPending: this.bootSetupPending,
      }),
      store: this.store,
      hub: this.hub,
    });
    this.sessionPreview = new SessionPreview({
      require: (id) => this.require(id),
      getMachine: (id) => this.getMachine(id),
      isWorker: (session) => this.isWorkerSession(session),
      requireWorker: (session) => this.requireWorker(session),
      docker: {
        listListeningPorts: (id) => this.docker.listListeningPorts?.(id) ?? Promise.resolve([]),
        inspectAddress: (id) => this.docker.inspectAddress?.(id) ?? Promise.resolve(undefined),
        noteListeningPorts: (id, ports) => this.docker.noteListeningPorts?.(id, ports),
      },
      store: this.store,
      hub: this.hub,
    });
    this.design = new DesignCanvas({
      require: (id) => this.require(id),
      get: (id) => this.get(id),
      patch: (id, body) => this.patch(id, body),
      appendMessage: (id, message) => this.appendMessage(id, message),
      sendChat: (id, content) => this.sendChat(id, content),
      workspace: this.workspace,
      hub: this.hub,
      store: this.store,
      isWorker: (session) => this.isWorkerSession(session),
      hostRoot: (session) => this.hostRoot(session),
      dataDir: this.store.dataDir,
      create: (input) => this.create(input),
      captureImage: (sessionId, name) => this.captureImage(sessionId, name),
      assetSlugs: async (except) =>
        (await this.list())
          .filter((row) => row.id !== except && row.assetPack)
          .map((row) => row.assetPack!.slug),
    });
    this.parallelWorkers = new ParallelWorkers({
      require: (id) => this.require(id),
      get: (id) => this.get(id),
      isWorkerSession: (session) => this.isWorkerSession(session),
      sessionCheckoutHostRoot: (session, checkout) =>
        this.sessionCheckoutHostRoot(session, checkout),
      create: (input, opts) => this.create(input, opts),
      remove: (id, opts) => this.remove(id, opts),
      patchMeta: (id, patch) => this.patchMeta(id, patch),
      appendMessage: (id, message) => this.appendMessage(id, message),
      sendChat: (id, content) => this.sendChat(id, content),
      abortChat: (id) => this.abortChat(id),
      executeTool: (id, req, opts) => this.executeTool(id, req, opts),
      captureImage: (id, name) => this.captureImage(id, name),
      startVm: (id) => this.startVm(id),
      stopVm: (id) => this.stopVm(id),
      docker: {
        get: (id) => this.docker.get(id),
        restoreWorkspace: (id, srcPath) =>
          this.docker.restoreWorkspace?.(id, srcPath) ?? Promise.resolve(),
      },
      store: this.store,
      chatEngine: this.budgets.trackCompletion((req) => this.chatEngine(req)),
      learnFromPick: (worker, files, others) => this.learnFromPick(worker, files, others),
    });
    this.browsers = new BrowserStreams(
      this.guests,
      async (sessionId) => {
        const session = await this.get(sessionId);
        if (!session) return undefined;
        if (sessionRuntime(session) === "host" && !this.isWorkerSession(session)) {
          this.chromeExtension.setLiveChrome(session.id, sessionLiveChrome(session));
          return {
            session,
            hostRoot: this.hostRoot(session),
            chromeProfileDir: hostChromeProfileDir(this.store.dataDir, session.id),
          };
        }
        if (!session.vmId) return undefined;
        const vm = this.getMachine(session.vmId);
        if (!vm) return undefined;
        return { session, vm };
      },
      {
        takeover: (sessionId) => this.takeoverBrowser(sessionId),
        handback: (sessionId) => this.handbackBrowser(sessionId),
        run: (sessionId, work) => this.computerControl.run(sessionId, work),
        allowHosts: async (session) => {
          const config = await this.store.loadConfig();
          return forgeProviderAllowlist({ ...config, extraHosts: session.allowHosts });
        },
        saveDownload: (sessionId, result) => this.persistArtifact(sessionId, result),
      },
    );
  }

  attachBrowserSocket(sessionId: string, ws: import("ws").WebSocket): void {
    this.browsers.attach(sessionId, ws);
  }

  async recoverInterruptedTurns(): Promise<number> {
    const sessions = await this.store.loadSessions();
    let recovered = 0;
    for (const session of sessions) {
      if (session.status !== "running") continue;
      await this.store.mutateSession(session.id, (current) => {
        if (current.status !== "running") return;
        current.status = parkedStatus(current);
        current.messages.push({
          id: randomUUID(),
          role: "system",
          content: INTERRUPTED_TURN_NOTE,
          createdAt: now(),
        });
      });
      recovered += 1;
    }
    return recovered;
  }

  setHypervisor(next: Hypervisor): void {
    this.hypervisor = next;
    this.guests.setLiveQemu(Boolean(next.liveEngine));
    this.bindHypervisor(next);
  }

  /** Which repo's knowledge an agent works with: its remote, else the indexed folder it is in. */
  async brainScope(ref: AgentSession | string): Promise<string | undefined> {
    const session = typeof ref === "string" ? await this.get(ref) : ref;
    if (!session || !this.brain) return undefined;
    // Parallel agents work in a worktree outside the checkout that was indexed.
    const parent = session.worktree && session.compare?.parentId;
    const home = parent ? ((await this.get(parent)) ?? session) : session;
    const folder =
      sessionRuntime(home) === "host" ? this.sessionCheckoutHostRoot(home, home.repo) : undefined;
    return this.brain.scopeFor(session.repo?.url, folder);
  }

  /** Suggest what to remember from the attempt someone picked. It waits in Brain → Review. */
  private async learnFromPick(
    worker: AgentSession,
    files: string[],
    others: number,
  ): Promise<void> {
    if (!this.brain || !sessionOffersBrain(worker)) return;
    const tail = sessionDistillTail(worker.messages);
    if (!tail.trim()) return;
    const context = [
      `This attempt was picked over ${others} other ${others === 1 ? "attempt" : "attempts"} at the same task.`,
      files.length ? `Files it changed: ${files.slice(0, 20).join(", ")}` : "",
    ];
    await this.brain.distillText([...context, tail].filter(Boolean).join("\n"), {
      repo: await this.brainScope(worker),
      sessionId: worker.id,
      actor: "compare",
      origin: "compare",
    });
  }

  private scheduleBrainDistill(sessionId: string, session: AgentSession): void {
    if (!this.brain || !sessionOffersBrain(session)) return;
    const existing = this.brainDistillTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.brainDistillTimers.delete(sessionId);
      void this.runBrainDistill(sessionId).catch((err) => {
        console.warn(
          "brain distill failed",
          sessionId,
          err instanceof Error ? err.message : String(err),
        );
      });
    }, BRAIN_DISTILL_IDLE_MS);
    this.brainDistillTimers.set(sessionId, timer);
  }

  private async runBrainDistill(sessionId: string): Promise<void> {
    if (!this.brain) return;
    const session = await this.get(sessionId);
    if (!session || !sessionOffersBrain(session)) return;
    const blob = sessionDistillTail(session.messages);
    if (!blob.trim()) return;
    await this.brain.distillText(blob, {
      repo: await this.brainScope(session),
      sessionId,
      actor: "distiller",
    });
  }

  async refreshMcp(): Promise<void> {
    const config = await this.store.loadConfig();
    await this.mcp.setServers(config.mcpServers ?? []);
  }

  listMachines(): VmInstance[] {
    return [
      ...this.hypervisor.list(),
      ...this.docker.list(),
      ...[...this.workers.values()].flatMap((client) => client.list()),
    ];
  }

  getMachine(id: string): VmInstance | undefined {
    return this.hypervisor.get(id) ?? this.docker.get(id) ?? this.workerVm(id);
  }

  dockerKind(): DockerEngine["kind"] {
    return this.docker.kind;
  }

  hasCachedDockerImage(image: string): Promise<boolean> {
    if (!parseDockerImage(image) || image.startsWith("-")) return Promise.resolve(false);
    return this.docker.hasImage?.(image) ?? Promise.resolve(false);
  }

  private dockerReadyCache: { at: number; ready: Promise<boolean> } | null = null;

  /** Whether the container daemon answers (`docker info`), cached for a few seconds. */
  dockerReady(): Promise<boolean> {
    if (this.docker.kind !== "docker") return Promise.resolve(false);
    const now = Date.now();
    if (!this.dockerReadyCache || now - this.dockerReadyCache.at > 10_000) {
      this.dockerReadyCache = {
        at: now,
        ready: this.docker.available().catch(() => false),
      };
    }
    return this.dockerReadyCache.ready;
  }

  async resetAll(): Promise<void> {
    const sessions = await this.list();
    await Promise.all(sessions.map((session) => this.abortChat(session.id).catch(() => undefined)));
    for (const session of sessions) {
      if (session.remoteGuestId || this.machineLifecycle.isStartingCompute(session.id)) {
        await this.stopVm(session.id);
      }
    }
    await this.reapOrphanCompute();
    if ((await this.compute.listOrphans(new Set())).length) {
      throw new Error(
        "Cloud compute cleanup is pending. Finish cleanup before resetting local data.",
      );
    }
    for (const session of sessions) {
      await this.remove(session.id).catch(() => undefined);
    }
    for (const vm of this.listMachines()) {
      this.guests.drop(vm.id);
      await this.hypervisor.destroy(vm.id).catch(() => undefined);
      await this.docker.destroy(vm.id).catch(() => undefined);
    }
    for (const client of this.workers.values()) {
      for (const vm of client.list()) {
        this.guests.drop(vm.id);
        await client.destroy(vm.id).catch(() => undefined);
      }
    }
    this.workers.clear();
    for (const sessionId of [...this.proxies.keys()]) this.closeProxy(sessionId);
    for (const sessionId of [...this.ideTunnels.keys()]) this.closeIdeTunnel(sessionId);
    for (const decide of this.approvals.values()) decide("cancelled");
    this.aborts.clear();
    this.cloned.clear();
    this.cloneInflight.clear();
    this.cloneProgressAt.clear();
    this.cloneOutputBuf.clear();
    this.imageBuildNoted.clear();
    this.imageBuildFinished.clear();
    this.imageBuildAt.clear();
    this.imageBuildChain.clear();
    this.envApplied.clear();
    this.turnEpoch.clear();
    this.approvals.clear();
    this.draining.clear();
    this.pendingTurnPrompt.clear();
    this.guestBoot.clear();
    this.boots.reset();
    this.bootSetupPending.clear();
    this.startPromptResumed.clear();
    this.pendingCreateAssetIds.clear();
    this.design.reset();
    await this.mcp.setServers([]);
  }

  private bindHypervisor(hypervisor: Hypervisor): void {
    if (this.bound.has(hypervisor)) return;
    this.bound.add(hypervisor);
    hypervisor.onStatus((id, status, error) => {
      void this.onVmStatus(id, status, error);
    });
    hypervisor.onBootStep?.((id, step) => {
      const sessionId = hypervisor.get(id)?.sessionId;
      if (sessionId) this.boots.step(sessionId, step);
    });
  }

  private bindDocker(docker: DockerEngine): void {
    if (this.bound.has(docker)) return;
    this.bound.add(docker);
    docker.onStatus((id, status, error) => {
      void this.onVmStatus(id, status, error);
    });
    docker.onBuild((id, progress) => this.queueImageBuild(id, progress));
    docker.onBootStep?.((id, step) => {
      const sessionId = docker.get(id)?.sessionId;
      if (sessionId) this.boots.step(sessionId, step);
    });
  }

  private engine(session: AgentSession): Hypervisor | DockerEngine {
    return sessionRuntime(session) === "docker" ? this.docker : this.hypervisor;
  }

  private isWorkerSession(session: { placement?: AgentSession["placement"] }): boolean {
    return sessionPlacement(session) === "worker";
  }

  private isWorkerHost(session: AgentSession): boolean {
    return this.isWorkerSession(session) && sessionRuntime(session) === "host";
  }

  private sessionNeedsGuest(session: AgentSession): boolean {
    return runtimeNeedsGuest(sessionRuntime(session)) || this.isWorkerHost(session);
  }

  private workerVm(id: string): VmInstance | undefined {
    for (const client of this.workers.values()) {
      const vm = client.get(id);
      if (vm) return vm;
    }
    return undefined;
  }

  private async requireWorker(session: AgentSession): Promise<WorkerClient> {
    return requireWorker(this.internals, session);
  }

  private withPlane(client: WorkerClient, planeId?: string): WorkerClient {
    client.planeId = planeId;
    return client;
  }

  pipeWorkerDisplay(vmId: string, ws: import("ws").WebSocket): boolean {
    return pipeWorkerDisplay(this.internals, vmId, ws);
  }

  startWorkerReaper(intervalMs = 30_000): void {
    return startWorkerReaper(this.internals, intervalMs);
  }

  async reapIdleWorkerGuests(now = Date.now()): Promise<number> {
    return reapIdleWorkerGuests(this.internals, now);
  }

  async assertSandboxWorkersRetained(
    current: WorkerBackend[],
    next: WorkerBackend[],
  ): Promise<void> {
    return assertSandboxWorkersRetained(this.internals, current, next);
  }

  async verifyComputeWorker(backend: WorkerBackend): Promise<void> {
    if (!this.compute.verify)
      throw new Error("Cloud worker verification is unavailable on this server");
    await this.compute.verify(backend);
  }

  async pendingComputeCleanup(): Promise<import("@locus/compute").ComputeOrphan[]> {
    const live = new Set(
      (await this.list())
        .map((session) => session.remoteGuestId)
        .filter((id): id is string => !!id),
    );
    return (await this.compute.listOrphans(live)).filter(
      ({ sessionId }) => !sessionId || !this.machineLifecycle.isStartingCompute(sessionId),
    );
  }

  async reapOrphanCompute(): Promise<number> {
    return reapOrphanCompute(this.internals);
  }

  private async destroyWorkerGuest(session: AgentSession): Promise<void> {
    return destroyWorkerGuest(this.internals, session);
  }

  private attachWorkerGuest(session: AgentSession, client: WorkerClient, vm: VmInstance): void {
    this.guests.setRemote(vm.id, client.guestRuntime(vm.id, session.os));
  }

  async list(): Promise<AgentSession[]> {
    const sessions = await this.store.loadSessions();
    return sessions.sort(compareSessionsForList);
  }

  async get(id: string): Promise<AgentSession | undefined> {
    return this.store.getSession(id);
  }

  async workspaceShellRoot(sessionId: string): Promise<string | undefined> {
    const session = await this.get(sessionId);
    if (!session || sessionRuntime(session) !== "host") return undefined;
    return this.hostRoot(session);
  }

  /** Terminal mode target: the host folder, or a running local Docker container. */
  async agentTerminalTarget(sessionId: string): Promise<AgentTerminalResolution> {
    const session = await this.get(sessionId);
    if (!session) return { reason: "Session not found", defaultPreset: "shell" };
    const config = await this.store.loadConfig();
    const provider = config.providers.find((row) => row.id === session.providerId);
    const defaultPreset = defaultAgentTerminalPresetId(provider);
    const runtime = sessionRuntime(session);
    if (this.isWorkerSession(session)) {
      return { reason: "Terminal mode is not available for worker sessions.", defaultPreset };
    }
    if (runtime === "host") {
      return { target: { runtime, cwd: this.hostRoot(session) }, defaultPreset };
    }
    if (runtime !== "docker") {
      return { reason: "Terminal mode is not available for VM sessions.", defaultPreset };
    }
    const vm = session.vmId ? this.docker.get(session.vmId) : undefined;
    if (!this.docker.liveEngine || !vm?.containerId || !isGuestReady(vm.status)) {
      return { reason: "Start the container to open a terminal.", defaultPreset };
    }
    return { target: { runtime, containerId: vm.containerId }, defaultPreset };
  }

  async promoteIdeToDocker(sessionId: string, runtime: "docker" | "host" = "docker") {
    const session = await this.require(sessionId);
    if (!isIdeSession(session)) throw new Error("Not an IDE workspace");
    const created = await this.create({
      title: session.title,
      os: session.os,
      templateId: session.templateId,
      runtime,
      dockerImage: runtime === "docker" ? DEFAULT_DOCKER_IMAGE : undefined,
      providerId: session.providerId,
      model: session.model,
      repo: session.repo,
      repoId: session.repoId,
      extraRepos: session.extraRepos,
      extraRepoIds: session.extraRepoIds,
      bypassGates: effectiveBypassGates(
        session.bypassGates,
        (await this.store.loadConfig()).managedPolicy,
      ),
      startVm: true,
    });
    const src = this.hostRoot(session);
    const dest = this.dockerWorkspaceRoot(created);
    await mkdir(dest, { recursive: true });
    try {
      await cp(src, dest, { recursive: true, force: true });
    } catch (err) {
      await this.remove(created.id).catch(() => undefined);
      throw err;
    }
    return this.require(created.id);
  }

  async ideUrl(sessionId: string): Promise<{ url: string | null }> {
    const session = await this.require(sessionId);
    if (sessionRuntime(session) !== "docker" || this.isWorkerSession(session)) return { url: null };
    const vm = session.vmId ? this.docker.get(session.vmId) : undefined;
    const image = vm?.dockerImage ?? session.dockerImage ?? "";
    if (!vm?.containerId || !isGuestReady(vm.status) || !isLocusAgentImage(image))
      return { url: null };
    const existing = this.ideTunnels.get(sessionId);
    if (existing?.host === "127.0.0.1") return { url: `http://127.0.0.1:${existing.port}/` };
    if (existing) this.closeIdeTunnel(sessionId);
    const tunnel = await listenGuestLoopbackTunnel(vm.containerId, LOCUS_CODE_SERVER_PORT);
    if (tunnel.host !== "127.0.0.1") {
      tunnel.close();
      throw new Error("IDE tunnel must bind loopback");
    }
    this.ideTunnels.set(sessionId, tunnel);
    return { url: `http://127.0.0.1:${tunnel.port}/` };
  }

  /** Named Swarm teammates join the project roster. Coordinators stay off memberIds. */
  private async enrollSwarmTeammate(session: AgentSession): Promise<void> {
    return enrollSwarmTeammate(this.internals, session);
  }

  /** Bind a live session to a project, or clear `projectId` when leaving a team. */
  async assignProject(id: string, projectId: string | undefined): Promise<AgentSession> {
    const next = projectId?.trim() || undefined;
    const session = await this.store.mutateSession(id, (current) => {
      if (next) current.projectId = next;
      else delete current.projectId;
    });
    if (!session) throw new Error(`Session not found: ${id}`);
    this.hub.broadcast({ type: "session.updated", session });
    return session;
  }

  async create(
    input: CreateSessionInput,
    opts?: {
      waitUntilStarted?: boolean;
      /**
       * Server-only: git checkout to branch a Host worktree from, trusted as-is (it may sit
       * under the data directory, e.g. the bundled sample repo). Never taken from a request.
       */
      worktreeSource?: string;
      /** Server-only: wake this session when the first turn ends. */
      notifySessionId?: string;
    },
  ): Promise<AgentSession> {
    return create(this.internals, input, opts);
  }

  private async startFirstPrompt(
    sessionId: string,
    prompt?: string,
    attachments?: ChatAttachment[],
    extraAssetIds?: string[],
    notifySessionId?: string,
  ): Promise<void> {
    return startFirstPrompt(
      this.internals,
      sessionId,
      prompt,
      attachments,
      extraAssetIds,
      notifySessionId,
    );
  }

  /** First message for a new Swarm teammate — ask what their role on the team is. */
  private async seedSwarmWelcome(sessionId: string): Promise<void> {
    return seedSwarmWelcome(this.internals, sessionId);
  }

  /**
   * Persist attachments sent with the create-session payload so the first
   * prompt can reference them. Failures surface as a system message instead of
   * failing the whole session create.
   */
  private async storedCreateAttachments(
    session: AgentSession,
    input?: IncomingAttachmentData[],
  ): Promise<ChatAttachment[] | undefined> {
    return storedCreateAttachments(this.internals, session, input);
  }

  private async resumeIgnoredStartPrompt(sessionId: string): Promise<void> {
    return resumeIgnoredStartPrompt(this.internals, sessionId);
  }

  private async dropIgnoredStartTail(sessionId: string): Promise<void> {
    return dropIgnoredStartTail(this.internals, sessionId);
  }

  private async continueExistingTurn(sessionId: string, userText: string): Promise<void> {
    if (this.aborts.has(sessionId)) return;
    const epoch = (this.turnEpoch.get(sessionId) ?? 0) + 1;
    this.turnEpoch.set(sessionId, epoch);
    const abort = new AbortController();
    this.aborts.set(sessionId, abort);
    try {
      await this.snapshotTurn(sessionId);
      await this.patch(sessionId, { status: "running", pauseAfterRound: undefined });
      void this.runAgentLoop(sessionId, userText, abort, epoch, false);
    } catch (err) {
      if (this.aborts.get(sessionId) === abort) this.aborts.delete(sessionId);
      throw err;
    }
  }

  private async dropAssistantMessage(sessionId: string, replyId: string): Promise<void> {
    await this.store.mutateSession(sessionId, (current) => {
      current.messages = current.messages.filter((message) => message.id !== replyId);
    });
    this.hub.broadcast({ type: "session.updated", session: await this.require(sessionId) });
  }

  async startVm(sessionId: string): Promise<VmInstance> {
    return this.guestBoot.startVm(sessionId);
  }

  /** Current boot step list for a session (also broadcast as `boot.progress`). */
  bootProgress(sessionId: string): BootProgress | undefined {
    return this.boots.get(sessionId);
  }

  private async maybeFinishBootSteps(sessionId: string): Promise<void> {
    return this.machineLifecycle.maybeFinishBootSteps(sessionId);
  }

  private async bootGuest(sessionId: string, waitUntilStarted: boolean): Promise<void> {
    return this.guestBoot.bootGuest(sessionId, waitUntilStarted);
  }

  private async startGuestIfNeeded(sessionId: string): Promise<void> {
    return this.guestBoot.startGuestIfNeeded(sessionId);
  }

  private async waitForGuestIfStarting(sessionId: string, abort: AbortController): Promise<void> {
    return this.guestBoot.waitForGuestIfStarting(sessionId, abort);
  }

  /** Land Design/Games/Assets kits after a worker guest exists (`writeWorkspace` needs `vmId`). */
  private async landStudioWorkspace(sessionId: string, extraAssetIds?: string[]): Promise<void> {
    const live = await this.require(sessionId);
    if (isDesignSession(live)) await this.design.landKit(sessionId, live.designSystemId);
    if (isGameSession(live)) {
      await this.design.landGameKit(sessionId, live.designSystemId);
      const pending = extraAssetIds ?? this.pendingCreateAssetIds.get(sessionId);
      this.pendingCreateAssetIds.delete(sessionId);
      await this.linkCreateAssets(sessionId, pending);
      if (live.gameStyleId) {
        await this.design.applyGameStyleBrief(sessionId, live.gameStyleId);
      }
    }
    if (isAssetSession(live)) {
      await this.design.landAssetKit(sessionId, live.designSystemId);
      if (live.assetStyleId) {
        await this.design.applyAssetStyleBrief(sessionId, live.assetStyleId);
      }
      if (live.assetBuild) {
        await this.design.applyAssetBuildBrief(sessionId, live.assetBuild);
      }
    }
  }

  async stopVm(sessionId: string): Promise<void> {
    return this.machineLifecycle.stopVm(sessionId);
  }

  async pauseVm(sessionId: string): Promise<VmInstance> {
    return this.machineLifecycle.pauseVm(sessionId);
  }

  async resumeVm(sessionId: string): Promise<VmInstance> {
    return this.machineLifecycle.resumeVm(sessionId);
  }

  async workerConnection(
    sessionId: string,
  ): Promise<import("@locus/shared").WorkerConnectionStatus> {
    return workerConnection(this.internals, sessionId);
  }

  async resumeWorkerCheckpoint(sessionId: string): Promise<AgentSession> {
    return resumeWorkerCheckpoint(this.internals, sessionId);
  }

  async vmLogs(sessionId: string): Promise<string> {
    const session = await this.require(sessionId);
    if (!session.vmId) return "";
    if (this.isWorkerSession(session)) {
      return (await this.requireWorker(session)).logs(session.vmId);
    }
    return this.engine(session).logs(session.vmId);
  }

  logsForMachine(vmId: string): string {
    if (this.hypervisor.get(vmId)) return this.hypervisor.logs(vmId);
    if (this.docker.get(vmId)) return this.docker.logs(vmId);
    return "";
  }

  async remove(sessionId: string, opts?: { discardBranch?: boolean }): Promise<void> {
    this.assertAttemptNotVerifying(sessionId);
    let session = await this.require(sessionId);
    if (session.remoteGuestId || this.machineLifecycle.isStartingCompute(sessionId)) {
      await this.stopVm(sessionId);
      session = await this.require(sessionId);
    }
    await this.killBackgroundProcesses(session).catch(() => undefined);
    this.guestBoot.dropExpected(sessionId);
    this.closeProxy(sessionId);
    this.closeIdeTunnel(sessionId);
    if (session.vmId) {
      this.guests.drop(session.vmId);
      if (this.isWorkerSession(session)) {
        await (
          await this.requireWorker(session).catch(() => undefined)
        )
          ?.destroy(session.vmId)
          .catch(() => undefined);
      } else {
        if (sessionRuntime(session) === "docker" && !this.docker.get(session.vmId)) {
          const persisted = (await this.store.loadVms()).find((row) => row.id === session.vmId);
          if (persisted) this.docker.adopt?.(persisted);
        }
        await this.engine(session)
          .destroy(session.vmId)
          .catch(() => undefined);
      }
      await this.store.deleteVm(session.vmId).catch(() => undefined);
    }
    this.guests.drop(`host:${sessionId}`);
    if (sessionRuntime(session) === "host") {
      await rm(hostWorkspaceDir(this.store.dataDir, sessionId), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
    }
    if (session.worktree) await this.dropWorktree(session, opts?.discardBranch === true);
    await rm(join(this.store.dataDir, "checkpoints", sessionId), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    await rm(join(this.store.dataDir, "traces", `${sessionId}.jsonl`), { force: true }).catch(
      () => undefined,
    );
    await deleteDesignHistory(this.store.dataDir, sessionId);
    await deleteDesignStudio(this.store.dataDir, sessionId);
    await deleteGameShare(this.store.dataDir, sessionId);
    for (const id of EXPLORE_DIRECTION_IDS) this.variantPlays.delete(`${sessionId}:${id}`);
    this.clearThinking(sessionId);
    this.repoMapCache.delete(sessionId);
    dropWorkspaceIndex(indexCacheDir(this.store.dataDir, sessionId));
    dropGrepIndex(indexCacheDir(this.store.dataDir, sessionId));
    await rm(indexCacheDir(this.store.dataDir, sessionId), { recursive: true, force: true }).catch(
      () => undefined,
    );
    await rm(workerMirrorDir(this.store.dataDir, sessionId), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    await rm(vmTreeDir(this.store.dataDir, sessionId), { recursive: true, force: true }).catch(
      () => undefined,
    );
    await rm(hostChromeProfileDir(this.store.dataDir, sessionId), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    await rm(hostChromeProfileDir(this.store.dataDir, `${sessionId}-pw`), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    await rm(hostChromeProfileDir(this.store.dataDir, `${sessionId}-rank`), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    await rm(join(dockerWorkspaceDir(this.store.dataDir, sessionId), LOCUS_CHROME_PROFILE_DIR), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    await this.agentCanvases.remove(sessionId);
    await this.store.deleteSession(sessionId);
    this.hub.broadcast({ type: "session.deleted", id: sessionId });
  }

  async appendMessage(sessionId: string, message: ChatMessage): Promise<AgentSession> {
    if (message.screenshotBase64) {
      const name = `${message.id}.png`;
      try {
        await writeScreenshot(this.store.dataDir, sessionId, name, message.screenshotBase64);
        message.screenshotName = name;
      } catch {
        /* keep the in-memory screenshot for this process */
      }
    }
    if (message.images?.length) {
      const images: ChatImage[] = [];
      for (let i = 0; i < message.images.length; i += 1) {
        const img = message.images[i]!;
        if (!img.base64) {
          images.push(img);
          continue;
        }
        const name = img.name && /\.png$/i.test(img.name) ? img.name : `${message.id}-img-${i}.png`;
        try {
          await writeScreenshot(this.store.dataDir, sessionId, name, img.base64);
          images.push({ mime: img.mime || "image/png", name, base64: img.base64 });
        } catch {
          images.push(img);
        }
      }
      message.images = images;
    }
    const session = await this.store.mutateSession(sessionId, (current) => {
      current.messages.push(message);
    });
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    this.hub.broadcast({ type: "chat.message", sessionId, message });
    this.hub.broadcast({ type: "session.updated", session });
    return session;
  }

  async sendChat(
    sessionId: string,
    content: string,
    opts?: {
      plan?: boolean;
      skill?: string;
      steer?: boolean;
      /** Abort a running turn and start this prompt as a new turn instead of queueing. */
      interrupt?: boolean;
      attachments?: IncomingAttachment[] | ChatAttachment[];
      /** Open editor path; ranks that file first in the repo map. */
      focusPath?: string;
      /** Asset session ids to copy into vendor/assets (Game/Design). */
      assetRefs?: string[];
      /** When this peer turn ends / needs_you / fails, wake this session asynchronously. */
      notifySessionId?: string;
      /**
       * When false with notifySessionId, post the peer reply on the shared
       * transcript without a coordinator LLM turn for ordinary `done`.
       */
      wakeRequester?: boolean;
      workerRecovery?: boolean;
    },
  ): Promise<void> {
    const session = await this.require(sessionId);
    this.assertAttemptNotVerifying(sessionId);
    if (this.recoveringWorkerTurns.has(sessionId) && !opts?.workerRecovery)
      throw new Error("Worker recovery is already running");
    const incoming = (opts?.attachments ?? []).filter((row): row is IncomingAttachment =>
      Boolean(
        row &&
        typeof row === "object" &&
        "contentBase64" in row &&
        typeof (row as IncomingAttachment).contentBase64 === "string",
      ),
    );
    const storedOnly = (opts?.attachments ?? []).filter((row): row is ChatAttachment =>
      Boolean(row && typeof row === "object" && "storedName" in row && !("contentBase64" in row)),
    );
    const capError = chatInputError(content, incoming.length + storedOnly.length);
    if (capError) throw new Error(capError);
    const attachments = incoming.length
      ? await persistChatAttachments(
          this.store.dataDir,
          sessionId,
          incoming,
          this.attachmentWorkspaceRoot(session),
        )
      : storedOnly;
    if (attachments.length && !this.repoWorkspaceClonePending(session)) {
      await this.syncChatAttachments(sessionId);
    }
    let body = applyAttachmentPromptNote(content, attachments);
    if (!body) throw new Error("Empty message");
    const notifySessionId = opts?.notifySessionId?.trim();
    const turning = session.status === "running" || this.aborts.has(sessionId);
    if (!opts?.skill && !opts?.plan) {
      const config = await this.store.loadConfig();
      const skills = mergeSkills(config.skills, await this.repoSkills(session));
      const hit = parseSkillCommand(body, skills, BUILTIN_SLASH_NAMES);
      if (hit) body = formatSkillPrompt(hit.skill, hit.rest);
    }
    if (turning) {
      if (opts?.interrupt) {
        this.haltTurn(sessionId);
        await this.resetRunningPlanSteps(sessionId);
        void this.cancelCursorCloudRun(sessionId);
      } else if (opts?.steer) {
        await this.appendSteer(sessionId, body, attachments, incoming);
        this.cursorCliSpawnAborts.get(sessionId)?.abort();
        this.llmStreamAborts.get(sessionId)?.abort();
        return;
      } else {
        const last = lastUserMessage(session.messages);
        if (
          !attachments.length &&
          (last?.content.trim() === body || this.pendingTurnPrompt.get(sessionId) === body)
        ) {
          return;
        }
        await this.enqueuePrompt(sessionId, content.trim(), { ...opts, attachments });
        return;
      }
    }
    const epoch = (this.turnEpoch.get(sessionId) ?? 0) + 1;
    this.turnEpoch.set(sessionId, epoch);
    this.aborts.get(sessionId)?.abort();
    const abort = new AbortController();
    this.aborts.set(sessionId, abort);
    this.pendingTurnPrompt.set(sessionId, body);
    try {
      await this.store.mutateSession(sessionId, (current) => {
        current.control = undefined;
        current.needsHuman = undefined;
        current.workerInterrupted = undefined;
        applyRequestedDefaultSubagent(current, content.trim());
        applyPromptTitle(current, content);
      });
      // Publish the user turn before snapshotTurn (disk/workspace copy) so the
      // composer does not sit empty while rewind state is captured.
      const rewindAt = (await this.require(sessionId)).messages.length;
      let image = firstImageBase64(incoming);
      let imageMime = image
        ? incoming.find((item) => item.mime.startsWith("image/"))?.mime
        : undefined;
      if (!image && attachments.length) {
        const stored = await storedImageBase64(this.store.dataDir, sessionId, attachments);
        image = stored?.base64;
        imageMime = stored?.mime;
      }
      const linked = await this.linkTurnAssets(sessionId, body, opts?.assetRefs);
      if (linked.note) body = `${body}\n\n${linked.note}`;
      const peerNote = await hostSessionMentionNote(session, body, {
        loadSessions: () => this.store.loadSessions(),
        workspaceRoot: (row) => this.workspaceRoot(row),
      });
      if (peerNote) body = `${body}\n\n${peerNote}`;
      const images = image
        ? [
            { base64: image, mime: imageMime ?? "image/png" },
            ...linked.images.filter((img) => img.base64 !== image),
          ]
        : linked.images;
      const first = images[0];
      const user: ChatMessage = {
        id: randomUUID(),
        role: "user",
        content: body,
        attachments: attachments.length ? attachments : undefined,
        screenshotBase64: first?.base64 ?? image,
        screenshotMime: first?.mime ?? (image ? imageMime : undefined),
        images: images.length ? images : undefined,
        createdAt: now(),
      };
      await this.appendMessage(sessionId, user);
      await this.dropDuplicateQueuedPrompt(sessionId, body, attachments.length > 0);
      this.pendingTurnPrompt.delete(sessionId);
      if (notifySessionId && notifySessionId !== sessionId) {
        this.peerHandoffs.set(sessionId, {
          requesterId: notifySessionId,
          task: body.slice(0, 500),
          wakeRequester: opts?.wakeRequester !== false,
        });
      }
      await this.patch(sessionId, { status: "running", pauseAfterRound: undefined });
      await this.snapshotTurn(sessionId, rewindAt);
      void this.runAgentLoop(sessionId, body, abort, epoch, Boolean(opts?.plan), opts?.focusPath);
    } catch (err) {
      this.pendingTurnPrompt.delete(sessionId);
      if (this.aborts.get(sessionId) === abort) this.aborts.delete(sessionId);
      throw err;
    }
  }

  private rememberCreateAssetIds(sessionId: string, extraIds?: string[]): void {
    const ids = parseAssetRefIds(extraIds);
    if (ids.length) this.pendingCreateAssetIds.set(sessionId, ids);
  }

  private async linkCreateAssets(sessionId: string, extraIds?: string[]): Promise<void> {
    const session = await this.require(sessionId);
    if (!canLinkAssetSessions(session.kind)) return;
    const wanted = [
      ...(session.assetRefs ?? []).map((row) => ({ sessionId: row.sessionId, slug: row.slug })),
      ...parseAssetRefIds(extraIds).map((id) => ({ sessionId: id })),
    ];
    if (!wanted.length) return;
    await this.design.linkAssetPacks(sessionId, wanted).catch(() => undefined);
  }

  private async linkTurnAssets(
    sessionId: string,
    content: string,
    extraIds?: string[],
  ): Promise<{ note: string; images: ChatImage[] }> {
    const session = await this.require(sessionId);
    if (!canLinkAssetSessions(session.kind)) return { note: "", images: [] };
    const sessions = await this.store.loadSessions();
    const mentioned = parseAssetMentions(content);
    const ids = [...parseAssetRefIds(extraIds)];
    for (const slug of mentioned) {
      const hit = resolveAssetMention(slug, sessions);
      if (hit && !ids.includes(hit.id)) ids.push(hit.id);
    }
    const wanted = [
      ...(session.assetRefs ?? []).map((row) => ({ sessionId: row.sessionId, slug: row.slug })),
      ...ids.map((id) => ({ sessionId: id })),
    ];
    if (!wanted.length) return { note: "", images: [] };
    const linked = await this.design.linkAssetPacks(sessionId, wanted).catch(() => null);
    if (!linked?.prompts.length) return { note: "", images: [] };
    const mentionedSlugs = new Set(mentioned.map((slug) => slug.toLowerCase()));
    const newly = linked.prompts.filter(
      (row) =>
        mentionedSlugs.has(row.slug.toLowerCase()) ||
        ids.includes(
          sessions.find((item) => item.assetPack?.slug === row.slug)?.id ??
            linked.refs.find((ref) => ref.slug === row.slug)?.sessionId ??
            "",
        ),
    );
    const images = newly.length ? linked.images.filter((img) => img.base64) : [];
    const note = newly.length
      ? `Linked ${newly.map((row) => `@asset:${row.slug}`).join(", ")} into /workspace/vendor/assets/. Load those files; do not redraw them.`
      : "";
    return { note, images };
  }

  private async linkedAssetsPrompt(session: AgentSession): Promise<string> {
    if (!canLinkAssetSessions(session.kind) || !session.assetRefs?.length) return "";
    try {
      const file = await this.workspace.readWorkspace(session.id, LINKED_ASSETS_INDEX);
      const parsed = JSON.parse(file.content) as { assets?: unknown };
      const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
      const prompts = assets
        .map(parseLinkedAssetPrompt)
        .filter((row): row is NonNullable<typeof row> => Boolean(row));
      if (prompts.length) return formatLinkedAssetsPrompt(prompts);
    } catch {
      /* fall through to session refs */
    }
    return formatLinkedAssetsPrompt(
      session.assetRefs.map((row) => ({
        slug: row.slug,
        title: row.title || row.slug,
        kind: isAssetPackKind(row.kind) ? row.kind : "sprite",
        dir: `vendor/assets/${row.slug}`,
        files: [],
        clips: [],
      })),
    );
  }

  private async runAgentLoop(
    sessionId: string,
    userText: string,
    abort: AbortController,
    epoch: number,
    planTurn = false,
    focusPath?: string,
  ): Promise<void> {
    return runAgentLoop(this.internals, sessionId, userText, abort, epoch, planTurn, focusPath);
  }

  /** Merge this /plan turn's prose, Cursor createPlan todos, and new task_list rows. */
  private async finishPlanTurn(
    sessionId: string,
    taskListAtStart: ReadonlyArray<Pick<TaskItem, "id" | "text" | "status">>,
  ): Promise<void> {
    return finishPlanTurn(this.internals, sessionId, taskListAtStart);
  }

  private async finishPlanTurnIfNeeded(
    sessionId: string,
    lastReplyId: string,
    planTurn: boolean,
    taskListAtStart: ReadonlyArray<Pick<TaskItem, "id" | "text" | "status">>,
  ): Promise<void> {
    return finishPlanTurnIfNeeded(
      this.internals,
      sessionId,
      lastReplyId,
      planTurn,
      taskListAtStart,
    );
  }

  private async runCursorCloudTurn(input: {
    sessionId: string;
    userText: string;
    abort: AbortController;
    turnId: string;
    planTurn: boolean;
    stop: () => boolean;
  }): Promise<string> {
    return runCursorCloudTurn(this.internals, input);
  }

  private async snapshotStudioBaseline(sessionId: string): Promise<string> {
    const html = (await this.design.readCanvas(sessionId).catch(() => ({ html: null }))).html;
    this.gameCanvasBaseline.set(sessionId, html ?? "");
    this.studioTurnStart.set(sessionId, html ?? "");
    return html ?? "";
  }

  private studioIterateUnchanged(
    isGame: boolean,
    isAsset: boolean,
    isDesign: boolean,
    userText: string | undefined,
    html: string | null | undefined,
    sessionId: string,
  ): boolean {
    const turnStartHtml = this.studioTurnStart.get(sessionId);
    if (isGame) {
      return Boolean(gameIterateUnchangedNeedsHuman({ userText, html, turnStartHtml }));
    }
    if (isAsset) {
      return Boolean(assetIterateUnchangedNeedsHuman({ userText, html, turnStartHtml }));
    }
    if (isDesign) {
      return Boolean(designIterateUnchangedNeedsHuman({ userText, html, turnStartHtml }));
    }
    return false;
  }

  private rememberGoodStudioCanvas(sessionId: string, html: string): void {
    const next = html.trim();
    if (!next || !isCompleteHtmlDocument(next)) return;
    const prev = this.gameCanvasBaseline.get(sessionId) ?? "";
    if (canvasLooksWiped(prev, next)) return;
    this.gameCanvasBaseline.set(sessionId, html);
  }

  private async pinnedGameBuildHtml(sessionId: string): Promise<string> {
    try {
      const file = await this.workspace.readWorkspace(sessionId, GAME_STUDIO_PATH);
      if (!file?.content?.trim()) return "";
      const studio = parseGameStudio(JSON.parse(file.content));
      const id = studio.activeBuildId;
      if (!id) return "";
      const variant = await this.workspace.readWorkspace(sessionId, `.locus-variants/${id}.html`);
      return variant?.content ?? "";
    } catch {
      return "";
    }
  }

  private async restoreWipedCanvas(sessionId: string): Promise<boolean> {
    let before = this.gameCanvasBaseline.get(sessionId) ?? "";
    if (!before.trim() || before.trim().length < 800) {
      const pinned = await this.pinnedGameBuildHtml(sessionId);
      if (pinned.trim().length >= 800) before = pinned;
    }
    if (!before.trim() || before.trim().length < 800) return false;
    try {
      await this.workspace.writeWorkspace(sessionId, "index.html", before);
      this.hub.broadcast({ type: "canvas.updated", sessionId, html: before });
      return true;
    } catch {
      return false;
    }
  }

  private async primeGameTurn(sessionId: string, userText: string): Promise<string> {
    const html = await this.snapshotStudioBaseline(sessionId);
    let lastRun: ReturnType<typeof parseGameLastRun>;
    try {
      const file = await this.workspace.readWorkspace(sessionId, GAME_LAST_RUN_PATH);
      if (file?.content) lastRun = parseGameLastRun(JSON.parse(file.content));
    } catch {
      /* missing or not JSON */
    }
    const parts = [formatGameCanvasSnapshot({ html, lastRun })];
    if (gameCanvasBrokenPrompt(userText)) parts.push(GAME_CANVAS_IFRAME_NUDGE);
    return parts.join("\n\n");
  }

  private async primeAssetTurn(sessionId: string, userText: string): Promise<string> {
    const html = (await this.design.readCanvas(sessionId).catch(() => ({ html: null }))).html;
    const parts = [formatAssetCanvasSnapshot(html)];
    if (assetCanvasBrokenPrompt(userText)) parts.push(ASSET_CANVAS_IFRAME_NUDGE);
    return parts.join("\n\n");
  }

  private async primeDesignTurn(sessionId: string): Promise<string> {
    const html = await this.snapshotStudioBaseline(sessionId);
    return formatDesignCanvasSnapshot(html);
  }

  /** Live canvas facts for compact continue. Does not reset the turn-start mutate baseline. */
  private async liveCanvasSnapshot(session: AgentSession): Promise<string> {
    const html = (await this.design.readCanvas(session.id).catch(() => ({ html: null }))).html;
    if (isGameSession(session)) {
      let lastRun: ReturnType<typeof parseGameLastRun>;
      try {
        const file = await this.workspace.readWorkspace(session.id, GAME_LAST_RUN_PATH);
        if (file?.content) lastRun = parseGameLastRun(JSON.parse(file.content));
      } catch {
        /* missing or not JSON */
      }
      return formatGameCanvasSnapshot({ html, lastRun });
    }
    if (isAssetSession(session)) return formatAssetCanvasSnapshot(html);
    if (isDesignSession(session)) return formatDesignCanvasSnapshot(html);
    return "";
  }

  /** Prefix a CLI resume prompt with live canvas facts. Does not reset the turn-start mutate baseline. */
  private async prefixCliCanvasSnapshot(
    sessionId: string,
    prompt: string,
    planTurn: boolean,
    turnId?: string,
  ): Promise<string> {
    if (planTurn || !prompt.trim()) return prompt;
    const session = await this.require(sessionId);
    if (!isCanvasSession(session)) return prompt;
    const snap = (await this.liveCanvasSnapshot(session)).trim();
    if (!snap) return prompt;
    if (
      prompt.startsWith("Game canvas snapshot") ||
      prompt.startsWith("Asset canvas snapshot") ||
      prompt.startsWith("Design canvas snapshot")
    ) {
      return prompt;
    }
    // Nudge rounds resume the same CLI thread, which already holds the last snapshot sent this
    // turn. Resending an unchanged canvas only burns input tokens.
    const last = turnId ? this.cliCanvasSnapshotSent.get(sessionId) : undefined;
    if (last && last.turnId === turnId && last.snap === snap) {
      return `${CLI_CANVAS_UNCHANGED_NOTE}\n\n${prompt}`;
    }
    if (turnId) this.cliCanvasSnapshotSent.set(sessionId, { turnId, snap });
    return `${snap}\n\n${prompt}`;
  }

  private cliTurnContinuePorts(): CliTurnContinuePorts {
    return {
      require: (id) => this.require(id),
      codingVerifyOptions: (session) => this.codingVerifyOptions(session),
      hasSteerAfter: (id, replyId) => this.hasSteerAfter(id, replyId),
      flushStreaming: (id) => this.design.flushStreaming(id),
      readCanvas: (id) => this.design.readCanvas(id),
      recoverCanvas: (id) => this.design.recover(id),
      restoreWipedCanvas: (id) => this.restoreWipedCanvas(id),
      rememberGoodStudioCanvas: (id, html) => this.rememberGoodStudioCanvas(id, html),
      leftoverAdherenceNudge: (session, html) => this.leftoverAdherenceNudge(session, html),
      gameSource: (id, html) => this.gameSource(id, html),
      studioGameReview: (session, html) => this.studioGameReview(session, html),
      studioIterateUnchanged: (input) =>
        this.studioIterateUnchanged(
          input.isGame,
          input.isAsset,
          input.isDesign,
          input.userText,
          input.html,
          input.sessionId,
        ),
      prefixPrompt: (id, prompt, planTurn, turnId) =>
        this.prefixCliCanvasSnapshot(id, prompt, planTurn, turnId),
      appendMessage: (id, message) => this.appendMessage(id, message),
      gameCanvasBaseline: (id) => this.gameCanvasBaseline.get(id),
      traces: this.traces,
      now,
    };
  }

  private async continueAfterCliRound(
    input: Parameters<typeof continueAfterCliRound>[1],
  ): Promise<Awaited<ReturnType<typeof continueAfterCliRound>>> {
    return continueAfterCliRound(this.cliTurnContinuePorts(), input);
  }

  private hostCliTurnPorts(): HostCliTurnPorts {
    return {
      require: (id) => this.require(id),
      codingVerifyOptions: (session) => this.codingVerifyOptions(session),
      loadConfig: () => this.store.loadConfig(),
      dataDir: this.store.dataDir,
      appendMessage: (id, message) => this.appendMessage(id, message),
      patch: (id, body) => this.patch(id, body as never),
      patchMeta: (id, body) => this.patchMeta(id, body),
      isWorkerSession: (session) => this.isWorkerSession(session),
      workspaceRoot: (session) => this.workspaceRoot(session),
      writeWorkspace: (id, rel, body) => this.workspace.writeWorkspace(id, rel, body),
      cursorCliSpawner: () => this.cursorCliSpawner,
      claudeCodeSpawner: () => this.claudeCodeSpawner,
      codexCliSpawner: () => this.codexCliSpawner,
      kiroCliSpawner: () => this.kiroCliSpawner,
      genericCliSpawner: () => this.genericCliSpawner,
      requireWorker: (session) => this.requireWorker(session),
      spawnOnWorker: (client, vmId, sessionId, req) =>
        this.workerCursorCliHandle(client, vmId, sessionId, req),
      guestSsh: async (session) => {
        if (!session.vmId) return undefined;
        const vm = this.getMachine(session.vmId);
        if (!vm?.ssh) return undefined;
        return {
          host: vm.ssh.host,
          port: vm.ssh.port,
          username: vm.ssh.username,
          identityFile: vm.ssh.identityFile,
        };
      },
      primeStudioTurn: async (id, text) => {
        const live = await this.require(id);
        if (isGameSession(live)) return this.primeGameTurn(id, text);
        if (isAssetSession(live)) {
          await this.snapshotStudioBaseline(id);
          return this.primeAssetTurn(id, text);
        }
        if (isDesignSession(live)) return this.primeDesignTurn(id);
        return undefined;
      },
      cursorCliAttachmentNote: (id, workspace, user, promptText, worker) =>
        this.cursorCliAttachmentNote(id, workspace, user, promptText, worker),
      recordCursorCliContext: (id, prompt) => this.recordCursorCliContext(id, prompt),
      spawnControl: mapCliSpawnControl(this.cursorCliSpawnAborts, this.cliGitTurns),
      traces: this.traces,
      appendThinking: (id, messageId, text) => this.appendThinking(id, messageId, text),
      clearThinking: (id) => this.clearThinking(id),
      appendDelta: (id, messageId, delta) => this.appendDelta(id, messageId, delta),
      applyCursorCliUsage: (id, messageId, ev) => this.applyCursorCliUsage(id, messageId, ev),
      upsertCursorToolCall: (id, replyId, ev, turnId, round) =>
        this.upsertCursorToolCall(id, replyId, ev, turnId, round),
      applyCursorRunResult: (id, replyId, ev, sawText) =>
        this.applyCursorRunResult(id, replyId, ev, sawText),
      hasSteerAfter: (id, replyId) => this.hasSteerAfter(id, replyId),
      continueAfterCliRound: (input) => this.continueAfterCliRound(input),
      cliMcpGrant: (sessionId) => this.cliMcpGateway.issue(sessionId),
      now,
    };
  }

  private async runHostCliTurn(input: {
    sessionId: string;
    userText: string;
    abort: AbortController;
    turnId: string;
    planTurn: boolean;
    stop: () => boolean;
    kind: HostCliKind;
    budgetStop?: (round: number) => Promise<boolean>;
  }): Promise<string> {
    return runHostCliTurn(this.hostCliTurnPorts(), input);
  }

  private workerCursorCliHandle(
    client: WorkerClient,
    vmId: string,
    sessionId: string,
    req: CursorCliSpawnRequest,
  ): CursorCliSpawnHandle {
    return workerCursorCliHandle(this.internals, client, vmId, sessionId, req);
  }

  private async answerWorkerCliMcp(
    client: WorkerClient,
    vmId: string,
    sessionId: string,
    mcp: { id: string; path: string; body: unknown },
  ): Promise<void> {
    return answerWorkerCliMcp(this.internals, client, vmId, sessionId, mcp);
  }

  private async cursorCliAttachmentNote(
    sessionId: string,
    workspace: string,
    user?: ReturnType<typeof lastUserMessage>,
    promptText = "",
    worker = false,
  ): Promise<string> {
    return cursorCliAttachmentNote(this.internals, sessionId, workspace, user, promptText, worker);
  }

  private async cursorPromptImages(
    sessionId: string,
    user?: ReturnType<typeof lastUserMessage>,
  ): Promise<Array<{ data: string; mimeType: string }>> {
    return cursorPromptImages(this.internals, sessionId, user);
  }

  private async upsertCursorToolCall(
    sessionId: string,
    replyId: string,
    ev: Extract<CursorCloudEvent, { type: "tool_call" }>,
    turnId: string,
    round: number,
  ): Promise<void> {
    return upsertCursorToolCall(this.internals, sessionId, replyId, ev, turnId, round);
  }

  private async applyCursorCreatePlan(
    sessionId: string,
    replyId: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    return applyCursorCreatePlan(this.internals, sessionId, replyId, args);
  }

  private async applyCursorRunResult(
    sessionId: string,
    replyId: string,
    ev: Extract<CursorCloudEvent, { type: "result" }>,
    sawText: boolean,
  ): Promise<void> {
    return applyCursorRunResult(this.internals, sessionId, replyId, ev, sawText);
  }

  private async cancelCursorCloudRun(sessionId: string): Promise<void> {
    return cancelCursorCloudRun(this.internals, sessionId);
  }

  async abortChat(sessionId: string): Promise<void> {
    this.haltTurn(sessionId);
    await this.pauseQueue(sessionId);
    await this.resetRunningPlanSteps(sessionId);
    await this.cancelCursorCloudRun(sessionId);
  }

  /** Stop the in-flight turn without pausing the follow-up queue. */
  private haltTurn(sessionId: string): void {
    this.aborts.get(sessionId)?.abort();
    this.aborts.delete(sessionId);
    this.cursorCliSpawnAborts.get(sessionId)?.abort();
    this.cursorCliSpawnAborts.delete(sessionId);
    this.llmStreamAborts.get(sessionId)?.abort();
    this.llmStreamAborts.delete(sessionId);
    this.cancelApprovals(sessionId);
  }

  async changeQueuedPrompt(
    sessionId: string,
    itemId: string,
    action: unknown,
    text?: unknown,
    paused?: unknown,
  ) {
    const updated = await this.store.mutateSession(sessionId, (current) => {
      const queue = current.queue ?? [];
      const index = queue.findIndex((item) => item.id === itemId);
      const item = queue[index];
      if (!item) throw new Error("Queued prompt not found");
      if (action === "edit") {
        if (typeof text !== "string" || (!text.trim() && !item.attachments?.length))
          throw new Error("Enter a prompt");
        const error = chatInputError(text, item.attachments?.length);
        if (error) throw new Error(error);
        if (
          text.trim() &&
          !item.attachments?.length &&
          text.trim() === lastUserMessage(current.messages)?.content.trim()
        )
          throw new Error("That prompt already ran. Edit it or use Send now.");
        item.text = text.trim();
        if (typeof paused === "boolean") item.paused = paused || undefined;
      } else if (action === "up" || action === "down") {
        const target = index + (action === "up" ? -1 : 1);
        if (queue[target]) {
          queue.splice(index, 1);
          queue.splice(target, 0, item);
        }
      } else if (action === "remove") {
        queue.splice(index, 1);
        if (!queue.length) {
          current.queue = undefined;
          current.queuePaused = undefined;
        }
      } else throw new Error("Unknown queue action");
    });
    if (!updated) throw new Error("Session not found");
    this.hub.broadcast({ type: "session.updated", session: updated });
    if (
      action === "edit" &&
      paused === false &&
      !updated.queuePaused &&
      updated.status !== "running"
    ) {
      await this.drainQueue(sessionId);
      return this.require(sessionId);
    }
    return updated;
  }

  async sendQueuedNow(sessionId: string, itemId: string): Promise<AgentSession> {
    const current = await this.require(sessionId);
    if (!(current.queue ?? []).some((row) => row.id === itemId)) {
      throw new Error("Queued prompt not found");
    }
    // Abort before popping so a finishing turn cannot drainQueue the remaining
    // items while this prompt is still being persisted.
    this.haltTurn(sessionId);
    let popped: PromptQueueItem | undefined;
    const updated = await this.store.mutateSession(sessionId, (session) => {
      const queue = session.queue ?? [];
      const index = queue.findIndex((row) => row.id === itemId);
      if (index < 0) throw new Error("Queued prompt not found");
      popped = queue[index];
      const rest = queue.filter((row) => row.id !== itemId);
      session.queue = rest.length ? rest : undefined;
      if (!rest.length) session.queuePaused = undefined;
    });
    if (!updated || !popped) throw new Error(`Session not found: ${sessionId}`);
    this.hub.broadcast({ type: "session.updated", session: updated });
    try {
      await this.sendChat(sessionId, popped.text, {
        plan: popped.plan,
        skill: popped.skill,
        attachments: popped.attachments,
        interrupt: true,
        notifySessionId: popped.notifySessionId,
        wakeRequester: popped.wakeRequester,
      });
    } catch (err) {
      const restored = await this.store
        .mutateSession(sessionId, (current) => {
          current.queue = normalizePromptQueue([popped!, ...(current.queue ?? [])]);
        })
        .catch(() => undefined);
      if (restored) this.hub.broadcast({ type: "session.updated", session: restored });
      throw err;
    }
    return this.require(sessionId);
  }

  private async appendSteer(
    sessionId: string,
    body: string,
    attachments: ChatAttachment[],
    incoming: IncomingAttachment[],
  ): Promise<void> {
    await this.require(sessionId);
    let image = firstImageBase64(incoming);
    let imageMime = image
      ? incoming.find((item) => item.mime.startsWith("image/"))?.mime
      : undefined;
    if (!image && attachments.length) {
      const stored = await storedImageBase64(this.store.dataDir, sessionId, attachments);
      image = stored?.base64;
      imageMime = stored?.mime;
    }
    await this.store.mutateSession(sessionId, (current) => {
      applyRequestedDefaultSubagent(current, body);
    });
    await this.appendMessage(sessionId, {
      id: randomUUID(),
      role: "user",
      content: body,
      steer: true,
      attachments: attachments.length ? attachments : undefined,
      screenshotBase64: image,
      screenshotMime: image ? imageMime : undefined,
      createdAt: now(),
    });
  }

  private async hasSteerAfter(sessionId: string, replyId: string): Promise<boolean> {
    const session = await this.get(sessionId);
    if (!session) return false;
    const index = session.messages.findIndex((message) => message.id === replyId);
    if (index < 0) return false;
    return session.messages.slice(index + 1).some((message) => message.role === "user");
  }

  private async tryLlmCompact(input: {
    session: AgentSession;
    provider: LocusConfig["providers"][number];
    dropped: ChatMessage[];
    workingState: ReturnType<typeof sessionWorkingState>;
    inspectedFiles?: string[];
    abort: AbortController;
  }): Promise<string | undefined> {
    const droppedText = buildLlmCompactUserPrompt({
      dropped: input.dropped,
      workingState: input.workingState,
      inspectedFiles: input.inspectedFiles,
    });
    if (!droppedText.trim()) return undefined;
    let text = "";
    try {
      const stream = runChatTurn(
        this.budgets.trackCompletion((req) => this.chatEngine(req)),
        {
          provider: input.provider,
          model: input.session.model,
          system: LLM_COMPACT_SYSTEM,
          messages: [
            {
              id: randomUUID(),
              role: "user",
              content: droppedText,
              createdAt: now(),
            },
          ],
          allowedTools: [],
          extraTools: [],
          maxTokens: 1024,
          signal: input.abort.signal,
        },
        { timeoutMs: 20_000, delaysMs: [200], idleMs: 15_000 },
      );
      for await (const ev of stream) {
        if (ev.type === "text") text += ev.text;
      }
    } catch {
      return undefined;
    }
    return formatLlmCompactNote(text, input.workingState, input.inspectedFiles);
  }

  private async patchSubagent(sessionId: string, live: SubagentLive): Promise<void> {
    const session = await this.store.mutateSession(sessionId, (current) => {
      const rows = [...(current.subagents ?? [])];
      const index = rows.findIndex((row) => row.id === live.id);
      const prev = index >= 0 ? rows[index] : undefined;
      const next: SubagentLive = {
        ...prev,
        ...live,
        lastLine: live.lastLine ?? prev?.lastLine,
        inputTokens: live.inputTokens ?? prev?.inputTokens,
        outputTokens: live.outputTokens ?? prev?.outputTokens,
        toolCallId: live.toolCallId ?? prev?.toolCallId,
        kind: live.kind ?? prev?.kind,
        messages: live.messages
          ? (structuredClone(live.messages) as SubagentLive["messages"])
          : prev?.messages,
      };
      if (index >= 0) rows[index] = next;
      else {
        rows.push(next);
        if (rows.length > 20) rows.splice(0, rows.length - 20);
      }
      current.subagents = rows;
    });
    if (session) this.hub.broadcast({ type: "session.updated", session });
  }

  async checkpointDiff(sessionId: string, checkpointId: string): Promise<string> {
    const session = await this.require(sessionId);
    return diffTurnCheckpoints(
      rewindTargets(session),
      checkpointId,
      this.workspaceRoot(session),
      diffCheckpointRefs,
    );
  }

  private async enqueuePrompt(
    sessionId: string,
    content: string,
    opts?: {
      plan?: boolean;
      skill?: string;
      attachments?: ChatAttachment[];
      notifySessionId?: string;
      wakeRequester?: boolean;
    },
  ): Promise<void> {
    const text = content.trim();
    if (!text && !opts?.attachments?.length) throw new Error("Empty message");
    const skill = opts?.skill?.trim().toLowerCase() || undefined;
    const notifySessionId = opts?.notifySessionId?.trim() || undefined;
    const item: PromptQueueItem = {
      id: randomUUID(),
      text,
      plan: opts?.plan ? true : undefined,
      skill,
      attachments: opts?.attachments?.length ? opts.attachments : undefined,
      notifySessionId,
      wakeRequester: opts?.wakeRequester === false ? false : undefined,
    };
    const limit = promptQueueLimit((await this.store.loadConfig()).advanced.maxPromptQueue);
    const updated = await this.store.mutateSession(sessionId, (current) => {
      if ((current.queue?.length ?? 0) >= limit) {
        throw new Error(`Queue is full (${limit} prompts)`);
      }
      current.queue = normalizePromptQueue([...(current.queue ?? []), item]);
    });
    if (!updated) throw new Error(`Session not found: ${sessionId}`);
    this.hub.broadcast({ type: "session.updated", session: updated });
  }

  private async pauseQueue(sessionId: string): Promise<void> {
    const updated = await this.store.mutateSession(sessionId, (current) => {
      if (current.queue?.length) current.queuePaused = true;
    });
    if (updated) this.hub.broadcast({ type: "session.updated", session: updated });
  }

  private async drainQueue(sessionId: string): Promise<void> {
    if (this.draining.has(sessionId) || this.aborts.has(sessionId)) return;
    this.draining.add(sessionId);
    let popped: PromptQueueItem | undefined;
    try {
      const session = await this.get(sessionId);
      if (
        !session ||
        session.queuePaused ||
        isHumanDriving(session) ||
        session.status === "running"
      )
        return;
      if (!session.queue?.length) return;
      // Read and pop under the same lock as edits, moves and pauses.
      const updated = await this.store.mutateSession(sessionId, (current) => {
        if (current.queuePaused || isHumanDriving(current) || current.status === "running") return;
        const pending = pendingPromptQueue(
          current.queue,
          lastUserMessage(current.messages)?.content,
        );
        const index = pending.findIndex((item) => !item.paused);
        if (index >= 0) popped = pending.splice(index, 1)[0];
        current.queue = pending.length ? pending : undefined;
        if (!pending.length) current.queuePaused = undefined;
      });
      const next = popped;
      if (!next) {
        if (updated) this.hub.broadcast({ type: "session.updated", session: updated });
        return;
      }
      await this.sendChat(sessionId, next.text, {
        plan: next.plan,
        skill: next.skill,
        attachments: next.attachments,
        notifySessionId: next.notifySessionId,
        wakeRequester: next.wakeRequester,
      });
    } catch {
      if (popped) {
        await this.store
          .mutateSession(sessionId, (current) => {
            current.queue = normalizePromptQueue([popped!, ...(current.queue ?? [])]);
          })
          .catch(() => undefined);
      }
    } finally {
      this.draining.delete(sessionId);
    }
  }

  private async dropDuplicateQueuedPrompt(
    sessionId: string,
    text: string,
    hadAttachments: boolean,
  ): Promise<void> {
    if (hadAttachments || !text.trim()) return;
    let changed = false;
    const updated = await this.store.mutateSession(sessionId, (current) => {
      const next = dropLandedQueueItems(current.queue, text);
      if (next === current.queue) return;
      current.queue = next;
      if (!next?.length) current.queuePaused = undefined;
      changed = true;
    });
    if (changed && updated) this.hub.broadcast({ type: "session.updated", session: updated });
  }

  async isBlenderScriptApproval(sessionId: string, toolCallId: string): Promise<boolean> {
    const session = await this.get(sessionId);
    const call = session?.messages
      .flatMap((message) => message.toolCalls ?? [])
      .find((item) => item.id === toolCallId);
    if (!call) return false;
    const canon = canonicalToolCall(call.name, call.arguments);
    return isBlenderScriptCall(canon.name, canon.arguments);
  }

  async approveBlenderScript(
    sessionId: string,
    input: { file: string; script: string; source: string },
    requestSignal?: AbortSignal,
  ) {
    return approveBlenderScript(this.internals, sessionId, input, requestSignal);
  }

  async resolveApproval(
    sessionId: string,
    toolCallId: string,
    decision: "approved" | "denied",
    answer?: string,
    persist?: boolean,
  ): Promise<AgentSession> {
    const session = await this.require(sessionId);
    const waiter = this.approvals.get(`${sessionId}:${toolCallId}`);
    if (!waiter) throw new Error("Nothing waiting for approval");
    let entry: string | undefined;
    let extraInstall = false;
    // Every Blender script is read and approved on its own, so "Always allow" never sticks.
    if (persist && (await this.isBlenderScriptApproval(sessionId, toolCallId))) persist = false;
    if (decision === "approved" && persist) {
      for (const message of session.messages) {
        const call = message.toolCalls?.find((item) => item.id === toolCallId);
        if (call) {
          let args = call.arguments ?? {};
          if (
            (call.name === "git_push" ||
              call.name === "git_pr" ||
              call.name === "git_pr_merge" ||
              call.name === "git_pr_review" ||
              call.name === "git_pr_comment") &&
            typeof args.branch !== "string"
          ) {
            const head = await this.resolveGitHeadBranch(session, args);
            if (head) args = { ...args, branch: head };
          }
          entry = stickyAllowEntry(call.name, args);
          extraInstall =
            (call.name === "exec" || call.name === "powershell") &&
            installCommandsNeedApproval(execArgCommands(args));
          break;
        }
      }
    }
    await this.store.mutateSession(sessionId, (current) => {
      for (const message of current.messages) {
        const call = message.toolCalls?.find((item) => item.id === toolCallId);
        if (call) call.approval = decision;
      }
      if (entry) {
        const next = [...(current.autoAllow ?? [])];
        if (!next.includes(entry)) next.push(entry);
        if (extraInstall && !next.includes("install")) next.push("install");
        current.autoAllow = next;
      }
    });
    waiter(decision, answer);
    const saved = await this.require(sessionId);
    let toolName = "tool";
    for (const message of saved.messages) {
      const call = message.toolCalls?.find((item) => item.id === toolCallId);
      if (call) {
        toolName = call.name;
        break;
      }
    }
    void this.traces.write({
      t: now(),
      kind: "approval",
      sessionId,
      name: decision,
      id: toolCallId,
      args: {
        tool: toolName,
        by: "operator",
        persist: persist === true,
        ...(entry ? { entry } : {}),
      },
    });
    this.hub.broadcast({ type: "session.updated", session: saved });
    return saved;
  }

  private awaitApproval(
    sessionId: string,
    toolCallId: string,
    abort: AbortSignal,
    opts: {
      /** Overrides `advanced.approvalTimeoutMs`. */
      timeoutMs?: number;
      /** On timeout, approve with this answer instead of denying. */
      timeoutAnswer?: string;
    } = {},
  ): Promise<{ decision: "approved" | "denied" | "cancelled"; answer?: string }> {
    const key = `${sessionId}:${toolCallId}`;
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (decision: "approved" | "denied" | "cancelled", answer?: string) => {
        if (!this.approvals.has(key)) return;
        this.approvals.delete(key);
        abort.removeEventListener("abort", onAbort);
        if (timer) clearTimeout(timer);
        resolve({ decision, answer });
      };
      const onAbort = () => done("cancelled");
      if (abort.aborted) {
        resolve({ decision: "cancelled" });
        return;
      }
      abort.addEventListener("abort", onAbort);
      this.approvals.set(key, done);
      void this.require(sessionId)
        .then((session) => {
          let toolName = "";
          for (const message of session.messages) {
            const call = message.toolCalls?.find((item) => item.id === toolCallId);
            if (call) {
              toolName = call.name;
              break;
            }
          }
          this.plane.onSlackApproval?.(sessionId, toolName, toolCallId);
        })
        .catch(() => undefined);
      void this.store.loadConfig().then((config) => {
        if (!this.approvals.has(key)) return;
        const ms = opts.timeoutMs ?? approvalTimeoutMs(config.advanced.approvalTimeoutMs);
        timer = setTimeout(
          () =>
            opts.timeoutAnswer !== undefined
              ? done("approved", opts.timeoutAnswer)
              : done("denied"),
          ms,
        );
      });
    });
  }

  private cancelApprovals(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const [key, done] of this.approvals) {
      if (key.startsWith(prefix)) done("cancelled");
    }
  }

  async rewind(sessionId: string, checkpointId?: string): Promise<AgentSession> {
    await this.abortChat(sessionId);
    this.turnEpoch.set(sessionId, (this.turnEpoch.get(sessionId) ?? 0) + 1);
    const session = await this.require(sessionId);
    const targets = rewindTargets(session);
    const idx = checkpointId
      ? targets.findIndex((item) => item.id === checkpointId)
      : targets.length - 1;
    const checkpoint = idx >= 0 ? targets[idx] : undefined;
    if (!checkpoint) throw new Error("Nothing to undo");
    session.messages = session.messages.slice(0, checkpoint.messageCount);
    session.usage = session.messages.reduce(
      (acc, message) => addUsage(acc, message.usage),
      undefined as AgentSession["usage"],
    );
    applyCheckpointWorkingState(session, checkpoint);
    session.subagents = keepSubagentsForMessages(session.subagents, session.messages);
    const kept = targets.slice(0, idx);
    const dropped = targets.slice(idx);
    session.checkpoints = kept.length ? kept : undefined;
    session.checkpoint = kept[kept.length - 1];
    session.status = parkedStatus(session);
    session.error = undefined;
    session.queue = undefined;
    session.queuePaused = undefined;
    session.updatedAt = now();
    await this.replace(session);

    const docker = sessionRuntime(session) === "docker";
    const workspace = this.workspaceRoot(session);
    await restoreWorkspaceCheckpoint({
      checkpoint,
      vmId: session.vmId,
      workspace,
      restoreDisk: async (srcPath) => {
        const vm = session.vmId ? this.getMachine(session.vmId) : undefined;
        await restoreMachineCheckpoint({
          docker,
          running: Boolean(
            vm && vm.status !== "stopped" && vm.status !== "error" && vm.status !== "creating",
          ),
          vmId: session.vmId!,
          srcPath,
          dockerEngine: this.docker,
          hypervisor: this.hypervisor,
          stop: () => this.stopVm(sessionId),
          start: () => this.startVm(sessionId),
        });
      },
      restoreGit: restoreCheckpointRef,
      dropDropped: () => this.dropCheckpointArtifacts(workspace, dropped),
    });

    const saved = await this.require(sessionId);
    this.hub.broadcast({ type: "session.updated", session: saved });
    return saved;
  }

  async clearChat(sessionId: string): Promise<AgentSession> {
    await this.abortChat(sessionId);
    this.turnEpoch.set(sessionId, (this.turnEpoch.get(sessionId) ?? 0) + 1);
    const session = await this.require(sessionId);
    if (!canClearChat(session)) throw new Error("Nothing to clear");
    // Distill before wiping so Clear chat still feeds the brain.
    if (this.brain && sessionOffersBrain(session)) {
      const timer = this.brainDistillTimers.get(sessionId);
      if (timer) {
        clearTimeout(timer);
        this.brainDistillTimers.delete(sessionId);
      }
      await this.runBrainDistill(sessionId).catch(() => undefined);
    }
    const dropped = rewindTargets(session);
    clearSessionConversation(session);
    session.status = parkedStatus(session);
    session.updatedAt = now();
    await this.replace(session);
    await this.dropCheckpointArtifacts(this.workspaceRoot(session), dropped);
    const saved = await this.require(sessionId);
    this.hub.broadcast({ type: "session.updated", session: saved });
    return saved;
  }

  private async dropCheckpointArtifacts(
    workspace: string | undefined,
    dropped: SessionCheckpoint[],
  ): Promise<void> {
    await dropCheckpointArtifacts(workspace, dropped, {
      deleteGitRef: deleteCheckpointRef,
      removePath: fsRemoveCheckpointPath,
    });
  }

  async takeover(sessionId: string): Promise<AgentSession> {
    const session = await this.require(sessionId);
    if (!runtimeNeedsGuest(sessionRuntime(session))) {
      throw new Error("Host agents do not have a VM or container.");
    }
    await this.abortChat(sessionId);
    return this.computerControl.handoff(sessionId, async () => {
      this.turnEpoch.set(sessionId, (this.turnEpoch.get(sessionId) ?? 0) + 1);
      const updated = await this.store.mutateSession(sessionId, (current) => {
        current.control = "human";
        if (current.status === "running") current.status = parkedStatus(current);
      });
      if (!updated) throw new Error(`Session not found: ${sessionId}`);
      this.hub.broadcast({ type: "session.updated", session: updated });
      return updated;
    });
  }

  async handback(sessionId: string): Promise<AgentSession> {
    return this.computerControl.handoff(sessionId, async () => {
      const updated = await this.store.mutateSession(sessionId, (current) => {
        current.control = undefined;
      });
      if (!updated) throw new Error(`Session not found: ${sessionId}`);
      this.hub.broadcast({ type: "session.updated", session: updated });
      await this.drainQueue(sessionId);
      return (await this.get(sessionId)) ?? updated;
    });
  }

  async takeoverBrowser(sessionId: string): Promise<AgentSession> {
    return this.computerControl.handoff(sessionId, async () => {
      const session = await this.require(sessionId);
      if (sessionRuntime(session) !== "docker" && sessionRuntime(session) !== "host") {
        throw new Error("Browser takeover requires a Docker or Host browser.");
      }
      await this.browsers.releaseInput(sessionId);
      const updated = await this.store.mutateSession(sessionId, (current) => {
        current.browserControl = "human";
      });
      if (!updated) throw new Error(`Session not found: ${sessionId}`);
      this.browsers.notifyControl(sessionId, "operator");
      this.hub.broadcast({ type: "session.updated", session: updated });
      return updated;
    });
  }

  async handbackBrowser(sessionId: string): Promise<AgentSession> {
    return this.computerControl.handoff(sessionId, async () => {
      await this.browsers.releaseInput(sessionId);
      await this.browsers.invalidateObservation(sessionId);
      const updated = await this.store.mutateSession(sessionId, (current) => {
        current.browserControl = undefined;
      });
      if (!updated) throw new Error(`Session not found: ${sessionId}`);
      this.browsers.notifyControl(sessionId, "agent");
      this.hub.broadcast({ type: "session.updated", session: updated });
      return updated;
    });
  }

  async fork(
    sessionId: string,
    through?: string,
    options: { isolated?: boolean; attachments?: boolean; before?: boolean } = {},
  ): Promise<AgentSession> {
    const session = await this.require(sessionId);
    if (
      options.isolated &&
      (sessionRuntime(session) !== "host" ||
        this.isWorkerSession(session) ||
        isCanvasSession(session))
    )
      throw new Error("Select a local Host checkout for an isolated worktree.");
    // Only copy the visible dialogue. Tool IDs, approvals, usage and media belong to the source.
    let history: ChatMessage[] | undefined;
    if (through !== undefined) {
      const end = session.messages.findIndex(
        (row) =>
          row.id === through &&
          !isHiddenChatMessage(row) &&
          (row.role === "user" || row.role === "assistant"),
      );
      if (end < 0) throw new Error("Branch message not found");
      history = session.messages
        .slice(0, options.before ? end : end + 1)
        .filter(
          (row) => !isHiddenChatMessage(row) && (row.role === "user" || row.role === "assistant"),
        )
        .map((row) => ({
          id: randomUUID(),
          role: row.role,
          createdAt: row.createdAt,
          content: operatorVisibleText(row.role, row.content),
          replyModel: row.replyModel,
          replyProviderId: row.replyProviderId,
          attachments: options.attachments ? row.attachments : undefined,
        }))
        .filter((row) => row.content.trim() || row.attachments?.length);
    }
    const runtime = sessionRuntime(session);
    let imageId = session.imageId;
    if (runtime === "docker" || session.vmId) {
      try {
        const image = await this.captureImage(sessionId, `${session.title} fork`);
        imageId = image.id;
      } catch {
        /* draft sessions may have no workspace to snapshot yet */
      }
    }
    const hardware = session.hardware
      ? {
          cpuCores: session.hardware.cpuCores,
          memoryMb: session.hardware.memoryMb,
          diskSizeGb: session.hardware.diskSizeGb,
        }
      : undefined;
    const forkWorktree =
      runtime === "host" &&
      (options.isolated || Boolean(session.worktree)) &&
      !this.isWorkerSession(session);
    const shareHostDir =
      runtime === "host" &&
      Boolean(session.hostDir?.trim()) &&
      !isCanvasSession(session) &&
      !forkWorktree;
    const forked = await this.create({
      title: `${session.title} fork`,
      os: session.os,
      templateId: session.templateId,
      kind: sessionKind(session),
      runtime,
      dockerImage: session.dockerImage,
      hostDir: shareHostDir ? session.hostDir : undefined,
      worktreeFrom: forkWorktree ? session.id : undefined,
      providerId: session.providerId,
      model: session.model,
      reasoningEffort: session.reasoningEffort,
      repo: session.repo,
      repoId: session.repoId,
      extraRepos: session.extraRepos,
      extraRepoIds: session.extraRepoIds,
      branchLock: session.branchLock,
      bypassGates: effectiveBypassGates(
        session.bypassGates,
        (await this.store.loadConfig()).managedPolicy,
      ),
      hardware,
      imageId,
      instructions: session.instructions,
      playbook: session.playbook,
      palette: session.palette,
      paletteOff: session.paletteOff,
      designSystemId: session.designSystemId,
      assetStyleId: session.assetStyleId,
      gameStyleId: session.gameStyleId,
      assetBuild: session.assetBuild,
      role: session.role,
      guestEnv: session.guestEnv,
      allowedTools: session.allowedTools,
      network: session.network,
      vision: session.vision,
      webSearch: session.webSearch,
      liveChrome: session.liveChrome,
      persistMemory: session.persistMemory,
      allowHosts: session.allowHosts,
      maxUsd: session.maxUsd,
      maxMs: session.maxMs,
      autonomy: session.autonomy,
      placement: session.placement,
      backendId: session.backendId,
      persona: session.persona,
      surface: session.surface,
      projectId: parseSessionSurface(session.surface) === "swarm" ? session.projectId : undefined,
      startVm: false,
    });
    if (session.chatLibrary?.temporary) {
      forked.chatLibrary = { temporary: true };
      await this.patch(forked.id, { chatLibrary: forked.chatLibrary });
    }
    await this.copyForkWorkspace(session, forked);
    if (isGameSession(session)) {
      await copyPinnedGames(this.store.dataDir, session.id, forked.id);
    }
    if (session.agentCanvases?.length) {
      await this.agentCanvases.copy(session.id, forked.id);
    }
    const extras: Partial<
      Pick<
        AgentSession,
        | "assetAppliedBuild"
        | "plan"
        | "defaultSubagent"
        | "designTune"
        | "designVariants"
        | "activeVariantId"
        | "designPins"
        | "agentCanvases"
      >
    > = {};
    if (session.assetAppliedBuild) extras.assetAppliedBuild = session.assetAppliedBuild;
    if (!history && session.plan) extras.plan = session.plan;
    if (isSubagentKind(session.defaultSubagent)) extras.defaultSubagent = session.defaultSubagent;
    if (session.designTune) extras.designTune = session.designTune;
    if (session.designVariants?.length) extras.designVariants = session.designVariants;
    if (session.activeVariantId) extras.activeVariantId = session.activeVariantId;
    if (session.designPins?.length) extras.designPins = session.designPins;
    if (session.agentCanvases?.length) extras.agentCanvases = session.agentCanvases;
    if (history) {
      if (options.attachments) {
        await mkdir(storedAttachmentsDir(this.store.dataDir, forked.id), { recursive: true });
        for (const name of new Set(
          history.flatMap((m) => m.attachments?.map((a) => a.storedName) ?? []),
        )) {
          await cp(
            attachmentDest(this.store.dataDir, session.id, name),
            attachmentDest(this.store.dataDir, forked.id, name),
          );
        }
      }
      const branch = await this.store.mutateSession(forked.id, (current) => {
        current.branchedFrom = { sessionId, messageId: through! };
        current.messages = history;
      });
      if (!branch) throw new Error("Branch not found");
      this.hub.broadcast({ type: "session.updated", session: branch });
    }
    if (Object.keys(extras).length) return this.patch(forked.id, extras);
    return this.require(forked.id);
  }

  /** Overlay the source workspace after create so kit landing cannot wipe the copy. */
  private async copyForkWorkspace(src: AgentSession, dest: AgentSession): Promise<void> {
    const shareHostDir =
      sessionRuntime(src) === "host" &&
      Boolean(src.hostDir?.trim()) &&
      !isCanvasSession(src) &&
      !dest.worktree;
    if (shareHostDir) return;
    const from = this.workspaceRoot(src);
    const to = this.workspaceRoot(dest);
    if (!from || !to || from === to) return;
    // A worktree's `.git` is a pointer file to its own gitdir; never overwrite it.
    const gitPointer = dest.worktree ? join(from, ".git") : undefined;
    try {
      await mkdir(to, { recursive: true });
      await cp(from, to, {
        recursive: true,
        force: true,
        filter: (path) =>
          !gitPointer || (path !== gitPointer && !path.startsWith(`${gitPointer}/`)),
      });
    } catch {
      /* source workspace may not exist yet */
    }
  }

  async spawnWorkers(
    sessionId: string,
    input: { count?: unknown; prompt?: string; models?: unknown; agents?: unknown } = {},
  ): Promise<AgentSession[]> {
    return this.parallelWorkers.spawnWorkers(sessionId, input);
  }

  async workerDiffs(
    sessionId: string,
  ): Promise<Array<{ id: string; role: string; branch?: string; diff: string }>> {
    return this.parallelWorkers.workerDiffs(sessionId);
  }

  async mergeWorker(sessionId: string, workerId: string): Promise<AgentSession> {
    return this.parallelWorkers.mergeWorker(sessionId, workerId);
  }

  /** Create the git worktree a Host agent will use as its workspace. */
  private async prepareWorktree(
    input: CreateSessionInput,
    trustedSource?: string,
  ): Promise<{ record: SessionWorktree; hostDir: string }> {
    let from: string | undefined;
    if (trustedSource) {
      from = trustedSource;
    } else if (input.worktreeFrom) {
      const src = await this.require(input.worktreeFrom);
      if (sessionRuntime(src) !== "host" || this.isWorkerSession(src)) {
        throw new Error("Worktrees branch from a Host agent on this machine");
      }
      from = this.sessionCheckoutHostRoot(src, src.repo);
    } else {
      from = await resolveOptionalHostDir(input.hostDir, this.store.dataDir);
    }
    if (!from) throw new Error("Pick a git folder (or a Host agent) to branch a worktree from");
    const source = await gitToplevel(from);
    if (!source) {
      throw new Error(`${from} is not a git checkout with a commit, so it cannot get a worktree`);
    }
    const id = randomUUID().replace(/-/g, "");
    const record = await addWorktree({
      source,
      path: join(this.store.dataDir, "worktrees", worktreeDirName(source, id)),
      branch: worktreeBranchName(input.title?.trim() || "agent", id.slice(0, 6)),
    });
    // Opening a subfolder of a repo keeps that subfolder as /workspace inside the worktree.
    const sub = relative(source, from);
    const hostDir = sub && !sub.startsWith("..") ? join(record.path, sub) : record.path;
    return { record, hostDir };
  }

  /** Copy ignored local files, note the branch, and kick off `.locus/worktree.json` setup. */
  private async finishWorktreeSetup(
    sessionId: string,
    wt: SessionWorktree,
    startedAt?: number,
  ): Promise<void> {
    const setup = await worktreeSetupCommand(wt.source);
    const session = await this.get(sessionId);
    await this.boots.begin(sessionId, {
      kind: "host",
      key: bootHistoryKey("host", wt.source),
      at: startedAt,
      worktree: true,
      repo: Boolean(session?.repo?.url),
      setup: Boolean(setup),
    });
    const copied = await seedWorktree(wt.source, wt.path).catch(() => [] as string[]);
    const from = wt.baseBranch
      ? `${wt.baseBranch} @ ${wt.baseSha.slice(0, 7)}`
      : wt.baseSha.slice(0, 7);
    await this.appendMessage(sessionId, {
      id: randomUUID(),
      role: "system",
      // Short and on one line: multi-line or long (>180 chars) system notes render as a
      // collapsed red log blob. The folder is in Agent settings and the Files pane.
      content: [
        `Working in its own git worktree on branch ${wt.branch} (from ${from}).`,
        copied.length
          ? `Copied ${copied.length === 1 ? copied[0] : `${copied.length} ignored files`} from the source checkout.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      createdAt: now(),
    });
    if (!setup) {
      await this.maybeFinishBootSteps(sessionId);
      return;
    }
    this.boots.step(sessionId, "setup");
    this.bootSetupPending.add(sessionId);
    void runWorktreeSetup(wt.path, setup)
      .then(async (result) => {
        this.bootSetupPending.delete(sessionId);
        if (result.ok) await this.maybeFinishBootSteps(sessionId);
        else this.boots.fail(sessionId, `Setup failed: ${setup}`);
        await this.appendMessage(sessionId, {
          id: randomUUID(),
          role: "system",
          content: result.ok
            ? `Worktree setup finished: ${setup}`
            : `Worktree setup failed: ${setup}${result.output ? `\n${result.output.slice(-1500)}` : ""}`,
          createdAt: now(),
        });
      })
      .catch(() => undefined)
      .finally(() => this.bootSetupPending.delete(sessionId));
  }

  /** Remove the worktree folder. The branch is kept when it holds work, unless discarding. */
  private async dropWorktree(session: AgentSession, discard: boolean): Promise<void> {
    const wt = session.worktree;
    if (!wt) return;
    let deleteBranch = discard;
    if (!deleteBranch) {
      const status = await worktreeStatus(wt).catch(() => undefined);
      deleteBranch = Boolean(status && status.commits === 0 && status.dirty === 0);
    }
    await removeWorktree(wt, { deleteBranch }).catch(() => undefined);
  }

  /** Stop a parallel agent, delete its worktree and branch, and drop the session. */
  async discardWorker(workerId: string): Promise<void> {
    return this.parallelWorkers.discardWorker(workerId);
  }

  /** One row per parallel agent: status, branch, diffstat against its base, commits, dirty files. */
  async workerBoard(sessionId: string): Promise<WorkerBoardRow[]> {
    return this.parallelWorkers.workerBoard(sessionId);
  }

  private assertAttemptNotVerifying(id: string): void {
    this.parallelWorkers.assertAttemptNotVerifying(id);
  }

  async verifyWorkers(sessionId: string): Promise<import("@locus/shared").WorkerVerification[]> {
    return this.parallelWorkers.verifyWorkers(sessionId);
  }

  /**
   * Order a parallel group's attempts best-first: evidence (tests, lint/typecheck, files
   * outside the task scope) first; the configured API model breaks ties and explains.
   */
  async rankWorkers(sessionId: string): Promise<WorkerRanking> {
    return this.parallelWorkers.rankWorkers(sessionId);
  }

  /** Models that won earlier races on this agent's checkout, best record first. */
  async workerPickSuggestions(
    sessionId: string,
  ): Promise<import("@locus/shared").WorkerPickStat[]> {
    return this.parallelWorkers.workerPickSuggestions(sessionId);
  }

  /**
   * New-agent fan-out: create a base agent (no prompt), then run `prompt` on each agent spec
   * in its own worktree (Host) or container (Docker).
   */
  async fanout(input: {
    create: CreateSessionInput;
    agents: unknown;
    prompt: string;
  }): Promise<{ parent: AgentSession; workers: AgentSession[] }> {
    return this.parallelWorkers.fanout(input);
  }

  async undoFile(sessionId: string): Promise<AgentSession> {
    const session = await this.require(sessionId);
    const entry = session.fileUndo?.at(-1);
    if (!entry) throw new Error("No file to undo");
    await this.executeTool(
      sessionId,
      { name: "file_write", args: { path: entry.path, content: entry.previous } },
      { ignoreAllowlist: true },
    );
    await this.store.mutateSession(sessionId, (current) => {
      current.fileUndo = (current.fileUndo ?? []).slice(0, -1);
    });
    return this.require(sessionId);
  }

  async cycleRole(sessionId: string): Promise<AgentSession> {
    const session = await this.require(sessionId);
    const role = nextAgentRole(session.role);
    return this.patchMeta(sessionId, { role, playbook: rolePlaybook(role) });
  }

  async listSkills(sessionId: string): Promise<AgentSkill[]> {
    const session = await this.require(sessionId);
    const config = await this.store.loadConfig();
    return mergeSkills(config.skills, await this.repoSkills(session));
  }

  private hostRoot(session: AgentSession): string {
    return sessionHostWorkspace(this.store.dataDir, session);
  }

  /** Resolve the actual host workspace of a Unity coding session. Never use a client-provided path. */
  async unityProjectRoot(sessionId: string): Promise<string> {
    const session = await this.get(sessionId);
    if (!session) throw new Error("Session not found");
    if (
      sessionRuntime(session) !== "host" ||
      this.isWorkerSession(session) ||
      !session.playbook?.includes("LOCUS_UNITY_WORKFLOW")
    ) {
      throw new Error("This session was not launched as a Host Unity workflow");
    }
    const root = this.workspaceRoot(session);
    if (!root) throw new Error("The Unity session has no local workspace");
    return root;
  }

  /** Native Blender jobs can only target the session's selected Host workspace. */
  async blenderProjectRoot(sessionId: string): Promise<string> {
    const session = await this.get(sessionId);
    if (!session) throw new Error("Session not found");
    if (
      sessionRuntime(session) !== "host" ||
      this.isWorkerSession(session) ||
      !session.playbook?.includes("LOCUS_BLENDER_WORKFLOW")
    )
      throw new Error("This session is not a local Host Blender workflow");
    const root = this.workspaceRoot(session);
    if (!root) throw new Error("Blender session has no selected Host workspace");
    return root;
  }

  /** Resolve only the actual Host folder of a Godot Games coding session. */
  async godotProjectRoot(sessionId: string): Promise<string> {
    const session = await this.get(sessionId);
    if (!session) throw new Error("Session not found");
    if (
      sessionRuntime(session) !== "host" ||
      this.isWorkerSession(session) ||
      !session.playbook?.includes("LOCUS_GODOT_WORKFLOW")
    )
      throw new Error("This session is not a local Host Godot workflow");
    const root = this.workspaceRoot(session);
    if (!root) throw new Error("Godot session has no selected Host workspace");
    return root;
  }

  /** Resolve only the actual Host folder of an Unreal Engine Games coding session. */
  async unrealProjectRoot(sessionId: string): Promise<string> {
    const session = await this.get(sessionId);
    if (!session) throw new Error("Session not found");
    if (
      sessionRuntime(session) !== "host" ||
      this.isWorkerSession(session) ||
      !session.playbook?.includes("LOCUS_UNREAL_WORKFLOW")
    )
      throw new Error("This session is not a local Host Unreal workflow");
    const root = this.workspaceRoot(session);
    if (!root) throw new Error("Unreal session has no selected Host workspace");
    return root;
  }

  /** Resolve only a local Host Android workflow, never a path supplied to an operation. */
  async androidProjectRoot(sessionId: string): Promise<string> {
    const config = await this.store.loadConfig();
    if (!policyAllowsHostAgents(config.managedPolicy))
      throw new Error("Managed policy does not allow Host Android development");
    const session = await this.get(sessionId);
    if (!session) throw new Error("Session not found");
    if (
      sessionRuntime(session) !== "host" ||
      this.isWorkerSession(session) ||
      !session.playbook?.includes("LOCUS_ANDROID_WORKFLOW")
    )
      throw new Error("This session is not a local Host Android workflow");
    const root = this.workspaceRoot(session);
    if (!root) throw new Error("Android session has no selected Host workspace");
    return root;
  }

  private workspaceRoot(session: AgentSession): string | undefined {
    if (this.isWorkerSession(session)) return workerMirrorDir(this.store.dataDir, session.id);
    const runtime = sessionRuntime(session);
    if (runtime === "host") return this.hostRoot(session);
    if (runtime === "vm") return vmTreeDir(this.store.dataDir, session.id);
    if (runtime !== "docker") return undefined;
    return session.vmId
      ? this.docker.get(session.vmId)?.diskPath
      : join(this.store.dataDir, "docker-workspaces", session.id);
  }

  /** Design sessions with a linked repo keep the clone under _repo for read-only context. */
  private repoContextRoot(session: AgentSession): string | undefined {
    const root = this.workspaceRoot(session);
    if (!root) return undefined;
    if (isCanvasSession(session) && session.repo?.url) return join(root, DESIGN_REPO_CONTEXT_DIR);
    return this.sessionCheckoutHostRoot(session, session.repo);
  }

  private sessionCheckoutHostRoot(
    session: AgentSession,
    checkout?: import("@locus/shared").RepoCheckout,
  ): string | undefined {
    const root = this.workspaceRoot(session);
    if (!root) return undefined;
    const rel = destRelativeToWorkspace(
      checkout?.dest,
      workspacePath(session.os, sessionRuntime(session)).replace(/\\/g, "/"),
    );
    return rel ? join(root, ...rel.split("/")) : root;
  }

  /** Host bind-mounts and local Docker trees: skip clone when HEAD already exists. */
  private liveCheckoutReady(
    session: AgentSession,
    checkout?: import("@locus/shared").RepoCheckout,
  ): boolean {
    if (!checkout?.url || this.isWorkerSession(session)) return false;
    const runtime = sessionRuntime(session);
    if (runtime !== "host" && runtime !== "docker") return false;
    const root = isCanvasSession(session)
      ? this.repoContextRoot(session)
      : this.sessionCheckoutHostRoot(session, checkout);
    return Boolean(root && gitCheckoutReady(root));
  }

  /** Coding sessions clone into `/workspace`; keep that tree empty until git clone returns. */
  private repoWorkspaceClonePending(session: AgentSession): boolean {
    return repoWorkspaceClonePending(session, this.cloned, this.cloneInflight);
  }

  private attachmentWorkspaceRoot(session: AgentSession): string | undefined {
    return attachmentWorkspaceRoot(
      session,
      this.cloned,
      this.cloneInflight,
      this.store.dataDir,
      this.hostRoot(session),
    );
  }

  private hostGuest(session: AgentSession) {
    this.chromeExtension.setLiveChrome(session.id, sessionLiveChrome(session));
    return this.guests.forHost(
      session.id,
      session.os,
      this.hostRoot(session),
      hostChromeProfileDir(this.store.dataDir, session.id),
    );
  }

  private dockerWorkspaceRoot(session: AgentSession): string {
    return this.workspaceRoot(session) || dockerWorkspaceDir(this.store.dataDir, session.id);
  }

  private async syncGuestTree(sessionId: string): Promise<void> {
    const session = await this.get(sessionId);
    if (!session?.vmId) return;
    try {
      if (this.isWorkerSession(session)) {
        const dest = workerMirrorDir(this.store.dataDir, session.id);
        await mkdir(dest, { recursive: true });
        const client = await this.requireWorker(session);
        const archive = await client.downloadWorkspace(session.vmId);
        await unpackWorkerMirror(dest, archive);
        return;
      }
      if (sessionRuntime(session) !== "vm") return;
      const vm = this.getMachine(session.vmId);
      if (!vm || !isGuestReady(vm.status)) return;
      const dest = vmTreeDir(this.store.dataDir, session.id);
      const listed = await this.guests.forVm(vm).execute({
        name: "exec",
        args: { command: VM_TREE_FIND },
      });
      if (!listed.ok) return;
      const paths = listed.output
        .split("\n")
        .map((row) => row.trim())
        .filter(Boolean)
        .slice(0, 400);
      const files: Array<{ path: string; content: string }> = [];
      for (const path of paths) {
        const read = await this.guests.forVm(vm).execute({
          name: "file_read",
          args: { path },
        });
        if (!read.ok) continue;
        files.push({ path, content: read.output });
      }
      await writeGuestFiles(dest, files);
    } catch {
      /* index stays empty until the next ready tick */
    }
  }

  /** Docker bind mounts are often root-owned after `npm install`; host vitest then cannot write `.vite-temp`. */
  private async prepareHostWorkspace(session: AgentSession): Promise<void> {
    if (sessionRuntime(session) !== "docker" || this.isWorkerSession(session)) return;
    const vm = session.vmId ? this.getMachine(session.vmId) : undefined;
    if (!vm) return;
    await this.guests.forVm(vm).prepareHostWorkspace();
  }

  private testGateHistoryStore: TestGateHistory | undefined;

  private get testGateHistory(): TestGateHistory {
    return (this.testGateHistoryStore ??= new TestGateHistory(
      join(this.store.dataDir, "test-gate-history.json"),
    ));
  }

  /** Root checkouts with a deferred (post-publish) test run in flight. */
  private deferredTestGates = new Set<string>();

  private testGateHistoryKeyFor(
    session: AgentSession,
    root: string,
    checkout?: RepoCheckout,
  ): string {
    return testGateHistoryKeyFor(this.internals, session, root, checkout);
  }

  private async publishTestCacheKey(root: string | undefined): Promise<string | undefined> {
    return publishTestCacheKey(this.internals, root);
  }

  private async traceTestGate(
    sessionId: string,
    ok: boolean,
    detail: string,
    kind: "blocked" | "testGate" = "blocked",
    args?: Record<string, unknown>,
  ): Promise<void> {
    return traceTestGate(this.internals, sessionId, ok, detail, kind, args);
  }

  private async runPublishTestGate(
    session: AgentSession,
    checkout?: RepoCheckout,
    opts: { toolName?: string; onOutput?: (chunk: string) => void; deferred?: boolean } = {},
  ): Promise<WorkspaceScriptResult> {
    return runPublishTestGate(this.internals, session, checkout, opts);
  }

  /**
   * Before a slow test gate (or when the agent asked to skip tests), ask the operator
   * whether to run, skip, or defer the tests. No answer before the countdown ends
   * runs the tests, so an unattended publish still gets verified.
   */
  private async promptTestGateChoice(
    session: AgentSession,
    toolName: "git_push" | "git_pr",
    args: Record<string, unknown>,
    checkout: RepoCheckout | undefined,
    config: LocusConfig,
  ): Promise<TestGateChoice | "cancelled" | "denied"> {
    return promptTestGateChoice(this.internals, session, toolName, args, checkout, config);
  }

  /** Run the test gate after a deferred publish and post the verdict to the chat. */
  private startDeferredTestGate(
    session: AgentSession,
    toolName: "git_push" | "git_pr",
    checkout?: RepoCheckout,
  ): boolean {
    return startDeferredTestGate(this.internals, session, toolName, checkout);
  }

  /** Repo verify commands (config or detected presets) that count as a verification run. */
  private async codingVerifyOptions(session: AgentSession): Promise<{ verifyCommands: string[] }> {
    if (!isCodingLoopSession(session)) return { verifyCommands: [] };
    return { verifyCommands: await workspaceVerifyCommands(this.workspaceRoot(session)) };
  }

  private async syncChatAttachments(sessionId: string): Promise<void> {
    const session = await this.get(sessionId);
    if (!session) return;
    const runtime = sessionRuntime(session);
    if (runtime !== "docker" && runtime !== "host") return;
    try {
      if (this.isWorkerSession(session)) {
        const writeBytes: WorkspaceAttachmentWriter = async (rel, bytes) => {
          await this.workspace.writeWorkspaceBytes(sessionId, rel, bytes);
        };
        await materializeStoredAttachments(this.store.dataDir, sessionId, undefined, writeBytes);
        if (isAssetSession(session)) {
          await landAssetSourceImage(this.store.dataDir, sessionId, undefined, {
            enhance: resolveAssetBuild(session.assetBuild).enhance,
            writeBytes,
          });
          await this.design.landAssetBuild(sessionId);
        }
        return;
      }
      const hostDir = await materializeStoredAttachments(
        this.store.dataDir,
        sessionId,
        runtime === "host" ? this.hostRoot(session) : this.dockerWorkspaceRoot(session),
      );
      if (isAssetSession(session)) {
        await landAssetSourceImage(
          this.store.dataDir,
          sessionId,
          runtime === "host" ? this.hostRoot(session) : this.dockerWorkspaceRoot(session),
          { enhance: resolveAssetBuild(session.assetBuild).enhance },
        );
        await this.design.landAssetBuild(sessionId);
      }
      if (!hostDir || runtime === "host") return;
      const vm = session.vmId ? this.getMachine(session.vmId) : undefined;
      if (!vm) return;
      await this.guests
        .forVm(vm)
        .syncHostDirToGuest(hostDir, `${DOCKER_WORKSPACE}/.locus-attachments`);
    } catch {
      /* bind mount already shares the tree, or the guest is not running yet */
    }
  }

  private async repoSkills(session: AgentSession): Promise<AgentSkill[]> {
    return loadRepoSkills(this.repoContextRoot(session));
  }

  private async applyWorkspaceEnvironment(sessionId: string, vm: VmInstance): Promise<void> {
    return applyWorkspaceEnvironment(this.internals, sessionId, vm);
  }

  private async installGuestGitAuth(vm: VmInstance): Promise<void> {
    return installGuestGitAuth(this.internals, vm);
  }

  private async snapshotTurn(sessionId: string, messageCount?: number): Promise<void> {
    const session = await this.require(sessionId);
    await this.design.rememberGameTurn(session);
    const vm =
      session.vmId && !this.isWorkerSession(session) ? this.getMachine(session.vmId) : undefined;
    const next = await captureTurnCheckpoint({
      session,
      messageCount,
      createdAt: now(),
      id: randomUUID(),
      dataDir: this.store.dataDir,
      vm: vm ? { id: vm.id, status: vm.status, diskPath: vm.diskPath } : undefined,
      docker: sessionRuntime(session) === "docker",
      canSnapshotWorkspace: Boolean(this.docker.snapshotWorkspace),
      canSnapshotDisk: Boolean(this.hypervisor.snapshotDisk),
      maxCheckpoints: MAX_CHECKPOINTS,
      ports: {
        writeGitRef: writeCheckpointRef,
        needsFullSnapshot: checkpointNeedsFullSnapshot,
        snapshotMachine: (opts) =>
          snapshotMachineCheckpoint({
            ...opts,
            dockerEngine: this.docker,
            hypervisor: this.hypervisor,
          }),
        deleteGitRef: deleteCheckpointRef,
        removePath: fsRemoveCheckpointPath,
      },
    });
    await this.store.mutateSession(sessionId, (current) => {
      current.checkpoints = next;
      current.checkpoint = next[next.length - 1];
    });
  }

  private async repoMapPrefix(
    session: AgentSession,
    userText?: string,
    focusPath?: string,
  ): Promise<string | undefined> {
    const root = this.repoContextRoot(session);
    if (!root) return undefined;
    const query = userText ? repoMapPromptQuery(userText) : undefined;
    const focus = normalizeRepoPath(focusPath ?? "");
    const cacheKey = `${query ?? ""}\0${focus}`;
    const hit = this.repoMapCache.get(session.id);
    if (hit && hit.query === cacheKey && Date.now() - hit.at < 30_000) return hit.text;
    try {
      const text = await indexWorkspace(root, {
        query,
        rank: Boolean(query) || Boolean(focus),
        cacheDir: indexCacheDir(this.store.dataDir, session.id),
        focus,
      });
      this.repoMapCache.set(session.id, { text, at: Date.now(), query: cacheKey });
      return text;
    } catch {
      return undefined;
    }
  }

  private async syncWorkspaceIndex(
    session: AgentSession,
    req: { name: string; args: Record<string, unknown> },
  ): Promise<void> {
    const root = this.workspaceRoot(session);
    if (!root) return;
    const cacheDir = indexCacheDir(this.store.dataDir, session.id);
    try {
      if (req.name === "git_clone" || req.name === "git_fetch") {
        await indexWorkspace(root, { cacheDir, force: true });
        this.repoMapCache.delete(session.id);
        return;
      }
      if (req.name !== "file_write" && req.name !== "apply_patch") return;
      const paths =
        req.name === "file_write" && typeof req.args.path === "string"
          ? [normalizeRepoPath(req.args.path)].filter(Boolean)
          : patchFilesFromTool("apply_patch", req.args)
              .map((file) => normalizeRepoPath(file.path))
              .filter(Boolean);
      if (!paths.length) return;
      await updateIndexPaths(root, cacheDir, paths);
      this.repoMapCache.delete(session.id);
    } catch {
      /* index is best-effort */
    }
  }

  private remainingTurnMs(sessionId: string, timeCap?: number): number | undefined {
    const started = this.turnStartedAt.get(sessionId);
    if (started == null || timeCap == null || timeCap <= 0) return undefined;
    return Math.max(0, timeCap - (Date.now() - started));
  }

  /** Observe the redacted trace stream (OTLP export). */
  onTrace(listener: TraceListener): () => void {
    return this.traces.subscribe(listener);
  }

  private recordSpend(session: AgentSession, delta: TokenUsage): void {
    return recordSpend(this.internals, session, delta);
  }

  /** Server-enforced daily caps (global / automation / project). True when the turn must stop. */
  private async stopForDailyBudget(
    sessionId: string,
    turnId: string,
    round: number,
  ): Promise<boolean> {
    return stopForDailyBudget(this.internals, sessionId, turnId, round);
  }

  private async reportBudgetStop(
    sessionId: string,
    turnId: string,
    round: number,
    session: AgentSession,
    reason: string,
  ): Promise<void> {
    return reportBudgetStop(this.internals, sessionId, turnId, round, session, reason);
  }

  private async offloadToolOutput(
    session: AgentSession,
    callId: string,
    output: string,
  ): Promise<string> {
    return offloadToolOutput(this.internals, session, callId, output);
  }

  private async executeReadSkill(
    session: AgentSession,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    return executeReadSkill(this.internals, session, args);
  }

  private pluginPromptTools(session: AgentSession, config: LocusConfig): ExtraToolDef[] {
    return pluginPromptTools(this.internals, session, config);
  }

  private async executeManagePlugin(args: Record<string, unknown>): Promise<ToolResult> {
    return executeManagePlugin(this.internals, args);
  }

  /** manage_skill: edit saved skills in config. */
  private async executeManageSkill(args: Record<string, unknown>): Promise<ToolResult> {
    return executeManageSkill(this.internals, args);
  }

  /** manage_mcp_server: edit MCP servers in config, then reconnect the pool. */
  private async executeManageMcpServer(args: Record<string, unknown>): Promise<ToolResult> {
    return executeManageMcpServer(this.internals, args);
  }

  /** manage_theme: edit generated themes in config and push the change to open windows. */
  private async executeManageTheme(args: Record<string, unknown>): Promise<ToolResult> {
    return executeManageTheme(this.internals, args);
  }

  private async executeMcpMeta(
    session: AgentSession,
    req: { name: string; args: Record<string, unknown> },
    fence = true,
  ): Promise<ToolResult> {
    return executeMcpMeta(this.internals, session, req, fence);
  }

  private async sessionMemoryPrompt(session: AgentSession): Promise<string> {
    return sessionMemoryPrompt(this.internals, session);
  }

  private async executeRemember(
    sessionId: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    return executeRemember(this.internals, sessionId, args);
  }

  private funnelRememberToBrain(session: AgentSession, args: Record<string, unknown>): void {
    return funnelRememberToBrain(this.internals, session, args);
  }

  async workspaceMemories(sessionId: string): Promise<import("@locus/shared").RepoMemory[]> {
    const session = await this.require(sessionId);
    if (session.persistMemory && session.automationId) {
      const item = (await this.store.loadAutomations()).find(
        (row) => row.id === session.automationId,
      );
      return item?.memories ?? [];
    }
    const root = this.workspaceRoot(session);
    if (!root) return [];
    return loadWorkspaceMemoryRows(root);
  }

  async rememberFacts(
    sessionId: string,
    args: Record<string, unknown>,
  ): Promise<{ output: string; memories: import("@locus/shared").RepoMemory[] }> {
    const result = await this.executeRemember(sessionId, args);
    const memories = await this.workspaceMemories(sessionId);
    if (!result.ok) throw new Error(result.output);
    return { output: result.output, memories };
  }

  private async executeRuntimeTool(
    sessionId: string,
    req: { name: string; args: Record<string, unknown> },
    opts?: { toolCallId?: string },
  ): Promise<ToolResult> {
    return executeRuntimeTool(this.internals, sessionId, req, opts);
  }

  private async executeBrainTool(
    sessionId: string,
    req: { name: string; args: Record<string, unknown> },
  ): Promise<ToolResult> {
    return executeBrainTool(this.internals, sessionId, req);
  }

  /** code_* language-server tools; code_rename then settles like apply_patch (undo, index, lint, hooks). */
  private async executeCodeIntelTool(
    sessionId: string,
    req: { name: string; args: Record<string, unknown> },
  ): Promise<ToolResult> {
    return executeCodeIntelTool(this.internals, sessionId, req);
  }

  private async prepareBrainBrief(
    sessionId: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; output: string }> {
    return prepareBrainBrief(this.internals, sessionId, args);
  }

  private async injectForgeGitArgs(session: AgentSession, req: ToolRequest): Promise<ToolRequest> {
    return injectForgeGitArgs(this.internals, session, req);
  }

  private broadcastToolOverlay(sessionId: string, req: ToolRequest): void {
    return broadcastToolOverlay(this.internals, sessionId, req);
  }

  private async snapshotFileUndo(
    session: AgentSession,
    guest: { execute: (req: ToolRequest) => Promise<ToolResult> },
    req: ToolRequest,
    opts?: { ignoreAllowlist?: boolean },
  ): Promise<void> {
    return snapshotFileUndo(this.internals, session, guest, req, opts);
  }

  private async settleExecutedTool(
    session: AgentSession,
    req: ToolRequest,
    result: ToolResult,
    opts?: { ignoreAllowlist?: boolean },
  ): Promise<ToolResult> {
    return settleExecutedTool(this.internals, session, req, result, opts);
  }

  private async publishToolResult(
    sessionId: string,
    req: ToolRequest,
    result: ToolResult,
  ): Promise<ToolResult> {
    return publishToolResult(this.internals, sessionId, req, result);
  }

  private async tryIndexedGrep(
    session: AgentSession,
    req: ToolRequest,
    config: LocusConfig,
    fenceHostile: (name: string, output: string) => string,
  ): Promise<ToolResult | undefined> {
    return tryIndexedGrep(this.internals, session, req, config, fenceHostile);
  }

  private async executeHostTool(
    session: AgentSession,
    req: ToolRequest,
    opts?: { ignoreAllowlist?: boolean; onOutput?: (chunk: string) => void },
  ): Promise<ToolResult> {
    return executeHostTool(this.internals, session, req, opts);
  }

  cliGitTools(sessionId: string) {
    const signal = this.cliGitTurns.get(sessionId);
    return signal && !signal.aborted ? cliGitMcpTools() : [];
  }

  /** manage_skill over the CLI MCP server: interactive operator chats only, as for the built-in agent. */
  private cliMayManageSkills(session: AgentSession): boolean {
    const signal = this.cliGitTurns.get(session.id);
    if (!signal || signal.aborted) return false;
    if (this.inSubagent.has(session.id) || session.automationId) return false;
    if (!automationAllowsPlugin(session, MANAGE_SKILL_TOOL.name)) return false;
    if (session.allowedTools?.length && !session.allowedTools.includes(MANAGE_SKILL_TOOL.name)) {
      return false;
    }
    return true;
  }

  cliSkillTools(session: AgentSession) {
    return this.cliMayManageSkills(session) ? cliSkillMcpTools() : [];
  }

  async executeCliSkillTool(sessionId: string, args: Record<string, unknown>): Promise<ToolResult> {
    const session = await this.require(sessionId);
    if (!this.cliMayManageSkills(session)) {
      return {
        ok: false,
        output: "manage_skill requires an active interactive CLI coding turn on this host.",
      };
    }
    return this.executeManageSkill(args);
  }

  async executeCliGitTool(
    sessionId: string,
    name: string,
    args: Record<string, unknown>,
    /** The MCP HTTP request; when the CLI hangs up, its pending approval is cancelled. */
    requestSignal?: AbortSignal,
  ): Promise<ToolResult> {
    return executeCliGitTool(this.internals, sessionId, name, args, requestSignal);
  }

  /**
   * When a peer turn ends (or needs_you mid-turn), notify the requester without
   * holding their tool/HTTP call open. Clears the handoff so we notify once.
   */
  private async deliverPeerHandoff(
    peerId: string,
    peer: AgentSession,
    opts: { kind: TeamEventKind; detail?: string },
  ): Promise<void> {
    return deliverPeerHandoff(this.internals, peerId, peer, opts);
  }

  private async executeSwarmTeamTool(
    session: AgentSession,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    return executeSwarmTeamTool(
      {
        list: () => this.list(),
        create: (input) => this.create(input),
        sendChat: (id, message, opts) => this.sendChat(id, message, opts),
        store: this.store,
        projects: this.projects,
      },
      session,
      name,
      args,
    );
  }

  private async executeAgentCanvasTool(
    session: AgentSession,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    return executeAgentCanvasTool(this.internals, session, name, args);
  }

  workflowCatalog(session: AgentSession): string[] {
    return sessionWorkflowCatalog(
      session,
      this.mcp.listTools(session.id).map((tool) => tool.name),
    );
  }

  /** One provider turn for a workflow agent node. Undefined when no usable key is configured. */
  async completeForWorkflow(
    sessionId: string,
    input: {
      system: string;
      user: string;
      tools: string[];
      model?: { provider?: string; model?: string };
    },
  ): Promise<WorkflowCompletion | undefined> {
    const session = await this.get(sessionId);
    if (!session) return undefined;
    const config = await this.store.loadConfig();
    const sessionProvider =
      config.providers.find((row) => row.id === session.providerId) ??
      config.providers.find((row) => row.enabled);
    if (
      !sessionProvider ||
      !hasUsableKey(sessionProvider.apiKey, sessionProvider.baseUrl, sessionProvider.kind)
    ) {
      return undefined;
    }
    const sessionModel = session.model || sessionProvider.defaultModel;
    // A node may name its own provider/model. Imported graphs often pin one this
    // machine has not configured, so an unusable choice falls back to the session.
    const route = resolveModelRoute(config.providers, input.model, {
      provider: sessionProvider,
      model: sessionModel,
    });
    if (!route.ok) {
      await this.traces.write({
        t: now(),
        kind: "governor",
        level: "warn",
        sessionId,
        name: "workflow_model",
        detail: `${route.error} Using the session model.`,
      });
    }
    const provider = route.ok ? route.provider : sessionProvider;
    const model = route.ok ? route.model : sessionModel;
    const tools = input.tools.filter((name) => !isWorkflowToolName(name));
    let text = "";
    const toolCalls: WorkflowCompletion["toolCalls"] = [];
    const complete = this.budgets.trackCompletion((req) => this.chatEngine(req));
    for await (const event of runChatTurn(complete, {
      provider,
      model,
      system: input.system,
      messages: [
        {
          id: "workflow",
          role: "user",
          content: input.user,
          createdAt: new Date().toISOString(),
        },
      ],
      extraTools: tools.map((name) => ({
        name,
        description: `Locus tool ${name}. Arguments follow that tool's usual schema.`,
        parameters: { type: "object", properties: {}, additionalProperties: true },
      })),
      allowedTools: tools,
      guestOs: session.os,
      runtime: sessionRuntime(session),
      stream: false,
      maxTokens: 2048,
      signal: this.aborts.get(sessionId)?.signal,
    })) {
      if (event.type === "text") text += event.text;
      if (event.type === "tool_call") {
        toolCalls.push({ name: event.name, arguments: event.arguments });
      }
    }
    return { text, toolCalls };
  }

  private controlPlanePorts(): ControlPlaneToolPorts {
    return {
      fetchFn: (input, init) => this.fetchFn(input, init),
      executeRuntimeTool: (id, req, opts) => this.executeRuntimeTool(id, req, opts),
      executeSwarmTeamTool: (session, name, args) => this.executeSwarmTeamTool(session, name, args),
      executeReadSkill: (session, args) => this.executeReadSkill(session, args),
      workflows: this.workflows
        ? {
            executeTool: (session, name, args) =>
              this.workflows!.executeAgentTool(session, name, args),
          }
        : undefined,
      executeManagePlugin: (args) => this.executeManagePlugin(args),
      executeManageTheme: (args) => this.executeManageTheme(args),
      executeManageSkill: (args) => this.executeManageSkill(args),
      executeManageMcpServer: (args) => this.executeManageMcpServer(args),
      executeMcpMeta: (session, req, fence) => this.executeMcpMeta(session, req, fence),
      boards: this.boards,
      projects: this.projects,
      executeAgentCanvas: (row, name, args) => this.executeAgentCanvasTool(row, name, args),
      mcp: this.mcp,
      integrations: {
        call: (name, args, rows) => this.integrations.call(name, args, rows),
        readWorkspaceUpload: (id, path, maxBytes) =>
          this.workspace.readWorkspaceUpload(id, path, maxBytes),
        noteSlackPost: async (id, ts) => {
          await this.store.mutateSession(id, (current) => {
            if (!current.slack) return;
            current.slack = { ...current.slack, lastPostTs: ts };
          });
        },
      },
    };
  }

  private guestCatalogPorts(): GuestCatalogExecutePorts {
    return {
      tryIndexedGrep: (session, req, config, fenceHostile) =>
        this.tryIndexedGrep(session, req, config, fenceHostile),
      forge: {
        forge: this.forge,
        attachPull: (id, pull) => this.attachPull(id, pull),
        requireForge: (row, args) => this.requireForge(row, args),
        resolveGitHeadBranch: (row, args) => this.resolveGitHeadBranch(row, args),
        loadLoadPathNotes: (repoId, number) => this.store.loadLoadPathNotes(repoId, number),
      },
      isWorkerSession: (session) => this.isWorkerSession(session),
      executeHostTool: (session, req, opts) => this.executeHostTool(session, req, opts),
      getMachine: (vmId) => this.getMachine(vmId),
      guests: this.guests,
      aborts: this.aborts,
      injectForgeGitArgs: (session, req) => this.injectForgeGitArgs(session, req),
      broadcastToolOverlay: (sessionId, req) => this.broadcastToolOverlay(sessionId, req),
      snapshotFileUndo: (session, guest, req, opts) =>
        this.snapshotFileUndo(session, guest, req, opts),
      settleExecutedTool: (session, req, result, opts) =>
        this.settleExecutedTool(session, req, result, opts),
      persistRecording: (sessionId, vm, result) => this.persistRecording(sessionId, vm, result),
      persistArtifact: (sessionId, result) => this.persistArtifact(sessionId, result),
      noteListeningPorts: (vmId, ports) => this.docker.noteListeningPorts?.(vmId, ports),
      mutatePreview: async (sessionId, port) => {
        await this.store.mutateSession(sessionId, (current) => {
          current.preview = { port };
        });
        const updated = await this.get(sessionId);
        if (updated) this.hub.broadcast({ type: "session.updated", session: updated });
      },
      openPreview: (session, vm, args) => this.openPreview(session, vm, args),
      publishToolResult: (sessionId, req, result) => this.publishToolResult(sessionId, req, result),
    };
  }

  async executeTool(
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
      /** blender_editor action=script: the exact text the operator just approved. */
      approvedScript?: string;
    },
  ): Promise<ToolResult> {
    return executeTool(this.internals, sessionId, req, opts);
  }

  private async executeToolRaw(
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
    return executeToolRaw(this.internals, sessionId, req, opts);
  }

  private async persistRecording(
    sessionId: string,
    vm: VmInstance,
    result: ToolResult,
  ): Promise<ToolResult> {
    return persistRecording(this.internals, sessionId, vm, result);
  }

  private async persistArtifact(sessionId: string, result: ToolResult): Promise<ToolResult> {
    return persistArtifact(this.internals, sessionId, result);
  }

  async captureImage(sessionId: string, name: string): Promise<GoldenImage> {
    const session = await this.require(sessionId);
    if (sessionRuntime(session) === "docker" && this.isWorkerSession(session)) {
      const id = randomUUID();
      const dest = join(this.store.dataDir, "images", id);
      await mkdir(dest, { recursive: true });
      let wroteCanvas = false;
      try {
        const listed = await this.workspace.listWorkspace(sessionId);
        if (listed.truncated) {
          console.warn(
            `Golden image ${id}: workspace listing hit ${listed.entries.length} entries; files past the cap were not copied.`,
          );
        }
        for (const entry of listed.entries) {
          if (entry.type !== "file") continue;
          try {
            const file = await this.workspace.readWorkspace(sessionId, entry.path);
            await writeWorkspaceFile(dest, entry.path, file.content);
            if (entry.path === "index.html") wroteCanvas = true;
          } catch {
            try {
              const raw = await this.workspace.readWorkspaceRaw(sessionId, entry.path);
              await writeWorkspaceBytes(dest, entry.path, raw.bytes);
            } catch {
              /* skip unreadable bind-mount files */
            }
          }
        }
      } catch {
        /* canvas copy below still runs */
      }
      if (!wroteCanvas) {
        const canvas = await this.design.readCanvas(sessionId);
        await writeFile(join(dest, "index.html"), canvas.html?.trim() || "", "utf8");
      }
      const image: GoldenImage = {
        id,
        name: name.trim() || `${session.title} image`,
        os: session.os,
        path: dest,
        sourceVmId: session.vmId,
        runtime: "docker",
        dockerImage: session.dockerImage,
        createdAt: now(),
      };
      await this.store.replaceImage(image);
      return image;
    }
    if (sessionRuntime(session) === "docker") {
      const src = session.vmId
        ? this.docker.get(session.vmId)?.diskPath
        : join(this.store.dataDir, "docker-workspaces", sessionId);
      if (!src) throw new Error("Start the container before capturing a workspace image");
      const id = randomUUID();
      const dest = join(this.store.dataDir, "images", id);
      if (session.vmId && this.docker.snapshotWorkspace) {
        await this.docker.snapshotWorkspace(session.vmId, dest);
      } else {
        await cp(src, dest, { recursive: true });
      }
      const image: GoldenImage = {
        id,
        name: name.trim() || `${session.title} image`,
        os: session.os,
        path: dest,
        sourceVmId: session.vmId,
        runtime: "docker",
        dockerImage: session.dockerImage,
        createdAt: now(),
      };
      await this.store.replaceImage(image);
      return image;
    }
    if (!session.vmId) throw new Error("Start the VM before capturing a golden image");
    const vm = this.hypervisor.get(session.vmId);
    if (!vm) throw new Error("VM not found");
    if (!this.hypervisor.snapshotDisk) throw new Error("This hypervisor cannot snapshot disks");
    const id = randomUUID();
    const dest = join(this.store.dataDir, "images", `${id}.qcow2`);
    const running = vm.status === "running" || vm.status === "ready";
    const pauseGuest = Boolean(this.hypervisor.snapshotRequiresPause && running);
    if (pauseGuest) await this.hypervisor.pause(session.vmId).catch(() => undefined);
    try {
      await this.hypervisor.snapshotDisk(session.vmId, dest);
    } finally {
      if (pauseGuest && this.hypervisor.resume)
        await this.hypervisor.resume(session.vmId).catch(() => undefined);
    }
    const image: GoldenImage = {
      id,
      name: name.trim() || `${session.title} image`,
      os: session.os,
      path: dest,
      sourceVmId: vm.id,
      createdAt: now(),
    };
    await this.store.replaceImage(image);
    return image;
  }

  private contextBudgetFor(
    session: { model: string; providerId?: string },
    provider?: {
      id?: string;
      kind?: string;
      baseUrl?: string;
      name?: string;
      contextWindows?: Record<string, number>;
    },
    opts?: { compactAt?: string },
  ): ContextBudget {
    return contextBudgetFor(this.internals, session, provider, opts);
  }

  private async recordCursorCliContext(sessionId: string, promptText: string): Promise<void> {
    return recordCursorCliContext(this.internals, sessionId, promptText);
  }

  private async applyCursorCliUsage(
    sessionId: string,
    messageId: string,
    ev: {
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens?: number;
      cacheWriteTokens?: number;
      estimated?: boolean;
      window?: number;
      contextTokens?: number;
      promptIsTotal?: boolean;
    },
  ): Promise<void> {
    return applyCursorCliUsage(this.internals, sessionId, messageId, ev);
  }

  private async recordPromptContext(
    sessionId: string,
    assembled: {
      system: string;
      cacheBlocks: string[];
      volatilePrefix?: string;
      messages: ChatMessage[];
    },
    opts: {
      window: number;
      reserved: number;
      charsPerToken: number;
      tools: Array<{ name: string; description?: string }>;
      rulesChars: number;
      skillsChars: number;
      conversationChars: number;
      nativeToolSchemas?: boolean;
      windowSource?: ContextWindowSource;
      providerKind?: string;
    },
  ): Promise<NonNullable<AgentSession["context"]>> {
    return recordPromptContext(this.internals, sessionId, assembled, opts);
  }

  private async applyUsage(
    sessionId: string,
    messageId: string | undefined,
    ev: TokenUsage,
    /** Price the spend at this provider/model instead of the session's (a routed child). */
    pricedAs?: { providerId: string; model: string },
  ): Promise<void> {
    return applyUsage(this.internals, sessionId, messageId, ev, pricedAs);
  }

  private async appendDelta(sessionId: string, messageId: string, delta: string): Promise<void> {
    return appendDelta(this.internals, sessionId, messageId, delta);
  }

  private async appendThinking(sessionId: string, messageId: string, text: string): Promise<void> {
    return appendThinking(this.internals, sessionId, messageId, text);
  }

  private noteThinking(sessionId: string, text: string): void {
    return noteThinking(this.internals, sessionId, text);
  }

  private clearThinking(sessionId: string): void {
    return clearThinking(this.internals, sessionId);
  }

  private async onVmStatus(id: string, status: string, error?: string): Promise<void> {
    return onVmStatus(this.internals, id, status, error);
  }

  private async syncWindowsShare(sessionId: string): Promise<void> {
    return syncWindowsShare(this.internals, sessionId);
  }

  private async cloneRepoIfNeeded(sessionId: string): Promise<void> {
    return cloneRepoIfNeeded(this.internals, sessionId);
  }

  private async runCloneRepo(sessionId: string): Promise<void> {
    return runCloneRepo(this.internals, sessionId);
  }

  private broadcastCloneProgress(sessionId: string, progress: CloneProgress, force = false): void {
    return broadcastCloneProgress(this.internals, sessionId, progress, force);
  }

  private clearCloneProgress(sessionId: string): void {
    return clearCloneProgress(this.internals, sessionId);
  }

  private queueImageBuild(vmId: string, progress: ImageBuildProgress): void {
    return queueImageBuild(this.internals, vmId, progress);
  }

  private async applyImageBuild(
    sessionId: string,
    vm: VmInstance,
    progress: ImageBuildProgress,
  ): Promise<void> {
    return applyImageBuild(this.internals, sessionId, vm, progress);
  }

  private broadcastImageProgress(
    sessionId: string,
    progress: ImageBuildProgress,
    force = false,
  ): void {
    return broadcastImageProgress(this.internals, sessionId, progress, force);
  }

  private clearImageProgress(sessionId: string): void {
    return clearImageProgress(this.internals, sessionId);
  }

  private async persistVm(vm: VmInstance): Promise<void> {
    await this.store.upsertVm(vm);
  }

  private async keepGuestOrDestroy(
    sessionId: string,
    vmId: string,
    engine: { get(id: string): unknown; destroy(id: string): Promise<void> },
  ): Promise<void> {
    if (engine.get(vmId) && (await this.get(sessionId))) return;
    await engine.destroy(vmId).catch(() => undefined);
    throw new Error("Session deleted");
  }

  private async attachGuestMcp(sessionId: string): Promise<void> {
    const session = await this.get(sessionId);
    if (!session?.vmId || sessionRuntime(session) !== "docker") return;
    const vm = this.getMachine(session.vmId);
    if (!vm?.containerId || !this.guests.forVm(vm).liveGuest) return;
    const config = await this.store.loadConfig();
    await this.mcp.attachGuest(sessionId, vm.containerId, config.mcpServers ?? []);
  }

  async attachPull(sessionId: string, pull: SessionPull): Promise<void> {
    const sessions = await this.store.loadSessions();
    const session = sessions.find((row) => row.id === sessionId);
    if (!session) return;
    const ids = boundPeerIds(session, sessions);
    for (const id of ids) {
      const updated = await this.store.mutateSession(id, (current) => {
        current.pull = pull;
        if (session.repoId) current.repoId = current.repoId ?? session.repoId;
        if (session.repo) current.repo = current.repo ?? session.repo;
      });
      if (updated) this.hub.broadcast({ type: "session.updated", session: updated });
    }
  }

  findBoundAgent(
    sessions: AgentSession[],
    query: {
      repoId?: string;
      sourceDesignId?: string;
      promotedAgentId?: string;
      pullNumber?: number;
    },
  ): AgentSession | undefined {
    return findBoundAgent(sessions, query);
  }

  private sessionForge(
    config: { forges: import("@locus/shared").GitForgeAccount[] },
    session: AgentSession,
    checkout?: import("@locus/shared").RepoCheckout,
  ) {
    const target = checkout ?? session.repo;
    return resolveForgeAccount(config.forges, {
      accountId: target?.accountId,
      kind: target?.forge,
      url: target?.url,
    });
  }

  private async sessionForgeFresh(
    config: { forges: import("@locus/shared").GitForgeAccount[] },
    session: AgentSession,
    checkout?: import("@locus/shared").RepoCheckout,
  ) {
    const account = this.sessionForge(config, session, checkout) ?? config.forges[0];
    if (!account) return undefined;
    return withFreshForgeToken(this.store, account, this.fetchFn);
  }

  /**
   * The workspace clone's `origin` as a checkout, for sessions with no attached repo.
   * Read-only: it is not saved on the session. git_fetch / git_push use its HTTPS form for
   * the call only, so an SSH origin the operator chose stays as it is.
   */
  private async originCheckout(
    session: AgentSession,
  ): Promise<import("@locus/shared").RepoCheckout | undefined> {
    if (this.isWorkerSession(session)) return undefined;
    const runtime = sessionRuntime(session);
    if (runtime !== "host" && runtime !== "docker") return undefined;
    const root = this.workspaceRoot(session);
    const remote = root ? await workspaceOriginUrl(root) : undefined;
    const parsed = remote ? parseRepoUrl(remote) : null;
    if (!parsed) return undefined;
    const match = matchLinkedRepo(await this.store.loadRepos(), parsed.url);
    return { forge: parsed.forge, url: parsed.url, accountId: match?.checkout.accountId };
  }

  private async requireForge(
    session: AgentSession,
    args?: Record<string, unknown>,
  ): Promise<
    { account: import("@locus/shared").GitForgeAccount; owner: string; repo: string } | ToolResult
  > {
    const argUrl = typeof args?.url === "string" && args.url.trim() ? args.url.trim() : undefined;
    let explicit: import("@locus/shared").RepoCheckout | undefined;
    if (argUrl) {
      const resolved = await this.explicitRepoTarget(session, argUrl);
      if ("output" in resolved) return resolved;
      explicit = resolved.checkout;
    }
    const checkout =
      explicit ??
      matchWorkspaceCheckout(session, {
        path: typeof args?.path === "string" ? args.path : undefined,
      });
    // A session started in a folder that already holds a clone has no attached repo;
    // fall back to that clone's origin so PR and issue tools still work.
    const target = checkout ?? session.repo ?? (await this.originCheckout(session));
    const url = target?.url;
    const config = await this.store.loadConfig();
    if (!url) {
      return {
        ok: false,
        output: NO_REPO_ATTACHED,
      };
    }
    const account = this.sessionForge(config, session, target);
    if (!account) return { ok: false, output: "Sign in or add a forge token in Settings → Git" };
    const fresh = await withFreshForgeToken(this.store, account, this.fetchFn);
    if (!fresh.token)
      return { ok: false, output: "Sign in or add a forge token in Settings → Git" };
    const parsed = parseOwnerRepo(url);
    if (!parsed) return { ok: false, output: `Could not parse repo URL: ${url}` };
    return { account: fresh, owner: parsed.owner, repo: parsed.repo };
  }

  /**
   * A repo the agent named by URL (`url`, or `pull_url` via withPullUrlArgs). Only the session's
   * own checkouts and repos linked in Settings → Repos are allowed, so text in a PR or a Slack
   * thread cannot point the operator's forge token at an arbitrary repository.
   */
  private async explicitRepoTarget(
    session: AgentSession,
    rawUrl: string,
  ): Promise<{ checkout: import("@locus/shared").RepoCheckout } | ToolResult> {
    const key = normalizeRepoUrl(rawUrl);
    const own = sessionRepoCheckouts(session).find((row) => normalizeRepoUrl(row.url) === key);
    if (own) return { checkout: own };
    const linked = matchLinkedRepo(await this.store.loadRepos(), rawUrl);
    if (linked) return { checkout: linked.checkout };
    return {
      ok: false,
      output: `No repository is attached for ${repoDisplayName(rawUrl)}: it is not this session's repo and not linked in Settings → Repos. Ask the operator to link it there, then retry.`,
    };
  }

  private async noteGitHead(sessionId: string, raw: string): Promise<void> {
    const head = cleanGitHeadName(raw);
    if (!head) return;
    const updated = await this.store.mutateSession(sessionId, (current) => {
      current.gitBranch = head;
    });
    if (updated) this.hub.broadcast({ type: "session.updated", session: updated });
  }

  /** After the agent clones into /workspace, persist it so forge tools and the next prompt see a repo. */
  private async attachRepoAfterClone(sessionId: string, req: ToolRequest): Promise<void> {
    const url = typeof req.args.url === "string" ? req.args.url : "";
    const parsed = parseRepoUrl(url);
    if (!parsed) return;
    const dest =
      typeof req.args.dest === "string" && req.args.dest.trim() ? req.args.dest.trim() : undefined;
    const repos = await this.store.loadRepos();
    const match = matchLinkedRepo(repos, parsed.url);
    const ref =
      typeof req.args.ref === "string" && req.args.ref.trim() ? req.args.ref.trim() : undefined;
    const checkout = {
      forge: parsed.forge,
      url: parsed.url,
      ref,
      dest,
      accountId: match?.checkout.accountId,
    };
    let primary: boolean | undefined;
    const updated = await this.store.mutateSession(sessionId, (current) => {
      const key = normalizeRepoUrl(checkout.url);
      if (sessionRepoCheckouts(current).some((row) => normalizeRepoUrl(row.url) === key)) return;
      primary = !current.repo?.url;
      if (primary) {
        current.repo = checkout;
        if (match) current.repoId = current.repoId ?? match.id;
      } else {
        current.extraRepos = [...(current.extraRepos ?? []), checkout];
        if (match) {
          current.extraRepoIds = [...new Set([...(current.extraRepoIds ?? []), match.id])];
        }
      }
    });
    if (updated && primary !== undefined) {
      if (primary) this.cloned.add(sessionId);
      this.hub.broadcast({ type: "session.updated", session: updated });
      await this.noteRepoBound(sessionId, checkout, { primary, source: "clone" });
    }
  }

  /** Call out in the chat that a repo was bound to the session after it started. */
  private async noteRepoBound(
    sessionId: string,
    checkout: import("@locus/shared").RepoCheckout,
    opts: { primary: boolean; source: RepoBoundSource },
  ): Promise<void> {
    await this.appendMessage(sessionId, {
      id: randomUUID(),
      role: "system",
      content: repoBoundNote(checkout, opts),
      createdAt: now(),
    });
  }

  /**
   * Give a session with no repo one, e.g. a Slack thread whose first message had no PR link.
   * A session that already has a repo keeps it.
   */
  async attachRepoIfMissing(
    sessionId: string,
    target: { repoId?: string; repo?: import("@locus/shared").RepoCheckout },
  ): Promise<void> {
    const repos = await this.store.loadRepos();
    const linked = target.repoId ? repos.find((row) => row.id === target.repoId) : undefined;
    const checkout = linked?.checkout ?? target.repo;
    if (!checkout?.url) return;
    let bound = false;
    const updated = await this.store.mutateSession(sessionId, (current) => {
      if (current.repo?.url) return;
      current.repo = { ...checkout };
      if (linked) current.repoId = current.repoId ?? linked.id;
      bound = true;
    });
    if (updated && bound) {
      this.hub.broadcast({ type: "session.updated", session: updated });
      await this.noteRepoBound(sessionId, checkout, { primary: true, source: "thread" });
    }
  }

  async flagNeedsHuman(id: string, message: string): Promise<AgentSession> {
    return flagNeedsHuman(this.internals, id, message);
  }

  /**
   * Queue a Needs-you approval for an action that is not a model tool call (a risk-gated
   * merge from Codebase, Compare, or the CLI). Approve (Inbox, chat, `locus agent approve`)
   * runs `run`; Deny or the approval timeout records the refusal on the card.
   */
  async requestOperatorApproval(
    sessionId: string,
    call: { name: string; arguments: Record<string, unknown> },
    run: () => Promise<ToolResult>,
  ): Promise<{ toolCallId: string }> {
    return requestOperatorApproval(this.internals, sessionId, call, run);
  }

  async patchMeta(id: string, patch: PatchSessionInput): Promise<AgentSession> {
    return patchMeta(this.internals, id, patch);
  }

  async previewStatus(sessionId: string): Promise<SessionPreviewStatus> {
    return this.sessionPreview.status(sessionId);
  }

  async previewTarget(sessionId: string, rawPort: number): Promise<PreviewTarget> {
    return this.sessionPreview.target(sessionId, rawPort);
  }

  async proxyWorkerPreview(
    sessionId: string,
    rawPort: string,
    req: {
      path: string;
      url: string;
      method: string;
      headers: Headers;
      arrayBuffer: () => Promise<ArrayBuffer>;
    },
  ): Promise<Response> {
    return this.sessionPreview.proxyWorker(sessionId, rawPort, req);
  }

  private async openDesignCanvasPreview(session: AgentSession): Promise<ToolResult> {
    const url = canvasFilesPreviewUrl(session.id);
    return {
      ok: true,
      output: `Design canvas is served over HTTP at ${url} so relative scripts (./vendor/three.module.js) resolve. The live canvas switches to this origin automatically when the page vendors ES modules. Do not run npx serve.`,
    };
  }

  private async localOrigin(): Promise<string> {
    const fromEnv = Number(process.env.PORT);
    const port =
      Number.isInteger(fromEnv) && fromEnv > 0
        ? fromEnv
        : (await this.store.loadConfig()).advanced.bindPort || 7420;
    return `http://127.0.0.1:${port}`;
  }

  private async runPlaywrightTool(
    session: AgentSession,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    const design = isCanvasSession(session);
    const origin = await this.localOrigin();
    const fromArgs = typeof args.url === "string" ? args.url.trim() : "";
    const previewPath = session.preview?.port
      ? sanitizePreviewPath(session.preview.path)
      : undefined;
    const url = canvasPlaytestUrl(
      fromArgs ||
        (design
          ? `${origin}${canvasFilesPreviewUrl(session.id)}`
          : session.preview?.port
            ? `${origin}/api/sessions/${encodeURIComponent(session.id)}/preview-http/${session.preview.port}${previewPath}`
            : ""),
    );
    const canvas = design ? await this.design.readCanvas(session.id) : undefined;
    const turn = countPlaywrightCallsThisTurn(session.messages);
    const nextArgs =
      isAssetSession(session) && turn.calls >= 1 && !playwrightReportFailed(turn.lastReport)
        ? { ...args, screenshot: false }
        : args;
    const result = await runDesignPlaywright({
      html: canvas?.html,
      url,
      args: nextArgs,
      requireHtml: design,
      assetStats: isAssetSession(session),
      ...(isAssetSession(session) ? { assetBuild: resolveAssetBuild(session.assetBuild) } : {}),
      gameDrive: isGameSession(session),
      designAudit: design && !isAssetSession(session) && !isGameSession(session),
      ...(isGameSession(session) && wantsGameBalance(session.messages)
        ? {
            balanceSeeds: gameBalanceSeeds(session.designTune?.seed ?? 0),
            balanceSteps: gameBalanceSteps(sessionGameGenre(session)),
          }
        : {}),
      launch: (viewport) =>
        launchCdpCanvasBrowser({
          profileDir: hostChromeProfileDir(this.store.dataDir, `${session.id}-pw`),
          viewport,
        }),
    });
    const repeat = isAssetSession(session)
      ? playwrightRepeatNote(turn.lastReport, result.output)
      : undefined;
    if (!repeat) return result;
    return { ...result, output: `${result.output}\n${repeat}` };
  }

  private async killBackgroundProcesses(session: AgentSession): Promise<void> {
    const live = session.backgroundProcesses ?? [];
    for (const proc of live) {
      await this.executeTool(
        session.id,
        { name: "exec", args: { command: backgroundKillCommand(proc.pid) } },
        { ignoreAllowlist: true, fence: false },
      ).catch(() => undefined);
    }
    if (live.length) {
      await this.patch(session.id, { backgroundProcesses: undefined }).catch(() => undefined);
    }
  }

  private async openPreview(
    session: AgentSession,
    vm: VmInstance,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    return this.sessionPreview.open(session, vm, args);
  }

  private async ensureProxy(sessionId: string): Promise<{ port: number }> {
    const existing = this.proxies.get(sessionId);
    if (existing) return { port: existing.port };
    const config = await this.store.loadConfig();
    const session = await this.get(sessionId);
    const proxy = await startAllowlistProxy(
      forgeProviderAllowlist({ ...config, extraHosts: session?.allowHosts }),
      0,
      (attempt) => {
        void this.traces.write({
          t: now(),
          kind: "egress",
          level: attempt.allowed ? "info" : "warn",
          sessionId,
          name: attempt.allowed ? "allow" : "deny",
          detail: `${attempt.host}:${attempt.port}`,
          args: {
            host: attempt.host,
            port: attempt.port,
            ...(attempt.bytesSent != null ? { bytesSent: attempt.bytesSent } : {}),
          },
        });
      },
      "127.0.0.1",
    );
    this.proxies.set(sessionId, proxy);
    return { port: proxy.port };
  }

  private async applyToolGate(
    sessionId: string,
    name: string,
    decision: ToolGateDecision,
  ): Promise<ToolResult | undefined> {
    if (decision.kind === "allow") return undefined;
    if (decision.kind === "block") return this.blockTool(sessionId, name, decision.output);
    if (decision.kind === "reject") throw new Error(decision.message);
    return { ok: false, output: decision.output };
  }

  private async blockTool(sessionId: string, name: string, message: string): Promise<ToolResult> {
    await this.traces.write({
      t: now(),
      kind: "blocked",
      level: "warn",
      sessionId,
      name,
      ok: false,
      detail: message,
    });
    const updated = await this.store.mutateSession(sessionId, (current) => {
      current.needsHuman = message;
    });
    if (updated) {
      this.hub.broadcast({ type: "session.updated", session: updated });
      if (this.peerHandoffs.has(sessionId)) {
        await this.deliverPeerHandoff(sessionId, updated, {
          kind: "needs_you",
          detail: message,
        }).catch(() => undefined);
      } else if (updated.projectId) {
        await this.projects?.relayMemberNeedsHuman(sessionId, message).catch(() => undefined);
      }
    }
    return { ok: false, output: message };
  }

  private async resolveGitHeadBranch(
    session: AgentSession,
    args?: Record<string, unknown>,
  ): Promise<string | undefined> {
    try {
      const runtime = sessionRuntime(session);
      let guest;
      if (runtime === "host") guest = this.hostGuest(session);
      else if (session.vmId) {
        const vm = this.getMachine(session.vmId);
        guest = vm ? this.guests.forVm(vm) : undefined;
      }
      if (!guest) return undefined;
      const checkout = matchWorkspaceCheckout(session, {
        path: typeof args?.path === "string" ? args.path : undefined,
        url: typeof args?.url === "string" ? args.url : undefined,
      });
      const result = await guest.execute({
        name: "git_status",
        args: checkout?.dest ? { path: checkout.dest } : {},
      });
      if (!result.ok) return undefined;
      return parseGitStatusBranch(result.output);
    } catch {
      return undefined;
    }
  }

  private async leftoverAdherenceNudge(
    session: AgentSession,
    html?: string | null,
  ): Promise<string | undefined> {
    return leftoverAdherenceNudge(this.internals, session, html);
  }

  /** Workspace reads for the game review (missing files read as undefined). */
  private gameRead(sessionId: string): GameReadPort {
    return async (rel) => {
      try {
        return (await this.workspace.readWorkspace(sessionId, rel)).content;
      } catch {
        return undefined;
      }
    };
  }

  /** index.html plus the local scripts it boots (game.js), for game checks. */
  private async gameSource(sessionId: string, html?: string | null): Promise<string | null> {
    if (!html?.trim()) return html ?? null;
    return readGameSource(this.gameRead(sessionId), html).catch(() => html);
  }

  private async studioGameReview(
    session: AgentSession,
    html?: string | null,
  ): Promise<StudioGameReview | undefined> {
    if (!isGameSession(session)) return undefined;
    return studioGameReview(this.gameRead(session.id), session, html).catch(() => undefined);
  }

  private async gameVariantRankNote(session: AgentSession): Promise<string | undefined> {
    if (!isGameSession(session)) return undefined;
    return gameVariantRankNote(this.gameRead(session.id), session, (id, html, steps) =>
      this.playGameVariant(session, id, html, steps),
    ).catch(() => undefined);
  }

  /** The last report per explored direction: a rewrite of one must not replay all three. */
  private variantPlays = new Map<string, { html: string; report: string }>();

  private async playGameVariant(
    session: AgentSession,
    id: string,
    html: string,
    steps: string[],
  ): Promise<string | undefined> {
    const key = `${session.id}:${id}`;
    const known = this.variantPlays.get(key);
    if (known?.html === html) return known.report;
    const base = `${await this.localOrigin()}${canvasFilesPreviewUrl(session.id)}`;
    const result = await runDesignPlaywright({
      html,
      url: canvasPlaytestUrl(`${base}.locus-version/${id}/`),
      args: { steps, screenshot: false },
      gameDrive: true,
      launch: (viewport) =>
        launchCdpCanvasBrowser({
          profileDir: hostChromeProfileDir(this.store.dataDir, `${session.id}-rank`),
          viewport,
        }),
    });
    // A static report says there was no browser this time. Try again next time.
    if (parseGameRuntimeReport(result.output)?.live) {
      this.variantPlays.set(key, { html, report: result.output });
    }
    return result.output;
  }

  private async appendDesignAdherence(
    session: AgentSession,
    req: ToolRequest,
    result: ToolResult,
    opts?: { ignoreAllowlist?: boolean },
  ): Promise<ToolResult> {
    return appendDesignAdherence(this.internals, session, req, result, opts);
  }

  private async appendLintFeedback(
    session: AgentSession,
    req: ToolRequest,
    result: ToolResult,
    opts?: { ignoreAllowlist?: boolean },
  ): Promise<ToolResult> {
    return appendLintFeedback(this.internals, session, req, result, opts);
  }

  private async runPreToolUseHooks(
    session: AgentSession,
    name: string,
  ): Promise<ToolResult | undefined> {
    return runPreToolUseHooks(this.internals, session, name);
  }

  private async appendPostToolUseHooks(
    session: AgentSession,
    req: ToolRequest,
    result: ToolResult,
    opts?: { ignoreAllowlist?: boolean },
  ): Promise<ToolResult> {
    return appendPostToolUseHooks(this.internals, session, req, result, opts);
  }

  private async runStopHooks(session: AgentSession): Promise<void> {
    return runStopHooks(this.internals, session);
  }

  private async rememberBackgroundProcess(
    sessionId: string,
    req: ToolRequest,
    result: ToolResult,
  ): Promise<void> {
    const pid = parseStartProcessPid(result.output);
    const command =
      typeof req.args.command === "string" ? req.args.command.trim().slice(0, 200) : "process";
    if (!pid) return;
    await this.store.mutateSession(sessionId, (current) => {
      current.backgroundProcesses = [
        ...(current.backgroundProcesses ?? []).filter((row) => row.pid !== pid),
        { pid, command, startedAt: now() },
      ].slice(-8);
    });
  }

  private async pollBackgroundProcesses(sessionId: string): Promise<void> {
    const session = await this.get(sessionId);
    const live = session?.backgroundProcesses ?? [];
    if (!session || !live.length) return;
    const still: typeof live = [];
    for (const proc of live) {
      let output = "";
      try {
        const check = await this.executeTool(
          sessionId,
          { name: "exec", args: { command: backgroundPollCommand(proc.pid) } },
          { ignoreAllowlist: true, fence: false },
        );
        output = check.output;
      } catch {
        still.push(proc);
        continue;
      }
      const parsed = parseBackgroundPoll(output);
      if (parsed.running) {
        still.push(proc);
        continue;
      }
      const tail = parsed.tail.slice(0, 2000);
      await this.appendMessage(sessionId, {
        id: randomUUID(),
        role: "system",
        content: tail
          ? `${PROCESS_DONE_NUDGE}\n\n${proc.command} (pid ${proc.pid})\n${tail}`
          : `${PROCESS_DONE_NUDGE}\n\n${proc.command} (pid ${proc.pid})`,
        hidden: true,
        createdAt: now(),
      });
    }
    await this.patch(sessionId, {
      backgroundProcesses: still.length ? still : undefined,
    });
  }

  private async applyReviewVerdict(sessionId: string, session: AgentSession): Promise<void> {
    return applyReviewVerdict(this.internals, sessionId, session);
  }

  private async applyGenerationQuality(sessionId: string, session: AgentSession): Promise<void> {
    return applyGenerationQuality(this.internals, sessionId, session);
  }

  private async applyDesignAdherence(sessionId: string, session: AgentSession): Promise<void> {
    return applyDesignAdherence(this.internals, sessionId, session);
  }

  private async applyStudioFollowUp(sessionId: string, session: AgentSession): Promise<void> {
    return applyStudioFollowUp(this.internals, sessionId, session);
  }

  private async applyCodingVerify(sessionId: string, session: AgentSession): Promise<void> {
    return applyCodingVerify(this.internals, sessionId, session);
  }

  private policyFor(session: AgentSession, config: LocusConfig): ApprovalPolicy {
    const tier = sessionAutonomy(session.autonomy, config.advanced.autonomy);
    const policy = mergeApprovalPolicy(
      approvalPolicyForTier(tier),
      parseApprovalPolicy(config.advanced.approvalPolicy),
    );
    const autoAllow = [
      ...(policy.autoAllow ?? []),
      ...(session.autoAllow ?? []),
      ...pluginReadToolNames(config.integrationPlugins),
    ];
    if (session.automationId && session.allowedMcpTools?.length) {
      autoAllow.push(...session.allowedMcpTools);
    }
    const alwaysAsk = [...(policy.alwaysAsk ?? [])];
    if (sessionRuntime(session) === "host" && tier === "guided") {
      for (const name of HOST_GUIDED_ALWAYS_ASK) {
        if (!alwaysAsk.includes(name) && !autoAllow.includes(name)) alwaysAsk.push(name);
      }
    }
    return {
      ...policy,
      confirmComputerActions: sessionLiveChrome(session) || policy.confirmComputerActions,
      autoAllow,
      alwaysAsk: alwaysAskMinusSticky(alwaysAsk, session.autoAllow),
      // Sample attempts read their throwaway checkout and run its tests without stalling the race.
      ...(tier !== "supervised" && isSampleCheckoutSession(session, this.store.dataDir)
        ? { autoAllowCheckoutReads: true }
        : {}),
    };
  }

  private closeProxy(sessionId: string): void {
    const proxy = this.proxies.get(sessionId);
    if (!proxy) return;
    this.proxies.delete(sessionId);
    proxy.close();
  }

  private closeIdeTunnel(sessionId: string): void {
    const tunnel = this.ideTunnels.get(sessionId);
    if (!tunnel) return;
    this.ideTunnels.delete(sessionId);
    tunnel.close();
  }

  private async hydrateScreenshots(
    sessionId: string,
    messages: ChatMessage[],
    vision: VisionMode,
  ): Promise<ChatMessage[]> {
    let next = messages;
    let copied = false;
    const ensure = () => {
      if (!copied) {
        next = messages.slice();
        copied = true;
      }
    };
    for (let i = 0; i < next.length; i += 1) {
      const message = next[i]!;
      if (message.role !== "user" || message.screenshotBase64 || !message.attachments?.length)
        continue;
      const stored = await storedImageBase64(this.store.dataDir, sessionId, message.attachments);
      if (!stored) continue;
      ensure();
      next[i] = {
        ...message,
        screenshotBase64: stored.base64,
        screenshotMime: stored.mime,
      };
    }
    for (let i = 0; i < next.length; i += 1) {
      const message = next[i]!;
      if (!message.images?.length) continue;
      let changed = false;
      const images: ChatImage[] = [];
      for (const img of message.images) {
        if (img.base64 || !img.name) {
          images.push(img);
          continue;
        }
        try {
          const dest = screenshotDest(this.store.dataDir, sessionId, img.name);
          const buf = await readFile(dest);
          changed = true;
          images.push({ ...img, base64: buf.toString("base64") });
        } catch {
          images.push(img);
        }
      }
      if (!changed) continue;
      ensure();
      const first = images.find((img) => img.base64);
      next[i] = {
        ...message,
        images,
        screenshotBase64: message.screenshotBase64 ?? first?.base64,
        screenshotMime: message.screenshotMime ?? first?.mime,
      };
    }
    if (vision === "off") return next;
    const maxShots = 8;
    const indexes: number[] = [];
    for (let i = next.length - 1; i >= 0 && indexes.length < maxShots; i -= 1) {
      if (next[i]?.screenshotBase64 || next[i]?.screenshotName) indexes.push(i);
    }
    if (!indexes.length) return next;
    ensure();
    for (const last of indexes) {
      const message = next[last]!;
      if (message.screenshotBase64 || !message.screenshotName) continue;
      try {
        const dest = screenshotDest(this.store.dataDir, sessionId, message.screenshotName);
        const buf = await readFile(dest);
        next[last] = { ...message, screenshotBase64: buf.toString("base64") };
      } catch {
        /* skip missing shot */
      }
    }
    return next;
  }

  private async turnRecoveryFooter(sessionId: string): Promise<string> {
    const session = await this.get(sessionId);
    const root = session ? this.workspaceRoot(session) : undefined;
    let stat = "";
    if (root) {
      try {
        const { execFile } = await import("node:child_process");
        const { promisify } = await import("node:util");
        const exec = promisify(execFile);
        const { stdout } = await exec("git", ["-C", root, "diff", "--stat", "HEAD"], {
          timeout: 4000,
          windowsHide: true,
        });
        stat = stdout.trim().slice(0, 1500);
      } catch {
        /* ignore */
      }
    }
    return `\n\n${PROVIDER_TURN_RECOVERY}${stat ? `\nCurrent diff:\n${stat}` : ""}`;
  }

  private async advancePlan(sessionId: string, toolName?: string): Promise<void> {
    const session = await this.get(sessionId);
    if (!session?.plan?.items.some((item) => item.status === "running")) return;
    await this.patch(sessionId, { plan: advancePlanOnTool(session.plan, toolName) });
  }

  private async resetRunningPlanSteps(sessionId: string): Promise<void> {
    const session = await this.get(sessionId);
    if (!session?.plan?.items.some((item) => item.status === "running")) return;
    await this.patch(sessionId, {
      plan: {
        ...session.plan,
        items: session.plan.items.map((item) =>
          item.status === "running" ? { ...item, status: "pending" as const } : item,
        ),
      },
    });
  }

  private async patch(
    id: string,
    patch: Partial<
      Pick<
        AgentSession,
        | "status"
        | "workerInterrupted"
        | "vmId"
        | "error"
        | "title"
        | "pinned"
        | "archived"
        | "providerId"
        | "model"
        | "instructions"
        | "allowedTools"
        | "checkpoint"
        | "checkpoints"
        | "control"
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
        | "plan"
        | "queue"
        | "pauseAfterRound"
        | "queuePaused"
        | "chatLibrary"
        | "compare"
        | "designPins"
        | "agentCanvases"
        | "designVariants"
        | "activeVariantId"
        | "designTune"
        | "role"
        | "guestEnv"
        | "maxUsd"
        | "maxMs"
        | "computeMs"
        | "computeStartedAt"
        | "quotedUsdPerHour"
        | "remoteGuestId"
        | "instanceSize"
        | "autonomy"
        | "defaultSubagent"
        | "scratchpad"
        | "taskList"
        | "cursorCloud"
        | "cursorCli"
        | "claudeCode"
        | "codexCli"
        | "kiroCli"
        | "pull"
        | "inspectedFiles"
        | "subscriptions"
        | "lastCompact"
        | "backgroundProcesses"
        | "autoAllow"
        | "needsHuman"
        | "viewMode"
      >
    >,
  ): Promise<AgentSession> {
    const session = await this.store.mutateSession(id, (current) => {
      if ("plan" in patch && !("taskList" in patch) && mirrorsPlan(current)) {
        current.taskList = patch.plan ? taskListFromPlan(patch.plan) : undefined;
      }
      Object.assign(current, patch);
    });
    if (!session) throw new Error(`Session not found: ${id}`);
    this.hub.broadcast({ type: "session.updated", session });
    return session;
  }

  private async replace(session: AgentSession): Promise<void> {
    await this.store.replaceSession(session);
  }

  private async require(id: string): Promise<AgentSession> {
    const session = await this.get(id);
    if (!session) throw new Error(`Session not found: ${id}`);
    return session;
  }
}

export { mockAssistantReply, EMPTY_MODEL_REPLY } from "./sessionMockLlm.js";
export { cursorCliToolCallOk } from "./cursorCliToolStatus.js";
export { bootNote, cloneStartNote, isStartPromptResumeTail } from "./sessionBootNotes.js";
export {
  applyRequestedDefaultSubagent,
  llmResponseDetail,
  parkedStatus,
  reviewTurnEndArgs,
  sessionRulesChars,
  withWorkspaceReadiness,
} from "./sessionTurnHelpers.js";
export { EMPTY_CANVAS_NUDGE, DESIGN_MUTATE_NUDGE, INCOMPLETE_CANVAS_NUDGE };
export { EMPTY_CANVAS_NOTE };
