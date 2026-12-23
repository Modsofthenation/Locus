import { forgetWorkspaceFiles } from "@/lib/workspaceFileCache";
import { pref as chatPreference } from "@/lib/chatWorkspace";
import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  desktopNotifyAllowed,
  isBoardSession,
  isProjectSession,
  isDesignSession,
  isGameSession,
  isUnityProjectSession,
  isGodotProjectSession,
  isUnrealProjectSession,
  isAssetSession,
  isBlenderProjectSession,
  isTestWebhookSkip,
  newSlackActivityItems,
  parseProductMode,
  sessionRuntime,
  shouldNotifySlackActivity,
  shouldFireSlackAlert,
  shouldNotifyAutomationOutcome,
  slackActivityDedupIds,
  slackActivityHeadline,
  slackActivityMentionNames,
  slackAlertBody,
  slackMessageActivityItem,
  isWorkspaceWriteTool,
  isSessionListView,
  workspaceFollowFromTool,
  workspacePathsFromTool,
  type SlackActivityItem,
} from "@locus/shared";
import { ArtifactDrawer } from "@/components/chat/ArtifactDrawer";
import { forgetBoard } from "@/components/board/boardSync";
import { BootReveal, BootScreen } from "@/components/layout/BootScreen";
import { ProductModeTransition } from "@/components/layout/ProductModeTransition";
import { CloseGuard } from "@/components/layout/CloseGuard";
import { DesignEmpty } from "@/components/design/DesignEmpty";
import { GameEmpty } from "@/components/game/GameEmpty";
import { UnityProjectPanel } from "@/components/game/UnityProjectPanel";
import { GodotProjectPanel } from "@/components/game/GodotProjectPanel";
import { UnrealProjectPanel } from "@/components/game/UnrealProjectPanel";
import { AssetEmpty } from "@/components/assets/AssetEmpty";
import { BlenderProjectPanel } from "@/components/assets/BlenderProjectPanel";
// Load the host editor with the shell. Its hashed chunk may disappear during an update.
import { HostWorkspace } from "@/components/workspace/HostWorkspace";
import { IdeEmpty } from "@/components/workspace/IdeEmpty";
import { EmptyState } from "@/components/layout/EmptyState";
import { SessionSwitcher } from "@/components/layout/SessionSwitcher";
import { FeatureChecklist } from "@/components/layout/FeatureChecklist";
import { NoticeBanner } from "@/components/layout/NoticeBanner";
import { DialogHost } from "@/components/layout/DialogHost";
import { PlanUsageModal } from "@/components/settings/PlanUsageModal";
import { InboxPane } from "@/components/layout/InboxPane";
import { Sidebar } from "@/components/layout/Sidebar";
import { Topbar } from "@/components/layout/Topbar";
import { WorkspaceBody, WorkspaceLoading } from "@/components/workspace/WorkspaceBody";
import { WorkspaceStage } from "@/components/workspace/WorkspaceStage";
import { SwarmComputerPanel } from "@/components/layout/SwarmComputerPanel";
import { showLinkRepo } from "@/lib/codebaseNav";
import { api, connectEvents, retryEvents } from "@/lib/api";
import { createStreamBatcher } from "@/lib/streamBatch";
import { matchModKey } from "@/lib/shortcuts";
import { flushSettings } from "@/lib/settingsLeave";
import { locusWindowTitle } from "@/lib/windowTitle";
import { sleep } from "@/lib/net";
import {
  notifyTurnDone,
  shouldMarkAutomationUnread,
  shouldMarkUnread,
  shouldNotifyAutomationRun,
  shouldNotifyTurn,
  shouldNotifyNeedsYou,
  windowInBackground,
  isFinishedAutomationRun,
} from "@/lib/notify";
import {
  activeWorkspaceAccent,
  activeWorkspaceThemeKey,
  applyChatDensity,
  applyEditorPrefs,
  applyTheme,
  applyThemeOverlays,
  applyWorkspaceAccent,
  configuredTheme,
  setThemeOverlays,
  useConfiguredTheme,
  useThemeOverlayIds,
} from "@/lib/theme";
import { resolveUiShell, setUiShell, type UiShell } from "@/lib/mobileShell";
import { loadDismissedInbox, saveDismissedInbox } from "@/lib/needsYouSummary";
import { needsYouKeys } from "@/lib/needsYou";

import { ambientCounts, needsYouNotice, runAmbientAction, showNeedsYouNotice } from "@/lib/ambient";
import { desktopBridge } from "@/lib/closeGuard";
import { startQuickChat } from "@/lib/hostAgent";
import { showErrorNotice } from "@/lib/notice";
import { phoneToken } from "@/lib/phoneAuth";
import { useBackgroundUpdateCheck } from "@/lib/appUpdate";
import { loadInterfaceMode } from "@/lib/interfaceMode";
import { Store, initialState, isIdeSession, reducer, sectionEnter } from "@/state/store";

const seenGateKey = (sessionId: string, key: string) => `${sessionId}|${key}`;

const AutomationsPane = lazy(async () => ({
  default: (await import("@/components/automations/Automations")).AutomationsPane,
}));
const BoardPane = lazy(async () => ({
  default: (await import("@/components/board/BoardPane")).BoardPane,
}));
const AndroidPane = lazy(async () => ({
  default: (await import("@/components/android/AndroidPane")).AndroidPane,
}));
const ProjectPane = lazy(async () => ({
  default: (await import("@/components/projects/ProjectPane")).ProjectPane,
}));
const ChatPane = lazy(async () => ({
  default: (await import("@/components/chat/ChatPane")).ChatPane,
}));
const CodebasePane = lazy(async () => ({
  default: (await import("@/components/codebase/Codebase")).CodebasePane,
}));
const BrainPane = lazy(async () => ({
  default: (await import("@/components/brain/Brain")).BrainPane,
}));
const DesignCanvas = lazy(async () => ({
  default: (await import("@/components/design/DesignCanvas")).DesignCanvas,
}));
const DockerPane = lazy(async () => ({
  default: (await import("@/components/docker/Docker")).DockerPane,
}));
const SlackPane = lazy(async () => ({
  default: (await import("@/components/slack/Slack")).SlackPane,
}));
const GrafanaPane = lazy(async () => ({
  default: (await import("@/components/grafana/Grafana")).GrafanaPane,
}));
const SlackAlertToasts = lazy(async () => ({
  default: (await import("@/components/slack/Slack")).SlackAlertToasts,
}));
const DesignSystemsModal = lazy(async () => ({
  default: (await import("@/components/design/DesignSystems")).DesignSystemsModal,
}));
const AssetStylesModal = lazy(async () => ({
  default: (await import("@/components/assets/AssetStyles")).AssetStylesModal,
}));
const GameStylesModal = lazy(async () => ({
  default: (await import("@/components/game/GameStyles")).GameStylesModal,
}));
const NewAutomationModal = lazy(async () => ({
  default: (await import("@/components/automations/NewAutomation")).NewAutomationModal,
}));
const NewSessionModal = lazy(async () => ({
  default: (await import("@/components/chat/NewSession")).NewSessionModal,
}));
const SessionSettings = lazy(async () => ({
  default: (await import("@/components/chat/SessionSettings")).SessionSettings,
}));
const Settings = lazy(async () => ({
  default: (await import("@/components/settings/Settings")).Settings,
}));
const SetupWizard = lazy(async () => ({
  default: (await import("@/components/settings/SetupWizard")).SetupWizard,
}));
const VmWorkspace = lazy(async () => ({
  default: (await import("@/components/guest/VmWorkspace")).VmWorkspace,
}));
const IdeChat = lazy(async () => ({
  default: (await import("@/components/workspace/IdeChat")).IdeChat,
}));
const MobileShell = lazy(async () => ({
  default: (await import("@/components/layout/MobileShell")).MobileShell,
}));

/** Tell the open editor, or drop another agent's cached files so they reload when it opens. */
function noteWorkspaceChanged(
  change: { sessionId: string; paths?: string[]; agent?: boolean },
  selected: boolean,
) {
  const { sessionId, paths, agent } = change;
  if (!selected) forgetWorkspaceFiles(sessionId, paths);
  window.dispatchEvent(
    new CustomEvent("locus:workspace-changed", { detail: { sessionId, paths, agent } }),
  );
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState, (initial) => ({
    ...initial,
    interfaceMode: loadInterfaceMode(),
    dismissedInbox: loadDismissedInbox(),
  }));
  useEffect(() => saveDismissedInbox(state.dismissedInbox), [state.dismissedInbox]);
  const [shell, setShell] = useState<UiShell>(() => resolveUiShell());
  useBackgroundUpdateCheck({
    enabled: Boolean(state.config) && shell !== "mobile" && !phoneToken(),
    checkForUpdates: state.config?.checkForUpdates,
  });
  const [chatSlot, setChatSlot] = useState<HTMLDivElement | null>(null);
  const [shellReady, setShellReady] = useState(false);
  const [readyForShell, setReadyForShell] = useState(shell);
  const [slackToasts, setSlackToasts] = useState<SlackActivityItem[]>([]);
  const markShellReady = useCallback(() => setShellReady(true), []);
  if (readyForShell !== shell) {
    setReadyForShell(shell);
    setShellReady(false);
  }

  const selectedRef = useRef(state.selectedId);
  const sessionsRef = useRef(state.sessions);
  const sectionRef = useRef(state.section);
  const selectedAutomationRef = useRef(state.selectedAutomationId);
  const automationsRef = useRef(state.automations);
  const configRef = useRef(state.config);
  const workspaceSectionRef = useRef(state.section);
  const workspaceEnterRef = useRef<"forward" | "back" | null>(null);
  const seenGatesRef = useRef(new Set<string>());
  const slackActivityIdsRef = useRef(new Set<string>());
  const slackActivityBootstrappedRef = useRef(false);
  const slackActivityOpenRef = useRef(state.slackActivityOpen);
  const slackActivityRef = useRef(state.slackActivity);
  const slackStatusRef = useRef(state.slackStatus);
  const slackConversationsRef = useRef(state.slackConversations);
  const selectedSlackChannelRef = useRef(state.selectedSlackChannelId);
  const retryBootRef = useRef<() => void>(() => undefined);
  selectedRef.current = state.selectedId;
  sessionsRef.current = state.sessions;
  sectionRef.current = state.section;
  selectedAutomationRef.current = state.selectedAutomationId;
  automationsRef.current = state.automations;
  configRef.current = state.config;
  slackActivityOpenRef.current = state.slackActivityOpen;
  slackActivityRef.current = state.slackActivity;
  slackStatusRef.current = state.slackStatus;
  slackConversationsRef.current = state.slackConversations;
  selectedSlackChannelRef.current = state.selectedSlackChannelId;

  const selectedListView = Boolean(
    state.selectedId &&
    state.sessions.some((row) => row.id === state.selectedId && isSessionListView(row)),
  );
  useEffect(() => {
    const id = state.selectedId;
    if (!id || !selectedListView) return;
    let cancelled = false;
    void api
      .session(id)
      .then((session) => {
        if (!cancelled) dispatch({ type: "session", session });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [state.selectedId, selectedListView]);

  function rememberSlackActivity(item: SlackActivityItem) {
    for (const id of slackActivityDedupIds(item)) slackActivityIdsRef.current.add(id);
  }

  function fireSlackAlert(item: SlackActivityItem) {
    if (!shouldFireSlackAlert(item)) return;
    if (
      !desktopNotifyAllowed(configRef.current, "slack") ||
      !shouldNotifySlackActivity({
        hidden: typeof document !== "undefined" && document.hidden,
        section: sectionRef.current,
        activityOpen: slackActivityOpenRef.current,
        selectedChannelId: selectedSlackChannelRef.current,
        itemChannelId: item.channelId,
      })
    ) {
      return;
    }
    const names = slackActivityMentionNames(slackStatusRef.current);
    const body = slackAlertBody(item, names);
    notifyTurnDone(slackActivityHeadline(item), body, true);
    setSlackToasts((rows) => [item, ...rows.filter((row) => row.id !== item.id)].slice(0, 3));
    window.setTimeout(() => {
      setSlackToasts((rows) => rows.filter((row) => row.id !== item.id));
    }, 8000);
  }

  useEffect(() => {
    let cancelled = false;

    async function loadSnapshot() {
      const [
        config,
        sessions,
        vms,
        health,
        automations,
        boards,
        projects,
        runs,
        repos,
        containersSnap,
        designCatalog,
        assetCatalog,
        gameCatalog,
        setup,
      ] = await Promise.all([
        api.config(),
        api.sessions(),
        api.vms(),
        api.health(),
        api.automations(),
        api.boards().catch(() => []),
        api.projects().catch(() => []),
        api.automationRuns(undefined, { limit: 500 }),
        api.repos().catch(() => []),
        api.dockerContainers().catch(() => ({ kind: "mock" as const, containers: [] })),
        api.designSystems().catch(() => ({ systems: [], builtins: [], defaultId: undefined })),
        api.assetStyles().catch(() => ({ styles: [], defaultId: undefined })),
        api.gameStyles().catch(() => ({ styles: [], defaultId: undefined })),
        api.setup().catch(() => null),
      ]);
      if (cancelled) return;
      applyTheme(configuredTheme(config), config.customThemes ?? []);
      applyChatDensity(config.chatDensity);
      dispatch({
        type: "hydrate",
        config: {
          ...config,
          defaultDesignSystemId: config.defaultDesignSystemId ?? designCatalog.defaultId,
          defaultAssetStyleId: config.defaultAssetStyleId ?? assetCatalog.defaultId,
          defaultGameStyleId: config.defaultGameStyleId ?? gameCatalog.defaultId,
        },
        sessions,
        vms,
        automations,
        boards,
        projects,
        runs,
        repos,
        containers: containersSnap.containers,
        designSystems: designCatalog.systems,
        assetStyles: assetCatalog.styles,
        gameStyles: gameCatalog.styles,
        hypervisorKind: health.hypervisor === "qemu" ? "qemu" : "mock",
        dockerKind: health.docker === "docker" ? "docker" : "mock",
        dockerReady: health.docker === "docker" && health.dockerReady !== false,
        setup: setup ?? undefined,
      });
      seenGatesRef.current = new Set(
        sessions.flatMap((session) =>
          needsYouKeys(session).map((key) => seenGateKey(session.id, key)),
        ),
      );
      dispatch({ type: "error", error: null });
      void api
        .refreshCursorCli()
        .then((result) => {
          if (cancelled || !result?.changed) return;
          dispatch({ type: "config", config: result.config });
        })
        .catch(() => undefined);
      void api
        .brainStatus()
        .then((brain) => {
          if (!cancelled) dispatch({ type: "brain", brain });
        })
        .catch(() => undefined);
    }

    async function resyncLive() {
      try {
        const [sessions, vms, containersSnap] = await Promise.all([
          api.sessions(),
          api.vms(),
          api.dockerContainers().catch(() => ({ kind: "mock" as const, containers: [] })),
        ]);
        if (cancelled) return;
        dispatch({ type: "sessions", sessions });
        dispatch({ type: "vms", vms });
        dispatch({ type: "containers", containers: containersSnap.containers });
        const id = selectedRef.current;
        if (!id) return;
        const session = await api.session(id);
        if (!cancelled) dispatch({ type: "session", session });
      } catch {
        /* keep the last snapshot until the next reconnect */
      }
    }

    async function boot() {
      const delays = [0, 600, 1_500, 3_500];
      for (let i = 0; i < delays.length; i++) {
        if (cancelled) return;
        if (delays[i]) await sleep(delays[i]!);
        try {
          await loadSnapshot();
          return;
        } catch (err) {
          if (!cancelled)
            dispatch({ type: "error", error: err instanceof Error ? err.message : "offline" });
        }
      }
    }

    void boot();
    retryBootRef.current = () => {
      dispatch({ type: "error", error: null });
      retryEvents();
      void loadSnapshot().catch((err) => {
        dispatch({ type: "error", error: err instanceof Error ? err.message : "offline" });
      });
    };
    const stream = createStreamBatcher((chunks) => {
      for (const chunk of chunks) {
        dispatch({
          type: chunk.kind,
          sessionId: chunk.sessionId,
          messageId: chunk.messageId,
          delta: chunk.delta,
        });
      }
    });
    const stop = connectEvents(
      (event) => {
        if (event.type === "chat.delta" || event.type === "chat.thinkingDelta") {
          stream.push({
            kind: event.type === "chat.delta" ? "delta" : "thinkingDelta",
            sessionId: event.sessionId,
            messageId: event.messageId,
            delta: event.delta,
          });
          return;
        }
        // Apply buffered tokens before any other event for that session, so order holds.
        if (event.type === "session.updated") stream.flushSession(event.session.id);
        else if (event.type === "session.deleted") stream.flushSession(event.id);
        else if ("sessionId" in event && typeof event.sessionId === "string") {
          stream.flushSession(event.sessionId);
        }
        switch (event.type) {
          case "session.updated": {
            const prev = seenGatesRef.current;
            const sid = event.session.id;
            if (!event.session.needsHuman?.trim()) prev.delete(seenGateKey(sid, `h:${sid}`));
            // Call ids repeat across parallel attempts (`call_0`), so remember gates per chat.
            const fresh = needsYouKeys(event.session).filter(
              (key) => !prev.has(seenGateKey(sid, key)),
            );
            for (const key of needsYouKeys(event.session)) prev.add(seenGateKey(sid, key));
            dispatch({ type: "session", session: event.session });
            if (
              fresh.length &&
              !event.session.automationId &&
              shouldNotifyNeedsYou(event.session.id, selectedRef.current, windowInBackground())
            ) {
              if (shouldMarkUnread(event.session.id, selectedRef.current)) {
                dispatch({ type: "unread", id: event.session.id });
              }
              const sessionId = event.session.id;
              showNeedsYouNotice(
                needsYouNotice(event.session, fresh),
                !chatPreference<string[]>("muted", []).includes(event.session.id) &&
                  desktopNotifyAllowed(configRef.current, "needsYou"),
                () => {
                  dispatch({ type: "select", id: sessionId });
                  dispatch({ type: "inbox", open: false });
                },
              );
            }
            break;
          }
          case "session.deleted":
            dispatch({ type: "deleted", id: event.id });
            break;
          case "vm.updated":
            dispatch({ type: "vm", vm: event.vm });
            break;
          case "chat.message":
            dispatch({
              type: "message",
              sessionId: event.sessionId,
              message: event.message,
            });
            break;
          case "chat.thinking":
            dispatch({
              type: "thinking",
              sessionId: event.sessionId,
              snippet: event.snippet,
            });
            break;
          case "chat.status":
            dispatch({ type: "turnStatus", sessionId: event.sessionId, status: event.status });
            break;
          case "clone.progress":
            dispatch({
              type: "cloneProgress",
              sessionId: event.sessionId,
              progress: event.clear
                ? null
                : {
                    percent: event.percent,
                    phase: event.phase,
                    done: event.done,
                    phasePercent: event.phasePercent,
                    received: event.received,
                    total: event.total,
                    size: event.size,
                    rate: event.rate,
                  },
            });
            break;
          case "image.progress":
            dispatch({
              type: "imageProgress",
              sessionId: event.sessionId,
              progress: event.clear
                ? null
                : {
                    percent: event.percent,
                    phase: event.phase,
                    done: event.done,
                    step: event.step,
                    total: event.total,
                    cached: event.cached,
                    detail: event.detail,
                  },
            });
            break;
          case "boot.progress":
            dispatch({
              type: "bootProgress",
              sessionId: event.sessionId,
              progress: event.progress,
            });
            break;
          case "qemu.install.progress":
            dispatch({
              type: "qemuInstall",
              progress: event.clear
                ? null
                : {
                    phase: event.phase,
                    log: event.log,
                    percent: event.percent,
                    done: event.done,
                    error: event.error,
                  },
            });
            break;
          case "canvas.updated":
            dispatch({ type: "canvas", sessionId: event.sessionId, html: event.html });
            break;
          case "game.feedback":
            window.dispatchEvent(
              new CustomEvent("locus:game-feedback", { detail: { sessionId: event.sessionId } }),
            );
            break;
          case "workspace.changed":
            noteWorkspaceChanged(event, event.sessionId === selectedRef.current);
            break;
          case "tool.overlay":
            dispatch({ type: "overlay", overlay: event });
            break;
          case "tool.updated": {
            const call = event.toolCall;
            dispatch({ type: "toolCall", sessionId: event.sessionId, toolCall: call });
            if (!call.finishedAt || call.error) break;
            if (!isWorkspaceWriteTool(call.name)) break;
            const session = sessionsRef.current.find((row) => row.id === event.sessionId);
            const written = workspacePathsFromTool(
              call.name,
              call.arguments ?? {},
              call.result,
              session?.hostDir,
            );
            const selected = event.sessionId === selectedRef.current;
            if (written.length) {
              noteWorkspaceChanged(
                { sessionId: event.sessionId, paths: written, agent: true },
                selected,
              );
            }
            if (!selected) break;
            const follow = workspaceFollowFromTool(
              call.name,
              call.arguments ?? {},
              call.result,
              session?.hostDir,
            );
            if (!follow) break;
            dispatch({
              type: "openWorkspace",
              open: {
                sessionId: event.sessionId,
                path: follow.path,
                line: follow.line,
                follow: true,
                at: Date.now(),
              },
            });
            break;
          }
          case "chat.done": {
            dispatch({ type: "thinking", sessionId: event.sessionId, snippet: "" });
            dispatch({ type: "turnStatus", sessionId: event.sessionId, status: "" });
            const selectedId = selectedRef.current;
            const session = sessionsRef.current.find((s) => s.id === event.sessionId);
            if (shouldMarkUnread(event.sessionId, selectedId)) {
              dispatch({ type: "unread", id: event.sessionId });
            }
            if (
              !session?.automationId &&
              shouldNotifyTurn(event.sessionId, selectedId, windowInBackground())
            ) {
              const title = session?.title ?? "Agent";
              const doneId = event.sessionId;
              notifyTurnDone(
                title,
                "Turn finished",
                !chatPreference<string[]>("muted", []).includes(event.sessionId) &&
                  desktopNotifyAllowed(configRef.current, "agents"),
                () => dispatch({ type: "select", id: doneId }),
              );
            }
            break;
          }
          case "automation.updated":
            dispatch({ type: "automation", automation: event.automation });
            break;
          case "automation.deleted":
            dispatch({ type: "automationDeleted", id: event.id });
            break;
          case "theme.updated":
            dispatch({
              type: "themeUpdated",
              theme: event.theme,
              customThemes: event.customThemes,
              themePreferences: event.themePreferences,
            });
            break;
          case "board.updated":
            dispatch({ type: "board", board: event.board });
            break;
          case "board.deleted":
            forgetBoard(event.id);
            dispatch({ type: "boardDeleted", id: event.id });
            break;
          case "project.updated":
            dispatch({ type: "project", project: event.project });
            break;
          case "project.deleted":
            dispatch({ type: "projectDeleted", id: event.id });
            break;
          case "brain.updated":
            dispatch({ type: "brain", brain: event.brain });
            break;
          case "automation.run":
            dispatch({ type: "run", run: event.run });
            if (isFinishedAutomationRun(event.run.status)) {
              if (isTestWebhookSkip(event.run)) break;
              const automationId = event.run.automationId;
              if (
                shouldMarkAutomationUnread(
                  automationId,
                  selectedAutomationRef.current,
                  sectionRef.current,
                )
              ) {
                dispatch({ type: "unreadAutomation", id: automationId });
              }
              if (
                shouldNotifyAutomationOutcome(
                  event.run,
                  Boolean(configRef.current?.notifyAutomationsFailedOnly),
                ) &&
                shouldNotifyAutomationRun(
                  automationId,
                  selectedAutomationRef.current,
                  sectionRef.current,
                  document.hidden,
                )
              ) {
                const name =
                  automationsRef.current.find((a) => a.id === automationId)?.name ?? "Job";
                notifyTurnDone(
                  name,
                  `Run ${event.run.status}`,
                  desktopNotifyAllowed(configRef.current, "automations"),
                );
              }
            }
            break;
          case "repo.updated":
            dispatch({ type: "repo", repo: event.repo });
            break;
          case "repo.deleted":
            dispatch({ type: "repoDeleted", id: event.id });
            break;
          case "pull.updated":
            if ("files" in event.pull) dispatch({ type: "pull", pull: event.pull });
            break;
          case "issue.updated":
            if ("comments" in event.issue) dispatch({ type: "issue", issue: event.issue });
            break;
          case "slack.status":
            dispatch({
              type: "slackStatus",
              status: {
                connected: event.connected,
                socket: event.socket,
                teamId: event.teamId,
                teamName: event.teamName,
                userId: event.userId,
                userName: event.userName,
                avatarUrl: event.avatarUrl,
                canPostAsBot: event.canPostAsBot,
              },
            });
            break;
          case "slack.channel":
            dispatch({ type: "slackChannel", conversation: event.conversation });
            break;
          case "slack.message": {
            dispatch({ type: "slackMessage", message: event.message });
            const channel = slackConversationsRef.current.find(
              (row) => row.id === event.message.channelId,
            );
            const item = slackMessageActivityItem(
              event.message,
              slackStatusRef.current?.userId,
              channel?.name,
              channel?.kind,
            );
            if (item && !slackActivityIdsRef.current.has(item.id)) {
              rememberSlackActivity(item);
              const items = [item, ...slackActivityRef.current.filter((row) => row.id !== item.id)];
              dispatch({
                type: "slackActivity",
                items,
                unseen: slackActivityOpenRef.current ? false : true,
              });
              fireSlackAlert(item);
            }
            break;
          }
          case "slack.run":
            break;
          default:
            break;
        }
      },
      (connected) => {
        dispatch({ type: "connected", connected });
        if (!connected) return;
        if (configRef.current) void resyncLive();
        else
          void loadSnapshot().catch((err) => {
            if (!cancelled)
              dispatch({ type: "error", error: err instanceof Error ? err.message : "offline" });
          });
      },
    );
    return () => {
      cancelled = true;
      stop();
      stream.dispose();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadActivity() {
      try {
        const status = await api.slackStatus();
        if (cancelled) return;
        dispatch({ type: "slackStatus", status });
        if (!status.connected) {
          slackActivityBootstrappedRef.current = false;
          slackActivityIdsRef.current = new Set();
          dispatch({ type: "slackActivity", items: [], unseen: false });
          return;
        }
        const items = await api.slackActivity();
        if (cancelled) return;
        const fresh = newSlackActivityItems(
          slackActivityBootstrappedRef.current,
          slackActivityIdsRef.current,
          items,
        );
        slackActivityBootstrappedRef.current = true;
        for (const item of items) rememberSlackActivity(item);
        dispatch({
          type: "slackActivity",
          items,
          unseen: slackActivityOpenRef.current ? false : fresh.length > 0 ? true : undefined,
        });
        for (const item of fresh) {
          fireSlackAlert(item);
        }
      } catch {
        /* Slack is optional until Sign in succeeds */
      }
    }
    void loadActivity();
    const timer = window.setInterval(() => void loadActivity(), 20_000);
    const onVis = () => {
      if (document.hidden) return;
      void loadActivity();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [dispatch]);

  const ambient = ambientCounts(state.sessions, state.boards, state.brain, state.dismissedInbox);
  useEffect(() => {
    document.title = locusWindowTitle({
      needsYou: ambient.needsYou,
      unread: state.unreadIds.length,
    });
  }, [ambient.needsYou, state.unreadIds]);

  // Desktop shell: tray menu + dock/taskbar badge keep the counts visible in the background.
  useEffect(() => {
    desktopBridge()?.setAmbientStatus?.(ambient);
  }, [ambient.running, ambient.needsYou]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const subscribe = desktopBridge()?.onAmbientAction;
    if (!subscribe) return;
    return subscribe((payload) => {
      void runAmbientAction(payload, {
        dispatch,
        resolveApproval: (sessionId, callId, decision) =>
          api.resolveApproval(sessionId, callId, decision),
        onError: (err, decision) =>
          showErrorNotice(err, decision === "approved" ? "Could not approve" : "Could not deny"),
        startQuickChat: async (prompt) => {
          const config = configRef.current;
          if (!config) {
            showErrorNotice(null, "Locus is still loading. Try quick chat again in a moment.");
            return;
          }
          try {
            const session = await startQuickChat({ config, prompt });
            dispatch({ type: "session", session });
            dispatch({ type: "select", id: session.id });
            dispatch({ type: "inbox", open: false });
          } catch (err) {
            showErrorNotice(err, "Could not start quick chat");
          }
        },
      });
    });
  }, [dispatch]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (matchModKey(e, "n")) {
        e.preventDefault();
        if (state.section === "settings" || state.section === "reviews") return;
        if (state.section === "automations") dispatch({ type: "newAutomation", open: true });
        else if (state.section === "board") dispatch({ type: "selectBoard", id: null });
        else if (state.section === "project") dispatch({ type: "selectProject", id: null });
        else if (
          state.section === "design" ||
          state.section === "games" ||
          state.section === "assets" ||
          state.section === "ide"
        )
          dispatch({ type: "select", id: null });
        else if (state.section === "codebase") {
          const repo = state.repos.find((row) => row.id === state.selectedRepoId);
          if (repo) {
            dispatch({
              type: "new",
              open: true,
              repoId: repo.id,
              repoUrl: repo.checkout.url,
              repoRef: repo.checkout.ref,
            });
          } else {
            showLinkRepo(true);
          }
        } else dispatch({ type: "select", id: null });
      }
      if (matchModKey(e, ",")) {
        e.preventDefault();
        if (state.section === "reviews") {
          void flushSettings().then((ok) => {
            if (ok) dispatch({ type: "settings", open: true });
          });
        } else dispatch({ type: "settings", open: true });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.section, state.selectedRepoId, state.repos]);

  const appliedTheme = useConfiguredTheme(state.config, activeWorkspaceThemeKey(state));
  const workspaceAccent = activeWorkspaceAccent(state);
  useEffect(() => applyWorkspaceAccent(workspaceAccent), [workspaceAccent]);
  const themeOverlays = state.config?.themePreferences?.overlays;
  useEffect(() => setThemeOverlays(themeOverlays), [themeOverlays]);
  const themeOverlayIds = useThemeOverlayIds(state, appliedTheme);
  useEffect(() => applyThemeOverlays(themeOverlayIds), [themeOverlayIds]);

  useEffect(() => {
    if (state.section === "settings") {
      applyEditorPrefs(
        state.config?.editorFontSize,
        state.config?.formatOnSave !== false,
        state.config?.showMinimap !== false,
      );
      return;
    }
    const system = window.matchMedia?.("(prefers-color-scheme: dark)");
    const sync = () =>
      applyTheme(
        chatPreference("desk", { followTheme: false }).followTheme
          ? system?.matches
            ? "ember"
            : "daybreak"
          : appliedTheme,
        state.config?.customThemes ?? [],
      );
    sync();
    system?.addEventListener?.("change", sync);
    window.addEventListener("locus-chat-settings", sync);

    applyChatDensity(state.config?.chatDensity);
    applyEditorPrefs(
      state.config?.editorFontSize,
      state.config?.formatOnSave !== false,
      state.config?.showMinimap !== false,
    );
    return () => {
      system?.removeEventListener?.("change", sync);
      window.removeEventListener("locus-chat-settings", sync);
    };
  }, [
    appliedTheme,
    state.config?.customThemes,
    state.config?.chatDensity,
    state.config?.editorFontSize,
    state.config?.formatOnSave,
    state.config?.showMinimap,
    state.section,
  ]);

  useEffect(() => {
    if (state.section !== "docker") return;
    let cancelled = false;
    async function refresh() {
      try {
        const snapshot = await api.dockerContainers();
        if (!cancelled) dispatch({ type: "containers", containers: snapshot.containers });
      } catch {
        /* keep the last snapshot */
      }
      if (typeof api.dockerSwarm === "function") {
        try {
          const swarm = await api.dockerSwarm();
          if (!cancelled) {
            dispatch({
              type: "dockerSwarm",
              swarm: {
                info: swarm.info,
                nodes: swarm.nodes,
                services: swarm.services,
                stacks: swarm.stacks,
              },
            });
          }
        } catch {
          /* keep the last snapshot */
        }
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [state.section]);

  const selected = state.sessions.find((s) => s.id === state.selectedId);
  const designSelected = selected && isDesignSession(selected) ? selected : undefined;
  const gameSelected =
    selected &&
    (isGameSession(selected) ||
      isUnityProjectSession(selected) ||
      isGodotProjectSession(selected) ||
      isUnrealProjectSession(selected))
      ? selected
      : undefined;
  const assetSelected =
    selected && (isAssetSession(selected) || isBlenderProjectSession(selected))
      ? selected
      : undefined;
  const ideSelected = selected && isIdeSession(selected) ? selected : undefined;
  const agentSelected =
    selected &&
    !isDesignSession(selected) &&
    !isGameSession(selected) &&
    !isUnityProjectSession(selected) &&
    !isGodotProjectSession(selected) &&
    !isUnrealProjectSession(selected) &&
    !isAssetSession(selected) &&
    !isBlenderProjectSession(selected) &&
    !isIdeSession(selected) &&
    !isBoardSession(selected) &&
    !isProjectSession(selected)
      ? selected
      : undefined;
  if (workspaceSectionRef.current !== state.section) {
    workspaceEnterRef.current = sectionEnter(workspaceSectionRef.current, state.section);
    workspaceSectionRef.current = state.section;
  }

  const booting = !state.config || !shellReady;
  const productMode = parseProductMode(state.config?.productMode);

  return (
    <Store.Provider value={{ state, dispatch }}>
      <CloseGuard />
      <DialogHost />
      <PlanUsageModal />
      <NoticeBanner />
      {booting ? <BootScreen onRetry={() => retryBootRef.current()} /> : null}
      {state.productModeTransition ? (
        <ProductModeTransition transition={state.productModeTransition} />
      ) : null}
      {state.config && shell === "mobile" ? (
        <Suspense fallback={null}>
          <BootReveal onReady={markShellReady}>
            <MobileShell onShell={setShell} />
          </BootReveal>
        </Suspense>
      ) : state.config ? (
        <div className="desktop-shell" data-product-mode={productMode}>
          {phoneToken() ? (
            <div className="phone-layout-bar" data-testid="phone-layout-bar">
              <p>This pairing is using the desktop layout.</p>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setUiShell("mobile");
                  setShell("mobile");
                }}
              >
                Use phone layout
              </button>
            </div>
          ) : null}
          <nav className="skip-links" aria-label="Skip">
            <a href="#main-workspace">Skip to workspace</a>
            <a href="#chat-pane">Skip to chat</a>
            <a href="#files-pane">
              {state.section === "ide" ||
              (state.section === "agents" &&
                agentSelected &&
                productMode === "developer" &&
                sessionRuntime(agentSelected) === "host")
                ? "Skip to files"
                : "Skip to companion pane"}
            </a>
          </nav>
          <div className={`app ${state.collapsed ? "collapsed" : ""}`}>
            <Sidebar />
            <main className="workspace" id="main-workspace" tabIndex={-1}>
              <WorkspaceStage
                key={state.inboxOpen ? "inbox" : state.section}
                section={state.section}
                enter={workspaceEnterRef.current}
              >
                {state.section === "settings" ||
                state.section === "reviews" ||
                state.inboxOpen ? null : (
                  <Topbar chatSlotRef={setChatSlot} />
                )}
                <Suspense fallback={<WorkspaceLoading />}>
                  <BootReveal onReady={markShellReady}>
                    {state.inboxOpen ? (
                      <InboxPane />
                    ) : state.section === "settings" || state.section === "reviews" ? (
                      <Settings />
                    ) : state.section === "automations" ? (
                      <AutomationsPane />
                    ) : state.section === "codebase" ? (
                      <CodebasePane />
                    ) : state.section === "brain" ? (
                      <BrainPane />
                    ) : state.section === "slack" ? (
                      <SlackPane />
                    ) : state.section === "grafana" ? (
                      <GrafanaPane />
                    ) : state.section === "docker" ? (
                      <DockerPane />
                    ) : state.section === "android" ? (
                      <AndroidPane key={state.selectedId ?? "new"} />
                    ) : state.section === "board" ? (
                      <BoardPane />
                    ) : state.section === "project" ? (
                      <ProjectPane />
                    ) : state.section === "design" ? (
                      designSelected ? (
                        <>
                          <WorkspaceBody
                            variant="design"
                            collapsed={state.vmCollapsed}
                            topbarToggle
                            chat={<ChatPane chatSlot={chatSlot} />}
                            preview={<DesignCanvas />}
                          />
                          <ArtifactDrawer session={designSelected} />
                        </>
                      ) : (
                        <DesignEmpty />
                      )
                    ) : state.section === "games" ? (
                      gameSelected ? (
                        <>
                          <WorkspaceBody
                            variant="design"
                            collapsed={state.vmCollapsed}
                            topbarToggle
                            chat={<ChatPane chatSlot={chatSlot} />}
                            preview={
                              isGodotProjectSession(gameSelected) ? (
                                <GodotProjectPanel sessionId={gameSelected.id} />
                              ) : isUnrealProjectSession(gameSelected) ? (
                                <UnrealProjectPanel sessionId={gameSelected.id} />
                              ) : isUnityProjectSession(gameSelected) ? (
                                <UnityProjectPanel sessionId={gameSelected.id} />
                              ) : (
                                <DesignCanvas />
                              )
                            }
                          />
                          {isUnityProjectSession(gameSelected) ||
                          isGodotProjectSession(gameSelected) ||
                          isUnrealProjectSession(gameSelected) ? null : (
                            <ArtifactDrawer session={gameSelected} />
                          )}
                        </>
                      ) : (
                        <GameEmpty />
                      )
                    ) : state.section === "assets" ? (
                      assetSelected ? (
                        <>
                          <WorkspaceBody
                            variant="design"
                            collapsed={state.vmCollapsed}
                            topbarToggle
                            chat={<ChatPane chatSlot={chatSlot} />}
                            preview={
                              isBlenderProjectSession(assetSelected) ? (
                                <BlenderProjectPanel sessionId={assetSelected.id} />
                              ) : (
                                <DesignCanvas />
                              )
                            }
                          />
                          {isBlenderProjectSession(assetSelected) ? null : (
                            <ArtifactDrawer session={assetSelected} />
                          )}
                        </>
                      ) : (
                        <AssetEmpty />
                      )
                    ) : state.section === "ide" ? (
                      ideSelected ? (
                        <>
                          <WorkspaceBody
                            variant="ide"
                            collapsed={state.vmCollapsed}
                            chat={<IdeChat chatSlot={chatSlot} />}
                            preview={<HostWorkspace />}
                          />
                          <ArtifactDrawer session={ideSelected} />
                        </>
                      ) : (
                        <IdeEmpty />
                      )
                    ) : agentSelected ? (
                      <>
                        <WorkspaceBody
                          variant="agent"
                          collapsed={state.vmCollapsed}
                          topbarToggle
                          chat={<ChatPane chatSlot={chatSlot} />}
                          preview={
                            productMode === "swarm" ? (
                              <SwarmComputerPanel
                                screen={
                                  sessionRuntime(agentSelected) === "host" ? (
                                    <HostWorkspace embedded />
                                  ) : (
                                    <VmWorkspace embedded />
                                  )
                                }
                              />
                            ) : sessionRuntime(agentSelected) === "host" ? (
                              <HostWorkspace />
                            ) : (
                              <VmWorkspace />
                            )
                          }
                        />
                        <ArtifactDrawer session={agentSelected} />
                      </>
                    ) : (
                      <EmptyState />
                    )}
                  </BootReveal>
                </Suspense>
              </WorkspaceStage>
            </main>
          </div>
          <Suspense fallback={null}>
            {state.newOpen ? <NewSessionModal /> : null}
            {state.sessionSettingsOpen ? <SessionSettings /> : null}
            {state.designSystemsOpen ? <DesignSystemsModal /> : null}
            {state.assetStylesOpen ? <AssetStylesModal /> : null}
            {state.gameStylesOpen ? <GameStylesModal /> : null}
            {state.newAutomationOpen ? <NewAutomationModal /> : null}
            {state.setupOpen ? <SetupWizard /> : null}
          </Suspense>
          <SessionSwitcher />
          <FeatureChecklist />
          <Suspense fallback={null}>
            <SlackAlertToasts
              items={slackToasts}
              mentionNames={slackActivityMentionNames(state.slackStatus)}
              onOpen={async (item) => {
                if (state.section === "reviews" && !(await flushSettings())) return;
                setSlackToasts((rows) => rows.filter((row) => row.id !== item.id));
                dispatch({ type: "selectSlackChannel", id: item.channelId });
                if (item.kind === "mention" || item.kind === "thread") {
                  dispatch({ type: "slackThread", ts: item.threadTs || item.ts });
                }
              }}
              onDismiss={(id) => setSlackToasts((rows) => rows.filter((row) => row.id !== id))}
            />
          </Suspense>
        </div>
      ) : null}
    </Store.Provider>
  );
}
