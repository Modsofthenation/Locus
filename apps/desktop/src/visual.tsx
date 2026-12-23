import { ChatPane } from "@/components/chat/ChatPane";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  BUILTIN_PROVIDERS,
  UBUNTU_DEFAULT_HARDWARE,
  defaultNetworking,
  resolveTheme,
  type AgentSession,
  type LocusConfig,
  parseSlackReviewers,
  type ThemeId,
  customThemeFromInput,
  type CustomTheme,
  type ThemePreferences,
  type ThemeRef,
  type WorkerBoardRow,
} from "@locus/shared";
import { NewAutomationModal } from "@/components/automations/NewAutomation";
import { NewSessionModal } from "@/components/chat/NewSession";
import { ChatThread } from "@/components/chat/ChatThread";
import { ToolActivity } from "@/components/chat/ChatToolActivity";
import { KeyboardShortcutsSheet } from "@/components/layout/KeyboardShortcutsSheet";
import { EmptyHero, EmptyHint } from "@/components/layout/EmptyHero";
import { Splitter } from "@/components/layout/Splitter";
import { ConfirmModal } from "@/components/layout/ConfirmModal";
import { PromptModal } from "@/components/layout/PromptModal";
import { NoticeBanner } from "@/components/layout/NoticeBanner";
import { BusyButton, ErrorBanner, InlineError, Skeleton } from "@/components/layout/Skeleton";
import { Tooltip } from "@/components/layout/Tooltip";
import { DialogHost } from "@/components/layout/DialogHost";
import { Sidebar } from "@/components/layout/Sidebar";
import { EmptyState } from "@/components/layout/EmptyState";
import { InboxPane } from "@/components/layout/InboxPane";
import { WorkersBoard } from "@/components/workers/WorkersBoard";
import { AppearanceSettings } from "@/components/settings/AppearanceSettings";
import { Settings } from "@/components/settings/Settings";
import { DesignEmpty } from "@/components/design/DesignEmpty";
import { IdeEmpty } from "@/components/workspace/IdeEmpty";
import { AndroidPane } from "@/components/android/AndroidPane";
import { Topbar } from "@/components/layout/Topbar";
import { DesignCanvas } from "@/components/design/DesignCanvas";
import { WorkspaceBody } from "@/components/workspace/WorkspaceBody";
import { WorkspaceStage } from "@/components/workspace/WorkspaceStage";
import { api } from "@/lib/api";
import { showUndoNotice } from "@/lib/notice";
import { applyTheme, applyWorkspaceAccent, useConfiguredTheme } from "@/lib/theme";
import { useDrawerSidebar } from "@/lib/useDrawerSidebar";
import { Store, initialState as appInitialState, type Action, type UiState } from "@/state/store";
import "./index.css";
import "./styles/phone.css";
import "./styles/board.css";
import "./styles/swarm.css";
import "./styles/ux.css";
import "./styles/themeStyles.css";
import "./styles/themeEditor.css";

/** A category or confidence row for the Accuracy fixture. */
function visualFindingRow(posted: number, fp: number, resolved: number, up = 0, down = 0) {
  return {
    posted,
    dismissed: { "false-positive": fp, "by-design": 0, "wont-fix": 0 },
    resolved,
    up,
    down,
    precision: 1 - fp / posted,
    fixRate: resolved / posted,
  };
}

const initialState = { ...appInitialState, interfaceMode: "full" as const };

const SCREENS = [
  "new-agent",
  "new-automation",
  "empty-hero",
  "home",
  "rail",
  "sidebar",
  "confirm",
  "prompt",
  "toast",
  "appearance",
  "appearance-generated",
  "design-empty",
  "ide-empty",
  "android-start",
  "android-canvas",
  "design-canvas",
  "settings-providers",
  "reviews",
  "inbox",
  "feedback",
  "shortcuts",
  "chat",
  "chat-workspace",
  "chat-queue",
  "chat-header",
  "tool-activity",
  "empty-hint",
  "splitter",
  "home-first",
  "home-race",
  "race-compare",
] as const;
type VisualScreen = (typeof SCREENS)[number];

const config: LocusConfig = {
  theme: "ember",
  // Screens show every rail section, as for an install that uses Labs areas.
  labs: true,
  providers: [
    {
      id: "p1",
      name: "OpenAI",
      kind: "openai",
      baseUrl: "https://api.openai.com/v1",
      models: ["gpt-4.1"],
      defaultModel: "gpt-4.1",
      enabled: true,
      extraHeaders: {},
    },
  ],
  templates: [
    {
      id: "ubuntu-24.04",
      name: "Ubuntu 24.04 LTS",
      os: "ubuntu",
      description: "Desktop Ubuntu guest",
      isoPath: "/iso/ubuntu.img",
      hardware: { ...UBUNTU_DEFAULT_HARDWARE },
      networking: defaultNetworking("ubuntu", 0),
      createdAt: "2020-01-01T00:00:00.000Z",
      updatedAt: "2020-01-01T00:00:00.000Z",
    },
  ],
  hardwareProfiles: [],
  forges: [],
  advanced: {
    dataDir: "/tmp",
    qemuBinary: "qemu-system-x86_64",
    swtpmBinary: "swtpm",
    ovmfCodePath: "",
    ovmfVarsPath: "",
    maxConcurrentVms: 4,
    defaultAcceleratorAuto: true,
    logLevel: "info",
    bindHost: "127.0.0.1",
    bindPort: 7420,
    openBrowserOnStart: true,
    hostSharePath: "",
  },
};

function stubApi(): void {
  api.images = async () => [];
  api.workersStatus = async () => [];
  api.workerBoard = async () => RACE_BOARD;
  api.createSession = async () => {
    throw new Error("visual harness");
  };
  api.createAutomation = async () => {
    throw new Error("visual harness");
  };
  api.browseHost = async () => ({ path: "", parent: null, entries: [] });
  api.saveConfig = async (next) => next;
  api.slackStatus = async () => ({ connected: true, socket: "up", canPostAsBot: true });
  api.slackConversations = async () => [
    { id: "C1", name: "pr-reviews", kind: "channel" },
    { id: "C2", name: "web", kind: "channel" },
  ];
  api.slackUsers = async () => [];
  api.slackReviewerLogs = async () => ({ entries: [], lastSeq: 0 });
  api.slackReviewerTrace = async (id) => ({
    id,
    reviewerId: "r1",
    pr: "acme/api#482",
    kind: "review",
    model: "gpt-4.1",
    startedAt: "2026-11-21T10:03:10.000Z",
    finishedAt: "2026-11-21T10:04:00.000Z",
    steps: [
      {
        kind: "prompt",
        text: "Pull request acme/api#482: Add rate limiting to /login\n\n```diff\n+ app.use(limit({ window: 60 }))\n```",
        at: "2026-11-21T10:03:10.000Z",
      },
      {
        kind: "thinking",
        text: "The limiter is mounted after the auth router, so /login is not covered. Check where routes are registered.",
        at: "2026-11-21T10:03:12.000Z",
      },
      {
        kind: "tool",
        id: "t1",
        tool: "grep",
        args: '{"pattern":"app.use\\(","path":"src"}',
        output:
          "src/server.ts:14: app.use(authRouter)\nsrc/server.ts:15: app.use(limit({ window: 60 }))",
        at: "2026-11-21T10:03:14.000Z",
      },
      {
        kind: "tool",
        id: "t2",
        tool: "read_file",
        args: '{"path":"src/server.ts"}',
        output:
          "12  const app = express();\n13\n14  app.use(authRouter);\n15  app.use(limit({ window: 60 }));",
        at: "2026-11-21T10:03:16.000Z",
      },
      {
        kind: "text",
        text: '{"verdict":"comment","summary":"Limiter is mounted after the auth router.","comments":[…]}',
        at: "2026-11-21T10:03:58.000Z",
      },
    ],
  });
  const reviewChat = {
    id: "chat-482",
    reviewerId: "r1",
    pr: "acme/api#482",
    url: "https://github.com/acme/api/pull/482",
    channelId: "C1",
    threadTs: "1763719440.000100",
    updatedAt: "2026-11-21T10:04:00.000Z",
    reviews: 1,
    answers: 1,
    outcome: "commented" as const,
    preview: "Limiter is mounted after the auth router.",
  };
  api.slackReviewConversations = async () => ({
    total: 2,
    conversations: [
      reviewChat,
      {
        id: "chat-479",
        reviewerId: "r1",
        pr: "acme/api#479",
        url: "https://github.com/acme/api/pull/479",
        updatedAt: "2026-11-21T09:51:00.000Z",
        reviews: 1,
        answers: 0,
        outcome: "skipped",
        preview: "it is a draft",
      },
    ],
  });
  api.slackReviewConversation = async () => ({
    ...reviewChat,
    active: [],
    runs: [
      {
        reviewerId: "r1",
        pr: "acme/api#482",
        url: reviewChat.url,
        outcome: "commented",
        model: "gpt-4.1",
        usage: { inputTokens: 10_240, outputTokens: 640 },
        usd: 0.0256,
        comments: 1,
        summary: "Limiter is mounted after the auth router, so `/login` is not covered.",
        riskSummary: "medium: touches login and request handling",
        findings: [
          {
            id: 1,
            path: "src/server.ts",
            line: 15,
            severity: "major",
            category: "bug",
            body: "Requests to `/login` are answered by the auth router first, so they are never limited.",
            suggestion: "app.use(limit({ window: 60 }));\napp.use(authRouter);",
          },
        ],
        at: "2026-11-21T10:04:00.000Z",
        traceId: "3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
      },
      {
        reviewerId: "r1",
        pr: "acme/api#482",
        url: reviewChat.url,
        outcome: "answered",
        question: "Would moving it above the router limit health checks too?",
        fromApp: true,
        answer: "Yes. Mount it on `/login` only if you want health checks left alone.",
        model: "gpt-4.1",
        at: "2026-11-21T10:09:00.000Z",
      },
    ],
  });
  api.slackReviewAsk = async () => ({ ok: true });
  api.modelUsage = async () => ({
    since: "2026-11-21T08:00:00.000Z",
    models: [
      {
        providerId: "openai-review",
        providerName: "OpenAI",
        model: "gpt-4.1",
        inputTokens: 124_608,
        outputTokens: 8_422,
        estimatedTokens: 0,
        unpricedTokens: 0,
        usd: 0.29,
      },
      {
        providerId: "ollama-local",
        providerName: "Ollama",
        model: "qwen3-coder",
        inputTokens: 38_241,
        outputTokens: 2_123,
        estimatedTokens: 0,
        unpricedTokens: 0,
        usd: 0,
      },
    ],
  });
  api.slackReviewerRuns = async () => ({
    runs: [
      {
        reviewerId: "r1",
        pr: "acme/api#482",
        url: "https://github.com/acme/api/pull/482",
        outcome: "commented",
        model: "gpt-4.1",
        usage: { inputTokens: 10_240, outputTokens: 640, cachedInputTokens: 3_100 },
        usd: 0.0256,
        comments: 3,
        at: "2026-11-21T10:04:00.000Z",
        channelId: "C1",
        threadTs: "1763719440.000100",
        traceId: "3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
      },
      {
        reviewerId: "r1",
        pr: "acme/api#479",
        url: "https://github.com/acme/api/pull/479",
        outcome: "skipped",
        reason: "it is a draft",
        at: "2026-11-21T09:51:00.000Z",
      },
    ],
    active: [
      {
        reviewerId: "r1",
        pr: "acme/api#490",
        url: "https://github.com/acme/api/pull/490",
        kind: "review",
        status: "running",
        since: "2026-11-21T10:12:00.000Z",
        channelId: "C1",
        threadTs: "1763719920.000200",
      },
    ],
    stats: {
      r1: {
        days: 30,
        since: "2026-10-23",
        reviews: 38,
        failed: 2,
        answers: 6,
        posted: { blocker: 3, major: 14, minor: 11, nit: 4 },
        postedTotal: 32,
        dismissed: { "false-positive": 4, "by-design": 2, "wont-fix": 1 },
        falsePositives: { major: 3, nit: 1 },
        precision: { blocker: 1, major: 0.79, minor: 1, nit: 0.75 },
        precisionAll: 0.875,
        resolved: 19,
        resolveRate: 0.59,
        verified: 9,
        rejected: 2,
        downgraded: 1,
        votes: { up: 21, down: 3 },
        byCategory: {
          bug: visualFindingRow(12, 1, 7, 3),
          security: visualFindingRow(3, 0, 2),
          tests: visualFindingRow(9, 0, 3),
          style: visualFindingRow(8, 3, 1, 0, 2),
        },
        byConfidence: {
          high: visualFindingRow(14, 0, 9, 3),
          medium: visualFindingRow(12, 1, 3),
          low: visualFindingRow(6, 3, 1, 0, 2),
        },
        findingVotes: { up: 3, down: 2, bySeverity: {} },
        tokens: { input: 1_240_000, output: 64_000, cached: 410_000 },
        usd: 13.4,
        usdPerWeek: 3.12,
      },
    },
    today: { r1: { reviews: 4, failed: 0, usd: 0.62 } },
    polling: { r1: { events: true } },
    threads: [
      {
        reviewerId: "r1",
        pr: "acme/api#482",
        url: "https://github.com/acme/api/pull/482",
        channelId: "C1",
        threadTs: "1763719440.000100",
        at: "2026-11-21T10:04:00.000Z",
        answers: 1,
      },
    ],
  });
  api.budgets = async () => ({
    status: {
      day: "2026-11-21",
      spentUsd: 3.4,
      spentTokens: 0,
      capUsd: 5,
      overridden: false,
      automations: [],
      projects: [],
    },
  });
  api.hypervisor = async () => ({ kind: "mock", capabilities: {} }) as never;
  api.tailscale = async () =>
    ({ installed: false, running: false, loggedIn: false, funnelEnabled: false }) as never;
  api.phone = async () =>
    ({ enabled: false, listenHost: "127.0.0.1", port: 7420, urls: [] }) as never;
  api.chromeExtension = async () =>
    ({
      enabled: false,
      installDir: "/tmp/locus/chrome-extension",
      connected: false,
      tabs: [],
    }) as never;
  api.setup = async () => null as never;
  api.canvas = async () => ({
    html: params.has("studioExample")
      ? await (await fetch("/studio-example.html")).text()
      : "<html><body><h1>Hello</h1></body></html>",
    path: "/workspace/index.html",
    mtime: "2020-01-01T00:00:00.000Z",
  });
  api.workspaceFile = async () => {
    throw new Error("visual harness");
  };
  api.checkUpdates = async () =>
    ({
      status: "unavailable",
      current: "0.50.0",
      message: "No GitHub release found yet.",
    }) as never;
}

function parseScreen(raw: string | null): VisualScreen {
  return SCREENS.find((row) => row === raw) ?? "new-agent";
}

function parseThemeParam(raw: string | null): ThemeId {
  return resolveTheme(raw ?? "ember");
}

const visualSession = {
  id: "s1",
  title: "Fix login",
  os: "ubuntu" as const,
  templateId: "ubuntu-24.04",
  providerId: "p1",
  model: "gpt-4.1",
  status: "idle" as const,
  vmId: "v1",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
};

/** A sample race: the parent and three racers, mid-run, for Home and Compare. */
function raceSessions(): AgentSession[] {
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  const memberIds = ["race-1", "race-2", "race-3"];
  const parent = {
    ...visualSession,
    id: "race",
    runtime: "host",
    title: "Sample race: fix the receipt",
    compare: { groupId: "race", kind: "workers", role: "parent", memberIds },
  } as AgentSession;
  const racer = (n: number, model: string, providerId: string, calls: string[][]) =>
    ({
      ...visualSession,
      id: `race-${n}`,
      runtime: "host",
      providerId,
      model,
      status: "running",
      title: `Sample race: fix the receipt · ${n} ${providerId === "p1" ? "OpenAI" : "Anthropic"}`,
      updatedAt: ago(1),
      compare: { groupId: "race", kind: "workers", role: String(n), memberIds, parentId: "race" },
      messages: [
        { id: `u${n}`, role: "user", content: "Fix the receipt", createdAt: ago(40) },
        {
          id: `a${n}`,
          role: "assistant",
          content: "",
          createdAt: ago(30),
          toolCalls: calls.map(([name, arg], i) => ({
            id: `c${n}-${i}`,
            name: name!,
            arguments: name === "exec" ? { command: arg } : { path: arg },
            startedAt: ago(30 - i * 4),
            ...(i < calls.length - 1 ? { finishedAt: ago(28 - i * 4) } : {}),
          })),
        },
      ],
    }) as unknown as AgentSession;
  return [
    parent,
    racer(1, "gpt-4.1", "p1", [
      ["file_read", "index.html"],
      ["apply_patch", "index.html"],
      ["exec", "npm test"],
    ]),
    racer(2, "claude-sonnet", "p2", [
      ["file_read", "index.html"],
      ["grep", "cartTotal"],
      ["apply_patch", "index.html"],
    ]),
    racer(3, "gpt-4.1-mini", "p1", [
      ["file_read", "README.md"],
      ["file_read", "index.html"],
    ]),
  ];
}

const RACE_BOARD: WorkerBoardRow[] = [
  ["race-1", "1", "p1", "gpt-4.1", 1, 1, "pass"],
  ["race-2", "2", "p2", "claude-sonnet", 2, 1, "pass"],
  ["race-3", "3", "p1", "gpt-4.1-mini", 1, 1, "fail"],
].map(([id, role, providerId, model, ins, del, tests]) => ({
  id: id as string,
  title: `Sample race: fix the receipt · ${role as string}`,
  role: role as string,
  status: "idle",
  providerId: providerId as string,
  model: model as string,
  branch: `locus/sample-race-${role as string}`,
  worktreePath: `/home/me/.locus/worktrees/receipt-${role as string}`,
  stat: { files: 1, insertions: ins as number, deletions: del as number },
  commits: 0,
  dirty: 1,
  files: ["index.html"],
  tests: tests as WorkerBoardRow["tests"],
  testCommand: "npm test",
}));

function visualState(screen: VisualScreen, theme: ThemeId): UiState {
  const themed = { ...config, theme };
  if (screen === "chat-workspace" || screen === "chat-header" || screen === "chat-queue")
    return {
      ...initialState,
      config: {
        ...themed,
        providers: BUILTIN_PROVIDERS.filter((p) =>
          ["kiro-cli", "codex-cli", "claude-code"].includes(p.kind),
        ).map((p) => ({ ...p, id: p.kind, enabled: true })),
      },
      connected: true,
      selectedId: visualSession.id,
      sessions: [
        {
          ...visualSession,
          ...(screen === "chat-queue"
            ? {
                status: "running" as const,
                queue: [
                  { id: "first", text: "Add a regression test for expired tokens" },
                  { id: "second", text: "Update the authentication guide", paused: true },
                ],
              }
            : {}),
          ...(screen === "chat-header"
            ? {
                title: "Investigate the session refresh issue across browser tabs",
                worktree: {
                  branch: "fix/session-refresh",
                  source: "/repo",
                  path: "/workspace/session-refresh",
                  baseSha: "abc123",
                },
              }
            : {}),
          providerId: "kiro-cli",
          model: "claude-opus-5.5",
          context: {
            window: screen === "chat-header" ? 15000 : 200000,
            used: 8176,
            reserved: 4096,
            charsPerToken: 4,
            measured: true,
            parts: [{ id: "conversation", label: "Conversation", tokens: 8176 }],
          },
          runtime: "host",
          vmId: undefined,
          messages: [
            {
              role: "user",
              id: "question",
              content: "Review the session refresh code.",
              createdAt: visualSession.createdAt,
            },
            {
              role: "assistant",
              id: "reply",
              content: "I recommend a retry test for failed requests.",
              ...(screen === "chat-header"
                ? {
                    toolCalls: [
                      {
                        id: "read",
                        name: "read_file",
                        arguments: { path: "src/auth/session.ts" },
                        startedAt: visualSession.createdAt,
                        finishedAt: visualSession.updatedAt,
                        result: "Session refresh implementation",
                      },
                    ],
                  }
                : {}),
              createdAt: visualSession.updatedAt,
            },
          ],
        },
      ],
    };
  if (screen === "android-start" || screen === "android-canvas")
    return {
      ...initialState,
      config: themed,
      section: "android",
      // The device panel follows the topbar toggle; the harness can't dispatch, so open it.
      vmCollapsed: false,
      selectedId: screen === "android-canvas" ? "s1" : null,
      sessions:
        screen === "android-canvas"
          ? [
              {
                ...visualSession,
                vmId: undefined,
                runtime: "host",
                playbook: "LOCUS_ANDROID_WORKFLOW",
                title: "Habit tracker",
              },
            ]
          : [],
    };
  if (screen === "design-canvas") {
    return {
      ...initialState,
      config: themed,
      section: "design",
      selectedId: "d1",
      vmCollapsed: false,
      connected: true,
      sessions: [
        {
          ...visualSession,
          id: "d1",
          title: "Landing page",
          kind: "design",
          runtime: "docker",
          dockerImage: "ubuntu:24.04",
        } as AgentSession,
      ],
      vms: [
        {
          id: "v1",
          sessionId: "d1",
          templateId: "ubuntu-24.04",
          os: "ubuntu",
          name: "Design",
          status: "ready",
          runtime: "docker",
          diskPath: "/tmp/ws",
          createdAt: "2020-01-01T00:00:00.000Z",
          updatedAt: "2020-01-01T00:00:00.000Z",
        },
      ],
    };
  }
  if (screen === "home") {
    return {
      ...initialState,
      config: themed,
      dockerKind: "docker",
      dockerReady: true,
      hypervisorKind: "qemu",
      setup: {
        dockerFound: true,
        qemuFound: false,
        hasProvider: true,
        hasGoldenImage: false,
        setupCompleted: true,
        ready: true,
        needsWizard: false,
      } as UiState["setup"],
    };
  }
  if (screen === "new-agent") {
    return { ...initialState, config: themed, newOpen: true, newRuntime: "docker" };
  }
  if (screen === "new-automation") {
    return { ...initialState, config: themed, newAutomationOpen: true };
  }
  if (screen === "design-empty") {
    return { ...initialState, config: themed, section: "design" };
  }
  if (screen === "ide-empty") {
    return { ...initialState, config: themed, section: "ide" };
  }
  if (screen === "reviews") {
    return {
      ...initialState,
      config: {
        ...themed,
        slackReviewers: parseSlackReviewers([
          {
            id: "r1",
            name: "API reviews",
            channelId: "C1",
            prompt:
              "Focus on auth checks, SQL built from strings, and missing timeouts. Follow /house-rules.",
            repos: ["acme/api"],
            enabled: true,
            providerId: "openai-review",
            model: "gpt-4.1",
          },
          {
            id: "r2",
            name: "Web reviews",
            channelId: "",
            forgeMode: "verdict",
            providerId: "claude-code",
          },
        ]),
        providers: [
          ...themed.providers,
          {
            id: "openai-review",
            name: "OpenAI",
            kind: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "••••••••",
            models: ["gpt-4.1"],
            defaultModel: "gpt-4.1",
            enabled: true,
            extraHeaders: {},
          },
          {
            id: "claude-code",
            name: "Claude Code",
            kind: "claude-code",
            baseUrl: "claude-code://local",
            models: [],
            defaultModel: "",
            enabled: true,
            extraHeaders: {},
          },
        ],
        skills: [
          {
            id: "k1",
            name: "house-rules",
            title: "House rules",
            hint: "Team conventions for API code",
            body: "Every handler checks the caller's org. No raw SQL outside the repository layer.",
          },
          {
            id: "k2",
            name: "migrations",
            title: "Migration safety",
            hint: "Locking and backfills",
            body: "Flag migrations that lock large tables or backfill in one transaction.",
          },
        ],
      },
      section: "reviews",
    };
  }
  if (screen === "home-first" || screen === "home-race" || screen === "race-compare") {
    const twoProviders = {
      ...themed,
      providers: [
        ...themed.providers,
        {
          id: "p2",
          name: "Anthropic",
          kind: "anthropic" as const,
          baseUrl: "https://api.anthropic.com",
          models: ["claude-sonnet"],
          defaultModel: "claude-sonnet",
          enabled: true,
          extraHeaders: {},
        },
      ],
    };
    return {
      ...initialState,
      config: twoProviders,
      section: "agents",
      inboxOpen: true,
      connected: true,
      sessions: screen === "home-first" ? [] : raceSessions(),
    };
  }
  if (screen === "inbox") {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const agent = (over: Partial<AgentSession>) =>
      ({ ...visualSession, updatedAt: ago(30), ...over }) as AgentSession;
    return {
      ...initialState,
      config: {
        ...themed,
        slackReviewers: parseSlackReviewers([
          { id: "r1", name: "API reviews", channelId: "C1", repos: ["acme/api"] },
        ]),
      },
      section: "agents",
      inboxOpen: true,
      connected: true,
      sessions: [
        agent({
          id: "s2",
          title: "Ship rate limiter",
          runtime: "docker",
          messages: [
            {
              id: "m1",
              role: "assistant",
              content: "Running the suite before I push.",
              createdAt: ago(2),
              toolCalls: [
                {
                  id: "c1",
                  name: "exec",
                  arguments: { command: "npm test -- --run" },
                  startedAt: ago(2),
                  approval: "needed",
                },
              ],
            },
          ],
        } as Partial<AgentSession>),
        agent({ id: "s3", title: "Answer: which region?", needsHuman: "Which AWS region?" }),
        agent({
          id: "s4",
          title: "Migrate billing to Stripe v2",
          status: "running",
          updatedAt: ago(1),
          taskList: [
            { id: "t1", text: "Map webhook handlers", status: "done" },
            { id: "t2", text: "Port charge flow", status: "done" },
            { id: "t3", text: "Run billing suite", status: "in_progress" },
            { id: "t4", text: "Open PR", status: "pending" },
          ],
          messages: [
            { id: "u0", role: "user", content: "Migrate billing", createdAt: ago(9) },
            {
              id: "m4",
              role: "assistant",
              content: "",
              createdAt: ago(8),
              toolCalls: [
                ["k1", "grep", { pattern: "stripe" }],
                ["k2", "file_read", { path: "billing/charge.ts" }],
                ["k3", "file_read", { path: "billing/webhooks.ts" }],
                ["k4", "apply_patch", { path: "billing/charge.ts" }],
                ["k5", "apply_patch", { path: "billing/webhooks.ts" }],
                ["k6", "exec", { command: "npm run typecheck" }],
                ["k7", "browser_navigate", { url: "http://localhost:3000/billing" }],
              ].map(([id, name, args]) => ({
                id: id as string,
                name: name as string,
                arguments: args as Record<string, unknown>,
                startedAt: ago(7),
                finishedAt: ago(6),
              })),
            },
            {
              id: "m5",
              role: "assistant",
              content: "",
              createdAt: ago(1),
              toolCalls: [
                {
                  id: "k8",
                  name: "exec",
                  arguments: { command: "npx vitest run billing" },
                  startedAt: ago(1),
                },
              ],
            },
          ],
          subagents: [
            { id: "x1", task: "Explore webhooks", status: "running" },
            { id: "x2", task: "Write tests", status: "running" },
          ],
        }),
        agent({
          id: "s5",
          title: "Onboarding hero",
          kind: "design",
          status: "running",
          updatedAt: ago(4),
        }),
        agent({ id: "s6", title: "Spin up worker", status: "provisioning", updatedAt: ago(0) }),
        agent({
          id: "s7",
          title: "Review acme/web#211",
          kind: "review",
          status: "running",
          updatedAt: ago(3),
          pull: { number: 211, url: "https://github.com/acme/web/pull/211", title: "Nav" },
        }),
        agent({ id: "s8", title: "Fix login", updatedAt: ago(45) }),
        agent({ id: "s9", title: "Dependency bumps", updatedAt: ago(180) }),
      ],
      automations: [
        {
          id: "a1",
          name: "Nightly triage",
          enabled: true,
          schedule: { kind: "interval", everyMinutes: 1440 },
          nextRunAt: new Date(Date.now() + 5 * 3600_000).toISOString(),
        },
        {
          id: "a2",
          name: "Flaky test sweep",
          enabled: true,
          schedule: { kind: "interval", everyMinutes: 360 },
        },
      ] as never,
      runs: [
        { id: "u1", automationId: "a1", status: "running", trigger: "schedule", startedAt: ago(6) },
        {
          id: "u2",
          automationId: "a2",
          status: "succeeded",
          trigger: "schedule",
          startedAt: ago(70),
          finishedAt: ago(62),
        },
        {
          id: "u3",
          automationId: "a1",
          status: "failed",
          trigger: "manual",
          startedAt: ago(300),
          finishedAt: ago(290),
        },
      ] as never,
    };
  }
  if (screen === "settings-providers") {
    return { ...initialState, config: themed, section: "settings", settingsTab: "providers" };
  }
  if (screen === "appearance") {
    return { ...initialState, config: themed, section: "settings", settingsTab: "appearance" };
  }
  if (screen === "sidebar" || screen === "rail") {
    return {
      ...initialState,
      config: {
        ...themed,
        workers: [
          {
            id: "cloud-worker",
            name: "Cloud worker",
            url: "https://worker.example.com",
            kind: "cloud",
          },
        ],
      },
      section: "agents",
      connected: true,
      sessions: [
        visualSession as AgentSession,
        {
          ...visualSession,
          id: "s2",
          title: "Review checkout",
          placement: "worker",
          backendId: "cloud-worker",
          needsHuman: "Approve git_push",
          updatedAt: "2020-01-02T00:00:00.000Z",
        } as AgentSession,
      ],
    };
  }
  return { ...initialState, config: themed, section: "agents" };
}

/** The Swarm product mode turns on through config, as the app's toggle sets it. */
function withProductMode(state: UiState, swarm: boolean): UiState {
  if (!swarm || !state.config) return state;
  return { ...state, config: { ...state.config, productMode: "swarm" } };
}

function ToastPreview() {
  useEffect(() => {
    showUndoNotice("Archived 1 idle chat", () => undefined);
  }, []);
  return <NoticeBanner />;
}

function FeedbackPreview() {
  return (
    <div className="visual-feedback" data-testid="visual-feedback">
      <ErrorBanner message="Could not load Grafana" onRetry={() => undefined} />
      <InlineError message="That folder is not writable." />
      <Skeleton lines={3} label="Loading board" />
      <BusyButton className="btn primary" busy busyLabel="Saving…">
        Save
      </BusyButton>
      <Tooltip label="Send" disabledReason="Write a message first">
        <button type="button" className="btn primary small" disabled>
          Send
        </button>
      </Tooltip>
      <Tooltip label="Full screen files">
        <button type="button" className="btn icon ghost">
          FS
        </button>
      </Tooltip>
      <EmptyHero
        eyebrow="Docker"
        pose="rest"
        title="No containers"
        lead="Start an agent, or run something with the Docker CLI — it will show up here."
      />
    </div>
  );
}

function EmptyHintPreview() {
  return (
    <div className="visual-feedback" data-testid="visual-empty-hint">
      <EmptyHint title="No plugins yet." lead="Ask an agent to add a plugin for an internal API." />
      <EmptyHint title="No firing alerts." />
      <EmptyHint title="No pull requests." />
    </div>
  );
}

function SplitterPreview() {
  return (
    <div className="visual-feedback" data-testid="visual-splitter">
      <p className="hint">Pull request list</p>
      <div
        className="pr-inbox-split"
        style={{
          display: "grid",
          gridTemplateColumns: "240px 6px minmax(0, 1fr)",
          minHeight: 120,
          border: "1px solid var(--line)",
        }}
      >
        <div className="pr-inbox-list" style={{ padding: 12 }}>
          <EmptyHint title="No pull requests." />
        </div>
        <Splitter
          className="pr-inbox-gutter"
          orientation="vertical"
          label="Resize pull request list"
          value={240}
          min={240}
          max={560}
          valueText="240 pixels"
        />
        <div className="pr-inbox-detail" style={{ padding: 12 }}>
          <EmptyHint title="Select a pull request." />
        </div>
      </div>
    </div>
  );
}

function ShortcutsPreview() {
  return (
    <div className="modal switcher" role="dialog" aria-label="Keyboard shortcuts">
      <h2 className="palette-shortcuts-title">Keyboard shortcuts</h2>
      <KeyboardShortcutsSheet />
      <div className="modal-actions">
        <button type="button" className="btn">
          Close
        </button>
      </div>
    </div>
  );
}

function ChatPreview() {
  const threadRef = useRef<HTMLDivElement>(null);
  return (
    <div className="body" data-testid="visual-chat">
      <ChatThread
        threadRef={threadRef}
        onScroll={() => undefined}
        followLatest
        session={visualSession as AgentSession}
        clusters={[]}
        messages={[]}
        viewing={null}
        swarmMode={false}
        thoughtTraces={false}
        hideLifecycleIds={new Set()}
        findHits={[]}
        turnDiffs={new Map()}
        waitingGuest={false}
        waitingStartNote={false}
        showTailWorking={false}
        workingLabel="Thinking"
        thinkingSnippet=""
        turning={false}
        teamMembers={[]}
        hostChat={false}
        docker
        onOpenPath={() => undefined}
        onOpenSubagent={() => undefined}
        onEditLast={() => undefined}
        onRetryLast={() => undefined}
        onCopyText={() => undefined}
        onRemoveSubscription={() => undefined}
      />
    </div>
  );
}

/** Fixed instants so durations read the same on every capture. */
function at(seconds: number): string {
  return new Date(Date.parse("2026-03-01T07:58:00.000Z") + seconds * 1000).toISOString();
}

type PreviewCall = ToolActivityProps["calls"][number];
type ToolActivityProps = Parameters<typeof ToolActivity>[0];

const TOOL_PREVIEW_GROUPS: { title: string; calls: PreviewCall[] }[] = [
  {
    title: "Exploring (done, collapsed)",
    calls: [
      {
        id: "e1",
        name: "file_read",
        arguments: { path: "src/server/routes.ts" },
        result: "export const routes = [];",
        startedAt: at(0),
        finishedAt: at(0),
      },
      {
        id: "e2",
        name: "file_read",
        arguments: { path: "src/server/auth.ts" },
        result: "export function auth() {}",
        startedAt: at(1),
        finishedAt: at(1),
      },
      {
        id: "e3",
        name: "grep",
        arguments: { pattern: "requireSession", path: "src" },
        result: "src/server/auth.ts:12:requireSession\nsrc/server/routes.ts:40:requireSession",
        startedAt: at(2),
        finishedAt: at(2),
      },
      {
        id: "e4",
        name: "exec",
        arguments: { command: "npm test -- auth" },
        result: "PASS src/server/auth.test.ts\n(exit 0)",
        startedAt: at(3),
        finishedAt: at(9),
      },
    ],
  },
  {
    title: "Timeline (open, one failure, one slow call, one running)",
    calls: [
      {
        id: "t1",
        name: "glob",
        arguments: { pattern: "src/**/*.test.ts" },
        result: "src/a.test.ts\nsrc/b.test.ts\nsrc/c.test.ts\nsrc/d.test.ts\nsrc/e.test.ts",
        startedAt: at(10),
        finishedAt: at(10),
      },
      {
        id: "t2",
        name: "WebFetch",
        arguments: { url: "https://developer.mozilla.org/en-US/docs/Web/API/fetch" },
        result: "<html>…</html>",
        startedAt: at(11),
        finishedAt: at(13),
      },
      {
        id: "t3",
        name: "mcp_call",
        arguments: { server: "jira", tool: "getIssue" },
        error: "Jira unreachable (ECONNRESET)",
        startedAt: at(14),
        finishedAt: at(16),
      },
      {
        id: "t4",
        name: "exec",
        arguments: { command: "npm run build" },
        result: "vite v6 building for production…\n✓ 812 modules transformed.\n(exit 0)",
        startedAt: at(17),
        finishedAt: at(59),
      },
      {
        id: "t5",
        name: "grep",
        arguments: { pattern: "TODO\\(auth\\)" },
        startedAt: at(110),
      },
    ],
  },
  {
    title: "Terminal output (failed command, open)",
    calls: [
      {
        id: "x1",
        name: "exec",
        arguments: { command: "npm test -- --run src/server" },
        result:
          "FAIL src/server/auth.test.ts > rejects expired tokens\n  AssertionError: expected 200 to be 401\n   ❯ src/server/auth.test.ts:42:18\n\nTest Files  1 failed | 11 passed (12)\n(exit 1)",
        startedAt: at(60),
        finishedAt: at(64),
      },
    ],
  },
  {
    title: "Edit and write",
    calls: [
      {
        id: "w1",
        name: "Edit",
        arguments: {
          file_path: "src/server/auth.ts",
          old_string: "if (token.exp < now) return ok();\nlog(token);",
          new_string: "if (token.exp < now) {\n  return unauthorized();\n}\nlog(token);",
        },
        result: "ok",
        startedAt: at(65),
        finishedAt: at(65),
      },
    ],
  },
  {
    title: "Waiting for approval",
    calls: [
      {
        id: "a1",
        name: "exec",
        arguments: { command: "git push origin feature/auth-expiry" },
        approval: "needed",
        startedAt: at(70),
      },
    ],
  },
];

function ToolActivityPreview() {
  return (
    <div className="chat" data-testid="visual-tool-activity" style={{ padding: 24, maxWidth: 760 }}>
      {TOOL_PREVIEW_GROUPS.map((group) => (
        <section key={group.title} data-group={group.title} style={{ marginBottom: 18 }}>
          <h4 style={{ margin: "0 0 6px", fontSize: 12, opacity: 0.6, fontWeight: 500 }}>
            {group.title}
          </h4>
          <div className="msg assistant">
            <ToolActivity
              sessionId="visual"
              calls={group.calls}
              tools={[]}
              onOpenPath={() => undefined}
            />
          </div>
        </section>
      ))}
    </div>
  );
}

const SAMPLE_GENERATED: CustomTheme[] = [
  customThemeFromInput(
    {
      id: "custom-mission-control",
      name: "Mission Control",
      summary: "Amber console glass over a starfield grid.",
      scheme: "dark",
      colors: { bg: "#0d0b08", text: "#ffe9c2", accent: "#ffb000", accent2: "#5ad1ff" },
      layout: {
        radius: 2,
        borderWidth: 1,
        shadow: "glow",
        pane: "glass",
        background: "grid",
        sidebar: "inverted",
        bubble: "quote",
        button: "glow",
      },
      type: { font: "tech", headingFont: "tech", headingCase: "upper", headingTracking: 0.12 },
      effects: { scanlines: true, vignette: true },
      origin: "ai",
    },
    { now: "2026-01-01T00:00:00.000Z" },
  ),
  customThemeFromInput(
    {
      id: "custom-picnic",
      name: "Picnic",
      summary: "Gingham reds, rounded pills and a handwritten menu.",
      scheme: "light",
      colors: { bg: "#fff8ef", text: "#2b1b14", accent: "#d6453d", accent2: "#3c8d5a" },
      layout: {
        radius: 20,
        controls: "pill",
        borderWidth: 2,
        borderStyle: "dashed",
        shadow: "hard",
        background: "dots",
        sidebar: "accent",
        bubble: "accent",
        button: "filled",
      },
      type: { font: "rounded", headingFont: "hand" },
      effects: { lift: true },
    },
    { now: "2026-01-01T00:00:00.000Z" },
  ),
];

/** Appearance with working generated-theme state, for the Generated filter and editor. */
function GeneratedAppearance() {
  const [themes, setThemes] = useState<CustomTheme[]>(SAMPLE_GENERATED);
  const [selected, setSelected] = useState<ThemeRef>(SAMPLE_GENERATED[0]!.id);
  const [preferences, setPreferences] = useState<ThemePreferences>({});
  const applied = useConfiguredTheme({
    theme: selected,
    themePreferences: preferences,
    customThemes: themes,
  });
  const accent = preferences.workspaceAccents?.["project:example"];
  useEffect(() => {
    applyTheme(applied, themes);
  }, [applied, themes]);
  useEffect(() => {
    applyWorkspaceAccent(accent);
    return () => applyWorkspaceAccent();
  }, [accent]);
  return (
    <div className="settings-pane visual-appearance">
      <AppearanceSettings
        theme={applied}
        savedTheme={applied}
        customThemes={themes}
        themePreferences={preferences}
        workspaces={[{ key: "project:example", label: "Project · Example" }]}
        onThemePreferences={setPreferences}
        providers={config.providers}
        editorFontSize={13}
        formatOnSave
        showMinimap
        onSelect={(id) => {
          setSelected(id);
          setPreferences((prev) => ({ ...prev, followSystem: false }));
        }}
        onCustomThemes={(next, select) => {
          setThemes(next);
          if (select) {
            setSelected(select);
            setPreferences((prev) => ({ ...prev, followSystem: false }));
          }
        }}
        onEditor={() => undefined}
      />
    </div>
  );
}

function ChatHeaderPreview() {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <div style={{ display: "flex", height: "100vh", flexDirection: "column" }}>
      <Topbar chatSlotRef={setSlot} />
      <div className="body host-chat">
        <ChatPane chatSlot={slot} />
      </div>
    </div>
  );
}

function Screen(props: { screen: VisualScreen; theme: ThemeId; drawer: boolean }): ReactNode {
  if (props.screen === "android-start" || props.screen === "android-canvas")
    return (
      <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
        <Topbar />
        <AndroidPane />
      </div>
    );
  if (props.screen === "design-canvas") {
    return (
      <div className="desktop-shell">
        <div className="app">
          <Sidebar />
          <main className="workspace">
            <WorkspaceStage section="design" enter={null}>
              <WorkspaceBody
                variant="design"
                collapsed={false}
                topbarToggle
                chat={<section className="chat" data-testid="visual-design-chat" />}
                preview={<DesignCanvas />}
              />
            </WorkspaceStage>
          </main>
        </div>
        <NoticeBanner />
      </div>
    );
  }
  if (props.screen === "home")
    return (
      <div className="app">
        <Sidebar />
        <main className="workspace">
          <EmptyState />
        </main>
      </div>
    );
  if (props.screen === "new-agent") return <NewSessionModal />;
  if (props.screen === "new-automation") return <NewAutomationModal />;
  if (props.screen === "confirm") {
    return (
      <ConfirmModal
        title="Delete job?"
        body="This cannot be undone."
        confirmLabel="Delete"
        danger
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />
    );
  }
  if (props.screen === "prompt") {
    return (
      <PromptModal
        title="Name this golden image"
        value="Web app image"
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />
    );
  }
  if (props.screen === "toast") return <ToastPreview />;
  if (props.screen === "appearance") {
    return (
      <div className="settings-pane visual-appearance">
        <AppearanceSettings
          theme={props.theme}
          savedTheme={props.theme}
          editorFontSize={13}
          formatOnSave
          showMinimap
          onSelect={() => undefined}
          onEditor={() => undefined}
        />
      </div>
    );
  }
  if (props.screen === "appearance-generated") return <GeneratedAppearance />;
  if (props.screen === "design-empty") return <DesignEmpty />;
  if (props.screen === "ide-empty") return <IdeEmpty />;
  if (props.screen === "settings-providers") return <Settings />;
  if (props.screen === "reviews") {
    return (
      <div className="app">
        <Sidebar />
        <main className="workspace">
          <Settings />
        </main>
      </div>
    );
  }
  if (props.screen === "feedback") return <FeedbackPreview />;
  if (props.screen === "shortcuts") return <ShortcutsPreview />;
  if (props.screen === "chat-header") return <ChatHeaderPreview />;
  if (props.screen === "chat-workspace" || props.screen === "chat-queue")
    return (
      <div className="body" style={{ height: "100vh" }}>
        <ChatPane />
      </div>
    );
  if (props.screen === "chat") return <ChatPreview />;
  if (props.screen === "tool-activity") return <ToolActivityPreview />;
  if (props.screen === "empty-hint") return <EmptyHintPreview />;
  if (props.screen === "splitter") return <SplitterPreview />;
  if (props.screen === "home-first" || props.screen === "home-race") {
    return (
      <div className="app">
        <Sidebar />
        <main className="workspace">
          <InboxPane />
        </main>
      </div>
    );
  }
  if (props.screen === "race-compare") {
    return (
      <WorkersBoard session={raceSessions()[0]!} initialView="compare" onClose={() => undefined} />
    );
  }
  if (props.screen === "inbox") {
    return (
      <div className={props.drawer ? "app collapsed" : "app"}>
        <Sidebar />
        <main className="workspace">
          <InboxPane />
        </main>
      </div>
    );
  }
  if (props.screen === "rail") {
    return (
      <div className="app collapsed">
        <Sidebar />
        <div />
      </div>
    );
  }
  if (props.screen === "sidebar") {
    return (
      <div className="app">
        <Sidebar />
        <div />
      </div>
    );
  }
  return (
    <div className="empty design-start">
      <div className="empty-card">
        <EmptyHero
          title="Board"
          lead="A local planning canvas. Stickies, frames, diagrams, live cards, and Locus on the canvas — no guest."
        />
      </div>
    </div>
  );
}

function Harness(props: { screen: VisualScreen; theme: ThemeId; swarm: boolean }) {
  const [inboxFocusKey, setInboxFocusKey] = useState<string | null>(null);
  const drawer = useDrawerSidebar();
  useEffect(() => {
    let frame2 = 0;
    const frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body) active.blur();
        document.documentElement.dataset.visualReady = "true";
      });
    });
    return () => {
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
    };
  }, [props.screen, props.theme]);

  return (
    <Store.Provider
      value={{
        state: {
          ...withProductMode(visualState(props.screen, props.theme), props.swarm),
          ...(props.screen === "inbox" ? { inboxFocusKey, collapsed: drawer } : {}),
        },
        dispatch: (action: Action) => {
          if (props.screen === "inbox" && action.type === "inboxFocus")
            setInboxFocusKey(action.key);
        },
      }}
    >
      <DialogHost />
      {props.swarm ? (
        <div className="desktop-shell" data-product-mode="swarm">
          <Screen screen={props.screen} theme={props.theme} drawer={drawer} />
        </div>
      ) : (
        <Screen screen={props.screen} theme={props.theme} drawer={drawer} />
      )}
    </Store.Provider>
  );
}

(window as { visualNotice?: (text: string) => void }).visualNotice = (text) =>
  showUndoNotice(text, () => undefined);

const params = new URLSearchParams(window.location.search);
const screen = parseScreen(params.get("screen"));
const theme = parseThemeParam(params.get("theme"));
// ?mode=swarm renders the screen as the Swarm product mode does: its config flag and shell.
const swarm = params.get("mode") === "swarm";
stubApi();
applyTheme(theme);
createRoot(document.getElementById("root")!).render(
  <Harness screen={screen} theme={theme} swarm={swarm} />,
);
