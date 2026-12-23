import { deliverChat, type ChatRetry } from "./chatDelivery";
import type {
  AgentCanvasRef,
  CustomTheme,
  AgentTerminalStatus,
  BenchmarkComparison,
  BenchmarkHistoryRow,
  BudgetScope,
  DailyBudgetStatus,
  ModelUsageSummary,
  TelemetrySettings,
  BenchmarkRun,
  BenchmarkTarget,
  BenchmarkTargetSummary,
  AgentSession,
  CiFailureReport,
  CreateIssueInput,
  PatchPullInput,
  PullCommit,
  PullMergeMethod,
  PullReviewCommentInput,
  RepoFileText,
  RepoTree,
  Automation,
  AutomationRun,
  BoardChanges,
  BoardDocument,
  BoardRunTarget,
  BoardStarter,
  BoardSummary,
  BrainDocument,
  BrainMemoryAction,
  BrainMemoryEdit,
  BrainRepoFreshness,
  BrainSummary,
  CreateProjectInput,
  PatchProjectInput,
  ProjectContextEntry,
  ProjectDocument,
  ProjectSummary,
  CreateAutomationInput,
  CreateLinkedRepoInput,
  CreateSessionInput,
  WorkerBoardRow,
  WorkerPickStat,
  FirstRunReport,
  WorkerRanking,
  WorktreeAgentSpec,
  DebugLogDetail,
  DebugLogKind,
  DebugLogSource,
  DesignSystem,
  DesignHistory,
  StudioComponent,
  StudioSnapshot,
  StudioWorkspace,
  AssetStyle,
  GameBoothNote,
  GameFiles,
  GameStyle,
  ForgeImportAccount,
  ForgeOauthStart,
  ForgeOauthStatus,
  GoldenImage,
  GuestOs,
  LinkedRepo,
  LocusConfig,
  E2BReleaseTemplate,
  E2BTemplateBuildView,
  E2BTemplateSize,
  WorkerBackend,
  NamedEnvironment,
  LoadPathReview,
  ArchitectureAnalysis,
  ArchScope,
  ChangeStack,
  ChangeStackRevision,
  RepoAbout,
  RepoBranchList,
  SlackConversation,
  SlackMember,
  SlackGifSearch,
  SlackMessage,
  SlackRunInput,
  SlackStatus,
  SlackReviewRun,
  SlackReviewRunsResponse,
  SlackReviewerApiLogResponse,
  SlackReviewConversation,
  SlackReviewConversationList,
  SlackReviewTrace,
  SlackRepoNote,
  SlackRepoFix,
  SlackRepoMiss,
  SlackReviewerHealthReport,
  SlackReviewerMention,
  SlackReviewerStats,
  SlackReviewAccuracyHint,
  SlackReviewer,
  SlackReviewTuneEntry,
  SlackRuleSuggestion,
  SlackRuleSuggestionsResponse,
  SlackShadowsResponse,
  SlackAccuracyWatchResponse,
  SlackBenchmarkBuildResult,
  SlackBenchmarkComparison,
  SlackBenchmarkOverride,
  SlackBenchmarkRun,
  SlackBenchmarkRunWithScore,
  SlackBenchmarkSet,
  SlackBenchmarkSetDetail,
  SlackBenchmarkSetSummary,
  SlackReviewPreview,
  SlackReviewPreviewState,
  SlackSearchHit,
  GrafanaAlert,
  GrafanaBriefing,
  GrafanaDashboardHit,
  GrafanaDashboardQueryResult,
  GrafanaDashboardView,
  GrafanaExplorerStatus,
  GrafanaLanguage,
  GrafanaLogHitLite,
  GrafanaPin,
  GrafanaRecentQuery,
  GrafanaRepoLink,
  GrafanaTraceHop,
  GrafanaTraceResult,
  SlackActivityItem,
  SlackPostAs,
  PatchAutomationInput,
  PatchLinkedRepoInput,
  PatchSessionInput,
  IssueDetail,
  IssueListState,
  IssueRef,
  PullRequestDetail,
  PullRequestRef,
  PullListState,
  SetupStatus,
  ToolSpec,
  TraceEvalCase,
  SessionEgressSummary,
  ApprovalExportRow,
  VmInstance,
  AgentSkill,
  DockerContainer,
  DockerDaemonStatus,
  DockerContainerStats,
  DockerBulkStopResult,
  DockerSwarmService,
  DockerSwarmServiceDetail,
  DockerSwarmSnapshot,
  SwarmNeedAction,
  SwarmTeamHandoff,
  SwarmTeamHandoffAction,
  ProviderUsage,
  SampleTaskInput,
  SampleTaskResult,
  LocusFixInput,
  ProviderSelfTest,
} from "@locus/shared";
import { CHAT_POST_TIMEOUT_MS, HttpError, WORKSPACE_FILE_TIMEOUT_MS } from "./net";
import {
  clearPullCaches,
  invalidatePullLists,
  peekPullDetail,
  peekPullList,
  rememberPullDetail,
  rememberPullList,
} from "./pullCache";
import {
  clearIssueCaches,
  invalidateIssueLists,
  peekIssueDetail,
  peekIssueList,
  rememberIssueDetail,
  rememberIssueList,
} from "./issueCache";
import { apiFetch, errorMessageFromResponse, json, withQuery } from "./apiHttp";
import type {
  HypervisorStatus,
  ShareFile,
  WorkspaceEntry,
  WorkspaceFileChange,
  WorkspaceIndexHit,
  WorkspaceIndexStatus,
  WorkspaceGrepHit,
  WorkspaceDiagnostic,
  WorkspaceDebugState,
  WorkspaceDebugVariable,
  WorkspaceMissingServer,
  WorkspaceHover,
  WorkspaceLocation,
  WorkspaceHighlight,
  WorkspaceSignatureHelp,
  WorkspaceGitStatus,
  WorkspaceGitHunk,
  WorkspaceGitStash,
  WorkspaceGitRebaseTodo,
  WorkspaceGitRebaseStatus,
  WorkspaceBlameLine,
  WorkspaceOutlineItem,
  WorkspaceCompletionItem,
} from "./apiTypes";
export type {
  HypervisorStatus,
  ShareFile,
  WorkspaceEntry,
  WorkspaceFileChange,
  WorkspaceIndexHit,
  WorkspaceIndexStatus,
  WorkspaceGrepHit,
  WorkspaceDiagnostic,
  WorkspaceDebugState,
  WorkspaceDebugVariable,
  WorkspaceMissingServer,
  WorkspaceHover,
  WorkspaceLocation,
  WorkspaceHighlight,
  WorkspaceSignatureHelp,
  WorkspaceGitFile,
  WorkspaceGitStatus,
  WorkspaceGitHunk,
  WorkspaceGitStash,
  WorkspaceGitRebaseTodo,
  WorkspaceGitRebaseStatus,
  WorkspaceBlameLine,
  WorkspaceOutlineItem,
  WorkspaceCompletionItem,
} from "./apiTypes";
export {
  agentTerminalWsUrl,
  browserWsUrl,
  connectEvents,
  displayWsUrl,
  eventsWsUrl,
  retryEvents,
  terminalWsUrl,
  workspaceTerminalWsUrl,
} from "./apiEvents";
export type { ConnectEventsOptions } from "./apiEvents";

const listInflight = new Map<string, Promise<PullRequestRef[]>>();
const detailInflight = new Map<string, Promise<PullRequestDetail>>();
const issueListInflight = new Map<string, Promise<IssueRef[]>>();
const issueDetailInflight = new Map<string, Promise<IssueDetail>>();

async function repoPullsCached(
  id: string,
  state: PullListState = "open",
  opts: { fresh?: boolean } = {},
): Promise<PullRequestRef[]> {
  const key = `${id}:${state}`;
  if (!opts.fresh) {
    const hit = peekPullList(id, state);
    if (hit?.fresh) return hit.rows;
    const pending = listInflight.get(key);
    if (pending) return pending;
  }
  const qs = `state=${state}${opts.fresh ? "&fresh=1" : ""}`;
  const pending = json<PullRequestRef[]>(`/api/repos/${id}/pulls?${qs}`).then((rows) => {
    if (listInflight.get(key) === pending) rememberPullList(id, state, rows);
    return rows;
  });
  listInflight.set(key, pending);
  try {
    return await pending;
  } finally {
    if (listInflight.get(key) === pending) listInflight.delete(key);
  }
}

async function repoPullCached(
  id: string,
  number: number,
  opts: { fresh?: boolean } = {},
): Promise<PullRequestDetail> {
  const key = `${id}:${number}`;
  if (!opts.fresh) {
    const hit = peekPullDetail(id, number);
    if (hit?.fresh) return hit.pull;
    const pending = detailInflight.get(key);
    if (pending) return pending;
  }
  const qs = opts.fresh ? "?fresh=1" : "";
  const pending = json<PullRequestDetail>(`/api/repos/${id}/pulls/${number}${qs}`).then((pull) => {
    if (detailInflight.get(key) === pending) rememberPullDetail(id, number, pull);
    return pull;
  });
  detailInflight.set(key, pending);
  try {
    return await pending;
  } finally {
    if (detailInflight.get(key) === pending) detailInflight.delete(key);
  }
}

async function rememberMutatedPull(
  id: string,
  number: number,
  pull: PullRequestDetail,
): Promise<PullRequestDetail> {
  rememberPullDetail(id, number, pull);
  invalidatePullLists(id);
  return pull;
}

async function repoIssuesCached(
  id: string,
  state: IssueListState = "open",
  opts: { fresh?: boolean } = {},
): Promise<IssueRef[]> {
  const key = `${id}:${state}`;
  if (!opts.fresh) {
    const hit = peekIssueList(id, state);
    if (hit?.fresh) return hit.rows;
    const pending = issueListInflight.get(key);
    if (pending) return pending;
  }
  const qs = `state=${state}${opts.fresh ? "&fresh=1" : ""}`;
  const pending = json<IssueRef[]>(`/api/repos/${id}/issues?${qs}`).then((rows) => {
    if (issueListInflight.get(key) === pending) rememberIssueList(id, state, rows);
    return rows;
  });
  issueListInflight.set(key, pending);
  try {
    return await pending;
  } finally {
    if (issueListInflight.get(key) === pending) issueListInflight.delete(key);
  }
}

async function repoIssueCached(
  id: string,
  number: number,
  opts: { fresh?: boolean } = {},
): Promise<IssueDetail> {
  const key = `${id}:${number}`;
  if (!opts.fresh) {
    const hit = peekIssueDetail(id, number);
    if (hit?.fresh) return hit.issue;
    const pending = issueDetailInflight.get(key);
    if (pending) return pending;
  }
  const qs = opts.fresh ? "?fresh=1" : "";
  const pending = json<IssueDetail>(`/api/repos/${id}/issues/${number}${qs}`).then((issue) => {
    if (issueDetailInflight.get(key) === pending) rememberIssueDetail(id, number, issue);
    return issue;
  });
  issueDetailInflight.set(key, pending);
  try {
    return await pending;
  } finally {
    if (issueDetailInflight.get(key) === pending) issueDetailInflight.delete(key);
  }
}

/** `?a=1&b=2` from the set values, or nothing. */
function queryString(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : "";
}

async function rememberMutatedIssue(
  id: string,
  number: number,
  issue: IssueDetail,
): Promise<IssueDetail> {
  rememberIssueDetail(id, number, issue);
  invalidateIssueLists(id);
  return issue;
}

export type BenchmarkRunView = BenchmarkRun & { summary: BenchmarkTargetSummary[] };

export type UnityEditorJob = {
  id: string;
  sessionId: string;
  action: "inspect" | "compile" | "playtest" | "capture" | "build" | "create-scene";
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  message?: string;
  exitCode?: number;
  editor?: string;
  log?: string;
  data?: unknown;
  screenshot?: boolean;
  webglReady?: boolean;
};

export type BlenderStatus = {
  installed: boolean;
  path?: string;
  version?: string;
  message?: string;
  /** Project-relative files for the pickers. */
  blend: string[];
  scripts: string[];
};

export type BlenderEditorJob = {
  id: string;
  file?: string;
  sessionId: string;
  action: "create" | "inspect" | "validate" | "render" | "export" | "script";
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  message?: string;
  exitCode?: number;
  log?: string;
  data?: unknown;
  image?: boolean;
};

export type GodotEditorJob = {
  id: string;
  sessionId: string;
  action: "inspect" | "import" | "smoke" | "export" | "create-scene";
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  message?: string;
  exitCode?: number;
  log?: string;
  data?: unknown;
  webReady?: boolean;
};

export type UnrealEditorJob = {
  id: string;
  sessionId: string;
  action: "inspect" | "compile" | "test" | "package" | "python";
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  message?: string;
  exitCode?: number;
  engine?: string;
  log?: string;
  data?: unknown;
};

/** An unlisted address people can play the shared version of a game at. */
export type GamePlayLink = {
  token: string;
  url: string;
  lanUrls: string[];
  publishedAt: string;
  outdated: boolean;
};

export type GameFeedback = { notes: GameBoothNote[]; build?: string };

export const api = {
  swarmJournal: (days?: number) =>
    json<{ days: number; events: import("@locus/shared").SwarmEvent[] }>(
      "/api/swarm/journal",
      days === undefined ? {} : { method: "POST", body: JSON.stringify({ days }) },
    ),
  storageInventory: () => json<import("@locus/shared").StorageInventory>("/api/storage/inventory"),
  pinStorage: (id: string, pinned: boolean) =>
    json<{ ok: true }>("/api/storage/pin", { method: "PUT", body: JSON.stringify({ id, pinned }) }),
  cleanupStorage: (ids: string[]) =>
    json<{ removed: number; bytes: number }>("/api/storage/cleanup", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  visualBaselines: (id: string) =>
    json<import("@locus/shared").VisualBaseline[]>(`/api/sessions/${id}/visual-review`),
  captureVisualReview: (
    id: string,
    input: { name: string; path?: string } | { baselineId: string },
  ) =>
    json<import("@locus/shared").VisualBaseline[]>(`/api/sessions/${id}/visual-review`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  startUnrealJob: (
    id: string,
    body: {
      action: UnrealEditorJob["action"];
      target?: "windows" | "linux" | "macos";
      filter?: string;
      script?: string;
    },
  ) =>
    json<UnrealEditorJob>(`/api/sessions/${encodeURIComponent(id)}/unreal/jobs`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getUnrealJob: (id: string, jobId: string) =>
    json<UnrealEditorJob>(
      `/api/sessions/${encodeURIComponent(id)}/unreal/jobs/${encodeURIComponent(jobId)}`,
    ),
  latestUnrealJob: (id: string) =>
    json<{ job: UnrealEditorJob | null }>(`/api/sessions/${encodeURIComponent(id)}/unreal/latest`),
  startBlenderJob: (
    id: string,
    body: {
      action: BlenderEditorJob["action"];
      file: string;
      format?: "glb" | "fbx" | "obj" | "stl";
      script?: string;
    },
  ) =>
    json<BlenderEditorJob>(`/api/sessions/${encodeURIComponent(id)}/blender/jobs`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getBlenderJob: (id: string, jobId: string) =>
    json<BlenderEditorJob>(
      `/api/sessions/${encodeURIComponent(id)}/blender/jobs/${encodeURIComponent(jobId)}`,
    ),
  blenderStatus: (id: string) =>
    json<BlenderStatus>(`/api/sessions/${encodeURIComponent(id)}/blender/status`),
  latestBlenderJob: (id: string) =>
    json<{ job: BlenderEditorJob | null }>(
      `/api/sessions/${encodeURIComponent(id)}/blender/latest`,
    ),
  startGodotJob: (
    id: string,
    body: {
      action: GodotEditorJob["action"];
      scene?: string;
      target?: "web" | "linux" | "windows" | "macos";
    },
  ) =>
    json<GodotEditorJob>(`/api/sessions/${encodeURIComponent(id)}/godot/jobs`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getGodotJob: (id: string, jobId: string) =>
    json<GodotEditorJob>(
      `/api/sessions/${encodeURIComponent(id)}/godot/jobs/${encodeURIComponent(jobId)}`,
    ),
  latestGodotJob: (id: string) =>
    json<{ job: GodotEditorJob | null; preview: GodotEditorJob | null }>(
      `/api/sessions/${encodeURIComponent(id)}/godot/latest`,
    ),

  startUnityJob: (
    id: string,
    body: {
      action: UnityEditorJob["action"];
      scene?: string;
      target?: "linux" | "windows" | "macos" | "webgl";
    },
  ) =>
    json<UnityEditorJob>(`/api/sessions/${encodeURIComponent(id)}/unity/jobs`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getUnityJob: (id: string, jobId: string) =>
    json<UnityEditorJob>(
      `/api/sessions/${encodeURIComponent(id)}/unity/jobs/${encodeURIComponent(jobId)}`,
    ),
  latestUnityJob: (id: string) =>
    json<{ job: UnityEditorJob | null; preview: UnityEditorJob | null }>(
      `/api/sessions/${encodeURIComponent(id)}/unity/latest`,
    ),

  health: () =>
    json<{ ok: boolean; hypervisor: string; docker?: string; dockerReady?: boolean }>(
      "/api/health",
    ),
  hypervisor: () => json<HypervisorStatus>("/api/hypervisor"),
  setup: () => json<SetupStatus>("/api/setup"),
  /** No-key providers that answer on this machine (local model server, signed-in CLI). */
  detectSetupProviders: () =>
    json<{
      detected: {
        id: string;
        name: string;
        source: "local-server" | "cli";
        models?: string[];
      }[];
    }>("/api/setup/detect"),
  installHypervisor: () =>
    json<{
      ok: boolean;
      qemuFound: boolean;
      restartRequired: boolean;
      log?: string;
      setup: SetupStatus;
    }>("/api/hypervisor/install", { method: "POST" }),
  config: () => json<LocusConfig>("/api/config"),
  saveConfig: (config: LocusConfig) =>
    json<LocusConfig>("/api/config", { method: "PUT", body: JSON.stringify(config) }),
  /** Ask the configured model for a theme. Returns an unsaved spec to preview. */
  generateTheme: (
    prompt: string,
    opts: { current?: CustomTheme; providerId?: string; model?: string } = {},
  ) =>
    json<{ theme: CustomTheme }>("/api/themes/generate", {
      method: "POST",
      body: JSON.stringify({ prompt, ...opts }),
    }),
  revokeAllIntegrations: () =>
    json<{ ok: true; config: LocusConfig }>("/api/integrations/revoke-all", {
      method: "POST",
      body: JSON.stringify({ confirm: "REVOKE" }),
    }),
  sessionEgress: (id: string) => json<SessionEgressSummary>(`/api/sessions/${id}/audit/egress`),
  sessionApprovals: (id: string) =>
    json<{ approvals: ApprovalExportRow[] }>(`/api/sessions/${id}/audit/approvals`),
  auditApprovals: () => json<{ approvals: ApprovalExportRow[] }>("/api/audit/approvals"),
  auditVerify: () =>
    json<{
      ok: boolean;
      records: number;
      files: number;
      dir?: string;
      firstBroken?: { file: string; line: number; seq?: number; reason: string };
    }>("/api/audit/verify"),
  budgets: () => json<{ status: DailyBudgetStatus }>("/api/budgets"),
  modelUsage: () => json<ModelUsageSummary>("/api/usage/models"),
  budgetOverride: (input: { scope: BudgetScope; id?: string; reason: string }) =>
    json<{ status: DailyBudgetStatus }>("/api/budgets/override", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  telemetryTest: (telemetry?: TelemetrySettings) =>
    json<{ ok: boolean; error?: string }>("/api/telemetry/test", {
      method: "POST",
      body: JSON.stringify({ telemetry }),
    }),
  verifySandboxWorker: (worker: WorkerBackend) =>
    json<{ ok: true }>("/api/workers/compute/verify", {
      method: "POST",
      body: JSON.stringify(worker),
    }),
  e2bReleaseTemplate: (version: string) =>
    json<{ release: E2BReleaseTemplate | null }>(
      `/api/workers/compute/e2b/release/${encodeURIComponent(version)}`,
    ),
  setupCloudWorker: (worker: WorkerBackend) =>
    json<{ config: LocusConfig; worker: WorkerBackend }>("/api/workers/cloud/setup", {
      method: "POST",
      body: JSON.stringify(worker),
    }),
  startE2BTemplateBuild: (input: {
    worker: WorkerBackend;
    size: E2BTemplateSize;
    agentClis: boolean;
  }) =>
    json<{ build: E2BTemplateBuildView }>("/api/workers/compute/e2b/template", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  latestE2BTemplateBuild: (workerId: string) =>
    json<{ build: E2BTemplateBuildView | null }>(
      `/api/workers/compute/e2b/template?workerId=${encodeURIComponent(workerId)}`,
    ),
  e2bTemplateBuild: (id: string) =>
    json<{ build: E2BTemplateBuildView }>(
      `/api/workers/compute/e2b/template/${encodeURIComponent(id)}`,
    ),
  testWorker: (input: { url: string; token?: string; fingerprint?: string }) =>
    json<{
      ok: true;
      docker?: "mock" | "docker";
      hostname?: string;
      name?: string;
      fingerprint?: string;
    }>("/api/workers/test", { method: "POST", body: JSON.stringify(input) }),
  addWorker: (input: {
    blob?: string;
    url?: string;
    token?: string;
    fingerprint?: string;
    name?: string;
  }) =>
    json<{ worker: { id: string; name: string; url: string }; config: LocusConfig }>(
      "/api/workers",
      { method: "POST", body: JSON.stringify(input) },
    ),
  workersStatus: () =>
    json<
      Array<{
        id: string;
        live: boolean;
        skipped?: boolean;
        error?: string;
        hostname?: string;
        name?: string;
      }>
    >("/api/workers/status"),
  startForgeOauth: (
    id: string,
    input: {
      kind?: LocusConfig["forges"][number]["kind"];
      name?: string;
      apiBaseUrl?: string;
      oauthClientId?: string;
      oauthClientSecret?: string;
    } = {},
  ) =>
    json<ForgeOauthStart>(`/api/forges/${id}/oauth/start`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  forgeOauthStatus: (id: string) => json<ForgeOauthStatus>(`/api/forges/${id}/oauth/status`),
  cancelForgeOauth: (id: string) => json(`/api/forges/${id}/oauth/cancel`, { method: "POST" }),
  disconnectForgeOauth: (id: string) =>
    json<{ ok: true; config: LocusConfig }>(`/api/forges/${id}/oauth/disconnect`, {
      method: "POST",
    }),
  resetAll: () =>
    json<{
      ok: true;
      dataDir: string;
      config: LocusConfig;
      sessions: AgentSession[];
      vms: VmInstance[];
      automations: Automation[];
      runs: AutomationRun[];
      repos: LinkedRepo[];
      hypervisor: "mock" | "qemu";
      docker: "mock" | "docker";
      setup: SetupStatus;
    }>("/api/reset", { method: "POST", body: JSON.stringify({ confirm: "RESET" }) }),
  rotateMasterKey: () =>
    json<{ ok: true; source: "file" | "safeStorage"; files: number }>("/api/vault/rotate-key", {
      method: "POST",
      body: JSON.stringify({ confirm: "ROTATE" }),
    }),
  sessions: () => json<AgentSession[]>("/api/sessions"),
  session: (id: string, opts?: { timeoutMs?: number }) =>
    json<AgentSession>(
      `/api/sessions/${id}`,
      opts?.timeoutMs != null ? { timeoutMs: opts.timeoutMs } : undefined,
    ),
  browseHost: (path?: string) =>
    json<{
      path: string;
      parent: string | null;
      entries: { name: string; path: string; kind?: "dir" | "file" }[];
      blocked?: string;
    }>(`/api/host/browse${path?.trim() ? `?path=${encodeURIComponent(path.trim())}` : ""}`),
  browseDiskImages: (path?: string) =>
    json<{
      path: string;
      parent: string | null;
      entries: { name: string; path: string; kind?: "dir" | "file" }[];
    }>(`/api/host/browse-images${path?.trim() ? `?path=${encodeURIComponent(path.trim())}` : ""}`),
  saveHostFile: (input: { dir: string; filename: string; contentBase64: string }) =>
    json<{ path: string; bytes: number }>("/api/host/save-file", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  createSession: (input: CreateSessionInput) =>
    json<AgentSession>("/api/sessions", { method: "POST", body: JSON.stringify(input) }),
  startSampleTask: (input: SampleTaskInput = {}) =>
    json<SampleTaskResult>("/api/sample-task", { method: "POST", body: JSON.stringify(input) }),
  startLocusFix: (input: LocusFixInput) =>
    json<AgentSession>("/api/locus-fix", { method: "POST", body: JSON.stringify(input) }),
  patchSession: (id: string, patch: PatchSessionInput) =>
    json<AgentSession>(`/api/sessions/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteSession: (id: string) => json(`/api/sessions/${id}`, { method: "DELETE" }),
  chat: (
    id: string,
    content: string,
    opts?: {
      plan?: boolean;
      skill?: string;
      steer?: boolean;
      attachments?: Array<{ name: string; mime?: string; contentBase64: string }>;
      focusPath?: string;
      assetRefs?: string[];
    },
    retry?: ChatRetry,
  ) => {
    const body = JSON.stringify({ content, ...opts });
    return deliverChat(
      id,
      body,
      (key) =>
        json(`/api/sessions/${id}/chat`, {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body,
          timeoutMs: CHAT_POST_TIMEOUT_MS,
        }),
      retry,
    );
  },
  abortChat: (id: string) => json(`/api/sessions/${id}/chat/abort`, { method: "POST" }),
  sendQueueNow: (id: string, itemId: string) =>
    json<AgentSession>(`/api/sessions/${id}/queue/${encodeURIComponent(itemId)}/send`, {
      method: "POST",
    }),
  resolveApproval: (
    id: string,
    toolCallId: string,
    decision: "approved" | "denied",
    answer?: string,
    persist?: boolean,
  ) =>
    json<AgentSession>(`/api/sessions/${id}/approvals`, {
      method: "POST",
      body: JSON.stringify({ toolCallId, decision, answer, persist: persist || undefined }),
    }),
  rewind: (id: string, checkpointId?: string) =>
    json<AgentSession>(`/api/sessions/${id}/rewind`, {
      method: "POST",
      body: JSON.stringify(checkpointId ? { checkpointId } : {}),
    }),
  clearChat: (id: string) => json<AgentSession>(`/api/sessions/${id}/clear`, { method: "POST" }),
  checkpointDiff: (id: string, checkpointId: string) =>
    json<{ diff: string }>(
      `/api/sessions/${id}/checkpoints/${encodeURIComponent(checkpointId)}/diff`,
    ),
  takeover: (id: string) => json<AgentSession>(`/api/sessions/${id}/takeover`, { method: "POST" }),
  handback: (id: string) => json<AgentSession>(`/api/sessions/${id}/handback`, { method: "POST" }),
  browserTakeover: (id: string) =>
    json<AgentSession>(`/api/sessions/${id}/browser/takeover`, { method: "POST" }),
  browserHandback: (id: string) =>
    json<AgentSession>(`/api/sessions/${id}/browser/handback`, { method: "POST" }),
  changeQueuedPrompt: (
    id: string,
    item: string,
    action: "edit" | "up" | "down" | "remove",
    text?: string,
    paused?: boolean,
  ) =>
    json<AgentSession>(`/api/sessions/${id}/queue/${encodeURIComponent(item)}/change`, {
      method: "POST",
      body: JSON.stringify({ action, text, paused }),
    }),
  chatOcr: (id: string, image: string) =>
    json<{ text: string }>(`/api/sessions/${id}/ocr`, {
      method: "POST",
      body: JSON.stringify({ image }),
      timeoutMs: 30000,
    }),
  discuss: (
    id: string,
    body: { providerId: string; model: string; prompt: string; remaining?: number },
    signal: AbortSignal,
  ) =>
    json<{ text: string; usd?: number; estimated: boolean }>(`/api/sessions/${id}/discussion`, {
      method: "POST",
      signal,
      timeoutMs: 125000,
      body: JSON.stringify(body),
    }),
  fork: (
    id: string,
    through?: string,
    options?: { isolated: boolean; attachments: boolean; before?: boolean },
  ) =>
    json<AgentSession>(
      `/api/sessions/${id}/fork${through ? "?through=" + encodeURIComponent(through) + (options?.before ? "&before=1" : "") + (options?.isolated ? "&isolated=1" : "") + (options?.attachments ? "&attachments=1" : "") : ""}`,
      { method: "POST" },
    ),
  spawnWorkers: (
    id: string,
    body: { count?: number; prompt?: string; models?: string[]; agents?: WorktreeAgentSpec[] } = {},
  ) =>
    json<AgentSession[]>(`/api/sessions/${id}/workers`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  workerDiffs: (id: string) =>
    json<Array<{ id: string; role: string; branch?: string; diff: string }>>(
      `/api/sessions/${id}/workers/diff`,
    ),
  workerConnection: (id: string) =>
    json<import("@locus/shared").WorkerConnectionStatus>(`/api/sessions/${id}/worker-connection`),
  resumeWorkerCheckpoint: (id: string) =>
    json<AgentSession>(`/api/sessions/${id}/worker-connection/resume`, { method: "POST" }),
  verifyWorkers: (id: string) =>
    json<import("@locus/shared").WorkerVerification[]>(`/api/sessions/${id}/workers/verify`, {
      method: "POST",
    }),
  workerBoard: (id: string) => json<WorkerBoardRow[]>(`/api/sessions/${id}/workers/board`),
  rankWorkers: (id: string) =>
    json<WorkerRanking>(`/api/sessions/${id}/workers/rank`, { method: "POST" }),
  firstRun: () => json<FirstRunReport>("/api/first-run"),
  workerPickSuggestions: (id: string) =>
    json<WorkerPickStat[]>(`/api/sessions/${id}/workers/picks`),
  discardWorker: (id: string) =>
    json<{ ok: true }>(`/api/sessions/${id}/workers/discard`, { method: "POST" }),
  fanout: (body: { create: CreateSessionInput; agents: WorktreeAgentSpec[]; prompt: string }) =>
    json<{ parent: AgentSession; workers: AgentSession[] }>(`/api/sessions/fanout`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  mergeWorker: (id: string, workerId: string, opts: { approveRisk?: boolean } = {}) =>
    json<AgentSession>(`/api/sessions/${id}/workers/merge`, {
      method: "POST",
      body: JSON.stringify({ workerId, ...opts }),
    }),
  undoFile: (id: string) => json<AgentSession>(`/api/sessions/${id}/undo-file`, { method: "POST" }),
  cycleRole: (id: string) => json<AgentSession>(`/api/sessions/${id}/roles`, { method: "POST" }),
  sessionSkills: (id: string) => json<AgentSkill[]>(`/api/sessions/${id}/skills`),
  promote: (
    id: string,
    body: {
      scaffold?:
        "vite-react" | "static" | "next" | "astro" | "canvas-vite" | "three-vite" | "phaser";
    } = {},
  ) =>
    json<{ agent: AgentSession; design: AgentSession }>(`/api/sessions/${id}/promote`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  createDesignVariant: (id: string, name?: string, opts?: { id?: string; keepActive?: boolean }) =>
    json<AgentSession>(`/api/sessions/${id}/design/variants`, {
      method: "POST",
      body: JSON.stringify({ name, id: opts?.id, keepActive: opts?.keepActive }),
    }),
  exploreDesignDirections: (id: string) =>
    json<AgentSession>(`/api/sessions/${id}/design/explore`, { method: "POST" }),
  exportGameZip: (id: string) =>
    json<{ filename: string; zipBase64: string }>(`/api/sessions/${id}/game-export`),
  splitLiveGame: (id: string) =>
    json<AgentSession>(`/api/sessions/${id}/game/split`, { method: "POST" }),
  imageTo3dStatus: () => json<{ configured: boolean }>("/api/image-to-3d"),
  generateModelFromPhoto: (id: string) =>
    json<{ measured: string }>(`/api/sessions/${encodeURIComponent(id)}/image-to-3d`, {
      method: "POST",
    }),
  ingestAssetPack: (
    id: string,
    body: { format: string; mime?: string; filename?: string; contentBase64: string },
  ) => json(`/api/sessions/${id}/asset-pack`, { method: "POST", body: JSON.stringify(body) }),
  linkAssets: (id: string, assetIds: string[]) =>
    json(`/api/sessions/${id}/linked-assets`, {
      method: "POST",
      body: JSON.stringify({ assetIds }),
    }),
  editCanvasText: (id: string, body: { selector: string; text: string }) =>
    json<AgentSession>(`/api/sessions/${id}/design/edit`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  activateDesignVariant: (id: string, variantId: string) =>
    json<AgentSession>(
      `/api/sessions/${id}/design/variants/${encodeURIComponent(variantId)}/activate`,
      {
        method: "POST",
      },
    ),
  renameDesignVariant: (id: string, variantId: string, name: string) =>
    json<AgentSession>(`/api/sessions/${id}/design/variants/${encodeURIComponent(variantId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  deleteDesignVariant: (id: string, variantId: string) =>
    json<AgentSession>(`/api/sessions/${id}/design/variants/${encodeURIComponent(variantId)}`, {
      method: "DELETE",
    }),
  designSystems: () =>
    json<{ systems: DesignSystem[]; builtins: DesignSystem[]; defaultId?: string }>(
      "/api/design-systems",
    ),
  createDesignSystem: (body: Record<string, unknown>) =>
    json<DesignSystem>("/api/design-systems", { method: "POST", body: JSON.stringify(body) }),
  importDesignSystem: async (input: {
    text?: string;
    filename?: string;
    zipBase64?: string;
    file?: File;
  }) => {
    if (input.file) {
      const form = new FormData();
      form.append("file", input.file, input.file.name);
      if (input.filename) form.append("filename", input.filename);
      const res = await apiFetch("/api/design-systems/import", { method: "POST", body: form });
      if (!res.ok) throw new HttpError(await errorMessageFromResponse(res), res.status);
      return (await res.json()) as DesignSystem;
    }
    return json<DesignSystem>("/api/design-systems/import", {
      method: "POST",
      body: JSON.stringify({
        text: input.text,
        filename: input.filename,
        zipBase64: input.zipBase64,
      }),
    });
  },
  patchDesignSystem: (id: string, body: Record<string, unknown>) =>
    json<DesignSystem>(`/api/design-systems/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteDesignSystem: (id: string) =>
    json<{ ok: true; systems: DesignSystem[]; builtins: DesignSystem[]; defaultId?: string }>(
      `/api/design-systems/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  setDefaultDesignSystem: (id: string) =>
    json<{ systems: DesignSystem[]; builtins: DesignSystem[]; defaultId?: string }>(
      `/api/design-systems/${encodeURIComponent(id)}/default`,
      { method: "POST" },
    ),
  assetStyles: () => json<{ styles: AssetStyle[]; defaultId?: string }>("/api/asset-styles"),
  createAssetStyle: (body: Record<string, unknown>) =>
    json<AssetStyle>("/api/asset-styles", { method: "POST", body: JSON.stringify(body) }),
  importAssetStyle: (input: { text?: string; filename?: string }) =>
    json<AssetStyle>("/api/asset-styles/import", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  patchAssetStyle: (id: string, body: Record<string, unknown>) =>
    json<AssetStyle>(`/api/asset-styles/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteAssetStyle: (id: string) =>
    json<{ ok: true; styles: AssetStyle[]; defaultId?: string }>(
      `/api/asset-styles/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  setDefaultAssetStyle: (id: string) =>
    json<{ styles: AssetStyle[]; defaultId?: string }>(
      `/api/asset-styles/${encodeURIComponent(id)}/default`,
      { method: "POST" },
    ),
  saveAssetStyleFromSession: (
    sessionId: string,
    body: { name?: string; summary?: string; guidelines?: string } = {},
  ) =>
    json<AssetStyle>(`/api/sessions/${encodeURIComponent(sessionId)}/asset-style`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  gameStyles: () => json<{ styles: GameStyle[]; defaultId?: string }>("/api/game-styles"),
  createGameStyle: (body: Record<string, unknown>) =>
    json<GameStyle>("/api/game-styles", { method: "POST", body: JSON.stringify(body) }),
  patchGameStyle: (id: string, body: Record<string, unknown>) =>
    json<GameStyle>(`/api/game-styles/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteGameStyle: (id: string) =>
    json<{ ok: true; styles: GameStyle[]; defaultId?: string }>(
      `/api/game-styles/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  setDefaultGameStyle: (id: string) =>
    json<{ styles: GameStyle[]; defaultId?: string }>(
      `/api/game-styles/${encodeURIComponent(id)}/default`,
      { method: "POST" },
    ),
  saveGameStyleFromSession: (
    sessionId: string,
    body: { name?: string; summary?: string; guidelines?: string } = {},
  ) =>
    json<GameStyle>(`/api/sessions/${encodeURIComponent(sessionId)}/game-style`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  playLink: (id: string) => json<GamePlayLink>(`/api/sessions/${id}/play-link`),
  updatePlayLink: (id: string) =>
    json<GamePlayLink>(`/api/sessions/${id}/play-link`, { method: "POST" }),
  stopPlayLink: (id: string) => json(`/api/sessions/${id}/play-link`, { method: "DELETE" }),
  gameFeedback: (id: string) => json<GameFeedback>(`/api/sessions/${id}/game-feedback`),
  markGameFeedback: (id: string, noteId: string, done: boolean) =>
    json<GameFeedback>(`/api/sessions/${id}/game-feedback/${encodeURIComponent(noteId)}`, {
      method: "PATCH",
      body: JSON.stringify({ done }),
    }),
  gameTurnChange: (id: string) =>
    json<{ saved: boolean; paths: string[] }>(`/api/sessions/${id}/game-turn`),
  revertGameTurn: (id: string) =>
    json<{ html: string; paths: string[] }>(`/api/sessions/${id}/game-turn/revert`, {
      method: "POST",
    }),
  setGameCompare: (id: string, versions: { before: GameFiles; after: GameFiles }) =>
    json(`/api/sessions/${id}/game-compare`, { method: "PUT", body: JSON.stringify(versions) }),
  generateGameAsset: (id: string, kind: string) =>
    json<{ game: AgentSession; asset?: AgentSession }>(`/api/sessions/${id}/generate-asset`, {
      method: "POST",
      body: JSON.stringify({ kind }),
    }),
  tailscale: () =>
    json<{
      installed: boolean;
      running: boolean;
      loggedIn: boolean;
      funnelEnabled: boolean;
      funnelUrl?: string;
      playUrl?: string;
      error?: string;
    }>("/api/tailscale"),
  setPlayPublic: (enabled: boolean) =>
    json<{ playUrl?: string; loggedIn: boolean; error?: string }>("/api/tailscale/play", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  setTailscaleFunnel: (enabled: boolean) =>
    json<{
      installed: boolean;
      running: boolean;
      loggedIn: boolean;
      funnelEnabled: boolean;
      funnelUrl?: string;
      error?: string;
      webhookBaseUrl?: string;
    }>("/api/tailscale/funnel", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  phone: () =>
    json<{
      enabled: boolean;
      token?: string;
      listenHost: string;
      port: number;
      urls: Array<{ address: string; http: string; app: string }>;
      fingerprint?: string;
      restartHint?: string;
    }>("/api/phone"),
  setPhone: (enabled: boolean) =>
    json<{
      enabled: boolean;
      token?: string;
      listenHost: string;
      port: number;
      urls: Array<{ address: string; http: string; app: string }>;
      fingerprint?: string;
      restartHint?: string;
    }>("/api/phone", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  rotatePhone: () =>
    json<{
      enabled: boolean;
      token?: string;
      listenHost: string;
      port: number;
      urls: Array<{ address: string; http: string; app: string }>;
      fingerprint?: string;
      restartHint?: string;
    }>("/api/phone/rotate", { method: "POST" }),
  chromeExtension: () =>
    json<{
      enabled: boolean;
      token?: string;
      formattedToken?: string;
      installDir: string;
      connected: boolean;
      tabs: Array<{ targetId: string; url: string; title?: string; active?: boolean }>;
    }>("/api/chrome-extension"),
  setChromeExtension: (enabled: boolean) =>
    json<{
      enabled: boolean;
      token?: string;
      formattedToken?: string;
      installDir: string;
      connected: boolean;
      tabs: Array<{ targetId: string; url: string; title?: string; active?: boolean }>;
    }>("/api/chrome-extension", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  rotateChromeExtension: () =>
    json<{
      enabled: boolean;
      token?: string;
      formattedToken?: string;
      installDir: string;
      connected: boolean;
      tabs: Array<{ targetId: string; url: string; title?: string; active?: boolean }>;
    }>("/api/chrome-extension/rotate", { method: "POST" }),
  images: () => json<GoldenImage[]>("/api/images"),
  deleteImage: (id: string) => json(`/api/images/${id}`, { method: "DELETE" }),
  captureImage: (sessionId: string, name: string) =>
    json<GoldenImage>(`/api/sessions/${sessionId}/images`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  saveEnvironment: (sessionId: string, name: string) =>
    json<{
      image: GoldenImage;
      environment: NamedEnvironment;
      config: LocusConfig;
      repo?: LinkedRepo;
    }>(`/api/sessions/${sessionId}/save-environment`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  fetchCloudImage: (os: GuestOs) =>
    json<{ path: string; url: string; name: string }>("/api/media/fetch", {
      method: "POST",
      body: JSON.stringify({ os }),
    }),
  fetchVirtioIso: () =>
    json<{ path: string; url: string; name: string }>("/api/media/fetch", {
      method: "POST",
      body: JSON.stringify({ media: "virtio" }),
    }),
  providerModels: (id: string, patch: { apiKey?: string; baseUrl?: string } = {}) =>
    json<{ models: string[] }>(`/api/providers/${id}/models`, {
      method: "POST",
      body: JSON.stringify(patch),
    }),
  providerUsage: (opts: { refresh?: boolean; id?: string } = {}) => {
    const qs = new URLSearchParams();
    if (opts.refresh) qs.set("refresh", "1");
    if (opts.id) qs.set("id", opts.id);
    const query = qs.toString();
    return json<{ usage: ProviderUsage[] }>(`/api/providers/usage${query ? `?${query}` : ""}`);
  },
  refreshCursorCli: () =>
    json<{ changed: boolean; models: string[]; config: LocusConfig }>(
      "/api/providers/cursor-cli/refresh",
      { method: "POST" },
    ),
  checkUpdates: (current: string, opts: { refresh?: boolean } = {}) =>
    json<{
      status: "available" | "up-to-date" | "unavailable";
      current: string;
      latest?: string;
      name?: string;
      notes?: string;
      htmlUrl?: string;
      asset?: { name: string; url: string };
      checksums?: { name: string; url: string };
      message?: string;
      checkedAt?: string;
    }>(`/api/updates?current=${encodeURIComponent(current)}${opts.refresh ? "&refresh=1" : ""}`),
  downloadUpdate: (
    asset: { name: string; url: string },
    checksums: { name: string; url: string },
  ) =>
    json<{ path: string; sha256: string; verified: true }>("/api/updates/download", {
      method: "POST",
      body: JSON.stringify({ asset, checksums }),
    }),
  backup: (body: {
    passphrase: string;
    out?: string;
    includeDisks?: boolean;
    appVersion?: string;
  }) =>
    json<{
      path: string;
      sizeBytes: number;
      manifest: { files: number; bytes: number; includeDisks: boolean; skipped: string[] };
    }>("/api/backup", { method: "POST", body: JSON.stringify(body) }),
  inspectBackup: (path: string, passphrase: string) =>
    json<{
      createdAt: string;
      appVersion?: string;
      platform: string;
      dataDir: string;
      files: number;
      bytes: number;
      includeDisks: boolean;
    }>("/api/backup/inspect", { method: "POST", body: JSON.stringify({ path, passphrase }) }),
  restoreStatus: () => json<{ pending: { stagedAt: string; from: string } | null }>("/api/restore"),
  stageRestore: (path: string, passphrase: string) =>
    json<{ files: number; manifest: { createdAt: string }; restartRequired: true }>(
      "/api/restore",
      { method: "POST", body: JSON.stringify({ path, passphrase }) },
    ),
  cancelRestore: () => json<{ ok: true }>("/api/restore", { method: "DELETE" }),
  benchmarkCases: () =>
    json<{
      cases: Array<{
        id: string;
        title: string;
        prompt: string;
        kind?: "toy" | "spec";
        language?: string;
      }>;
      errors?: string[];
    }>("/api/benchmarks/cases"),
  benchmarkHistory: () => json<{ rows: BenchmarkHistoryRow[] }>("/api/benchmarks/history"),
  compareBenchmarks: (a: string, b: string) =>
    json<BenchmarkComparison>(
      `/api/benchmarks/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`,
    ),
  benchmarkRuns: () => json<{ runs: BenchmarkRunView[] }>("/api/benchmarks"),
  benchmarkRun: (id: string) => json<BenchmarkRunView>(`/api/benchmarks/${encodeURIComponent(id)}`),
  startBenchmark: (body: { targets: BenchmarkTarget[]; caseIds?: string[]; repeat?: number }) =>
    json<BenchmarkRunView>("/api/benchmarks", { method: "POST", body: JSON.stringify(body) }),
  cancelBenchmark: (id: string) =>
    json<BenchmarkRunView>(`/api/benchmarks/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  openUpdate: (path: string) =>
    json<{ ok: true }>("/api/updates/open", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  testProvider: (id: string, patch: { apiKey?: string; baseUrl?: string } = {}) =>
    json<{
      ok: boolean;
      models: number;
      version?: string;
      authMode?: string;
      command?: string;
      scope?: "control-plane";
    }>(`/api/providers/${id}/test`, {
      method: "POST",
      body: JSON.stringify(patch),
    }),
  /**
   * Health check plus one real turn per provider (default: every enabled one), with a
   * diagnosis. Turns run three at a time and stop at 2 minutes each.
   */
  selfTestProviders: (input: { ids?: string[]; healthOnly?: boolean } = {}) =>
    json<{ results: ProviderSelfTest[]; platform: string }>("/api/providers/self-test", {
      method: "POST",
      body: JSON.stringify(input),
      timeoutMs: 15 * 60_000,
    }),
  uploadShare: async (file: File, sessionId?: string) => {
    const form = new FormData();
    form.append("file", file);
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    const res = await apiFetch(`/api/share/upload${qs}`, { method: "POST", body: form });
    if (!res.ok) throw new Error(await errorMessageFromResponse(res));
    return (await res.json()) as { path: string; guestPath: string };
  },
  shareFiles: (sessionId?: string) =>
    json<{ files: ShareFile[] }>(
      `/api/share${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`,
    ),
  shareFileUrl: (name: string) => `/api/share/files/${encodeURIComponent(name)}`,
  canvas: (id: string) =>
    json<{ html: string | null; path: string; mtime?: string }>(`/api/sessions/${id}/canvas`),
  agentCanvas: (id: string, canvasId: string) =>
    json<AgentCanvasRef & { html: string }>(
      `/api/sessions/${encodeURIComponent(id)}/agent-canvases/${encodeURIComponent(canvasId)}`,
    ),
  agentTerminals: (id: string) =>
    json<AgentTerminalStatus>(`/api/sessions/${encodeURIComponent(id)}/terminals`),
  closeAgentTerminal: (id: string, terminalId: string) =>
    json<{ ok: boolean; closed: boolean }>(
      `/api/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}`,
      { method: "DELETE" },
    ),
  sessionPreview: (id: string) =>
    json<{ ports: number[]; active?: { port: number; path: string; url: string } }>(
      `/api/sessions/${id}/preview`,
    ),
  sessionIde: (id: string) =>
    json<{ url: string | null }>(`/api/sessions/${encodeURIComponent(id)}/ide`),
  previewHttpUrl: (id: string, port: number, path = "/") =>
    `/api/sessions/${encodeURIComponent(id)}/preview-http/${port}${path.startsWith("/") ? path : `/${path}`}`,
  workspaceTree: (id: string, path = "", depth?: number) => {
    const query = new URLSearchParams();
    if (path) query.set("path", path);
    if (depth != null) query.set("depth", String(depth));
    const qs = query.toString();
    return json<{
      entries: WorkspaceEntry[];
      changes?: WorkspaceFileChange[];
      truncated?: boolean;
    }>(`/api/sessions/${encodeURIComponent(id)}/workspace${qs ? `?${qs}` : ""}`, {
      timeoutMs: WORKSPACE_FILE_TIMEOUT_MS,
    });
  },
  workspaceFile: (id: string, path: string) =>
    json<{ path: string; content: string; mtime: string; baseline?: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/file?path=${encodeURIComponent(path)}`,
      { timeoutMs: WORKSPACE_FILE_TIMEOUT_MS },
    ),
  workspaceRawUrl: (id: string, path: string) =>
    `/api/sessions/${encodeURIComponent(id)}/workspace/raw?path=${encodeURIComponent(path)}`,
  /** Raw bytes of a workspace file (e.g. a sent attachment under .locus-attachments). */
  workspaceRaw: (id: string, path: string) =>
    apiFetch(
      `/api/sessions/${encodeURIComponent(id)}/workspace/raw?path=${encodeURIComponent(path)}`,
    ),
  /** `expected` is the `contentTag` of the text last read. A newer file on disk is a 409. */
  saveWorkspaceFile: (id: string, path: string, content: string, expected?: string) =>
    json<{ path: string; mtime: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/file`,
      {
        method: "PUT",
        body: JSON.stringify({ path, content, expected }),
      },
    ),
  workspaceComplete: (
    id: string,
    input: { path: string; content: string; line: number; character: number },
  ) =>
    json<{ items: WorkspaceCompletionItem[]; source: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/complete`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  /** AI text to insert at `offset`. Empty when the model has nothing to add. */
  workspaceInlineComplete: (
    id: string,
    input: { path: string; content: string; offset: number },
    signal?: AbortSignal,
  ) =>
    json<{ text: string }>(`/api/sessions/${encodeURIComponent(id)}/workspace/inline-complete`, {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
  workspaceInlineEdit: (
    id: string,
    input: {
      path: string;
      content: string;
      instruction: string;
      start: number;
      end: number;
      screenshotBase64?: string;
    },
  ) =>
    json<{ text: string }>(`/api/sessions/${encodeURIComponent(id)}/workspace/inline-edit`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  workspaceSearch: (id: string, query: string, limit?: number) =>
    json<{
      items: WorkspaceIndexHit[];
      fileCount: number;
      builtAt: string;
      truncated?: boolean;
    }>(`/api/sessions/${encodeURIComponent(id)}/workspace/search`, {
      method: "POST",
      body: JSON.stringify({ query, limit }),
    }),
  workspaceGrep: (
    id: string,
    query: string,
    limit?: number,
    opts?: {
      glob?: string;
      exclude?: string;
      regex?: boolean;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      replace?: string;
      /** With `replace`: list what would change and write nothing. */
      preview?: boolean;
    },
  ) =>
    json<{
      items: WorkspaceGrepHit[];
      truncated?: boolean;
      replaced?: number;
      files?: number;
      undoId?: string;
      error?: string;
    }>(`/api/sessions/${encodeURIComponent(id)}/workspace/grep`, {
      method: "POST",
      body: JSON.stringify({ query, limit, ...opts }),
    }),
  workspaceReplaceUndo: (id: string, undoId: string) =>
    json<{ restored: number; skipped: string[] }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/grep/undo`,
      { method: "POST", body: JSON.stringify({ undoId }) },
    ),
  workspaceInspect: (
    id: string,
    input: { path: string; content: string; line: number; character: number },
  ) =>
    json<{
      diagnostics: WorkspaceDiagnostic[];
      hover: WorkspaceHover | null;
      definition: WorkspaceLocation | null;
      signature?: WorkspaceSignatureHelp | null;
      typeDefinition?: WorkspaceLocation | null;
      implementation?: WorkspaceLocation | null;
      highlights?: WorkspaceHighlight[];
      missingServer?: WorkspaceMissingServer;
    }>(`/api/sessions/${encodeURIComponent(id)}/workspace/inspect`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  workspaceSymbols: (id: string, query: string, limit?: number) =>
    json<{ items: WorkspaceIndexHit[] }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/symbols`,
      {
        method: "POST",
        body: JSON.stringify({ query, limit }),
      },
    ),
  workspaceReferences: (
    id: string,
    input: { path: string; content: string; line: number; character: number },
  ) =>
    json<{ items: WorkspaceLocation[] }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/references`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  workspaceFormat: (id: string, input: { path: string; content: string }) =>
    json<{ content: string; source: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/format`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  workspaceOrganize: (id: string, input: { path: string; content: string }) =>
    json<{ content: string; source: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/organize`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  workspaceRename: (
    id: string,
    input: { path: string; content: string; line: number; character: number; newName: string },
  ) =>
    json<{ files: Array<{ path: string; content: string }> }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/rename`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  renameWorkspacePath: (id: string, from: string, to: string) =>
    json<{ from: string; path: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/rename-path`,
      { method: "POST", body: JSON.stringify({ from, to }) },
    ),
  workspaceOutline: (id: string, input: { path: string; content?: string }) =>
    json<{ items: WorkspaceOutlineItem[] }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/outline`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  workspaceGit: (id: string, dest?: string) =>
    json<WorkspaceGitStatus>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git`, { dest }),
    ),
  workspaceGitBranches: (id: string, dest?: string) =>
    json<{ current: string; branches: string[]; remotes?: string[] }>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/branches`, { dest }),
    ),
  workspaceGitCheckout: (id: string, branch: string, create = false, dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/checkout`, {
      method: "POST",
      body: JSON.stringify({ branch, create, ...(dest ? { dest } : {}) }),
    }),
  workspaceGitPull: (id: string, dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/pull`, {
      method: "POST",
      body: dest ? JSON.stringify({ dest }) : undefined,
    }),
  workspaceGitFetch: (id: string, dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/fetch`, {
      method: "POST",
      body: dest ? JSON.stringify({ dest }) : undefined,
    }),
  workspaceGitDiscard: (id: string, paths: string[], dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/discard`, {
      method: "POST",
      body: JSON.stringify({ paths, ...(dest ? { dest } : {}) }),
    }),
  workspaceGitStashList: (id: string, dest?: string) =>
    json<{ items: WorkspaceGitStash[] }>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/stash`, { dest }),
    ),
  workspaceGitStash: (
    id: string,
    action: "push" | "pop" | "apply" | "drop",
    message?: string,
    index?: number,
    dest?: string,
  ) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/stash`, {
      method: "POST",
      body: JSON.stringify({ action, message, index, ...(dest ? { dest } : {}) }),
    }),
  workspaceGitHunks: (id: string, path?: string, dest?: string) =>
    json<{ items: WorkspaceGitHunk[] }>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/hunks`, { path, dest }),
    ),
  workspaceGitHunk: (id: string, patch: string, unstage = false, dest?: string, discard = false) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/hunk`, {
      method: "POST",
      body: JSON.stringify({
        patch,
        unstage,
        ...(discard ? { discard } : {}),
        ...(dest ? { dest } : {}),
      }),
    }),
  workspaceGitRebasePreview: (id: string, dest?: string) =>
    json<WorkspaceGitRebaseStatus>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/rebase`, { dest }),
    ),
  workspaceGitRebase: (
    id: string,
    input: {
      onto?: string;
      todos?: WorkspaceGitRebaseTodo[];
      action?: "continue" | "abort" | "skip";
      dest?: string;
    },
  ) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/rebase`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  workspaceGitPullInfo: (id: string, dest?: string) =>
    json<{
      pull: { number: number; title: string; url: string; headRef: string } | null;
      repoId: string | null;
      branch?: string;
      error?: string;
    }>(withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/pr`, { dest })),
  workspaceFix: (
    id: string,
    input: { path: string; content: string; line: number; character: number },
  ) =>
    json<{
      items: Array<{
        title: string;
        files: Array<{ path: string; content: string }>;
        fixAll?: boolean;
      }>;
    }>(`/api/sessions/${encodeURIComponent(id)}/workspace/fix`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  workspaceProblems: (id: string, files: Array<{ path: string; content: string }>) =>
    json<{ diagnostics: WorkspaceDiagnostic[] }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/problems`,
      { method: "POST", body: JSON.stringify({ files }) },
    ),
  workspaceDebug: (id: string) =>
    json<WorkspaceDebugState>(`/api/sessions/${encodeURIComponent(id)}/workspace/debug`),
  workspaceDebugBreakpoints: (
    id: string,
    input: { path?: string; line?: number; breakpoints?: Array<{ path: string; line: number }> },
  ) =>
    json<WorkspaceDebugState>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/debug/breakpoints`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  workspaceDebugStart: (id: string, program: string) =>
    json<WorkspaceDebugState>(`/api/sessions/${encodeURIComponent(id)}/workspace/debug/start`, {
      method: "POST",
      body: JSON.stringify({ program }),
    }),
  workspaceDebugCommand: (
    id: string,
    action: "continue" | "stepOver" | "stepInto" | "stepOut" | "stop",
  ) =>
    json<WorkspaceDebugState>(`/api/sessions/${encodeURIComponent(id)}/workspace/debug/command`, {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
  workspaceDebugVariables: (id: string, ref: string) =>
    json<{ variables: WorkspaceDebugVariable[] }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/debug/variables`,
      { method: "POST", body: JSON.stringify({ ref }) },
    ),
  workspaceDebugEvaluate: (id: string, expression: string) =>
    json<{ value: string; ref?: string; error?: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/debug/evaluate`,
      { method: "POST", body: JSON.stringify({ expression }) },
    ),
  workspaceDebugStop: (id: string) =>
    json<WorkspaceDebugState>(`/api/sessions/${encodeURIComponent(id)}/workspace/debug/stop`, {
      method: "POST",
    }),
  workspaceIndent: (id: string, path: string) =>
    json<{ indent?: string | null; tabSize?: number } | null>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/indent?path=${encodeURIComponent(path)}`,
    ),
  workspaceGitStage: (id: string, paths: string[], unstage = false, dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/stage`, {
      method: "POST",
      body: JSON.stringify({ paths, unstage, ...(dest ? { dest } : {}) }),
    }),
  workspaceGitCommit: (id: string, message: string, dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/commit`, {
      method: "POST",
      body: JSON.stringify({ message, ...(dest ? { dest } : {}) }),
    }),
  workspaceBlame: (id: string, path: string, line: number, dest?: string) =>
    json<WorkspaceBlameLine | null>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/blame`, {
        path,
        line,
        dest,
      }),
    ),
  workspaceBlameFile: (id: string, path: string, dest?: string) =>
    json<{ items: WorkspaceBlameLine[] }>(
      withQuery(`/api/sessions/${encodeURIComponent(id)}/workspace/git/blame-file`, {
        path,
        dest,
      }),
    ),
  workspaceGitMerge: (
    id: string,
    input: { branch?: string; action?: "continue" | "abort"; dest?: string },
  ) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/merge`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  workspaceGitConflict: (id: string, path: string, side: "ours" | "theirs", dest?: string) =>
    json<WorkspaceGitStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/git/conflict`, {
      method: "POST",
      body: JSON.stringify({ path, side, ...(dest ? { dest } : {}) }),
    }),
  promoteIdeToDocker: (id: string, runtime: "docker" | "host" = "docker") =>
    json<AgentSession>(`/api/sessions/${encodeURIComponent(id)}/promote-docker`, {
      method: "POST",
      body: JSON.stringify({ runtime }),
    }),
  workspaceIndexStatus: (id: string) =>
    json<WorkspaceIndexStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/index`),
  workspaceIndex: (id: string, force = false) =>
    json<WorkspaceIndexStatus>(`/api/sessions/${encodeURIComponent(id)}/workspace/index`, {
      method: "POST",
      body: JSON.stringify({ force }),
    }),
  mkdirWorkspace: (id: string, path: string) =>
    json<{ path: string }>(`/api/sessions/${encodeURIComponent(id)}/workspace/mkdir`, {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  revealWorkspace: (id: string, path: string) =>
    json<{ path: string }>(`/api/sessions/${encodeURIComponent(id)}/workspace/reveal`, {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  deleteWorkspaceFile: (id: string, path: string) =>
    json<{ path: string }>(
      `/api/sessions/${encodeURIComponent(id)}/workspace/file?path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    ),
  designComment: (
    id: string,
    comment: { selector: string; text?: string; viewport: "desktop" | "tablet" | "phone" },
  ) =>
    json<AgentSession>(`/api/sessions/${id}/design-comment`, {
      method: "POST",
      body: JSON.stringify(comment),
    }),
  /** Several elements at once (shift-click on the canvas); one pin each, one chat message. */
  designCommentGroup: (
    id: string,
    comment: { selectors: string[]; texts?: string[]; viewport: "desktop" | "tablet" | "phone" },
  ) =>
    json<AgentSession>(`/api/sessions/${id}/design-comment`, {
      method: "POST",
      body: JSON.stringify(comment),
    }),
  setDesignPinStatus: (id: string, pinId: string, status: "open" | "resolved") =>
    json<AgentSession>(`/api/sessions/${id}/design/pins/${encodeURIComponent(pinId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  /** Pass "resolved" as pinId to clear every resolved pin. */
  deleteDesignPin: (id: string, pinId: string) =>
    json<AgentSession>(`/api/sessions/${id}/design/pins/${encodeURIComponent(pinId)}`, {
      method: "DELETE",
    }),
  designHistory: (id: string) => json<DesignHistory>(`/api/sessions/${id}/design/history`),
  saveDesignHistory: (id: string, history: DesignHistory) =>
    json<{ at: number; steps: number }>(`/api/sessions/${id}/design/history`, {
      method: "PUT",
      body: JSON.stringify(history),
    }),
  designStudio: (id: string) =>
    json<{ workspace: StudioWorkspace | null }>(`/api/sessions/${id}/design/studio`),
  saveDesignStudio: (id: string, workspace: StudioWorkspace) =>
    json<{ revision: string }>(`/api/sessions/${id}/design/studio`, {
      method: "PUT",
      body: JSON.stringify(workspace),
    }),
  studioComponents: () => json<{ components: StudioComponent[] }>("/api/design-components"),
  addStudioComponent: (item: StudioSnapshot) =>
    json<{ components: StudioComponent[] }>("/api/design-components", {
      method: "POST",
      body: JSON.stringify(item),
    }),
  deleteStudioComponent: (id: string) =>
    json<{ components: StudioComponent[] }>(`/api/design-components/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  applyCanvasStyle: (id: string, body: { selector: string; styles: Record<string, string> }) =>
    json<AgentSession>(`/api/sessions/${id}/design/style`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  setCanvasToken: (id: string, body: { name: string; value: string }) =>
    json<AgentSession>(`/api/sessions/${id}/design/token`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  startVm: (id: string) => json<VmInstance>(`/api/sessions/${id}/vm/start`, { method: "POST" }),
  stopVm: (id: string) => json(`/api/sessions/${id}/vm/stop`, { method: "POST" }),
  pauseVm: (id: string) => json<VmInstance>(`/api/sessions/${id}/vm/pause`, { method: "POST" }),
  resumeVm: (id: string) => json<VmInstance>(`/api/sessions/${id}/vm/resume`, { method: "POST" }),
  vmLogs: (id: string) => json<{ text: string }>(`/api/sessions/${id}/vm/logs`),
  debugLogs: () => json<{ sources: DebugLogSource[] }>("/api/debug/logs"),
  debugLog: (kind: DebugLogKind, key: string) =>
    json<DebugLogDetail>(`/api/debug/logs/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`),
  saveTraceEval: (kind: DebugLogKind, key: string) =>
    json<{ path: string; fixture: TraceEvalCase }>(
      `/api/debug/logs/${encodeURIComponent(kind)}/${encodeURIComponent(key)}/eval`,
      { method: "POST" },
    ),
  vms: () => json<VmInstance[]>("/api/vms"),
  dockerStatus: () => json<DockerDaemonStatus>("/api/docker/status"),
  dockerContainers: () =>
    json<{ kind: "mock" | "docker"; containers: DockerContainer[] }>("/api/docker/containers"),
  dockerContainer: (id: string) =>
    json<DockerContainer>(`/api/docker/containers/${encodeURIComponent(id)}`),
  dockerContainerAction: (id: string, action: "start" | "stop" | "restart") =>
    json<DockerContainer>(`/api/docker/containers/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
    }),
  dockerContainersStop: (ids: string[]) =>
    json<DockerBulkStopResult>("/api/docker/containers/stop", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  dockerContainerLogs: (id: string, tail?: number) =>
    json<{ text: string }>(
      `/api/docker/containers/${encodeURIComponent(id)}/logs${tail ? `?tail=${tail}` : ""}`,
    ),
  dockerContainerStats: (id: string) =>
    json<DockerContainerStats>(`/api/docker/containers/${encodeURIComponent(id)}/stats`),
  dockerSwarm: () => json<DockerSwarmSnapshot & { kind: "mock" | "docker" }>("/api/docker/swarm"),
  dockerSwarmService: (id: string) =>
    json<DockerSwarmServiceDetail>(`/api/docker/swarm/services/${encodeURIComponent(id)}`),
  dockerSwarmLogs: (id: string, tail?: number) =>
    json<{ text: string }>(
      `/api/docker/swarm/services/${encodeURIComponent(id)}/logs${tail ? `?tail=${tail}` : ""}`,
    ),
  dockerSwarmScale: (id: string, replicas: number) =>
    json<DockerSwarmService>(`/api/docker/swarm/services/${encodeURIComponent(id)}/scale`, {
      method: "POST",
      body: JSON.stringify({ replicas }),
    }),
  tools: (os: GuestOs) => json<ToolSpec[]>(`/api/tools/${os}`),
  execTool: (id: string, name: string, args: Record<string, unknown> = {}) =>
    json<{ ok: boolean; output: string; screenshotBase64?: string; recordingName?: string }>(
      `/api/sessions/${id}/tools`,
      {
        method: "POST",
        body: JSON.stringify({ name, args }),
      },
    ),
  automations: () => json<Automation[]>("/api/automations"),
  automation: (id: string) => json<Automation>(`/api/automations/${id}`),
  createAutomation: (input: CreateAutomationInput) =>
    json<Automation>("/api/automations", { method: "POST", body: JSON.stringify(input) }),
  patchAutomation: (id: string, input: PatchAutomationInput) =>
    json<Automation>(`/api/automations/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteAutomation: (id: string) => json(`/api/automations/${id}`, { method: "DELETE" }),
  boards: () => json<BoardSummary[]>("/api/boards"),
  board: (id: string) => json<BoardDocument>(`/api/boards/${id}`),
  createBoard: (
    input: {
      title?: string;
      starter?: BoardStarter;
      prompt?: string;
      objects?: BoardDocument["objects"];
    } = {},
  ) => json<BoardDocument>("/api/boards", { method: "POST", body: JSON.stringify(input) }),
  patchBoard: (
    id: string,
    input: Partial<BoardDocument> & {
      title?: string;
      archived?: boolean;
      changes?: BoardChanges;
    },
  ) => json<BoardDocument>(`/api/boards/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteBoard: (id: string) => json(`/api/boards/${id}`, { method: "DELETE" }),
  projects: () => json<ProjectSummary[]>("/api/projects"),
  project: (id: string) => json<ProjectDocument>(`/api/projects/${id}`),
  projectOfflinePreflight: (id: string, profile: import("@locus/shared").ProjectOfflineProfile) =>
    json<import("@locus/shared").ProjectOfflinePreflight>(`/api/projects/${id}/offline-preflight`, {
      method: "POST",
      body: JSON.stringify({ profile }),
    }),
  createProject: (input: CreateProjectInput = {}) =>
    json<ProjectDocument>("/api/projects", { method: "POST", body: JSON.stringify(input) }),
  patchProject: (id: string, input: PatchProjectInput) =>
    json<ProjectDocument>(`/api/projects/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteProject: (id: string) => json(`/api/projects/${id}`, { method: "DELETE" }),
  duplicateProject: (id: string) =>
    json<ProjectDocument>(`/api/projects/${id}/duplicate`, { method: "POST" }),
  addProjectMember: (id: string, sessionId: string) =>
    json<{ project: ProjectDocument; session: AgentSession }>(`/api/projects/${id}/members`, {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),
  projectChat: (id: string, prompt?: string) =>
    json<{ project: ProjectDocument; sessionId: string }>(`/api/projects/${id}/chat`, {
      method: "POST",
      body: JSON.stringify({ prompt }),
    }),
  projectContext: (id: string) => json<ProjectContextEntry[]>(`/api/projects/${id}/context`),
  projectContextRead: (id: string, path: string) =>
    json<{ path: string; content: string }>(
      `/api/projects/${id}/context/file?path=${encodeURIComponent(path)}`,
    ),
  projectContextWrite: (id: string, path: string, content: string) =>
    json<{ path: string }>(`/api/projects/${id}/context/file`, {
      method: "PUT",
      body: JSON.stringify({ path, content }),
    }),
  projectMissionControl: (id: string) =>
    json<{
      project: ProjectDocument;
      members: Array<{
        id: string;
        name: string;
        role?: string;
        capabilities: string[];
        status: string;
        needsHuman?: string;
        pull?: AgentSession["pull"];
        computer: {
          runtime?: AgentSession["runtime"];
          vmId?: string;
          status: string;
          control?: AgentSession["control"];
        };
        artifacts: number;
        column: string;
      }>;
      needsYou: ProjectDocument["needsYou"];
      handoffs: SwarmTeamHandoff[];
      health: "healthy" | "attention" | "paused";
      routines: AgentSession["subscriptions"];
      context: ProjectContextEntry[];
      audit: ProjectDocument["audit"];
      spendUsd: number;
    }>(`/api/projects/${id}/mission-control`),
  projectNeedAction: (id: string, needId: string, action: SwarmNeedAction, response?: string) =>
    json<ProjectDocument>(`/api/projects/${id}/needs/${needId}/action`, {
      method: "POST",
      body: JSON.stringify({ action, response }),
    }),
  projectHandoffs: (id: string) => json<SwarmTeamHandoff[]>(`/api/projects/${id}/handoffs`),
  createProjectHandoff: (
    id: string,
    input: { targetTeamId: string; targetMemberId?: string; task: string },
  ) =>
    json<SwarmTeamHandoff>(`/api/projects/${id}/handoffs`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  projectHandoffAction: (
    id: string,
    handoffId: string,
    action: SwarmTeamHandoffAction,
    response?: string,
  ) =>
    json<SwarmTeamHandoff>(`/api/projects/${id}/handoffs/${handoffId}/action`, {
      method: "POST",
      body: JSON.stringify({ action, response }),
    }),
  brain: () => json<BrainDocument>("/api/brain"),
  brainStatus: () => json<BrainSummary>("/api/brain/status"),
  brainBuild: (input: { path?: string; repo?: string } = {}) =>
    json<BrainDocument & { output?: string }>("/api/brain/build", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  brainRemember: (text: string, repo?: string) =>
    json<BrainDocument & { output?: string }>("/api/brain/remember", {
      method: "POST",
      body: JSON.stringify({ text, ...(repo ? { repo } : {}) }),
    }),
  brainBrief: (input: {
    issue: string;
    target?: "jira" | "linear";
    title?: string;
    summary?: string;
    body?: string;
    post?: boolean;
  }) =>
    json<{
      ok: true;
      issue: string;
      target: "jira" | "linear";
      title?: string;
      body: string;
      output?: string;
    }>("/api/brain/brief", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  brainRepos: () => json<{ repos: BrainRepoFreshness[] }>("/api/brain/repos"),
  brainRemoveRepo: (key: string) =>
    json<BrainDocument & { output?: string }>("/api/brain/repos/remove", {
      method: "POST",
      body: JSON.stringify({ key }),
    }),
  brainMemory: (id: string, action: BrainMemoryAction, edit: BrainMemoryEdit = {}) =>
    json<BrainDocument & { output?: string }>("/api/brain/memory", {
      method: "POST",
      body: JSON.stringify({ id, action, ...edit }),
    }),
  brainNode: (id: string, wrong: boolean) =>
    json<BrainDocument & { output?: string }>("/api/brain/node", {
      method: "POST",
      body: JSON.stringify({ id, wrong }),
    }),
  brainExport: () =>
    json<BrainDocument & { path?: string }>("/api/brain/export", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  brainIngest: (paused: boolean) =>
    json<BrainDocument & { brain?: LocusConfig["brain"] }>("/api/brain/ingest", {
      method: "POST",
      body: JSON.stringify({ paused }),
    }),
  brainCorrect: (input: {
    nodeId?: string;
    memoryId?: string;
    reason?: string;
    claim?: string;
    id?: string;
    action?: "accepted" | "dismissed";
  }) =>
    json<BrainDocument & { output?: string }>("/api/brain/correct", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  brainCorpus: () =>
    json<BrainDocument & { output?: string; added?: number }>("/api/brain/corpus", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  duplicateBoard: (id: string) =>
    json<BoardDocument>(`/api/boards/${id}/duplicate`, { method: "POST" }),
  upsertBoardObjects: (id: string, objects: BoardDocument["objects"]) =>
    json<BoardDocument>(`/api/boards/${id}/objects`, {
      method: "POST",
      body: JSON.stringify({ objects }),
    }),
  addBoardComment: (id: string, objectId: string, body: string) =>
    json<BoardDocument>(`/api/boards/${id}/comments`, {
      method: "POST",
      body: JSON.stringify({ objectId, body }),
    }),
  resolveBoardComment: (id: string, commentId: string, resolved = true) =>
    json<BoardDocument>(`/api/boards/${id}/comments/${commentId}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolved }),
    }),
  boardChat: (id: string, prompt?: string) =>
    json<{ board: BoardDocument; sessionId: string }>(`/api/boards/${id}/chat`, {
      method: "POST",
      body: JSON.stringify({ prompt }),
    }),
  runBoard: (
    id: string,
    input: {
      frameId?: string;
      objectIds?: string[];
      target: BoardRunTarget;
      repoId?: string;
      note?: string;
    },
  ) =>
    json<{ board: BoardDocument; sessionId: string }>(`/api/boards/${id}/run-frame`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  pinBoardPlan: (id: string, frameId: string, sessionId: string) =>
    json<BoardDocument>(`/api/boards/${id}/pin-plan`, {
      method: "POST",
      body: JSON.stringify({ frameId, sessionId }),
    }),
  exportBoard: (id: string) => json<BoardDocument>(`/api/boards/${id}/export`),
  uploadBoardAsset: async (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await apiFetch(`/api/boards/${encodeURIComponent(id)}/assets`, {
      method: "POST",
      body: form,
    });
    if (!res.ok) throw new HttpError(await errorMessageFromResponse(res), res.status);
    return (await res.json()) as { assetId: string; mime: string };
  },
  previewAutomationTrigger: (input: {
    job: CreateAutomationInput;
    jobId?: string;
    runId?: string;
    raw?: string;
    headerEvent?: string;
  }) =>
    json<import("@locus/shared").AutomationTriggerPreview>("/api/automations/preview-trigger", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  automationRuns: (id?: string, opts?: { limit?: number; offset?: number }) => {
    const base = id ? `/api/automations/${id}/runs` : "/api/automation-runs";
    const params = new URLSearchParams();
    if (typeof opts?.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0) {
      params.set("limit", String(Math.floor(opts.limit)));
    }
    if (typeof opts?.offset === "number" && Number.isFinite(opts.offset) && opts.offset > 0) {
      params.set("offset", String(Math.floor(opts.offset)));
    }
    const query = params.toString();
    return json<AutomationRun[]>(query ? `${base}?${query}` : base);
  },
  runAutomation: (id: string, body?: { runId?: string }) =>
    json<AutomationRun>(`/api/automations/${id}/run`, {
      method: "POST",
      ...(body?.runId ? { body: JSON.stringify({ runId: body.runId }) } : {}),
    }),
  stopAutomation: (id: string) =>
    json<{ ok: true; run?: AutomationRun }>(`/api/automations/${id}/stop`, { method: "POST" }),
  cloneAutomation: (id: string) =>
    json<Automation>(`/api/automations/${id}/clone`, { method: "POST" }),
  testAutomationWebhook: (id: string) =>
    json<AutomationRun>(`/api/automations/${id}/test-webhook`, { method: "POST" }),
  repos: () => json<LinkedRepo[]>("/api/repos"),
  linkRepo: (input: CreateLinkedRepoInput) =>
    json<LinkedRepo>("/api/repos", { method: "POST", body: JSON.stringify(input) }),
  importRepos: () =>
    json<{ accounts: ForgeImportAccount[] }>("/api/repos/import", { method: "POST" }),
  repo: (id: string) => json<LinkedRepo>(`/api/repos/${id}`),
  repoBranches: (id: string) => json<RepoBranchList>(`/api/repos/${id}/branches`),
  repoAbout: (id: string) => json<RepoAbout>(`/api/repos/${id}/about`),
  repoTree: (id: string, ref?: string, opts?: { fresh?: boolean }) =>
    json<RepoTree>(
      `/api/repos/${id}/tree${queryString({ ref, fresh: opts?.fresh ? "1" : undefined })}`,
    ),
  repoFile: (id: string, path: string, ref?: string) =>
    json<RepoFileText>(`/api/repos/${id}/file${queryString({ path, ref })}`),
  repoCommits: (id: string, input: { ref?: string; path?: string; max?: number } = {}) =>
    json<PullCommit[]>(
      `/api/repos/${id}/commits${queryString({
        ref: input.ref,
        path: input.path,
        max: input.max ? String(input.max) : undefined,
      })}`,
    ),
  patchRepo: (id: string, input: PatchLinkedRepoInput) =>
    json<LinkedRepo>(`/api/repos/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteRepo: async (id: string) => {
    const result = await json(`/api/repos/${id}`, { method: "DELETE" });
    clearPullCaches(id);
    clearIssueCaches(id);
    return result;
  },
  refreshRepo: async (id: string) => {
    invalidatePullLists(id);
    invalidateIssueLists(id);
    return json<LinkedRepo>(`/api/repos/${id}/refresh`, { method: "POST" });
  },
  repoPulls: (id: string, state: PullListState = "open", opts?: { fresh?: boolean }) =>
    repoPullsCached(id, state, opts),
  repoPull: (id: string, number: number, opts?: { fresh?: boolean }) =>
    repoPullCached(id, number, opts),
  repoIssues: (id: string, state: IssueListState = "open", opts?: { fresh?: boolean }) =>
    repoIssuesCached(id, state, opts),
  repoIssue: (id: string, number: number, opts?: { fresh?: boolean }) =>
    repoIssueCached(id, number, opts),
  commentIssue: async (id: string, number: number, input: { body: string }) =>
    rememberMutatedIssue(
      id,
      number,
      await json<IssueDetail>(`/api/repos/${id}/issues/${number}/comments`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    ),
  createIssue: async (id: string, input: CreateIssueInput) => {
    const issue = await json<IssueDetail>(`/api/repos/${id}/issues`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    return rememberMutatedIssue(id, issue.number, issue);
  },
  setIssueState: async (id: string, number: number, state: "open" | "closed") =>
    rememberMutatedIssue(
      id,
      number,
      await json<IssueDetail>(`/api/repos/${id}/issues/${number}`, {
        method: "PATCH",
        body: JSON.stringify({ state }),
      }),
    ),
  startIssueSession: (id: string, number: number, input: { runtime?: "docker" | "host" } = {}) =>
    json<AgentSession>(`/api/repos/${id}/issues/${number}/fix`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  pullCi: (id: string, number: number) =>
    json<CiFailureReport>(`/api/repos/${id}/pulls/${number}/ci`),
  updatePull: async (id: string, number: number, input: PatchPullInput) =>
    rememberMutatedPull(
      id,
      number,
      await json<PullRequestDetail>(`/api/repos/${id}/pulls/${number}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    ),
  commentPull: async (
    id: string,
    number: number,
    input: {
      body: string;
      path?: string;
      line?: number;
      side?: "LEFT" | "RIGHT";
      /** Reply in this thread. */
      threadId?: string;
    },
  ) =>
    rememberMutatedPull(
      id,
      number,
      await json<PullRequestDetail>(`/api/repos/${id}/pulls/${number}/comments`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    ),
  reviewPull: async (
    id: string,
    number: number,
    input: {
      body?: string;
      event?: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
      comments?: PullReviewCommentInput[];
      commitId?: string;
    },
  ) =>
    rememberMutatedPull(
      id,
      number,
      await json<PullRequestDetail>(`/api/repos/${id}/pulls/${number}/reviews`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    ),
  mergePull: async (
    id: string,
    number: number,
    opts: { approveRisk?: boolean; method?: PullMergeMethod } = {},
  ) =>
    rememberMutatedPull(
      id,
      number,
      await json<PullRequestDetail>(`/api/repos/${id}/pulls/${number}/merge`, {
        method: "POST",
        body: JSON.stringify(opts),
      }),
    ),
  setPullFileViewed: async (id: string, number: number, path: string, viewed: boolean) =>
    rememberMutatedPull(
      id,
      number,
      await json<PullRequestDetail>(`/api/repos/${id}/pulls/${number}/files/viewed`, {
        method: "PUT",
        body: JSON.stringify({ path, viewed }),
      }),
    ),
  repoPullLoadPath: (id: string, number: number) =>
    json<LoadPathReview>(`/api/repos/${id}/pulls/${number}/loadpath`),
  patchPullLoadPath: (id: string, number: number, input: { notes: string }) =>
    json<LoadPathReview>(`/api/repos/${id}/pulls/${number}/loadpath`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  repoPullChangeStack: (
    id: string,
    number: number,
    opts: { fresh?: boolean; sha?: string } = {},
  ) => {
    const params = new URLSearchParams();
    if (opts.fresh) params.set("fresh", "1");
    if (opts.sha) params.set("sha", opts.sha);
    const query = params.toString();
    return json<ChangeStack>(
      `/api/repos/${id}/pulls/${number}/changestack${query ? `?${query}` : ""}`,
    );
  },
  listPullChangeStackRevisions: (id: string, number: number) =>
    json<{ revisions: ChangeStackRevision[] }>(
      `/api/repos/${id}/pulls/${number}/changestack/revisions`,
    ),
  refreshPullChangeStack: (id: string, number: number) =>
    json<ChangeStack>(`/api/repos/${id}/pulls/${number}/changestack`, { method: "POST" }),
  summarizePullChangeStack: (id: string, number: number) =>
    json<ChangeStack>(`/api/repos/${id}/pulls/${number}/changestack`, {
      method: "POST",
      body: JSON.stringify({ fresh: false }),
    }),
  startRepoAgent: (id: string, input: Partial<CreateSessionInput> & { reuse?: boolean } = {}) =>
    json<AgentSession>(`/api/repos/${id}/agents`, { method: "POST", body: JSON.stringify(input) }),
  startSetupSession: (id: string) =>
    json<AgentSession>(`/api/repos/${id}/setup-environment`, { method: "POST" }),
  startGardenSession: (
    id: string,
    input: { number?: number; focus?: string; runtime?: "docker" | "host"; hostDir?: string } = {},
  ) =>
    json<AgentSession>(`/api/repos/${id}/garden`, { method: "POST", body: JSON.stringify(input) }),
  repoArchitecture: (id: string) => json<ArchitectureAnalysis>(`/api/repos/${id}/architecture`),
  suggestArchitecture: (id: string, input: { scope: ArchScope; target?: string }) =>
    json<AgentSession>(`/api/repos/${id}/architecture/suggest`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  startReviewSession: (id: string, number: number) =>
    json<AgentSession>(`/api/repos/${id}/pulls/${number}/review-session`, { method: "POST" }),
  startFixSession: (id: string, number: number) =>
    json<AgentSession>(`/api/repos/${id}/pulls/${number}/fix-session`, { method: "POST" }),
  slackStatus: () => json<SlackStatus>("/api/slack/status"),
  slackConversations: (refresh = false) =>
    json<SlackConversation[]>(`/api/slack/conversations${refresh ? "?refresh=1" : ""}`),
  slackStar: (id: string, starred: boolean) =>
    json<SlackConversation[]>(`/api/slack/conversations/${encodeURIComponent(id)}/star`, {
      method: "POST",
      body: JSON.stringify({ starred }),
    }),
  slackUsers: (refresh = false) =>
    json<SlackMember[]>(`/api/slack/users${refresh ? "?refresh=1" : ""}`),
  slackEmoji: (refresh = false) =>
    json<Record<string, string>>(`/api/slack/emoji${refresh ? "?refresh=1" : ""}`),
  slackUnwatch: () => json<{ ok: true }>("/api/slack/unwatch", { method: "POST" }),
  slackHistory: (id: string, opts: { oldest?: string; latest?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.oldest) params.set("oldest", opts.oldest);
    if (opts.latest) params.set("latest", opts.latest);
    const qs = params.toString();
    return json<SlackMessage[]>(
      `/api/slack/conversations/${encodeURIComponent(id)}/history${qs ? `?${qs}` : ""}`,
    );
  },
  slackReplies: (id: string, ts: string) =>
    json<SlackMessage[]>(
      `/api/slack/conversations/${encodeURIComponent(id)}/replies?ts=${encodeURIComponent(ts)}`,
    ),
  slackPost: (
    id: string,
    text: string,
    threadTs?: string,
    gif?: { url: string; title?: string },
    as?: SlackPostAs,
    replyBroadcast?: boolean,
  ) =>
    json<SlackMessage>(`/api/slack/conversations/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, threadTs, gif, as, replyBroadcast }),
    }),
  slackUpdate: (id: string, ts: string, text: string, as?: SlackPostAs) =>
    json<SlackMessage>(`/api/slack/conversations/${encodeURIComponent(id)}/messages`, {
      method: "PATCH",
      body: JSON.stringify({ ts, text, as }),
    }),
  slackDelete: (id: string, ts: string, as?: SlackPostAs) =>
    json<SlackMessage>(
      `/api/slack/conversations/${encodeURIComponent(id)}/messages?ts=${encodeURIComponent(ts)}${as === "bot" ? "&as=bot" : ""}`,
      { method: "DELETE" },
    ),
  slackMarkRead: (id: string, ts?: string) =>
    json<SlackConversation[]>(`/api/slack/conversations/${encodeURIComponent(id)}/read`, {
      method: "POST",
      body: JSON.stringify({ ts }),
    }),
  slackUpload: async (
    id: string,
    file: File,
    opts: { comment?: string; threadTs?: string; as?: SlackPostAs } = {},
  ) => {
    const form = new FormData();
    form.append("file", file, file.name);
    if (opts.comment) form.append("comment", opts.comment);
    if (opts.threadTs) form.append("threadTs", opts.threadTs);
    if (opts.as) form.append("as", opts.as);
    const res = await apiFetch(`/api/slack/conversations/${encodeURIComponent(id)}/files`, {
      method: "POST",
      body: form,
    });
    if (!res.ok) throw new HttpError(await errorMessageFromResponse(res), res.status);
    return (await res.json()) as SlackMessage;
  },
  slackReact: (
    id: string,
    ts: string,
    name: string,
    opts: { remove?: boolean; threadTs?: string } = {},
  ) =>
    json<SlackMessage>(`/api/slack/conversations/${encodeURIComponent(id)}/reactions`, {
      method: "POST",
      body: JSON.stringify({ ts, name, remove: opts.remove, threadTs: opts.threadTs }),
    }),
  slackGiphy: (query = "") =>
    json<SlackGifSearch>(
      `/api/slack/giphy${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`,
    ),
  slackRun: (input: SlackRunInput) =>
    json<{ sessionId: string; created: boolean }>("/api/slack/run", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  slackSearch: (query: string) =>
    json<SlackSearchHit[]>(`/api/slack/search?q=${encodeURIComponent(query.trim())}`),
  slackActivity: () => json<SlackActivityItem[]>("/api/slack/activity"),
  /**
   * Recent runs with 👍 / 👎 on their final Slack message, vote totals per reviewer, reviews
   * queued or running now, and the review chats still watched.
   */
  slackReviewerRuns: () => json<SlackReviewRunsResponse>("/api/slack/reviewers/runs"),
  slackReviewerRun: (id: string) =>
    json<{ ok: true }>(`/api/slack/reviewers/${encodeURIComponent(id)}/run`, { method: "POST" }),
  /**
   * Review one PR now with a saved reviewer. `threadTs` posts progress into that Slack thread.
   * `dryRun` posts nothing anywhere and returns the findings. `fullRereview` reviews the full PR
   * diff in a live run, even if the head was already reviewed.
   */
  slackReviewerReview: (
    id: string,
    url: string,
    threadTs?: string,
    opts: { dryRun?: boolean; fullRereview?: boolean } = {},
  ) =>
    json<SlackReviewRun>(`/api/slack/reviewers/${encodeURIComponent(id)}/review`, {
      method: "POST",
      body: JSON.stringify({
        url,
        ...(threadTs ? { threadTs } : {}),
        ...(opts.dryRun ? { dryRun: true } : {}),
        ...(opts.fullRereview ? { fullRereview: true } : {}),
      }),
    }),
  /** Live logs: the reviewers' Slack and forge calls with `seq` above `after`, oldest first. */
  slackReviewerLogs: (after = 0) =>
    json<SlackReviewerApiLogResponse>(
      `/api/slack/reviewers/logs${after ? `?after=${encodeURIComponent(String(after))}` : ""}`,
    ),
  /** One run's trace: prompt, reasoning, tool calls with output, and reply. `live` while running. */
  slackReviewerTrace: (traceId: string) =>
    json<SlackReviewTrace>(`/api/slack/reviewers/traces/${encodeURIComponent(traceId)}`),
  /** Review conversations, newest first: a PR's reviews and questions in one Slack thread. */
  slackReviewConversations: (opts: { limit: number; q?: string; reviewer?: string }) => {
    const params = new URLSearchParams({ limit: String(opts.limit) });
    if (opts.q) params.set("q", opts.q);
    if (opts.reviewer) params.set("reviewer", opts.reviewer);
    return json<SlackReviewConversationList>(`/api/slack/reviewers/conversations?${params}`);
  },
  slackReviewConversation: (id: string) =>
    json<SlackReviewConversation>(`/api/slack/reviewers/conversations/${encodeURIComponent(id)}`),
  /** Ask a reviewer about its review. The answer is posted in the Slack thread too. */
  slackReviewAsk: (id: string, text: string) =>
    json<{ ok: true }>(`/api/slack/reviewers/conversations/${encodeURIComponent(id)}/ask`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  /** A reviewer's accuracy over the last `days` days (1–90). */
  slackReviewerStats: (id: string, days = 30) =>
    json<SlackReviewerStats>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/stats?days=${encodeURIComponent(String(days))}`,
    ),
  /** Messages that tagged a reviewer and what it did with each, newest first. */
  slackReviewerMentions: (id: string) =>
    json<SlackReviewerMention[]>(`/api/slack/reviewers/${encodeURIComponent(id)}/mentions`),
  /**
   * Findings a reviewer remembers as dismissed, by repo (`host/owner/repo`), plus `fixes` (findings
   * remembered as fixed) and `misses` (people's comments its reviews missed), by repo, when there
   * are any. Split with `splitSlackRepoNotesResponse`.
   */
  slackReviewerNotes: (id: string) =>
    json<
      Record<
        string,
        SlackRepoNote[] | Record<string, SlackRepoFix[]> | Record<string, SlackRepoMiss[]>
      >
    >(`/api/slack/reviewers/${encodeURIComponent(id)}/notes`),
  /**
   * Forget one remembered dismissal (`repo` + `index`), a repo's, or all of a reviewer's. With
   * `fixes: true` or `misses: true`, the same for remembered fixes or misses.
   */
  slackReviewerForgetNotes: (
    id: string,
    input: { repo?: string; index?: number; fixes?: boolean; misses?: boolean } = {},
  ) =>
    json<{ removed: number }>(`/api/slack/reviewers/${encodeURIComponent(id)}/notes/forget`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  /** Open a PR adding a repo's remembered dismissals and misses to its REVIEW.md. Not on Azure DevOps. */
  slackReviewerProposeNotes: (id: string, repo: string) =>
    json<{ url: string; number: number; branch: string; notes: number; misses?: number }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/notes/propose`,
      { method: "POST", body: JSON.stringify({ repo }) },
    ),
  /**
   * Post a reviewer's channel digest now, whatever the time. Nothing is posted when no PR is
   * open (`posted: false` with a `reason`).
   */
  slackReviewerSendDigest: (id: string) =>
    json<{ posted: boolean; ts?: string; pulls: number; text?: string; reason?: string }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/digest`,
      { method: "POST" },
    ),
  /**
   * Post a reviewer's weekly impact post now, whatever the day. Doesn't count as the week's post.
   * Nothing is posted with no review in the last 7 days (`posted: false` with a `reason`).
   */
  slackReviewerSendImpact: (id: string) =>
    json<{ posted: boolean; ts?: string; reviews: number; text?: string; reason?: string }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/impact`,
      { method: "POST" },
    ),
  /** Setup health check: Slack, forge, model and budget checks, each with a fix. No model call. */
  slackReviewerHealth: (id: string) =>
    json<SlackReviewerHealthReport>(`/api/slack/reviewers/${encodeURIComponent(id)}/health`),
  /** A reviewer's shadows and how they compare with its live reviews over 7 and 30 days. */
  slackReviewerShadows: (id: string) =>
    json<SlackShadowsResponse>(`/api/slack/reviewers/${encodeURIComponent(id)}/shadows`),
  /** Apply one Accuracy hint to the saved reviewer; returns the log entry and the settings patch. */
  slackReviewerTuneApply: (id: string, hint: Pick<SlackReviewAccuracyHint, "kind" | "value">) =>
    json<{ entry: SlackReviewTuneEntry; patch: Partial<SlackReviewer> }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/tune/apply`,
      { method: "POST", body: JSON.stringify({ kind: hint.kind, value: hint.value }) },
    ),
  /** Undo a logged tuning change; returns the entry and the settings patch that undid it. */
  slackReviewerTuneRevert: (id: string, entryId: string) =>
    json<{ entry: SlackReviewTuneEntry; patch: Partial<SlackReviewer> }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/tune/revert`,
      { method: "POST", body: JSON.stringify({ entryId }) },
    ),
  /** Rule suggestions drafted from findings confirmed on several PRs, newest first. */
  slackReviewerRules: (id: string) =>
    json<SlackRuleSuggestionsResponse>(`/api/slack/reviewers/${encodeURIComponent(id)}/rules`),
  /** Look for recurring findings now, whatever the daily limit. Returns the suggestions added. */
  slackReviewerRulesRun: (id: string) =>
    json<{ added: SlackRuleSuggestion[] }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/rules/run`,
      { method: "POST" },
    ),
  /** Open a PR adding a suggested rule (REVIEW.md bullet or Semgrep file). */
  slackReviewerRuleAdd: (id: string, ruleId: string) =>
    json<SlackRuleSuggestion>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/rules/${encodeURIComponent(ruleId)}/add`,
      { method: "POST" },
    ),
  /** Dismiss a suggested rule; it isn't suggested again. */
  slackReviewerRuleDismiss: (id: string, ruleId: string) =>
    json<SlackRuleSuggestion>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/rules/${encodeURIComponent(ruleId)}/dismiss`,
      { method: "POST" },
    ),
  /** The reviewer's accuracy watch: its settings and recent scheduled or on-change runs. */
  slackReviewerAccuracyWatch: (id: string) =>
    json<SlackAccuracyWatchResponse>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/accuracy-watch`,
    ),
  /** The reviewer's latest preview on recent PRs (or null) and the estimated cost per PR. */
  slackReviewerPreview: (id: string) =>
    json<SlackReviewPreviewState>(`/api/slack/reviewers/${encodeURIComponent(id)}/preview`),
  /** Review the newest merged PRs of `repos` as dry runs; poll `slackReviewerPreview`. */
  slackReviewerPreviewStart: (
    id: string,
    body: { repos: string[]; count?: number; maxUsd?: number },
  ) =>
    json<SlackReviewPreview>(`/api/slack/reviewers/${encodeURIComponent(id)}/preview`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  slackReviewerPreviewCancel: (id: string) =>
    json<SlackReviewPreview | null>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/preview/cancel`,
      { method: "POST" },
    ),
  /** A reviewer's benchmark sets with the newest run's score. */
  slackBenchmarkSets: (id: string) =>
    json<{ sets: SlackBenchmarkSetSummary[] }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks`,
    ),
  /** Add cases from merged PRs (`repo` + `count`, or `urls`), into `setId` or a new set. */
  slackBenchmarkBuild: (
    id: string,
    input: {
      repo?: string;
      urls?: string[];
      count?: number;
      setId?: string;
      name?: string;
      /** Only PRs later reverted or bug-fixed on the base branch, scored on those (GitHub). */
      bugsOnly?: boolean;
    },
  ) =>
    json<SlackBenchmarkBuildResult>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/build`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  /** One set and its runs, newest first. */
  slackBenchmarkSet: (id: string, setId: string) =>
    json<SlackBenchmarkSetDetail>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}`,
    ),
  slackBenchmarkDeleteSet: (id: string, setId: string) =>
    json<{ ok: true }>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}`,
      { method: "DELETE" },
    ),
  /** Replace a case's expected findings (or base / head SHA). Returns the set. */
  slackBenchmarkUpdateCase: (
    id: string,
    setId: string,
    caseId: string,
    patch: Partial<Pick<SlackBenchmarkSet["cases"][number], "expected" | "baseSha" | "headSha">>,
  ) =>
    json<SlackBenchmarkSet>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}/cases/${encodeURIComponent(caseId)}`,
      { method: "PUT", body: JSON.stringify(patch) },
    ),
  slackBenchmarkDeleteCase: (id: string, setId: string, caseId: string) =>
    json<SlackBenchmarkSet>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}/cases/${encodeURIComponent(caseId)}`,
      { method: "DELETE" },
    ),
  /** Start a run, optionally with unsaved reviewer settings. Returns at once; poll the run. */
  slackBenchmarkStart: (
    id: string,
    setId: string,
    input: { override?: SlackBenchmarkOverride; maxUsd?: number; label?: string } = {},
  ) =>
    json<SlackBenchmarkRun>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}/runs`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  slackBenchmarkRun: (id: string, setId: string, runId: string) =>
    json<SlackBenchmarkRunWithScore>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}/runs/${encodeURIComponent(runId)}`,
    ),
  slackBenchmarkCancel: (id: string, setId: string, runId: string) =>
    json<SlackBenchmarkRun>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}/runs/${encodeURIComponent(runId)}/cancel`,
      { method: "POST" },
    ),
  /** Run `b` against run `a` of the same set. */
  slackBenchmarkCompare: (id: string, setId: string, a: string, b: string) =>
    json<SlackBenchmarkComparison>(
      `/api/slack/reviewers/${encodeURIComponent(id)}/benchmarks/${encodeURIComponent(setId)}/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`,
    ),
  startSlackOauth: (
    input: {
      accountId?: string;
      oauthClientId?: string;
      oauthClientSecret?: string;
    } = {},
  ) =>
    json<{ method: "redirect"; authorizeUrl: string; expiresIn: number }>(
      "/api/slack/oauth/start",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  slackOauthStatus: (accountId?: string) =>
    json<{
      status: "idle" | "pending" | "complete" | "error" | "expired";
      authorizeUrl?: string;
      userName?: string;
      teamName?: string;
      error?: string;
    }>(`/api/slack/oauth/status${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
  disconnectSlackOauth: (accountId?: string) =>
    json<{ ok: true; config: LocusConfig }>("/api/slack/oauth/disconnect", {
      method: "POST",
      body: JSON.stringify({ accountId }),
    }),
  grafanaStatus: () => json<GrafanaExplorerStatus>("/api/grafana/status"),
  grafanaRecents: () => json<GrafanaRecentQuery[]>("/api/grafana/recents"),
  grafanaSaveRecent: (id: string, saved: boolean) =>
    json<GrafanaRecentQuery[]>(`/api/grafana/recents/${encodeURIComponent(id)}`, {
      method: "POST",
      body: JSON.stringify({ saved }),
    }),
  grafanaRemoveRecent: (id: string) =>
    json<GrafanaRecentQuery[]>(`/api/grafana/recents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  grafanaDashboards: (query = "") =>
    json<GrafanaDashboardHit[]>(
      `/api/grafana/dashboards${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`,
    ),
  grafanaDashboard: (uid: string) =>
    json<GrafanaDashboardView>(`/api/grafana/dashboards/${encodeURIComponent(uid)}`),
  grafanaAlerts: () => json<GrafanaAlert[]>("/api/grafana/alerts"),
  grafanaPins: () => json<GrafanaPin[]>("/api/grafana/pins"),
  grafanaPin: (input: { uid: string; title?: string }) =>
    json<GrafanaPin[]>("/api/grafana/pins", { method: "POST", body: JSON.stringify(input) }),
  grafanaUnpin: (uid: string) =>
    json<GrafanaPin[]>(`/api/grafana/pins/${encodeURIComponent(uid)}`, { method: "DELETE" }),
  grafanaTraceHop: (input: { traceId: string }) =>
    json<GrafanaTraceHop>("/api/grafana/trace-hop", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  grafanaDashboardQuery: (
    uid: string,
    input: {
      from?: string;
      to?: string;
      panelId?: number;
      variables?: Record<string, string>;
    } = {},
  ) =>
    json<GrafanaDashboardQueryResult>(`/api/grafana/dashboards/${encodeURIComponent(uid)}/query`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  grafanaQuery: (input: {
    query: string;
    from?: string;
    to?: string;
    mode?: string;
    limit?: number;
    datasource?: string;
    explore_url_only?: boolean;
    enrich?: boolean;
    /** False keeps a re-run or an older page out of the recent queries. */
    remember?: boolean;
  }) =>
    json<{
      lucene: string;
      language?: GrafanaLanguage;
      explore_url: string;
      from: string;
      to: string;
      count?: number;
      histogram?: Array<{ t: number; count: number }>;
      logs?: Array<GrafanaLogHitLite & { source?: Record<string, unknown> }>;
      datasource?: { name?: string };
      trace?: GrafanaTraceResult;
      traceHop?: GrafanaTraceHop;
      links?: GrafanaRepoLink[];
    }>("/api/grafana/query", { method: "POST", body: JSON.stringify(input) }),
  grafanaTrace: (input: { logs?: GrafanaLogHitLite[]; query?: string }) =>
    json<GrafanaTraceResult>("/api/grafana/trace", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  grafanaBrief: (input: {
    logs?: GrafanaLogHitLite[];
    query?: string;
    from?: string;
    to?: string;
    language?: GrafanaLanguage;
  }) =>
    json<GrafanaBriefing>("/api/grafana/brief", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  grafanaInvestigate: (input: {
    query: string;
    from?: string;
    to?: string;
    note?: string;
    logs?: GrafanaLogHitLite[];
    links?: GrafanaRepoLink[];
    exploreUrl?: string;
    repoId?: string;
    providerId?: string;
    model?: string;
    asLucene?: boolean;
    panelType?: string;
    language?: GrafanaLanguage;
    datasource?: string;
    alert?: GrafanaAlert;
  }) =>
    json<{ sessionId: string; created: boolean }>("/api/grafana/investigate", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  startGoogleOauth: (
    input: {
      accountId?: string;
      oauthClientId?: string;
      oauthClientSecret?: string;
    } = {},
  ) =>
    json<{ method: "redirect"; authorizeUrl: string; expiresIn: number }>(
      "/api/google/oauth/start",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  googleOauthStatus: (accountId?: string) =>
    json<{
      status: "idle" | "pending" | "complete" | "error" | "expired";
      authorizeUrl?: string;
      userName?: string;
      error?: string;
    }>(`/api/google/oauth/status${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
  disconnectGoogleOauth: (accountId?: string) =>
    json<{ ok: true; config: LocusConfig }>("/api/google/oauth/disconnect", {
      method: "POST",
      body: JSON.stringify({ accountId }),
    }),
};
