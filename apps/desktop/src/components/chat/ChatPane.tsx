import { ContextDrops, contextMime } from "./ContextDrops";
import { useChatScroll } from "./useChatScroll";
import "@/components/brain/brain.css";
import { rememberBrainInbox } from "@/lib/brainViewPrefs";
import { jumpToLatestLabel, pinThreadToLatest } from "@/lib/threadScroll";
import { DraftOptions } from "./DraftOptions";
import { askConfirm } from "@/lib/dialog";
import { resolveContextWindow } from "@locus/shared";
import { rankedCommands } from "@/lib/chatReview";
import { CatchUp, DraftHints } from "./ChatReview";
import { retryFor, type ChatRetry } from "@/lib/chatDelivery";
import { attachmentDraft } from "@/lib/draftVault";
import { classifyPaste, suggestions } from "@/lib/chatTools";
import { estimateUsd, formatUsd } from "@locus/shared";
import { ChatDesk, defaults, type DeskPage, type Options } from "./ChatDesk";
import { LocalDictation } from "./LocalDictation";
import "./chat-ux.css";
import { SelectionActions, type DiscussionSeed } from "./ReplyActions";
import { useReviewReports } from "./useReviewReports";
import { DiscussionReport } from "./DiscussionReport";
import { Discussion } from "./Discussion";
import { ChatLibrary } from "./ChatLibrary";
import { ComposerStudio } from "./ComposerStudio";
import { LiveProgress } from "./ChatActivity";
import {
  pref,
  savePref,
  contextText,
  draftUsage,
  withContext,
  folderFiles,
  recoveries,
  positions,
  previousPrompt,
  type Pin,
} from "@/lib/chatWorkspace";
import { MAX_CHAT_ATTACHMENTS } from "@locus/shared";
import { ConversationDialog } from "./ConversationPanel";
import {
  ActivityContext,
  SearchContext,
  ConversationContext,
  readBookmarks,
  type ConversationPanel,
  type ActivityMode,
} from "./ConversationControls";
import { compareGroup } from "@locus/shared";
import { SubagentStatus } from "./SubagentCard";
import { currentSubagent, agentLabel } from "@/lib/chatSubagents";
import { UnityProjectPanel } from "@/components/game/UnityProjectPanel";
import { withRiskConfirm } from "@/lib/riskGate";
import { DockerDownSessionNotice } from "@/components/layout/DockerDownCallout";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
} from "react";
import {
  assetMentionItems,
  canLinkAssetSessions,
  filterHostSessionMentions,
  hostSessionMentionItems,
  insertHostSessionMention,
  canRewind,
  canClearChat,
  CLEAR_CHAT_CONFIRM,
  clusterChatThread,
  formatUsageHint,
  workerComputeUsd,
  isCanvasSession,
  isGameSession,
  isChatWaitingForGuest,
  operatorVisibleText,
  isHiddenChatMessage,
  isHumanDriving,
  isWaitingOnGuestStart,
  supersededGuestLifecycleIds,
  localModelWaitHint,
  localModelWaitLabel,
  chatInputError,
  fileMentionQuery,
  fileMentions,
  filterAssetMentions,
  firstOversizeAttachment,
  insertAssetMention,
  type HostSessionMentionItem,
  insertFileMention,
  lastUserMessage,
  latestCloneStartMessageId,
  latestImageBuildStartMessageId,
  CLONE_WAIT_STATUS,
  IMAGE_BUILD_WAIT_STATUS,
  isCloneWaiting,
  isImageBuildWaiting,
  composerOverflowCommands,
  mergeSkills,
  pendingPromptQueue,
  queueItemBadge,
  rewindTargets,
  resolveAssetMention,
  resolveUsageRates,
  sessionRuntime,
  sessionVision,
  sessionWebSearch,
  sessionLiveChrome,
  skillSlashName,
  subagentViewMessages,
  sessionDefaultSubagent,
  showThoughtTraces,
  parseAssetMentions,
  parseProductMode,
  parseSessionSurface,
  sessionDisplayName,
  validateSkill,
  workspaceRelFromToolPath,
  BUILTIN_SLASH_NAMES,
  type AgentSession,
  type AgentSkill,
  type AssetMentionItem,
  type ChatMessage,
  type SlashCommand,
  type SlashMenuItem,
  type SubagentLive,
} from "@locus/shared";
import { api, retryEvents } from "@/lib/api";
import { useDailySpendHint } from "@/lib/dailySpend";
import { runLocusFix } from "@/lib/locusFix";
import { showErrorNotice, showNotice } from "@/lib/notice";
import { askPrompt } from "@/lib/dialog";
import { configForSave } from "@/lib/configPersist";
import {
  attachmentFiles,
  filesToAttachments,
  filesFromDataTransfer,
  composerFilesFromClipboard,
} from "@/lib/attachments";
import { applyComposerChipKey, applyComposerPaste, splitComposerFiles } from "@/lib/composerPaste";
import {
  chatPostBody,
  turnProgress,
  editablePromptText,
  DROPPED_CHAT_ERROR,
  echoUserMessage,
  awaitingApproval,
  turnAnnouncement,
  outboundPromptLanded,
  recoverDroppedChat,
  resolveComposerIntent,
} from "@/lib/chatTurn";
import { CHAT_RECOVERY_TIMEOUT_MS } from "@/lib/net";
import { turnDiffByAssistantId } from "@/lib/artifacts";
import { latestTurnOutcome, splitUsageText, worktreeMergeParent } from "@/lib/turnOutcome";
import { saveLastAgent } from "@/lib/lastAgent";
import { chatFindHits, stepChatFindIndex } from "@/lib/chatFind";
import { visitMarkerId } from "@/lib/chatNewMarker";
import { openSettings, useStore } from "@/state/store";
import type { SettingsTab } from "@/lib/settingsNav";
import { SampleRetryCard } from "./SampleRetryCard";
import { CompareBanner } from "./CompareBanner";
import { BoundReposBar } from "./BoundReposBar";
import { FeatureNudge } from "@/components/layout/FeatureNudge";
import { ConfirmModal } from "@/components/layout/ConfirmModal";
import { Tooltip } from "@/components/layout/Tooltip";
import {
  readLiveComposerDraft as readDraft,
  resetComposerDrafts,
  clearAllComposerDrafts,
  clearComposerDraft,
  writeLiveComposerDraft as writeDraft,
} from "@/lib/composerDrafts";
import {
  IconClose,
  IconPlay,
  IconReturn,
  IconSend,
  IconStop,
  IconMore,
} from "@/components/layout/Icons";
import { SearchField } from "@/components/layout/SearchField";
import {
  ComposerAddButton,
  ComposerFileThumbs,
  ComposerTextarea,
  mergeComposerFiles,
} from "./ComposerFiles";
import { ModelPicker } from "@/components/settings/ModelPicker";
import { supersededPlainErrorIds } from "@/lib/automations";
import { SubagentPicker } from "./SubagentPicker";
import { ContextMeter } from "./ContextMeter";
import { PlanCard } from "./PlanCard";
import { MenuItem, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { SlashMenu } from "./SlashMenu";
import { FileMentionMenu } from "./FileMentionMenu";
import { AssetMentionMenu } from "./AssetMentionMenu";
import { TeammateMentionMenu } from "./TeammateMentionMenu";
import {
  filterTeammateMentions,
  insertTeammateMention,
  teammateMentionItems,
  type TeammateMentionItem,
} from "@/lib/teammateMention";
import { ChatThread, hasOpenTool, isBlankAssistant } from "./ChatThread";

const NO_MESSAGES: ChatMessage[] = [];
const NO_SESSIONS: AgentSession[] = [];
const NO_HITS: string[] = [];
const NO_TURN_DIFFS: ReturnType<typeof turnDiffByAssistantId> = new Map();

function forgetDraft(id: string | undefined) {
  writeDraft(id, { text: "", files: [] }, "clear");
}

export { resetComposerDrafts };

export function ChatPane({ chatSlot }: { chatSlot?: HTMLDivElement | null }) {
  const { state, dispatch } = useStore();
  const session = state.sessions.find((s) => s.id === state.selectedId);
  const swarmMode =
    parseProductMode(state.config?.productMode) === "swarm" ||
    parseSessionSurface(session?.surface) === "swarm";
  const thoughtTraces = showThoughtTraces({
    surface: session?.surface,
    productMode: state.config?.productMode,
  });
  const sessionId = session?.id;
  const ephemeral = !!session?.chatLibrary?.temporary;
  const [text, setText] = useState(() => readDraft(sessionId, ephemeral).text);
  const [busy, setBusy] = useState(false);
  const [page, show] = useState<DeskPage | null>(null);
  const [artifact, choose] = useState("");

  const [drag, setDrag] = useState(false);
  const [options, setOptions] = useState<Options>(() => ({
    ...defaults,
    ...pref("desk", {}),
    focus: false,
  }));
  function change(next: Partial<Options>) {
    const updated = { ...options, ...next };
    setOptions(updated);
    if (!savePref("desk", updated)) {
      setSendError("Could not save chat settings.");
    }
    if (next.restoreText === false) clearAllComposerDrafts();
    if (next.followTheme !== undefined) window.dispatchEvent(new Event("locus-chat-settings"));
  }
  const previousStatus = useRef({ id: sessionId, status: session?.status });
  useEffect(() => {
    if (
      options.sound &&
      !pref<string[]>("muted", []).includes(sessionId ?? "") &&
      previousStatus.current.id === sessionId &&
      previousStatus.current.status === "running" &&
      session?.status === "idle" &&
      window.AudioContext
    ) {
      const ctx = new AudioContext(),
        tone = ctx.createOscillator(),
        vol = ctx.createGain();
      tone.frequency.value = 650;
      vol.gain.value = 0.05;
      vol.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      tone.connect(vol).connect(ctx.destination);
      tone.onended = () => void ctx.close();
      tone.start();
      tone.stop(ctx.currentTime + 0.35);
    }
    previousStatus.current = { id: sessionId, status: session?.status };
  }, [sessionId, session?.status, options.sound]);
  const thread = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const turnAction = useRef(false);

  const [recording, setRecording] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionHits, setMentionHits] = useState<import("@/lib/api").WorkspaceIndexHit[]>([]);
  const [teammateHits, setTeammateHits] = useState<TeammateMentionItem[]>([]);
  const [assetHits, setAssetHits] = useState<Array<AssetMentionItem | HostSessionMentionItem>>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [repoSkills, setRepoSkills] = useState<AgentSkill[]>([]);
  const [files, setFiles] = useState<File[]>(() => readDraft(sessionId, ephemeral).files);
  const [sendError, setSendError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { kind: "undo"; checkpointId?: string }
    | { kind: "clear" }
    | { kind: "retry" }
    | { kind: "edit"; content: string; plan: boolean; files: File[] }
  >(null);
  /** Composer holds the last user message for editing; sending replaces that turn. */
  const [editing, setEditing] = useState<{ messageId: string } | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [outbound, setOutbound] = useState<ChatMessage | null>(null);
  const [openSubagent, setOpenSubagent] = useState<SubagentLive | null>(null);
  const [panel, setPanel] = useState<ConversationPanel | null>(null);
  const [marks, setMarks] = useState<string[]>(() => readBookmarks(sessionId));
  const [mode, setMode] = useState<ActivityMode>(() => pref("mode", "Clean"));
  const [compact, setCompact] = useState(() => pref("compact", false));
  const reviews = useReviewReports(sessionId, ephemeral, setSendError);
  const { report, clear: clearReviews } = reviews;
  const [seed, setSeed] = useState<DiscussionSeed>();
  const discuss = useCallback((next: DiscussionSeed) => {
    setSeed(next);
    setDeck("discussion");
  }, []);
  const [deck, setDeck] = useState<"studio" | "library" | "discussion" | null>(null);
  const [dock, setDock] = useState(() => pref("dock", false));
  const [pins, setPins] = useState<Pin[]>(() => pref("pins." + sessionId, []));
  const [quote, setQuote] = useState(() => pref("quote." + sessionId, ""));
  const [recovery, setRecovery] = useState(() => recoveries.get(sessionId ?? ""));
  const historyPosition = useRef({ index: -1, original: "" });
  const workspaceKey = "focus." + (session?.hostDir || session?.projectId || sessionId);
  const [depth, chooseDepth] = useState("");
  const [excluded, exclude] = useState<Pin[]>([]);
  function resetOptions() {
    chooseDepth("");
    exclude([]);
    setPasteType("");
  }
  const extra = useMemo(
    () =>
      session
        ? withContext(
            contextText(
              session,
              pins.filter((p) => !excluded.includes(p)),
              quote,
            ),
            depth ? "Answer style: " + depth + "." : "",
          )
        : "",
    [session, pins, quote, excluded, depth],
  );
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [sync, setSync] = useState(false);
  function updateQuote(next: string) {
    setQuote(next);
    savePref("quote." + sessionId, next);
  }
  function updatePins(next: Pin[]) {
    exclude([]);
    setPins(next);
    if (!savePref("pins." + sessionId, next)) setSendError("Could not persist pinned context.");
  }
  function storeMarks(next: string[], names: Record<string, string>, shared: boolean) {
    if (!session) return;
    setMarks(next);
    setLabels(names);
    setSync(shared);
    savePref("labels." + session.id, names);
    savePref("sync." + session.id, shared);
    try {
      localStorage.setItem("locus.bookmarks." + session.id, JSON.stringify(next));
    } catch {
      setSendError("Bookmarks are available for this visit only.");
    }
    if (shared)
      void api
        .patchSession(session.id, {
          chatLibrary: { bookmarks: next.map((id) => ({ id, label: names[id] ?? "" })) },
        })
        .then((updated) => dispatch({ type: "session", session: updated }))
        .catch(() => setSendError("Bookmark sync failed. Local copy preserved."));
  }

  const [includeFocus, setIncludeFocus] = useState(true);
  const [jumpId, setJumpId] = useState<string>();
  const {
    progress,
    stickToBottom,
    showJump,
    unpinnedAt,
    clusterCount,
    unpinThread,
    onThreadScroll,
    pinToLatest,
  } = useChatScroll(thread, sessionId, setJumpId);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const insert = useCallback((value: string) => {
    setText((current) => (current ? current + "\n\n" + value : value));
    setPanel(null);
    requestAnimationFrame(() => {
      box.current?.focus();
    });
  }, []);

  const draftRef = useRef({ text: "", files: [] as File[] });
  const prevSessionId = useRef<string | undefined>(undefined);
  const wasTemporary = useRef(ephemeral);
  const [draftSession, loadedDraft] = useState(sessionId);
  const allowEmptyDraftWrite = useRef(false);
  const actionRefs = useRef({
    editLast: () => {},
    retryLast: () => {},
    copyText: (_value: string) => {},
    mergeWorktree: async () => {},
  });
  const onEditLast = useCallback(() => {
    actionRefs.current.editLast();
  }, []);
  const onRetryLast = useCallback(() => {
    actionRefs.current.retryLast();
  }, []);
  const onCopyText = useCallback((value: string) => {
    actionRefs.current.copyText(value);
  }, []);
  const onMergeWorktree = useCallback(() => actionRefs.current.mergeWorktree(), []);
  // Latest session for stable callbacks: ChatThread is memoised, so its handlers must not
  // change identity on every streamed token.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onOpenPath = useCallback(
    (path: string, line?: number) => {
      const current = sessionRef.current;
      if (!current) return;
      const clean = workspaceRelFromToolPath(path, current.hostDir);
      if (!clean) return;
      dispatch({
        type: "openWorkspace",
        open: { sessionId: current.id, path: clean, line, follow: true, at: Date.now() },
      });
    },
    [dispatch],
  );
  const model = session?.model ?? "";
  const currentProvider = state.config?.providers.find((p) => p.id === session?.providerId);
  const [folded, fold] = useState<string[]>([]);
  useEffect(() => fold([]), [sessionId]);
  const controls = useMemo(
    () => ({
      open: setPanel,
      reviewChanges: () => show("Review"),
      previewApp: () => show("Artefacts"),
      discuss,
      jump: (id: string) => {
        unpinThread();
        setJumpId(id);
      },
      folded,
      toggleFold: (id: string) =>
        fold((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])),
      preview: (id: string) => {
        choose(id);
        show("Artefacts");
      },
      marks,
      insert,
      openPath: onOpenPath,
      model,
      provider: currentProvider,
    }),
    [marks, insert, onOpenPath, model, currentProvider, folded, discuss, unpinThread],
  );
  const onContinue = useCallback(() => box.current?.focus(), []);
  const onSwitchModel = useCallback(() => {
    const toggle = document.querySelector<HTMLElement>(
      "#chat-pane .composer .model-picker-combined-toggle",
    );
    toggle?.focus();
    toggle?.click();
  }, []);
  const onOpenSettings = useCallback((tab: SettingsTab) => openSettings(dispatch, tab), [dispatch]);
  const onUndoTurn = useCallback(
    (checkpointId: string) => setConfirmAction({ kind: "undo", checkpointId }),
    [],
  );

  const storedMessages = session?.messages ?? NO_MESSAGES;
  const viewing = openSubagent
    ? currentSubagent(
        openSubagent,
        session?.subagents,
        storedMessages,
        busy || session?.status === "running",
      )
    : null;
  const outboundVisible =
    viewing || !(outbound && session && !outboundPromptLanded(session, outbound)) ? null : outbound;
  const messages = useMemo(
    () =>
      viewing
        ? subagentViewMessages(viewing)
        : outboundVisible
          ? [...storedMessages, outboundVisible]
          : storedMessages,
    [viewing, outboundVisible, storedMessages],
  );
  const cloneStartId = viewing ? undefined : latestCloneStartMessageId(messages);
  const cloneProgress = session ? state.cloneProgress[session.id] : undefined;
  const waitingClone = !viewing && isCloneWaiting(cloneProgress);
  const buildStartId = viewing ? undefined : latestImageBuildStartMessageId(messages);
  const imageProgress = session ? state.imageProgress[session.id] : undefined;
  const waitingBuild = !viewing && isImageBuildWaiting(imageProgress);
  const bootRow = session && !viewing ? state.bootProgress[session.id] : undefined;
  const bootProgress = bootRow && !bootRow.done ? bootRow : undefined;
  const canRetryBoot = Boolean(
    bootProgress?.error &&
    bootProgress.kind !== "host" &&
    !bootProgress.steps.some((step) => step.id === "clone" && step.state === "error"),
  );
  const onRetryBoot = useCallback(() => {
    if (!sessionId) return;
    void api.startVm(sessionId).catch((err: unknown) => showErrorNotice(err, "Could not start"));
  }, [sessionId]);
  const queue = pendingPromptQueue(session?.queue, lastUserMessage(storedMessages)?.content);
  const vm = state.vms.find((v) => v.id === session?.vmId);
  const turning = viewing ? viewing.status === "running" : busy || session?.status === "running";
  const waitingGuest = isChatWaitingForGuest({
    viewing,
    vmStatus: vm?.status,
    sessionStatus: session?.status,
  });
  const waitingStartNote = Boolean(!viewing && session && isWaitingOnGuestStart(messages));
  draftRef.current = { text, files };
  const [pendingDelay, setPendingDelay] = useState(0);
  const retryDelivery = useRef<ChatRetry | undefined>(undefined);
  const delayTimer = useRef<number | undefined>(undefined);
  const [fileStatus, setFileStatus] = useState("");
  const [pasteType, setPasteType] = useState("");
  const previouslyRestoring = useRef("");
  const [storedFor, loaded] = useState("");
  const selectedRef = useRef("");
  const [sourceId, setSourceId] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [selection, setSelection] = useState("");

  useEffect(() => {
    const select = () => {
      const range = window.getSelection();
      const current = range?.toString().trim();
      const reply = range?.anchorNode?.parentElement?.closest(".msg.assistant");
      setSourceId(current ? (reply?.getAttribute("data-msg-id") ?? "") : "");
      setExcerpt(
        current &&
          reply &&
          thread.current?.contains(reply) &&
          reply.contains(range?.focusNode ?? null)
          ? current.slice(0, 5000)
          : "",
      );
      if (current) selectedRef.current = current.slice(0, 50000);
    };
    document.addEventListener("selectionchange", select);
    return () => document.removeEventListener("selectionchange", select);
  }, []);
  function openStudio() {
    setSelection(selectedRef.current);
    setDeck("studio");
  }
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    loaded("");
    setFileStatus("");
    setPasteType("");
    selectedRef.current = "";
    if (options.restoreFiles && !ephemeral)
      void attachmentDraft(sessionId)
        .then((saved) => {
          if (!live) return;
          if (saved.length) setFiles((old) => (old.length ? old : saved));
          loaded(sessionId);
        })
        .catch(() => {
          if (live) setSendError("Attachment recovery unavailable.");
        });
    else if (ephemeral || previouslyRestoring.current === sessionId)
      void attachmentDraft(sessionId, []).catch(() => {});
    previouslyRestoring.current = options.restoreFiles ? sessionId : "";
    return () => {
      live = false;
    };
  }, [sessionId, options.restoreFiles, ephemeral]);
  useEffect(() => {
    if (!sessionId || storedFor !== sessionId || !options.restoreFiles || ephemeral) return;
    void attachmentDraft(sessionId, files).catch(() =>
      setSendError("Could not save attachment draft."),
    );
  }, [sessionId, storedFor, options.restoreFiles, ephemeral, files]);
  useEffect(() => {
    if (!sessionId || ephemeral || !text.trim()) return;
    const id = window.setTimeout(() => {
      const key = "versions." + sessionId;
      savePref(key, [text, ...pref<string[]>(key, []).filter((t) => t !== text)].slice(0, 5));
    }, 1600);
    return () => window.clearTimeout(id);
  }, [sessionId, ephemeral, text]);
  function cancelDelay() {
    window.clearTimeout(delayTimer.current);
    delayTimer.current = undefined;
    setPendingDelay(0);
  }
  useEffect(() => {
    cancelDelay();
    return () => window.clearTimeout(delayTimer.current);
  }, [sessionId, text, files, extra, turning, planning, session?.model, session?.providerId]);
  const completions = useMemo(
    () => (session && options.advanced && text.length >= 3 ? suggestions(session, text) : []),
    [text, session, options.advanced],
  );
  const [stopping, setStopping] = useState(false);
  const [escArmed, setEscArmed] = useState(false);
  useEffect(() => {
    if (!turning) {
      setStopping(false);
      setEscArmed(false);
    }
  }, [turning, sessionId]);
  useEffect(() => {
    if (!escArmed) return;
    const timer = window.setTimeout(() => setEscArmed(false), 2000);
    return () => window.clearTimeout(timer);
  }, [escArmed]);
  const approvalPending = useMemo(() => awaitingApproval(messages), [messages]);
  /** Stop was pressed for the running turn ("Stopped" rather than "Done" when it ends). */
  const stopRequested = useRef(false);
  const turnLive = useRef({ sessionId, turning: false });
  const [turnStatus, setTurnStatus] = useState("");
  useEffect(() => {
    const prev = turnLive.current;
    const sameChat = prev.sessionId === sessionId;
    setTurnStatus((previous) =>
      turnAnnouncement({
        turning,
        wasTurning: sameChat && prev.turning,
        approval: approvalPending,
        stopped: stopRequested.current,
        previous: sameChat ? previous : "",
      }),
    );
    if (!turning) stopRequested.current = false;
    turnLive.current = { sessionId, turning };
  }, [sessionId, turning, approvalPending]);
  const sessionStatus = session?.status;
  const sessionCheckpoint = session?.checkpoint;
  const sessionCheckpoints = session?.checkpoints;
  const turnDiffs = useMemo(
    () =>
      sessionId && !viewing
        ? turnDiffByAssistantId({
            messages: storedMessages,
            checkpoint: sessionCheckpoint,
            checkpoints: sessionCheckpoints,
          })
        : NO_TURN_DIFFS,
    [sessionId, viewing, storedMessages, sessionCheckpoint, sessionCheckpoints],
  );
  const turnOutcome = useMemo(
    () =>
      sessionId && sessionStatus && !viewing
        ? latestTurnOutcome({
            messages: storedMessages,
            status: sessionStatus,
            checkpoint: sessionCheckpoint,
            checkpoints: sessionCheckpoints,
          })
        : undefined,
    [sessionId, sessionStatus, viewing, storedMessages, sessionCheckpoint, sessionCheckpoints],
  );

  const findHits = useMemo(
    () => (findQuery.trim() ? chatFindHits(messages, findQuery) : NO_HITS),
    [messages, findQuery],
  );
  const threadClusters = useMemo(() => {
    let collapsed = false;
    return clusterChatThread(
      messages.filter((row) => {
        if (isHiddenChatMessage(row)) return false;
        if (!folded.length || findOpen || jumpId || viewing) return true;
        if (row.role === "user" && !row.steer) {
          collapsed = folded.includes(row.id);
          return true;
        }
        return (
          !collapsed ||
          !!row.toolCalls?.some((call) => call.approval === "needed" && !call.finishedAt)
        );
      }),
    );
  }, [messages, folded, findOpen, jumpId, viewing]);
  clusterCount.current = threadClusters.length;
  const jumpNewCount = unpinnedAt == null ? 0 : Math.max(0, threadClusters.length - unpinnedAt);
  const projectId = session?.projectId;
  const teamMembers = useMemo(() => {
    if (!projectId || !sessionId) return NO_SESSIONS;
    const project = state.projects.find((row) => row.id === projectId);
    const ids = new Set(
      [
        ...(project?.memberIds ?? []),
        ...state.sessions.filter((row) => row.projectId === projectId).map((row) => row.id),
      ].filter((id): id is string => typeof id === "string" && id.length > 0),
    );
    ids.delete(sessionId);
    return state.sessions.filter((row) => ids.has(row.id));
  }, [projectId, sessionId, state.projects, state.sessions]);
  const teamName = useMemo(() => {
    if (!session?.projectId) return undefined;
    const project = state.projects.find((row) => row.id === session.projectId);
    return project?.teamName?.trim() || project?.title?.trim();
  }, [session?.projectId, state.projects]);
  const onRemoveSubscription = useCallback(
    (id: string) => {
      const current = sessionRef.current;
      if (!current) return;
      const next = (current.subscriptions ?? []).filter((row) => row.id !== id);
      void api
        .patchSession(current.id, { subscriptions: next.length ? next : null })
        .then((updated) => dispatch({ type: "session", session: updated }));
    },
    [dispatch],
  );
  const hideLifecycleIds = useMemo(
    () => new Set([...supersededGuestLifecycleIds(messages), ...supersededPlainErrorIds(messages)]),
    [messages],
  );
  const findActiveId = findHits[Math.min(findIndex, Math.max(0, findHits.length - 1))];
  const newMarkerId = visitMarkerId(state.chatNewVisit, sessionId);

  useEffect(() => {
    setPanel(null);
    setExcerpt("");
    selectedRef.current = "";
    setJumpId(undefined);
    resetOptions();
    setSeed(undefined);
    setDeck(null);
    show(null);
    choose("");
    setDrag(false);
    setRecovery(recoveries.get(sessionId ?? ""));
    historyPosition.current = { index: -1, original: "" };
    setPins(pref("pins." + sessionId, []));
    setQuote(pref("quote." + sessionId, ""));
    setIncludeFocus(pref(workspaceKey, true));
  }, [sessionId, workspaceKey, ephemeral]);
  const remoteMarks = session?.chatLibrary?.bookmarks;
  useEffect(() => {
    const shared = pref("sync." + sessionId, false);
    setSync(shared);
    setMarks(shared && remoteMarks ? remoteMarks.map((b) => b.id) : readBookmarks(sessionId));
    setLabels(
      shared && remoteMarks
        ? Object.fromEntries(remoteMarks.map((b) => [b.id, b.label]))
        : pref("labels." + sessionId, {}),
    );
  }, [sessionId, remoteMarks]);
  useEffect(() => {
    setFindOpen(false);
    setFindQuery("");
    setFindIndex(0);
  }, [sessionId]);

  useEffect(() => {
    if (storedMessages.length > 0) return;
    setOutbound(null);
    setOpenSubagent(null);
  }, [sessionId, storedMessages.length]);

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery]);

  useEffect(() => {
    if (!jumpId) return;
    fold([]);
    const timer = window.setTimeout(() => setJumpId(undefined), 550);
    return () => window.clearTimeout(timer);
  }, [jumpId]);

  useEffect(() => {
    if (!findOpen || !findActiveId) return;
    stickToBottom.current = false;
    const node = thread.current?.querySelector(`[data-msg-id="${findActiveId}"]`);
    if (node && "scrollIntoView" in node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "center" });
    }
  }, [findOpen, findActiveId, findIndex, stickToBottom]);

  useLayoutEffect(() => {
    const el = thread.current;
    if (!el || !stickToBottom.current || findOpen) return;
    pinThreadToLatest(el);
  }, [messages, sessionId, turning, findOpen, stickToBottom]);

  useEffect(() => {
    if (outbound && session && outboundPromptLanded(session, outbound)) setOutbound(null);
  }, [outbound, session]);

  useEffect(() => {
    const textarea = box.current;
    const prev = prevSessionId.current;
    if (prev && prev !== sessionId)
      writeDraft(prev, draftRef.current, "clear", wasTemporary.current);
    wasTemporary.current = ephemeral;
    loadedDraft(sessionId);
    if (ephemeral && sessionId) clearComposerDraft(sessionId);
    const restored = readDraft(sessionId, ephemeral);
    setText(restored.text);
    setFiles(restored.files);
    setRecording(false);
    setPlanning(false);
    setSendError(null);
    setOutbound(null);
    setOpenSubagent(null);
    setEditing(null);
    prevSessionId.current = sessionId;
    allowEmptyDraftWrite.current = false;
    return () => {
      const live = textarea?.value;
      const current =
        typeof live === "string" ? { ...draftRef.current, text: live } : draftRef.current;
      draftRef.current = current;
      // Strict Mode remounts with empty state first; never wipe a stored draft on unmount.
      writeDraft(prevSessionId.current, current, "keep", ephemeral);
    };
  }, [sessionId, ephemeral]);

  useEffect(() => {
    if (!sessionId || draftSession !== sessionId) return;
    if (text || files.length) {
      allowEmptyDraftWrite.current = true;
      writeDraft(sessionId, { text, files }, "keep", ephemeral);
      return;
    }
    if (!allowEmptyDraftWrite.current) return;
    writeDraft(sessionId, { text, files }, "clear");
  }, [sessionId, text, files, ephemeral, draftSession, options.restoreText]);

  const prevClearCount = useRef({ id: undefined as string | undefined, n: 0 });
  useEffect(() => {
    if (!sessionId) {
      prevClearCount.current = { id: undefined, n: 0 };
      return;
    }
    const n = session?.messages.length ?? 0;
    const prev = prevClearCount.current;
    if (prev.id !== sessionId) {
      prevClearCount.current = { id: sessionId, n };
      return;
    }
    if (prev.n > 0 && n === 0) {
      forgetDraft(sessionId);
      recoveries.delete(sessionId);
      clearReviews();
      resetOptions();
      positions.delete(sessionId);
      setRecovery(undefined);
      setQuote("");
      savePref("quote." + sessionId, "");
      setPins([]);
      savePref("pins." + sessionId, []);
      setMarks([]);
      try {
        localStorage.removeItem("locus.bookmarks." + sessionId);
      } catch {
        /* memory only */
      }
      setText("");
      setFiles([]);
      setOutbound(null);
      setOpenSubagent(null);
    }
    prevClearCount.current = { id: sessionId, n };
  }, [sessionId, session?.messages.length, clearReviews]);

  useEffect(() => {
    if (!sessionId) {
      setRepoSkills([]);
      return;
    }
    void api
      .sessionSkills(sessionId)
      .then(setRepoSkills)
      .catch(() => setRepoSkills([]));
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || text.startsWith("/")) {
      setMentionHits([]);
      setTeammateHits([]);
      setAssetHits([]);
      return;
    }
    const caret = box.current?.selectionStart ?? text.length;
    const query = fileMentionQuery(text, caret);
    if (!query) {
      setMentionHits([]);
      setTeammateHits([]);
      setAssetHits([]);
      return;
    }
    const project = state.projects.find((row) => row.id === session?.projectId);
    const teammates = session
      ? filterTeammateMentions(
          teammateMentionItems({
            session,
            sessions: state.sessions,
            project,
          }),
          query.query,
        )
      : [];
    const looksLikePath = /[./]/.test(query.query);
    const assets =
      session && !looksLikePath
        ? filterAssetMentions(assetMentionItems({ session, sessions: state.sessions }), query.query)
        : [];
    const hostPeers =
      session && !looksLikePath
        ? filterHostSessionMentions(
            hostSessionMentionItems({ session, sessions: state.sessions }),
            query.query,
          )
        : [];
    const mentions = [
      ...assets,
      ...hostPeers.filter((row) => !assets.some((asset) => asset.id === row.id)),
    ];
    if (teammates.length && !looksLikePath) {
      setTeammateHits(teammates);
      setAssetHits([]);
      setMentionHits([]);
      setMentionIndex(0);
      return;
    }
    if (mentions.length) {
      setAssetHits(mentions);
      setTeammateHits([]);
      setMentionHits([]);
      setMentionIndex(0);
      return;
    }
    setAssetHits([]);
    setTeammateHits(looksLikePath ? [] : teammates);
    if (typeof api.workspaceSearch !== "function") {
      setMentionHits([]);
      return;
    }
    const token = query.query;
    let active = true;
    const timer = window.setTimeout(
      () => {
        const result =
          token.startsWith("symbol:") && api.workspaceSymbols
            ? api.workspaceSymbols(sessionId, token.slice(7), 12)
            : api.workspaceSearch(sessionId, token, 12);
        void result
          .then((res) => {
            if (!active) return;
            setMentionHits(res.items ?? []);
            setMentionIndex(0);
          })
          .catch(() => {
            if (active) setMentionHits([]);
          });
      },
      token ? 80 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [sessionId, text, session, state.projects, state.sessions]);

  useEffect(() => {
    if (state.composerDraft == null) return;
    const incoming = state.composerDraft;
    setText((current) => {
      if (!current.trim()) return incoming;
      if (current.includes(incoming.trim())) return current;
      const spacer = current.endsWith(" ") || current.endsWith("\n") ? "" : " ";
      return `${current}${spacer}${incoming}`;
    });
    dispatch({ type: "compose", text: null });
    box.current?.focus();
  }, [state.composerDraft, dispatch]);

  useEffect(() => {
    if (!state.findChatOpen) return;
    setFindOpen(true);
    dispatch({ type: "findChat", open: false });
    queueMicrotask(() => findInput.current?.focus());
  }, [state.findChatOpen, dispatch]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      )
        return;
      const meta = event.metaKey || event.ctrlKey;
      if (
        meta &&
        event.shiftKey &&
        event.key.toLowerCase() === "r" &&
        excerpt &&
        sourceId &&
        !viewing
      ) {
        event.preventDefault();
        insert("> Reply to [" + sourceId + "]\n> " + excerpt.replaceAll("\n", "\n> ") + "\n\n");
        window.getSelection()?.removeAllRanges();
        return;
      }
      if (meta && event.key.toLowerCase() === "f") {
        if (event.shiftKey) return;
        if (event.target instanceof Element && event.target.closest(".workspace-editor")) return;
        event.preventDefault();
        setFindOpen(true);
        queueMicrotask(() => findInput.current?.focus());
        return;
      }
      if (event.key === "Escape" && findOpen) {
        event.preventDefault();
        setFindOpen(false);
        setFindQuery("");
        box.current?.focus();
        return;
      }
      if (event.key !== "Escape" || !openSubagent) return;
      setOpenSubagent(null);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openSubagent, findOpen, excerpt, sourceId, viewing, insert]);

  async function send(confirmed = false) {
    if (!session || viewing || sending.current) return;
    const intent = resolveComposerIntent({
      text,
      fileCount: files.length,
      turning,
      planning,
      runtime: sessionRuntime(session),
      skills: mergeSkills(state.config?.skills, repoSkills),
    });
    if (intent.kind === "noop") return;
    if (intent.kind === "chat") intent.content = withContext(intent.content, extra);
    if (intent.kind === "plan-task") intent.task = withContext(intent.task, extra);
    if (intent.kind === "skill") intent.prompt = withContext(intent.prompt, extra);
    const invalid = chatInputError(
      intent.kind === "skill"
        ? intent.prompt
        : intent.kind === "plan-task"
          ? intent.task
          : intent.kind === "chat"
            ? intent.content
            : text,
      files.length,
    );
    if (invalid) {
      setSendError(invalid);
      return;
    }

    if (!confirmed && options.grace > 0 && !editing && intent.kind === "chat") {
      if (delayTimer.current !== undefined) return;
      setPendingDelay(options.grace);
      delayTimer.current = window.setTimeout(() => {
        cancelDelay();
        if (
          sessionRef.current?.id === session.id &&
          draftRef.current.text === text &&
          draftRef.current.files === files
        )
          void send(true);
      }, options.grace * 1000);
      return;
    }
    if (editing && intent.kind === "chat") {
      // Replacing the last turn rewinds the guest disk too: confirm before touching anything.
      if (canRewind(session)) {
        setConfirmAction({ kind: "edit", content: intent.content, plan: intent.plan, files });
        return;
      }
      setEditing(null);
    } else if (editing) {
      setEditing(null);
    }
    pinToLatest();
    const pending = files;
    if (intent.kind === "chat" || intent.kind === "skill" || intent.kind === "plan-task") {
      updateQuote("");
      resetOptions();
    }
    setText("");
    setFiles([]);
    forgetDraft(session.id);
    if (intent.kind === "plan-mode") {
      setPlanning(true);
      return;
    }
    if (intent.kind === "slash") {
      await runSlash(intent.command);
      return;
    }
    if (intent.kind === "fix-locus") {
      await fixLocus(intent.note);
      return;
    }
    if (intent.kind === "skill") {
      setPlanning(false);
      await sendChat(intent.prompt, false, intent.skillName, pending);
      return;
    }
    if (intent.kind === "plan-task") {
      await sendChat(intent.task, true, undefined, pending);
      return;
    }
    setPlanning(false);
    await sendChat(intent.content, intent.plan, undefined, pending, intent.steer);
  }

  async function changeQueue(id: string, action: "up" | "down" | "remove") {
    if (!session) return;
    try {
      dispatch({ type: "session", session: await api.changeQueuedPrompt(session.id, id, action) });
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Could not update queue");
    }
  }

  async function queueFollowup() {
    if (!session || sending.current || (!text.trim() && !files.length) || !turning) return;
    const invalid = chatInputError(withContext(text, extra), files.length);
    if (invalid) {
      setSendError(invalid);
      return;
    }
    pinToLatest();
    const content = withContext(text, extra);
    resetOptions();
    updateQuote("");
    const asPlan = planning;
    const pending = files;
    setText("");
    setFiles([]);
    forgetDraft(session.id);
    setPlanning(false);
    await sendChat(content, asPlan, undefined, pending, false, false);
  }

  async function sendChat(
    content: string,
    plan?: boolean,
    skill?: string,
    pending: File[] = [],
    steer = false,
    echo = true,
  ) {
    if (!session || sending.current) return;
    const cap = chatInputError(content, pending.length);
    if (cap) {
      setSendError(cap);
      return;
    }
    sending.current = true;
    setBusy(true);
    setSendError(null);
    if (echo) setOutbound(echoUserMessage(content, { steer, files: pending }));
    try {
      if (pending.length) setFileStatus("Preparing attachments…");
      const attachments = pending.length
        ? await filesToAttachments(pending, (n, total) => {
            if (sessionRef.current?.id === session.id)
              setFileStatus("Preparing files · " + n + "/" + total);
          })
        : undefined;
      if (pending.length && sessionRef.current?.id === session.id)
        setFileStatus("Uploading " + pending.length + " files…");
      const mentioned = fileMentions(content)[0];
      const focusPath =
        mentioned ??
        (includeFocus && state.workspaceFocus?.sessionId === session.id
          ? state.workspaceFocus.path
          : undefined);
      const assetRefs = parseAssetMentions(content)
        .map((slug) => resolveAssetMention(slug, state.sessions)?.id)
        .filter((id): id is string => Boolean(id));
      await api.chat(
        session.id,
        content,
        chatPostBody({
          plan,
          skill,
          steer,
          attachments,
          focusPath,
          assetRefs: assetRefs.length ? assetRefs : undefined,
        }),
        ...(retryDelivery.current ? ([retryDelivery.current] as const) : []),
      );
      retryDelivery.current = undefined;
    } catch (error) {
      retryDelivery.current = undefined;
      let fresh: Awaited<ReturnType<typeof api.session>> | null = null;
      try {
        fresh = await api.session(session.id, { timeoutMs: CHAT_RECOVERY_TIMEOUT_MS });
        dispatch({ type: "session", session: fresh });
      } catch {
        /* control plane is unreachable too */
      }
      if (recoverDroppedChat(fresh, content) === "restore") {
        const same = sessionRef.current?.id === session.id;
        const live = draftRef.current;
        if (same) setOutbound(null);
        const restored = {
          text:
            extra && content.endsWith("\n\n" + extra)
              ? content.slice(0, -extra.length - 2)
              : content,
          files: pending,
        };
        if (
          !same ||
          (live.text && live.text !== text) ||
          (live.files.length && live.files !== files)
        ) {
          recoveries.set(session.id, { ...restored, text: withContext(restored.text, quote) });
          if (same) setRecovery(recoveries.get(session.id));
          return;
        }
        retryDelivery.current = retryFor(error);
        setText(restored.text);
        chooseDepth(depth);
        exclude(excluded);
        if (quote) updateQuote(quote);
        setFiles(pending);
        if (plan) setPlanning(true);
        setSendError(DROPPED_CHAT_ERROR);
      }
    } finally {
      if (sessionRef.current?.id === session.id) setFileStatus("");
      sending.current = false;
      setBusy(false);
    }
  }

  function pickMention({ path, symbol, line }: import("@/lib/api").WorkspaceIndexHit) {
    const caret = box.current?.selectionStart ?? text.length;
    const next = insertFileMention(text, caret, path);
    if (symbol && next.text !== text) {
      const label = "(" + symbol + (line ? " at line " + line : "") + ") ";
      next.text = next.text.slice(0, next.cursor) + label + next.text.slice(next.cursor);
      next.cursor += label.length;
    }
    setText(next.text);
    setMentionHits([]);
    setTeammateHits([]);
    setAssetHits([]);
    queueMicrotask(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = next.cursor;
    });
  }

  function pickTeammateMention(token: string) {
    const caret = box.current?.selectionStart ?? text.length;
    const next = insertTeammateMention(text, caret, token);
    setText(next.text);
    setTeammateHits([]);
    setMentionHits([]);
    setAssetHits([]);
    queueMicrotask(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = next.cursor;
    });
  }

  function pickAssetMention(item: AssetMentionItem | HostSessionMentionItem) {
    const caret = box.current?.selectionStart ?? text.length;
    const query = fileMentionQuery(text, caret);
    const next = item.token.startsWith("asset:")
      ? insertAssetMention(text, caret, item.token.replace(/^asset:/, ""), query)
      : insertHostSessionMention(text, caret, item.token, query);
    setText(next.text);
    setAssetHits([]);
    setMentionHits([]);
    setTeammateHits([]);
    queueMicrotask(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = next.cursor;
    });
  }

  function pickSlash(item: SlashMenuItem) {
    pinToLatest();
    if (item.kind === "command") {
      setText("");
      forgetDraft(sessionId);
      void runSlash(item.command);
      return;
    }
    const name = skillSlashName(item.skill.name);
    if (!name) return;
    setText(`/${name} `);
    setPlanning(false);
  }

  async function fixLocus(note?: string) {
    if (!session) return;
    try {
      await runLocusFix({ sessionId: session.id, note, config: state.config, dispatch });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start the Locus fix";
      setSendError(message);
      showNotice(message);
    }
  }

  async function runSlash(command: SlashCommand) {
    if (!session) return;
    try {
      if (command.id === "fix-locus") await fixLocus();
      else if (command.id === "takeover") await api.takeover(session.id);
      else if (command.id === "handback") await api.handback(session.id);
      else if (command.id === "undo") setConfirmAction({ kind: "undo" });
      else if (command.id === "fork") {
        const forked = await api.fork(session.id);
        dispatch({ type: "session", session: forked });
        dispatch({ type: "select", id: forked.id });
      } else if (command.id === "clear") {
        setConfirmAction({ kind: "clear" });
      } else if (command.id === "workers") {
        const workers = await api.spawnWorkers(session.id, { count: 3 });
        for (const worker of workers) dispatch({ type: "session", session: worker });
        try {
          dispatch({ type: "session", session: await api.session(session.id) });
        } catch {
          /* hub session.updated still refreshes the parent banner */
        }
      } else if (command.id === "record") {
        if (recording) {
          await api.execTool(session.id, "record_screen", {
            mode: "SAVE_RECORDING",
            save_as_filename: `slash-${Date.now()}`,
          });
          setRecording(false);
        } else {
          await api.execTool(session.id, "record_screen", { mode: "START_RECORDING" });
          setRecording(true);
        }
      } else if (command.id === "vision") {
        const next = sessionVision(session) === "latest" ? "off" : "latest";
        const updated = await api.patchSession(session.id, { vision: next });
        dispatch({ type: "session", session: updated });
      } else if (command.id === "websearch") {
        const updated = await api.patchSession(session.id, {
          webSearch: !sessionWebSearch(session),
        });
        dispatch({ type: "session", session: updated });
      } else if (command.id === "chrome") {
        const updated = await api.patchSession(session.id, {
          liveChrome: !sessionLiveChrome(session),
        });
        dispatch({ type: "session", session: updated });
      } else if (command.id === "roles") {
        const updated = await api.cycleRole(session.id);
        dispatch({ type: "session", session: updated });
      } else if (command.id === "plan") {
        setPlanning(true);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Command failed";
      setSendError(message);
      showNotice(message);
    }
  }

  async function stop() {
    if (!session) return;
    stopRequested.current = true;
    setStopping(true);
    await api.abortChat(session.id).catch((err: unknown) => {
      stopRequested.current = false;
      setStopping(false);
      showErrorNotice(err, "Could not stop");
    });
    setBusy(false);
    sending.current = false;
  }

  async function dismissNeedsYou() {
    if (!session) return;
    try {
      const updated = await api.patchSession(session.id, { needsHuman: null });
      dispatch({ type: "session", session: updated });
    } catch {
      /* keep banner */
    }
  }

  async function undo(checkpointId?: string) {
    if (!session) return;
    sending.current = true;
    setBusy(true);
    try {
      const updated = await api.rewind(session.id, checkpointId);
      dispatch({ type: "session", session: updated });
    } finally {
      setBusy(false);
      if (sessionRef.current?.id === session.id) setFileStatus("");
      sending.current = false;
    }
  }

  async function clearChat() {
    if (!session || !canClearChat(session)) return;
    sending.current = true;
    setBusy(true);
    try {
      const updated = await api.clearChat(session.id);
      forgetDraft(session.id);
      setText("");
      setFiles([]);
      setOutbound(null);
      setOpenSubagent(null);
      dispatch({ type: "session", session: updated });
    } finally {
      setBusy(false);
      if (sessionRef.current?.id === session.id) setFileStatus("");
      sending.current = false;
    }
  }

  async function saveAsSkill() {
    if (!session || !state.config) return;
    const user = [...session.messages].reverse().find((row) => row.role === "user");
    const assistant = [...session.messages]
      .reverse()
      .find((row) => row.role === "assistant" && row.content.trim());
    if (!user?.content.trim()) {
      showNotice("Send a prompt first, then save it as a skill.");
      return;
    }
    const suggested =
      skillSlashName(
        sessionDisplayName(session)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-"),
      ) ?? "workflow";
    const rawName = await askPrompt({
      title: "Skill slash name",
      body: "Letters, numbers, and dashes.",
      value: suggested,
    });
    if (rawName == null) return;
    const name = skillSlashName(rawName);
    if (!name) {
      showNotice("Skill slash name must be /name (letters, numbers, dashes).");
      return;
    }
    const title = (await askPrompt({ title: "Skill title", value: name }))?.trim() || name;
    const body = [
      assistant?.content.trim() ? `## How we did it\n\n${assistant.content.trim()}` : "",
      `## Task\n\n${user.content.trim()}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    const skill: AgentSkill = {
      id: crypto.randomUUID(),
      name,
      title,
      hint: `Saved from ${sessionDisplayName(session)}`,
      body,
      enabled: true,
    };
    const existing = state.config.skills ?? [];
    const error = validateSkill(skill, existing, BUILTIN_SLASH_NAMES);
    if (error) {
      showNotice(error);
      return;
    }
    try {
      const saved = await api.saveConfig(
        configForSave({ ...state.config, skills: [...existing, skill] }),
      );
      dispatch({ type: "config", config: saved });
      showNotice(`Saved /${name}. Type /${name} in the composer to run it.`);
    } catch (err) {
      showErrorNotice(err, "Could not save skill");
    }
  }

  function reloadAttachments(sessionId: string, attachments: ChatMessage["attachments"]) {
    return attachmentFiles(attachments ?? [], (path) => api.workspaceRaw(sessionId, path));
  }

  /** Put the last user message (text and files) in the composer; nothing rewinds until Send. */
  async function editLast() {
    const last = lastUserMessage(session?.messages ?? []);
    if (!last || !session || turnAction.current) return;
    pinToLatest();
    setEditing({ messageId: last.id });
    setPlanning(false);
    setText(editablePromptText(last.content, last.attachments));
    setFiles([]);
    box.current?.focus();
    if (!last.attachments?.length) return;
    const { files: reloaded, missing } = await reloadAttachments(session.id, last.attachments);
    if (editingRef.current?.messageId !== last.id) return;
    setFiles((rows) => mergeComposerFiles(rows, reloaded));
    if (missing.length) {
      showNotice(`Couldn't reload ${missing.join(", ")}. Attach it again if you need it.`);
    }
  }

  function cancelEdit() {
    setEditing(null);
    setText("");
    setFiles([]);
    forgetDraft(session?.id);
    box.current?.focus();
  }

  /** Send the edited last message: rewind to before it, then send the new text. */
  async function sendEdit(content: string, plan: boolean, pending: File[]) {
    if (!session || turnAction.current) return;
    turnAction.current = true;
    resetOptions();
    updateQuote("");
    pinToLatest();
    setEditing(null);
    setText("");
    setFiles([]);
    setPlanning(false);
    forgetDraft(session.id);
    try {
      await undo();
      await sendChat(content, plan, undefined, pending);
    } finally {
      turnAction.current = false;
    }
  }

  function retryLast() {
    const last = lastUserMessage(session?.messages ?? []);
    if (!last || !session || turnAction.current) return;
    if (canRewind(session)) {
      setConfirmAction({ kind: "retry" });
      return;
    }
    void runRetry(false);
  }

  /** Send the last user message again with its attachments, optionally rewinding first. */
  async function runRetry(rewind: boolean) {
    const last = lastUserMessage(session?.messages ?? []);
    if (!last || !session || turnAction.current) return;
    turnAction.current = true;
    pinToLatest();
    try {
      const content = editablePromptText(last.content, last.attachments);
      let pending: File[] = [];
      if (last.attachments?.length) {
        // Read the files before the rewind can remove them from the guest.
        const reloaded = await reloadAttachments(session.id, last.attachments);
        if (reloaded.missing.length) {
          showNotice(
            `Couldn't reload ${reloaded.missing.join(", ")}. Check the message and attach it again.`,
          );
          setEditing({ messageId: last.id });
          setText(content);
          setFiles(reloaded.files);
          box.current?.focus();
          return;
        }
        pending = reloaded.files;
      }
      if (rewind) await undo();
      await sendChat(content, false, undefined, pending);
    } finally {
      turnAction.current = false;
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* ignore */
    }
  }

  actionRefs.current.editLast = () => {
    void editLast();
  };
  actionRefs.current.retryLast = () => {
    retryLast();
  };
  actionRefs.current.copyText = (value) => {
    void copyText(value);
  };

  const dailySpendHint = useDailySpendHint(
    state.config?.budgets,
    (session?.usage?.inputTokens ?? 0) + (session?.usage?.outputTokens ?? 0),
  );

  if (!session) return null;
  const canResume = turning && session.pauseAfterRound;
  const provider = state.config?.providers.find((p) => p.id === session.providerId);
  const usagePreview = draftUsage(session, withContext(text, extra), provider);
  const hostChat = sessionRuntime(session) === "host";
  const percentage = Math.min(
    100,
    Math.round((100 * usagePreview.used) / Math.max(1, usagePreview.limit)),
  );
  const usage =
    usagePreview.used.toLocaleString() +
    " / " +
    usagePreview.limit.toLocaleString() +
    " estimated tokens · " +
    Math.max(0, usagePreview.limit - usagePreview.used).toLocaleString() +
    " remaining";
  const docker = sessionRuntime(session) === "docker";
  const draftCost = estimateUsd(
    { inputTokens: usagePreview.draft, outputTokens: 0 },
    resolveUsageRates(provider, session.model),
  );
  const lastUsage =
    [...session.messages].reverse().find((m) => m.role === "assistant" && m.usage)?.usage ??
    session.usage;
  const peers = Array.from(
    new Set([...compareGroup(session, state.sessions), ...teamMembers]),
  ).filter((s) => s.id !== session.id && !s.archived);
  const runningPeers = peers.filter((a) => a.status === "running").length;
  const worker = (state.config?.workers ?? []).find((row) => row.id === session.backendId);
  const usageHint = formatUsageHint(
    lastUsage,
    resolveUsageRates(provider, session.model),
    workerComputeUsd(session, worker),
  );
  const turnUsageText = turnOutcome?.usage
    ? formatUsageHint(turnOutcome.usage, resolveUsageRates(provider, session.model))
    : undefined;
  const parentId = worktreeMergeParent(session);
  const mergeWorktree =
    parentId && turnOutcome?.files.length
      ? async () => {
          const parent = await withRiskConfirm((approveRisk) =>
            api.mergeWorker(parentId, session.id, { approveRisk }),
          );
          dispatch({ type: "session", session: parent });
        }
      : undefined;
  if (mergeWorktree) actionRefs.current.mergeWorktree = mergeWorktree;
  const lastUser = lastUserMessage(messages);
  const objective =
    options.sticky && !viewing
      ? [...storedMessages]
          .reverse()
          .find((m) => m.role === "user" && !m.steer && !isHiddenChatMessage(m))
      : undefined;
  const last = messages[messages.length - 1];
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const workingOnBlank =
    turning && lastAssistant && isBlankAssistant(lastAssistant) && last?.id === lastAssistant.id
      ? lastAssistant.id
      : undefined;
  const showTailWorking =
    ((waitingClone || waitingBuild || waitingGuest || waitingStartNote) && !workingOnBlank) ||
    (turning &&
      !workingOnBlank &&
      (isCanvasSession(session) || (!hasOpenTool(messages) && last?.role !== "assistant")));
  const liveThought = viewing
    ? viewing.status === "running"
      ? (viewing.lastLine ?? "")
      : ""
    : turning
      ? (state.thinking[session.id] ?? "")
      : "";
  const activeTurn = turning
    ? turnProgress(session.messages, state.thinking[session.id])
    : undefined;
  const localWaitLabel =
    !viewing &&
    turning &&
    activeTurn?.phase === "Waiting for agent" &&
    !waitingGuest &&
    !waitingStartNote &&
    !waitingClone &&
    !waitingBuild &&
    !liveThought
      ? localModelWaitLabel(provider)
      : undefined;
  const serverTurnStatus = !viewing && session ? state.turnStatus[session.id] : undefined;
  const workingLabel = viewing
    ? "Working…"
    : serverTurnStatus
      ? serverTurnStatus
      : waitingBuild
        ? IMAGE_BUILD_WAIT_STATUS
        : waitingGuest || waitingStartNote
          ? "Waiting for the guest…"
          : waitingClone
            ? CLONE_WAIT_STATUS
            : liveThought && thoughtTraces
              ? "Thinking…"
              : localWaitLabel
                ? localWaitLabel
                : isCanvasSession(session)
                  ? "Working on the canvas…"
                  : "Working…";
  const thinkingSnippet = thoughtTraces
    ? liveThought || (localWaitLabel ? (localModelWaitHint(provider) ?? "") : "")
    : "";
  const composerWorking =
    turning && !waitingGuest && !waitingStartNote && !waitingClone && !waitingBuild
      ? liveThought && thoughtTraces
        ? "Thinking…"
        : (localWaitLabel ?? "Agent is working")
      : null;

  const composerMeta = [
    recording ? "Recording · /record to save" : null,
    planning ? "Plan mode" : null,
    waitingBuild ? IMAGE_BUILD_WAIT_STATUS : null,
    waitingGuest && !waitingBuild ? `Guest starting · ${vm?.status} · you can still chat` : null,
    waitingClone ? CLONE_WAIT_STATUS : null,
    localWaitLabel,
    queue.length ? `${queue.length} queued` : null,
    dailySpendHint,
  ]
    .filter(Boolean)
    .join(" · ");
  // Token counts stay quiet until the composer is hovered or focused; spend over $0 stays visible.
  const usageParts = splitUsageText(usageHint);
  const usageQuiet = [usageParts.tokens, usageParts.paid ? undefined : usageParts.cost]
    .filter(Boolean)
    .join(" · ");

  return (
    <section
      className="chat"
      data-focus={options.focus || undefined}
      data-tint={options.tint}
      data-drag={drag || undefined}
      style={
        {
          "--inspector": "min(" + options.panelWidth + "px, 58%)",
          "--desk-width": options.width + "px",
          "--desk-font": options.size + "px",
        } as React.CSSProperties
      }
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          setDrag(false);
      }}
      onDragOver={(event) => {
        if (
          !viewing &&
          event.dataTransfer?.types?.some(
            (t) => t === contextMime || t === "application/x-locus-chat",
          )
        ) {
          event.preventDefault();
          return;
        }
        if (!viewing && event.dataTransfer?.types?.includes("Files")) {
          event.preventDefault();
          setDrag(true);
        }
      }}
      onDrop={(event) => {
        setDrag(false);
        if (viewing) return;
        const dropped = event.dataTransfer.getData?.(contextMime);
        const chat = event.dataTransfer.getData?.("application/x-locus-chat");
        if (dropped || chat) {
          event.preventDefault();
          const source = chat ? state.sessions.find((s) => s.id === chat) : undefined;
          const reply = source?.messages
            .filter((m) => m.role === "assistant" && !isHiddenChatMessage(m) && m.content.trim())
            .at(-1);
          if (dropped) insert(dropped);
          else if (reply)
            insert(
              "> Reply to [" +
                reply.id +
                "]\n> " +
                operatorVisibleText(reply.role, reply.content).replaceAll("\n", "\n> "),
            );
          else setSendError("No reply available in this chat.");
          return;
        }
        const entries = Array.from(event.dataTransfer.items ?? [])
          .map((item) => item.webkitGetAsEntry?.())
          .filter((e): e is FileSystemEntry => !!e);
        if (entries.some((e) => e.isDirectory)) {
          event.preventDefault();
          void folderFiles(entries, MAX_CHAT_ATTACHMENTS - files.length)
            .then((rows) => {
              if (sessionRef.current?.id !== session.id) return;
              const invalid = firstOversizeAttachment(rows);
              if (invalid || files.length + rows.length > MAX_CHAT_ATTACHMENTS) {
                setSendError("Check folder file sizes and attachment count.");
                return;
              }
              setFiles((prev) => mergeComposerFiles(prev, rows));
            })
            .catch((err) => setSendError(String(err)));
          return;
        }
        const incoming = filesFromDataTransfer(event.dataTransfer);
        if (!incoming.length) return;
        event.preventDefault();
        const oversize = firstOversizeAttachment(incoming);
        if (oversize) {
          setSendError(oversize);
          return;
        }
        setSendError(null);
        setFiles((rows) => mergeComposerFiles(rows, incoming));
      }}

      data-activity={mode}
      data-density={compact ? "compact" : "comfortable"}
      id="chat-pane"
      tabIndex={-1}
    >
      {!viewing && (
        <ConversationContext.Provider value={controls}>
          <ChatDesk
            chatSlot={chatSlot}
            key={session.id}
            {...{
              session,
              peers,
              marks,
              options,
              change,
              page,
              show,
              artifact,
              choose,
              insert,
              extra,
              files,
              usage,
              progress,
            }}
            open={onOpenPath}
            panel={setPanel}
            outcome={turnOutcome}
            jump={(id) => {
              unpinThread();
              setJumpId(id);
            }}
            actions={{
              Find: () => {
                setFindOpen(true);
                requestAnimationFrame(() => findInput.current?.focus());
              },
              Navigate: () => setDeck("library"),
              Context: () => setPanel({ kind: "context" }),
              Bookmarks: () => setPanel({ kind: "bookmarks" }),
              "Team activity": () => setPanel({ kind: "team" }),
              Roundtable: () => setDeck("discussion"),
              Expand: openStudio,
              "Conversation inbox": () => show("Inbox"),
              "Change review": () => show("Review"),
              "Permissions and evidence": () => show("Trust"),
              "Agent task board": () => show("Plan"),
              Knowledge: () => show("Memory"),
              "Expand tool activity": () => {
                setMode("Detailed");
                savePref("mode", "Detailed");
                thread.current
                  ?.querySelectorAll<HTMLDetailsElement>("details.tool-activity")
                  .forEach((d) => (d.open = true));
              },
              "Collapse tool activity": () => {
                setMode("Clean");
                savePref("mode", "Clean");
                thread.current
                  ?.querySelectorAll<HTMLDetailsElement>("details.tool-activity")
                  .forEach((d) => (d.open = false));
              },
              "Model picker": onSwitchModel,
              "Focus composer": () => box.current?.focus(),
              "Insert file mention": () => {
                setText((t) => t + (t && !t.endsWith(" ") ? " " : "") + "@");
                requestAnimationFrame(() => box.current?.focus());
              },
              "Select agent": () => show("Agents"),
              "Configure tool activity": () => setPanel({ kind: "context" }),
              "View branch history": () => setDeck("library"),
              Handover: () => setPanel({ kind: "handover" }),
              "Split and compare": () => show("Agents"),
              Files: () => show("Files"),
              Artefacts: () => show("Artefacts"),
              "Export and settings": () => show("Settings"),
              "Focus mode": () => change({ focus: !options.focus }),
              Outline: () => show("Outline"),
            }}
          />
        </ConversationContext.Provider>
      )}
      <div className="sr-only" role="status" aria-live="polite" data-testid="turn-status-live">
        {viewing ? "" : turnStatus}
      </div>
      {session?.playbook?.includes("LOCUS_UNITY_WORKFLOW") && state.section !== "games" ? (
        <UnityProjectPanel sessionId={session.id} />
      ) : null}
      {state.setup && !state.setup.hasProvider ? (
        <div className="net-banner warn" role="status" data-testid="demo-mode-banner">
          Demo mode — replies are simulated until you add a provider.
          <button
            type="button"
            className="btn small ghost"
            onClick={() => openSettings(dispatch, "providers")}
          >
            Set up provider
          </button>
        </div>
      ) : null}
      {(!state.connected || sendError) && (
        <div className="net-banners">
          {!state.connected && (
            <div className="net-banner" role="status">
              Reconnecting… missed chat will catch up when the link is back.
              <button
                type="button"
                className="btn small ghost"
                data-testid="retry-events"
                onClick={() => retryEvents()}
              >
                Retry now
              </button>
            </div>
          )}
          {sendError && (
            <div className="net-banner warn" role="alert">
              {sendError}
              <button
                type="button"
                className="btn small ghost"
                data-testid="retry-send"
                onClick={() => {
                  if (text.trim() || files.length) void send();
                  else retryLast();
                }}
              >
                Retry send
              </button>
            </div>
          )}
        </div>
      )}
      {viewing ? null : <CompareBanner session={session} />}
      {viewing ? null : <BoundReposBar session={session} />}
      {viewing ? null : <FeatureNudge session={session} />}
      {viewing ? (
        <div className="subagent-banner" data-testid="subagent-banner">
          <button type="button" className="btn small ghost" onClick={() => setOpenSubagent(null)}>
            Back
          </button>
          <span className="subagent-banner-copy">
            <strong>{agentLabel(viewing)} subagent</strong>
            <span>{viewing.task}</span>
          </span>
          <span className="subagent-banner-status" data-status={viewing.status}>
            <SubagentStatus agent={viewing} />
          </span>
        </div>
      ) : null}
      {!viewing ? <SampleRetryCard session={session} /> : null}
      {session.needsHuman?.trim() && !viewing ? (
        <div className="needs-you-banner" role="status">
          <span>Needs you — {session.needsHuman.trim()}</span>
          <button type="button" className="btn small ghost" onClick={() => void dismissNeedsYou()}>
            Dismiss
          </button>
        </div>
      ) : null}
      {newMarkerId && !viewing && (
        <CatchUp
          key={session.id + newMarkerId}
          session={session}
          marker={newMarkerId}
          latest={pinToLatest}
          jump={(id) => {
            setFindOpen(false);
            setFindQuery("");
            unpinThread();
            setJumpId(id);
          }}
        />
      )}
      {objective && (
        <div className="desk-sticky">
          {operatorVisibleText(objective.role, objective.content).slice(0, 240)}
        </div>
      )}
      <div className="thread-wrap">
        {findOpen ? (
          <div className="chat-find" role="search">
            <SearchField
              ref={findInput}
              className="search"
              wrapClassName="chat-find-wrap"
              value={findQuery}
              placeholder="Find in chat"
              aria-label="Find in chat"
              onChange={(event) => setFindQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!findHits.length) return;
                setFindIndex((current) =>
                  stepChatFindIndex(findHits.length, current, event.shiftKey ? -1 : 1),
                );
              }}
            />
            {findActiveId && (
              <span className="find-excerpt">
                {(() => {
                  const m = messages.find((m) => m.id === findActiveId);
                  if (!m) return "";
                  const value = operatorVisibleText(m.role, m.content);
                  const start = Math.max(
                    0,
                    value.toLowerCase().indexOf(findQuery.trim().toLowerCase()) - 40,
                  );
                  return (start ? "…" : "") + value.slice(start, start + 120);
                })()}
              </span>
            )}
            {findQuery.trim() ? (
              <span className="chat-find-count" role="status">
                {findHits.length
                  ? `${Math.min(findIndex, findHits.length - 1) + 1} of ${findHits.length}`
                  : "No matches"}
              </span>
            ) : null}
            <button
              type="button"
              className="btn small ghost"
              disabled={!findHits.length}
              onClick={() =>
                setFindIndex((current) => stepChatFindIndex(findHits.length, current, -1))
              }
            >
              Prev
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={!findHits.length}
              onClick={() =>
                setFindIndex((current) => stepChatFindIndex(findHits.length, current, 1))
              }
            >
              Next
            </button>
            <button
              type="button"
              className="btn icon ghost small"
              aria-label="Close find"
              onClick={() => {
                setFindOpen(false);
                setFindQuery("");
                box.current?.focus();
              }}
            >
              <IconClose />
            </button>
          </div>
        ) : null}
        <ConversationContext.Provider value={viewing ? null : controls}>
          <ActivityContext.Provider value={mode}>
            <SearchContext.Provider value={findQuery.trim()}>
              <ChatThread
                threadRef={thread}
                onScroll={onThreadScroll}
                followLatest={!showJump && !findOpen}
                session={session}
                clusters={threadClusters}
                messages={messages}
                viewing={viewing}
                swarmMode={swarmMode}
                thoughtTraces={thoughtTraces}
                hideLifecycleIds={hideLifecycleIds}
                newMarkerId={newMarkerId}
                findHits={findHits}
                findActiveId={jumpId ?? findActiveId}
                turnDiffs={turnDiffs}
                turnOutcome={turnOutcome}
                cloneStartId={cloneStartId}
                cloneProgress={cloneProgress}
                buildStartId={buildStartId}
                imageProgress={imageProgress}
                bootProgress={bootProgress}
                onRetryBoot={canRetryBoot ? onRetryBoot : undefined}
                waitingGuest={waitingGuest}
                waitingStartNote={waitingStartNote}
                workingOnBlank={workingOnBlank}
                showTailWorking={showTailWorking}
                workingLabel={workingLabel}
                thinkingSnippet={thinkingSnippet}
                lastUserId={lastUser?.id}
                turning={turning}
                outboundId={outboundVisible?.id}
                teamName={teamName}
                teamMembers={teamMembers}
                hostChat={hostChat}
                docker={docker}
                onOpenPath={onOpenPath}
                onOpenSubagent={setOpenSubagent}
                onEditLast={onEditLast}
                onRetryLast={onRetryLast}
                onCopyText={onCopyText}
                onRemoveSubscription={onRemoveSubscription}
                onContinue={onContinue}
                onUndoTurn={onUndoTurn}
                turnUsageText={turnUsageText}
                onMergeWorktree={mergeWorktree ? onMergeWorktree : undefined}
                onSwitchModel={onSwitchModel}
                onOpenSettings={onOpenSettings}
              />
            </SearchContext.Provider>
          </ActivityContext.Provider>
        </ConversationContext.Provider>
        {showJump ? (
          <button
            type="button"
            className="jump-latest"
            data-testid="jump-latest"
            onClick={() => pinToLatest()}
          >
            {jumpToLatestLabel(jumpNewCount)}
          </button>
        ) : null}
      </div>
      {docker && !viewing ? <DockerDownSessionNotice session={session} /> : null}
      {viewing ? (
        <div className="composer-wrap">
          <div className="subagent-readonly" data-testid="subagent-readonly">
            <p>This subagent is read-only. You can&apos;t send messages here.</p>
            <button type="button" className="btn small" onClick={() => setOpenSubagent(null)}>
              Back to parent
            </button>
          </div>
        </div>
      ) : (
        <div className="composer-wrap">
          <div className="composer-extras">
            {deck === "studio" && (
              <ComposerStudio
                selection={selection}
                key={`ComposerStudio:${session.id}`}
                session={session}
                text={text}
                files={files}
                close={() => setDeck(null)}
                replace={(value) => {
                  recoveries.set(session.id, { text, files });
                  setRecovery({ text, files });
                  setText(value);
                }}
                replaceFile={(old, next) =>
                  setFiles((rows) => rows.map((f) => (f === old ? next : f)))
                }
              />
            )}
            {deck === "library" && (
              <ChatLibrary
                key={`ChatLibrary:${session.id}`}
                session={session}
                close={() => setDeck(null)}
                insert={insert}
                jump={(id) => {
                  unpinThread();
                  setJumpId(id);
                }}
              />
            )}
            {deck === "discussion" && (
              <Discussion
                key={`Discussion:${session.id}`}
                seed={seed}
                retain={reviews.keep}
                session={session}
                text={text}
                providers={state.config?.providers ?? []}
                close={() => {
                  setSeed(undefined);
                  setDeck(null);
                }}
                insert={insert}
              />
            )}
            {report?.sessionId === session.id && (
              <DiscussionReport
                key={reviews.index}
                report={report}
                history={reviews.reports}
                active={reviews.index}
                select={reviews.select}
                insert={insert}
                jump={controls.jump}
                update={reviews.update}
                close={reviews.dismiss}
                compare={(text) => discuss({ text, mode: "Consensus" })}
              />
            )}
            {turnStatus === "Stopped" && !turning && (
              <div className="chat-row">
                <strong>Task stopped</strong>
                {turnOutcome && (
                  <span>
                    {turnOutcome.files.length} files changed ·{" "}
                    {turnOutcome.checks?.filter((c) => c.passed && !c.outdated).length ?? 0} current
                    checks passed
                  </span>
                )}
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    insert(
                      "Inspect the current workspace and previous results before resuming the interrupted request. Do not repeat completed steps or external actions. Verify remaining work.",
                    )
                  }
                >
                  Draft resume request
                </button>
                <button type="button" className="btn small" onClick={() => show("Review")}>
                  Review changes
                </button>
                <button type="button" className="btn small" onClick={() => setTurnStatus("")}>
                  Dismiss
                </button>
              </div>
            )}
            {recovery && (
              <div className="chat-row">
                Saved draft
                <button
                  className="btn small"
                  onClick={() => {
                    const all = [...new Set([...files, ...recovery.files])];
                    const next = withContext(text, recovery.text);
                    const issue = chatInputError(next, all.length);
                    if (issue) {
                      setSendError(issue);
                      return;
                    }
                    setText(next);
                    setFiles(all);
                    recoveries.delete(session.id);
                    setRecovery(undefined);
                  }}
                >
                  Restore alongside current
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    recoveries.delete(session.id);
                    setRecovery(undefined);
                  }}
                >
                  Dismiss
                </button>
              </div>
            )}
            {(canResume || usagePreview.near) && (
              <div className="chat-row">
                {canResume && (
                  <button
                    className="btn small"
                    onClick={() =>
                      void api
                        .patchSession(session.id, { pauseAfterRound: false })
                        .then((updated) => dispatch({ type: "session", session: updated }))
                        .catch((err) => setSendError(String(err)))
                    }
                  >
                    Resume agent
                  </button>
                )}
                {usagePreview.near && (
                  <button className="btn small" onClick={() => setPanel({ kind: "handover" })}>
                    Context nearly full · Prepare handover
                  </button>
                )}
              </div>
            )}
            {dock && peers.length > 0 && (
              <div className="team-dock">
                {peers.map((p) => (
                  <button
                    key={p.id}
                    className="btn small"
                    onClick={() => dispatch({ type: "select", id: p.id })}
                  >
                    {p.title} · {p.status}
                  </button>
                ))}
                <button
                  className="btn small"
                  onClick={() => {
                    setDock(false);
                    savePref("dock", false);
                  }}
                >
                  Hide team
                </button>
              </div>
            )}
            {pendingDelay > 0 && (
              <div className="chat-row" role="status">
                Sending after {pendingDelay}s delay{" "}
                <button className="btn" onClick={cancelDelay}>
                  Undo send
                </button>
              </div>
            )}
            {fileStatus && (
              <div className="chat-row" role="status">
                <progress />
                {fileStatus}
              </div>
            )}
            {text.length >= 4 && (
              <DraftHints
                session={session}
                text={text}
                paths={turnOutcome?.files.map((f) => f.path) ?? []}
                update={(value) => {
                  setText(value);
                  box.current?.focus();
                }}
              />
            )}
            {completions.length > 0 && (
              <div className="chat-row">
                {completions.map((t) => (
                  <button className="btn small" key={t} onClick={() => setText(t)}>
                    {t.slice(0, 75)}
                  </button>
                ))}
              </div>
            )}
            {/@(files|changes|terminal|errors|selection|branch|agent|conversation|memory)(?=\s|$)/.test(
              text,
            ) && (
              <div className="chat-row">
                <button className="btn small" onClick={openStudio}>
                  Preview reference before sending · unexpanded tokens are plain text
                </button>
              </div>
            )}
            <div className="desk-composer-actions">
              {!swarmMode && (
                <ContextMeter
                  preview={{
                    percentage,
                    usage,
                    used: usagePreview.used,
                    limit: usagePreview.limit,
                    draft: usagePreview.draft,
                    reserved: usagePreview.reserved,
                    inspect: () => show("Context"),
                  }}
                  session={session}
                  kind={provider?.kind}
                  baseUrl={provider?.baseUrl}
                  providerName={provider?.name}
                  contextWindows={provider?.contextWindows}
                  canClear={canClearChat(session)}
                  onClear={() => void clearChat()}
                  onNewChat={() => {
                    const fork = composerOverflowCommands(sessionRuntime(session)).find(
                      (cmd) => cmd.id === "fork",
                    );
                    if (fork) void runSlash(fork);
                  }}
                />
              )}
              {options.advanced && lastUser && !turning && (
                <button type="button" onClick={() => setDeck("discussion")}>
                  Roundtable
                </button>
              )}
              {options.advanced && runningPeers > 0 ? (
                <button
                  onClick={() => show("Agents")}
                  title={`${runningPeers} agent${runningPeers === 1 ? "" : "s"} running alongside this chat`}
                >
                  Agents · {runningPeers}
                </button>
              ) : null}
              {percentage >= 85 && (
                <button type="button" onClick={() => controls.open({ kind: "handover" })}>
                  Context ≈ {percentage}% · Prepare handover
                </button>
              )}
              {draftCost != null && draftCost > 0 && (
                <small title="Estimated input for this draft only. Excludes history, output and files.">
                  Draft ≈ {formatUsd(draftCost)}
                </small>
              )}
              {pasteType && (files.length > 0 || text) && (
                <button type="button" onClick={openStudio}>
                  Preview {pasteType.toLowerCase()} paste
                </button>
              )}
              <DraftOptions
                key={
                  session.id + ":" + String(session.messages.length === 0) + ":" + String(ephemeral)
                }
                text={text}
                pins={pins}
                excluded={excluded}
                toggle={(p) =>
                  exclude((list) => (list.includes(p) ? list.filter((v) => v !== p) : [...list, p]))
                }
                depth={depth}
                choose={chooseDepth}
                replace={setText}
                personal={!ephemeral}
                instructions={session.instructions ?? ""}
                extra={extra}
              />
              <button onClick={openStudio}>Expand</button>
            </div>
            {panel && (
              <ConversationDialog
                key={`ConversationDialog:${session.id}`}
                panel={panel}
                session={session}
                close={() => setPanel(null)}
                insert={insert}
                marks={marks}
                bookmark={(id) =>
                  storeMarks(
                    marks.includes(id) ? marks.filter((x) => x !== id) : [...marks, id],
                    labels,
                    sync,
                  )
                }
                preferences={{
                  compact,
                  setCompact: (v) => {
                    setCompact(v);
                    savePref("compact", v);
                  },
                  quote: updateQuote,
                  pins,
                  updatePins,
                  extra,
                  labels,
                  sync,
                  rename: (id, label) => storeMarks(marks, { ...labels, [id]: label }, sync),
                  toggleSync: () =>
                    storeMarks(
                      [...new Set([...marks, ...(remoteMarks ?? []).map((b) => b.id)])],
                      {
                        ...Object.fromEntries((remoteMarks ?? []).map((b) => [b.id, b.label])),
                        ...labels,
                      },
                      !sync,
                    ),
                  dock: () => {
                    setDock(true);
                    savePref("dock", true);
                    setPanel(null);
                  },
                }}
                jump={(id) => {
                  setFindOpen(false);
                  setFindQuery("");
                  if (thread.current && thread.current.scrollHeight > thread.current.clientHeight)
                    unpinThread();
                  setJumpId(id);
                }}
                team={peers}
                outcome={turnOutcome}
                files={files}
                text={text}
                focus={
                  state.workspaceFocus?.sessionId === session.id
                    ? state.workspaceFocus.path
                    : undefined
                }
                includeFocus={includeFocus}
                toggleFocus={() => {
                  setIncludeFocus(!includeFocus);
                  savePref(workspaceKey, !includeFocus);
                }}
                mode={mode}
                setMode={(v) => {
                  setMode(v);
                  savePref("mode", v);
                }}
                removeFile={(file) => setFiles((rows) => rows.filter((f) => f !== file))}
              />
            )}
            {session.plan ? (
              <PlanCard
                key={session.id + ":" + (session.plan.messageId ?? "")}
                session={session}
                onStop={stop}
                stopping={stopping}
              />
            ) : null}
            {editing ? (
              <p className="plan-arm composer-editing" data-testid="composer-editing" role="status">
                <span>
                  Editing your last message.
                  {canRewind(session)
                    ? " Sending rewinds the chat and the guest disk to before it."
                    : " Sending posts it as a new message."}
                </span>
                <button type="button" className="btn small ghost" onClick={cancelEdit}>
                  Cancel edit
                </button>
              </p>
            ) : null}
            {planning ? (
              <p className="plan-arm" data-testid="plan-arm">
                Plan mode — describe the task. The agent will outline steps; you hit Run.
              </p>
            ) : null}
            {queue.length > 0 && (
              <div className="prompt-queue" aria-label="Queued prompts">
                <div className="prompt-queue-head">
                  <span>{session.queuePaused ? "Queue paused" : "Up next"}</span>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() =>
                      void api
                        .patchSession(session.id, { queuePaused: !session.queuePaused })
                        .then((updated) => dispatch({ type: "session", session: updated }))
                        .catch(() => setSendError("Could not update queue"))
                    }
                  >
                    {session.queuePaused ? (
                      <>
                        <IconPlay /> Resume
                      </>
                    ) : (
                      "Pause"
                    )}
                  </button>
                </div>
                {queue.map((item, index) => (
                  <div className="prompt-queue-item" key={item.id}>
                    {queueItemBadge(item) ? <em>{queueItemBadge(item)}</em> : null}
                    <span title={item.text}>
                      {item.paused ? "On hold · " : ""}
                      {item.text || item.attachments?.map((a) => a.name).join(", ")}
                    </span>
                    <div className="prompt-queue-actions">
                      <button
                        type="button"
                        className="btn small ghost"
                        aria-label="Edit queued prompt"
                        onClick={() =>
                          setPanel({
                            kind: "edit",
                            id: item.id,
                            text: item.text,
                            paused: item.paused,
                          })
                        }
                      >
                        Edit
                      </button>
                      {queue.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="btn small ghost"
                            disabled={!index}
                            aria-label="Move prompt up"
                            onClick={() => void changeQueue(item.id, "up")}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="btn small ghost"
                            disabled={index === queue.length - 1}
                            aria-label="Move prompt down"
                            onClick={() => void changeQueue(item.id, "down")}
                          >
                            ↓
                          </button>
                        </>
                      )}
                      <Tooltip
                        label={
                          turning
                            ? "Send now — interrupt this turn and run this prompt"
                            : "Send now"
                        }
                      >
                        <button
                          type="button"
                          className="btn icon ghost"
                          aria-label={
                            turning
                              ? "Send now — interrupt this turn and run this prompt"
                              : "Send now"
                          }
                          onClick={() => {
                            void api
                              .sendQueueNow(session.id, item.id)
                              .then((updated) => {
                                setSendError(null);
                                dispatch({ type: "session", session: updated });
                              })
                              .catch((err: unknown) => {
                                setSendError(
                                  err instanceof Error
                                    ? err.message
                                    : "Couldn't send the queued prompt now.",
                                );
                              });
                          }}
                        >
                          <IconSend />
                        </button>
                      </Tooltip>
                      <Tooltip label="Remove from queue">
                        <button
                          type="button"
                          className="btn icon ghost"
                          aria-label="Remove from queue"
                          onClick={() => void changeQueue(item.id, "remove")}
                        >
                          <IconClose />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div
            className="composer"
            onPaste={(event: ClipboardEvent<HTMLDivElement>) => {
              const pasted = event.clipboardData?.getData?.("text/plain");
              if (pasted) setPasteType(classifyPaste(pasted));
              const incoming = composerFilesFromClipboard(
                event.clipboardData,
                files.map((file) => file.name),
              );
              if (!incoming.length) return;
              event.preventDefault();
              const oversize = firstOversizeAttachment(incoming);
              if (oversize) {
                setSendError(oversize);
                return;
              }
              setSendError(null);
              const el = box.current;
              const current = el?.value ?? text;
              const caret = el?.selectionStart ?? current.length;
              const next = applyComposerPaste(
                current,
                caret,
                files,
                incoming,
                el?.selectionEnd ?? caret,
              );
              setText(next.text);
              setFiles(next.files);
              queueMicrotask(() => {
                const el = box.current;
                if (!el) return;
                el.focus();
                el.selectionStart = el.selectionEnd = next.cursor;
              });
            }}
          >
            {session &&
            rankedCommands(text, session, mergeSkills(state.config?.skills, repoSkills)).length >
              0 ? (
              <SlashMenu
                query={text}
                session={session}
                skills={mergeSkills(state.config?.skills, repoSkills)}
                activeIndex={slashIndex}
                onPick={pickSlash}
              />
            ) : teammateHits.length ? (
              <TeammateMentionMenu
                items={teammateHits}
                activeIndex={mentionIndex}
                onPick={pickTeammateMention}
              />
            ) : assetHits.length ? (
              <AssetMentionMenu
                items={assetHits}
                activeIndex={mentionIndex}
                onPick={pickAssetMention}
              />
            ) : mentionHits.length ? (
              <FileMentionMenu
                items={mentionHits}
                activeIndex={mentionIndex}
                onPick={pickMention}
              />
            ) : null}
            <div className="composer-shell">
              <div className="composer-head">
                {turning && escArmed ? (
                  <strong role="status" data-testid="esc-stop-hint">
                    Press Esc again to stop.
                  </strong>
                ) : activeTurn ? (
                  <LiveProgress
                    key={session.id}
                    progress={activeTurn}
                    insert={insert}
                    switchModel={onSwitchModel}
                    working={composerWorking}
                    status={serverTurnStatus}
                    session={session}
                    connected={state.connected}
                  />
                ) : lastUser ? null : (
                  // First-run hint only: once a message is sent, the shortcut lives in the
                  // Send button's tooltip.
                  <span className="composer-shortcuts" data-testid="composer-shortcuts">
                    {options.enter ? (
                      <>
                        Enter to send<span> · Shift+Enter for a new line</span>
                      </>
                    ) : (
                      "Ctrl/⌘+Enter to send"
                    )}
                  </span>
                )}
                {composerMeta || usageHint ? (
                  <span className="composer-meta">
                    {composerMeta}
                    {usageHint ? (
                      <span
                        className="composer-usage"
                        data-testid="composer-usage"
                        title={`Last request: ${usageHint}. The turn summary in the chat totals every request in a turn.`}
                        aria-label={`Last request: ${usageHint}`}
                        tabIndex={0}
                      >
                        {usageParts.paid
                          ? `${composerMeta ? " · " : ""}Last request ${usageParts.cost}`
                          : null}
                        {usageQuiet ? (
                          <span className="usage-quiet">
                            {usageParts.paid || composerMeta ? " · " : ""}
                            {usageParts.paid ? usageQuiet : `Last request · ${usageQuiet}`}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </div>
              {canLinkAssetSessions(session.kind) && session.assetRefs?.length ? (
                <div className="linked-assets" data-testid="linked-assets">
                  {session.assetRefs.map((row) => (
                    <button
                      key={row.sessionId}
                      type="button"
                      className="linked-asset-chip"
                      title={`Remove @asset:${row.slug}`}
                      onClick={() => {
                        void api
                          .patchSession(session.id, {
                            assetRefs: (session.assetRefs ?? []).filter(
                              (item) => item.sessionId !== row.sessionId,
                            ),
                          })
                          .then((updated) => dispatch({ type: "session", session: updated }))
                          .catch(() => undefined);
                      }}
                    >
                      @{row.slug}
                      <span aria-hidden="true">×</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {excerpt && sourceId && (
                <SelectionActions
                  excerpt={excerpt}
                  id={sourceId}
                  insert={insert}
                  jump={controls.jump}
                  copy={copyText}
                  discuss={discuss}
                />
              )}
              {extra && (
                <details className="chat-verification">
                  <summary>Preview attached context</summary>
                  <pre>{extra}</pre>
                </details>
              )}
              {quote && (
                <div className="reply-chip">
                  <span>{quote.slice(0, 200)}</span>
                  <button className="btn small" onClick={() => updateQuote("")}>
                    Remove quote
                  </button>
                </div>
              )}
              {(pins.length > 0 || text.includes("@")) && (
                <div className="chat-row">
                  {pins.map((p, i) => (
                    <button
                      key={i}
                      className="btn small"
                      title={p.value}
                      onClick={() => updatePins(pins.filter((x) => x !== p))}
                    >
                      Pinned · {p.value.slice(0, 35)} ×
                    </button>
                  ))}
                  {fileMentions(text).map((path) => (
                    <button
                      key={path}
                      className="btn small"
                      onClick={() => setText(text.replace("@" + path, ""))}
                    >
                      @{path} ×
                    </button>
                  ))}
                </div>
              )}
              <ContextDrops text={text} replace={setText} />
              <ComposerTextarea
                textareaRef={box}
                value={text}
                files={files}
                placeholder={
                  isHumanDriving(session)
                    ? "Send a message to hand the guest back to the agent…"
                    : turning
                      ? "Add guidance for the running turn…"
                      : planning
                        ? "Describe the task to plan…"
                        : isGameSession(session)
                          ? "One change per send, or @asset to use an Assets chat…"
                          : isCanvasSession(session)
                            ? "Describe a change, or click Comment on the canvas…"
                            : swarmMode
                              ? "Message the team…"
                              : turnOutcome?.checks?.some((c) => !c.passed)
                                ? "Investigate the failed checks…"
                                : "Message the agent…"
                }
                onChange={(value) => {
                  historyPosition.current.index = -1;
                  if (!value && text.length > 2) {
                    const old = { text, files };
                    recoveries.set(session.id, old);
                    setRecovery(old);
                  }
                  setText(value);
                  setSlashIndex(0);
                  setMentionIndex(0);
                }}
                onKeyDown={(e) => {
                  if (
                    (e.altKey ||
                      (!text &&
                        !files.length &&
                        !e.shiftKey &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.nativeEvent.isComposing &&
                        e.key === "ArrowUp")) &&
                    (e.key === "ArrowUp" || e.key === "ArrowDown")
                  ) {
                    e.preventDefault();
                    const cursor = historyPosition.current;
                    if (cursor.index === -1) cursor.original = text;
                    const index = Math.max(-1, cursor.index + (e.key === "ArrowUp" ? 1 : -1));
                    const next =
                      index === -1 ? cursor.original : previousPrompt(storedMessages, index);
                    if (next !== undefined) {
                      cursor.index = index;
                      setText(next);
                    }
                    return;
                  }
                  const chip = applyComposerChipKey(
                    e.key,
                    text,
                    e.currentTarget.selectionStart ?? text.length,
                    files,
                  );
                  if (chip) {
                    e.preventDefault();
                    setText(chip.text);
                    setFiles(chip.files);
                    queueMicrotask(() => {
                      const el = box.current;
                      if (!el) return;
                      el.selectionStart = el.selectionEnd = chip.cursor;
                    });
                    return;
                  }
                  const items = rankedCommands(
                    text,
                    session,
                    mergeSkills(state.config?.skills, repoSkills),
                  );
                  if (items.length) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setSlashIndex((value) => (value + 1) % items.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setSlashIndex((value) => (value - 1 + items.length) % items.length);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      return;
                    }
                    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                      e.preventDefault();
                      const item = items[slashIndex] ?? items[0];
                      if (item) pickSlash(item);
                      return;
                    }
                  }
                  if (teammateHits.length) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionIndex((value) => (value + 1) % teammateHits.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionIndex(
                        (value) => (value - 1 + teammateHits.length) % teammateHits.length,
                      );
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setTeammateHits([]);
                      return;
                    }
                    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                      e.preventDefault();
                      const hit = teammateHits[mentionIndex] ?? teammateHits[0];
                      if (hit) pickTeammateMention(hit.token);
                      return;
                    }
                  }
                  if (assetHits.length) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionIndex((value) => (value + 1) % assetHits.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionIndex((value) => (value - 1 + assetHits.length) % assetHits.length);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setAssetHits([]);
                      return;
                    }
                    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                      e.preventDefault();
                      const hit = assetHits[mentionIndex] ?? assetHits[0];
                      if (hit) pickAssetMention(hit);
                      return;
                    }
                  }
                  if (mentionHits.length) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionIndex((value) => (value + 1) % mentionHits.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionIndex(
                        (value) => (value - 1 + mentionHits.length) % mentionHits.length,
                      );
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionHits([]);
                      return;
                    }
                    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                      e.preventDefault();
                      const hit = mentionHits[mentionIndex] ?? mentionHits[0];
                      if (hit) pickMention(hit);
                      return;
                    }
                  }
                  if (e.key === "Escape") {
                    if (editing) {
                      e.preventDefault();
                      cancelEdit();
                      return;
                    }
                    if (!turning || findOpen || stopping) return;
                    // Stopping loses the turn's progress: ask for a second, deliberate Esc.
                    e.preventDefault();
                    if (escArmed) {
                      setEscArmed(false);
                      void stop();
                    } else {
                      setEscArmed(true);
                    }
                    return;
                  }
                  if (e.key === "Enter" && e.altKey && turning) {
                    e.preventDefault();
                    void queueFollowup();
                    return;
                  }
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    (options.enter || e.ctrlKey || e.metaKey)
                  ) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              {turning && !viewing && (
                <small className="steer-hint">
                  {options.enter ? "Enter" : "Ctrl/⌘+Enter"} steers now · Alt+Enter queues next
                </small>
              )}
              <div className="composer-bar">
                <ComposerAddButton
                  title={
                    hostChat || sessionVision(session) !== "off"
                      ? "Attach a file (images, text, PDF). Copied into /workspace/.locus-attachments."
                      : "Attach a file. Images copy into /workspace/.locus-attachments but are not sent to the model while Vision is off."
                  }
                  onError={setSendError}
                  onPick={(picked) => setFiles((rows) => mergeComposerFiles(rows, picked))}
                />
                <ComposerFileThumbs
                  files={splitComposerFiles(text, files).bar}
                  onRemove={(index) => {
                    const target = splitComposerFiles(text, files).bar[index];
                    if (!target) return;
                    setFiles((rows) => rows.filter((file) => file !== target));
                  }}
                />
                <LocalDictation key={session.id} insert={insert} compact />
                <div className="composer-overflow" data-testid="composer-commands">
                  <OverflowMenu
                    label={<IconMore />}
                    title="Commands"
                    align="left"
                    toggleClassName="btn small ghost composer-commands"
                  >
                    {options.advanced ? (
                      <>
                        <MenuItem onClick={() => setDeck("discussion")}>
                          <span className="slash-name">Roundtable</span>
                          <span className="slash-hint">Ask several models at once</span>
                        </MenuItem>
                        <MenuItem onClick={() => show("Agents")}>
                          <span className="slash-name">Agents</span>
                          <span className="slash-hint">
                            {runningPeers ? `${runningPeers} running` : "None running"}
                          </span>
                        </MenuItem>
                        <MenuSep />
                      </>
                    ) : null}
                    {isCanvasSession(session) || hostChat ? null : (
                      <MenuItem
                        onClick={() => {
                          const next = sessionVision(session) === "latest" ? "off" : "latest";
                          void api
                            .patchSession(session.id, { vision: next })
                            .then((updated) => dispatch({ type: "session", session: updated }))
                            .catch(() => undefined);
                        }}
                      >
                        <span className="slash-name">Vision</span>
                        <span className="slash-hint">
                          {sessionVision(session) === "latest" ? "On" : "Off"}
                        </span>
                      </MenuItem>
                    )}
                    <MenuItem
                      onClick={() => {
                        const next = !sessionWebSearch(session);
                        void api
                          .patchSession(session.id, { webSearch: next })
                          .then((updated) => dispatch({ type: "session", session: updated }))
                          .catch(() => undefined);
                      }}
                    >
                      <span className="slash-name">Web search</span>
                      <span className="slash-hint">{sessionWebSearch(session) ? "On" : "Off"}</span>
                    </MenuItem>
                    {hostChat ? (
                      <MenuItem
                        onClick={() => {
                          const next = !sessionLiveChrome(session);
                          void api
                            .patchSession(session.id, { liveChrome: next })
                            .then((updated) => dispatch({ type: "session", session: updated }))
                            .catch(() => undefined);
                        }}
                      >
                        <span className="slash-name">Use my Chrome</span>
                        <span className="slash-hint">
                          {sessionLiveChrome(session) ? "On" : "Off"}
                        </span>
                      </MenuItem>
                    ) : null}
                    <MenuSep />
                    {composerOverflowCommands(sessionRuntime(session))
                      .filter((cmd) => cmd.id !== "vision" || !isCanvasSession(session))
                      .map((cmd) => (
                        <MenuItem
                          key={cmd.id}
                          disabled={cmd.id === "clear" && !canClearChat(session)}
                          onClick={() => void runSlash(cmd)}
                        >
                          <span className="slash-name">/{cmd.name}</span>
                          <span className="slash-hint">{cmd.title}</span>
                        </MenuItem>
                      ))}
                    {rewindTargets(session).length > 1 ? (
                      <>
                        <MenuSep />
                        {rewindTargets(session)
                          .slice()
                          .reverse()
                          .slice(1)
                          .map((item, index) => (
                            <MenuItem
                              key={item.id}
                              onClick={() =>
                                setConfirmAction({ kind: "undo", checkpointId: item.id })
                              }
                            >
                              <span className="slash-name">Turn -{index + 1}</span>
                              <span className="slash-hint">
                                {new Date(item.createdAt).toLocaleTimeString()}
                              </span>
                            </MenuItem>
                          ))}
                      </>
                    ) : null}
                    <MenuSep />
                    <MenuItem onClick={() => void saveAsSkill()}>Save as skill…</MenuItem>
                    <p className="composer-overflow-hint">Type / for more</p>
                  </OverflowMenu>
                </div>
                {isCanvasSession(session) || swarmMode ? null : (
                  <SubagentPicker
                    compact
                    value={sessionDefaultSubagent(session)}
                    onChange={(defaultSubagent) => {
                      void api
                        .patchSession(session.id, { defaultSubagent })
                        .then((updated) => dispatch({ type: "session", session: updated }))
                        .catch(() => undefined);
                    }}
                  />
                )}
                {swarmMode || !state.brain || state.brain.empty ? null : (
                  <button
                    type="button"
                    className="brain-composer-chip"
                    title="Open Brain"
                    onClick={() => {
                      if (state.brain?.pendingCount) rememberBrainInbox();
                      dispatch({ type: "section", section: "brain" });
                    }}
                  >
                    Brain ·{" "}
                    {state.brain.pendingCount
                      ? `${state.brain.pendingCount} to review`
                      : `${state.brain.memoryCount} ${state.brain.memoryCount === 1 ? "memory" : "memories"}`}
                  </button>
                )}
                <div className="composer-actions">
                  <ModelPicker
                    draftEstimate={
                      text.trim()
                        ? "Current draft · " +
                          usagePreview.draft.toLocaleString() +
                          " tokens · " +
                          percentage +
                          "% context" +
                          (draftCost != null ? " · " + formatUsd(draftCost) + " input" : "")
                        : undefined
                    }
                    compact
                    providers={state.config?.providers ?? []}
                    providerId={session.providerId}
                    model={session.model}
                    reasoningEffort={session.reasoningEffort}
                    onReasoningEffortChange={(reasoningEffort) => {
                      void api
                        .patchSession(session.id, { reasoningEffort: reasoningEffort ?? null })
                        .then((updated) => dispatch({ type: "session", session: updated }))
                        .catch(() => undefined);
                    }}
                    onChange={async (next) => {
                      const provider = state.config?.providers.find(
                        (p) => p.id === next.providerId,
                      );
                      const limit = resolveContextWindow({ model: next.model, provider }).window;
                      if (
                        limit < usagePreview.limit &&
                        !(await askConfirm({
                          title: "Smaller context window",
                          body:
                            "This model reduces the estimated context window from " +
                            usagePreview.limit.toLocaleString() +
                            " to " +
                            limit.toLocaleString() +
                            " tokens. " +
                            (usagePreview.used > limit
                              ? "Earlier messages may need summarising."
                              : ""),
                          confirmLabel: "Switch model",
                        }))
                      )
                        return;
                      if (sessionRef.current?.id !== session.id) return;
                      saveLastAgent({
                        os: session.os,
                        providerId: next.providerId,
                        model: next.model,
                      });
                      void api
                        .patchSession(session.id, { ...next, reasoningEffort: null })
                        .then((updated) => dispatch({ type: "session", session: updated }))
                        .catch(() => undefined);
                    }}
                  />
                  {turning ? (
                    <button
                      type="button"
                      className="btn small danger"
                      disabled={stopping}
                      aria-keyshortcuts="Escape Escape"
                      title="Stop this turn (Esc twice)"
                      onClick={() => void stop()}
                    >
                      <IconStop /> {stopping ? "Stopping…" : "Stop"}
                    </button>
                  ) : null}
                  {turning ? (
                    <Tooltip
                      label="Send after the current task (Alt+Enter)"
                      disabledReason={
                        !text.trim() && !files.length ? "Write a message first" : undefined
                      }
                    >
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={!text.trim() && !files.length}
                        aria-label="Queue"
                        onClick={() => void queueFollowup()}
                      >
                        Queue next
                      </button>
                    </Tooltip>
                  ) : null}
                  <Tooltip
                    label={
                      turning
                        ? "Guide the current task at the next model step"
                        : options.enter
                          ? "Send (Enter · Shift+Enter for a new line)"
                          : "Send (Ctrl/⌘+Enter)"
                    }
                    disabledReason={
                      !text.trim() && !files.length ? "Write a message first" : undefined
                    }
                  >
                    <button
                      type="button"
                      className="btn primary small composer-send"
                      disabled={!text.trim() && !files.length}
                      data-ready={text.trim() || files.length ? "true" : undefined}
                      aria-label={turning ? "Steer now — send guidance for this turn" : "Send"}
                      onClick={() => void send()}
                    >
                      <span className="composer-send-label">{turning ? "Steer now" : "Send"}</span>
                      <IconReturn />
                    </button>
                  </Tooltip>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {confirmAction ? (
        <ConfirmModal
          title={
            confirmAction.kind === "clear"
              ? "Clear chat?"
              : confirmAction.kind === "retry"
                ? "Rewind and retry?"
                : confirmAction.kind === "edit"
                  ? "Rewind and send your edit?"
                  : "Rewind this turn?"
          }
          body={
            confirmAction.kind === "clear"
              ? CLEAR_CHAT_CONFIRM
              : confirmAction.kind === "retry"
                ? "This restores the chat and the guest disk to before your last message, then sends it again."
                : confirmAction.kind === "edit"
                  ? "This restores the chat and the guest disk to before your last message, then sends the edited one."
                  : "This restores the chat and the guest disk to that checkpoint."
          }
          confirmLabel={
            confirmAction.kind === "clear"
              ? "Clear chat"
              : confirmAction.kind === "retry"
                ? "Rewind and retry"
                : confirmAction.kind === "edit"
                  ? "Rewind and send"
                  : "Rewind"
          }
          danger
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            const next = confirmAction;
            setConfirmAction(null);
            if (next.kind === "clear") void clearChat();
            else if (next.kind === "retry") void runRetry(true);
            else if (next.kind === "edit") void sendEdit(next.content, next.plan, next.files);
            else void undo(next.checkpointId);
          }}
        />
      ) : null}
    </section>
  );
}
