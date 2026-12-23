import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useContext,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { noteRailSignal } from "@/lib/railSuggest";
import {
  formatFileComment,
  hasConflictMarkers,
  matchGitDest,
  offsetsToLines,
  resolveConflictMarkers,
  workspaceRelFromToolPath,
} from "@locus/shared";
import { createPortal } from "react-dom";
import {
  api,
  type WorkspaceDiagnostic,
  type WorkspaceDebugState,
  type WorkspaceEntry,
  type WorkspaceFileChange,
  type WorkspaceGitStatus,
  type WorkspaceHighlight,
  type WorkspaceIndexStatus,
  type WorkspaceLocation,
  type WorkspaceMissingServer,
  type WorkspaceOutlineItem,
  type WorkspaceSignatureHelp,
} from "@/lib/api";
import { askAlert, askConfirm, askPrompt } from "@/lib/dialog";
import { showUndoNotice } from "@/lib/notice";
import { BusyButton } from "@/components/layout/Skeleton";
import { Tooltip } from "@/components/layout/Tooltip";
import { WorkspaceEditorTabs } from "./WorkspaceEditorTabs";
import { matchModKey } from "@/lib/shortcuts";
import { useDialogFocus } from "@/lib/useDialogFocus";
import { HttpError, isUnreachableError, UNREACHABLE_ERROR } from "@/lib/net";
import { loadEditorDrafts, saveEditorDrafts, type EditorDraft } from "@/lib/editorDrafts";
import { loadEditorOpenFiles, saveEditorOpenFiles } from "@/lib/editorOpenFiles";
import {
  forgetWorkspaceFiles,
  loadWorkspaceFile,
  peekWorkspaceFile,
  rememberWorkspaceFile,
  type WorkspaceFilePayload,
} from "@/lib/workspaceFileCache";
import {
  activateInGroup,
  clampEditorSplit,
  closeInGroup,
  closeOthersInFocused,
  closeSavedInFocused,
  EDITOR_SPLIT_DEFAULT,
  EDITOR_SPLIT_MAX,
  EDITOR_SPLIT_MIN,
  editorSplitColumns,
  joinEditor,
  openInFocused,
  otherPath,
  remapSplitPath,
  splitEditor,
  type EditorSplit,
} from "@/lib/editorSplit";
import { loadExplorerExpanded, saveExplorerExpanded } from "@/lib/explorerExpanded";
import { requestWorkspaceTerminalRun } from "./WorkspaceTerminal";
import {
  fixedContainingOrigin,
  MenuItem,
  MenuSep,
  OverflowMenu,
  placePointerMenu,
} from "@/components/layout/OverflowMenu";
import { highlightSource, languageFromPath } from "@/lib/highlight";
import { EditorInlineAi, EditorInlineProposal, type InlineAiMode } from "./EditorInlineAi";
import {
  detectIndent,
  FIND_MAX_MATCHES,
  findMatches,
  offsetAtLineCol,
  offsetToLineCol,
  replaceEvery,
  replacementFor,
  suggestedChildPath,
  type FindOptions,
} from "@/lib/editorEdit";
import type { EditorBlock, EditorMark } from "@/lib/editorExtensions";
import {
  agentChangeStops,
  nextAgentChange,
  noteAgentEdit,
  type AgentEdits,
} from "@/lib/editorAgentEdits";
import { remapPathKeys, remapWorkspacePath } from "@/lib/editorHistory";
import {
  applyCompletion,
  completeAt,
  fromRemoteCompletion,
  harvestWords,
  mergeCompletions,
  shouldAutoComplete,
  type CompletionItem,
} from "@/lib/editorComplete";
import {
  detectProjectKind,
  languageForFile,
  runHintForProject,
  testCommandForDiagnostic,
} from "@/lib/projectKind";
import {
  buildWorkspaceTree,
  countWorkspaceTreeNodes,
  dirsNeedingWorkspaceListing,
  filterWorkspaceTree,
  flattenVisibleWorkspaceRows,
  languageLabel,
  rollupChangeStats,
  sameWorkspaceChanges,
  sameWorkspaceEntries,
  withExpandedWorkspaceListings,
  workspaceEntriesForMode,
  WORKSPACE_FILTER_MAX_NODES,
  type WorkspaceFlatRow,
  type WorkspaceTreeNode,
} from "@/lib/workspaceTree";
import { listWindowRange, shouldUpdateListWindow, type ListWindow } from "@/lib/listWindow";
import {
  changeHunkCount,
  collapseLineDiff,
  isWorkspaceBinaryPreviewPath,
  isWorkspaceHtmlPath,
  isWorkspaceImagePath,
  isWorkspaceMarkdownPath,
  isWorkspaceSvgPath,
  lineChangeMarksFromText,
  lineDiff,
  revertNthChangeHunk,
  sumWorkspaceChanges,
  type DockerContainer,
  type LineDiffRow,
} from "@locus/shared";
import {
  IconChevron,
  IconClose,
  IconFolder,
  IconMore,
  IconPlus,
  IconRefresh,
} from "@/components/layout/Icons";
import { SearchField } from "@/components/layout/SearchField";
import {
  requestWorkspaceGoto,
  requestWorkspaceGotoSymbol,
  requestWorkspaceSearch,
  requestWorkspaceSplit,
  WorkspaceQuickOpen,
  WORKSPACE_FORMAT_EVENT,
  WORKSPACE_GIT_EVENT,
  WORKSPACE_GOTO_EVENT,
  WORKSPACE_GOTO_SYMBOL_EVENT,
  WORKSPACE_REINDEX_EVENT,
  WORKSPACE_SEARCH_EVENT,
  WORKSPACE_SPLIT_EVENT,
} from "./WorkspaceQuickOpen";
import {
  WORKSPACE_OPEN_PR_EVENT,
  consumeWorkspaceOpenPr,
  type WorkspaceOpenPrDetail,
  type WorkspacePrCommentMark,
} from "@/lib/workspaceOpenPr";
import { WorkspaceGitPane } from "./WorkspaceGitPane";
import type { CodeEditorHandle, EditorMemory } from "./CodeEditor";
import { EditorPane } from "./EditorPane";
import { FindToggles } from "./FindToggles";
import { WorkspacePreview } from "./WorkspacePreview";
import { WorkspaceSearchPanel } from "./WorkspaceSearchPanel";
import {
  DebugPanel,
  ProblemsPanel,
  ReferencesPanel,
  WorkspacePanelTabs,
  type DebugAction,
  type WorkspaceDock,
  type WorkspacePanelId,
} from "./WorkspacePanels";
import { DockerExplorer } from "@/components/docker/DockerExplorer";
import { useDockerStats } from "@/components/docker/DockerStatsPanel";
import { dockerStatusLabel } from "@/lib/docker";
import {
  applyEditorPrefs,
  editorFontSizePx,
  editorFormatOnSave,
  editorShowMinimap,
} from "@/lib/theme";
import { Store } from "@/state/store";
import {
  applyOpenBuffer,
  fromDiskText,
  markDocSaved,
  previewHtmlView,
  stubOpenDoc,
  syncDocWithDisk,
  toDiskText,
  toLf,
  upsertOpenDoc,
  type OpenDoc,
} from "@/lib/editorOpenDoc";

function wordAtOffset(text: string, offset: number): string {
  const at = Math.max(0, Math.min(offset, text.length));
  const left = text.slice(0, at).match(/[A-Za-z_$][\w$]*$/)?.[0] ?? "";
  const right = text.slice(at).match(/^[\w$]*/)?.[0] ?? "";
  return left + right;
}

const HOVER_MOVE_PX = 16;
const HOVER_ABOVE_MIN_PX = 72;
const HOVER_GAP_PX = 6;
const POPUP_MIN_PX = 220;
const DEBUG_POLL_MS = 700;
const GHOST_WAIT_MS = 500;
/** Files read back per agent edit event. A bigger sweep still shows up in the tree. */
const MAX_AGENT_READS = 40;

type PopupPlace = { left: number; top: number; above: boolean };

/** Put a popup under a spot in the text, or over it when there is no room below. */
function popupAt(editor: CodeEditorHandle, offset: number, width = 280): PopupPlace | null {
  const point = editor.pointAt(offset);
  if (!point) return null;
  const box = editor.view.dom.getBoundingClientRect();
  const above = point.bottom + POPUP_MIN_PX > box.height && point.top > POPUP_MIN_PX;
  return {
    left: Math.max(8, Math.min(point.left, Math.max(8, box.width - width))),
    top: above ? point.top : point.bottom,
    above,
  };
}

function loadFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function saveFlag(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    /* quota / private mode */
  }
}

const WRAP_KEY = "locus-editor-wrap";
const BLAME_KEY = "locus-editor-blame";
const AI_TAB_KEY = "locus-editor-ai-tab";

const EMPTY_DIAGNOSTICS: WorkspaceDiagnostic[] = [];

function isTextDoc(doc: OpenDoc): boolean {
  return doc.kind !== "image" && doc.kind !== "pdf";
}

function isDirty(doc: OpenDoc): boolean {
  return isTextDoc(doc) && !doc.cold && doc.content !== doc.original;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/** State whose latest value is readable right away, before React renders it. */
function useLiveState<T>(initial: () => T) {
  const [value, setValue] = useState(initial);
  const ref = useRef(value);
  const set = useCallback((next: T | ((current: T) => T)) => {
    ref.current = typeof next === "function" ? (next as (current: T) => T)(ref.current) : next;
    setValue(ref.current);
  }, []);
  return [value, set, ref] as const;
}

function DiffCounts({ additions, deletions }: { additions: number; deletions: number }) {
  if (!additions && !deletions) return null;
  return (
    <span className="workspace-tree-diff">
      {additions ? <span className="add">+{additions}</span> : null}
      {deletions ? <span className="del">−{deletions}</span> : null}
    </span>
  );
}

/** Owns the explorer filter so typing does not re-render the file editor. */
function WorkspaceExplorerFiles({
  builtTree,
  statsByPath,
  expanded,
  mode,
  activePath,
  treeReady,
  emptyWorkspace,
  indexing,
  gitPane,
  modeButtons,
  scrollRef,
  onToggleDir,
  onOpenFile,
  onPrefetchFile,
  onRemovePath,
  onContextMenu,
}: {
  builtTree: WorkspaceTreeNode[];
  statsByPath: Map<string, WorkspaceFileChange>;
  expanded: Set<string>;
  mode: "all" | "updated" | "git";
  activePath: string;
  treeReady: boolean;
  emptyWorkspace: boolean;
  indexing: ReactNode;
  gitPane: ReactNode;
  modeButtons: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  onToggleDir: (path: string) => void;
  onOpenFile: (path: string) => void;
  onPrefetchFile?: (path: string) => void;
  onRemovePath: (path: string) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>, path: string, dir: boolean) => void;
}) {
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const tree = useMemo(
    () => filterWorkspaceTree(builtTree, deferredFilter),
    [builtTree, deferredFilter],
  );
  const filtering = deferredFilter.trim().length > 0 || mode === "updated";
  const truncated =
    deferredFilter.trim().length > 0 && countWorkspaceTreeNodes(tree) >= WORKSPACE_FILTER_MAX_NODES;
  const TREE_ROW_PX = 28;
  const flatRows = useMemo(
    () => flattenVisibleWorkspaceRows(tree, expanded, filtering),
    [tree, expanded, filtering],
  );
  const [treeWin, setTreeWin] = useState<ListWindow>(() =>
    listWindowRange({
      scrollTop: 0,
      clientHeight: 0,
      rowCount: flatRows.length,
      rowPx: TREE_ROW_PX,
    }),
  );

  function syncTreeWindow() {
    const el = scrollRef.current;
    const next = listWindowRange({
      scrollTop: el?.scrollTop ?? 0,
      clientHeight: el?.clientHeight ?? 0,
      rowCount: flatRows.length,
      rowPx: TREE_ROW_PX,
    });
    setTreeWin((current) => (shouldUpdateListWindow(current, next) ? next : current));
  }

  useLayoutEffect(() => {
    syncTreeWindow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flatRows.length, expanded, filtering]);

  function renderRow(node: WorkspaceFlatRow): ReactNode {
    const pad = { paddingLeft: 10 + node.depth * 12 };
    const stats = statsByPath.get(node.path);
    if (node.type === "dir") {
      const open = filtering || expanded.has(node.path);
      return (
        <li key={node.path}>
          <button
            type="button"
            className="workspace-tree-row dir"
            data-path={node.path}
            style={pad}
            aria-expanded={open}
            onClick={() => {
              if (!filtering) onToggleDir(node.path);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              onContextMenu(event, node.path, true);
            }}
          >
            <span className="workspace-tree-chevron">
              <IconChevron expanded={open} />
            </span>
            <span className="workspace-tree-name">{node.name}</span>
            {stats ? <DiffCounts additions={stats.additions} deletions={stats.deletions} /> : null}
          </button>
        </li>
      );
    }
    return (
      <li key={node.path}>
        <div className={`workspace-tree-row ${activePath === node.path ? "on" : ""}`} style={pad}>
          <button
            type="button"
            data-path={node.path}
            className="workspace-tree-open"
            draggable
            onDragStart={(e) =>
              e.dataTransfer.setData("application/x-locus-context", "@" + node.path)
            }
            onClick={() => onOpenFile(node.path)}
            onPointerEnter={() => onPrefetchFile?.(node.path)}
            onMouseEnter={() => onPrefetchFile?.(node.path)}
            onContextMenu={(event) => {
              event.preventDefault();
              onContextMenu(event, node.path, false);
            }}
          >
            <span className="workspace-tree-name">{node.name}</span>
            {stats ? <DiffCounts additions={stats.additions} deletions={stats.deletions} /> : null}
          </button>
          <button
            type="button"
            className="workspace-tree-del"
            title={`Delete ${node.name}`}
            aria-label={`Delete ${node.name}`}
            onClick={() => onRemovePath(node.path)}
          >
            <IconClose />
          </button>
        </div>
      </li>
    );
  }

  const visibleRows = flatRows.slice(treeWin.start, treeWin.end);

  return (
    <>
      <SearchField
        className="workspace-filter"
        wrapClassName="workspace-filter-wrap"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter files..."
        aria-label="Filter files"
      />
      {modeButtons}
      {indexing}
      <div className="workspace-tree-scroll" ref={scrollRef} onScroll={syncTreeWindow}>
        {mode === "git" ? (
          gitPane
        ) : !treeReady ? (
          <div className="workspace-tree-loading" role="status" aria-live="polite">
            <div
              className="workspace-tree-progress indeterminate"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Loading files"
            >
              <span />
            </div>
            <p className="hint">Loading files…</p>
          </div>
        ) : emptyWorkspace ? (
          <p className="hint">Empty workspace. Create a file from chat, or open a folder.</p>
        ) : tree.length === 0 ? (
          <p className="hint">
            {mode === "updated" && !deferredFilter.trim()
              ? "No files updated this session."
              : "No matching files."}
          </p>
        ) : (
          <>
            <div className="list-window-spacer" style={{ height: treeWin.padTop }} />
            <ul>{visibleRows.map((row) => renderRow(row))}</ul>
            <div className="list-window-spacer" style={{ height: treeWin.padBottom }} />
            {truncated ? (
              <p className="hint">
                Showing first {WORKSPACE_FILTER_MAX_NODES} matches. Type more to narrow.
              </p>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

function DiffBody({
  rows,
  lang,
  onRevertHunk,
  onAcceptHunk,
  onAcceptAll,
  onRejectAll,
}: {
  rows: LineDiffRow[];
  lang: string;
  onRevertHunk?: (index: number) => void;
  onAcceptHunk?: (index: number) => void;
  onAcceptAll?: () => void;
  onRejectAll?: () => void;
}) {
  const collapsed = useMemo(() => collapseLineDiff(rows), [rows]);
  const hunkCount = useMemo(() => changeHunkCount(rows), [rows]);
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());
  useEffect(() => {
    setRevealed(new Set());
  }, [rows]);
  return (
    <div className="workspace-diff" role="region" aria-label="Changed lines">
      {hunkCount > 0 ? (
        <div className="workspace-diff-hunks" role="toolbar" aria-label="Change hunks">
          {onAcceptAll ? (
            <button type="button" className="btn small" onClick={onAcceptAll}>
              Accept all
            </button>
          ) : null}
          {onRejectAll ? (
            <button type="button" className="btn small ghost" onClick={onRejectAll}>
              Reject all
            </button>
          ) : null}
          {Array.from({ length: hunkCount }, (_, i) => (
            <span key={i} className="workspace-diff-hunk-actions">
              {onAcceptHunk ? (
                <button type="button" className="btn small ghost" onClick={() => onAcceptHunk(i)}>
                  Accept hunk {i + 1}
                </button>
              ) : null}
              {onRevertHunk ? (
                <button type="button" className="btn small ghost" onClick={() => onRevertHunk(i)}>
                  Reject hunk {i + 1}
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
      {collapsed.map((row, i) => {
        if (row.kind === "omit") {
          if (revealed.has(i)) {
            return row.rows.map((inner, j) => (
              <DiffRow key={`${i}-${j}`} row={inner} lang={lang} />
            ));
          }
          return (
            <div key={i} className="workspace-diff-row omit">
              <span className="workspace-diff-ln old" />
              <span className="workspace-diff-ln new" />
              <span className="workspace-diff-sign" />
              <button
                type="button"
                className="workspace-diff-omit"
                onClick={() =>
                  setRevealed((current) => {
                    const next = new Set(current);
                    next.add(i);
                    return next;
                  })
                }
              >
                {row.rows.length} unchanged {row.rows.length === 1 ? "line" : "lines"}
              </button>
            </div>
          );
        }
        return <DiffRow key={i} row={row} lang={lang} />;
      })}
    </div>
  );
}

function DiffRow({ row, lang }: { row: LineDiffRow; lang: string }) {
  return (
    <div className={`workspace-diff-row ${row.kind}`}>
      <span className="workspace-diff-ln old">{row.kind === "add" ? "" : row.oldLine}</span>
      <span className="workspace-diff-ln new">{row.kind === "del" ? "" : row.newLine}</span>
      <span className="workspace-diff-sign">
        {row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}
      </span>
      <span
        className="workspace-diff-code"
        dangerouslySetInnerHTML={{
          __html: highlightSource(row.text, lang) || "&nbsp;",
        }}
      />
    </div>
  );
}

async function loadWorkspaceSnapshot(
  sessionId: string,
  expanded: ReadonlySet<string>,
  depth?: number,
) {
  const next = await api.workspaceTree(sessionId, "", depth);
  const entries =
    depth === 1
      ? next.entries
      : await withExpandedWorkspaceListings(next.entries, expanded, async (path) => {
          return (await api.workspaceTree(sessionId, path)).entries;
        });
  return { entries, changes: next.changes ?? [] };
}

export const WorkspaceEditor = memo(function WorkspaceEditor({
  sessionId,
  onFileCount,
  visible = true,
  remote = false,
  openPath,
  openLine,
  openAt,
  follow,
  openView,
  onOpened,
  onAskAgent,
  onFocusPath,
  onPromoted,
  onOpenPull,
  dock,
}: {
  sessionId: string;
  onFileCount?: (count: number) => void;
  visible?: boolean;
  remote?: boolean;
  openPath?: string;
  openLine?: number;
  openAt?: number;
  follow?: boolean;
  openView?: "browser";
  onOpened?: () => void;
  onAskAgent?: (draft: string) => void;
  onFocusPath?: (path: string | null) => void;
  onPromoted?: (session: import("@locus/shared").AgentSession) => void;
  onOpenPull?: (info: { repoId: string; number: number }) => void;
  /** Panels go here when the pane around the editor has a tab row. Without it they sit below. */
  dock?: WorkspaceDock;
}) {
  const store = useContext(Store);
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const entriesRef = useRef<WorkspaceEntry[]>([]);
  const [changes, setChanges] = useState<WorkspaceFileChange[]>([]);
  const [mode, setMode] = useState<"all" | "updated" | "git">("all");
  const [docs, setDocs, docsRef] = useLiveState<OpenDoc[]>(() =>
    loadEditorOpenFiles(sessionId).paths.map(stubOpenDoc),
  );
  const [activePath, setActivePath] = useState(() => loadEditorOpenFiles(sessionId).active);
  const [split, setSplit, splitRef] = useLiveState<EditorSplit | null>(
    () => loadEditorOpenFiles(sessionId).split ?? null,
  );
  const [splitDragging, setSplitDragging] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExplorerExpanded(sessionId));
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(true);
  const [askRange, setAskRange] = useState<{ start: number; end: number } | null>(null);
  const [inlineAi, setInlineAi] = useState<{
    start: number;
    end: number;
    busy: boolean;
    error: string | null;
    /** The model's answer, waiting for Accept or Reject. */
    proposal?: { text: string; before: string; html: string };
  } | null>(null);
  const inlineAiDom = useMemo(() => document.createElement("div"), []);
  const inlineAiSeq = useRef(0);
  const inlineAiRef = useRef(inlineAi);
  inlineAiRef.current = inlineAi;
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [findOptions, setFindOptions] = useState<FindOptions>({});
  const [findIndex, setFindIndex] = useState(0);
  const [quickOpen, setQuickOpen] = useState(false);
  const [symbolOpen, setSymbolOpen] = useState(false);
  const [ownPanel, setOwnPanel] = useState<WorkspacePanelId | null>(null);
  const panel = dock ? dock.panel : ownPanel;
  const setPanel = dock ? dock.onPanel : setOwnPanel;
  const [searchSeed, setSearchSeed] = useState<{ text?: string; key: number }>({ key: 0 });
  const [pendingScroll, setPendingScroll] = useState<{
    path: string;
    line: number;
    nonce: number;
  } | null>(null);
  const scrollNonce = useRef(0);
  const [diagnostics, setDiagnostics] = useState<WorkspaceDiagnostic[]>([]);
  const [hover, setHover] = useState<{
    text: string;
    left: number;
    top: number;
    above: boolean;
    originX: number;
    originY: number;
  } | null>(null);
  const [outline, setOutline] = useState<WorkspaceOutlineItem[]>([]);
  const [git, setGit] = useState<WorkspaceGitStatus | null>(null);
  const [gitDest, setGitDest] = useState<string | undefined>();
  const [commitMsg, setCommitMsg] = useState("");
  const [blame, setBlame] = useState<string | null>(null);
  const [debug, setDebug] = useState<WorkspaceDebugState | null>(null);
  const [debugError, setDebugError] = useState<string | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);
  const [agentEdits, setAgentEdits] = useState<AgentEdits>({});
  /** Text of each file before the agent's first unreviewed edit. */
  const agentBefore = useRef(new Map<string, string | undefined>());
  const [comparePath, setComparePath] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<
    | { kind: "explorer"; x: number; y: number; path: string; dir: boolean }
    | { kind: "editor"; x: number; y: number; start: number; end: number }
    | null
  >(null);
  const ctxMenuNode = useRef<HTMLDivElement>(null);
  const [ctxPlace, setCtxPlace] = useState<{ left: number; top: number } | null>(null);
  const [dockerInspect, setDockerInspect] = useState<DockerContainer | null>(null);
  const dockerInspectStats = useDockerStats(dockerInspect?.id, Boolean(dockerInspect));
  const [branches, setBranches] = useState<string[]>([]);
  const [remotes, setRemotes] = useState<string[]>([]);
  const [wrap, setWrap] = useState(() => loadFlag(WRAP_KEY));
  const [showBlame, setShowBlame] = useState(() => loadFlag(BLAME_KEY));
  const [aiTab, setAiTab] = useState(() => loadFlag(AI_TAB_KEY));
  const [aiTabError, setAiTabError] = useState<string | null>(null);
  const [showMinimap, setShowMinimap] = useState(() => editorShowMinimap());
  const [tabSize, setTabSize] = useState(2);
  const [configIndent, setConfigIndent] = useState<string | null>(null);
  const [allProblems, setAllProblems] = useState<WorkspaceDiagnostic[]>([]);
  const [fixes, setFixes] = useState<Array<{
    title: string;
    files: Array<{ path: string; content: string }>;
    fixAll?: boolean;
  }> | null>(null);
  const [nameForm, setNameForm] = useState<{
    kind: "symbol" | "path";
    value: string;
    from?: string;
  } | null>(null);
  const [refs, setRefs] = useState<WorkspaceLocation[] | null>(null);
  const [occurs, setOccurs] = useState<WorkspaceHighlight[]>([]);
  const [missingServer, setMissingServer] = useState<WorkspaceMissingServer | null>(null);
  const [prComments, setPrComments] = useState<WorkspacePrCommentMark[]>([]);
  const [openPrComment, setOpenPrComment] = useState<WorkspacePrCommentMark | null>(null);
  const prCommentRef = useRef<HTMLDivElement>(null);
  useDialogFocus(Boolean(openPrComment), () => setOpenPrComment(null), prCommentRef);
  const [signature, setSignature] = useState<{
    help: WorkspaceSignatureHelp;
    offset: number;
    place: PopupPlace;
  } | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [indexCount, setIndexCount] = useState<number | null>(null);
  const [indexProgress, setIndexProgress] = useState<WorkspaceIndexStatus | null>(null);
  const [treeReady, setTreeReady] = useState(false);
  const panes = useRef<[CodeEditorHandle | null, CodeEditorHandle | null]>([null, null]);
  const paneRefs = useMemo(
    () =>
      ([0, 1] as const).map((index) => (editor: CodeEditorHandle | null) => {
        panes.current[index] = editor;
      }),
    [],
  );
  /** The editor that has the focus of the workspace. */
  const editorPane = useMemo(
    () => ({
      get current() {
        return panes.current[splitRef.current?.focused ?? 0];
      },
    }),
    [splitRef],
  );
  const editorMemory = useRef<EditorMemory>(new Map());
  const splitRoot = useRef<HTMLDivElement>(null);
  const toggleSplitRef = useRef<() => void>(() => {});
  const openSeq = useRef(0);
  const persistOpenFiles = useRef(false);
  const pendingRestoreActive = useRef<string | null>(null);
  const treeScroll = useRef<HTMLDivElement>(null);
  const tabsRow = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const completeTimer = useRef(0);
  const hoverTimer = useRef(0);
  const completeSeq = useRef(0);
  const hoverSeq = useRef(0);
  const reindexInflight = useRef(false);
  const reindexPoll = useRef(0);
  const extraWordsRef = useRef<string[]>([]);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  /** Per file: saves in order, and a count that tells a disk read it is out of date. */
  const saveChains = useRef(new Map<string, Promise<unknown>>());
  /** Files whose disk check was put off until their save finishes. */
  const recheck = useRef(new Set<string>());
  const diskSeq = useRef(new Map<string, number>());
  const ghostTimer = useRef(0);
  const ghostCall = useRef<AbortController | null>(null);
  const openFileRef = useRef<
    (path: string, line?: number, restore?: boolean, reload?: boolean) => Promise<void>
  >(async () => undefined);
  const draftTimer = useRef(0);
  const [menu, setMenu] = useState<{
    items: CompletionItem[];
    index: number;
    offset: number;
    place: PopupPlace;
  } | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const active = docs.find((doc) => doc.path === activePath);
  const content = active?.content ?? "";
  const isImage = active?.kind === "image";
  const isPdf = active?.kind === "pdf";
  const isHtml = Boolean(activePath && isWorkspaceHtmlPath(activePath));
  const isMd = Boolean(activePath && isWorkspaceMarkdownPath(activePath));
  const isSvg = Boolean(activePath && isWorkspaceSvgPath(activePath));
  const showBrowser = Boolean(isHtml && active?.htmlView === "browser");
  const showMarkdown = Boolean(isMd && active?.htmlView === "browser");
  const showSvg = Boolean(isSvg && active?.htmlView === "browser");
  const showPanePreview = showBrowser || showMarkdown || showSvg;
  const dirty = Boolean(active && isDirty(active));
  const project = useMemo(() => detectProjectKind(entries.map((row) => row.path)), [entries]);
  const lang = languageForFile(activePath, content, project.kind, languageFromPath);
  const indent = useMemo(
    () => configIndent ?? detectIndent(content, lang),
    [configIndent, content, lang],
  );
  const runHint = runHintForProject(project.kind);
  const find = useMemo(
    () => (findOpen ? findMatches(content, findQuery, findOptions) : { matches: [] }),
    [content, findOpen, findQuery, findOptions],
  );
  const findHits = find.matches;
  const comparing = Boolean(active?.conflict && comparePath === activePath);
  const gutterMarks = useMemo(
    () =>
      isImage || isPdf || active?.baseline === undefined
        ? []
        : lineChangeMarksFromText(active.baseline, content),
    [isImage, isPdf, active?.baseline, content],
  );
  const hasDiffHunks = gutterMarks.length > 0;
  const showDiff = Boolean(comparing || (hasDiffHunks && !editing && !showPanePreview));
  const diffBase = comparing ? (active?.conflict?.disk ?? "") : active?.baseline;
  const diffRows = useMemo(
    () => (showDiff && diffBase !== undefined ? lineDiff(diffBase, content) : null),
    [showDiff, diffBase, content],
  );
  const changeByPath = useMemo(() => new Map(changes.map((row) => [row.path, row])), [changes]);
  const statsByPath = useMemo(() => rollupChangeStats(changes), [changes]);
  const treeMode: "all" | "updated" = mode === "updated" ? "updated" : "all";
  const visibleEntries = useMemo(
    () => workspaceEntriesForMode(entries, changes, treeMode),
    [entries, changes, treeMode],
  );
  const builtTree = useMemo(() => buildWorkspaceTree(visibleEntries), [visibleEntries]);
  const totals = useMemo(() => sumWorkspaceChanges(changes), [changes]);
  const editorRanges = useMemo<EditorMark[]>(() => {
    const lines = occurs.length ? content.split("\n") : [];
    const starts: number[] = [];
    let at = 0;
    for (const line of lines) {
      starts.push(at);
      at += line.length + 1;
    }
    const marks: EditorMark[] = [];
    for (const row of occurs) {
      const start = starts[row.startLine];
      const end = starts[row.endLine];
      if (start === undefined || end === undefined) continue;
      marks.push({
        from: start + row.startCharacter,
        to: end + row.endCharacter,
        className: `workspace-occur ${row.kind}`,
      });
    }
    findHits.forEach((hit, i) =>
      marks.push({
        from: hit.from,
        to: hit.to,
        className: i === findIndex ? "workspace-find-hit on" : "workspace-find-hit",
      }),
    );
    return marks;
  }, [occurs, content, findHits, findIndex]);
  const inlineAiAt = inlineAi ? Math.max(inlineAi.start, inlineAi.end) : -1;
  const editorBlocks = useMemo<EditorBlock[]>(
    () => (inlineAiAt < 0 ? [] : [{ key: "inline-ai", at: inlineAiAt, dom: inlineAiDom }]),
    [inlineAiAt, inlineAiDom],
  );
  const problems = allProblems.length ? allProblems : diagnostics;
  const onProblemCount = dock?.onProblemCount;
  useEffect(() => onProblemCount?.(problems.length), [onProblemCount, problems.length]);
  const extraSig = docs
    .filter((doc) => doc.path !== activePath && doc.kind !== "image" && doc.kind !== "pdf")
    .map((doc) => doc.path)
    .join("\0");

  useEffect(() => {
    setMenu(null);
    completeSeq.current += 1;
    window.clearTimeout(completeTimer.current);
    hoverSeq.current += 1;
    window.clearTimeout(hoverTimer.current);
    setHover(null);
    setSignature(null);
    setOccurs([]);
    setOpenPrComment(null);
    cancelGhost();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, sessionId, showDiff, showPanePreview, isImage, isPdf]);

  useEffect(() => {
    const words: string[] = [];
    for (const doc of docs) {
      if (doc.path === activePath || doc.kind === "image" || doc.kind === "pdf") continue;
      words.push(...harvestWords(doc.content).slice(0, 80));
    }
    extraWordsRef.current = words;
    // docs is read for other open tabs; extraSig ignores the active file's keystrokes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, extraSig]);

  useEffect(() => {
    onFocusPath?.(activePath || null);
  }, [activePath, sessionId, onFocusPath]);

  useEffect(() => {
    if (!activePath) return;
    const file = treeScroll.current?.querySelector(`[data-path="${activePath}"]`);
    if (file instanceof HTMLElement) file.scrollIntoView?.({ block: "nearest" });
    const tab = tabsRow.current?.querySelector(".workspace-tab.on");
    if (tab instanceof HTMLElement) tab.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [activePath]);

  useEffect(() => {
    let cancelled = false;
    if (!visible || !treeReady) return;
    if (
      typeof api.workspaceIndex !== "function" &&
      typeof api.workspaceIndexStatus !== "function"
    ) {
      return;
    }
    let started = false;
    async function poll(): Promise<string> {
      try {
        if (typeof api.workspaceIndexStatus === "function") {
          const status = await api.workspaceIndexStatus(sessionId);
          if (cancelled) return status.status;
          setIndexProgress(status);
          if (status.status === "ready") {
            setIndexCount(status.fileCount);
            return "ready";
          }
          if (!started && typeof api.workspaceIndex === "function") {
            started = true;
            void api
              .workspaceIndex(sessionId)
              .then((res) => {
                if (cancelled) return;
                setIndexCount(res.fileCount);
                setIndexProgress({
                  status: "ready",
                  fileCount: res.fileCount,
                  scanned: res.fileCount,
                  builtAt: res.builtAt,
                  truncated: res.truncated,
                  reused: res.reused,
                  read: res.read,
                });
              })
              .catch(() => undefined);
          }
          return status.status;
        }
        if (typeof api.workspaceIndex === "function") {
          const res = await api.workspaceIndex(sessionId);
          if (!cancelled) setIndexCount(res.fileCount);
        }
        return "ready";
      } catch {
        return "idle";
      }
    }
    void poll();
    const id = setInterval(() => {
      void poll().then((status) => {
        if (status === "ready") clearInterval(id);
      });
    }, 400);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [sessionId, visible, treeReady]);

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (document.querySelector(".modal")) return;
      if (matchModKey(event, "p")) {
        event.preventDefault();
        setSymbolOpen(false);
        setQuickOpen(true);
        return;
      }
      if (matchModKey(event, "t")) {
        event.preventDefault();
        setQuickOpen(false);
        setSymbolOpen(true);
        return;
      }
      if (matchModKey(event, "f", true)) {
        event.preventDefault();
        openSearch();
        return;
      }
      if (matchModKey(event, "\\")) {
        event.preventDefault();
        toggleSplitRef.current();
      }
    }
    function onGoto() {
      setSymbolOpen(false);
      setQuickOpen(true);
    }
    function onGotoSymbol() {
      setQuickOpen(false);
      setSymbolOpen(true);
    }
    function onSearch() {
      openSearch();
    }
    function onReindex() {
      void reindex();
    }
    function onFormat() {
      void formatActive();
    }
    function onGit() {
      setMode("git");
      void loadGit();
    }
    function onSplit() {
      toggleSplitRef.current();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener(WORKSPACE_GOTO_EVENT, onGoto);
    window.addEventListener(WORKSPACE_GOTO_SYMBOL_EVENT, onGotoSymbol);
    window.addEventListener(WORKSPACE_SEARCH_EVENT, onSearch);
    window.addEventListener(WORKSPACE_REINDEX_EVENT, onReindex);
    window.addEventListener(WORKSPACE_FORMAT_EVENT, onFormat);
    window.addEventListener(WORKSPACE_GIT_EVENT, onGit);
    window.addEventListener(WORKSPACE_SPLIT_EVENT, onSplit);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(WORKSPACE_GOTO_EVENT, onGoto);
      window.removeEventListener(WORKSPACE_GOTO_SYMBOL_EVENT, onGotoSymbol);
      window.removeEventListener(WORKSPACE_SEARCH_EVENT, onSearch);
      window.removeEventListener(WORKSPACE_REINDEX_EVENT, onReindex);
      window.removeEventListener(WORKSPACE_FORMAT_EVENT, onFormat);
      window.removeEventListener(WORKSPACE_GIT_EVENT, onGit);
      window.removeEventListener(WORKSPACE_SPLIT_EVENT, onSplit);
    };
  }, [sessionId, indexCount]);

  useEffect(() => {
    if (!menu) return;
    function onDown(event: MouseEvent) {
      const node = event.target;
      if (node instanceof Node && document.querySelector(".workspace-complete")?.contains(node)) {
        return;
      }
      setMenu(null);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menu]);

  function applySnapshot(next: { entries: WorkspaceEntry[]; changes?: WorkspaceFileChange[] }) {
    const nextChanges = next.changes ?? [];
    // An edit from a terminal or another app sends no event, but it usually changes the size.
    const sizes = new Map(next.entries.map((row) => [row.path, row.size]));
    const resized = docsRef.current.filter((doc) => {
      const before = entriesRef.current.find((row) => row.path === doc.path)?.size;
      const now = sizes.get(doc.path);
      return before !== undefined && now !== undefined && before !== now;
    });
    if (resized.length) void checkDisk(resized.map((doc) => doc.path));
    entriesRef.current = next.entries;
    setEntries((current) => (sameWorkspaceEntries(current, next.entries) ? current : next.entries));
    setChanges((current) => (sameWorkspaceChanges(current, nextChanges) ? current : nextChanges));
  }

  async function refresh() {
    try {
      applySnapshot(await loadWorkspaceSnapshot(sessionId, expandedRef.current));
    } catch (err) {
      setError(
        isUnreachableError(err)
          ? UNREACHABLE_ERROR
          : err instanceof Error
            ? err.message
            : "Could not list /workspace",
      );
    }
  }

  async function reindex() {
    if (reindexInflight.current) return;
    if (typeof api.workspaceIndex !== "function") return;
    reindexInflight.current = true;
    setIndexProgress({ status: "building", fileCount: indexCount ?? 0, scanned: 0 });
    window.clearInterval(reindexPoll.current);
    reindexPoll.current = window.setInterval(() => {
      if (typeof api.workspaceIndexStatus !== "function") return;
      void api
        .workspaceIndexStatus(sessionId)
        .then((status) => {
          setIndexProgress(status);
          if (status.status === "ready") setIndexCount(status.fileCount);
        })
        .catch(() => undefined);
    }, 400);
    try {
      const res = await api.workspaceIndex(sessionId, true);
      setIndexCount(res.fileCount);
      setIndexProgress({
        status: "ready",
        fileCount: res.fileCount,
        scanned: res.fileCount,
        builtAt: res.builtAt,
        truncated: res.truncated,
        reused: res.reused,
        read: res.read,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not index workspace");
      setIndexProgress((current) =>
        current?.status === "building" ? { ...current, status: "idle" } : current,
      );
    } finally {
      window.clearInterval(reindexPoll.current);
      reindexPoll.current = 0;
      reindexInflight.current = false;
    }
  }

  useEffect(() => {
    persistOpenFiles.current = false;
    const saved = loadEditorOpenFiles(sessionId);
    pendingRestoreActive.current = saved.active || null;
    setDocs(saved.paths.map(stubOpenDoc));
    setActivePath(saved.active);
    setSplit(saved.split ?? null);
    setSplitDragging(false);
    setMode("all");
    setChanges([]);
    setEntries([]);
    entriesRef.current = [];
    setExpanded(loadExplorerExpanded(sessionId));
    setEditing(true);
    setError(null);
    setTreeReady(false);
    setIndexCount(null);
    setIndexProgress(null);
    setFindOpen(false);
    setFindQuery("");
    setReplaceQuery("");
    setCursor({ line: 1, col: 1 });
    setQuickOpen(false);
    setOwnPanel(null);
    setAgentEdits({});
    agentBefore.current.clear();
    setComparePath(null);
    setDebug(null);
    setDebugError(null);
    setMissingServer(null);
    setPendingScroll(null);
    setDiagnostics([]);
    setHover(null);
    setOutline([]);
    setGit(null);
    setGitDest(undefined);
    setBranches([]);
    setCommitMsg("");
    setBlame(null);
    setCtxMenu(null);
    setNameForm(null);
    setRefs(null);
    setSignature(null);
    setDockerInspect(null);
    editorMemory.current.clear();
    saveChains.current.clear();
    recheck.current.clear();
    diskSeq.current.clear();
    window.clearInterval(reindexPoll.current);
    reindexPoll.current = 0;
    reindexInflight.current = false;
    window.clearTimeout(draftTimer.current);
    draftTimer.current = 0;
    return () => {
      window.clearInterval(reindexPoll.current);
      reindexPoll.current = 0;
      reindexInflight.current = false;
      hoverSeq.current += 1;
      window.clearTimeout(hoverTimer.current);
    };
  }, [sessionId]);

  useLayoutEffect(() => {
    if (!ctxMenu) {
      setCtxPlace(null);
      return;
    }
    const menu = ctxMenuNode.current;
    if (!menu) return;
    const origin = fixedContainingOrigin(menu);
    const rect = menu.getBoundingClientRect();
    const next = placePointerMenu({
      x: ctxMenu.x,
      y: ctxMenu.y,
      pop: {
        width: rect.width > 0 ? rect.width : 200,
        height: rect.height > 0 ? rect.height : 1,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      origin,
    });
    setCtxPlace((cur) => (cur && cur.left === next.left && cur.top === next.top ? cur : next));
  }, [ctxMenu]);

  useEffect(() => {
    if (!persistOpenFiles.current) {
      persistOpenFiles.current = true;
      return;
    }
    saveEditorOpenFiles(
      sessionId,
      docs.map((doc) => doc.path),
      activePath,
      undefined,
      split,
    );
    // Persist against the session that owns the current tabs, not a sessionId-only change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, activePath, split]);

  useEffect(() => {
    const path = pendingRestoreActive.current;
    if (!path) return;
    if (!docs.some((doc) => doc.path === path)) return;
    pendingRestoreActive.current = null;
    void openFile(path, undefined, true);
    // Restore after the session effect commits tabs; openFile is recreated each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let inflight = false;
    async function tick(depth?: number) {
      if (inflight) return;
      inflight = true;
      try {
        const next = await loadWorkspaceSnapshot(sessionId, expandedRef.current, depth);
        if (!cancelled) {
          applySnapshot(next);
          setTreeReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            isUnreachableError(err)
              ? UNREACHABLE_ERROR
              : err instanceof Error
                ? err.message
                : "Could not list /workspace",
          );
          setTreeReady(true);
        }
      } finally {
        inflight = false;
      }
    }
    void (async () => {
      await tick(1);
      if (!cancelled) await tick();
    })();
    const id = setInterval(() => void tick(), 4000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [sessionId, visible]);

  useEffect(() => {
    const need = dirsNeedingWorkspaceListing(entries, expanded);
    if (need.length === 0) return;
    let cancelled = false;
    void withExpandedWorkspaceListings(entries, expanded, async (path) => {
      return (await api.workspaceTree(sessionId, path)).entries;
    }).then(
      (next) => {
        if (!cancelled) {
          setEntries((current) => (sameWorkspaceEntries(current, next) ? current : next));
        }
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [entries, expanded, sessionId]);

  useEffect(() => {
    onFileCount?.(entries.filter((row) => row.type === "file").length);
  }, [entries, onFileCount]);

  function requestScroll(path: string, line?: number) {
    if (!line || line < 1) return;
    scrollNonce.current += 1;
    setPendingScroll({ path, line, nonce: scrollNonce.current });
  }

  useLayoutEffect(() => {
    if (!pendingScroll || pendingScroll.path !== activePath) return;
    if (active?.cold || showPanePreview || showDiff) return;
    const editor = editorPane.current;
    if (!editor) return;
    editor.scrollToLine(pendingScroll.line);
    setPendingScroll(null);
    // content must already be committed so the scroller has the new height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingScroll, activePath, active?.cold, content, showPanePreview, showDiff]);

  useEffect(() => {
    if (!openPath) return;
    if (follow) setMode("updated");
    let cancelled = false;
    void openFile(openPath, openLine, false, false, openView).then(() => {
      if (cancelled) return;
      onOpened?.();
    });
    return () => {
      cancelled = true;
    };
    // openAt is the nonce so the same path can be followed twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPath, openLine, openAt, follow, sessionId]);

  function noteOpenPath(path: string, group?: 0 | 1) {
    setActivePath(path);
    setSplit((current) => {
      if (!current) return current;
      return group == null ? openInFocused(current, path) : activateInGroup(current, group, path);
    });
  }

  function toggleSplit() {
    const current = splitRef.current;
    if (current) {
      const joined = joinEditor(current);
      setSplit(null);
      setActivePath(joined.active);
      return;
    }
    if (!activePath) return;
    const next = splitEditor(
      docsRef.current.map((doc) => doc.path),
      activePath,
    );
    if (next) setSplit(next);
  }
  toggleSplitRef.current = toggleSplit;

  async function openToSide(path: string) {
    const current = splitRef.current;
    if (current) {
      const side: 0 | 1 = current.focused === 0 ? 1 : 0;
      setSplit(activateInGroup(current, side, path));
    } else {
      const next = splitEditor(
        docsRef.current.map((doc) => doc.path),
        activePath || path,
      );
      if (next) setSplit(activateInGroup(next, 1, path));
    }
    await openFile(path);
  }

  function focusPane(index: 0 | 1) {
    const current = splitRef.current;
    if (!current || current.focused === index) return;
    const path = current.groups[index].active;
    setSplit(activateInGroup(current, index, path));
    setActivePath(path);
    setEditing(true);
    const doc = docsRef.current.find((item) => item.path === path);
    if (doc?.cold) void openFile(path);
    else if (path) expandToFile(path);
  }

  function onSplitGutterDown(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const origin = event.clientX;
    const start = splitRef.current?.frac ?? EDITOR_SPLIT_DEFAULT;
    const width = splitRoot.current?.getBoundingClientRect().width ?? 0;
    if (width <= 6) return;
    const node = event.currentTarget;
    if (typeof node.setPointerCapture === "function") node.setPointerCapture(event.pointerId);
    setSplitDragging(true);
    function move(ev: PointerEvent) {
      setSplit((current) =>
        current
          ? { ...current, frac: clampEditorSplit(start + (ev.clientX - origin) / width) }
          : current,
      );
    }
    function up() {
      setSplitDragging(false);
      if (typeof node.releasePointerCapture === "function") {
        node.releasePointerCapture(event.pointerId);
      }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function onSplitGutterKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 0.08 : 0.03;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSplit((current) =>
        current ? { ...current, frac: clampEditorSplit(current.frac - step) } : current,
      );
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setSplit((current) =>
        current ? { ...current, frac: clampEditorSplit(current.frac + step) } : current,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      setSplit((current) => (current ? { ...current, frac: EDITOR_SPLIT_MIN } : current));
    } else if (event.key === "End") {
      event.preventDefault();
      setSplit((current) => (current ? { ...current, frac: EDITOR_SPLIT_MAX } : current));
    }
  }

  async function openFile(
    nextPath: string,
    line?: number,
    restore = false,
    reload = false,
    view?: "browser",
  ) {
    const rel = workspaceRelFromToolPath(nextPath);
    if (rel) nextPath = rel;
    const seq = (openSeq.current += 1);
    const existing = docsRef.current.find((doc) => doc.path === nextPath);
    if (existing && !existing.cold && !reload) {
      const htmlView = view ?? previewHtmlView(nextPath, line, existing.htmlView);
      noteOpenPath(nextPath);
      setEditing(true);
      setAskRange(null);
      expandToFile(nextPath);
      if (htmlView !== existing.htmlView) {
        setDocs((current) =>
          current.map((doc) => (doc.path === nextPath ? { ...doc, htmlView } : doc)),
        );
      }
      requestScroll(nextPath, line);
      return;
    }
    setError(null);
    if (isWorkspaceBinaryPreviewPath(nextPath)) {
      const kind: "image" | "pdf" = isWorkspaceImagePath(nextPath) ? "image" : "pdf";
      setDocs((current) => {
        if (current.some((doc) => doc.path === nextPath && !doc.cold)) return current;
        return upsertOpenDoc(
          current,
          { path: nextPath, content: "", original: "", kind },
          nextPath,
          splitRef.current ? otherPath(splitRef.current) : undefined,
        );
      });
      noteOpenPath(nextPath);
      setEditing(true);
      expandToFile(nextPath);
      return;
    }

    const applyBuffer = (file: { path: string; content: string; baseline?: string }) => {
      const drafts = loadEditorDrafts(sessionId);
      setDocs((current) => {
        const open = current.find((doc) => doc.path === file.path);
        if (open && isDirty(open)) {
          return current.map((doc) => (doc === open ? syncDocWithDisk(doc, file.content) : doc));
        }
        return upsertOpenDoc(
          current,
          applyOpenBuffer({
            file,
            draft: drafts[file.path],
            reload,
            line,
            change: changeByPath.get(file.path),
            currentHtmlView: view ?? open?.htmlView,
          }),
          file.path,
          splitRef.current ? otherPath(splitRef.current) : undefined,
        );
      });
    };
    const paint = (file: { path: string; content: string; baseline?: string }) => {
      applyBuffer(file);
      noteOpenPath(file.path);
      setEditing(true);
      setAskRange(null);
      expandToFile(file.path);
      requestScroll(file.path, line);
    };

    const cached = !reload ? peekWorkspaceFile(sessionId, nextPath) : undefined;
    if (cached) {
      paint(cached);
      // The copy may be older than an edit made outside the app.
      void checkDisk([cached.path]);
      return;
    }

    setDocs((current) => {
      if (current.some((doc) => doc.path === nextPath)) return current;
      return upsertOpenDoc(
        current,
        stubOpenDoc(nextPath),
        nextPath,
        splitRef.current ? otherPath(splitRef.current) : undefined,
      );
    });
    noteOpenPath(nextPath);
    setEditing(true);
    setAskRange(null);
    expandToFile(nextPath);

    try {
      const file = await loadWorkspaceFile(
        sessionId,
        nextPath,
        () => api.workspaceFile(sessionId, nextPath),
        { reload },
      );
      const stillOpen = docsRef.current.some((doc) => doc.path === file.path);
      if (seq !== openSeq.current) {
        if (stillOpen) applyBuffer(file);
        return;
      }
      paint(file);
    } catch (err) {
      if (restore) {
        setDocs((current) => {
          const next = current.filter((doc) => doc.path !== nextPath);
          const fallback = next.at(-1)?.path ?? "";
          setActivePath((on) => (on === nextPath ? fallback : on));
          setSplit((currentSplit) => {
            if (!currentSplit) return currentSplit;
            const result = closeInGroup(currentSplit, currentSplit.focused, nextPath);
            return result.split;
          });
          if (fallback) pendingRestoreActive.current = fallback;
          return next;
        });
        return;
      }
      setDocs((current) => {
        const open = current.find((doc) => doc.path === nextPath);
        if (!open?.cold) return current;
        const next = current.filter((doc) => doc.path !== nextPath);
        setActivePath((on) => (on === nextPath ? (next.at(-1)?.path ?? "") : on));
        return next;
      });
      if (seq === openSeq.current) {
        setError(
          isUnreachableError(err)
            ? UNREACHABLE_ERROR
            : err instanceof Error
              ? err.message
              : "Could not open file",
        );
      }
    }
  }
  openFileRef.current = openFile;

  useEffect(() => {
    function applyOpenPr(detail: WorkspaceOpenPrDetail) {
      if (!detail || detail.sessionId !== sessionId) return;
      consumeWorkspaceOpenPr(sessionId);
      setPrComments(detail.comments);
      const focus = detail.focus;
      void (async () => {
        const files = detail.files.slice(0, 12);
        const focusPath = focus?.path;
        for (const path of files) {
          if (path === focusPath) continue;
          await openFileRef.current(path, undefined, false, true);
        }
        if (focusPath) {
          await openFileRef.current(focusPath, focus?.line, false, true);
        } else if (files[0]) {
          await openFileRef.current(files[0], undefined, false, true);
        }
      })();
    }
    const pending = consumeWorkspaceOpenPr(sessionId);
    if (pending) applyOpenPr(pending);
    function onOpenPr(event: Event) {
      applyOpenPr((event as CustomEvent<WorkspaceOpenPrDetail>).detail);
    }
    window.addEventListener(WORKSPACE_OPEN_PR_EVENT, onOpenPr);
    return () => window.removeEventListener(WORKSPACE_OPEN_PR_EVENT, onOpenPr);
  }, [sessionId]);

  function toggleHtmlView() {
    if (!active || (!isHtml && !isMd && !isSvg)) return;
    const next = active.htmlView === "browser" ? "source" : "browser";
    if (next === "source") setEditing(true);
    setDocs((current) =>
      current.map((doc) => (doc.path === active.path ? { ...doc, htmlView: next } : doc)),
    );
  }

  function saveDrafts() {
    const drafts: Record<string, EditorDraft> = {};
    for (const doc of docsRef.current) {
      if (isDirty(doc)) drafts[doc.path] = { content: doc.content, base: doc.diskTag };
    }
    saveEditorDrafts(sessionId, drafts);
  }

  useEffect(() => {
    window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(saveDrafts, 320);
    return () => window.clearTimeout(draftTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, sessionId]);

  useEffect(() => {
    return () => {
      window.clearTimeout(draftTimer.current);
      saveDrafts();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  /** Text of a file on disk, or null when it is gone. Undefined when it could not be read. */
  async function readDisk(path: string): Promise<WorkspaceFilePayload | null | undefined> {
    const seq = (diskSeq.current.get(path) ?? 0) + 1;
    diskSeq.current.set(path, seq);
    let file: WorkspaceFilePayload | null | undefined;
    try {
      file = await api.workspaceFile(sessionId, path);
    } catch (err) {
      file = err instanceof HttpError && err.status === 404 ? null : undefined;
    }
    // A save or a newer read since then makes this one stale.
    if (sessionRef.current !== sessionId || diskSeq.current.get(path) !== seq) return undefined;
    if (file) rememberWorkspaceFile(sessionId, file);
    return file;
  }

  /** Compare open files with the disk: reload clean ones, flag ones with unsaved edits. */
  async function checkDisk(paths?: string[]) {
    const targets = docsRef.current.filter(
      (doc) => isTextDoc(doc) && !doc.cold && (!paths || paths.includes(doc.path)),
    );
    await Promise.all(
      targets.map(async ({ path, diskTag }) => {
        const file = saveChains.current.has(path) ? undefined : await readDisk(path);
        // A save that ran meanwhile makes this read stale. Look again once it is done.
        if (saveChains.current.has(path)) {
          recheck.current.add(path);
          return;
        }
        if (file === undefined) return;
        setDocs((current) =>
          current.map((doc) =>
            doc.path === path && !doc.cold && doc.diskTag === diskTag
              ? syncDocWithDisk(doc, file?.content ?? null)
              : doc,
          ),
        );
      }),
    );
  }

  /** Take in files the agent just wrote, remembering what they looked like before. */
  async function noteAgentPaths(paths: string[]) {
    for (const path of paths) {
      if (agentBefore.current.has(path)) continue;
      const open = docsRef.current.find((doc) => doc.path === path && !doc.cold);
      const cached = peekWorkspaceFile(sessionId, path)?.content;
      agentBefore.current.set(path, open?.original ?? (cached && toLf(cached)));
    }
    forgetWorkspaceFiles(sessionId, paths);
    await checkDisk(paths);
    for (const path of paths.slice(0, MAX_AGENT_READS)) {
      const file = peekWorkspaceFile(sessionId, path) ?? (await readDisk(path));
      if (sessionRef.current !== sessionId) return;
      if (!file || !agentBefore.current.has(path)) continue;
      // A file never opened here has no earlier copy, so git's version stands in.
      const before = agentBefore.current.get(path) ?? toLf(file.baseline ?? "");
      const after = toLf(file.content);
      setAgentEdits((current) => noteAgentEdit(current, path, { before, after }));
    }
  }

  function clearAgentEdits() {
    agentBefore.current.clear();
    setAgentEdits({});
  }

  function stepAgent(delta: 1 | -1) {
    const stops = agentChangeStops(
      agentEdits,
      (path) => docsRef.current.find((doc) => doc.path === path && !doc.cold)?.content,
    );
    const next = nextAgentChange(stops, { path: activePath, line: cursor.line }, delta);
    if (!next) return;
    setComparePath(null);
    void openFile(next.path, next.line);
  }

  useEffect(() => {
    function onChanged(event: Event) {
      const detail = (
        event as CustomEvent<{ sessionId?: string; paths?: string[]; agent?: boolean }>
      ).detail;
      if (detail?.sessionId && detail.sessionId !== sessionId) return;
      if (detail?.agent && detail.paths?.length) {
        void noteAgentPaths(detail.paths);
      } else {
        forgetWorkspaceFiles(sessionId, detail?.paths);
        void checkDisk(detail?.paths);
      }
      void refresh();
      void loadGit();
    }
    // Edits made in another app show up when the person comes back to this one.
    function onFocus() {
      if (visible) void checkDisk();
    }
    window.addEventListener("locus:workspace-changed", onChanged);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("locus:workspace-changed", onChanged);
      window.removeEventListener("focus", onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, gitDest, visible]);

  async function refreshBranches() {
    if (typeof api.workspaceGitBranches !== "function") return;
    try {
      const listed = await api.workspaceGitBranches(sessionId, gitDest);
      setBranches(listed.branches);
      setRemotes(listed.remotes ?? []);
    } catch {
      setBranches([]);
    }
  }

  function applyGit(next: WorkspaceGitStatus) {
    setGit(next);
    if (next.dest) setGitDest(next.dest);
    void refreshBranches();
  }

  function destForRel(rel: string): string | undefined {
    return matchGitDest(rel, git?.dests ?? [])?.dest ?? gitDest ?? git?.dest;
  }

  async function loadGit() {
    if (typeof api.workspaceGit !== "function") return;
    try {
      const next = await api.workspaceGit(sessionId, gitDest);
      setGit(next);
      if (gitDest === undefined && next.dest) setGitDest(next.dest);
    } catch {
      setGit(null);
    }
    await refreshBranches();
  }

  useEffect(() => {
    if (!visible) return;
    void loadGit();
    const id = setInterval(() => void loadGit(), 8000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, visible, gitDest]);

  useEffect(() => {
    inlineAiSeq.current += 1;
    inlineAiRef.current = null;
    setInlineAi(null);
    for (const pane of panes.current) pane?.track(null);
  }, [activePath, split?.focused]);

  useEffect(() => {
    if (!activePath || isImage || isPdf || showPanePreview) {
      setDiagnostics([]);
      setOutline([]);
      setSignature(null);
      return;
    }
    if (typeof api.workspaceInspect !== "function") return;
    const path = activePath;
    const text = content;
    const timer = window.setTimeout(() => {
      void api
        .workspaceInspect(sessionId, {
          path,
          content: text,
          line: Math.max(0, cursor.line - 1),
          character: Math.max(0, cursor.col - 1),
        })
        .then((res) => {
          if (path !== activePath) return;
          setDiagnostics(res.diagnostics ?? []);
          setOccurs(res.highlights ?? []);
          setMissingServer(res.missingServer ?? null);
          const help = res.signature;
          if (!help?.label) {
            setSignature(null);
            return;
          }
          const editor = editorPane.current;
          const offset = editor?.selectionStart ?? 0;
          const place = editor && popupAt(editor, offset, 480);
          setSignature(place ? { help, offset, place } : null);
        })
        .catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [sessionId, activePath, content, cursor.line, cursor.col, isImage, isPdf, showPanePreview]);

  useEffect(() => {
    if (!activePath || isImage || isPdf || typeof api.workspaceOutline !== "function") {
      setOutline([]);
      return;
    }
    const path = activePath;
    const text = content;
    const timer = window.setTimeout(() => {
      void api
        .workspaceOutline(sessionId, { path, content: text })
        .then((res) => {
          if (path === activePath) setOutline(res.items ?? []);
        })
        .catch(() => setOutline([]));
    }, 360);
    return () => window.clearTimeout(timer);
  }, [sessionId, activePath, content, isImage, isPdf]);

  useEffect(() => {
    if (!activePath || typeof api.workspaceIndent !== "function") {
      setConfigIndent(null);
      setTabSize(2);
      return;
    }
    const path = activePath;
    void api
      .workspaceIndent(sessionId, path)
      .then((row) => {
        if (path !== activePath) return;
        setConfigIndent(row?.indent ?? null);
        if (row?.tabSize) setTabSize(row.tabSize);
      })
      .catch(() => {
        setConfigIndent(null);
      });
  }, [sessionId, activePath]);

  useEffect(() => {
    if (typeof api.workspaceProblems !== "function") return;
    const files = docs
      .filter((doc) => isTextDoc(doc) && !doc.cold)
      .slice(0, 24)
      .map((doc) => ({ path: doc.path, content: doc.content }));
    if (!files.length) {
      setAllProblems([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void api
        .workspaceProblems(sessionId, files)
        .then((res) => setAllProblems(res.diagnostics ?? []))
        .catch(() => undefined);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [sessionId, docs]);

  useEffect(() => {
    if (typeof api.workspaceDebug !== "function") return;
    void api
      .workspaceDebug(sessionId)
      .then((row) => setDebug(row))
      .catch(() => undefined);
  }, [sessionId]);

  const debugLive = debug?.status === "running" || debug?.status === "paused";
  useEffect(() => {
    if (!debugLive) return;
    let cancelled = false;
    const id = window.setInterval(() => {
      void api
        .workspaceDebug(sessionId)
        .then((row) => {
          if (cancelled) return;
          setDebug((current) => (JSON.stringify(current) === JSON.stringify(row) ? current : row));
        })
        .catch(() => undefined);
    }, DEBUG_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [sessionId, debugLive]);

  const pausedFrame = debug?.status === "paused" ? debug.stack[0] : undefined;
  const pausedAt = pausedFrame ? `${pausedFrame.path}:${pausedFrame.line}` : "";
  useEffect(() => {
    // Follow the program, but only into files that are in this workspace.
    if (!pausedFrame || !entriesRef.current.some((row) => row.path === pausedFrame.path)) return;
    void openFile(pausedFrame.path, pausedFrame.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pausedAt]);

  async function toggleBreakpoint(path: string, line: number) {
    if (!path || typeof api.workspaceDebugBreakpoints !== "function") return;
    try {
      setDebug(await api.workspaceDebugBreakpoints(sessionId, { path, line }));
    } catch (err) {
      setError(errorText(err, "Could not set the breakpoint"));
    }
  }

  async function runDebug(action: DebugAction) {
    setDebugBusy(true);
    setDebugError(null);
    try {
      if (action !== "start") {
        setDebug(await api.workspaceDebugCommand(sessionId, action));
        return;
      }
      if (!activePath) return;
      // The debugger runs the file on disk.
      if (dirty && !(await saveDoc(activePath))) {
        setDebugError(`Save ${activePath} before launching it.`);
        return;
      }
      setDebug(await api.workspaceDebugStart(sessionId, activePath));
    } catch (err) {
      setDebugError(errorText(err, "The debugger did not respond"));
    } finally {
      setDebugBusy(false);
    }
  }

  async function installServer(server: WorkspaceMissingServer) {
    const needs = `Completions, errors and Go to Definition for this file need ${server.name}.`;
    if (!server.install) {
      await askAlert({
        title: `${server.name} is not installed`,
        body: `${needs} Install it and make sure it is on the PATH of the machine running Locus.`,
      });
      return;
    }
    // Only a Host workspace has a terminal on the machine that runs the language server.
    const here = Boolean(dock) && !remote;
    const ok = await askConfirm({
      title: `Install ${server.name}?`,
      body: here
        ? `${needs} This runs in the workspace terminal: ${server.install}`
        : `${needs} Run this on the machine running Locus: ${server.install}`,
      confirmLabel: here ? "Install" : "Copy command",
    });
    if (!ok) return;
    if (here) requestWorkspaceTerminalRun(server.install);
    else await navigator.clipboard.writeText(server.install).catch(() => undefined);
  }

  useEffect(() => {
    if (!activePath || typeof api.workspaceBlame !== "function") {
      setBlame(null);
      return;
    }
    const path = activePath;
    const line = cursor.line;
    const timer = window.setTimeout(() => {
      void api
        .workspaceBlame(sessionId, path, line)
        .then((row) => {
          if (path !== activePath) return;
          setBlame(row ? `${row.author} ${row.sha.slice(0, 7)}` : null);
        })
        .catch(() => setBlame(null));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [sessionId, activePath, cursor.line]);

  function applyFormatted(next: string) {
    const at = Math.min(editorPane.current?.selectionStart ?? 0, next.length);
    applyEdit({ text: next, start: at, end: at });
  }

  async function formatActive() {
    if (!active || typeof api.workspaceFormat !== "function") return;
    try {
      const res = await api.workspaceFormat(sessionId, {
        path: active.path,
        content: active.content,
      });
      if (currentText(active.path) !== active.content) return;
      if (res.content !== active.content) applyFormatted(res.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not format");
    }
  }

  async function organizeActive() {
    if (!active || typeof api.workspaceOrganize !== "function") return;
    try {
      const res = await api.workspaceOrganize(sessionId, {
        path: active.path,
        content: active.content,
      });
      if (currentText(active.path) !== active.content) return;
      if (res.content !== active.content) applyFormatted(res.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not organize imports");
    }
  }

  function editorInspectPos() {
    const ta = editorPane.current;
    if (ta) {
      const loc = offsetToLineCol(ta.value, ta.selectionStart);
      return { line: Math.max(0, loc.line - 1), character: Math.max(0, loc.col - 1) };
    }
    return { line: Math.max(0, cursor.line - 1), character: Math.max(0, cursor.col - 1) };
  }

  async function gotoDefinition() {
    await gotoInspected("definition");
  }

  async function gotoTypeDefinition() {
    await gotoInspected("typeDefinition");
  }

  async function gotoImplementation() {
    await gotoInspected("implementation");
  }

  async function gotoInspected(kind: "definition" | "typeDefinition" | "implementation") {
    if (!active || typeof api.workspaceInspect !== "function") return;
    try {
      const res = await api.workspaceInspect(sessionId, {
        path: active.path,
        content: active.content,
        ...editorInspectPos(),
      });
      const loc = res[kind];
      if (loc) await openFile(loc.path, loc.line + 1);
    } catch {
      /* no location */
    }
  }

  async function renameSymbol() {
    if (!active || typeof api.workspaceRename !== "function") return;
    const ta = editorPane.current;
    setNameForm({
      kind: "symbol",
      value: wordAtOffset(active.content, ta?.selectionStart ?? 0),
    });
  }

  async function submitNameForm() {
    if (!nameForm) return;
    const nextName = nameForm.value.trim();
    if (!nextName) {
      setNameForm(null);
      return;
    }
    if (nameForm.kind === "path") {
      const from = nameForm.from ?? "";
      setNameForm(null);
      await renamePath(from, nextName);
      return;
    }
    if (!active || typeof api.workspaceRename !== "function") {
      setNameForm(null);
      return;
    }
    setNameForm(null);
    try {
      const res = await api.workspaceRename(sessionId, {
        path: active.path,
        content: active.content,
        ...editorInspectPos(),
        newName: nextName,
      });
      await applyFiles(res.files ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename");
    }
  }

  function revertHunk(index: number) {
    if (!active || active.baseline === undefined) return;
    const next = revertNthChangeHunk(active.baseline, active.content, index);
    applyEdit({ text: next, start: 0, end: 0 });
  }

  function rejectAllHunks() {
    if (!active || active.baseline === undefined) return;
    applyEdit({ text: active.baseline, start: 0, end: 0 });
  }

  async function acceptAllHunks() {
    if (!active) return;
    setDocs((current) =>
      current.map((doc) => (doc.path === active.path ? { ...doc, baseline: doc.content } : doc)),
    );
    if (typeof api.workspaceGitStage === "function") {
      try {
        const dest = destForRel(active.path);
        const next = dest
          ? await api.workspaceGitStage(sessionId, [active.path], false, dest)
          : await api.workspaceGitStage(sessionId, [active.path]);
        setGit(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not accept");
      }
    }
  }

  async function acceptHunk(index: number) {
    if (!active || typeof api.workspaceGitHunks !== "function") return;
    try {
      const dest = destForRel(active.path);
      const res = dest
        ? await api.workspaceGitHunks(sessionId, active.path, dest)
        : await api.workspaceGitHunks(sessionId, active.path);
      const hunk = (res.items ?? []).filter((row) => !row.staged)[index];
      if (!hunk) return;
      const next = dest
        ? await api.workspaceGitHunk(sessionId, hunk.patch, false, dest)
        : await api.workspaceGitHunk(sessionId, hunk.patch);
      setGit(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept hunk");
    }
  }

  async function resolveConflicts(side: "ours" | "theirs") {
    if (!active) return;
    const { path } = active;
    if (hasConflictMarkers(active.content)) {
      const next = resolveConflictMarkers(active.content, side);
      applyEdit({ text: next, start: 0, end: 0 });
      await saveDoc(path, { format: false });
      return;
    }
    if (typeof api.workspaceGitConflict !== "function") return;
    try {
      const dest = destForRel(active.path);
      const status = dest
        ? await api.workspaceGitConflict(sessionId, active.path, side, dest)
        : await api.workspaceGitConflict(sessionId, active.path, side);
      setGit(status);
      await takeDisk(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resolve conflict");
    }
  }

  async function promoteFolder() {
    if (typeof api.promoteIdeToDocker !== "function") return;
    const runtime = store?.state.dockerKind === "docker" ? "docker" : "host";
    if (
      !(await askConfirm({
        title: runtime === "docker" ? "Create a Docker agent?" : "Create a Host agent?",
        body:
          runtime === "docker"
            ? "Create a Docker agent from this folder?"
            : "Docker is not available. Create a Host agent from this folder?",
        confirmLabel: "Create",
      }))
    ) {
      return;
    }
    setPromoting(true);
    try {
      const session = await api.promoteIdeToDocker(sessionId, runtime);
      onPromoted?.(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not promote this folder");
    } finally {
      setPromoting(false);
    }
  }

  function askAboutFile() {
    if (!active || isImage || isPdf || !onAskAgent) return;
    const range = askRange && askRange.end > askRange.start ? askRange : null;
    const picked = range
      ? offsetsToLines(active.content, range.start, range.end)
      : {
          startLine: 1,
          endLine: Math.max(1, active.content.split("\n").length),
          text: active.content.slice(0, 4_000),
        };
    if (range && !picked.text.trim()) return;
    onAskAgent(
      formatFileComment({
        path: active.path,
        startLine: picked.startLine,
        endLine: picked.endLine,
        text: picked.text,
      }),
    );
  }

  function closeInlineAi() {
    const wasOpen = inlineAiRef.current;
    inlineAiSeq.current += 1;
    inlineAiRef.current = null;
    setInlineAi(null);
    const editor = editorPane.current;
    if (!editor) return;
    const range = editor.tracked;
    editor.track(null);
    if (wasOpen && range && range.to > range.from) editor.setSelectionRange(range.from, range.to);
    editor.focus();
    rememberCursor(editor);
  }

  function openInlineAi() {
    const editor = editorPane.current;
    if (!editor || !active || active.cold || isImage || isPdf) return;
    setMenu(null);
    setCtxMenu(null);
    dismissHover();
    cancelGhost();
    let start = editor.selectionStart;
    let end = editor.selectionEnd;
    if (end <= start && askRange && askRange.end > askRange.start) {
      start = askRange.start;
      end = askRange.end;
      editor.setSelectionRange(start, end);
    }
    const next = { start, end, busy: false, error: null };
    inlineAiRef.current = next;
    inlineAiSeq.current += 1;
    setInlineAi(next);
    editor.track({ from: start, to: end, className: "workspace-occur inline-ai" });
    if (end > start) setAskRange({ start, end });
  }

  function acceptInlineAi() {
    const editor = editorPane.current;
    const proposal = inlineAiRef.current?.proposal;
    const range = editor?.tracked;
    if (!editor || !proposal || !range) return;
    const text = editor.value;
    if (text.slice(range.from, range.to) !== proposal.before) {
      setInlineAi((cur) =>
        cur ? { ...cur, error: "This code changed since. Reject it and ask again." } : cur,
      );
      return;
    }
    inlineAiSeq.current += 1;
    inlineAiRef.current = null;
    setInlineAi(null);
    editor.track(null);
    editor.applyEdit({
      text: text.slice(0, range.from) + proposal.text + text.slice(range.to),
      start: range.from,
      end: range.from + proposal.text.length,
    });
  }

  async function submitInlineAi(prompt: string, mode: InlineAiMode) {
    if (!inlineAi || !active || isImage || isPdf) return;
    const editor = editorPane.current;
    if (!editor) return;
    const contentNow = editor.value;
    const { from: start, to: end } = editor.tracked ?? { from: inlineAi.start, to: inlineAi.end };
    if (mode === "ask") {
      if (!onAskAgent) {
        setInlineAi((cur) => (cur ? { ...cur, error: "Chat is not available" } : cur));
        return;
      }
      const range = end > start ? { start, end } : null;
      const picked = range
        ? offsetsToLines(contentNow, range.start, range.end)
        : {
            startLine: 1,
            endLine: Math.max(1, contentNow.split("\n").length),
            text: contentNow.slice(0, 4_000),
          };
      onAskAgent(
        `${formatFileComment({
          path: active.path,
          startLine: picked.startLine,
          endLine: picked.endLine,
          text: picked.text,
        })}\n\n${prompt}`,
      );
      closeInlineAi();
      return;
    }
    if (typeof api.workspaceInlineEdit !== "function") {
      setInlineAi((cur) => (cur ? { ...cur, error: "Inline edits are not available" } : cur));
      return;
    }
    const seq = ++inlineAiSeq.current;
    setInlineAi((cur) => (cur ? { ...cur, busy: true, error: null } : cur));
    try {
      const res = await api.workspaceInlineEdit(sessionId, {
        path: active.path,
        content: contentNow,
        instruction: prompt,
        start,
        end,
      });
      if (seq !== inlineAiSeq.current) return;
      const range = editor.tracked;
      const now = editor.value;
      const before = contentNow.slice(start, end);
      if (!range || now.slice(range.from, range.to) !== before) {
        throw new Error("The code changed while the model was writing. Try again.");
      }
      if (res.text === before) throw new Error("The model suggested no change.");
      // Show whole lines, so an edit inside a line still reads as code.
      const lineStart = now.lastIndexOf("\n", range.from - 1) + 1;
      const lineEnd = now.indexOf("\n", range.to);
      const whole =
        now.slice(lineStart, range.from) +
        res.text +
        now.slice(range.to, lineEnd < 0 ? undefined : lineEnd);
      editor.track({ from: range.from, to: range.to, className: "workspace-ai-del" });
      setInlineAi((cur) =>
        cur
          ? {
              ...cur,
              busy: false,
              error: null,
              proposal: { text: res.text, before, html: highlightSource(whole, lang) },
            }
          : cur,
      );
    } catch (err) {
      if (seq !== inlineAiSeq.current) return;
      setInlineAi((cur) =>
        cur
          ? { ...cur, busy: false, error: err instanceof Error ? err.message : "Could not edit" }
          : cur,
      );
    }
  }

  function currentText(path: string): string | undefined {
    return docsRef.current.find((doc) => doc.path === path && !doc.cold)?.content;
  }

  function setText(path: string, text: string) {
    setDocs((current) =>
      current.map((doc) =>
        doc.path === path && doc.content !== text ? { ...doc, content: text } : doc,
      ),
    );
  }

  /** Put edited files into open buffers, or straight on disk when they are not open. */
  async function applyFiles(files: Array<{ path: string; content: string }>) {
    const closed = files.filter((file) => currentText(file.path) === undefined);
    for (const file of files) {
      if (!closed.includes(file)) setText(file.path, toLf(file.content));
    }
    const failed: string[] = [];
    for (const file of closed) {
      try {
        await api.saveWorkspaceFile(sessionId, file.path, file.content);
      } catch {
        failed.push(file.path);
      }
    }
    if (closed.length) {
      forgetWorkspaceFiles(
        sessionId,
        closed.map((file) => file.path),
      );
    }
    if (failed.length) setError(`Could not write ${failed.join(", ")}`);
  }

  type SaveOptions = {
    /** Write even if the file changed on disk. */
    force?: boolean;
    format?: boolean;
  };

  /** Write one buffer. Returns what went wrong, or null. */
  async function writeDoc(path: string, opts: SaveOptions): Promise<string | null> {
    const find = () => docsRef.current.find((doc) => doc.path === path && !doc.cold);
    const start = find();
    if (!start || !isTextDoc(start)) return null;
    let text = start.content;
    if (
      opts.format !== false &&
      editorFormatOnSave() &&
      typeof api.workspaceFormat === "function"
    ) {
      try {
        const formatted = await api.workspaceFormat(sessionId, { path, content: text });
        // Typing during the format wins. The result is for text that is no longer there.
        if (formatted.content && currentText(path) === text) {
          text = formatted.content;
          setText(path, text);
        }
      } catch {
        /* save it unformatted */
      }
    }
    if (sessionRef.current !== sessionId) return null;
    const doc = find();
    if (!doc) return null;
    text = doc.content;
    const raw = toDiskText(doc, text);
    const bump = () => diskSeq.current.set(path, (diskSeq.current.get(path) ?? 0) + 1);
    bump();
    try {
      await api.saveWorkspaceFile(sessionId, path, raw, opts.force ? undefined : doc.diskTag);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 409) {
        return errorText(err, "Could not save");
      }
      const file = await readDisk(path);
      if (file === undefined) return `${path} changed on disk`;
      setDocs((current) =>
        current.map((row) =>
          row.path === path ? syncDocWithDisk(row, file?.content ?? null) : row,
        ),
      );
      return find()?.conflict ? `${path} changed on disk` : null;
    }
    if (sessionRef.current !== sessionId) return null;
    bump();
    rememberWorkspaceFile(sessionId, {
      path,
      content: raw,
      mtime: new Date().toISOString(),
      baseline: doc.baseline,
    });
    setDocs((current) =>
      current.map((row) => (row.path === path && !row.cold ? markDocSaved(row, text) : row)),
    );
    return null;
  }

  /** Saves of one file run in order, so an older one cannot land last. */
  function queueSave(path: string, opts: SaveOptions): Promise<string | null> {
    const chains = saveChains.current;
    const run = (chains.get(path) ?? Promise.resolve()).then(() => writeDoc(path, opts));
    chains.set(path, run);
    return run.finally(() => {
      if (chains.get(path) !== run) return;
      chains.delete(path);
      if (recheck.current.delete(path)) void checkDisk([path]);
    });
  }

  async function saveDoc(path: string, opts: SaveOptions = {}): Promise<boolean> {
    setSaving(true);
    setError(null);
    const problem = await queueSave(path, opts);
    setSaving(false);
    void loadGit();
    if (!problem) return true;
    // The conflict bar explains itself.
    const conflicted = docsRef.current.find((doc) => doc.path === path)?.conflict;
    if (!conflicted || path !== activePath) setError(problem);
    return false;
  }

  function save() {
    if (!active || isImage || isPdf) return;
    void saveDoc(active.path);
  }

  /** Drop the buffer and take what is on disk. Undo in the editor brings the buffer back. */
  async function takeDisk(path: string) {
    const file = await readDisk(path);
    if (!file) {
      setError(`Could not read ${path}`);
      return;
    }
    const disk = fromDiskText(file.content);
    setComparePath(null);
    setDocs((current) =>
      current.map((doc) =>
        doc.path === path ? { ...doc, ...disk, content: disk.original, conflict: undefined } : doc,
      ),
    );
  }

  function closeTab(path: string, group?: 0 | 1) {
    const snapshot = { docs, activePath, split: splitRef.current };
    const currentSplit = splitRef.current;
    if (currentSplit) {
      const result = closeInGroup(currentSplit, group ?? currentSplit.focused, path);
      if (result.dropBuffer) {
        setDocs((current) => current.filter((item) => item.path !== path));
      }
      setSplit(result.split);
      setActivePath(result.active);
      showUndoNotice(`Closed ${path}`, () => {
        setDocs(snapshot.docs);
        setActivePath(snapshot.activePath);
        setSplit(snapshot.split);
      });
      return;
    }
    const next = docs.filter((item) => item.path !== path);
    setDocs(next);
    if (activePath === path) setActivePath(next.at(-1)?.path ?? "");
    showUndoNotice(`Closed ${path}`, () => {
      setDocs(snapshot.docs);
      setActivePath(snapshot.activePath);
      setSplit(snapshot.split);
    });
  }

  async function saveAll() {
    const paths = docsRef.current.filter(isDirty).map((doc) => doc.path);
    if (!paths.length) return;
    setSaving(true);
    setError(null);
    const failed: string[] = [];
    for (const path of paths) {
      const problem = await queueSave(path, { format: false });
      if (problem) failed.push(problem.includes(path) ? problem : `${path}: ${problem}`);
    }
    setSaving(false);
    if (failed.length) {
      setError(
        `Saved ${paths.length - failed.length} of ${paths.length} files. ${failed.join(". ")}`,
      );
    }
    void loadGit();
  }

  function closeOthers() {
    if (!activePath) return;
    const snapshot = { docs, activePath, split: splitRef.current };
    const currentSplit = splitRef.current;
    if (currentSplit) {
      setSplit(closeOthersInFocused(currentSplit));
      showUndoNotice("Closed other tabs", () => {
        setDocs(snapshot.docs);
        setActivePath(snapshot.activePath);
        setSplit(snapshot.split);
      });
      return;
    }
    const keep = docs.find((doc) => doc.path === activePath);
    if (!keep) return;
    setDocs([keep]);
    showUndoNotice("Closed other tabs", () => {
      setDocs(snapshot.docs);
      setActivePath(snapshot.activePath);
      setSplit(snapshot.split);
    });
  }

  function closeSaved() {
    const currentSplit = splitRef.current;
    if (currentSplit) {
      const dirty = new Set(
        docs
          .filter(
            (doc) => doc.kind !== "image" && doc.kind !== "pdf" && doc.content !== doc.original,
          )
          .map((doc) => doc.path),
      );
      const result = closeSavedInFocused(currentSplit, dirty);
      if (result.drop.length) {
        setDocs((current) => current.filter((doc) => !result.drop.includes(doc.path)));
      }
      setSplit(result.split);
      setActivePath(result.active);
      return;
    }
    const next = docs.filter((doc) => doc.path === activePath || doc.content !== doc.original);
    setDocs(next);
    if (!next.some((doc) => doc.path === activePath)) setActivePath(next.at(-1)?.path ?? "");
  }

  function toggleWrap() {
    saveFlag(WRAP_KEY, !wrap);
    setWrap(!wrap);
  }

  function toggleBlame() {
    saveFlag(BLAME_KEY, !showBlame);
    setShowBlame(!showBlame);
  }

  function toggleAiTab() {
    saveFlag(AI_TAB_KEY, !aiTab);
    setAiTab(!aiTab);
    setAiTabError(null);
    cancelGhost();
  }

  function cancelGhost() {
    window.clearTimeout(ghostTimer.current);
    ghostCall.current?.abort();
    ghostCall.current = null;
    editorPane.current?.setGhost(null);
  }

  /** Ask for a suggestion once typing pauses. Text that already matches one keeps it. */
  function scheduleGhost(editor: CodeEditorHandle, path: string) {
    if (!aiTab || aiTabError || typeof api.workspaceInlineComplete !== "function") return;
    window.clearTimeout(ghostTimer.current);
    ghostCall.current?.abort();
    if (editor.ghost) return;
    ghostTimer.current = window.setTimeout(() => {
      void requestGhost(editor, path);
    }, GHOST_WAIT_MS);
  }

  async function requestGhost(editor: CodeEditorHandle, path: string) {
    const content = editor.value;
    const offset = editor.selectionStart;
    const ready = () =>
      editor === editorPane.current &&
      !menuRef.current &&
      !inlineAiRef.current &&
      editor.selectionStart === offset &&
      editor.selectionEnd === offset;
    if (!ready()) return;
    const call = new AbortController();
    ghostCall.current = call;
    try {
      const res = await api.workspaceInlineComplete(
        sessionId,
        { path, content, offset },
        call.signal,
      );
      if (call.signal.aborted || !res.text || !ready() || editor.value !== content) return;
      editor.setGhost({ at: offset, text: toLf(res.text) });
    } catch (err) {
      // Stop asking until the person says to go on, so a broken provider is not called per pause.
      if (!call.signal.aborted) setAiTabError(errorText(err, "The model did not answer"));
    }
  }

  function openSearch() {
    const editor = editorPane.current;
    const picked = editor?.value.slice(editor.selectionStart, editor.selectionEnd) ?? "";
    setSearchSeed((current) => ({
      text: picked && !picked.includes("\n") ? picked : undefined,
      key: current.key + 1,
    }));
    setPanel("search");
  }

  function toggleMinimap() {
    setShowMinimap((current) => {
      const next = !current;
      applyEditorPrefs(editorFontSizePx(), editorFormatOnSave(), next);
      const config = store?.state.config;
      if (config) {
        void api
          .saveConfig({ ...config, showMinimap: next })
          .then((saved) => store.dispatch({ type: "config", config: saved }))
          .catch(() => undefined);
      }
      return next;
    });
  }

  function rememberCursor(editor: CodeEditorHandle) {
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const row = editor.view.state.doc.lineAt(start);
    const next = { line: row.number, col: start - row.from + 1 };
    setCursor((cur) => (cur.line === next.line && cur.col === next.col ? cur : next));
    const pinned = inlineAiRef.current;
    if (pinned && pinned.end > pinned.start) {
      setAskRange((cur) =>
        cur?.start === pinned.start && cur.end === pinned.end
          ? cur
          : { start: pinned.start, end: pinned.end },
      );
      return;
    }
    setAskRange((cur) => {
      if (end > start) return cur?.start === start && cur.end === end ? cur : { start, end };
      return cur ? null : cur;
    });
  }

  /** Change the open file as one undo step, even while its diff is showing. */
  function applyEdit(next: { text: string; start: number; end: number }) {
    const editor = editorPane.current;
    if (editor) editor.applyEdit(next);
    else setText(activePath, next.text);
  }

  function onPaneChange(path: string, text: string, editor: CodeEditorHandle, typed: boolean) {
    setText(path, text);
    if (editor !== editorPane.current) return;
    if (typed || menuRef.current) scheduleComplete(text, editor.selectionStart, false);
    if (typed) scheduleGhost(editor, path);
  }

  useLayoutEffect(() => {
    const editor = editorPane.current;
    if (editor) rememberCursor(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, active?.cold, split?.focused]);

  function applyMenuItem(item: CompletionItem) {
    const ta = editorPane.current;
    if (!ta) return;
    setMenu(null);
    applyEdit(applyCompletion(ta.value, ta.selectionStart, item, indent, activePath, lang));
    const extras = (item.additionalEdits ?? []).filter(
      (edit) => edit.path && edit.path !== activePath,
    );
    if (!extras.length) return;
    const grouped = new Map<string, typeof extras>();
    for (const edit of extras) {
      const path = edit.path!;
      const list = grouped.get(path) ?? [];
      list.push(edit);
      grouped.set(path, list);
    }
    setDocs((current) => {
      let next = current;
      for (const [path, list] of grouped) {
        const open = next.find((doc) => doc.path === path);
        if (!open || open.cold) continue;
        let text = open.content;
        const ordered = [...list].sort(
          (a, b) => b.startLine - a.startLine || b.startCharacter - a.startCharacter,
        );
        for (const edit of ordered) {
          const start = offsetAtLineCol(text, edit.startLine, edit.startCharacter);
          const end = offsetAtLineCol(text, edit.endLine, edit.endCharacter);
          text = text.slice(0, start) + edit.newText + text.slice(end);
        }
        next = next.map((doc) => (doc.path === path ? { ...doc, content: text } : doc));
      }
      return next;
    });
  }

  function scheduleComplete(text: string, offset: number, forced: boolean) {
    if (!activePath || isImage || isPdf || showDiff || showPanePreview) return;
    if (!shouldAutoComplete(text, offset, forced, lang)) {
      setMenu(null);
      return;
    }
    window.clearTimeout(completeTimer.current);
    const wait = forced ? 0 : 180;
    const path = activePath;
    const fileLang = lang;
    completeTimer.current = window.setTimeout(() => {
      void runComplete(text, offset, forced, path, fileLang);
    }, wait);
  }

  async function runComplete(
    text: string,
    offset: number,
    forced: boolean,
    path: string,
    fileLang: string,
  ) {
    const seq = (completeSeq.current += 1);
    const local = completeAt({
      text,
      offset,
      lang: fileLang,
      extraWords: extraWordsRef.current,
      indent,
      forced,
    });
    const show = (items: CompletionItem[]) => {
      const editor = editorPane.current;
      const place = editor && popupAt(editor, offset, 360);
      setMenu(place && items.length ? { items, index: 0, offset, place } : null);
    };
    if (local.length) show(local);
    let remote: CompletionItem[] = [];
    try {
      const { line, col } = offsetToLineCol(text, offset);
      const res = await api.workspaceComplete(sessionId, {
        path,
        content: text,
        line: line - 1,
        character: col - 1,
      });
      remote = (res.items ?? []).map(fromRemoteCompletion);
    } catch {
      remote = [];
    }
    if (seq !== completeSeq.current || path !== activePath) return;
    show(mergeCompletions(remote, local));
  }

  function jumpFind(delta: number) {
    if (!findHits.length) return;
    const next = (findIndex + delta + findHits.length) % findHits.length;
    setFindIndex(next);
    const hit = findHits[next];
    if (hit) editorPane.current?.reveal(hit.from, hit.to);
  }

  function replaceCurrent() {
    const hit = findHits[Math.min(findIndex, findHits.length - 1)];
    const editor = editorPane.current;
    if (!hit || !editor) return;
    const insert = replacementFor(hit, replaceQuery, findOptions.regex);
    editor.view.dispatch({
      changes: { from: hit.from, to: hit.to, insert },
      selection: { anchor: hit.from + insert.length },
      userEvent: "input.replace",
      scrollIntoView: true,
    });
  }

  function replaceAll() {
    const text = replaceEvery(content, findQuery, replaceQuery, findOptions);
    const at = Math.min(editorPane.current?.selectionStart ?? 0, text.length);
    applyEdit({ text, start: at, end: at });
  }

  function openFind() {
    setFindOpen(true);
    const ta = editorPane.current;
    if (ta && ta.selectionEnd > ta.selectionStart) {
      setFindQuery(content.slice(ta.selectionStart, ta.selectionEnd));
      const at = ta.selectionStart;
      const hits = findMatches(content, content.slice(at, ta.selectionEnd), findOptions).matches;
      setFindIndex(
        Math.max(
          0,
          hits.findIndex((hit) => hit.from === at),
        ),
      );
    }
    queueMicrotask(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  }

  function parentDir(): string {
    if (!activePath) return "";
    const slash = activePath.lastIndexOf("/");
    return slash < 0 ? "" : activePath.slice(0, slash);
  }

  async function createFile(fromDir?: string) {
    const name = await askPrompt({
      title: "New file",
      value: suggestedChildPath(fromDir ?? parentDir(), "untitled.ts"),
    });
    if (!name) return;
    const path = name.replace(/^\/+/, "").trim();
    if (!path) return;
    setError(null);
    try {
      await api.saveWorkspaceFile(sessionId, path, "");
      await refresh();
      await openFile(path);
      setEditing(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create file");
    }
  }

  async function createFolder(fromDir?: string) {
    const name = await askPrompt({
      title: "New folder",
      value: suggestedChildPath(fromDir ?? parentDir(), "src"),
    });
    if (!name) return;
    const path = name.replace(/^\/+/, "").trim();
    if (!path) return;
    setError(null);
    try {
      await api.mkdirWorkspace(sessionId, path);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create folder");
    }
  }

  async function removePath(path: string) {
    if (
      !(await askConfirm({
        title: `Delete ${path}?`,
        body: "This cannot be undone.",
        confirmLabel: "Delete",
        danger: true,
      }))
    )
      return;
    setError(null);
    try {
      await api.deleteWorkspaceFile(sessionId, path);
      forgetWorkspaceFiles(sessionId, [path]);
      editorMemory.current.delete(path);
      setDocs((current) => {
        const next = current.filter((item) => item.path !== path);
        setActivePath((on) => (on === path ? (next.at(-1)?.path ?? "") : on));
        return next;
      });
      setSplit((current) => {
        if (!current) return current;
        const left = closeInGroup(current, 0, path);
        if (!left.split) return left.split;
        return closeInGroup(left.split, 1, path).split;
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete");
    }
  }

  async function renamePath(from: string, toRaw: string) {
    if (typeof api.renameWorkspacePath !== "function") return;
    const to = toRaw.replace(/^\/+/, "").trim();
    if (!from || !to || from === to) return;
    setError(null);
    try {
      const res = await api.renameWorkspacePath(sessionId, from, to);
      const dest = res.path;
      for (const editor of panes.current) editor?.rename(from, dest);
      remapPathKeys(editorMemory.current, from, dest);
      forgetWorkspaceFiles(sessionId);
      setDocs((current) =>
        current.map((doc) => ({ ...doc, path: remapWorkspacePath(doc.path, from, dest) })),
      );
      setActivePath((on) => remapWorkspacePath(on, from, dest));
      setSplit((current) => (current ? remapSplitPath(current, from, dest) : current));
      setExpanded((current) => {
        const next = new Set<string>();
        for (const path of current) next.add(remapWorkspacePath(path, from, dest));
        return commitExpanded(next);
      });
      expandToFile(dest);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename");
    }
  }

  async function findReferences() {
    if (!active || typeof api.workspaceReferences !== "function") return;
    try {
      const res = await api.workspaceReferences(sessionId, {
        path: active.path,
        content: active.content,
        ...editorInspectPos(),
      });
      setRefs(res.items ?? []);
    } catch {
      setRefs([]);
    }
    setPanel("references");
  }

  function dismissHover() {
    hoverSeq.current += 1;
    window.clearTimeout(hoverTimer.current);
    setHover(null);
  }

  async function requestFixes() {
    if (!active || typeof api.workspaceFix !== "function") return;
    try {
      const res = await api.workspaceFix(sessionId, {
        path: active.path,
        content: active.content,
        ...editorInspectPos(),
      });
      setFixes(res.items ?? []);
    } catch {
      setFixes([]);
    }
  }

  async function editorCopy() {
    const ta = editorPane.current;
    if (!ta || ta.selectionEnd <= ta.selectionStart) return;
    try {
      await navigator.clipboard.writeText(ta.value.slice(ta.selectionStart, ta.selectionEnd));
    } catch {
      /* clipboard unavailable */
    }
  }

  async function editorCut() {
    const ta = editorPane.current;
    if (!ta || ta.selectionEnd <= ta.selectionStart) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    try {
      await navigator.clipboard.writeText(ta.value.slice(start, end));
    } catch {
      /* still cut locally */
    }
    applyEdit({ text: ta.value.slice(0, start) + ta.value.slice(end), start, end: start });
  }

  async function editorPaste() {
    const ta = editorPane.current;
    if (!ta) return;
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const next = ta.value.slice(0, start) + text + ta.value.slice(end);
    const at = start + text.length;
    applyEdit({ text: next, start: at, end: at });
  }

  function editorSelectAll() {
    const ta = editorPane.current;
    if (!ta) return;
    ta.select();
    rememberCursor(ta);
  }

  function runEditorAction(action: () => void) {
    if (ctxMenu?.kind === "editor") {
      const ta = editorPane.current;
      if (ta) {
        ta.setSelectionRange(ctxMenu.start, ctxMenu.end);
        rememberCursor(ta);
      }
    }
    setCtxMenu(null);
    action();
  }

  function applyFix(action: { files: Array<{ path: string; content: string }> }) {
    setFixes(null);
    void applyFiles(action.files);
  }

  async function onEditorKey(e: globalThis.KeyboardEvent, ta: CodeEditorHandle) {
    const meta = e.metaKey || e.ctrlKey;
    if (hover && e.key !== "Shift" && e.key !== "Control" && e.key !== "Alt" && e.key !== "Meta") {
      dismissHover();
    }
    if (ctxMenu && e.key === "Escape") {
      e.preventDefault();
      setCtxMenu(null);
      return;
    }
    if (inlineAi?.proposal && e.key === "Enter" && meta) {
      e.preventDefault();
      acceptInlineAi();
      return;
    }
    if (inlineAi && e.key === "Escape") {
      e.preventDefault();
      closeInlineAi();
      return;
    }
    if (matchModKey(e, "k", true)) {
      e.preventDefault();
      e.stopPropagation();
      openInlineAi();
      return;
    }
    if (menu) {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenu(null);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMenu((current) =>
          current ? { ...current, index: (current.index + 1) % current.items.length } : current,
        );
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMenu((current) =>
          current
            ? {
                ...current,
                index: (current.index - 1 + current.items.length) % current.items.length,
              }
            : current,
        );
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !meta && !e.altKey)) {
        e.preventDefault();
        const item = menu.items[menu.index];
        if (item) applyMenuItem(item);
        return;
      }
    }
    if (e.ctrlKey && e.key === " ") {
      e.preventDefault();
      scheduleComplete(ta.value, ta.selectionStart, true);
      return;
    }
    if (matchModKey(e, "s")) {
      e.preventDefault();
      e.stopPropagation();
      save();
      return;
    }
    if (e.key === "F12") {
      e.preventDefault();
      if (e.altKey) void gotoTypeDefinition();
      else if (meta) void gotoImplementation();
      else if (e.shiftKey) void findReferences();
      else void gotoDefinition();
      return;
    }
    if (e.key === "F2") {
      e.preventDefault();
      void renameSymbol();
      return;
    }
    if (e.altKey && e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      void formatActive();
      return;
    }
    if (e.altKey && e.shiftKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void organizeActive();
      return;
    }
    if (matchModKey(e, ".")) {
      e.preventDefault();
      void requestFixes();
      return;
    }
    if (matchModKey(e, "s", true)) {
      e.preventDefault();
      void saveAll();
      return;
    }
    if (matchModKey(e, "w")) {
      e.preventDefault();
      e.stopPropagation();
      void closeTab(activePath);
      return;
    }
    if (matchModKey(e, "f", true)) {
      e.preventDefault();
      e.stopPropagation();
      openSearch();
      return;
    }
    if (matchModKey(e, "f") || matchModKey(e, "h")) {
      e.preventDefault();
      e.stopPropagation();
      openFind();
      return;
    }
    if (matchModKey(e, "g")) {
      e.preventDefault();
      e.stopPropagation();
      const raw = await askPrompt({ title: "Go to line", value: String(cursor.line) });
      const line = Number.parseInt(raw ?? "", 10);
      if (!Number.isFinite(line) || line < 1) return;
      ta.scrollToLine(line);
      ta.focus();
      return;
    }
  }

  function commitExpanded(next: Set<string>) {
    saveExplorerExpanded(sessionId, next);
    return next;
  }

  function expandToFile(path: string) {
    const parts = path.split("/");
    if (parts.length < 2) return;
    setExpanded((current) => {
      const next = new Set(current);
      for (let i = 1; i < parts.length; i += 1) next.add(parts.slice(0, i).join("/"));
      return commitExpanded(next);
    });
  }

  function toggleDir(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return commitExpanded(next);
    });
  }

  const emptyWorkspace = treeReady && entries.length === 0 && changes.length === 0;
  const indexing = indexProgress?.status === "building";
  const indexScanned = indexProgress?.scanned ?? 0;
  const indexPct = indexing
    ? Math.max(6, Math.min(92, Math.round((indexScanned / 20_000) * 100)))
    : 0;
  const otherSplitPath = split ? otherPath(split) : "";
  const otherDiagnostics = useMemo(
    () =>
      otherSplitPath ? allProblems.filter((row) => row.path === otherSplitPath) : EMPTY_DIAGNOSTICS,
    [allProblems, otherSplitPath],
  );
  const agentPaths = Object.keys(agentEdits);
  const splitPercent = split ? Math.round(split.frac * 100) : 50;

  function renderTabs(
    paths: string[],
    selected: string,
    group?: 0 | 1,
    listRef?: RefObject<HTMLDivElement | null>,
  ) {
    return (
      <WorkspaceEditorTabs
        paths={paths}
        selected={selected}
        docs={docs}
        group={group}
        listRef={listRef}
        stubDoc={stubOpenDoc}
        onOpen={(path, cold) => {
          noteOpenPath(path, group);
          setEditing(true);
          if (cold) void openFile(path);
          else expandToFile(path);
        }}
        onClose={(path) => {
          void closeTab(path, group);
        }}
      />
    );
  }

  function renderChrome() {
    return (
      <>
        {activePath && outline.length ? (
          <nav className="workspace-outline" aria-label="File outline">
            {activePath.split("/").map((part, i, parts) => {
              const folder = parts.slice(0, i + 1).join("/");
              const isLast = i === parts.length - 1;
              return (
                <span key={`${part}-${i}`}>
                  {i ? " / " : ""}
                  {isLast ? (
                    part
                  ) : (
                    <button
                      type="button"
                      className="workspace-outline-item"
                      onClick={() => {
                        setExpanded((current) => {
                          const next = new Set(current);
                          let acc = "";
                          for (const seg of parts.slice(0, i + 1)) {
                            acc = acc ? `${acc}/${seg}` : seg;
                            next.add(acc);
                          }
                          return next;
                        });
                        setMode("all");
                        void folder;
                      }}
                    >
                      {part}
                    </button>
                  )}
                </span>
              );
            })}
            <span className="workspace-outline-sep">·</span>
            {outline.slice(0, 12).map((item) => (
              <button
                key={`${item.name}:${item.line}`}
                type="button"
                className="workspace-outline-item"
                onClick={() => requestScroll(activePath, item.line)}
              >
                {item.name}
              </button>
            ))}
          </nav>
        ) : null}
        {fixes?.length ? (
          <ul className="workspace-problems" aria-label="Quick Fix">
            {fixes.map((action) => (
              <li key={action.title}>
                <button type="button" onClick={() => applyFix(action)}>
                  {action.fixAll ? `Fix all · ${action.title}` : action.title}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {nameForm ? (
          <form
            className="workspace-rename"
            onSubmit={(event) => {
              event.preventDefault();
              void submitNameForm();
            }}
          >
            <input
              className="workspace-find-replace"
              value={nameForm.value}
              aria-label={nameForm.kind === "path" ? "Rename path" : "Rename symbol"}
              autoFocus
              onChange={(event) =>
                setNameForm((current) =>
                  current ? { ...current, value: event.target.value } : current,
                )
              }
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setNameForm(null);
                }
              }}
            />
            <button type="submit" className="btn small">
              Rename
            </button>
            <button type="button" className="btn small ghost" onClick={() => setNameForm(null)}>
              Cancel
            </button>
          </form>
        ) : null}
        {findOpen && activePath && !showPanePreview && !isImage && !isPdf && !showDiff ? (
          <div className="workspace-find" role="search">
            <SearchField
              ref={findInput}
              className="workspace-find-input"
              wrapClassName="workspace-find-wrap"
              value={findQuery}
              placeholder="Find in file"
              aria-label="Find in file"
              aria-invalid={Boolean(find.error)}
              onChange={(event) => {
                setFindQuery(event.target.value);
                setFindIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  jumpFind(event.shiftKey ? -1 : 1);
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setFindOpen(false);
                  editorPane.current?.focus();
                }
              }}
            />
            <FindToggles
              value={findOptions}
              onChange={(next) => {
                setFindOptions(next);
                setFindIndex(0);
              }}
            />
            <input
              className="workspace-find-replace"
              value={replaceQuery}
              placeholder="Replace"
              aria-label="Replace"
              onChange={(event) => setReplaceQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                replaceCurrent();
              }}
            />
            <span className="workspace-find-count">
              {find.error ??
                (findQuery
                  ? findHits.length
                    ? `${Math.min(findIndex, findHits.length - 1) + 1} of ${findHits.length.toLocaleString()}${findHits.length >= FIND_MAX_MATCHES ? "+" : ""}`
                    : "No matches"
                  : "")}
            </span>
            <button
              type="button"
              className="btn small ghost"
              disabled={!findHits.length}
              onClick={() => jumpFind(-1)}
            >
              Prev
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={!findHits.length}
              onClick={() => jumpFind(1)}
            >
              Next
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={!findHits.length}
              onClick={replaceCurrent}
            >
              Replace
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={!findHits.length}
              onClick={replaceAll}
            >
              Replace all
            </button>
            <button
              type="button"
              className="btn icon ghost small"
              aria-label="Close find"
              onClick={() => setFindOpen(false)}
            >
              <IconClose />
            </button>
          </div>
        ) : null}
        {agentPaths.length ? (
          <div className="workspace-agent-bar" role="status">
            <span>
              Agent changed {agentPaths.length} {agentPaths.length === 1 ? "file" : "files"}
            </span>
            <button type="button" className="btn small ghost" onClick={() => stepAgent(-1)}>
              Previous change
            </button>
            <button type="button" className="btn small ghost" onClick={() => stepAgent(1)}>
              Next change
            </button>
            <button type="button" className="btn small ghost" onClick={clearAgentEdits}>
              Done
            </button>
          </div>
        ) : null}
        {active?.conflict ? (
          <div className="workspace-conflict-bar" role="alert">
            {active.conflict.disk === null
              ? `${activePath} was deleted on disk while you had unsaved edits.`
              : `${activePath} changed on disk while you had unsaved edits.`}
            {active.conflict.disk === null ? null : (
              <>
                <button
                  type="button"
                  className="btn small ghost"
                  aria-pressed={comparing}
                  onClick={() => setComparePath(comparing ? null : activePath)}
                >
                  {comparing ? "Back to editing" : "Compare"}
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => void takeDisk(activePath)}
                >
                  Use the file on disk
                </button>
              </>
            )}
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void saveDoc(activePath, { force: true })}
            >
              {active.conflict.disk === null ? "Save it again" : "Overwrite with mine"}
            </button>
          </div>
        ) : null}
        {active &&
        (hasConflictMarkers(content) ||
          git?.files.some((row) => row.path === active.path && row.conflicted)) ? (
          <div className="workspace-conflict-bar" role="status">
            Merge conflict
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void resolveConflicts("ours")}
            >
              Take ours
            </button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void resolveConflicts("theirs")}
            >
              Take theirs
            </button>
          </div>
        ) : null}
      </>
    );
  }

  /** Popups that belong to the caret, so only the focused side has them. */
  function renderPopups() {
    return (
      <>
        {menu ? (
          <ul
            className={`workspace-complete${menu.place.above ? " above" : ""}`}
            role="listbox"
            aria-label="Completions"
            style={{ left: menu.place.left, top: menu.place.top }}
          >
            {menu.items.map((item, i) => (
              <li key={`${item.kind}:${item.label}:${i}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === menu.index}
                  className={`workspace-complete-item ${i === menu.index ? "on" : ""}`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applyMenuItem(item);
                  }}
                >
                  <span className="workspace-complete-kind">{item.kind}</span>
                  <span className="workspace-complete-label">{item.label}</span>
                  {item.detail ? (
                    <span className="workspace-complete-detail">{item.detail}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {hover ? (
          <pre
            className={`workspace-hover${hover.above ? " above" : ""}`}
            style={{ left: hover.left, top: hover.top }}
          >
            {hover.text}
          </pre>
        ) : null}
        {openPrComment ? (
          <div
            className="workspace-pr-comment"
            role="dialog"
            aria-modal="true"
            aria-label="Review comment"
            ref={prCommentRef}
          >
            {openPrComment.author ? <strong>{openPrComment.author}</strong> : null}
            <p>{openPrComment.body}</p>
            <button type="button" className="btn small" onClick={() => setOpenPrComment(null)}>
              Close
            </button>
          </div>
        ) : null}
        {signature && !menu ? (
          <div
            className={`workspace-signature${signature.place.above ? " above" : ""}`}
            style={{ left: signature.place.left, top: signature.place.top }}
          >
            <code>{signature.help.label}</code>
            {signature.help.parameters[signature.help.activeParameter]?.documentation ? (
              <p>{signature.help.parameters[signature.help.activeParameter]?.documentation}</p>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  /** Popups are placed in pixels, so move them with the text or drop them once it is gone. */
  function onEditorScroll() {
    dismissHover();
    const editor = editorPane.current;
    if (!editor) return;
    setMenu((cur) => {
      const place = cur && popupAt(editor, cur.offset, 360);
      return cur && place ? { ...cur, place } : null;
    });
    setSignature((cur) => {
      const place = cur && popupAt(editor, cur.offset, 480);
      return cur && place ? { ...cur, place } : null;
    });
  }

  function onEditorHover(event: MouseEvent, editor: CodeEditorHandle) {
    if (typeof api.workspaceInspect !== "function" || !activePath) return;
    const movedFar =
      !hover ||
      Math.abs(event.clientX - hover.originX) > HOVER_MOVE_PX ||
      Math.abs(event.clientY - hover.originY) > HOVER_MOVE_PX;
    if (!movedFar) return;
    if (hover) dismissHover();
    const originX = event.clientX;
    const originY = event.clientY;
    const path = activePath;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      const offset = editor.offsetAt(originX, originY);
      if (offset === null) return;
      const text = editor.value;
      const at = offsetToLineCol(text, offset);
      const seq = (hoverSeq.current += 1);
      void api
        .workspaceInspect(sessionId, {
          path,
          content: text,
          line: at.line - 1,
          character: at.col - 1,
        })
        .then((res) => {
          if (seq !== hoverSeq.current) return;
          const line = res.hover?.startLine ?? at.line - 1;
          const character = res.hover?.startCharacter ?? at.col - 1;
          const point =
            res.hover?.text && editor === editorPane.current
              ? editor.pointAt(offsetAtLineCol(text, line, character))
              : null;
          if (!point || !res.hover) {
            setHover(null);
            return;
          }
          const above = point.top >= HOVER_ABOVE_MIN_PX;
          setHover({
            text: res.hover.text,
            left: Math.max(8, point.left),
            top: above ? point.top - HOVER_GAP_PX : point.bottom + HOVER_GAP_PX,
            above,
            originX,
            originY,
          });
        })
        .catch(() => {
          if (seq === hoverSeq.current) setHover(null);
        });
    }, 280);
  }

  function onEditorContextMenu(event: MouseEvent, editor: CodeEditorHandle) {
    event.preventDefault();
    dismissHover();
    setMenu(null);
    const at = editor.offsetAt(event.clientX, event.clientY);
    const inside = at !== null && at >= editor.selectionStart && at <= editor.selectionEnd;
    if (at !== null && !inside) editor.setSelectionRange(at, at);
    setCtxMenu({
      kind: "editor",
      x: event.clientX,
      y: event.clientY,
      start: editor.selectionStart,
      end: editor.selectionEnd,
    });
  }

  function renderPane(index: 0 | 1) {
    const focused = !split || split.focused === index;
    const path = focused ? activePath : otherSplitPath;
    const doc = focused ? active : docs.find((row) => row.path === path);
    const preview = doc && (!isTextDoc(doc) || (doc.htmlView === "browser" && !comparing));
    return (
      <div
        key={index}
        className="workspace-live"
        data-editor-side={index}
        style={split ? { gridArea: index === 0 ? "left" : "right" } : undefined}
        onMouseDown={focused ? undefined : () => focusPane(index)}
      >
        {focused ? renderChrome() : null}
        <div className="workspace-code-body">
          {preview ? (
            <WorkspacePreview sessionId={sessionId} doc={doc} />
          ) : focused && diffRows ? (
            <DiffBody
              rows={diffRows}
              lang={lang}
              {...(comparing
                ? {}
                : {
                    onRevertHunk: revertHunk,
                    onAcceptHunk: acceptHunk,
                    onAcceptAll: () => void acceptAllHunks(),
                    onRejectAll: rejectAllHunks,
                  })}
            />
          ) : (
            <EditorPane
              ref={paneRefs[index]}
              sessionId={sessionId}
              path={path}
              doc={doc}
              projectKind={project.kind}
              indent={focused ? configIndent : null}
              tabSize={tabSize}
              wrap={wrap}
              minimap={showMinimap}
              showBlame={showBlame}
              blameKey={`${git?.branch ?? ""}:${git?.files.length ?? 0}`}
              debug={debug}
              diagnostics={focused ? diagnostics : otherDiagnostics}
              prComments={prComments}
              changes={focused ? gutterMarks : undefined}
              agentEdit={agentEdits[path]}
              ranges={focused ? editorRanges : undefined}
              blocks={focused ? editorBlocks : undefined}
              memory={editorMemory.current}
              onChange={(text, editor, typed) => onPaneChange(path, text, editor, typed)}
              onFocus={() => focusPane(index)}
              onGutterLine={(line) => void toggleBreakpoint(path, line)}
              onComment={setOpenPrComment}
              {...(focused
                ? {
                    onSelect: rememberCursor,
                    onScroll: onEditorScroll,
                    onKeyDown: (event, editor) => void onEditorKey(event, editor),
                    onClick: (event) => {
                      if (event.metaKey || event.ctrlKey) void gotoDefinition();
                    },
                    onContextMenu: onEditorContextMenu,
                    onMouseMove: onEditorHover,
                    onMouseLeave: dismissHover,
                  }
                : {})}
            >
              {focused ? renderPopups() : null}
            </EditorPane>
          )}
        </div>
      </div>
    );
  }

  const searchUsed = useRef(false);
  if (panel === "search") searchUsed.current = true;
  const openLineAt = (path: string, line: number) => void openFile(path, line);
  const panels = (
    <>
      {panel === "problems" ? (
        <ProblemsPanel
          items={problems}
          activePath={activePath}
          onOpen={openLineAt}
          onAskAgent={onAskAgent}
          testCommand={(path, message) => testCommandForDiagnostic(path, message, project.kind)}
          onRun={requestWorkspaceTerminalRun}
        />
      ) : null}
      {panel === "references" ? <ReferencesPanel items={refs} onOpen={openLineAt} /> : null}
      {panel === "debug" ? (
        <DebugPanel
          sessionId={sessionId}
          debug={debug}
          error={debugError}
          program={isImage || isPdf ? "" : activePath}
          busy={debugBusy}
          onAction={(action) => void runDebug(action)}
          onOpen={openLineAt}
        />
      ) : null}
      {searchUsed.current ? (
        <div hidden={panel !== "search"}>
          <WorkspaceSearchPanel
            key={sessionId}
            sessionId={sessionId}
            seed={searchSeed.text}
            focusKey={searchSeed.key}
            visible={panel === "search"}
            onOpen={openLineAt}
          />
        </div>
      ) : null}
    </>
  );

  return (
    <div className="workspace-editor">
      <aside className="workspace-tree">
        <div className="workspace-tree-head">
          <strong>EXPLORER</strong>
          <div className="workspace-tree-actions">
            <Tooltip label="Refresh">
              <button
                type="button"
                className="btn icon ghost workspace-tree-refresh"
                aria-label="Refresh"
                onClick={() => void refresh()}
              >
                <IconRefresh />
              </button>
            </Tooltip>
            <Tooltip label="New file">
              <button
                type="button"
                className="btn icon ghost workspace-tree-refresh"
                aria-label="New file"
                onClick={() => void createFile()}
              >
                <IconPlus />
              </button>
            </Tooltip>
            <Tooltip label="New folder">
              <button
                type="button"
                className="btn icon ghost workspace-tree-refresh"
                aria-label="New folder"
                onClick={() => void createFolder()}
              >
                <IconFolder />
              </button>
            </Tooltip>
          </div>
        </div>
        <WorkspaceExplorerFiles
          key={sessionId}
          builtTree={builtTree}
          statsByPath={statsByPath}
          expanded={expanded}
          mode={mode}
          activePath={activePath}
          treeReady={treeReady}
          emptyWorkspace={emptyWorkspace}
          scrollRef={treeScroll}
          onToggleDir={toggleDir}
          onOpenFile={(path) => {
            // An .html file opened from Files makes Design worth a rail pin.
            if (isWorkspaceHtmlPath(path)) noteRailSignal("design");
            void openFile(path);
          }}
          onPrefetchFile={(path) => {
            if (isWorkspaceBinaryPreviewPath(path)) return;
            if (peekWorkspaceFile(sessionId, path)) return;
            const open = docsRef.current.find((doc) => doc.path === path);
            if (open && !open.cold) return;
            void loadWorkspaceFile(sessionId, path, () => api.workspaceFile(sessionId, path));
          }}
          onRemovePath={(path) => void removePath(path)}
          onContextMenu={(event, path, dir) => {
            setCtxMenu({
              kind: "explorer",
              x: event.clientX,
              y: event.clientY,
              path,
              dir,
            });
          }}
          modeButtons={
            <div className="workspace-tree-mode" role="group" aria-label="Explorer files">
              <button
                type="button"
                data-mode="all"
                className={mode === "all" ? "on" : ""}
                aria-pressed={mode === "all"}
                onClick={() => setMode("all")}
              >
                All
              </button>
              <button
                type="button"
                data-mode="updated"
                className={mode === "updated" ? "on" : ""}
                aria-pressed={mode === "updated"}
                onClick={() => setMode("updated")}
              >
                Updated
              </button>
              <button
                type="button"
                data-mode="git"
                className={mode === "git" ? "on" : ""}
                aria-pressed={mode === "git"}
                onClick={() => {
                  setMode("git");
                  void loadGit();
                }}
              >
                Git{git?.files.length ? ` ${git.files.length}` : ""}
              </button>
            </div>
          }
          indexing={
            indexing ? (
              <div className="workspace-tree-index" role="status" aria-live="polite">
                <div
                  className="workspace-tree-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={indexPct}
                  aria-label="Indexing workspace"
                >
                  <span style={{ width: `${indexPct}%` }} />
                </div>
                <p className="hint">
                  {indexScanned > 0
                    ? `Indexing workspace… ${indexScanned.toLocaleString()} ${
                        indexScanned === 1 ? "file" : "files"
                      }`
                    : "Indexing workspace…"}
                </p>
              </div>
            ) : null
          }
          gitPane={
            git && (git.branch || git.files.length || (git.dests?.length ?? 0) > 1) ? (
              <WorkspaceGitPane
                sessionId={sessionId}
                git={git}
                branches={branches}
                remotes={remotes}
                commitMsg={commitMsg}
                onCommitMsg={setCommitMsg}
                onGit={applyGit}
                onError={setError}
                onOpenFile={(path, line) => void openFile(path, line)}
                onOpenPull={onOpenPull}
                onDestChange={setGitDest}
              />
            ) : (
              <p className="hint">Not a git workspace.</p>
            )
          }
        />
        {store?.state.section === "ide" ? (
          <DockerExplorer
            selectedId={dockerInspect?.id}
            sessionId={sessionId}
            onInspect={(row) => setDockerInspect(row)}
          />
        ) : null}
        <div className="workspace-tree-foot">
          <span>{remote ? "Worker folder" : "This folder"}</span>
          <span className="workspace-tree-foot-meta">
            {totals.additions || totals.deletions ? (
              <DiffCounts additions={totals.additions} deletions={totals.deletions} />
            ) : null}
          </span>
        </div>
      </aside>
      <div
        ref={splitRoot}
        className={`workspace-code${split ? " is-split" : ""}${splitDragging ? " editor-splitting" : ""}`}
        style={
          split
            ? {
                gridTemplateColumns: editorSplitColumns(split.frac),
              }
            : undefined
        }
      >
        <div className="workspace-code-head" style={split ? { gridArea: "meta" } : undefined}>
          {split
            ? null
            : renderTabs(
                docs.map((doc) => doc.path),
                activePath,
                undefined,
                tabsRow,
              )}
          <div className="workspace-code-meta">
            {activePath ? (
              isImage || isPdf ? (
                <>
                  <span>
                    {(activePath.split(".").pop() ?? (isPdf ? "pdf" : "image")).toUpperCase()}
                  </span>
                  <span>Preview</span>
                </>
              ) : (
                <>
                  <span>{isSvg ? "SVG" : languageLabel(lang)}</span>
                  {isHtml || isMd || isSvg ? (
                    <button
                      type="button"
                      className={`workspace-diff-toggle ${showPanePreview ? "on" : ""}`}
                      data-html-view={showPanePreview ? "browser" : "source"}
                      aria-pressed={showPanePreview}
                      onClick={() => toggleHtmlView()}
                    >
                      {showPanePreview ? "Source" : isHtml ? "Browser" : "Preview"}
                    </button>
                  ) : null}
                  {hasDiffHunks && !showPanePreview ? (
                    <button
                      type="button"
                      className={`workspace-diff-toggle ${showDiff ? "on" : ""}`}
                      aria-pressed={showDiff}
                      onClick={() => setEditing((value) => !value)}
                    >
                      {showDiff ? "Edit" : "Diff"}
                    </button>
                  ) : null}
                  <BusyButton
                    type="button"
                    className={`workspace-save ${dirty ? "" : "saved"}`}
                    busy={saving}
                    busyLabel="Saving…"
                    disabled={!dirty}
                    onClick={save}
                  >
                    {dirty ? "Save" : "Saved"}
                  </BusyButton>
                </>
              )
            ) : (
              <span className="meta">Open a file</span>
            )}
            <OverflowMenu
              className="workspace-editor-more"
              title="More"
              align="right"
              toggleClassName="workspace-diff-toggle"
              label={<IconMore />}
            >
              {activePath && !isImage && !isPdf ? (
                <>
                  <MenuItem
                    disabled={!docs.some((doc) => doc.content !== doc.original)}
                    onClick={() => void saveAll()}
                  >
                    Save all
                  </MenuItem>
                  <MenuItem active={wrap} pressed={wrap} onClick={toggleWrap}>
                    Wrap
                  </MenuItem>
                  <MenuItem
                    active={showBlame}
                    pressed={showBlame}
                    title="Show who last changed each line"
                    onClick={toggleBlame}
                  >
                    Blame
                  </MenuItem>
                  <MenuItem
                    active={aiTab}
                    pressed={aiTab}
                    title="Suggest code when you pause typing. Sends the code around the caret to your model. Tab accepts."
                    onClick={toggleAiTab}
                  >
                    AI suggestions
                  </MenuItem>
                  <MenuItem
                    active={showMinimap}
                    pressed={showMinimap}
                    testId="editor-minimap-toggle"
                    onClick={toggleMinimap}
                  >
                    Minimap
                  </MenuItem>
                  <MenuSep />
                  <MenuItem onClick={() => void closeOthers()}>Close others</MenuItem>
                  <MenuItem onClick={closeSaved}>Close saved</MenuItem>
                  {onAskAgent ? (
                    <MenuItem onClick={askAboutFile}>
                      {askRange && askRange.end > askRange.start ? "Ask agent" : "Ask about file"}
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    active={findOpen}
                    pressed={findOpen}
                    onClick={() => (findOpen ? setFindOpen(false) : openFind())}
                  >
                    Find
                  </MenuItem>
                  <MenuSep />
                </>
              ) : null}
              {activePath ? (
                <MenuItem
                  active={Boolean(split)}
                  pressed={Boolean(split)}
                  testId="editor-split-toggle"
                  onClick={toggleSplit}
                >
                  {split ? "Join" : "Split"}
                </MenuItem>
              ) : null}
              <MenuItem
                active={panel === "search"}
                pressed={panel === "search"}
                onClick={() => (panel === "search" ? setPanel(null) : openSearch())}
              >
                Search
              </MenuItem>
            </OverflowMenu>
          </div>
        </div>
        {error ? (
          <p
            className="workspace-code-error"
            role="alert"
            style={split ? { gridArea: "err" } : undefined}
          >
            <span>{error}</span>
            <button type="button" className="btn small ghost" onClick={() => setError(null)}>
              Dismiss
            </button>
          </p>
        ) : null}
        {split ? (
          <>
            <div
              className={`workspace-split-tabs${split.focused === 0 ? " on" : ""}`}
              data-editor-pane="0"
              style={{ gridArea: "tabs0" }}
              onMouseDown={() => focusPane(0)}
            >
              {renderTabs(
                split.groups[0].paths,
                split.groups[0].active,
                0,
                split.focused === 0 ? tabsRow : undefined,
              )}
            </div>
            <div
              className="workspace-split-gutter"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize editor groups"
              aria-valuemin={Math.round(EDITOR_SPLIT_MIN * 100)}
              aria-valuemax={Math.round(EDITOR_SPLIT_MAX * 100)}
              aria-valuenow={splitPercent}
              aria-valuetext={`${splitPercent}% left`}
              tabIndex={0}
              style={{ gridArea: "gutter" }}
              onPointerDown={onSplitGutterDown}
              onKeyDown={onSplitGutterKey}
            />
            <div
              className={`workspace-split-tabs${split.focused === 1 ? " on" : ""}`}
              data-editor-pane="1"
              style={{ gridArea: "tabs1" }}
              onMouseDown={() => focusPane(1)}
            >
              {renderTabs(
                split.groups[1].paths,
                split.groups[1].active,
                1,
                split.focused === 1 ? tabsRow : undefined,
              )}
            </div>
          </>
        ) : null}
        {split ? [renderPane(0), renderPane(1)] : [renderPane(0)]}
        {dock ? (
          dock.host && createPortal(panels, dock.host)
        ) : (
          <div
            className="workspace-dock"
            hidden={!panel}
            style={split ? { gridArea: "dock" } : undefined}
          >
            <div className="workspace-dock-tabs">
              <WorkspacePanelTabs active={panel} problems={problems.length} onPick={setPanel} />
              <button
                type="button"
                className="btn icon ghost small"
                aria-label="Close panel"
                onClick={() => setPanel(null)}
              >
                <IconClose />
              </button>
            </div>
            <div className="workspace-dock-body">{panels}</div>
          </div>
        )}
        {inlineAi
          ? createPortal(
              inlineAi.proposal ? (
                <EditorInlineProposal
                  html={inlineAi.proposal.html}
                  removes={!inlineAi.proposal.text}
                  error={inlineAi.error}
                  onAccept={acceptInlineAi}
                  onReject={closeInlineAi}
                />
              ) : (
                <EditorInlineAi
                  hasSelection={inlineAi.end > inlineAi.start}
                  busy={inlineAi.busy}
                  error={inlineAi.error}
                  onClose={closeInlineAi}
                  onSubmit={(prompt, mode) => void submitInlineAi(prompt, mode)}
                />
              ),
              inlineAiDom,
            )
          : null}
        <div
          className="workspace-status"
          aria-label="Editor status"
          style={split ? { gridArea: "stat" } : undefined}
        >
          {/* Branch, cursor and language stay visible; everything else lives in the status menu. */}
          <div className="workspace-status-start">
            {git?.branch ? (
              <button
                type="button"
                className="workspace-status-index workspace-status-git"
                title={`Git status: ${git.branch}`}
                onClick={() => {
                  setMode("git");
                  void loadGit();
                }}
              >
                {git.branch}
                {git.ahead ? ` ↑${git.ahead}` : ""}
                {git.behind ? ` ↓${git.behind}` : ""}
              </button>
            ) : null}
            {activePath ? (
              <span
                className="workspace-status-cursor"
                title={`Line ${cursor.line}, column ${cursor.col}`}
              >
                Ln {cursor.line}, Col {cursor.col}
              </span>
            ) : null}
            {activePath && !isImage && !isPdf ? (
              <span className="workspace-status-lang">{isSvg ? "SVG" : languageLabel(lang)}</span>
            ) : null}
          </div>
          <div className="workspace-status-end">
            {missingServer ? (
              <button
                type="button"
                className="workspace-status-index workspace-status-server"
                title={`${missingServer.name} is not installed, so this file has basic completions only`}
                onClick={() => void installServer(missingServer)}
              >
                {missingServer.name} missing
              </button>
            ) : null}
            {aiTab && aiTabError ? (
              <button
                type="button"
                className="workspace-status-index workspace-status-server"
                title={`${aiTabError}. Click to try again.`}
                onClick={() => setAiTabError(null)}
              >
                AI suggestions paused
              </button>
            ) : null}
            {problems.length ? (
              <button
                type="button"
                className="workspace-status-index workspace-status-errors"
                aria-pressed={panel === "problems"}
                onClick={() => setPanel(panel === "problems" ? null : "problems")}
              >
                {problems.filter((row) => row.severity === "error").length} errors
              </button>
            ) : null}
            {indexing ? (
              <span
                className="workspace-status-indexing"
                title="Workspace index for Go to file and chat"
              >
                {indexScanned > 0 ? `Indexing ${indexScanned.toLocaleString()}` : "Indexing…"}
              </span>
            ) : null}
          </div>
          <OverflowMenu
            className="workspace-status-more"
            title="Editor commands"
            align="right"
            prefer="up"
            toggleClassName="workspace-status-index"
            label={<IconMore />}
          >
            {project.label ? (
              <MenuItem disabled>
                <span className="workspace-status-project" data-project={project.kind}>
                  {project.label}
                </span>
              </MenuItem>
            ) : null}
            {activePath ? (
              <MenuItem disabled>
                <span className="workspace-status-indent">
                  {indent === "\t" ? "Tabs" : `Spaces: ${indent.length}`}
                </span>
              </MenuItem>
            ) : null}
            {blame ? (
              <MenuItem disabled title={`git blame: ${blame}`}>
                <span className="workspace-status-blame">{blame}</span>
              </MenuItem>
            ) : null}
            {project.label || activePath || blame ? <MenuSep /> : null}
            {runHint ? (
              <MenuItem
                title="Run this command in the workspace terminal"
                onClick={() => requestWorkspaceTerminalRun(runHint)}
              >
                <span className="workspace-status-run">Run {runHint}</span>
              </MenuItem>
            ) : null}
            <MenuItem
              title="Re-index workspace for Go to file and chat"
              disabled={!treeReady || indexing}
              onClick={() => void reindex()}
            >
              <span className="workspace-status-reindex">
                {indexing
                  ? "Indexing…"
                  : indexCount != null
                    ? `Re-index workspace · Indexed ${indexCount.toLocaleString()}`
                    : "Index workspace"}
              </span>
            </MenuItem>
            <MenuItem
              checked={panel === "debug"}
              title="Debugger (gutter click toggles breakpoints)"
              onClick={() => setPanel(panel === "debug" ? null : "debug")}
            >
              Debug{debug && debug.status !== "idle" ? ` · ${debug.status}` : ""}
            </MenuItem>
            <MenuSep />
            <MenuItem onClick={() => requestWorkspaceGoto()}>
              Go to file
              <span>Ctrl+P</span>
            </MenuItem>
            <MenuItem onClick={() => requestWorkspaceGotoSymbol()}>
              Go to symbol
              <span>Ctrl+T</span>
            </MenuItem>
            <MenuItem onClick={() => requestWorkspaceSearch()}>
              Search in files
              <span>Ctrl+Shift+F</span>
            </MenuItem>
            <MenuItem onClick={() => requestWorkspaceSplit()}>
              Split editor
              <span>Ctrl+\</span>
            </MenuItem>
            {onPromoted ? (
              <MenuItem disabled={promoting} onClick={() => void promoteFolder()}>
                {promoting
                  ? "Promoting…"
                  : store?.state.dockerKind === "docker"
                    ? "Promote to Docker"
                    : "Promote to Host"}
              </MenuItem>
            ) : null}
          </OverflowMenu>
        </div>
        {dockerInspect ? (
          <div
            className="workspace-docker-inspect"
            role="region"
            aria-label={`Inspect ${dockerInspect.name}`}
          >
            <div className="workspace-docker-inspect-head">
              <strong>Inspect · {dockerInspect.name}</strong>
              <button
                type="button"
                className="btn icon ghost"
                title="Close inspect"
                aria-label="Close inspect"
                onClick={() => setDockerInspect(null)}
              >
                <IconClose />
              </button>
            </div>
            <dl className="workspace-docker-inspect-meta">
              <div>
                <dt>Image</dt>
                <dd>{dockerInspect.image || "—"}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{dockerStatusLabel(dockerInspect)}</dd>
              </div>
              <div>
                <dt>Id</dt>
                <dd>{dockerInspect.containerId || dockerInspect.id}</dd>
              </div>
              {dockerInspect.sessionTitle ? (
                <div>
                  <dt>Agent</dt>
                  <dd>{dockerInspect.sessionTitle}</dd>
                </div>
              ) : null}
              {dockerInspectStats.stats ? (
                <div>
                  <dt>Resources</dt>
                  <dd>
                    CPU {dockerInspectStats.stats.cpuPercent.toFixed(1)}% ·{" "}
                    {dockerInspectStats.stats.memoryUsage} / {dockerInspectStats.stats.memoryLimit}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        ) : null}
      </div>
      {ctxMenu
        ? createPortal(
            <>
              <div
                ref={ctxMenuNode}
                className="workspace-ctx"
                style={{ left: ctxPlace?.left ?? ctxMenu.x, top: ctxPlace?.top ?? ctxMenu.y }}
                role="menu"
                aria-label={ctxMenu.kind === "editor" ? "Editor" : "Explorer"}
              >
                {ctxMenu.kind === "explorer" ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const dir = ctxMenu.dir
                          ? ctxMenu.path
                          : ctxMenu.path.split("/").slice(0, -1).join("/");
                        setCtxMenu(null);
                        void createFile(dir);
                      }}
                    >
                      New file
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const dir = ctxMenu.dir
                          ? ctxMenu.path
                          : ctxMenu.path.split("/").slice(0, -1).join("/");
                        setCtxMenu(null);
                        void createFolder(dir);
                      }}
                    >
                      New folder
                    </button>
                    {!ctxMenu.dir ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const path = ctxMenu.path;
                          setCtxMenu(null);
                          void openToSide(path);
                        }}
                      >
                        Open to the side
                      </button>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const path = ctxMenu.path;
                        setCtxMenu(null);
                        setNameForm({ kind: "path", value: path, from: path });
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const path = ctxMenu.path;
                        setCtxMenu(null);
                        void removePath(path);
                      }}
                    >
                      Delete
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void gotoDefinition())}
                    >
                      Go to Definition
                      <span className="workspace-ctx-keys">F12</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void gotoTypeDefinition())}
                    >
                      Go to Type Definition
                      <span className="workspace-ctx-keys">Alt+F12</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void gotoImplementation())}
                    >
                      Go to Implementation
                      <span className="workspace-ctx-keys">Ctrl+F12</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void findReferences())}
                    >
                      Find All References
                      <span className="workspace-ctx-keys">Shift+F12</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void renameSymbol())}
                    >
                      Rename Symbol
                      <span className="workspace-ctx-keys">F2</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void requestFixes())}
                    >
                      Quick Fix
                      <span className="workspace-ctx-keys">Ctrl+.</span>
                    </button>
                    <span className="workspace-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void formatActive())}
                    >
                      Format Document
                      <span className="workspace-ctx-keys">Shift+Alt+F</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void organizeActive())}
                    >
                      Organize Imports
                      <span className="workspace-ctx-keys">Shift+Alt+O</span>
                    </button>
                    <span className="workspace-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void editorCut())}
                    >
                      Cut
                      <span className="workspace-ctx-keys">Ctrl+X</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void editorCopy())}
                    >
                      Copy
                      <span className="workspace-ctx-keys">Ctrl+C</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(() => void editorPaste())}
                    >
                      Paste
                      <span className="workspace-ctx-keys">Ctrl+V</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runEditorAction(editorSelectAll)}
                    >
                      Select All
                      <span className="workspace-ctx-keys">Ctrl+A</span>
                    </button>
                  </>
                )}
              </div>
              <button
                type="button"
                className="workspace-ctx-backdrop"
                aria-label="Dismiss menu"
                onClick={() => setCtxMenu(null)}
              />
            </>,
            document.body,
          )
        : null}
      <WorkspaceQuickOpen
        sessionId={sessionId}
        open={quickOpen || symbolOpen}
        mode={symbolOpen ? "symbol" : "file"}
        onClose={() => {
          setQuickOpen(false);
          setSymbolOpen(false);
        }}
        onOpen={(path, line) => void openFile(path, line)}
      />
    </div>
  );
});
