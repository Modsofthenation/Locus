import { Hono } from "hono";
import { cors } from "hono/cors";
import { LOCUS_GITHUB_URL, resolveForgeAccount, type LocusConfig } from "@locus/shared";
import { completeChat, listProviderModels, readProviderUsage } from "@locus/providers";
import { type ListProviderModelsFn } from "./integrations/cursorCliCatalog.js";
import type { AutomationService } from "./automations/automations.js";
import type { BoardService } from "./boards/boards.js";
import type { ProjectService } from "./projects/projects.js";
import type { RepoService } from "./git/repos.js";

import { registerAutomationRoutes } from "./http/automationRoutes.js";
import { registerBoardRoutes } from "./http/boardRoutes.js";
import { registerProjectRoutes } from "./http/projectRoutes.js";
import { registerBrainRoutes } from "./http/brainRoutes.js";
import { registerWorkflowRoutes } from "./http/workflowRoutes.js";
import { registerDockerRoutes } from "./http/dockerRoutes.js";
import { BrainService } from "./brain/brain.js";
import { registerRepoRoutes } from "./http/repoRoutes.js";
import { registerDesignRoutes } from "./http/designRoutes.js";
import { registerSlackRoutes } from "./http/slackRoutes.js";
import type { SlackReviewerService } from "./slack/slackReviewer.js";
import { registerGrafanaRoutes } from "./http/grafanaRoutes.js";
import { GrafanaExplorer } from "./integrations/grafanaExplorer.js";
import { registerWorkspaceRoutes } from "./http/workspaceRoutes.js";
import { registerAgentTerminalRoutes } from "./http/agentTerminalRoutes.js";
import type { AgentTerminalRegistry } from "./workspace/agentTerminals.js";
import { registerSessionRoutes } from "./http/sessionRoutes.js";
import { registerConfigRoutes } from "./http/configRoutes.js";
import { registerWorkerRoutes } from "./http/workerRoutes.js";
import { registerForgeAuthRoutes } from "./http/forgeAuthRoutes.js";
import { registerGoogleOauthRoutes } from "./http/googleOauthRoutes.js";
import { registerProviderRoutes } from "./http/providerRoutes.js";
import { registerMcpRoutes } from "./http/mcpRoutes.js";
import { registerPhoneRoutes } from "./http/phoneRoutes.js";
import { registerChromeExtensionRoutes } from "./http/chromeExtensionRoutes.js";
import { electronResourcesPath } from "./runtime/chromeExtensionInstall.js";
import {
  E2BTemplateBuilds,
  resolveCredentialHelper,
  resolveWorkerBundle,
} from "./runtime/e2bTemplateBuilds.js";
import { e2bTemplateBuilder } from "@locus/compute";
import { registerHostRoutes } from "./http/hostRoutes.js";
import { registerImageRoutes } from "./http/imageRoutes.js";
import { registerShareRoutes } from "./http/shareRoutes.js";
import { registerDebugRoutes } from "./http/debugRoutes.js";
import { registerMachineRoutes } from "./http/machineRoutes.js";
import { registerTailscaleRoutes } from "./http/tailscaleRoutes.js";
import { registerStorageRoutes } from "./http/storageRoutes.js";
import { registerBackupRoutes } from "./http/backupRoutes.js";
import { registerBenchmarkRoutes } from "./http/benchmarkRoutes.js";
import { registerSampleTaskRoutes } from "./http/sampleTaskRoutes.js";
import { registerLocusFixRoutes } from "./http/locusFixRoutes.js";
import { SessionTraceLog } from "./session/traces.js";
import { registerControlsRoutes } from "./http/controlsRoutes.js";
import type { TelemetryExporter } from "./core/telemetry.js";
import { BenchmarkService } from "./evals/benchmark.js";
import {
  attachPhoneGate,
  attachCanvasPreviewHostGate,
  controlPlaneCorsOrigin,
} from "./core/localguard.js";
import type { SessionService } from "./session/sessions.js";
import type { WorkflowService } from "./workflows/service.js";
import { buildSetupStatus } from "./setup.js";
import type { JsonStore } from "./core/store.js";
import { ForgeOauth, withFreshForgeToken } from "./git/forgeOauth.js";
import { GoogleOauth } from "./integrations/googleOauth.js";
import { SlackOauth } from "./slack/slackOauth.js";
import { SlackGateway } from "./slack/slackGateway.js";
import { slackSocketConnect } from "./slack/slackSocket.js";
import { Hub } from "./core/hub.js";
import {
  describeHost,
  nodeRunner,
  type CommandRunner,
  type HostCapabilities,
  type HostSetupInfo,
  type Hypervisor,
  type QemuInstallResult,
} from "@locus/hypervisor";

export function createApp(opts: {
  store: JsonStore;
  sessions: SessionService;
  hypervisor: Hypervisor;
  capabilities?: HostCapabilities;
  automations?: AutomationService;
  boards?: BoardService;
  projects?: ProjectService;
  repos?: RepoService;
  onConfigSaved?: (config: LocusConfig) => Promise<HostCapabilities | void>;
  runner?: CommandRunner;
  installQemu?: (opts?: { onOutput?: (chunk: string) => void }) => Promise<QemuInstallResult>;
  onQemuInstalled?: () => Promise<{
    hypervisor: Hypervisor;
    capabilities: HostCapabilities;
  } | void>;
  onReset?: () => Promise<{ hypervisor: Hypervisor; capabilities: HostCapabilities } | void>;
  host?: { platform?: string; osRelease?: string };
  fetchFn?: typeof fetch;
  listProviderModels?: ListProviderModelsFn;
  readProviderUsage?: typeof readProviderUsage;
  hub?: Hub;
  slack?: SlackGateway;
  slackReviewers?: SlackReviewerService;
  brain?: BrainService;
  workflows?: WorkflowService;
  benchmarks?: BenchmarkService;
  telemetry?: TelemetryExporter;
  peerAddress?: (c: import("hono").Context) => string | undefined;
  phoneTls?: { fingerprint: string };
  agentTerminals?: AgentTerminalRegistry;
  /** E2B template builds for Settings → Workers (tests inject a fake builder). */
  templateBuilds?: E2BTemplateBuilds;
  /** Required on loopback `/api` and `/ws` requests. Unset leaves loopback trusted (tests). */
  operatorToken?: string;
}): Hono {
  const app = new Hono();
  let hypervisor = opts.hypervisor;
  let capabilities = opts.capabilities;
  const runner = opts.runner ?? nodeRunner;
  const listModels = opts.listProviderModels ?? listProviderModels;
  const oauth = new ForgeOauth(opts.store, opts.fetchFn ?? fetch);
  const slackOauth = new SlackOauth(opts.store, opts.fetchFn ?? fetch);
  const googleOauth = new GoogleOauth(opts.store, opts.fetchFn ?? fetch);
  const hub = opts.hub ?? new Hub();
  const brain = opts.brain ?? opts.sessions.plane.brain ?? new BrainService(opts.store, hub);
  if (!opts.brain && !opts.sessions.plane.brain) {
    brain.setDistillerComplete(opts.sessions.budgets.trackCompletion(completeChat));
  }
  opts.sessions.plane.brain = brain;
  const slack =
    opts.slack ??
    new SlackGateway(
      opts.store,
      opts.sessions,
      hub,
      opts.fetchFn ?? fetch,
      slackSocketConnect,
      brain,
    );

  async function hostInfo(): Promise<HostSetupInfo> {
    return describeHost(runner, opts.host);
  }

  async function setupJson() {
    const [config, images, host] = await Promise.all([
      opts.store.loadConfig(),
      opts.store.loadImages(),
      hostInfo(),
    ]);
    return buildSetupStatus({
      config,
      hypervisorKind: hypervisor.kind,
      dockerKind: opts.sessions.dockerKind(),
      capabilities,
      images,
      platform: host.os.platform,
      distro: host.os.distro,
      packageManager: host.packageManager,
    });
  }

  app.use("*", cors({ origin: controlPlaneCorsOrigin, credentials: true }));
  app.use("*", attachCanvasPreviewHostGate());
  app.use(
    "*",
    attachPhoneGate({
      remote: async () => (await opts.store.loadConfig()).phoneRemote,
      chromeExtension: async () => (await opts.store.loadConfig()).chromeExtension,
      peer: opts.peerAddress,
      operatorToken: opts.operatorToken,
    }),
  );

  app.get("/api/health", async (c) =>
    c.json({
      ok: true,
      name: "locus",
      hypervisor: hypervisor.kind,
      docker: opts.sessions.dockerKind(),
      dockerReady: await opts.sessions.dockerReady(),
    }),
  );

  registerMcpRoutes(app, {
    operatorToken: opts.operatorToken,
    store: opts.store,
    sessions: opts.sessions,
    brain,
    fetchFn: opts.fetchFn,
    peerAddress: opts.peerAddress,
  });
  registerPhoneRoutes(app, {
    store: opts.store,
    onConfigSaved: opts.onConfigSaved,
    peerAddress: opts.peerAddress,
    phoneTls: opts.phoneTls,
  });
  registerChromeExtensionRoutes(app, {
    store: opts.store,
    hub: opts.sessions.chromeExtension,
    onConfigSaved: opts.onConfigSaved,
    peerAddress: opts.peerAddress,
    resourcesPath: electronResourcesPath(),
  });
  registerHostRoutes(app, {
    store: opts.store,
    sessions: opts.sessions,
    runner,
    host: opts.host,
    getHypervisor: () => hypervisor,
    setHypervisor: (next) => {
      hypervisor = next;
    },
    getCapabilities: () => capabilities,
    setCapabilities: (next) => {
      capabilities = next;
    },
    setupJson,
    hostInfo,
    hub,
    installQemu: opts.installQemu,
    onQemuInstalled: opts.onQemuInstalled,
  });

  registerConfigRoutes(app, {
    store: opts.store,
    sessions: opts.sessions,
    automations: opts.automations,
    slack,
    getHypervisor: () => hypervisor,
    setHypervisor: (next) => {
      hypervisor = next;
    },
    getCapabilities: () => capabilities,
    setCapabilities: (next) => {
      capabilities = next;
    },
    onConfigSaved: opts.onConfigSaved,
    onReset: opts.onReset,
    setupJson,
    fetchFn: opts.fetchFn,
  });
  registerWorkerRoutes(app, {
    store: opts.store,
    sessions: opts.sessions,
    onConfigSaved: opts.onConfigSaved,
    peerAddress: opts.peerAddress,
    fetchFn: opts.fetchFn,
    templateBuilds:
      opts.templateBuilds ??
      new E2BTemplateBuilds({
        builder: e2bTemplateBuilder,
        workerBundle: () =>
          resolveWorkerBundle({
            dataDir: opts.store.dataDir,
            resourcesPath: electronResourcesPath(),
          }),
        credentialHelper: resolveCredentialHelper,
      }),
  });
  registerForgeAuthRoutes(app, { store: opts.store, oauth, slackOauth, googleOauth });
  registerProviderRoutes(app, {
    store: opts.store,
    listModels,
    readUsage: opts.readProviderUsage ?? readProviderUsage,
  });

  registerSessionRoutes(app, {
    sessions: opts.sessions,
    store: opts.store,
    projects: opts.projects,
    repos: opts.repos,
    onConfigSaved: opts.onConfigSaved,
    peerAddress: opts.peerAddress,
  });

  registerImageRoutes(app, opts.store);
  registerShareRoutes(app, {
    store: opts.store,
    sessions: opts.sessions,
    getHypervisor: () => hypervisor,
  });
  registerDebugRoutes(app, {
    store: opts.store,
    sessions: opts.sessions,
    peerAddress: opts.peerAddress,
  });
  registerMachineRoutes(app, { store: opts.store, sessions: opts.sessions });
  registerDockerRoutes(app, opts.sessions.dockerInventory);
  registerTailscaleRoutes(app, { store: opts.store, runner });
  registerStorageRoutes(app, opts.store, opts.peerAddress);
  registerBackupRoutes(app, { store: opts.store, peerAddress: opts.peerAddress });
  registerControlsRoutes(app, {
    store: opts.store,
    sessions: opts.sessions,
    telemetry: opts.telemetry,
    peerAddress: opts.peerAddress,
  });
  registerBenchmarkRoutes(app, opts.benchmarks ?? new BenchmarkService(opts.store, opts.sessions));
  registerSampleTaskRoutes(app, {
    dataDir: opts.store.dataDir,
    loadConfig: () => opts.store.loadConfig(),
    create: (input, worktreeSource) =>
      opts.sessions.create(input, { waitUntilStarted: false, worktreeSource }),
    spawnWorkers: (parentId, body) => opts.sessions.spawnWorkers(parentId, body),
    sendChat: (id, prompt) => opts.sessions.sendChat(id, prompt),
    getSession: (id) => opts.sessions.get(id),
  });
  registerLocusFixRoutes(app, {
    dataDir: opts.store.dataDir,
    loadConfig: () => opts.store.loadConfig(),
    getSession: (id) => opts.sessions.get(id),
    readTrace: (id) => new SessionTraceLog(opts.store.dataDir).read(id),
    // The Locus repository may be private: clone it as the operator's GitHub account.
    githubToken: async () => {
      const config = await opts.store.loadConfig();
      const account = resolveForgeAccount(config.forges, { url: LOCUS_GITHUB_URL });
      if (!account?.token || account.kind !== "github") return undefined;
      const fresh = await withFreshForgeToken(opts.store, account, opts.fetchFn ?? fetch);
      return fresh.token;
    },
    create: (input, worktreeSource) =>
      opts.sessions.create(input, { waitUntilStarted: false, worktreeSource }),
    peerAddress: opts.peerAddress,
  });

  const grafana = new GrafanaExplorer(opts.store, opts.sessions, opts.fetchFn ?? fetch, brain);
  registerSlackRoutes(app, slack, slackOauth, opts.store, opts.slackReviewers);
  registerGrafanaRoutes(app, grafana);
  registerGoogleOauthRoutes(app, googleOauth, opts.store);
  registerDesignRoutes(app, opts.sessions.design, opts.store);
  registerWorkspaceRoutes(app, opts.sessions.workspace);
  registerAgentTerminalRoutes(app, opts.agentTerminals);
  registerRepoRoutes(app, opts.repos);

  registerAutomationRoutes(app, opts.automations);
  registerBoardRoutes(app, opts.boards);
  registerProjectRoutes(app, opts.projects);
  registerBrainRoutes(app, brain, {
    store: opts.store,
    fetchFn: opts.fetchFn,
    peerAddress: opts.peerAddress,
  });
  registerWorkflowRoutes(app, opts.workflows);

  return app;
}
