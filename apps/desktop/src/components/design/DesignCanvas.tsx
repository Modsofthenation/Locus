import {
  DEFAULT_PHONE_DEVICE_ID,
  DESIGN_PHONE_DEVICES,
  designPhoneDevice,
  formatPhoneDeviceCaption,
  isGuestReady,
  isGuestStarting,
  isImageBuildWaiting,
  imageBuildStartNote,
  isMobileDesignSession,
  isSessionWorking,
  isWaitingOnGuestStart,
  pickSelector,
  resolveDesignPalette,
  resolveDesignSystem,
  parseCanvasTuneAttrs,
  parseCanvasFeelAttrs,
  parseGameControls,
  feelFromTune,
  withGameChromeHook,
  GAME_FEEL_PRESETS,
  GAME_ITERATE_CHIPS,
  GAME_GENERATE_CHIPS,
  GAME_KITS,
  defaultGameScaffold,
  GAME_GDD_PATH,
  GAME_LANDSCAPE,
  GAME_BRIEF_PATH,
  GAME_LAST_RUN_PATH,
  applyGameBriefPrompt,
  feelKeysForRecipe,
  fixFromPlaytestPrompt,
  formatGameLastRun,
  fixFromRunPrompt,
  lastRunFromPlay,
  parseGameErrors,
  parseGameRun,
  parseGameStats,
  wireFeelPrompt,
  type GameRun,
  gameReleaseChecklist,
  fixReleasePrompt,
  type GameReleaseCheck,
  iterateGamePrompt,
  keepFeelPrompt,
  livingGameBrief,
  parseGameLastRun,
  tapeEventCode,
  tuneFromFeel,
  isGameSession,
  isAssetSession,
  ASSET_KITS,
  ASSET_CLIPS,
  ASSET_POSE_PRESETS,
  formatAssetClipLabel,
  ASSET_ITERATE_CHIPS,
  ASSET_BRIEF_PATH,
  formatAssetBuildLabel,
  parseAssetStudioStats,
  resolveAppliedAssetBuild,
  assetBuildEquals,
  assetFaceCount,
  assetFacesOverBudget,
  type AssetStudioStats,
  ASSET_CAMERA_VIEWS,
  ASSET_MATERIALS,
  ASSET_LIGHTS,
  ASSET_UNITS,
  ASSET_BACKGROUNDS,
  ASSET_CLIP_SPEEDS,
  ASSET_ISOLATE_PARTS,
  ASSET_LIVE_VARIANT_ID,
  ASSET_UNDO_VARIANT_ID,
  ASSET_VIEW_SLOTS,
  ASSET_VIEW_FILES,
  assetPolyBudgetFaces,
  formatAssetCameraLabel,
  formatAssetCameraHint,
  formatAssetMaterialLabel,
  formatAssetMaterialHint,
  formatAssetLightsLabel,
  formatAssetLightsHint,
  formatAssetUnitsLabel,
  formatAssetBackgroundLabel,
  formatAssetBackgroundHint,
  formatAssetClipSpeedLabel,
  formatAssetClipSpeedHint,
  formatAssetIsolateLabel,
  formatAssetIsolateHint,
  formatMeshHealth,
  meshIsWatertight,
  assetCanvasFileUrl,
  assetShowsPose,
  assetShowsStage3d,
  assetVisibleClips,
  assetVisibleIterateChips,
  assetVisiblePosePresets,
  assetWorkingChip,
  dropAssetPhotoPrompt,
  generateAssetPrompt,
  loadGeneratedModelPrompt,
  resolveAssetStyle,
  inferAssetPipeline,
  inferAssetSubject,
  type AssetBackground,
  type AssetCameraView,
  type AssetClipSpeed,
  type AssetIsolatePart,
  type AssetLights,
  type AssetMaterial,
  type AssetUnits,
  type AssetViewSlot,
  poseFromTune,
  tuneFromPose,
  parseCanvasPoseAttrs,
  ASSET_ZOOM_DEFAULT,
  ASSET_EXPORT_TIMEOUT_MS,
  clampAssetZoom,
  stepAssetZoom,
  formatAssetZoom,
  parseAssetExportProgress,
  parseAssetExportFile,
  parseAssetExportBytes,
  assetExportFileName,
  withAssetExportExtension,
  ASSET_EXPORT_MISSING_FILE,
  type AssetExportFormat,
  type AssetExportJob,
  iterateAssetPrompt,
  applyAssetBriefPrompt,
  keepPosePrompt,
  livingAssetBrief,
  DESIGN_REPO_CONTEXT_PATH,
  canvasShouldServeHttp,
  canvasFilesPreviewUrl,
  canvasHttpFrameSrc,
  firstOversizeAttachment,
  type DesignPalette,
  type DesignViewport,
  type DesignTune,
  type AgentSession,
  type DesignAuditIssue,
  DEFAULT_DESIGN_TYPOGRAPHY,
  DESIGN_AUDIT_TARGET_PX,
  MAX_DESIGN_COMMENT_GROUP,
  formatDesignAuditReport,
  formatStyleChangePrompt,
  openDesignPins,
  parseDesignAuditIssues,
  parseInspectorBox,
  parseInspectorStyles,
  summarizeDesignAudit,
  summarizeDesignPins,
} from "@locus/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { isCanvasPaintReady, pickCanvasHtml } from "@/lib/canvasHtml";
import { finishCanvasSrcDoc, paintCanvasHtml } from "@/lib/canvasPaint";
import { useStore } from "@/state/store";
import { matchModKey } from "@/lib/shortcuts";
import { useDeferredCollapse } from "@/lib/useDeferredCollapse";
import { useWorkspaceFullscreen } from "@/lib/useWorkspaceFullscreen";
import { WorkspaceFullscreenButton } from "@/components/workspace/WorkspaceFullscreenButton";
import { DesignPalettePicker } from "./DesignPalettePicker";
import { DesignSystemPicker } from "./DesignSystemPicker";
import { DesignStudio } from "./DesignStudio";
import { DesignInspector, type CanvasInspectPick } from "./DesignInspector";
import { DesignVariantsStrip } from "./DesignVariantsStrip";
import { PresentBar } from "./DesignPresentBar";
import { CANVAS_READY_FALLBACK_MS, CanvasPreview } from "./CanvasPreview";
import { useCanvasHistory } from "./useCanvasHistory";
import { postCanvasTool, requestCanvasTool } from "./canvasBridge";
import { DesignHistoryPanel } from "./DesignHistoryPanel";
import { DesignChecksPanel } from "./DesignChecksPanel";
import { DesignCommentsPanel } from "./DesignCommentsPanel";
import { DesignTokensPanel } from "./DesignTokensPanel";
import {
  AllViewportsView,
  CANVAS_ZOOMS,
  CUSTOM_WIDTH_MAX,
  CUSTOM_WIDTH_MIN,
  DesignCompareView,
  ZoomedFrame,
  clampCustomWidth,
  fitScale,
  formatCanvasZoom,
  parseCanvasZoom,
  useElementSize,
  type CanvasZoom,
  type CompareMode,
} from "./DesignStageViews";

export { CANVAS_READY_FALLBACK_MS, isCanvasHostHidden } from "./CanvasPreview";
import { actionError } from "@/lib/actionError";
import { GameStudioPanel } from "../game/GameStudioPanel";
import { GameCompareView } from "../game/GameCompareView";
import { GameFeedbackPanel, useGameFeedback } from "../game/GameFeedbackPanel";
import { GameFixForm } from "../game/GameFixForm";
import { GamePlaytestSummary } from "../game/GamePlaytestSummary";
import { GameChangeBar, GameErrorBar, GameStudioErrorBar, GameUpdateBar } from "../game/GameBars";
import { GameFeelSliders } from "../game/GameFeelSliders";
import { GameReleaseList } from "../game/GameReleaseList";
import { GameToolbar } from "../game/GameToolbar";
import { useGameKeys } from "../game/useGameKeys";
import { useGamePlayLink } from "../game/useGamePlayLink";
import { useGamePlaytest, type GameLastRunState } from "../game/useGamePlaytest";
import { useGameSource } from "../game/useGameSource";
import { useGameStudio } from "../game/useGameStudio";
import { useGameVersions } from "../game/useGameVersions";
import { AssetStylePicker } from "@/components/assets/AssetStylePicker";
import { GameStylePicker } from "@/components/game/GameStylePicker";
import { AssetBuildPicker } from "@/components/assets/AssetBuildPicker";
import { useAssetBuild } from "@/components/assets/useAssetBuild";
import { AssetRecents } from "@/components/assets/AssetRecents";
import {
  AssetExportModal,
  loadAssetExportDir,
  rememberAssetExportDir,
} from "@/components/assets/AssetExportModal";
import {
  AssetDropWell,
  assignImageSlots,
  type AssetViewFiles,
} from "@/components/assets/AssetDropWell";
import { filesFromDataTransfer, filesToAttachments, isImageFile } from "@/lib/attachments";
import { IconMore, IconPanelRight } from "@/components/layout/Icons";
import { ImageBuildCard } from "@/components/chat/CloneProgressCard";
import { MenuItem, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { Select } from "@/components/layout/Select";
import { GamePlayLinkPanel } from "@/components/game/GamePlayLink";

type Viewport = DesignViewport | "landscape";
type CanvasScaffold =
  "vite-react" | "static" | "next" | "astro" | "canvas-vite" | "three-vite" | "phaser";

const VIEWPORTS: Array<{ id: Viewport; label: string; width: number }> = [
  { id: "desktop", label: "Desktop", width: 1280 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "phone", label: "Phone", width: 390 },
];

const GAME_VIEWPORTS: Array<{ id: Viewport; label: string; width: number; height?: number }> = [
  ...VIEWPORTS,
  {
    id: GAME_LANDSCAPE.id,
    label: GAME_LANDSCAPE.label,
    width: GAME_LANDSCAPE.width,
    height: GAME_LANDSCAPE.height,
  },
];

interface CanvasPick {
  type: "locus-design-pick";
  tag: string;
  text: string;
  id: string;
  className: string;
  /** Precise CSS path (nth-of-type) from the canvas pick hook. */
  path?: string;
  styles?: unknown;
  box?: unknown;
  /** Shift / Cmd / Ctrl-click: add to (or remove from) a multi-selection. */
  multi?: boolean;
  /** False when a multi-click removed the element from the selection. */
  selected?: boolean;
}

type DesignSidePanel = "history" | "checks" | "tokens" | "comments";

type CanvasCompareSource = { kind: "history"; at: number } | { kind: "variant"; id: string };

function isCanvasPick(data: unknown): data is CanvasPick {
  if (!data || typeof data !== "object") return false;
  const row = data as Record<string, unknown>;
  return row.type === "locus-design-pick" && typeof row.tag === "string";
}

function AssetToolbarCluster(props: {
  label: string;
  hint: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`asset-cluster${props.wide ? " is-wide" : ""}`} title={props.hint}>
      <span className="asset-cluster-label">{props.label}</span>
      <div className="asset-cluster-body">{props.children}</div>
    </div>
  );
}

interface CanvasEdit {
  type: "locus-design-edit";
  tag: string;
  text: string;
  id: string;
  className: string;
}

function isCanvasEdit(data: unknown): data is CanvasEdit {
  if (!data || typeof data !== "object") return false;
  const row = data as Record<string, unknown>;
  return (
    row.type === "locus-design-edit" && typeof row.tag === "string" && typeof row.text === "string"
  );
}

/** The last thing the operator asked for, skipping canvas comment boilerplate. */
function lastOperatorPrompt(messages: Array<{ role: string; content: string }> | undefined) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i -= 1) {
    const row = messages![i]!;
    if (row.role !== "user") continue;
    const text = row.content.trim();
    if (!text || /^(Design|Preview) comment on /.test(text)) continue;
    return text;
  }
  return undefined;
}

function isFromCanvasFrame(event: MessageEvent, frameEl: HTMLIFrameElement | null): boolean {
  if (!frameEl?.contentWindow) return true;
  if (event.source === frameEl.contentWindow) return true;
  return event.origin === "null" || event.origin === window.location.origin;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function DesignCanvas() {
  const { state, dispatch } = useStore();
  const showRail = useDeferredCollapse(state.vmCollapsed);
  const session = state.sessions.find((s) => s.id === state.selectedId);
  const vm =
    state.vms.find((v) => v.id === session?.vmId) ??
    state.vms.find((v) => v.sessionId === session?.id);
  const [editorId, setEditorId] = useState<string>();
  const [html, setHtml] = useState<string | null>(null);
  const [htmlOwnerId, setHtmlOwnerId] = useState<string | undefined>(session?.id);
  const [swapLoading, setSwapLoading] = useState(false);
  const [responsiveViewport, setResponsiveViewport] = useState<Viewport>("desktop");
  const [phoneId, setPhoneId] = useState(DEFAULT_PHONE_DEVICE_ID);
  const [commenting, setCommenting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [matching, setMatching] = useState(false);
  const [exploring, setExploring] = useState(false);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [buildOpen, setBuildOpen] = useState(false);
  const [studioStats, setStudioStats] = useState<AssetStudioStats | undefined>();
  const [meshError, setMeshError] = useState("");
  const [imageTo3d, setImageTo3d] = useState(false);
  const [scaffold, setScaffold] = useState<CanvasScaffold>("vite-react");
  const [variantName, setVariantName] = useState("");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [release, setRelease] = useState<{ gdd: string } | null>(null);
  const [generatingKind, setGeneratingKind] = useState<string | null>(null);
  const [gamepadOn, setGamepadOn] = useState(false);
  const [debugOn, setDebugOn] = useState(false);
  const [paused, setPaused] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [touchStick, setTouchStick] = useState(false);
  const [playMode, setPlayMode] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const presentOsFullscreen = useRef(false);
  const [muted, setMuted] = useState(false);
  const [aspectLock, setAspectLock] = useState(true);
  const [lastKeys, setLastKeys] = useState<string[]>([]);
  const [lastTape, setLastTape] = useState<string[]>([]);
  const [liveStats, setLiveStats] = useState<{
    score?: number;
    deaths?: number;
    time?: number;
    fps?: number;
  }>();
  const [chromeReady, setChromeReady] = useState(0);
  /* The version on screen while playing. A finished turn waits until the player loads it. */
  const [held, setHeld] = useState<{ id: string; html: string; stale?: boolean } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [gameErrors, setGameErrors] = useState<string[]>([]);
  const [hiddenErrors, setHiddenErrors] = useState("");
  /* The operator's own latest run, kept through reloads so it can be replayed. */
  const [playerRun, setPlayerRun] = useState<GameRun | null>(null);
  const [fixRun, setFixRun] = useState<{
    run: GameRun;
    note?: string;
    resume: boolean;
    /** The tester's note this fix answers. */
    feedbackId?: string;
  } | null>(null);
  const [compareGame, setCompareGame] = useState(false);
  const [reverting, setReverting] = useState(false);
  const gameStart = useRef<{ kind: string; id: string } | null>(null);
  const resumeStart = useRef(false);
  const loadedFiles = useRef<{ id: string; key: string } | null>(null);
  const [iterating, setIterating] = useState<string | null>(null);
  const [exportingZip, setExportingZip] = useState(false);
  const [assetExport, setAssetExport] = useState<AssetExportJob | null>(null);
  const assetExportRef = useRef<AssetExportJob | null>(null);
  const assetExportGotFile = useRef(false);
  assetExportRef.current = assetExport;
  const [orbitOn, setOrbitOn] = useState(true);
  const [wireframeOn, setWireframeOn] = useState(false);
  const [assetZoom, setAssetZoom] = useState(ASSET_ZOOM_DEFAULT);
  const [clip, setClip] = useState<(typeof ASSET_CLIPS)[number]>("idle");
  const [cameraView, setCameraView] = useState<AssetCameraView>("reset");
  const [gridOn, setGridOn] = useState(false);
  const [material, setMaterial] = useState<AssetMaterial>("studio");
  const [assetLights, setAssetLights] = useState<AssetLights>("default");
  const [assetUnits, setAssetUnits] = useState<AssetUnits>("m");
  const [onionOn, setOnionOn] = useState(false);
  const [onionOpacity, setOnionOpacity] = useState(0.35);
  const [assetPaused, setAssetPaused] = useState(false);
  const [clipSpeed, setClipSpeed] = useState<AssetClipSpeed>(1);
  const [clipT, setClipT] = useState(0);
  const [assetBackground, setAssetBackground] = useState<AssetBackground>("grey");
  const [isolatePart, setIsolatePart] = useState<AssetIsolatePart>("all");
  const [compareOn, setCompareOn] = useState(false);
  const [compareHtml, setCompareHtml] = useState<string | null>(null);
  const { build: assetBuild, change: patchBuild, markApplied } = useAssetBuild(session, dispatch);
  const [viewSlots, setViewSlots] = useState<AssetViewFiles>({});
  const [sourcePreviews, setSourcePreviews] = useState<Partial<Record<AssetViewSlot, string>>>({});
  const [dropHint, setDropHint] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectPick, setInspectPick] = useState<CanvasInspectPick | null>(null);
  const [exportingPng, setExportingPng] = useState(false);
  const [panel, setPanel] = useState<DesignSidePanel | null>(null);
  const [zoom, setZoom] = useState<CanvasZoom>("auto");
  const [customWidth, setCustomWidth] = useState<number | undefined>();
  const [allViews, setAllViews] = useState(false);
  const [syncScroll, setSyncScroll] = useState(true);
  const [compare, setCompare] = useState<CanvasCompareSource | null>(null);
  const [compareMode, setCompareMode] = useState<CompareMode>("side");
  const [compareDoc, setCompareDoc] = useState<{ label: string; srcDoc: string } | null>(null);
  const [multiPicks, setMultiPicks] = useState<Array<{ selector: string; text: string }>>([]);
  const [auditIssues, setAuditIssues] = useState<DesignAuditIssue[] | null>(null);
  const [auditRunning, setAuditRunning] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  const [measureZoomHost, zoomHost] = useElementSize<HTMLDivElement>();
  const pendingIterate = useRef<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const selectedIdRef = useRef(session?.id);
  const sessionId = session?.id;
  selectedIdRef.current = sessionId;
  const liveHtml = sessionId ? state.canvasHtml[sessionId] : undefined;
  const turning = session?.status === "running";
  const guestReady = isGuestReady(vm?.status);
  const starting = isGuestStarting(vm?.status);
  const waitingStart = Boolean(session && isWaitingOnGuestStart(session.messages));
  const imageProgress = sessionId ? state.imageProgress[sessionId] : undefined;
  const building = isImageBuildWaiting(imageProgress);
  const working = building || starting || waitingStart || isSessionWorking(session?.status);
  const [palette, setPalette] = useState<DesignPalette>(() =>
    resolveDesignPalette(session?.palette),
  );
  const pendingPalette = useRef(0);
  const paletteEpoch = useRef(0);
  const paletteQueue = useRef(Promise.resolve());
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  /* Optimistic "None" palette: the canvas renders exactly as the model wrote it. */
  const [paletteOff, setPaletteOffState] = useState(Boolean(session?.paletteOff));
  const paletteOffEpoch = useRef(0);
  const paletteOffPending = useRef(0);
  const htmlRef = useRef(html);
  htmlRef.current = html;
  const tuneRef = useRef(session?.designTune);
  tuneRef.current = session?.designTune;
  const webDesign = Boolean(session && !isGameSession(session) && !isAssetSession(session));
  const canvasHistory = useCanvasHistory({
    sessionId: htmlOwnerId === sessionId ? sessionId : undefined,
    enabled: webDesign,
    html: htmlOwnerId === sessionId ? html : null,
    palette,
    tune: session?.designTune,
    turning: Boolean(turning || working),
    lastPrompt: lastOperatorPrompt(session?.messages),
  });

  const liveHtmlRef = useRef(liveHtml);
  const htmlSessionId = useRef<string | undefined>(sessionId);
  const prevSessionId = useRef(sessionId);
  const variantSwapAwaitingHtml = useRef(false);
  const [paintEpoch, setPaintEpoch] = useState(0);
  liveHtmlRef.current = liveHtml;

  const onCanvasReady = useCallback(
    (pageKey: string) => {
      if (variantSwapAwaitingHtml.current) return;
      if (pageKey === sessionId) {
        setSwapLoading(false);
        setChromeReady((n) => n + 1);
      }
    },
    [sessionId],
  );

  useEffect(() => {
    setCommenting(false);
    setEditing(false);
    setInspecting(false);
    setInspectPick(null);
    setCanvasError(null);
    setPromoting(false);
    setMatching(false);
    setExploring(false);
    setStudioOpen(false);
    setEditorId(undefined);
    setRelease(null);
    setGeneratingKind(null);
    setGamepadOn(false);
    setExportingZip(false);
    setExportingPng(false);
    setAssetExport(null);
    setTuneOpen(false);
    setBuildOpen(false);
    setStudioStats(undefined);
    setMeshError("");
    setDebugOn(false);
    setPaused(false);
    setTouchStick(false);
    setPlayMode(false);
    setPresenting(false);
    setMuted(false);
    setAspectLock(true);
    setLastKeys([]);
    setLastTape([]);
    setLiveStats(undefined);
    setChromeReady(0);
    setHeld(null);
    setGameErrors([]);
    setHiddenErrors("");
    setPlayerRun(null);
    setFixRun(null);
    setCompareGame(false);
    setReverting(false);
    gameStart.current = null;
    setFeedbackOpen(false);
    resumeStart.current = false;
    setIterating(null);
    setOrbitOn(true);
    setWireframeOn(false);
    setAssetZoom(ASSET_ZOOM_DEFAULT);
    setClip("idle");
    setCameraView("reset");
    setGridOn(false);
    setMaterial("studio");
    setAssetLights("default");
    setAssetUnits("m");
    setOnionOn(false);
    setAssetPaused(false);
    setClipSpeed(1);
    setClipT(0);
    setAssetBackground("grey");
    setIsolatePart("all");
    setCompareOn(false);
    setCompareHtml(null);
    setPanel(null);
    setZoom("auto");
    setCustomWidth(undefined);
    setAllViews(false);
    setCompare(null);
    setCompareDoc(null);
    setMultiPicks([]);
    setAuditIssues(null);
    setAuditRunning(false);
    setPanelBusy(false);
    setViewSlots({});
    setSourcePreviews({});
    pendingIterate.current = null;
    setScaffold(
      isAssetSession(session ?? {})
        ? "three-vite"
        : isGameSession(session ?? {})
          ? defaultGameScaffold(session ?? {})
          : "vite-react",
    );
    setResponsiveViewport("desktop");
    setPhoneId(DEFAULT_PHONE_DEVICE_ID);
    paletteEpoch.current += 1;
    pendingPalette.current = 0;
    paletteQueue.current = Promise.resolve();
    setPalette(resolveDesignPalette(session?.palette));
    paletteOffEpoch.current += 1;
    paletteOffPending.current = 0;
    setPaletteOffState(Boolean(session?.paletteOff));
    if (sessionId && isGameSession(session ?? {})) {
      void Promise.resolve()
        .then(() => api.workspaceFile(sessionId, GAME_LAST_RUN_PATH))
        .then((file) => {
          if (!file?.content?.trim()) return;
          try {
            const run = parseGameLastRun(JSON.parse(file.content));
            if (run) {
              rememberRun(run);
              // A bot's inputs are not something the operator can replay as their own run.
              if (run.source !== "bot") {
                setLastTape(run.tape);
                setLastKeys(run.keys);
                setPlayerRun({ seed: run.seed, tape: run.tape, stats: run, errors: [] });
              }
              if (run.score != null || run.deaths != null || run.time != null) {
                setLiveStats({
                  score: run.score,
                  deaths: run.deaths,
                  time: run.time,
                  fps: run.fps,
                });
              }
            }
          } catch {
            /* last-run is optional */
          }
        })
        .catch(() => undefined);
    }
    const from = prevSessionId.current;
    prevSessionId.current = sessionId;
    if (from && from !== sessionId) {
      variantSwapAwaitingHtml.current = false;
      setSwapLoading(true);
    }
    if (liveHtml) {
      htmlSessionId.current = sessionId;
      setHtmlOwnerId(sessionId);
      setHtml(liveHtml);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    if (!swapLoading && htmlOwnerId === sessionId) return;
    const id = window.setTimeout(() => {
      if (htmlSessionId.current !== sessionId) {
        htmlSessionId.current = sessionId;
        setHtmlOwnerId(sessionId);
        setHtml(liveHtmlRef.current ?? null);
      }
      setSwapLoading(false);
    }, CANVAS_READY_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [sessionId, swapLoading, htmlOwnerId]);

  useEffect(() => {
    if (!liveHtml || !sessionId) return;
    htmlSessionId.current = sessionId;
    setHtmlOwnerId(sessionId);
    setHtml(liveHtml);
  }, [liveHtml, sessionId]);

  useEffect(() => {
    if (pendingPalette.current) return;
    setPalette(resolveDesignPalette(session?.palette));
  }, [
    session?.palette?.bg,
    session?.palette?.surface,
    session?.palette?.text,
    session?.palette?.muted,
    session?.palette?.primary,
    session?.palette?.accent,
  ]);

  useEffect(() => {
    if (paletteOffPending.current) return;
    setPaletteOffState(Boolean(session?.paletteOff));
  }, [session?.paletteOff]);

  function setPaletteOff(next: boolean) {
    if (!session || next === paletteOff) return;
    const id = session.id;
    const epoch = paletteOffEpoch.current;
    paletteOffPending.current += 1;
    setPaletteOffState(next);
    void api
      .patchSession(id, { paletteOff: next })
      .then((updated) => {
        if (paletteOffEpoch.current !== epoch) return;
        dispatch({ type: "session", session: updated });
      })
      .catch((err) => {
        if (paletteOffEpoch.current !== epoch) return;
        setPaletteOffState(!next);
        setCanvasError(actionError(err, "Could not update palette"));
      })
      .finally(() => {
        if (paletteOffEpoch.current === epoch) {
          paletteOffPending.current = Math.max(0, paletteOffPending.current - 1);
        }
      });
  }

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    async function tick() {
      if (!sessionId) return;
      try {
        const canvas = await api.canvas(sessionId);
        if (cancelled) return;
        if (!canvas.html) {
          if (htmlSessionId.current === sessionId) return;
          const next = liveHtmlRef.current ?? null;
          htmlSessionId.current = sessionId;
          setHtmlOwnerId(sessionId);
          setHtml(next);
          if (!next?.trim()) setSwapLoading(false);
          return;
        }
        setHtml((prev) => {
          const sameOwner = htmlSessionId.current === sessionId;
          htmlSessionId.current = sessionId;
          if (sameOwner && turning && prev && prev.length > canvas.html!.length) return prev;
          return canvas.html;
        });
        setHtmlOwnerId(sessionId);
        const live = liveHtmlRef.current;
        if (
          canvas.html &&
          canvas.html !== live &&
          !(turning && live && live.length > canvas.html.length)
        ) {
          dispatch({ type: "canvas", sessionId, html: canvas.html });
        }
      } catch {
        /* Keep the last good canvas; a poll blip should not blank a live preview. */
      }
    }
    void tick();
    const id = setInterval(() => void tick(), turning || starting ? 500 : 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [sessionId, turning, starting, session?.messages.length, dispatch]);

  const mobile = session ? isMobileDesignSession(session) : false;
  const viewport: Viewport = mobile ? "phone" : responsiveViewport;
  const phone = designPhoneDevice(phoneId);
  const auditMinTarget =
    viewport === "phone" ? DESIGN_AUDIT_TARGET_PX.phone : DESIGN_AUDIT_TARGET_PX.desktop;

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!sessionId) return;
      if (!isFromCanvasFrame(event, frame.current)) return;
      if ((commenting || inspecting) && isCanvasPick(event.data)) {
        const pick = event.data;
        setInspectPick({
          tag: pick.tag,
          id: pick.id,
          className: pick.className,
          text: pick.text,
          path: typeof pick.path === "string" ? pick.path : undefined,
          styles: parseInspectorStyles(pick.styles),
          box: parseInspectorBox(pick.box),
        });
        if (inspecting && !commenting) return;
        if (pick.multi) {
          // Shift-click builds a selection; the bar above the canvas comments on all of it.
          const selector =
            typeof pick.path === "string" && pick.path ? pick.path : pickSelector(pick);
          setMultiPicks((current) => {
            const without = current.filter((row) => row.selector !== selector);
            if (pick.selected === false) return without;
            return [...without, { selector, text: pick.text }].slice(-MAX_DESIGN_COMMENT_GROUP);
          });
          return;
        }
        setMultiPicks([]);
        const id = sessionId;
        void api
          .designComment(id, {
            selector: pickSelector(pick),
            text: pick.text || undefined,
            viewport: viewport === "landscape" ? "tablet" : viewport,
          })
          .then((updated) => {
            if (selectedIdRef.current !== id) return;
            dispatch({ type: "session", session: updated });
            dispatch({ type: "compose", text: `On ${pickSelector(pick)}: ` });
            setCommenting(false);
            setCanvasError(null);
          })
          .catch((err) => {
            if (selectedIdRef.current !== id) return;
            setCanvasError(actionError(err, "Could not pin that comment"));
          });
        return;
      }
      if (editing && isCanvasEdit(event.data)) {
        const pick = event.data;
        const id = sessionId;
        canvasHistory.mark("edit", `Text: ${pick.text.slice(0, 48)}`);
        void api
          .editCanvasText(id, {
            selector: pickSelector(pick),
            text: pick.text,
          })
          .then((updated) => {
            if (selectedIdRef.current !== id) return;
            dispatch({ type: "session", session: updated });
            setEditing(false);
            setCanvasError(null);
          })
          .catch((err) => {
            if (selectedIdRef.current !== id) return;
            setCanvasError(actionError(err, "Could not edit that text"));
          });
        return;
      }
      if (event.data?.type === "locus-asset-stats") {
        setStudioStats(parseAssetStudioStats(event.data.stats));
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [commenting, editing, inspecting, dispatch, sessionId, viewport]);

  useEffect(() => {
    if (commenting) return;
    setMultiPicks([]);
  }, [commenting]);

  useEffect(() => {
    if (inspecting) return;
    postCanvasTool(frame.current, { type: "locus-tools-style-reset" });
  }, [inspecting]);

  const previewHtml = htmlOwnerId === sessionId ? pickCanvasHtml(liveHtml, html, turning) : html;
  const canvasId = htmlOwnerId ?? sessionId;
  const swapping = Boolean(sessionId && (swapLoading || htmlOwnerId !== sessionId));
  const game = session ? isGameSession(session) : false;
  const assets = session ? isAssetSession(session) : false;
  const feel = feelFromTune(session?.designTune);
  const pose = poseFromTune(session?.designTune);
  const appliedBuild = resolveAppliedAssetBuild(session);
  const buildDirty = assets && !assetBuildEquals(assetBuild, appliedBuild);
  const assetSubject = inferAssetSubject({
    html: previewHtml,
    title: session?.title,
    recipeId: session?.designSystemId,
  });
  const showAssetPose = assets && assetShowsPose(assetSubject, previewHtml);
  const showStage3d = assets && assetShowsStage3d(assetSubject);
  // Measured from the last exported GLB; the studio's own count fills in until there is one.
  const mesh = session?.assetPack?.mesh;
  const watertight = mesh ? meshIsWatertight(mesh) : undefined;
  const faceCount = assetFaceCount(mesh ?? studioStats);
  const facesOverBudget = assetFacesOverBudget(mesh ?? studioStats, assetBuild.polyBudget);
  const visibleIterate = assets ? assetVisibleIterateChips(assetSubject) : [];
  const canUndo = Boolean(
    assets && (session?.designVariants ?? []).some((row) => row.id === ASSET_UNDO_VARIANT_ID),
  );
  const visibleClips = assets
    ? assetVisibleClips({ html: previewHtml, title: session?.title })
    : ASSET_CLIPS;
  const visiblePosePresets = assets
    ? assetVisiblePosePresets({ html: previewHtml, title: session?.title })
    : [];
  const controlsLegend = parseGameControls(previewHtml ?? "");
  const source = useGameSource({ sessionId, enabled: game, working, html: previewHtml });
  const feedback = useGameFeedback(sessionId, game);
  const studioFile = useGameStudio(sessionId, game);
  const studio = studioFile.studio;
  const playLink = useGamePlayLink(sessionId, setCanvasError);
  const playtest = useGamePlaytest({
    session,
    html: previewHtml,
    files: source.files,
    viewport: viewport === "landscape" || viewport === "phone" ? viewport : "desktop",
    onShot: (id, image) => dispatch({ type: "gameShot", sessionId: id, image }),
    onError: setCanvasError,
  });
  const { lastRun, remember: rememberRun } = playtest;
  const holding = game && playMode && held?.id === sessionId ? held : null;
  const stageHtml = holding ? holding.html : previewHtml;
  const updateReady = Boolean(
    holding && !working && previewHtml?.trim() && (holding.stale || previewHtml !== holding.html),
  );
  // Games get feel changes as messages. Painting them in would reload the page on every step.
  const paintTune = game ? undefined : session?.designTune;
  const paintedHtml = useMemo(() => {
    if (!stageHtml?.trim()) return null;
    return paintCanvasHtml({
      html: stageHtml,
      session: {
        id: session?.id ?? canvasId ?? "",
        kind: session?.kind,
        palette: session?.palette,
        designSystemId: session?.designSystemId,
        designTune: game ? tuneRef.current : paintTune,
      },
      systems: state.designSystems,
      palette,
      paletteOff,
    });
  }, [
    stageHtml,
    palette,
    paletteOff,
    game,
    assets,
    canvasId,
    session?.id,
    session?.kind,
    session?.palette,
    session?.designSystemId,
    paintTune,
    paintTune?.radiusPx,
    paintTune?.spacePx,
    paintTune?.fontPx,
    paintTune?.gravity,
    paintTune?.jump,
    paintTune?.fireRate,
    paintTune?.shake,
    paintTune?.hitStop,
    paintTune?.volume,
    paintTune?.seed,
    paintTune?.head,
    paintTune?.arms,
    paintTune?.legs,
    paintTune?.twist,
    state.designSystems,
  ]);
  const comparing = game && compareGame && !playMode && !working ? source.change : null;
  const versions = useGameVersions({
    sessionId,
    comparing: session ? comparing : null,
    paint: (page) =>
      session &&
      finishCanvasSrcDoc(
        paintCanvasHtml({ html: page, session, systems: state.designSystems, palette }),
        {
          session: { id: session.id, kind: session.kind },
          interaction: false,
          filesBase: `/api/sessions/${encodeURIComponent(session.id)}/canvas-files/`,
        },
      ),
    onError: (message) => {
      setCompareGame(false);
      setCanvasError(message);
    },
  });
  const serveHttp = canvasShouldServeHttp(paintedHtml);
  const srcDoc = useMemo(() => {
    if (!paintedHtml) return null;
    if (serveHttp) return paintedHtml;
    return finishCanvasSrcDoc(paintedHtml, {
      session: {
        id: session?.id ?? canvasId ?? "",
        kind: session?.kind,
      },
      interaction:
        editing && htmlOwnerId === sessionId
          ? "edit"
          : commenting && htmlOwnerId === sessionId
            ? "comment"
            : inspecting && htmlOwnerId === sessionId
              ? "inspect"
              : false,
      filesBase: canvasId
        ? `/api/sessions/${encodeURIComponent(canvasId)}/canvas-files/`
        : undefined,
      pins: session?.designPins,
    });
  }, [
    paintedHtml,
    serveHttp,
    commenting,
    editing,
    inspecting,
    canvasId,
    htmlOwnerId,
    sessionId,
    game,
    assets,
    session?.id,
    session?.kind,
    session?.designPins,
  ]);
  const httpFrame =
    serveHttp && canvasId
      ? canvasHttpFrameSrc(
          canvasFilesPreviewUrl(canvasId, {
            pick: (commenting || inspecting) && htmlOwnerId === sessionId,
            edit: editing && htmlOwnerId === sessionId,
          }),
          window.location.origin,
        )
      : undefined;
  const httpSrc = httpFrame?.src;
  const httpIsolated = httpFrame?.isolated;

  // Re-run design checks once the canvas settles (badge + Checks panel).
  const auditKey =
    webDesign && !working && srcDoc ? `${canvasId}:${srcDoc.length}:${viewport}:${allViews}` : "";
  useEffect(() => {
    if (!auditKey) return;
    const id = window.setTimeout(() => void runAudit(), 1500);
    return () => window.clearTimeout(id);
    // runAudit reads the live frame; the key captures what should trigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditKey, paintEpoch]);

  const compareStep =
    compare?.kind === "history" ? canvasHistory.history.steps[compare.at] : undefined;
  useEffect(() => {
    if (!compare || !session) {
      setCompareDoc(null);
      return;
    }
    const sid = session.id;
    let cancelled = false;
    const paint = (raw: string, label: string, stepPalette?: DesignPalette, tune?: DesignTune) => {
      const painted = paintCanvasHtml({
        html: raw,
        session: {
          id: sid,
          kind: session.kind,
          palette: stepPalette ?? session.palette,
          designSystemId: session.designSystemId,
          designTune: tune ?? session.designTune,
        },
        systems: state.designSystems,
        palette: stepPalette ?? palette,
      });
      return {
        label,
        srcDoc: finishCanvasSrcDoc(painted, {
          session: { id: sid, kind: session.kind },
          interaction: false,
          filesBase: `/api/sessions/${encodeURIComponent(sid)}/canvas-files/`,
        }),
      };
    };
    if (compare.kind === "history") {
      const step = compareStep;
      setCompareDoc(
        step
          ? paint(step.html, `v${compare.at + 1} · ${step.label}`, step.palette, step.tune)
          : null,
      );
      return;
    }
    const variant = (session.designVariants ?? []).find((row) => row.id === compare.id);
    void Promise.resolve()
      .then(() => api.workspaceFile(sid, `.locus-variants/${compare.id}.html`))
      .then((file) => {
        if (cancelled || selectedIdRef.current !== sid) return;
        if (!file?.content?.trim()) {
          setCompareDoc(null);
          setCanvasError("That variant has no saved HTML to compare");
          return;
        }
        setCompareDoc(paint(file.content, variant?.name ?? "Variant"));
      })
      .catch(() => {
        if (!cancelled) setCanvasError("Could not load that variant");
      });
    return () => {
      cancelled = true;
    };
    // Repaint when the compared step or the design system changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compare, compareStep, session?.id, state.designSystems]);

  function exportHtml() {
    if (!paintedHtml?.trim()) return;
    const blob = new Blob([paintedHtml], { type: "text/html;charset=utf-8" });
    downloadBlob(blob, `${(session?.title ?? "design").replace(/[^\w.-]+/g, "-")}.html`);
  }

  async function restoreHistory(at: number) {
    const id = sessionId;
    const snap = canvasHistory.historyRef.current.steps[at];
    if (!snap || !id || at === canvasHistory.historyRef.current.at) return;
    canvasHistory.moveTo(at);
    setPalette(snap.palette);
    try {
      await api.saveWorkspaceFile(id, "index.html", snap.html);
      if (selectedIdRef.current !== id) return;
      dispatch({ type: "canvas", sessionId: id, html: snap.html });
      setHtml(snap.html);
      const updated = await api.patchSession(id, {
        palette: snap.palette,
        designTune: snap.tune ?? null,
      });
      if (selectedIdRef.current !== id) return;
      dispatch({ type: "session", session: updated });
      setCanvasError(null);
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, "Could not restore that step"));
    } finally {
      // Let the restored html / palette / tune settle before recording again.
      window.setTimeout(() => {
        if (selectedIdRef.current === id) canvasHistory.doneRestoring();
      }, 400);
    }
  }

  function changePalette(next: DesignPalette) {
    if (!sessionId) return;
    canvasHistory.mark("palette");
    pendingPalette.current += 1;
    setPalette(next);
    const id = sessionId;
    const epoch = paletteEpoch.current;
    paletteQueue.current = paletteQueue.current
      .catch(() => undefined)
      .then(async () => {
        try {
          const updated = await api.patchSession(id, { palette: next });
          if (paletteEpoch.current !== epoch) return;
          dispatch({ type: "session", session: updated });
        } catch {
          /* next queued change still runs */
        } finally {
          if (paletteEpoch.current === epoch) pendingPalette.current -= 1;
        }
      });
  }

  function togglePanel(next: DesignSidePanel) {
    setPanel((current) => (current === next ? null : next));
  }

  /** Run an action that returns the updated session; errors land in the canvas error bar. */
  async function sessionAction(
    run: (id: string) => Promise<AgentSession>,
    fallback: string,
  ): Promise<void> {
    const id = sessionId;
    if (!id) return;
    setPanelBusy(true);
    try {
      const updated = await run(id);
      if (selectedIdRef.current !== id) return;
      dispatch({ type: "session", session: updated });
      setCanvasError(null);
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, fallback));
    } finally {
      if (selectedIdRef.current === id) setPanelBusy(false);
    }
  }

  function commentOnSelection() {
    const picks = multiPicks;
    if (!picks.length) return;
    void sessionAction(
      (id) =>
        api.designCommentGroup(id, {
          selectors: picks.map((row) => row.selector),
          texts: picks.map((row) => row.text),
          viewport: viewport === "landscape" ? "tablet" : viewport,
        }),
      "Could not pin those comments",
    ).then(() => {
      dispatch({
        type: "compose",
        text:
          picks.length === 1 ? `On ${picks[0]!.selector}: ` : `On these ${picks.length} elements: `,
      });
      setMultiPicks([]);
      postCanvasTool(frame.current, { type: "locus-tools-clear-selection" });
      setCommenting(false);
    });
  }

  function clearSelection() {
    setMultiPicks([]);
    postCanvasTool(frame.current, { type: "locus-tools-clear-selection" });
  }

  function focusSelector(selector: string) {
    if (!selector || selector === "html") return;
    postCanvasTool(frame.current, { type: "locus-tools-focus", selector });
  }

  async function runAudit() {
    if (!frame.current) return;
    const id = sessionId;
    setAuditRunning(true);
    const issues = await requestCanvasTool(
      frame.current,
      (n) => ({ type: "locus-tools-audit", id: n, opts: { minTarget: auditMinTarget } }),
      "locus-tools-audit-result",
      (data) => parseDesignAuditIssues(data.issues),
    );
    if (selectedIdRef.current !== id) return;
    setAuditRunning(false);
    if (issues) setAuditIssues(issues);
  }

  function askAgentToFixChecks() {
    if (!auditIssues?.length) return;
    dispatch({
      type: "compose",
      text: `Fix these design check issues on the ${viewport === "landscape" ? "tablet" : viewport} canvas, then run playwright again:\n${formatDesignAuditReport(
        auditIssues,
        20,
      )
        .split("\n")
        .slice(1)
        .join("\n")}`,
    });
  }

  async function applyStyles(selector: string, styles: Record<string, string>) {
    canvasHistory.mark("style", `Style: ${selector.slice(0, 40)}`);
    postCanvasTool(frame.current, { type: "locus-tools-style-reset" });
    await sessionAction(
      (id) => api.applyCanvasStyle(id, { selector, styles }),
      "Could not apply that style",
    );
  }

  async function applyToken(name: string, value: string) {
    canvasHistory.mark("tokens", `Token ${name}`);
    await sessionAction(
      (id) => api.setCanvasToken(id, { name, value }),
      "Could not set that token",
    );
  }

  async function saveTokensAsSystem(
    name: string,
    tune: { spacePx: number; radiusPx: number; fontPx: number },
  ) {
    const base = resolveDesignSystem(session?.designSystemId, state.designSystems);
    try {
      await api.createDesignSystem({
        name,
        summary: `Saved from the “${session?.title ?? "design"}” canvas`,
        palette,
        radiusPx: tune.radiusPx,
        spacePx: tune.spacePx,
        typography: { ...(base?.typography ?? DEFAULT_DESIGN_TYPOGRAPHY), basePx: tune.fontPx },
      });
      const catalog = await api.designSystems();
      dispatch({ type: "designSystemList", systems: catalog.systems });
      setCanvasError(null);
    } catch (err) {
      setCanvasError(actionError(err, "Could not save the design system"));
      throw err;
    }
  }

  async function promote() {
    if (!sessionId || promoting) return;
    const id = sessionId;
    setPromoting(true);
    setCanvasError(null);
    try {
      const { agent, design } = await api.promote(id, { scaffold });
      if (selectedIdRef.current !== id) return;
      dispatch({ type: "session", session: design });
      dispatch({ type: "session", session: agent });
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, "Could not promote"));
    } finally {
      if (selectedIdRef.current === id) setPromoting(false);
    }
  }

  async function explore() {
    if (!sessionId || exploring || turning) return;
    const id = sessionId;
    setExploring(true);
    setCanvasError(null);
    try {
      const updated = await api.exploreDesignDirections(id);
      if (selectedIdRef.current !== id) return;
      dispatch({ type: "session", session: updated });
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, "Could not explore directions"));
    } finally {
      if (selectedIdRef.current === id) setExploring(false);
    }
  }

  async function snapshotVariant(name: string, id: string, keepActive = true) {
    if (!sessionId || !html?.trim()) return;
    try {
      const updated = await api.createDesignVariant(sessionId, name, { id, keepActive });
      dispatch({ type: "session", session: updated });
    } catch {
      /* snapshot is best-effort */
    }
  }

  async function snapshotUndo() {
    await snapshotVariant("Before generate", ASSET_UNDO_VARIANT_ID, true);
  }

  async function snapshotLive() {
    const active = session?.activeVariantId;
    if (active && active !== ASSET_LIVE_VARIANT_ID) return;
    await snapshotVariant("Live", ASSET_LIVE_VARIANT_ID, true);
  }

  async function restoreLive() {
    if (!sessionId) return;
    const live = (session?.designVariants ?? []).find((row) => row.id === ASSET_LIVE_VARIANT_ID);
    if (!live || session?.activeVariantId === ASSET_LIVE_VARIANT_ID || !session?.activeVariantId) {
      setCompareOn(false);
      return;
    }
    await activateVariant(ASSET_LIVE_VARIANT_ID);
  }

  async function undoLastPass() {
    if (!sessionId) return;
    const undo = (session?.designVariants ?? []).find((row) => row.id === ASSET_UNDO_VARIANT_ID);
    if (!undo) return;
    await activateVariant(ASSET_UNDO_VARIANT_ID);
    setCompareOn(false);
  }

  async function toggleCompare() {
    if (!sessionId) return;
    if (compareOn) {
      setCompareOn(false);
      return;
    }
    const file = await api
      .workspaceFile(sessionId, `.locus-variants/${ASSET_UNDO_VARIANT_ID}.html`)
      .catch(() => undefined);
    if (!file?.content?.trim()) return;
    setCompareHtml(file.content);
    setCompareOn(true);
  }

  async function activateVariant(id: string) {
    if (!sessionId || swapLoading || id === session?.activeVariantId) return;
    const sid = sessionId;
    if (id !== ASSET_LIVE_VARIANT_ID && id !== ASSET_UNDO_VARIANT_ID) {
      await snapshotLive();
    }
    if (selectedIdRef.current !== sid) return;
    variantSwapAwaitingHtml.current = true;
    setSwapLoading(true);
    const previous = liveHtmlRef.current ?? html;
    try {
      const updated = await api.activateDesignVariant(sid, id);
      if (selectedIdRef.current !== sid) {
        variantSwapAwaitingHtml.current = false;
        return;
      }
      dispatch({ type: "session", session: updated });
      const canvas = await api.canvas(sid);
      if (selectedIdRef.current !== sid) {
        variantSwapAwaitingHtml.current = false;
        return;
      }
      if (!canvas.html?.trim()) {
        variantSwapAwaitingHtml.current = false;
        setSwapLoading(false);
        return;
      }
      dispatch({ type: "canvas", sessionId: sid, html: canvas.html });
      htmlSessionId.current = sid;
      setHtmlOwnerId(sid);
      setHtml(canvas.html);
      const swapped = canvas.html;
      setHeld((current) => (current ? { id: sid, html: swapped } : current));
      const same = canvas.html === previous;
      variantSwapAwaitingHtml.current = false;
      if (same) setSwapLoading(false);
      else setPaintEpoch((n) => n + 1);
    } catch (err) {
      if (selectedIdRef.current !== sid) return;
      variantSwapAwaitingHtml.current = false;
      setSwapLoading(false);
      setCanvasError(actionError(err, "Could not switch variant"));
    }
  }

  function patchTune(next: DesignTune) {
    if (!sessionId) return;
    canvasHistory.mark("tune");
    const id = sessionId;
    void api
      .patchSession(id, { designTune: next })
      .then((updated) => {
        if (selectedIdRef.current !== id) return;
        dispatch({ type: "session", session: updated });
      })
      .catch((err) => {
        if (selectedIdRef.current !== id) return;
        setCanvasError(actionError(err, "Could not update canvas knobs"));
      });
    if (game) {
      postGame({
        type: "locus-game-feel",
        feel: feelFromTune({ ...session?.designTune, ...next }),
      });
    }
    if (assets) {
      postGame({
        type: "locus-asset-pose",
        pose: poseFromTune({ ...session?.designTune, ...next }),
      });
    }
  }

  function postGame(payload: Record<string, unknown>) {
    try {
      frame.current?.contentWindow?.postMessage(payload, "*");
    } catch {
      /* unique-origin frames still accept postMessage */
    }
  }

  const closeAssetExport = useCallback(() => setAssetExport(null), []);

  function startAssetExport(format: AssetExportFormat) {
    if (!html?.trim()) return;
    assetExportGotFile.current = false;
    setAssetExport({
      format,
      phase: "save",
      percent: 0,
      filename: assetExportFileName(session?.title ?? "asset", format),
      folder: loadAssetExportDir(),
    });
  }

  function confirmAssetExport(next: { filename: string; folder: string }) {
    const current = assetExportRef.current;
    if (!current) return;
    const filename = withAssetExportExtension(next.filename, current.format);
    const folder = next.folder.trim();
    if (!filename || !folder) return;
    rememberAssetExportDir(folder);
    assetExportGotFile.current = false;
    setAssetExport({
      ...current,
      filename,
      folder,
      phase: "start",
      percent: 8,
      error: undefined,
    });
    postGame({ type: "locus-asset-export", format: current.format, filename });
  }

  async function persistAssetExport(file: {
    format: AssetExportFormat;
    filename: string;
    mime?: string;
    base64: string;
  }) {
    const current = assetExportRef.current;
    if (!current || current.format !== file.format) return;
    const filename = current.filename || file.filename;
    const folder = current.folder?.trim() ?? "";
    assetExportGotFile.current = true;
    try {
      if (folder) {
        await api.saveHostFile({ dir: folder, filename, contentBase64: file.base64 });
      } else {
        const bytes = Uint8Array.from(atob(file.base64), (ch) => ch.charCodeAt(0));
        downloadBlob(
          new Blob([bytes], { type: file.mime || "application/octet-stream" }),
          filename,
        );
      }
      if (assetExportRef.current?.format !== file.format) return;
      setAssetExport((job) =>
        job && job.format === file.format ? { ...job, phase: "done", percent: 100 } : job,
      );
    } catch (err) {
      if (assetExportRef.current?.format !== file.format) return;
      setAssetExport((job) =>
        job && job.format === file.format
          ? {
              ...job,
              phase: "error",
              error: actionError(err, "Could not save the exported file"),
            }
          : job,
      );
    }
  }

  const assetExportBusy = Boolean(
    assetExport && assetExport.phase !== "done" && assetExport.phase !== "error",
  );

  function applyAssetZoom(next: number) {
    const scale = clampAssetZoom(next);
    setAssetZoom(scale);
    postGame({ type: "locus-asset-zoom", scale });
  }

  function enterPlay(on = true) {
    setPlayMode(on);
    if (on) {
      setCommenting(false);
      setEditing(false);
      setInspecting(false);
      setCompareGame(false);
      if (sessionId && previewHtml) setHeld({ id: sessionId, html: previewHtml });
      setControlsOpen(true);
      postGame({ type: "locus-game-unlock" });
      postGame({ type: "locus-game-play", on: true });
      setGamepadOn(true);
      postGame({ type: "locus-game-gamepad", on: true });
      queueMicrotask(() => frame.current?.contentWindow?.focus());
    }
  }

  /** Present: cover the screen with the design alone (no chrome). Esc exits. */
  function enterPresent(on = true) {
    setPresenting(on);
    if (on) {
      setCommenting(false);
      setEditing(false);
      setInspecting(false);
      setInspectPick(null);
      setTuneOpen(false);
      // Let window key handlers (Esc, arrows) see keys until the viewer clicks in.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const root = document.documentElement;
      if (!document.fullscreenElement && typeof root.requestFullscreen === "function") {
        root
          .requestFullscreen()
          .then(() => {
            presentOsFullscreen.current = true;
          })
          .catch(() => undefined);
      }
      return;
    }
    if (presentOsFullscreen.current) {
      presentOsFullscreen.current = false;
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    }
  }

  function stepPresentVariant(dir: 1 | -1) {
    const list = session?.designVariants ?? [];
    if (list.length < 2) return;
    const at = list.findIndex((row) => row.id === session?.activeVariantId);
    const next = list[(at < 0 ? 0 : at + dir + list.length) % list.length];
    if (next) void activateVariant(next.id);
  }

  function popOutPlay() {
    const url = httpSrc || "";
    if (url) {
      window.open(url, "locus-game-play", "popup,width=900,height=520");
      return;
    }
    const w = window.open("about:blank", "locus-game-play", "popup,width=900,height=520");
    const page = srcDoc || (paintedHtml ? withGameChromeHook(paintedHtml) : "");
    if (!w || !page) return;
    w.document.open();
    w.document.write(page);
    w.document.close();
  }

  async function exportZip() {
    if (!sessionId || exportingZip) return;
    const id = sessionId;
    setExportingZip(true);
    try {
      let gdd = "";
      try {
        gdd = (await api.workspaceFile(id, GAME_GDD_PATH))?.content ?? "";
      } catch {
        /* GDD is optional */
      }
      if (selectedIdRef.current === id) setRelease({ gdd });
      const pack = await api.exportGameZip(id);
      if (selectedIdRef.current !== id) return;
      const bytes = Uint8Array.from(atob(pack.zipBase64), (ch) => ch.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/zip" });
      downloadBlob(blob, pack.filename || "game.zip");
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, "Could not export zip"));
      exportHtml();
    } finally {
      if (selectedIdRef.current === id) setExportingZip(false);
    }
  }

  async function exportPng() {
    if (!sessionId || exportingPng || !html?.trim()) return;
    const id = sessionId;
    setExportingPng(true);
    setCanvasError(null);
    try {
      const result = await api.execTool(id, "playwright", {
        steps: ["wait body"],
        screenshot: true,
        viewport:
          viewport === "landscape" ? "landscape" : viewport === "phone" ? "phone" : "desktop",
      });
      if (selectedIdRef.current !== id) return;
      const shot = result.screenshotBase64;
      if (!shot) throw new Error("PNG export did not return a screenshot");
      const bytes = Uint8Array.from(atob(shot), (ch) => ch.charCodeAt(0));
      downloadBlob(
        new Blob([bytes], { type: "image/png" }),
        `${(session?.title ?? "design").replace(/[^\w.-]+/g, "-")}.png`,
      );
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, "Could not export PNG"));
    } finally {
      if (selectedIdRef.current === id) setExportingPng(false);
    }
  }

  function iterateCtx(balanceRuns?: GameLastRunState[]) {
    return {
      feel,
      seed: session?.designTune?.seed ?? 0,
      lastRun,
      balanceRuns,
    };
  }

  async function sendIterate(id: string) {
    if (!sessionId) return;
    if (iterating) {
      pendingIterate.current = id;
      return;
    }
    setIterating(id);
    try {
      if (assets) {
        await snapshotUndo();
        await api.chat(
          sessionId,
          iterateAssetPrompt(id as (typeof ASSET_ITERATE_CHIPS)[number]["id"], {
            pose,
            title: session?.title,
            style: resolveAssetStyle(session?.assetStyleId, state.assetStyles),
          }),
        );
      } else {
        const balanceRuns =
          id === "balance" && html?.trim() && !isSessionWorking(session?.status)
            ? await playtest.balance(postGame)
            : undefined;
        await api.chat(
          sessionId,
          iterateGamePrompt(
            id as (typeof GAME_ITERATE_CHIPS)[number]["id"],
            iterateCtx(balanceRuns),
          ),
        );
      }
    } catch (err) {
      if (selectedIdRef.current === sessionId)
        setCanvasError(actionError(err, "Could not send that change"));
    } finally {
      setIterating(null);
    }
  }

  async function fixFromPlaytest() {
    if (!sessionId || iterating) return;
    setIterating("fix");
    try {
      await api.chat(
        sessionId,
        fixFromPlaytestPrompt({
          report: playtest.report ?? playtest.release?.report ?? "",
          feel,
          seed: lastRun?.seed ?? session?.designTune?.seed ?? 0,
          tape: lastRun?.source === "bot" ? lastRun.tape : [],
          lastRun,
        }),
        playtest.shot
          ? {
              attachments: [
                { name: "playtest.png", mime: "image/png", contentBase64: playtest.shot },
              ],
            }
          : undefined,
      );
    } catch (err) {
      if (selectedIdRef.current === sessionId)
        setCanvasError(actionError(err, "Could not send the fix"));
    } finally {
      setIterating(null);
    }
  }

  /** Ask the running game for the run as it stands: inputs, stats, errors and a screenshot. */
  function captureRun(): Promise<GameRun> {
    const id = `c${Date.now().toString(36)}`;
    const fallback: GameRun = {
      ...(playerRun ?? { seed: session?.designTune?.seed ?? 0, tape: lastTape }),
      stats: liveStats,
      errors: gameErrors,
    };
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => done(fallback), 1200);
      function done(run: GameRun) {
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(run);
      }
      function onMessage(event: MessageEvent) {
        if (!isFromCanvasFrame(event, frame.current)) return;
        const data = event.data as { type?: string; id?: string } | null;
        if (data?.type === "locus-game-captured" && data.id === id) {
          done(parseGameRun(data) ?? fallback);
        }
      }
      window.addEventListener("message", onMessage);
      postGame({ type: "locus-game-capture", id });
    });
  }

  function pauseGame(on: boolean) {
    setPaused(on);
    postGame({ type: on ? "locus-game-pause" : "locus-game-resume" });
  }

  async function openFix() {
    if (!sessionId || fixRun) return;
    const id = sessionId;
    const run = await captureRun();
    if (selectedIdRef.current !== id) return;
    // After a reload the page has no inputs yet; the last run is the one they mean.
    const same = run.tape.length || !playerRun ? run : { ...playerRun, errors: run.errors };
    setFixRun({ run: same, resume: !paused });
    if (!paused) pauseGame(true);
  }

  function closeFix() {
    if (fixRun?.resume) pauseGame(false);
    setFixRun(null);
  }

  async function sendFix(note: string) {
    if (!sessionId || !fixRun || iterating) return;
    const id = sessionId;
    const { run } = fixRun;
    setIterating("run");
    try {
      const saved = lastRunFromPlay(run, note);
      await api
        .saveWorkspaceFile(id, GAME_LAST_RUN_PATH, formatGameLastRun(saved))
        .catch(() => undefined);
      await api.chat(
        id,
        fixFromRunPrompt({ run, note, feel }),
        run.shot
          ? { attachments: [{ name: "my-run.png", mime: "image/png", contentBase64: run.shot }] }
          : undefined,
      );
      if (selectedIdRef.current !== id) return;
      rememberRun(saved);
      if (fixRun.feedbackId) void feedback.mark(fixRun.feedbackId, true);
      else if (run.tape.length) setPlayerRun(run);
      setHiddenErrors(gameErrors.join("\n"));
      setCanvasError(null);
      closeFix();
    } catch (err) {
      if (selectedIdRef.current === id) setCanvasError(actionError(err, "Could not send the fix"));
    } finally {
      if (selectedIdRef.current === id) setIterating(null);
    }
  }

  async function fixRelease(row: GameReleaseCheck) {
    if (row.id === "playtest") {
      await fixFromPlaytest();
      return;
    }
    if (!sessionId || iterating) return;
    const id = sessionId;
    setIterating("release");
    try {
      await api.chat(id, fixReleasePrompt(row));
    } catch (err) {
      if (selectedIdRef.current === id) setCanvasError(actionError(err, "Could not send the fix"));
    } finally {
      if (selectedIdRef.current === id) setIterating(null);
    }
  }

  async function wireFeel(keys: string[]) {
    if (!sessionId || iterating) return;
    const id = sessionId;
    setIterating("wire");
    try {
      await api.chat(id, wireFeelPrompt(keys));
    } catch (err) {
      if (selectedIdRef.current === id) setCanvasError(actionError(err, "Could not send that"));
    } finally {
      if (selectedIdRef.current === id) setIterating(null);
    }
  }

  function replayRun(tape: string[], seed: number) {
    if (paused) pauseGame(false);
    postGame({ type: "locus-game-replay", tape, seed, reset: true });
  }

  function startAt(kind: string, id: string) {
    gameStart.current = { kind, id };
    postGame({ type: "locus-game-start", kind, id, seed: session?.designTune?.seed ?? 0 });
  }

  /** Swap in the finished turn, starting where the operator last chose to start. */
  function loadUpdate() {
    if (!sessionId || !previewHtml) return;
    resumeStart.current = Boolean(gameStart.current);
    if (holding?.stale) setReloadKey((n) => n + 1);
    setHeld({ id: sessionId, html: previewHtml });
    if (paused) pauseGame(false);
  }

  async function revertGame() {
    if (!sessionId || reverting) return;
    const id = sessionId;
    setReverting(true);
    try {
      const page = await source.revert();
      if (selectedIdRef.current !== id || !page) return;
      dispatch({ type: "canvas", sessionId: id, html: page });
      setHtml(page);
      setCompareGame(false);
      setCanvasError(null);
    } catch (err) {
      if (selectedIdRef.current === id) {
        setCanvasError(actionError(err, "Could not switch versions"));
      }
    } finally {
      if (selectedIdRef.current === id) setReverting(false);
    }
  }

  async function applyBuild() {
    if (!sessionId || iterating) return;
    setIterating("build");
    try {
      if (html?.trim()) await snapshotUndo();
      const snapshot = assetBuild;
      await api.chat(
        sessionId,
        generateAssetPrompt(
          snapshot,
          Boolean(html?.trim()),
          resolveAssetStyle(session?.assetStyleId, state.assetStyles),
        ),
      );
      await markApplied(snapshot);
    } catch (err) {
      if (selectedIdRef.current === sessionId)
        setCanvasError(actionError(err, "Could not start the build"));
    } finally {
      setIterating(null);
    }
  }

  async function generateModel() {
    if (!sessionId || iterating) return;
    setIterating("model");
    try {
      if (html?.trim()) await snapshotUndo();
      const { measured } = await api.generateModelFromPhoto(sessionId);
      await api.chat(sessionId, loadGeneratedModelPrompt(Boolean(html?.trim()), measured));
    } catch (err) {
      if (selectedIdRef.current === sessionId)
        setCanvasError(actionError(err, "Could not generate a model"));
    } finally {
      setIterating(null);
    }
  }

  async function saveStyleFromStudio() {
    if (!sessionId) return;
    try {
      await api.saveAssetStyleFromSession(sessionId);
      const catalog = await api.assetStyles();
      dispatch({ type: "assetStyleList", styles: catalog.styles });
      const updated = await api.session(sessionId);
      dispatch({ type: "session", session: updated });
    } catch {
      /* still open the editor so the operator can capture the look */
    }
    dispatch({ type: "assetStyles", open: true });
  }

  async function saveStyleFromGame() {
    if (!sessionId) return;
    try {
      await api.saveGameStyleFromSession(sessionId);
      const catalog = await api.gameStyles();
      dispatch({ type: "gameStyleList", styles: catalog.styles });
      const updated = await api.session(sessionId);
      dispatch({ type: "session", session: updated });
    } catch {
      /* still open the editor so the operator can capture the look */
    }
    dispatch({ type: "gameStyles", open: true });
  }

  async function pinBuild(name: string) {
    if (!sessionId || !html?.trim()) return;
    const id = `b${Date.now().toString(36)}`;
    try {
      const updated = await api.createDesignVariant(sessionId, name, { id, keepActive: true });
      if (selectedIdRef.current !== sessionId) return;
      dispatch({ type: "session", session: updated });
      return id;
    } catch (err) {
      if (selectedIdRef.current === sessionId) {
        setCanvasError(actionError(err, "Could not pin build"));
      }
    }
  }

  async function changeBuild(action: () => Promise<AgentSession>, fallback: string) {
    const id = sessionId;
    try {
      const updated = await action();
      dispatch({ type: "session", session: updated });
      return true;
    } catch (err) {
      if (selectedIdRef.current === id) setCanvasError(actionError(err, fallback));
      return false;
    }
  }

  async function splitLive() {
    if (!sessionId) return;
    try {
      const updated = await api.splitLiveGame(sessionId);
      if (selectedIdRef.current !== sessionId) return;
      dispatch({ type: "session", session: updated });
    } catch (err) {
      if (selectedIdRef.current === sessionId) {
        setCanvasError(actionError(err, "Could not split the live game"));
      }
    }
  }

  async function generateFromGame(kind: string) {
    if (!sessionId || generatingKind) return;
    const id = sessionId;
    setGeneratingKind(kind);
    setCanvasError(null);
    try {
      const result = await api.generateGameAsset(id, kind);
      if (selectedIdRef.current !== id) return;
      dispatch({ type: "session", session: result.game });
      if (result.asset) dispatch({ type: "session", session: result.asset });
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setCanvasError(actionError(err, "Could not generate that asset"));
    } finally {
      if (selectedIdRef.current === id) setGeneratingKind(null);
    }
  }

  async function dropAssetPhotos(incoming: File[], slot?: AssetViewSlot) {
    if (!sessionId || !incoming.length) return;
    const oversize = firstOversizeAttachment(incoming);
    if (oversize) {
      setCanvasError(oversize);
      return;
    }
    const images = incoming.filter(isImageFile);
    if (!images.length) return;
    setViewSlots((current) =>
      slot && images[0]
        ? { ...assignImageSlots(images.slice(1), current), [slot]: images[0] }
        : assignImageSlots(images, current),
    );
    const target = slot ?? "front";
    try {
      const attachments = await filesToAttachments(images.slice(0, 3));
      await api.chat(sessionId, dropAssetPhotoPrompt(target, Boolean(html?.trim())), {
        attachments,
      });
    } catch (err) {
      if (selectedIdRef.current === sessionId) {
        setCanvasError(actionError(err, "Could not send that photo"));
      }
    }
  }

  async function applyBrief() {
    if (!sessionId || iterating) return;
    setIterating("brief");
    try {
      if (assets) {
        const file = await api.workspaceFile(sessionId, ASSET_BRIEF_PATH).catch(() => undefined);
        await api.chat(
          sessionId,
          applyAssetBriefPrompt(
            file?.content?.trim() ||
              livingAssetBrief({
                title: session?.title,
                build: assetBuild,
                style: resolveAssetStyle(session?.assetStyleId, state.assetStyles),
              }),
          ),
        );
      } else {
        const [file, gdd] = await Promise.all([
          api.workspaceFile(sessionId, GAME_BRIEF_PATH).catch(() => undefined),
          api.workspaceFile(sessionId, GAME_GDD_PATH).catch(() => undefined),
        ]);
        await api.chat(
          sessionId,
          applyGameBriefPrompt(
            file?.content?.trim() ||
              livingGameBrief({
                title: session?.title,
                controls: controlsLegend,
                feel,
                seed: session?.designTune?.seed,
              }),
            gdd?.content,
          ),
        );
      }
    } catch (err) {
      if (selectedIdRef.current === sessionId)
        setCanvasError(actionError(err, "Could not apply the brief"));
    } finally {
      setIterating(null);
    }
  }

  async function keepFeel() {
    if (!sessionId || iterating) return;
    setIterating(assets ? "pose" : "feel");
    try {
      if (assets) {
        const brief = livingAssetBrief({
          title: session?.title,
          notes: [`pose head=${pose.head} arms=${pose.arms} legs=${pose.legs} twist=${pose.twist}`],
          build: assetBuild,
          style: resolveAssetStyle(session?.assetStyleId, state.assetStyles),
        });
        await api.saveWorkspaceFile(sessionId, ASSET_BRIEF_PATH, brief).catch(() => undefined);
        await api.chat(sessionId, keepPosePrompt(pose));
      } else {
        const brief = livingGameBrief({
          title: session?.title,
          controls: controlsLegend,
          feel,
          seed: session?.designTune?.seed,
        });
        await api.saveWorkspaceFile(sessionId, GAME_BRIEF_PATH, brief).catch(() => undefined);
        await api.chat(sessionId, keepFeelPrompt(feel, session?.designTune?.seed ?? 0));
      }
    } catch (err) {
      if (selectedIdRef.current === sessionId)
        setCanvasError(actionError(err, "Could not save those settings"));
    } finally {
      setIterating(null);
    }
  }

  /* One effect per setting: moving a feel slider must not also resume, reseed or remap. */
  const seed = session?.designTune?.seed ?? 0;
  const tuneFeel = feelFromTune(session?.designTune);
  const feelKey = JSON.stringify(tuneFeel);
  useEffect(() => {
    if (!game || !srcDoc) return;
    postGame({ type: "locus-game-feel", feel: JSON.parse(feelKey) });
  }, [game, srcDoc, chromeReady, feelKey]);

  useEffect(() => {
    if (game && srcDoc) postGame({ type: "locus-game-seed", seed });
  }, [game, srcDoc, chromeReady, seed]);

  useEffect(() => {
    if (game && srcDoc) postGame({ type: "locus-game-debug", on: debugOn });
  }, [game, srcDoc, chromeReady, debugOn]);

  useEffect(() => {
    if (game && srcDoc) postGame({ type: "locus-game-touch", on: touchStick });
  }, [game, srcDoc, chromeReady, touchStick]);

  useEffect(() => {
    if (!game || !srcDoc) return;
    postGame({ type: paused ? "locus-game-pause" : "locus-game-resume" });
  }, [game, srcDoc, chromeReady, paused]);

  useEffect(() => {
    if (game && srcDoc) postGame({ type: "locus-game-mute", on: muted });
  }, [game, srcDoc, chromeReady, muted]);

  useEffect(() => {
    if (game && srcDoc) postGame({ type: "locus-game-play", on: playMode });
  }, [game, srcDoc, chromeReady, playMode]);

  useEffect(() => {
    if (!game || !srcDoc || !studio) return;
    postGame({ type: "locus-game-remap", map: studio.inputMap });
    postGame({ type: "locus-game-hud", large: studio.hudLarge });
    postGame({ type: "locus-game-recipe-feel", feel: studio.extraFeel });
  }, [game, srcDoc, chromeReady, studio]);

  useEffect(() => {
    if (game && srcDoc) postGame({ type: "locus-game-stats-request" });
  }, [game, srcDoc, chromeReady]);

  // chromeReady only: a new srcDoc is announced before its page can take messages.
  useEffect(() => {
    if (!chromeReady || !resumeStart.current || !gameStart.current) return;
    resumeStart.current = false;
    startAt(gameStart.current.kind, gameStart.current.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chromeReady]);

  // A turn can change game.js or the content files and leave index.html alone.
  const sourceFiles = source.files;
  useEffect(() => {
    if (!sessionId || !sourceFiles) return;
    const key = JSON.stringify([source.artVersion, { ...sourceFiles, "index.html": "" }]);
    const seen = loadedFiles.current;
    loadedFiles.current = { id: sessionId, key };
    if (seen?.id !== sessionId || seen.key === key) return;
    if (playMode) setHeld((current) => (current ? { ...current, stale: true } : current));
    else setReloadKey((n) => n + 1);
    // Only new files matter here, not entering or leaving Play.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sourceFiles, source.artVersion]);

  // Leaving Play shows the current version again.
  useEffect(() => {
    if (playMode || !held) return;
    if (held.stale) setReloadKey((n) => n + 1);
    setHeld(null);
  }, [playMode, held]);

  useEffect(() => {
    if (!assets) return;
    let live = true;
    api.imageTo3dStatus().then(
      (status) => live && setImageTo3d(status.configured),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [assets]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-stats-request" });
  }, [assets, srcDoc]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-orbit", on: orbitOn });
  }, [assets, srcDoc, orbitOn]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-wireframe", on: wireframeOn });
  }, [assets, srcDoc, wireframeOn]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-zoom", scale: assetZoom });
  }, [assets, srcDoc, assetZoom]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-camera", view: cameraView });
  }, [assets, srcDoc, cameraView]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-grid", on: gridOn });
  }, [assets, srcDoc, gridOn]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-material", id: material });
  }, [assets, srcDoc, material]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-lights", id: assetLights });
  }, [assets, srcDoc, assetLights]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-units", units: assetUnits });
  }, [assets, srcDoc, assetUnits]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-background", id: assetBackground });
  }, [assets, srcDoc, assetBackground]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-isolate", part: isolatePart });
  }, [assets, srcDoc, isolatePart]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-speed", rate: clipSpeed });
  }, [assets, srcDoc, clipSpeed]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    postGame({ type: "locus-asset-pose", pose });
  }, [
    assets,
    srcDoc,
    session?.designTune?.head,
    session?.designTune?.arms,
    session?.designTune?.legs,
    session?.designTune?.twist,
  ]);

  useEffect(() => {
    if (!assets) return;
    function onMessage(event: MessageEvent) {
      if (frame.current?.contentWindow && event.source !== frame.current.contentWindow) return;
      const data = event.data;
      if (!data) return;
      if (data.type === "locus-asset-zoom-changed") {
        const scale = clampAssetZoom(Number(data.scale));
        setAssetZoom((current) => (current === scale ? current : scale));
        return;
      }
      const file = parseAssetExportFile(data);
      if (file) {
        void persistAssetExport(file);
        return;
      }
      const bytes = parseAssetExportBytes(data);
      if (bytes && sessionId) {
        void api
          .ingestAssetPack(sessionId, {
            format: bytes.format,
            mime: bytes.mime,
            filename: bytes.filename,
            contentBase64: bytes.contentBase64,
          })
          .then((pack) => {
            if (bytes.format === "glb") setMeshError("");
            if (pack && typeof pack === "object" && "slug" in pack) {
              void api.session(sessionId).then((updated) => {
                dispatch({ type: "session", session: updated });
              });
            }
          })
          .catch((err) => {
            if (bytes.format === "glb") setMeshError(actionError(err, "The GLB export failed"));
          });
        return;
      }
      const progress = parseAssetExportProgress(data);
      if (!progress) return;
      setAssetExport((current) => {
        if (!current || current.format !== progress.format || current.phase === "save") {
          return current;
        }
        if (progress.phase === "done") {
          if (!assetExportGotFile.current) {
            return {
              ...current,
              phase: "error",
              percent: progress.percent,
              error: ASSET_EXPORT_MISSING_FILE,
            };
          }
          return current;
        }
        return {
          ...progress,
          filename: current.filename,
          folder: current.folder,
        };
      });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [assets, sessionId, dispatch]);

  useEffect(() => {
    if (!assets || !srcDoc) return;
    const id = window.setTimeout(() => {
      postGame({ type: "locus-asset-pack-capture" });
    }, 1200);
    return () => window.clearTimeout(id);
  }, [assets, srcDoc]);

  useEffect(() => {
    if (
      !assetExport ||
      assetExport.phase === "done" ||
      assetExport.phase === "error" ||
      assetExport.phase === "save"
    ) {
      return;
    }
    const id = window.setTimeout(() => {
      setAssetExport((current) => {
        if (!current || current.phase === "done" || current.phase === "error") return current;
        return {
          ...current,
          phase: "error",
          error: "Export is taking too long. The download may still finish.",
        };
      });
    }, ASSET_EXPORT_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }, [assetExport?.format, assetExport?.phase, assetExport?.percent]);

  useEffect(() => {
    if (iterating || !pendingIterate.current) return;
    const id = pendingIterate.current;
    pendingIterate.current = null;
    void sendIterate(id);
  }, [iterating]);

  useEffect(() => {
    if (!assets || !sessionId) {
      setSourcePreviews({});
      return;
    }
    let cancelled = false;
    const next: Partial<Record<AssetViewSlot, string>> = {};
    void Promise.all(
      ASSET_VIEW_SLOTS.map(
        (slot) =>
          new Promise<void>((resolve) => {
            const url = assetCanvasFileUrl(sessionId, ASSET_VIEW_FILES[slot]);
            const img = new Image();
            img.onload = () => {
              next[slot] = url;
              resolve();
            };
            img.onerror = () => resolve();
            img.src = `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
          }),
      ),
    ).then(() => {
      if (!cancelled) setSourcePreviews(next);
    });
    return () => {
      cancelled = true;
    };
  }, [assets, sessionId, html, turning]);

  useEffect(() => {
    if (!game) return;
    function onMessage(event: MessageEvent) {
      if (!isFromCanvasFrame(event, frame.current)) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "locus-game-keys" && Array.isArray(data.keys)) {
        setLastKeys(data.keys.map((row: unknown) => String(row)));
      }
      if (data.type === "locus-game-tape") {
        const run = parseGameRun(data);
        if (Array.isArray(data.keys)) setLastKeys(data.keys.map((row: unknown) => String(row)));
        if (run) {
          setLastTape(run.tape);
          // The first taps after a restart are not worth replacing a whole run for.
          setPlayerRun((current) =>
            run.tape.length >= 3 || !current ? { ...run, errors: [] } : current,
          );
        }
      }
      if (data.type === "locus-game-errors") setGameErrors(parseGameErrors(data.errors));
      if (data.type === "locus-game-exit") setPlayMode(false);
      if (data.type === "locus-game-gamepad") {
        setGamepadOn(!!data.on);
      }
      if (data.type === "locus-game-stats") {
        const stats = parseGameStats(data.stats);
        if (stats) setLiveStats(stats);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [game]);

  function toggleDebug() {
    setDebugOn(!debugOn);
    postGame({ type: "locus-game-debug", on: !debugOn });
  }

  function toggleMute() {
    setMuted(!muted);
    postGame({ type: "locus-game-mute", on: !muted });
  }

  useGameKeys({
    enabled: game,
    playing: playMode,
    paused,
    canStepBack: Boolean(source.support?.stepBack),
    post: postGame,
    onExit: () => setPlayMode(false),
    onPause: () => pauseGame(!paused),
    onDebug: toggleDebug,
    onMute: toggleMute,
  });

  useEffect(() => {
    if (!presenting) return;
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        enterPresent(false);
      } else if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        stepPresentVariant(1);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        stepPresentVariant(-1);
      }
    }
    // Leaving OS full screen (Esc while the design has focus) ends the presentation.
    function onFullscreen() {
      if (presentOsFullscreen.current && !document.fullscreenElement) {
        presentOsFullscreen.current = false;
        setPresenting(false);
      }
    }
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  });

  const canvasFs = useWorkspaceFullscreen();

  // Escape drops the active canvas tool before it leaves full screen.
  const canvasTool = commenting || editing || inspecting;
  useEffect(() => {
    if (!canvasTool) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      event.preventDefault();
      setCommenting(false);
      setEditing(false);
      setInspecting(false);
      setInspectPick(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canvasTool]);

  useEffect(() => {
    if (game || assets) return;
    function typing(target: EventTarget | null) {
      return (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      );
    }
    function onKey(event: KeyboardEvent) {
      if (typing(event.target)) return;
      if (!matchModKey(event, "z") && !matchModKey(event, "z", true)) return;
      event.preventDefault();
      const { at, steps } = canvasHistory.historyRef.current;
      if (matchModKey(event, "z", true)) {
        if (at >= 0 && at < steps.length - 1) void restoreHistory(at + 1);
        return;
      }
      if (at >= 1) void restoreHistory(at - 1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [game, assets]);

  if (!session) return null;

  if (showRail) {
    return (
      <aside className="vm-pane rail">
        <button
          type="button"
          className="vm-rail-toggle"
          title="Expand canvas"
          aria-label={`Expand canvas — ${working ? "agent working" : guestReady ? "idle" : (vm?.status ?? "stopped")}`}
          onClick={() => dispatch({ type: "toggleVmPane" })}
        >
          <IconPanelRight />
          <span
            className={`dot ${working ? "running" : guestReady ? "idle" : (vm?.status ?? "stopped")}`}
          />
          <span className="vm-rail-label">Canvas</span>
        </button>
      </aside>
    );
  }

  const viewports = game ? GAME_VIEWPORTS : VIEWPORTS;
  const pinCounts = summarizeDesignPins(session.designPins);
  const activeViewport = viewports.find((item) => item.id === viewport);
  const width = mobile ? phone.width : (activeViewport?.width ?? 1280);
  const frameHeight = mobile
    ? phone.height
    : viewport === "landscape"
      ? GAME_LANDSCAPE.height
      : undefined;
  const auditSummary = auditIssues ? summarizeDesignAudit(auditIssues) : null;
  const sidePanelOpen = webDesign && !presenting && (Boolean(panel) || inspecting);
  const showAllViews = webDesign && allViews && !mobile && !presenting;
  const frameWidth = webDesign && !mobile && customWidth ? customWidth : width;
  // A custom width needs real pixels; Responsive would just shrink it back to the pane.
  const effectiveZoom: CanvasZoom =
    webDesign && !mobile && !presenting ? (zoom === "auto" && customWidth ? "fit" : zoom) : "auto";
  const zoomed = effectiveZoom !== "auto";
  const zoomScale =
    effectiveZoom === "auto"
      ? 1
      : effectiveZoom === "fit"
        ? fitScale(frameWidth, zoomHost.width)
        : effectiveZoom;
  const zoomedHeight = Math.max(200, (zoomHost.height || 900) / zoomScale);
  const canvasPreview = srcDoc ? (
    <CanvasPreview
      key={`canvas-${reloadKey}`}
      srcDoc={srcDoc}
      httpSrc={httpSrc}
      httpIsolated={httpIsolated}
      paintReady={isCanvasPaintReady(stageHtml ?? "")}
      pageKey={canvasId ?? ""}
      viewport={viewport}
      width={frameWidth}
      height={zoomed ? (frameHeight ?? zoomedHeight) : frameHeight}
      exactWidth={zoomed}
      phoneId={mobile ? phone.id : undefined}
      pageBg={paletteOff ? undefined : palette.bg}
      frameRef={frame}
      onReady={onCanvasReady}
      readyNonce={paintEpoch}
    />
  ) : null;
  const mainPreview = zoomed ? (
    <div className="design-zoom-host" ref={measureZoomHost} data-testid="design-zoom-host">
      <ZoomedFrame scale={zoomScale} width={frameWidth} height={frameHeight ?? zoomedHeight}>
        {canvasPreview}
      </ZoomedFrame>
    </div>
  ) : (
    canvasPreview
  );
  const agent = session.promotedAgentId
    ? state.sessions.find((row) => row.id === session.promotedAgentId)
    : undefined;
  const repo = session.repoId ? state.repos.find((row) => row.id === session.repoId) : undefined;
  const pull = session.pull ?? agent?.pull;
  const system = resolveDesignSystem(session.designSystemId, state.designSystems);
  const ranges = parseCanvasTuneAttrs(previewHtml ?? "");
  const spaceRange = ranges.find((row) => row.key === "space")!;
  const radiusRange = ranges.find((row) => row.key === "radius")!;
  const typeRange = ranges.find((row) => row.key === "type")!;
  const spacePx = session.designTune?.spacePx ?? system?.spacePx ?? 8;
  const radiusPx = session.designTune?.radiusPx ?? system?.radiusPx ?? 12;
  const fontPx = session.designTune?.fontPx ?? system?.typography.basePx ?? 16;
  const feelRanges = parseCanvasFeelAttrs(previewHtml ?? "");
  const recipeFeel = feelRanges.filter((row) =>
    feelKeysForRecipe(studio?.recipeId).includes(row.key),
  );
  const shownFeel = recipeFeel.filter(
    (row) => !source.support || source.support.feel.includes(row.key),
  );
  const hiddenFeel = recipeFeel.filter((row) => !shownFeel.includes(row)).map((row) => row.key);
  const poseRanges = parseCanvasPoseAttrs(previewHtml ?? "");
  const errorKey = gameErrors.join("\n");
  const change = game && !working && !playMode ? source.change : null;
  const guestComingUp =
    starting || waitingStart || (session.status === "provisioning" && !guestReady);
  // Sentence case here: the pane keeps the file name lowercase (no CSS capitalize).
  const canvasMeta = swapping
    ? "Loading…"
    : building
      ? "Building image"
      : guestComingUp
        ? "Starting container"
        : working
          ? previewHtml?.trim()
            ? "Agent updating canvas"
            : "Agent working"
          : previewHtml?.trim()
            ? "index.html"
            : "Waiting for a draft";

  return (
    <aside
      className={`vm-pane design-pane${working ? " is-working" : ""}${playMode ? " is-play-mode" : ""}${presenting ? " is-presenting" : ""}${assets ? " is-asset" : ""}${canvasFs.isFullscreen ? ` ${canvasFs.className}` : ""}`}
    >
      {webDesign && editorId === session.id && html && htmlOwnerId === session.id && (
        <DesignStudio
          key={session.id}
          source={html}
          paint={{ session, systems: state.designSystems, palette, paletteOff }}
          session={session.id}
          variants={session.designVariants ?? []}
          busy={working}
          close={() => setEditorId(undefined)}
          save={async (next) => {
            const id = session.id;
            const current = await api.canvas(id);
            if (current.html !== html || selectedIdRef.current !== id)
              throw Error("Canvas changed. Reopen Studio before applying.");
            await api.saveWorkspaceFile(id, "index.html", next);
            if (selectedIdRef.current !== id) return;
            canvasHistory.mark("style", "Apply studio board");
            dispatch({ type: "canvas", sessionId: id, html: next });
            setHtml(next);
          }}
          compose={(text) => dispatch({ type: "compose", text })}
          pins={session.designPins ?? []}
          comment={async (selectors, texts, width) => {
            const updated = await api.designCommentGroup(session.id, {
              selectors,
              texts,
              viewport: width < 600 ? "phone" : width < 1024 ? "tablet" : "desktop",
            });
            dispatch({ type: "session", session: updated });
          }}
          setPin={async (pin, status) => {
            const updated = await api.setDesignPinStatus(session.id, pin.id!, status);
            dispatch({ type: "session", session: updated });
          }}
          deletePin={async (id) => {
            dispatch({ type: "session", session: await api.deleteDesignPin(session.id, id) });
          }}
        />
      )}
      <div className="vm-toolbar">
        <span className="vm-status" title={`Canvas status: ${canvasMeta}`}>
          <span
            className={`dot ${working ? "running" : guestReady ? "idle" : (vm?.status ?? "stopped")}`}
            role="img"
            aria-label={`Canvas status: ${canvasMeta}`}
          />
          <span className="vm-status-copy">
            <strong>Canvas</strong>
            <span className="meta">{canvasMeta}</span>
          </span>
        </span>
        <div className="vm-toolbar-actions">
          <div className="design-toolbar-group" role="group" aria-label="Appearance">
            {game || assets ? (
              <Select
                className="game-kit-select"
                compact
                ariaLabel={assets ? "Asset kit" : "Game kit"}
                value={session.designSystemId ?? ""}
                options={[
                  { value: "", label: "No kit" },
                  ...(assets ? ASSET_KITS : GAME_KITS).map((kit) => ({
                    value: kit.id,
                    label: kit.title,
                  })),
                ]}
                onChange={(id) => {
                  void api
                    .patchSession(session.id, { designSystemId: id || null })
                    .then((updated) => dispatch({ type: "session", session: updated }))
                    .catch(() => undefined);
                }}
              />
            ) : (
              <DesignSystemPicker
                compact
                manage={false}
                selectedId={session.designSystemId}
                onChange={(system) => {
                  void api
                    .patchSession(session.id, {
                      designSystemId: system?.id ?? null,
                      palette: system?.palette,
                    })
                    .then((updated) => dispatch({ type: "session", session: updated }))
                    .catch(() => undefined);
                }}
              />
            )}
            {game ? (
              <>
                <GameStylePicker
                  compact
                  manage={false}
                  selectedId={session.gameStyleId}
                  onChange={(style) => {
                    void api
                      .patchSession(session.id, { gameStyleId: style?.id ?? null })
                      .then((updated) => dispatch({ type: "session", session: updated }))
                      .catch(() => undefined);
                  }}
                />
                <Select
                  className="game-kit-select"
                  compact
                  ariaLabel="Viewport"
                  value={viewport}
                  options={viewports.map((item) => ({
                    value: item.id,
                    label: item.label,
                  }))}
                  onChange={(value) => setResponsiveViewport(value as Viewport)}
                />
              </>
            ) : null}
            {assets ? (
              <AssetStylePicker
                compact
                manage={false}
                selectedId={session.assetStyleId}
                onChange={(style) => {
                  void api
                    .patchSession(session.id, { assetStyleId: style?.id ?? null })
                    .then((updated) => dispatch({ type: "session", session: updated }))
                    .catch(() => undefined);
                }}
              />
            ) : null}
            {game || assets ? null : (
              <DesignPalettePicker
                compact
                palette={palette}
                off={paletteOff}
                onOffChange={setPaletteOff}
                onChange={changePalette}
              />
            )}
          </div>
          {assets ? null : game ? null : <span className="design-toolbar-sep" aria-hidden="true" />}
          {assets ? null : game ? null : mobile ? (
            <Select
              className="design-phone-select"
              compact
              ariaLabel="Phone model"
              value={phone.id}
              options={DESIGN_PHONE_DEVICES.map((item) => ({
                value: item.id,
                label: item.label,
              }))}
              onChange={setPhoneId}
            />
          ) : (
            <>
              <div className="control-cluster" role="group" aria-label="Viewport">
                {viewports.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`btn small ${viewport === item.id && !allViews ? "on" : ""}`}
                    aria-pressed={viewport === item.id && !allViews}
                    onClick={() => {
                      setAllViews(false);
                      setResponsiveViewport(item.id);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={`btn small ${allViews ? "on" : ""}`}
                  aria-pressed={allViews}
                  disabled={!html?.trim()}
                  title="Desktop, tablet and phone side by side, scrolling together"
                  onClick={() => setAllViews((v) => !v)}
                >
                  All
                </button>
              </div>
              {allViews ? (
                <button
                  type="button"
                  className={`btn small ghost ${syncScroll ? "on" : ""}`}
                  aria-pressed={syncScroll}
                  title="Scroll all viewports together"
                  onClick={() => setSyncScroll((v) => !v)}
                >
                  Sync scroll
                </button>
              ) : (
                <div className="design-toolbar-zoom" role="group" aria-label="Zoom">
                  <Select
                    className="design-zoom-select"
                    compact
                    ariaLabel="Canvas zoom"
                    value={String(zoom)}
                    options={CANVAS_ZOOMS.map((z) => ({
                      value: String(z),
                      label: formatCanvasZoom(z),
                    }))}
                    onChange={(value) => setZoom(parseCanvasZoom(value))}
                  />
                  <input
                    className="design-width-input"
                    type="number"
                    inputMode="numeric"
                    min={CUSTOM_WIDTH_MIN}
                    max={CUSTOM_WIDTH_MAX}
                    step={10}
                    placeholder={String(activeViewport?.width ?? 1280)}
                    value={customWidth ?? ""}
                    aria-label="Canvas width in px"
                    title="Custom width in px (empty uses the viewport)"
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      setCustomWidth(raw ? clampCustomWidth(Number(raw)) : undefined);
                    }}
                  />
                </div>
              )}
            </>
          )}
          {game && mobile ? (
            <Select
              className="design-phone-select"
              compact
              ariaLabel="Phone model"
              value={phone.id}
              options={DESIGN_PHONE_DEVICES.map((item) => ({
                value: item.id,
                label: item.label,
              }))}
              onChange={setPhoneId}
            />
          ) : null}
          {game || assets ? (
            <>
              <span className="design-toolbar-sep" aria-hidden="true" />
              <div className="game-chrome">
                {assets ? (
                  <>
                    {showStage3d ? (
                      <AssetToolbarCluster
                        label="View"
                        hint="Camera presets — orbit and zoom stay as you left them"
                      >
                        <div className="control-cluster" role="group" aria-label="Camera">
                          {ASSET_CAMERA_VIEWS.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className={`btn small ${cameraView === id ? "on" : ""}`}
                              aria-pressed={cameraView === id}
                              disabled={!html?.trim()}
                              title={formatAssetCameraHint(id)}
                              onClick={() => {
                                setCameraView(id);
                                postGame({ type: "locus-asset-camera", view: id });
                              }}
                            >
                              {formatAssetCameraLabel(id)}
                            </button>
                          ))}
                        </div>
                      </AssetToolbarCluster>
                    ) : null}
                    <AssetToolbarCluster
                      label="Inspect"
                      hint="Orbit, wireframe, grid, and zoom — preview only, does not change the mesh"
                    >
                      <div className="control-cluster" role="group" aria-label="Studio">
                        {showStage3d ? (
                          <>
                            <button
                              type="button"
                              className={`btn small ${orbitOn ? "on" : ""}`}
                              disabled={!html?.trim()}
                              title="Drag the canvas to orbit the mesh"
                              onClick={() => {
                                const next = !orbitOn;
                                setOrbitOn(next);
                                postGame({ type: "locus-asset-orbit", on: next });
                              }}
                            >
                              Orbit
                            </button>
                            <button
                              type="button"
                              className={`btn small ${wireframeOn ? "on" : ""}`}
                              disabled={!html?.trim()}
                              title="Show mesh edges"
                              onClick={() => {
                                const next = !wireframeOn;
                                setWireframeOn(next);
                                postGame({ type: "locus-asset-wireframe", on: next });
                              }}
                            >
                              Wireframe
                            </button>
                            <button
                              type="button"
                              className={`btn small ${gridOn ? "on" : ""}`}
                              disabled={!html?.trim()}
                              title="Show the ground grid"
                              onClick={() => {
                                const next = !gridOn;
                                setGridOn(next);
                                postGame({ type: "locus-asset-grid", on: next });
                              }}
                            >
                              Grid
                            </button>
                          </>
                        ) : null}
                        <div className="asset-zoom" role="group" aria-label="Studio zoom">
                          <button
                            type="button"
                            className="btn small"
                            disabled={!html?.trim()}
                            title="Zoom out"
                            aria-label="Zoom out"
                            onClick={() => applyAssetZoom(stepAssetZoom(assetZoom, "out"))}
                          >
                            −
                          </button>
                          <button
                            type="button"
                            className="btn small ghost"
                            disabled={!html?.trim()}
                            title="Reset zoom"
                            aria-label="Reset zoom"
                            onClick={() => applyAssetZoom(ASSET_ZOOM_DEFAULT)}
                          >
                            {formatAssetZoom(assetZoom)}
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={!html?.trim()}
                            title="Zoom in"
                            aria-label="Zoom in"
                            onClick={() => applyAssetZoom(stepAssetZoom(assetZoom, "in"))}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </AssetToolbarCluster>
                    <AssetToolbarCluster
                      label="Generate"
                      hint="Build settings and a new mesh from the current subject"
                    >
                      <OverflowMenu
                        title="Studio extras: apply brief, keep pose, onion-skin"
                        label="Studio"
                        toggleClassName="btn small ghost"
                      >
                        <MenuItem
                          disabled={!html?.trim() || iterating !== null}
                          onClick={() => void applyBrief()}
                        >
                          {iterating === "brief" ? "Applying…" : "Apply brief"}
                        </MenuItem>
                        <MenuItem disabled={iterating !== null} onClick={() => void applyBuild()}>
                          {iterating === "build" ? "Generating…" : "Generate"}
                        </MenuItem>
                        {imageTo3d ? (
                          <MenuItem
                            disabled={!sourcePreviews.front || iterating !== null}
                            title="Send the front photo to your image-to-3D server"
                            onClick={() => void generateModel()}
                          >
                            {iterating === "model"
                              ? "Generating model…"
                              : "Generate model from photo"}
                          </MenuItem>
                        ) : null}
                        {showAssetPose ? (
                          <MenuItem
                            disabled={!html?.trim() || iterating !== null}
                            onClick={() => void keepFeel()}
                          >
                            {iterating === "pose" ? "Saving…" : "Keep pose"}
                          </MenuItem>
                        ) : null}
                        <MenuSep />
                        <MenuItem
                          pressed={onionOn}
                          disabled={!html?.trim() && !sourcePreviews.front}
                          onClick={() => setOnionOn((v) => !v)}
                        >
                          Onion-skin
                        </MenuItem>
                      </OverflowMenu>
                      <button
                        type="button"
                        className={`btn small ghost ${buildOpen ? "on" : ""}${buildDirty ? " is-dirty" : ""}`}
                        aria-pressed={buildOpen}
                        title={formatAssetBuildLabel(assetBuild)}
                        onClick={() => {
                          setTuneOpen(false);
                          setBuildOpen((v) => !v);
                        }}
                      >
                        Build{buildDirty ? " ·" : ""}
                      </button>
                      <button
                        type="button"
                        className={`btn small${buildDirty ? " primary" : ""}`}
                        disabled={iterating !== null}
                        title="Generate from build settings"
                        onClick={() => void applyBuild()}
                      >
                        {iterating === "build" ? "Generating…" : "Generate"}
                      </button>
                      {showAssetPose ? (
                        <button
                          type="button"
                          className={`btn small ghost ${tuneOpen ? "on" : ""}`}
                          aria-pressed={tuneOpen}
                          disabled={!html?.trim()}
                          title="Pose sliders for the current rig"
                          onClick={() => {
                            setBuildOpen(false);
                            setTuneOpen((v) => !v);
                          }}
                        >
                          Pose
                        </button>
                      ) : null}
                    </AssetToolbarCluster>
                  </>
                ) : (
                  <GameToolbar
                    session={session}
                    ready={Boolean(html?.trim())}
                    play={{ on: playMode, flip: () => enterPlay(!playMode) }}
                    tune={{ on: tuneOpen, flip: () => setTuneOpen((v) => !v) }}
                    feedback={{
                      on: feedbackOpen,
                      flip: () => setFeedbackOpen((v) => !v),
                      count: feedback.open,
                    }}
                    studio={{ on: studioOpen, flip: () => setStudioOpen((v) => !v) }}
                    controls={{ on: controlsOpen, flip: () => setControlsOpen((v) => !v) }}
                    pause={{ on: paused, flip: () => pauseGame(!paused) }}
                    debug={{ on: debugOn, flip: toggleDebug }}
                    touch={{
                      on: touchStick,
                      flip: () => {
                        setTouchStick(!touchStick);
                        postGame({ type: "locus-game-touch", on: !touchStick });
                      },
                    }}
                    gamepad={{
                      on: gamepadOn,
                      flip: () => {
                        setGamepadOn(!gamepadOn);
                        postGame({ type: "locus-game-gamepad", on: !gamepadOn });
                      },
                    }}
                    mute={{ on: muted, flip: toggleMute }}
                    fixing={Boolean(fixRun)}
                    onFix={() => void openFix()}
                    linkCopied={playLink.copied}
                    onPlayLink={() => void playLink.open()}
                    onPopOut={popOutPlay}
                    exporting={exportingZip}
                    onExport={() => void exportZip()}
                    playtesting={playtest.running}
                    playtested={Boolean(playtest.report)}
                    onPlaytest={() => void playtest.run()}
                    onFixPlaytest={() => void fixFromPlaytest()}
                    sending={iterating}
                    onIterate={(id) => void sendIterate(id)}
                    onApplyBrief={() => void applyBrief()}
                    onKeepFeel={() => void keepFeel()}
                    onReset={() => postGame({ type: "locus-game-reset" })}
                    canReplay={Boolean(playerRun?.tape.length || lastTape.length)}
                    onReplay={() => replayRun(playerRun?.tape ?? lastTape, playerRun?.seed ?? seed)}
                    recording={playtest.recording}
                    onRecord={() => void playtest.record()}
                  />
                )}
              </div>
            </>
          ) : null}
          {game || assets ? null : (
            <>
              <span className="design-toolbar-sep" aria-hidden="true" />
              <button
                type="button"
                className={`btn small ghost design-toolbar-mode ${commenting ? "on" : ""}`}
                aria-pressed={commenting}
                disabled={!html?.trim()}
                title="Click an element, then describe the change in chat"
                onClick={() => {
                  setEditing(false);
                  setInspecting(false);
                  setCommenting((v) => !v);
                }}
              >
                Comment
              </button>
              <button
                type="button"
                className={`btn small ghost design-toolbar-mode ${editing ? "on" : ""}`}
                aria-pressed={editing}
                disabled={!html?.trim() || turning}
                title="Click text on the canvas to edit it"
                onClick={() => {
                  setCommenting(false);
                  setInspecting(false);
                  setEditing((v) => !v);
                }}
              >
                Edit text
              </button>
              <button
                type="button"
                className={`btn small ghost design-toolbar-mode ${inspecting ? "on" : ""}`}
                aria-pressed={inspecting}
                disabled={!html?.trim()}
                title="Inspect an element's tag, id, and class"
                onClick={() => {
                  setCommenting(false);
                  setEditing(false);
                  setInspecting((v) => !v);
                }}
              >
                Inspect
              </button>
              {game ? null : (
                <>
                  <button
                    type="button"
                    className="btn small ghost design-toolbar-mode"
                    disabled={!canvasHistory.canUndo}
                    title="Undo (Ctrl/Cmd+Z)"
                    onClick={() => void restoreHistory(canvasHistory.history.at - 1)}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="btn small ghost design-toolbar-mode"
                    disabled={!canvasHistory.canRedo}
                    title="Redo (Shift+Ctrl/Cmd+Z)"
                    onClick={() => void restoreHistory(canvasHistory.history.at + 1)}
                  >
                    Redo
                  </button>
                </>
              )}
            </>
          )}
          {webDesign ? (
            <div className="control-cluster design-toolbar-panels" role="group" aria-label="Panels">
              {(
                [
                  ["history", "History", null],
                  ["checks", "Checks", auditSummary?.errors || null],
                  ["tokens", "Tokens", null],
                  ["comments", "Comments", pinCounts.open || null],
                ] as const
              ).map(([id, label, badge]) => (
                <button
                  key={id}
                  type="button"
                  className={`btn small ghost ${panel === id ? "on" : ""}`}
                  aria-pressed={panel === id}
                  disabled={!html?.trim() && id !== "comments"}
                  data-testid={`design-panel-${id}`}
                  onClick={() => togglePanel(id)}
                >
                  {label}
                  {badge ? (
                    <span
                      className={`design-badge${id === "checks" ? " is-bad" : ""}`}
                      aria-label={id === "checks" ? `${badge} errors` : `${badge} open`}
                    >
                      {badge}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}
          {webDesign && (
            <button
              type="button"
              className="btn small"
              disabled={!html?.trim() || working || htmlOwnerId !== session.id}
              title="Edit layers, compare boards and review AI changes before applying them"
              data-testid="canvas-studio"
              onClick={() => setEditorId(session.id)}
            >
              Studio
            </button>
          )}
          {game || assets ? null : (
            <button
              type="button"
              className="btn small"
              disabled={!html?.trim()}
              title="Present the design full screen (Esc exits, arrows step variants)"
              data-testid="canvas-present"
              onClick={() => enterPresent(true)}
            >
              Present
            </button>
          )}
          <OverflowMenu
            label={<IconMore />}
            title="Canvas actions"
            toggleClassName="btn icon ghost"
            wide
          >
            {webDesign && (
              <MenuItem
                disabled={!html || working || htmlOwnerId !== session.id}
                onClick={() => setEditorId(session.id)}
              >
                Open design studio
              </MenuItem>
            )}
            <div className={`design-toolbar-overflow-modes${game ? " is-shown" : ""}`}>
              {assets ? null : (
                <>
                  <MenuItem
                    pressed={commenting}
                    disabled={!html?.trim()}
                    onClick={() => {
                      setEditing(false);
                      setInspecting(false);
                      setCommenting((v) => !v);
                    }}
                  >
                    Comment
                  </MenuItem>
                  <MenuItem
                    pressed={editing}
                    disabled={!html?.trim() || turning}
                    onClick={() => {
                      setCommenting(false);
                      setInspecting(false);
                      setEditing((v) => !v);
                    }}
                  >
                    Edit text
                  </MenuItem>
                  <MenuItem
                    pressed={inspecting}
                    disabled={!html?.trim()}
                    onClick={() => {
                      setCommenting(false);
                      setEditing(false);
                      setInspecting((v) => !v);
                    }}
                  >
                    Inspect
                  </MenuItem>
                  {game ? null : (
                    <>
                      <MenuItem
                        disabled={!canvasHistory.canUndo}
                        onClick={() => void restoreHistory(canvasHistory.history.at - 1)}
                      >
                        Undo
                      </MenuItem>
                      <MenuItem
                        disabled={!canvasHistory.canRedo}
                        onClick={() => void restoreHistory(canvasHistory.history.at + 1)}
                      >
                        Redo
                      </MenuItem>
                    </>
                  )}
                </>
              )}
              {assets ? (
                <MenuItem
                  pressed={buildOpen}
                  onClick={() => {
                    setTuneOpen(false);
                    setBuildOpen((v) => !v);
                  }}
                >
                  Build
                </MenuItem>
              ) : null}
              {game || (assets && !showAssetPose) ? null : (
                <MenuItem
                  pressed={tuneOpen}
                  disabled={!html?.trim()}
                  onClick={() => {
                    setBuildOpen(false);
                    setTuneOpen((v) => !v);
                  }}
                >
                  {assets ? "Pose" : "Tune"}
                </MenuItem>
              )}
              <MenuSep />
            </div>
            {webDesign ? (
              <>
                {(
                  [
                    ["history", "History"],
                    ["checks", "Design checks"],
                    ["tokens", "Tokens"],
                    ["comments", "Comments"],
                  ] as const
                ).map(([id, label]) => (
                  <MenuItem key={id} pressed={panel === id} onClick={() => togglePanel(id)}>
                    {label}
                  </MenuItem>
                ))}
                <MenuItem
                  disabled={!canvasHistory.canUndo}
                  pressed={compare?.kind === "history"}
                  onClick={() =>
                    setCompare((current) =>
                      current?.kind === "history"
                        ? null
                        : { kind: "history", at: canvasHistory.history.at - 1 },
                    )
                  }
                >
                  Compare with previous step
                </MenuItem>
                {(session.designVariants ?? [])
                  .filter((row) => row.id !== session.activeVariantId)
                  .slice(0, 6)
                  .map((row) => (
                    <MenuItem
                      key={`compare-${row.id}`}
                      pressed={compare?.kind === "variant" && compare.id === row.id}
                      onClick={() =>
                        setCompare((current) =>
                          current?.kind === "variant" && current.id === row.id
                            ? null
                            : { kind: "variant", id: row.id },
                        )
                      }
                    >
                      Compare with {row.name}
                    </MenuItem>
                  ))}
                <MenuSep />
              </>
            ) : null}
            <div className="canvas-menu-field">
              <label htmlFor="canvas-variant">Variant</label>
              <Select
                id="canvas-variant"
                className="variant-select"
                compact
                ariaLabel="Design variant"
                disabled={swapping}
                value={session.activeVariantId ?? ""}
                options={[
                  {
                    value: "",
                    label: (session.designVariants ?? []).length ? "Variants" : "No variants",
                    disabled: true,
                  },
                  ...(session.designVariants ?? []).map((item) => ({
                    value: item.id,
                    label: item.name,
                  })),
                ]}
                onChange={(id) => {
                  if (!id) return;
                  void activateVariant(id);
                }}
              />
              <input
                className="variant-name"
                value={variantName}
                placeholder="Name"
                aria-label="New variant name"
                onChange={(event) => setVariantName(event.target.value)}
              />
            </div>
            <MenuItem
              disabled={!html?.trim() || !sessionId}
              onClick={() => {
                if (!sessionId) return;
                const name = variantName.trim() || undefined;
                setVariantName("");
                void (
                  assets
                    ? api.createDesignVariant(sessionId, name, { keepActive: true })
                    : api.createDesignVariant(sessionId, name)
                )
                  .then((updated) => dispatch({ type: "session", session: updated }))
                  .catch(() => undefined);
              }}
            >
              Save variant
            </MenuItem>
            <MenuItem disabled={!sessionId || exploring || turning} onClick={() => void explore()}>
              {exploring ? "Exploring…" : game ? "Explore 3 loops" : "Explore 3 directions"}
            </MenuItem>
            <MenuSep />
            <MenuItem disabled={!html?.trim()} onClick={exportHtml}>
              Export HTML
            </MenuItem>
            {game || assets ? null : (
              <MenuItem disabled={!html?.trim() || exportingPng} onClick={() => void exportPng()}>
                {exportingPng ? "Exporting PNG…" : "Export PNG"}
              </MenuItem>
            )}
            {game || assets ? (
              <>
                {assets ? (
                  <>
                    <MenuItem
                      disabled={!html?.trim() || exportingZip}
                      onClick={() => void exportZip()}
                    >
                      {exportingZip ? "Exporting…" : "Export pack"}
                    </MenuItem>
                    <MenuItem disabled={!html?.trim()} onClick={() => popOutPlay()}>
                      Pop-out studio
                    </MenuItem>
                  </>
                ) : null}
                {game ? (
                  <>
                    <MenuItem pressed={aspectLock} onClick={() => setAspectLock((v) => !v)}>
                      Aspect lock
                    </MenuItem>
                    <MenuItem
                      disabled={!html?.trim()}
                      onClick={() => postGame({ type: "locus-game-unlock" })}
                    >
                      Unlock audio
                    </MenuItem>
                    <MenuItem
                      disabled={!html?.trim()}
                      onClick={() => postGame({ type: "locus-game-clear" })}
                    >
                      Clear save
                    </MenuItem>
                  </>
                ) : (
                  <>
                    <MenuItem
                      disabled={!html?.trim() || assetExportBusy}
                      onClick={() => startAssetExport("png")}
                    >
                      Export PNG
                    </MenuItem>
                    <MenuItem
                      disabled={!html?.trim() || assetExportBusy}
                      onClick={() => startAssetExport("glb")}
                    >
                      Export GLB
                    </MenuItem>
                    <MenuItem
                      disabled={!html?.trim() || assetExportBusy}
                      onClick={() => startAssetExport("stl")}
                    >
                      Export STL
                    </MenuItem>
                    <MenuItem
                      disabled={!html?.trim() || assetExportBusy}
                      onClick={() => startAssetExport("textures")}
                    >
                      Export textures
                    </MenuItem>
                  </>
                )}
              </>
            ) : null}
            {game || assets ? null : (
              <MenuItem onClick={() => dispatch({ type: "designSystems", open: true })}>
                Manage design systems
              </MenuItem>
            )}
            {game ? (
              <>
                <MenuSep />
                {GAME_GENERATE_CHIPS.map((chip) => (
                  <MenuItem
                    key={chip.id}
                    disabled={!html?.trim() || Boolean(generatingKind)}
                    onClick={() => void generateFromGame(chip.id)}
                  >
                    {generatingKind === chip.id
                      ? `Generating ${chip.title}…`
                      : `Generate ${chip.title}`}
                  </MenuItem>
                ))}
                <MenuSep />
                <MenuItem onClick={() => dispatch({ type: "gameStyles", open: true })}>
                  Manage game styles
                </MenuItem>
                <MenuItem
                  disabled={!html?.trim() && !session.title}
                  onClick={() => void saveStyleFromGame()}
                >
                  Save style from this game
                </MenuItem>
              </>
            ) : null}
            {assets ? (
              <>
                <MenuItem onClick={() => dispatch({ type: "assetStyles", open: true })}>
                  Manage asset styles
                </MenuItem>
                <MenuItem
                  disabled={!html?.trim() && !session.title}
                  onClick={() => void saveStyleFromStudio()}
                >
                  Save style from this studio
                </MenuItem>
              </>
            ) : null}
            <MenuSep />
            <div className="canvas-menu-field">
              <label htmlFor="canvas-scaffold">{game ? "Grow as" : "Promote as"}</label>
              <Select
                id="canvas-scaffold"
                className="promote-scaffold"
                compact
                ariaLabel="Promote scaffold"
                value={scaffold}
                options={
                  game
                    ? [
                        { value: "canvas-vite", label: "Canvas + Vite" },
                        { value: "three-vite", label: "Three.js + Vite" },
                        { value: "phaser", label: "Phaser + Vite" },
                        { value: "static", label: "Static HTML" },
                      ]
                    : assets
                      ? [
                          { value: "three-vite", label: "Three.js + Vite" },
                          { value: "canvas-vite", label: "Canvas + Vite" },
                          { value: "static", label: "Static HTML" },
                        ]
                      : [
                          { value: "vite-react", label: "Vite + React" },
                          { value: "next", label: "Next.js" },
                          { value: "astro", label: "Astro" },
                          { value: "static", label: "Static HTML" },
                        ]
                }
                onChange={(value) => setScaffold(value as CanvasScaffold)}
              />
            </div>
            <MenuItem disabled={promoting} onClick={() => void promote()}>
              {promoting
                ? game
                  ? "Growing…"
                  : "Promoting…"
                : game
                  ? "Grow this into a project"
                  : "Promote"}
            </MenuItem>
          </OverflowMenu>
          {canvasFs.isFullscreen ? null : (
            <button
              type="button"
              className="btn icon ghost"
              title="Collapse canvas"
              aria-label="Collapse canvas"
              onClick={() => dispatch({ type: "toggleVmPane" })}
            >
              <IconPanelRight />
            </button>
          )}
          {/* Last, so it stays under the pointer when Collapse hides on entering full screen. */}
          <WorkspaceFullscreenButton
            isFullscreen={canvasFs.isFullscreen}
            onToggle={canvasFs.toggle}
            label="Full screen canvas"
            testId="canvas-fullscreen"
          />
        </div>
      </div>
      {assets ? (
        <div className="asset-toolbar-row">
          {showStage3d ? (
            <>
              <AssetToolbarCluster label="Look" hint="Preview materials — does not change the mesh">
                <div className="control-cluster" role="group" aria-label="Look">
                  {ASSET_MATERIALS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`btn small ${material === id ? "on" : ""}`}
                      aria-pressed={material === id}
                      disabled={!html?.trim()}
                      title={formatAssetMaterialHint(id)}
                      onClick={() => {
                        setMaterial(id);
                        postGame({ type: "locus-asset-material", id });
                      }}
                    >
                      {formatAssetMaterialLabel(id)}
                    </button>
                  ))}
                </div>
              </AssetToolbarCluster>
              <AssetToolbarCluster label="Lights" hint="Stage lighting for judging form">
                <div className="control-cluster" role="group" aria-label="Lights">
                  {ASSET_LIGHTS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`btn small ${assetLights === id ? "on" : ""}`}
                      aria-pressed={assetLights === id}
                      disabled={!html?.trim()}
                      title={formatAssetLightsHint(id)}
                      onClick={() => {
                        setAssetLights(id);
                        postGame({ type: "locus-asset-lights", id });
                      }}
                    >
                      {formatAssetLightsLabel(id)}
                    </button>
                  ))}
                </div>
              </AssetToolbarCluster>
              <AssetToolbarCluster label="Backdrop" hint="Studio background behind the mesh">
                <div className="control-cluster" role="group" aria-label="Backdrop">
                  {ASSET_BACKGROUNDS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`btn small ${assetBackground === id ? "on" : ""}`}
                      aria-pressed={assetBackground === id}
                      disabled={!html?.trim()}
                      title={formatAssetBackgroundHint(id)}
                      onClick={() => {
                        setAssetBackground(id);
                        postGame({ type: "locus-asset-background", id });
                      }}
                    >
                      {formatAssetBackgroundLabel(id)}
                    </button>
                  ))}
                </div>
              </AssetToolbarCluster>
              {assetBuild.split ? (
                <AssetToolbarCluster
                  label="Isolate"
                  hint="Hide parts so you can inspect one mesh at a time"
                >
                  <div className="control-cluster" role="group" aria-label="Isolate">
                    {ASSET_ISOLATE_PARTS.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={`btn small ${isolatePart === id ? "on" : ""}`}
                        aria-pressed={isolatePart === id}
                        disabled={!html?.trim()}
                        title={formatAssetIsolateHint(id)}
                        onClick={() => {
                          setIsolatePart(id);
                          postGame({ type: "locus-asset-isolate", part: id });
                        }}
                      >
                        {formatAssetIsolateLabel(id)}
                      </button>
                    ))}
                  </div>
                </AssetToolbarCluster>
              ) : null}
            </>
          ) : null}
          <AssetToolbarCluster label="Iterate" hint="Ask the agent to refine the live mesh">
            <div className="control-cluster" role="group" aria-label="Iterate">
              {ASSET_ITERATE_CHIPS.filter((chip) => visibleIterate.includes(chip.id)).map(
                (chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    className={`btn small ghost ${iterating === chip.id || pendingIterate.current === chip.id ? "on" : ""}`}
                    disabled={!html?.trim()}
                    title={chip.blurb}
                    onClick={() => void sendIterate(chip.id)}
                  >
                    {iterating === chip.id ? `${chip.title}…` : chip.title}
                  </button>
                ),
              )}
            </div>
          </AssetToolbarCluster>
          {visibleClips.length ? (
            <AssetToolbarCluster
              label="Timeline"
              hint="Play and scrub animation clips on the rig"
              wide
            >
              <div className="asset-clip-bar" role="group" aria-label="Timeline">
                <Select
                  className="game-kit-select"
                  compact
                  ariaLabel="Clip"
                  disabled={!html?.trim()}
                  value={visibleClips.includes(clip) ? clip : (visibleClips[0] ?? "idle")}
                  options={visibleClips.map((id) => ({
                    value: id,
                    label: formatAssetClipLabel(id),
                  }))}
                  onChange={(next) => {
                    setClip(next as (typeof ASSET_CLIPS)[number]);
                    setAssetPaused(false);
                    postGame({ type: "locus-asset-play", clip: next });
                  }}
                />
                <button
                  type="button"
                  className="btn small"
                  disabled={!html?.trim()}
                  title="Play the selected clip"
                  onClick={() => {
                    setAssetPaused(false);
                    postGame({ type: "locus-asset-play", clip });
                  }}
                >
                  Play
                </button>
                <button
                  type="button"
                  className={`btn small ${assetPaused ? "on" : ""}`}
                  disabled={!html?.trim()}
                  title="Pause the clip"
                  onClick={() => {
                    const next = !assetPaused;
                    setAssetPaused(next);
                    postGame({
                      type: next ? "locus-asset-pause" : "locus-asset-play",
                      clip,
                    });
                  }}
                >
                  Pause
                </button>
                <div className="control-cluster" role="group" aria-label="Clip speed">
                  {ASSET_CLIP_SPEEDS.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      className={`btn small ${clipSpeed === rate ? "on" : ""}`}
                      aria-pressed={clipSpeed === rate}
                      disabled={!html?.trim()}
                      title={formatAssetClipSpeedHint(rate)}
                      onClick={() => {
                        setClipSpeed(rate);
                        postGame({ type: "locus-asset-speed", rate });
                      }}
                    >
                      {formatAssetClipSpeedLabel(rate)}
                    </button>
                  ))}
                </div>
                <label className="asset-clip-scrub">
                  Scrub
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(clipT * 100)}
                    disabled={!html?.trim()}
                    aria-label="Clip scrub"
                    title="Scrub the clip"
                    onChange={(event) => {
                      const next = Number(event.target.value) / 100;
                      setClipT(next);
                      setAssetPaused(true);
                      postGame({ type: "locus-asset-scrub", t: next });
                    }}
                  />
                </label>
              </div>
            </AssetToolbarCluster>
          ) : null}
        </div>
      ) : null}
      {agent || repo || pull ? (
        <div className="bound-work">
          <span>Bound</span>
          {agent ? (
            <button type="button" onClick={() => dispatch({ type: "select", id: agent.id })}>
              Agent · {agent.title}
            </button>
          ) : null}
          {repo ? (
            <button type="button" onClick={() => dispatch({ type: "selectRepo", id: repo.id })}>
              Repo · {repo.name}
            </button>
          ) : null}
          {pull && repo ? (
            <button
              type="button"
              onClick={() => {
                dispatch({ type: "selectRepo", id: repo.id });
                dispatch({ type: "selectPull", number: pull.number });
              }}
            >
              PR · #{pull.number} {pull.title}
            </button>
          ) : null}
          {agent?.preview?.port ? (
            <button
              type="button"
              disabled={matching || turning}
              onClick={() => {
                const port = agent.preview!.port;
                const path = agent.preview?.path ?? "/";
                const url = api.previewHttpUrl(agent.id, port, path);
                const id = session.id;
                setMatching(true);
                setCanvasError(null);
                void (async () => {
                  let attachments:
                    Array<{ name: string; mime?: string; contentBase64: string }> | undefined;
                  try {
                    const shot = await api.execTool(agent.id, "screenshot");
                    if (shot.screenshotBase64) {
                      attachments = [
                        {
                          name: "preview.png",
                          mime: "image/png",
                          contentBase64: shot.screenshotBase64,
                        },
                      ];
                    }
                  } catch {
                    /* URL is enough */
                  }
                  if (selectedIdRef.current !== id) return;
                  const prompt = [
                    "Match the running product.",
                    `Live preview (proxied): ${url}`,
                    "Restyle /workspace/index.html to look like that product.",
                    "Keep existing kit tokens (:root vars).",
                    `If ${DESIGN_REPO_CONTEXT_PATH} notes exist, read them.`,
                    "Do not invent a new product — copy layout, type, and color from the preview or screenshot.",
                  ].join(" ");
                  await api.chat(id, prompt, attachments ? { attachments } : undefined);
                })()
                  .catch((err) => {
                    if (selectedIdRef.current !== id) return;
                    setCanvasError(actionError(err, "Could not match preview"));
                  })
                  .finally(() => {
                    if (selectedIdRef.current === id) setMatching(false);
                  });
              }}
            >
              {matching ? "Matching…" : "Match preview"}
            </button>
          ) : null}
        </div>
      ) : null}
      {assets && buildOpen ? (
        <div className="design-tune asset-build-tune" role="group" aria-label="Build settings">
          <AssetBuildPicker
            value={assetBuild}
            onChange={patchBuild}
            mesh={assetShowsStage3d(assetSubject)}
          />
          <button
            type="button"
            className={`btn small${buildDirty ? " primary" : ""}`}
            disabled={iterating !== null}
            onClick={() => void applyBuild()}
          >
            {iterating === "build" ? "Generating…" : "Generate"}
          </button>
        </div>
      ) : null}
      {tuneOpen ? (
        <div
          className="design-tune"
          role="group"
          aria-label={assets ? "Pose knobs" : game ? "Feel knobs" : "Canvas knobs"}
        >
          {game || assets ? null : (
            <label>
              Primary
              <input
                type="color"
                aria-label="Primary color"
                value={palette.primary}
                onChange={(event) => {
                  const next = { ...palette, primary: event.target.value };
                  setPaletteOff(false);
                  const id = session.id;
                  const epoch = paletteEpoch.current;
                  canvasHistory.mark("palette");
                  pendingPalette.current += 1;
                  setPalette(next);
                  void api
                    .patchSession(id, { palette: next })
                    .then((updated) => {
                      if (paletteEpoch.current !== epoch) return;
                      dispatch({ type: "session", session: updated });
                    })
                    .catch((err) => {
                      if (paletteEpoch.current !== epoch) return;
                      setCanvasError(actionError(err, "Could not update palette"));
                    })
                    .finally(() => {
                      if (paletteEpoch.current === epoch) {
                        pendingPalette.current = Math.max(0, pendingPalette.current - 1);
                      }
                    });
                }}
              />
            </label>
          )}
          {assets ? (
            <div className="control-cluster" role="group" aria-label="Pose presets">
              {visiblePosePresets.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="btn small ghost"
                  onClick={() =>
                    patchTune(
                      tuneFromPose(ASSET_POSE_PRESETS[id], {
                        ...session.designTune,
                        radiusPx,
                        spacePx,
                        fontPx,
                      }),
                    )
                  }
                >
                  {formatAssetClipLabel(id)}
                </button>
              ))}
            </div>
          ) : game && shownFeel.length ? (
            <div className="control-cluster" role="group" aria-label="Feel presets">
              {(Object.keys(GAME_FEEL_PRESETS) as Array<keyof typeof GAME_FEEL_PRESETS>).map(
                (id) => (
                  <button
                    key={id}
                    type="button"
                    className="btn small ghost"
                    onClick={() =>
                      patchTune(
                        tuneFromFeel(GAME_FEEL_PRESETS[id], {
                          ...session.designTune,
                          radiusPx,
                          spacePx,
                          fontPx,
                          seed: session.designTune?.seed,
                        }),
                      )
                    }
                  >
                    {id}
                  </button>
                ),
              )}
            </div>
          ) : null}
          {assets ? (
            poseRanges.map((row) => {
              const value = pose[row.key];
              return (
                <label key={row.key}>
                  {row.key} {value}
                  <input
                    type="range"
                    min={row.min}
                    max={row.max}
                    value={value}
                    aria-label={row.key}
                    onChange={(event) => {
                      const n = Number(event.target.value);
                      patchTune(
                        tuneFromPose(
                          { ...pose, [row.key]: n },
                          {
                            ...session.designTune,
                            radiusPx,
                            spacePx,
                            fontPx,
                          },
                        ),
                      );
                    }}
                  />
                </label>
              );
            })
          ) : game ? (
            <GameFeelSliders
              feel={feel}
              seed={seed}
              shown={shownFeel}
              hidden={hiddenFeel}
              sending={iterating}
              onTune={(patch) =>
                patchTune({ ...session.designTune, radiusPx, spacePx, fontPx, ...patch })
              }
              onWire={(keys) => void wireFeel(keys)}
            />
          ) : (
            <>
              <label>
                Space {spacePx}px
                <input
                  type="range"
                  min={spaceRange.min}
                  max={spaceRange.max}
                  value={spacePx}
                  aria-label="Space"
                  onChange={(event) =>
                    patchTune({
                      ...session.designTune,
                      radiusPx,
                      spacePx: Number(event.target.value),
                      fontPx,
                    })
                  }
                />
              </label>
              <label>
                Radius {radiusPx}px
                <input
                  type="range"
                  min={radiusRange.min}
                  max={radiusRange.max}
                  value={radiusPx}
                  aria-label="Radius"
                  onChange={(event) =>
                    patchTune({
                      ...session.designTune,
                      radiusPx: Number(event.target.value),
                      spacePx,
                      fontPx,
                    })
                  }
                />
              </label>
              <label>
                Type {fontPx}px
                <input
                  type="range"
                  min={typeRange.min}
                  max={typeRange.max}
                  value={fontPx}
                  aria-label="Type size"
                  onChange={(event) =>
                    patchTune({
                      ...session.designTune,
                      radiusPx,
                      spacePx,
                      fontPx: Number(event.target.value),
                    })
                  }
                />
              </label>
            </>
          )}
        </div>
      ) : null}
      {game && controlsOpen && html?.trim() ? (
        <div className="game-controls" role="note">
          {controlsLegend}
          {lastKeys.length ? ` · keys ${lastKeys.map(tapeEventCode).join(" ")}` : ""}
          {liveStats?.score != null || lastRun?.score != null
            ? ` · sc ${liveStats?.score ?? lastRun?.score}`
            : ""}
          {liveStats?.deaths != null || lastRun?.deaths != null
            ? ` · d ${liveStats?.deaths ?? lastRun?.deaths}`
            : ""}
          {playMode
            ? paused
              ? source.support?.stepBack
                ? " · Play mode · comma and period step one frame"
                : " · Play mode · period steps one frame"
              : " · Play mode (Esc exits)"
            : " · R reset · P pause · D debug · M mute"}
        </div>
      ) : null}
      {game && playLink.link ? (
        <GamePlayLinkPanel
          link={playLink.link}
          publicUrl={playLink.publicUrl}
          publicError={playLink.publicError}
          copied={playLink.copied}
          busy={playLink.busy}
          working={working}
          onCopy={() => void playLink.copy()}
          onUpdate={() => void playLink.update()}
          onTurnOff={() => void playLink.turnOff()}
          onPublic={(on) => void playLink.setPublic(on)}
          onClose={playLink.close}
        />
      ) : null}
      {game && studioFile.error ? (
        <GameStudioErrorBar error={studioFile.error} onRetry={studioFile.retry} />
      ) : null}
      {game && !working && errorKey && errorKey !== hiddenErrors && !fixRun ? (
        <GameErrorBar
          errors={gameErrors}
          onFix={() => void openFix()}
          onDismiss={() => setHiddenErrors(errorKey)}
        />
      ) : null}
      {game && fixRun ? (
        <GameFixForm
          key={fixRun.feedbackId}
          run={fixRun.run}
          note={fixRun.note}
          sending={iterating === "run"}
          onSend={(note) => void sendFix(note)}
          onCancel={closeFix}
        />
      ) : null}
      {updateReady ? <GameUpdateBar onLoad={loadUpdate} /> : null}
      {change ? (
        <GameChangeBar
          change={change}
          comparing={compareGame}
          reverting={reverting}
          onCompare={() => {
            if (playMode) enterPlay(false);
            setCompareGame((v) => !v || playMode);
          }}
          onRevert={() => void revertGame()}
          onKeep={() => {
            setCompareGame(false);
            source.dismiss();
          }}
        />
      ) : null}
      {game && feedbackOpen ? (
        <GameFeedbackPanel
          notes={feedback.notes}
          build={feedback.build}
          error={feedback.error}
          onReplay={(note) => replayRun(note.tape ?? [], note.seed ?? 0)}
          onFix={(note) =>
            setFixRun({
              run: {
                seed: note.seed ?? 0,
                tape: note.tape ?? [],
                stats: { score: note.score, deaths: note.deaths, time: note.time },
                errors: note.errors ?? [],
              },
              note: note.note,
              resume: false,
              feedbackId: note.id,
            })
          }
          onDone={(note, done) => void feedback.mark(note.id, done)}
          onClose={() => setFeedbackOpen(false)}
        />
      ) : null}
      {game && studioOpen && studio && !comparing ? (
        <GameStudioPanel
          session={session}
          html={previewHtml}
          files={source.files}
          support={source.support}
          seed={seed}
          tape={lastTape}
          stats={liveStats}
          studio={studio}
          onStudio={studioFile.save}
          postGame={postGame}
          onReplay={replayRun}
          onFixMoment={(pin) =>
            setFixRun({
              run: { seed: pin.seed, tape: pin.tape, stats: pin, errors: [] },
              note: pin.note,
              resume: false,
            })
          }
          onStart={startAt}
          onContentSaved={source.refresh}
          onPinBuild={pinBuild}
          onPlayBuild={activateVariant}
          onPlaySeed={(next) => {
            patchTune({ ...session.designTune, seed: next });
            postGame({ type: "locus-game-seed", seed: next });
          }}
          onSplit={splitLive}
          onRenameBuild={(id, name) =>
            changeBuild(
              () => api.renameDesignVariant(session.id, id, name),
              "Could not rename the build",
            )
          }
          onDeleteBuild={(id) =>
            changeBuild(() => api.deleteDesignVariant(session.id, id), "Could not delete the build")
          }
          playtest={playtest.release}
          playtesting={playtest.running}
          onPlaytest={() => void playtest.run()}
          sending={iterating !== null}
          onFixRelease={(row) => void fixRelease(row)}
        />
      ) : null}
      {game && playtest.report ? (
        <GamePlaytestSummary
          report={playtest.report}
          fixing={iterating !== null}
          onFix={() => void fixFromPlaytest()}
          onDismiss={playtest.dismiss}
        />
      ) : null}
      {game && release && !studioOpen ? (
        <GameReleaseList
          checks={gameReleaseChecklist({
            html: source.files ? Object.values(source.files).join("\n") : previewHtml,
            gdd: release.gdd,
            playtest: playtest.release,
          })}
          sending={iterating !== null}
          playtesting={playtest.running}
          onPlaytest={() => void playtest.run()}
          onFix={(row) => void fixRelease(row)}
          onDismiss={() => setRelease(null)}
        />
      ) : null}
      {canvasError ? (
        <div className="design-canvas-error" role="alert">
          <span>{canvasError}</span>
          <button type="button" className="btn ghost small" onClick={() => setCanvasError(null)}>
            Dismiss
          </button>
        </div>
      ) : null}
      <div className="design-workbench">
        <div
          className={`design-stage ${commenting ? "commenting" : ""} ${editing ? "editing" : ""} ${inspecting ? "inspecting" : ""} ${mobile ? "is-phone" : ""}${viewport === "landscape" ? " is-landscape" : ""}${game && aspectLock ? " is-aspect-lock" : ""}${playMode ? " is-play" : ""}${working ? " is-working" : ""}${assets ? " is-asset" : ""}${dropHint ? " is-asset-drop" : ""}${!game && !assets && (viewport === "phone" || viewport === "tablet") ? " has-device-frame" : ""}`}
          aria-busy={swapping || working}
          onWheel={
            assets && html?.trim()
              ? (event) => {
                  event.preventDefault();
                  applyAssetZoom(stepAssetZoom(assetZoom, event.deltaY < 0 ? "in" : "out"));
                }
              : undefined
          }
          onDragOver={
            assets
              ? (event) => {
                  if (event.dataTransfer?.types?.includes("Files")) {
                    event.preventDefault();
                    setDropHint(true);
                  }
                }
              : undefined
          }
          onDragLeave={assets ? () => setDropHint(false) : undefined}
          onDrop={
            assets
              ? (event) => {
                  const incoming = filesFromDataTransfer(event.dataTransfer);
                  setDropHint(false);
                  if (!incoming.length) return;
                  event.preventDefault();
                  void dropAssetPhotos(incoming);
                }
              : undefined
          }
        >
          {swapping ? (
            <div
              className="design-swap-overlay"
              data-testid="design-swap-overlay"
              role="status"
              aria-live="polite"
            >
              <div className="design-swap-spinner" aria-hidden />
              <p>Loading canvas…</p>
            </div>
          ) : null}
          {!swapping && working && (srcDoc || building) ? (
            <div
              className="design-working-chip"
              data-testid="design-working"
              role="status"
              aria-live="polite"
            >
              <span className="working-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span>
                {assets
                  ? assetWorkingChip({
                      html: previewHtml,
                      stats: studioStats,
                      working: true,
                      guestComingUp,
                      building,
                    }) || "Generating…"
                  : building
                    ? "Building image…"
                    : guestComingUp
                      ? "Starting container…"
                      : previewHtml?.trim()
                        ? "Updating canvas…"
                        : "Agent is working…"}
              </span>
            </div>
          ) : null}
          {srcDoc ? (
            <>
              {playMode ? (
                <button type="button" className="game-play-exit" onClick={() => enterPlay(false)}>
                  Exit play · Esc
                </button>
              ) : null}
              {presenting ? (
                <PresentBar
                  variants={session.designVariants ?? []}
                  activeId={session.activeVariantId}
                  onStep={stepPresentVariant}
                  onExit={() => enterPresent(false)}
                />
              ) : null}
              {assets ? (
                <>
                  <div className="asset-stats-card" role="status" aria-label="Mesh stats">
                    <div>
                      Topology{" "}
                      <strong>
                        {studioStats?.topology === "quad"
                          ? "Quad"
                          : studioStats?.topology === "triangle"
                            ? "Triangle"
                            : assetBuild.topology === "high-detail"
                              ? "High detail"
                              : "Smart"}
                      </strong>
                    </div>
                    <div>
                      Faces{" "}
                      <strong className={facesOverBudget ? "is-bad" : ""}>
                        {faceCount != null ? faceCount.toLocaleString() : "—"}
                      </strong>
                      <span className={`asset-stats-budget${facesOverBudget ? " is-over" : ""}`}>
                        {" "}
                        / {assetPolyBudgetFaces(assetBuild.polyBudget).toLocaleString()}
                      </span>
                    </div>
                    <div>
                      Health{" "}
                      <strong
                        className={meshError || watertight === false ? "is-bad" : ""}
                        title={meshError || mesh?.note || "Measured from the last exported GLB"}
                      >
                        {meshError ? "Export broken" : formatMeshHealth(mesh)}
                      </strong>
                    </div>
                    <div>
                      Vertices{" "}
                      <strong>
                        {(mesh?.verts ?? studioStats?.verts)?.toLocaleString() ?? "—"}
                      </strong>
                    </div>
                    <div>
                      Printability{" "}
                      <strong
                        className={
                          watertight === true
                            ? "is-ok"
                            : watertight === false
                              ? assetBuild.printable
                                ? "is-bad"
                                : ""
                              : assetBuild.printable
                                ? "is-target"
                                : ""
                        }
                      >
                        {watertight === true
                          ? "Watertight"
                          : watertight === false
                            ? "Not watertight"
                            : assetBuild.printable
                              ? "Target"
                              : "Off"}
                      </strong>
                    </div>
                    <div className="asset-stats-units" role="group" aria-label="Units">
                      Scale{" "}
                      <strong>
                        {studioStats?.scale != null
                          ? `${studioStats.scale}${formatAssetUnitsLabel(assetUnits)}`
                          : formatAssetUnitsLabel(assetUnits)}
                      </strong>
                      {ASSET_UNITS.map((id) => (
                        <button
                          key={id}
                          type="button"
                          className={`btn small ${assetUnits === id ? "on" : ""}`}
                          aria-pressed={assetUnits === id}
                          title={`Display scale in ${formatAssetUnitsLabel(id)}`}
                          onClick={() => {
                            setAssetUnits(id);
                            postGame({ type: "locus-asset-units", units: id });
                          }}
                        >
                          {formatAssetUnitsLabel(id)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="asset-stage-rail">
                    <span className="asset-cluster-label">Source</span>
                    <AssetDropWell
                      compact
                      files={viewSlots}
                      previews={sourcePreviews}
                      onChange={setViewSlots}
                      onDropFiles={(incoming, slot) => void dropAssetPhotos(incoming, slot)}
                    />
                    <button
                      type="button"
                      className={`btn small ghost ${onionOn ? "on" : ""}`}
                      aria-pressed={onionOn}
                      disabled={!sourcePreviews.front && !viewSlots.front}
                      title="Overlay the source photo on the mesh"
                      onClick={() => setOnionOn((v) => !v)}
                    >
                      Onion
                    </button>
                    {onionOn ? (
                      <label className="asset-onion-opacity">
                        Overlay
                        <input
                          type="range"
                          min={10}
                          max={80}
                          value={Math.round(onionOpacity * 100)}
                          aria-label="Onion-skin opacity"
                          title="Onion-skin opacity"
                          onChange={(event) => setOnionOpacity(Number(event.target.value) / 100)}
                        />
                      </label>
                    ) : null}
                  </div>
                  {onionOn && sourcePreviews.front ? (
                    <img
                      className="asset-onion"
                      alt=""
                      src={sourcePreviews.front}
                      style={{ opacity: onionOpacity }}
                    />
                  ) : null}
                  {dropHint ? (
                    <div className="asset-drop-hint" role="status">
                      Drop a photo to retarget albedo or add a side view
                    </div>
                  ) : null}
                </>
              ) : null}
              {assets && compareOn && compareHtml ? (
                <div className="asset-stage-split is-compare">
                  <iframe
                    className="asset-compare-frame"
                    title="Previous generate"
                    sandbox="allow-same-origin"
                    srcDoc={compareHtml}
                  />
                  <CanvasPreview
                    srcDoc={srcDoc}
                    httpSrc={httpSrc}
                    httpIsolated={httpIsolated}
                    paintReady={isCanvasPaintReady(previewHtml ?? "")}
                    pageKey={canvasId ?? ""}
                    viewport={viewport}
                    width={width}
                    height={frameHeight}
                    phoneId={mobile ? phone.id : undefined}
                    pageBg={paletteOff ? undefined : palette.bg}
                    frameRef={frame}
                    onReady={onCanvasReady}
                    readyNonce={paintEpoch}
                  />
                </div>
              ) : showAllViews ? (
                <AllViewportsView
                  srcDoc={srcDoc}
                  httpSrc={httpSrc}
                  httpIsolated={httpIsolated}
                  paintReady={isCanvasPaintReady(previewHtml ?? "")}
                  pageKey={canvasId ?? ""}
                  pageBg={paletteOff ? undefined : palette.bg}
                  frameRef={frame}
                  onReady={onCanvasReady}
                  readyNonce={paintEpoch}
                  syncScroll={syncScroll}
                />
              ) : compareDoc && webDesign ? (
                <DesignCompareView
                  mode={compareMode}
                  label={compareDoc.label}
                  srcDoc={compareDoc.srcDoc}
                  pageBg={paletteOff ? undefined : palette.bg}
                  onMode={setCompareMode}
                  onClose={() => setCompare(null)}
                >
                  {mainPreview}
                </DesignCompareView>
              ) : versions ? (
                <GameCompareView
                  before={versions.before}
                  after={versions.after}
                  labels={
                    change?.reverted
                      ? { before: "Agent's version", after: "Earlier (now)" }
                      : { before: "Before", after: "After" }
                  }
                  run={playerRun ?? undefined}
                  onClose={() => setCompareGame(false)}
                />
              ) : (
                mainPreview
              )}
              {multiPicks.length ? (
                <div className="design-multi-bar" role="toolbar" aria-label="Selection">
                  <span>
                    <strong>{multiPicks.length}</strong> selected
                  </span>
                  <button
                    type="button"
                    className="btn small"
                    disabled={panelBusy}
                    onClick={commentOnSelection}
                  >
                    Comment on {multiPicks.length === 1 ? "it" : `all ${multiPicks.length}`}
                  </button>
                  <button type="button" className="btn small ghost" onClick={clearSelection}>
                    Clear
                  </button>
                </div>
              ) : null}
              {mobile ? (
                <div className="design-frame-caption">{formatPhoneDeviceCaption(phone)}</div>
              ) : (
                <div className="canvas-foot">
                  <span>
                    {previewHtml?.trim() ? "index.html" : "waiting"} •{" "}
                    {showAllViews
                      ? "1280 · 768 · 390"
                      : `${frameWidth} × ${frameHeight ?? (zoomed ? Math.round(zoomedHeight) : 900)}`}
                    {zoomed && !showAllViews ? ` • ${Math.round(zoomScale * 100)}%` : ""}
                  </span>
                  <span>{session.dockerImage ?? "locus/agent:0.1"} /workspace</span>
                </div>
              )}
            </>
          ) : (
            <div
              className={`design-empty${building ? " has-progress" : ""}${working && !building ? " is-working" : ""}`}
            >
              {building && imageProgress ? (
                <>
                  <ImageBuildCard progress={imageProgress} title={imageBuildStartNote()} />
                  <p>
                    First start builds the agent image. This can take several minutes — the card
                    tracks docker build steps.
                  </p>
                </>
              ) : working ? (
                <div
                  className="design-empty-wait"
                  data-testid="design-working"
                  role="status"
                  aria-live="polite"
                >
                  <div className="design-swap-spinner" aria-hidden />
                  <span className="working-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <strong>
                    {assets
                      ? assetWorkingChip({
                          html: previewHtml,
                          stats: studioStats,
                          working: true,
                          guestComingUp,
                          building,
                        }) || (guestComingUp ? "Starting the container" : "Tracing silhouette…")
                      : guestComingUp
                        ? "Starting the container"
                        : "Agent is working"}
                  </strong>
                  {assets ? (
                    <ol className="asset-pipeline" aria-label="Generate pipeline">
                      {(["silhouette", "hull", "texture", "rig"] as const).map((stage) => (
                        <li
                          key={stage}
                          className={
                            inferAssetPipeline(previewHtml, studioStats) === stage
                              ? "is-current"
                              : ""
                          }
                        >
                          {stage === "silhouette"
                            ? "Silhouette"
                            : stage === "hull"
                              ? "Hull"
                              : stage === "texture"
                                ? "Texture"
                                : "Rig"}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>
                      {guestComingUp
                        ? "The canvas fills when the agent writes /workspace/index.html."
                        : "The agent is working. The canvas fills when it writes /workspace/index.html."}
                    </p>
                  )}
                </div>
              ) : (
                <p>
                  {assets
                    ? "Drop a photo on the stage or describe a subject in chat. The canvas renders /workspace/index.html."
                    : game
                      ? "Describe a playable loop in chat. The canvas renders /workspace/index.html."
                      : "Describe a prototype in chat. The canvas renders /workspace/index.html."}
                </p>
              )}
            </div>
          )}
        </div>
        {sidePanelOpen ? (
          <aside className="design-side-panel" aria-label="Canvas panels">
            <button
              type="button"
              className="btn small ghost design-side-close"
              aria-label="Close panel"
              title="Close panel"
              onClick={() => {
                setPanel(null);
                setInspecting(false);
              }}
            >
              ✕
            </button>
            {inspecting ? (
              <DesignInspector
                pick={inspectPick}
                pins={openDesignPins(session.designPins)}
                busy={panelBusy || turning}
                onSelectPin={(pin) => {
                  focusSelector(pin.selector);
                  dispatch({
                    type: "compose",
                    text: `On ${pin.selector}${pin.text ? ` (${pin.text})` : ""}: `,
                  });
                }}
                onPreviewStyles={(selector, styles) =>
                  Object.keys(styles).length
                    ? postCanvasTool(frame.current, { type: "locus-tools-style", selector, styles })
                    : postCanvasTool(frame.current, { type: "locus-tools-style-reset" })
                }
                onApplyStyles={applyStyles}
                onAskAgent={(selector, styles) => {
                  postCanvasTool(frame.current, { type: "locus-tools-style-reset" });
                  dispatch({ type: "compose", text: formatStyleChangePrompt(selector, styles) });
                }}
              />
            ) : null}
            {panel === "history" ? (
              <DesignHistoryPanel
                history={canvasHistory.history}
                busy={swapping || turning}
                compareAt={compare?.kind === "history" ? compare.at : null}
                onRestore={(at) => void restoreHistory(at)}
                onCompare={(at) => setCompare(at == null ? null : { kind: "history", at })}
              />
            ) : panel === "checks" ? (
              <DesignChecksPanel
                issues={auditIssues}
                running={auditRunning}
                viewportLabel={
                  allViews
                    ? "Desktop"
                    : (VIEWPORTS.find((row) => row.id === viewport)?.label ?? "Desktop")
                }
                minTarget={auditMinTarget}
                onRun={() => void runAudit()}
                onFocus={(issue) => focusSelector(issue.selector)}
                onAskAgent={askAgentToFixChecks}
              />
            ) : panel === "tokens" ? (
              <DesignTokensPanel
                html={previewHtml}
                palette={palette}
                tune={{ spacePx, radiusPx, fontPx }}
                busy={panelBusy || turning}
                onPaletteRole={(role, hex) => {
                  setPaletteOff(false);
                  changePalette({ ...palette, [role]: hex });
                }}
                onTune={(next) =>
                  patchTune({
                    ...session.designTune,
                    spacePx: next.spacePx ?? spacePx,
                    radiusPx: next.radiusPx ?? radiusPx,
                    fontPx: next.fontPx ?? fontPx,
                  })
                }
                onPreviewToken={(name, value) =>
                  postCanvasTool(frame.current, { type: "locus-tools-token-preview", name, value })
                }
                onApplyToken={applyToken}
                onSaveSystem={(name) => saveTokensAsSystem(name, { spacePx, radiusPx, fontPx })}
              />
            ) : panel === "comments" ? (
              <DesignCommentsPanel
                pins={session.designPins ?? []}
                busy={panelBusy}
                onFocus={(pin) => focusSelector(pin.selector)}
                onReply={(pin) => {
                  focusSelector(pin.selector);
                  dispatch({
                    type: "compose",
                    text: `On ${pin.selector}${pin.text ? ` (${pin.text})` : ""}: `,
                  });
                }}
                onStatus={(pin, status) =>
                  void sessionAction(
                    (id) => api.setDesignPinStatus(id, pin.id!, status),
                    "Could not update that comment",
                  )
                }
                onDelete={(pin) =>
                  void sessionAction(
                    (id) => api.deleteDesignPin(id, pin.id!),
                    "Could not delete that comment",
                  )
                }
                onClearResolved={() =>
                  void sessionAction(
                    (id) => api.deleteDesignPin(id, "resolved"),
                    "Could not clear resolved comments",
                  )
                }
              />
            ) : null}
          </aside>
        ) : null}
      </div>
      {game || assets ? null : (
        <DesignVariantsStrip
          session={session}
          html={previewHtml}
          systems={state.designSystems}
          swapping={swapping}
          onActivate={(id) => void activateVariant(id)}
        />
      )}
      {assets ? (
        <AssetRecents
          session={session}
          html={previewHtml}
          systems={state.designSystems}
          swapping={swapping}
          exploring={exploring}
          turning={turning}
          canUndo={canUndo}
          compareOn={compareOn}
          onLive={() => void restoreLive()}
          onActivate={(id) => void activateVariant(id)}
          onSave={() => {
            if (!sessionId) return;
            void api
              .createDesignVariant(sessionId, variantName.trim() || undefined, {
                keepActive: true,
              })
              .then((updated) => dispatch({ type: "session", session: updated }))
              .catch(() => undefined);
          }}
          onExplore={() => void explore()}
          onUndo={() => void undoLastPass()}
          onCompare={() => void toggleCompare()}
        />
      ) : null}
      {assetExport ? (
        <AssetExportModal
          progress={assetExport}
          onClose={closeAssetExport}
          onExport={confirmAssetExport}
        />
      ) : null}
    </aside>
  );
}
