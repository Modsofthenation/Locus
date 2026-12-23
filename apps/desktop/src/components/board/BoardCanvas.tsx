import {
  BOARD_DEFAULT_SIZE,
  BOARD_GRID,
  alignBoardObjects,
  bindBoardCite,
  boardAiPrompt,
  boardConnectorShape,
  boardFramesInPresentationOrder,
  boardFreeSlot,
  boardLineShape,
  boardObjectFromInkStroke,
  boardObjectPort,
  boardObjectsFromText,
  clusterBoardStickies,
  connectBoardObjects,
  distributeBoardObjects,
  dropBoardObjects,
  duplicateBoardObjects,
  emptyBoardTable,
  emptyBoardTimeline,
  frameBoardSelection,
  hitBoardObject,
  layerBoardObjects,
  maybeStackDroppedStickies,
  nextPresentFrameIndex,
  normalizeRect,
  objectsForClipboard,
  objectsInRect,
  parseBoardClipboard,
  parseBoardPaste,
  pickBoardHit,
  rehomeBoardObjects,
  remapBoardObjects,
  scaleBoardSelection,
  selectionBounds,
  selectionMoveIds,
  selectionStickyStackIds,
  serializeBoardClipboard,
  snapBoardBox,
  snapBoardCoord,
  spawnConnectedBoardObject,
  stackBoardStickies,
  stepBoardFontSize,
  stickyStackMembers,
  tidyBoardObjects,
  translateBoardObjects,
  unstackBoardStickies,
  type BoardAiActionId,
  type BoardAlignOp,
  type BoardChanges,
  type BoardCite,
  type BoardCiteLiveContext,
  type BoardComment,
  type BoardDistributeOp,
  type BoardDocument,
  type BoardGuide,
  type BoardLayerOp,
  type BoardObject,
  type BoardPort,
  type BoardResizeHandle,
  type BoardShapeKind,
  type BoardStickyColor,
} from "@locus/shared";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Tooltip } from "@/components/layout/Tooltip";
import { api } from "@/lib/api";
import { showNotice } from "@/lib/notice";
import { shortcutHint } from "@/lib/shortcuts";
import { useStore } from "@/state/store";
import { BoardCardPicker } from "./BoardCardPicker";
import { BoardCommentPopover } from "./BoardCommentPopover";
import { BoardConnectors } from "./BoardConnectors";
import { BoardContextMenu } from "./BoardContextMenu";
import { BOARD_TOOL_KEYS, BoardDock, type BoardTool } from "./BoardDock";
import { exportBoardPng } from "./boardExport";
import { BoardIcon } from "./BoardIcons";
import { boardImageSize, filesFromClipboard, isBoardImageFile } from "./boardImages";
import { BoardMinimap } from "./BoardMinimap";
import { BoardObjectView, BoardTextEditor, type BoardObjectActions } from "./BoardObjectView";
import { BoardPanel, boardObjectLabel, type BoardPanelTab } from "./BoardPanel";
import { BoardPlanPicker } from "./BoardPlanPicker";
import { BoardRunDialog, type BoardRunInput } from "./BoardRunDialog";
import { BoardSelectionBar, BoardSelectionFrame, type ScreenBox } from "./BoardSelectionBar";
import { BoardShapePicker } from "./BoardShapePicker";
import type { BoardSaveStatus } from "./boardSync";
import { useBoardCamera } from "./useBoardCamera";
import { useBoardHistory } from "./useBoardHistory";

type Point = { x: number; y: number };
type RunSubject = { title: string; frameId?: string; objectIds?: string[] };

const DIAGRAM_START = "sequenceDiagram\n  Actor->>System: request\n  System-->>Actor: response";
const SNAP_PX = 6;
const FRESH_MS = 6000;
const NUDGE: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

function newId(): string {
  return crypto.randomUUID();
}

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable;
}

/** Keys and the clipboard belong to the board unless something in front of it, or chat, has focus. */
function elsewhere(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("[role='dialog'], [role='menu'], .ide-chat"));
}

/** Follow one pointer drag to its end, wherever on the page it ends. */
function trackPointer(move: (event: PointerEvent) => void, up: (event: PointerEvent) => void) {
  const end = (event: PointerEvent) => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", end, true);
    window.removeEventListener("pointercancel", end, true);
    up(event);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", end, true);
  window.addEventListener("pointercancel", end, true);
}

export function BoardCanvas(props: {
  board: BoardDocument;
  onChange: (board: BoardDocument, changes: BoardChanges) => void;
  /** A board the server sent back from a comment call. */
  onServerBoard?: (board: BoardDocument) => void;
  onOpenCite: (cite: BoardCite) => void;
  onRun: (input: BoardRunInput) => Promise<boolean>;
  onAskLocus?: (prompt: string) => void;
  onBriefCite?: (cite: BoardCite) => void;
  onPinPlan?: (frameId: string, sessionId: string) => void;
  saveStatus?: BoardSaveStatus;
  saveError?: string;
  onRetrySave?: () => void;
}) {
  const { state, dispatch } = useStore();
  const { board } = props;
  const objects = board.objects;
  const root = useRef<HTMLDivElement>(null);
  const history = useBoardHistory(board, props.onChange);
  const { current, gesture } = history;
  const view = useBoardCamera(board.id, root, objects);
  const { cam } = view;

  const [tool, setTool] = useState<BoardTool>("select");
  const [picked, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [connectorFrom, setConnectorFrom] = useState<string | null>(null);
  const [wire, setWire] = useState<{ from: Point; to: Point } | null>(null);
  const [guides, setGuides] = useState<BoardGuide[]>([]);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  );
  const [cardOpen, setCardOpen] = useState(false);
  const [shapeOpen, setShapeOpen] = useState(false);
  const [swapShape, setSwapShape] = useState(false);
  const [shape, setShape] = useState<BoardShapeKind>("rounded");
  const [ink, setInk] = useState<{ color: BoardStickyColor; width: number }>({
    color: "paper",
    width: 2.5,
  });
  const [inkDraft, setInkDraft] = useState<Point[] | null>(null);
  const [run, setRun] = useState<RunSubject | null>(null);
  const [planFor, setPlanFor] = useState<string | null>(null);
  const [presentIndex, setPresentIndex] = useState<number | null>(null);
  const [commentFor, setCommentFor] = useState<string | null>(null);
  const [menu, setMenu] = useState<Point | null>(null);
  const [panel, setPanel] = useState<BoardPanelTab | null>(null);
  const [map, setMap] = useState(false);
  const [fresh, setFresh] = useState<string[]>([]);

  const known = useRef(new Set(objects.map((row) => row.id)));
  const pointer = useRef<Point | null>(null);
  const menuAt = useRef<Point | null>(null);
  const clip = useRef<string | null>(null);
  const cameBack = useRef(cam);
  const nudging = useRef(false);

  const byId = useMemo(() => new Map(objects.map((row) => [row.id, row])), [objects]);
  const selected = useMemo(() => picked.filter((id) => byId.has(id)), [picked, byId]);
  const selection = useMemo(() => selected.map((id) => byId.get(id)!), [selected, byId]);
  const only = selection.length === 1 ? selection[0] : undefined;
  const allLocked = selection.length > 0 && selection.every((row) => row.locked);
  const frames = useMemo(() => boardFramesInPresentationOrder(objects), [objects]);
  const presenting = presentIndex != null && frames.length > 0;
  const openComments = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of board.comments) {
      if (!row.resolved) counts.set(row.objectId, (counts.get(row.objectId) ?? 0) + 1);
    }
    return counts;
  }, [board.comments]);
  const openCount = board.comments.filter((row) => !row.resolved).length;
  const cites = useMemo<BoardCiteLiveContext>(
    () => ({
      sessions: state.sessions,
      repos: state.repos,
      slack: state.slackConversations,
      automations: state.automations,
    }),
    [state.sessions, state.repos, state.slackConversations, state.automations],
  );

  // Point out objects that arrived from an agent or another window.
  useEffect(() => {
    const added = objects.filter((row) => !known.current.has(row.id));
    for (const row of added) known.current.add(row.id);
    const visible = added.filter((row) => row.type !== "connector").map((row) => row.id);
    if (visible.length) setFresh((cur) => [...cur, ...visible]);
  }, [objects]);
  useEffect(() => {
    if (!fresh.length) return;
    const timer = setTimeout(() => setFresh([]), FRESH_MS);
    return () => clearTimeout(timer);
  }, [fresh]);

  useEffect(() => {
    const focusId = state.boardFocusObjectId;
    if (!focusId || state.selectedBoardId !== board.id) return;
    const obj = current.current.objects.find((row) => row.id === focusId);
    if (obj && obj.type !== "connector") {
      setSelected([obj.id]);
      view.fit([obj]);
    }
    dispatch({ type: "selectBoard", id: board.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.boardFocusObjectId, state.selectedBoardId, board.id, dispatch]);

  const presentFrameId = presenting ? frames[presentIndex]?.id : undefined;
  useEffect(() => {
    const frame = presentFrameId ? byId.get(presentFrameId) : undefined;
    if (frame) view.fit([frame], false);
    // Refit when the window changes size, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentFrameId, view.size.width, view.size.height]);

  // --- editing -----------------------------------------------------------------------------

  function commitObjects(next: BoardObject[], record = true) {
    for (const row of next) known.current.add(row.id);
    history.commit({ ...current.current, objects: next }, record);
  }

  /** New objects go on top. Boards that never used layers have no `z` to beat. */
  function onTop(rows: BoardObject[]): BoardObject[] {
    const layers = current.current.objects.filter((row) => row.type !== "frame" && row.z);
    if (!layers.length) return rows;
    const top = Math.max(...layers.map((row) => row.z ?? 0));
    return rows.map((row, i) =>
      row.type === "frame" || row.type === "connector" ? row : { ...row, z: top + 1 + i },
    );
  }

  function insert(rows: BoardObject[]) {
    commitObjects(rehomeBoardObjects([...current.current.objects, ...onTop(rows)]));
    setSelected(rows.map((row) => row.id));
    setTool("select");
  }

  function update(obj: BoardObject, record = true) {
    const old = current.current.objects.find((row) => row.id === obj.id);
    if (!old || old.locked) return;
    commitObjects(
      current.current.objects.map((row) => (row.id === obj.id ? obj : row)),
      record,
    );
  }

  function patchSelected(patch: Partial<BoardObject>, types?: BoardObject["type"][]) {
    const ids = new Set(selected);
    commitObjects(
      current.current.objects.map((row) =>
        ids.has(row.id) && !row.locked && (!types || types.includes(row.type))
          ? { ...row, ...patch }
          : row,
      ),
    );
  }

  function removeSelected() {
    const ids = selection.filter((row) => !row.locked).map((row) => row.id);
    if (!ids.length) return;
    const next = dropBoardObjects(current.current, ids);
    history.commit({ ...next, objects: rehomeBoardObjects(next.objects) });
    setSelected([]);
    setEditing(null);
  }

  function duplicateSelected() {
    const next = duplicateBoardObjects(current.current.objects, selected);
    if (!next.ids.length) return;
    commitObjects(next.objects.map((row) => (next.ids.includes(row.id) ? unlock(row) : row)));
    setSelected(next.ids);
  }

  function unlock(row: BoardObject): BoardObject {
    return row.locked ? { ...row, locked: undefined } : row;
  }

  function toggleLock() {
    const ids = new Set(selected);
    const locked = allLocked ? undefined : true;
    commitObjects(
      current.current.objects.map((row) => (ids.has(row.id) ? { ...row, locked } : row)),
    );
  }

  function layerSelected(op: BoardLayerOp) {
    if (selected.length) commitObjects(layerBoardObjects(current.current.objects, selected, op));
  }

  function alignSelected(op: BoardAlignOp) {
    commitObjects(rehomeBoardObjects(alignBoardObjects(current.current.objects, selected, op)));
  }

  function distributeSelected(axis: BoardDistributeOp) {
    commitObjects(
      rehomeBoardObjects(distributeBoardObjects(current.current.objects, selected, axis)),
    );
  }

  function tidySelected() {
    commitObjects(rehomeBoardObjects(tidyBoardObjects(current.current.objects, selected)));
  }

  function frameSelected() {
    const next = frameBoardSelection(current.current.objects, selected);
    if (!next.frameId) return;
    commitObjects(next.objects);
    setSelected([next.frameId]);
    setEditing(next.frameId);
  }

  function stackSelected() {
    const next = stackBoardStickies(current.current.objects, selected);
    commitObjects(next);
    const stack = next.find((row) => selected.includes(row.id) && row.stackId)?.stackId;
    if (stack) setSelected(stickyStackMembers(next, stack).map((row) => row.id));
  }

  function unstackSelected() {
    commitObjects(unstackBoardStickies(current.current.objects, selected));
  }

  function edit(id: string) {
    const obj = current.current.objects.find((row) => row.id === id);
    if (!obj || obj.locked) return;
    if (["table", "timeline", "ink", "image", "card"].includes(obj.type)) return;
    setSelected([id]);
    setEditing(id);
  }

  function finishText(id: string, text: string, contentHeight: number) {
    setEditing((cur) => (cur === id ? null : cur));
    const obj = current.current.objects.find((row) => row.id === id);
    if (!obj) return;
    if (obj.type === "connector") {
      update({ ...obj, label: text.trim() || undefined });
      return;
    }
    if (obj.type === "text" && !text.trim()) {
      history.commit(dropBoardObjects(current.current, [id]));
      return;
    }
    const grows = obj.type === "sticky" || obj.type === "text";
    const need = Math.ceil((contentHeight + 18) / BOARD_GRID) * BOARD_GRID;
    update({ ...obj, text, h: grows && contentHeight + 18 > obj.h + 2 ? need : obj.h });
  }

  function askLocus(action: BoardAiActionId = "ask") {
    if (action === "cluster") {
      const next = clusterBoardStickies(current.current.objects, selected);
      if (!next.frameIds.length) return;
      commitObjects(next.objects);
      setSelected(next.frameIds);
      return;
    }
    props.onAskLocus?.(boardAiPrompt(current.current, selected, action));
  }

  function openRun(ids: string[] = selected) {
    const rows = current.current.objects.filter((row) => ids.includes(row.id));
    const first = rows[0];
    if (!first) return;
    if (rows.length === 1 && first.type === "frame") {
      setRun({ title: first.text || "this frame", frameId: first.id });
    } else {
      const title = rows.length === 1 ? "this object" : `${rows.length} objects`;
      setRun({ title, objectIds: rows.map((row) => row.id) });
    }
  }

  const doCommand = useRef<BoardObjectActions>(null!);
  doCommand.current = {
    change: update,
    select: (id) => setSelected([id]),
    edit,
    finishText,
    openCite: props.onOpenCite,
    openComments: setCommentFor,
    toggleDone: (id) => {
      const obj = current.current.objects.find((row) => row.id === id);
      if (obj) update({ ...obj, done: obj.done ? undefined : true });
    },
    run: (id) => openRun([id]),
  };
  const actions = useMemo<BoardObjectActions>(
    () => ({
      change: (next, record) => doCommand.current.change(next, record),
      select: (id) => doCommand.current.select(id),
      edit: (id) => doCommand.current.edit(id),
      finishText: (id, text, height) => doCommand.current.finishText(id, text, height),
      openCite: (cite) => doCommand.current.openCite(cite),
      openComments: (id) => doCommand.current.openComments(id),
      toggleDone: (id) => doCommand.current.toggleDone(id),
      run: (id) => doCommand.current.run(id),
    }),
    [],
  );

  // --- adding ------------------------------------------------------------------------------

  /** An empty spot near the middle of what is on screen. */
  function slot(size: { w: number; h: number }): Point {
    const mid = view.center();
    const box = { x: mid.x - size.w / 2, y: mid.y - size.h / 2, ...size };
    const free = !objects.some(
      (row) =>
        row.type !== "frame" &&
        row.type !== "connector" &&
        row.x < box.x + box.w &&
        row.x + row.w > box.x &&
        row.y < box.y + box.h &&
        row.y + row.h > box.y,
    );
    if (free || !objects.length) return { x: snapBoardCoord(box.x), y: snapBoardCoord(box.y) };
    return boardFreeSlot(objects, size);
  }

  function reveal(rows: BoardObject[]) {
    const box = selectionBounds(
      rows,
      rows.map((row) => row.id),
    );
    if (!box) return;
    const { w, h } = view.viewport();
    const { x, y, z } = view.live.current;
    const seen = box.x < x + w / z && box.x + box.w > x && box.y < y + h / z && box.y + box.h > y;
    if (!seen) view.centerOn({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
  }

  function place(kind: BoardTool, at: Point, drawn?: { w: number; h: number }) {
    if (kind === "select" || kind === "pan" || kind === "comment") return;
    if (kind === "connector" || kind === "draw") return;
    const size = drawn ?? BOARD_DEFAULT_SIZE[kind];
    const centered = !drawn && kind !== "text" && kind !== "frame";
    const obj: BoardObject = {
      id: newId(),
      type: kind,
      x: snapBoardCoord(centered ? at.x - size.w / 2 : at.x),
      y: snapBoardCoord(centered ? at.y - size.h / 2 : at.y),
      w: size.w,
      h: size.h,
      text: "",
    };
    if (kind === "sticky") obj.color = "amber";
    if (kind === "shape") obj.shape = shape;
    if (kind === "frame") obj.text = "Frame";
    if (kind === "mermaid") obj.text = DIAGRAM_START;
    if (kind === "table") {
      obj.text = "Table";
      obj.table = emptyBoardTable();
    }
    if (kind === "timeline") {
      obj.text = "Timeline";
      obj.timeline = emptyBoardTimeline();
    }
    insert([obj]);
    setShapeOpen(false);
    if (kind !== "table" && kind !== "timeline") setEditing(obj.id);
  }

  function addCard(cite: BoardCite, at?: Point) {
    const bound = bindBoardCite(cite, cites);
    const size = BOARD_DEFAULT_SIZE.card;
    const pos = at ?? slot(size);
    const obj: BoardObject = {
      id: newId(),
      type: "card",
      x: snapBoardCoord(pos.x),
      y: snapBoardCoord(pos.y),
      ...size,
      cite: bound,
      text: bound.label,
    };
    insert([obj]);
    reveal([obj]);
    setCardOpen(false);
  }

  async function addImages(files: File[], at?: Point) {
    const pos = at ?? slot({ w: 240, h: 180 });
    const added: BoardObject[] = [];
    for (const file of files.filter(isBoardImageFile)) {
      try {
        const { assetId } = await api.uploadBoardAsset(board.id, file);
        const size = await boardImageSize(file);
        added.push({
          id: newId(),
          type: "image",
          x: snapBoardCoord(pos.x) + added.length * BOARD_GRID,
          y: snapBoardCoord(pos.y) + added.length * BOARD_GRID,
          ...size,
          assetId,
          text: file.name,
        });
      } catch (err) {
        showNotice(err instanceof Error ? err.message : "Could not add image");
      }
    }
    if (added.length) insert(added);
  }

  function pasteText(raw: string): boolean {
    const copied = parseBoardClipboard(raw);
    if (copied) {
      const copies = remapBoardObjects(copied, { dx: BOARD_GRID, dy: BOARD_GRID }).map(unlock);
      insert(copies);
      reveal(copies);
      return true;
    }
    const at = pointer.current;
    const cite = parseBoardPaste(raw);
    if (cite) {
      addCard(cite, at ?? undefined);
      return true;
    }
    const rows = boardObjectsFromText(raw, at ?? slot({ w: 160, h: 140 }));
    if (!rows.length) return false;
    insert(rows);
    return true;
  }

  function copyText(): string | undefined {
    const slice = objectsForClipboard(current.current.objects, selected);
    return slice.length ? serializeBoardClipboard(slice) : undefined;
  }

  function copySelected() {
    const text = copyText();
    if (!text) return;
    clip.current = text;
    void navigator.clipboard?.writeText?.(text).catch(() => undefined);
  }

  // --- presenting and panels -----------------------------------------------------------------

  function present(delta: number) {
    const rows = boardFramesInPresentationOrder(current.current.objects);
    if (!rows.length) {
      showNotice("Add a frame to present. Each frame is one slide.");
      return;
    }
    if (presentIndex == null) cameBack.current = view.live.current;
    const from = rows.findIndex((row) => selected.includes(row.id));
    setPresentIndex(nextPresentFrameIndex(rows.length, presentIndex, from, delta));
    setSelected([]);
    setEditing(null);
    setCommentFor(null);
    setMenu(null);
    setTool("select");
  }

  function stopPresenting() {
    setPresentIndex(null);
    view.move(cameBack.current);
  }

  function go(id: string) {
    const obj = current.current.objects.find((row) => row.id === id);
    if (!obj) return;
    setSelected([id]);
    setEditing(null);
    if (obj.type === "frame") {
      view.fit([obj]);
      return;
    }
    const box = selectionBounds(current.current.objects, [id]);
    if (!box) return;
    if (view.live.current.z < 0.5) view.zoomTo(1);
    view.centerOn({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
  }

  async function submitComment(body: string): Promise<boolean> {
    if (!commentFor) return false;
    try {
      props.onServerBoard?.(await api.addBoardComment(board.id, commentFor, body));
      return true;
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not add the comment");
      return false;
    }
  }

  async function resolveComment(comment: BoardComment, resolved: boolean) {
    try {
      props.onServerBoard?.(await api.resolveBoardComment(board.id, comment.id, resolved));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not update the comment");
    }
  }

  function pickTool(next: BoardTool) {
    setTool(next);
    setConnectorFrom(null);
    setSwapShape(false);
    if (next !== "select") setSelected([]);
  }

  // --- pointer -----------------------------------------------------------------------------

  function startPan(event: ReactPointerEvent) {
    event.preventDefault();
    const origin = { x: event.clientX, y: event.clientY };
    const start = view.live.current;
    trackPointer(
      (ev) =>
        view.move({
          z: start.z,
          x: start.x - (ev.clientX - origin.x) / start.z,
          y: start.y - (ev.clientY - origin.y) / start.z,
        }),
      () => undefined,
    );
  }

  function startMove(hit: BoardObject, start: Point, add: boolean) {
    const next = add
      ? selected.includes(hit.id)
        ? selected.filter((id) => id !== hit.id)
        : [...selected, hit.id]
      : selected.includes(hit.id)
        ? selected
        : selectionStickyStackIds(current.current.objects, hit.id);
    setSelected(next);
    setEditing(null);
    if (add) return;
    const orig = current.current.objects;
    const ids = selectionMoveIds(orig, next);
    const bounds = selectionBounds(orig, [...ids]);
    const { w, h } = view.viewport();
    const { x, y, z } = view.live.current;
    const near = orig.filter(
      (row) =>
        !ids.has(row.id) &&
        row.type !== "connector" &&
        row.type !== "ink" &&
        row.x < x + w / z &&
        row.x + row.w > x &&
        row.y < y + h / z &&
        row.y + row.h > y,
    );
    let dragged = false;
    trackPointer(
      (ev) => {
        const now = view.toWorld(ev);
        const raw = { x: now.x - start.x, y: now.y - start.y };
        if (!dragged) {
          if (Math.hypot(raw.x, raw.y) * view.live.current.z < 4) return;
          dragged = true;
          gesture.current = true;
          setDragging(true);
        }
        let dx = snapBoardCoord(raw.x);
        let dy = snapBoardCoord(raw.y);
        if (ev.altKey) {
          dx = Math.round(raw.x);
          dy = Math.round(raw.y);
          setGuides([]);
        } else if (bounds) {
          const moved = { ...bounds, x: bounds.x + raw.x, y: bounds.y + raw.y };
          const snap = snapBoardBox(moved, near, SNAP_PX / view.live.current.z);
          if (snap.dx != null) dx = Math.round(raw.x + snap.dx);
          if (snap.dy != null) dy = Math.round(raw.y + snap.dy);
          setGuides(snap.guides);
        }
        commitObjects(translateBoardObjects(orig, ids, dx, dy), false);
      },
      () => {
        if (!dragged) {
          if (selected.length > 1 && selected.includes(hit.id)) {
            setSelected(selectionStickyStackIds(current.current.objects, hit.id));
          }
          return;
        }
        gesture.current = false;
        setDragging(false);
        setGuides([]);
        const homed = rehomeBoardObjects(current.current.objects, ids);
        const stacked = maybeStackDroppedStickies(homed, ids);
        commitObjects(stacked);
        if (stacked !== homed) {
          const stack = stacked.find((row) => ids.has(row.id) && row.stackId)?.stackId;
          if (stack) setSelected(stickyStackMembers(stacked, stack).map((row) => row.id));
        }
      },
    );
  }

  /** Drag out a rectangle. A press that never moves ends with an empty one. */
  function dragRect(start: Point, done: (rect: ReturnType<typeof normalizeRect> | null) => void) {
    let rect: { x: number; y: number; w: number; h: number } | null = null;
    trackPointer(
      (ev) => {
        const now = view.toWorld(ev);
        const next = { ...start, w: now.x - start.x, h: now.y - start.y };
        if (!rect && Math.hypot(next.w, next.h) * view.live.current.z < 4) return;
        rect = next;
        setMarquee(normalizeRect(next));
      },
      () => {
        setMarquee(null);
        done(rect ? normalizeRect(rect) : null);
      },
    );
  }

  function startMarquee(start: Point, add: boolean, pressed?: BoardObject) {
    setEditing(null);
    dragRect(start, (rect) => {
      if (rect) {
        const ids = objectsInRect(current.current.objects, rect);
        setSelected(add ? Array.from(new Set([...selected, ...ids])) : ids);
      } else if (pressed) {
        setSelected(add ? Array.from(new Set([...selected, pressed.id])) : [pressed.id]);
      } else if (!add) setSelected([]);
    });
  }

  function startInk(start: Point) {
    const points = [start];
    setSelected([]);
    setInkDraft(points);
    trackPointer(
      (ev) => {
        const now = view.toWorld(ev);
        const last = points[points.length - 1]!;
        if (Math.hypot(now.x - last.x, now.y - last.y) < 0.75) return;
        points.push(now);
        setInkDraft([...points]);
      },
      () => {
        setInkDraft(null);
        const obj = boardObjectFromInkStroke(newId(), points, ink.color, ink.width);
        if (obj) {
          commitObjects(rehomeBoardObjects([...current.current.objects, ...onTop([obj])]));
        }
      },
    );
  }

  function startPort(event: ReactPointerEvent, port: BoardPort) {
    if (!only || only.type === "connector") return;
    const fromId = only.id;
    const from = boardObjectPort(only, port);
    const press = view.toWorld(event);
    let dragged = false;
    trackPointer(
      (ev) => {
        const to = view.toWorld(ev);
        dragged ||= Math.hypot(to.x - press.x, to.y - press.y) * view.live.current.z > 6;
        if (dragged) setWire({ from, to });
      },
      (ev) => {
        setWire(null);
        const to = view.toWorld(ev);
        const hit = dragged ? hitBoardObject(current.current.objects, to.x, to.y) : undefined;
        if (hit && hit.id === fromId) return;
        if (hit && hit.type !== "connector" && hit.type !== "frame") {
          commitObjects(connectBoardObjects(current.current.objects, fromId, hit.id));
          return;
        }
        spawnChild(fromId, port, dragged ? to : undefined);
      },
    );
  }

  /** Add a linked object: beside its parent, or where the connector was dropped. */
  function spawnChild(fromId: string, port: BoardPort, at?: Point) {
    const spawned = spawnConnectedBoardObject(current.current.objects, fromId, port);
    if (!spawned.id) return;
    commitObjects(
      rehomeBoardObjects(
        spawned.objects.map((row) => {
          if (row.id !== spawned.id) return row;
          const moved = at
            ? { x: snapBoardCoord(at.x - row.w / 2), y: snapBoardCoord(at.y - row.h / 2) }
            : {};
          return onTop([{ ...row, ...moved }])[0]!;
        }),
      ),
    );
    setSelected([spawned.id]);
    setEditing(spawned.id);
  }

  function startResize(event: ReactPointerEvent, handle: BoardResizeHandle) {
    const start = view.toWorld(event);
    const orig = current.current.objects;
    const ids = new Set(
      selection.filter((row) => row.type !== "connector" && !row.locked).map((row) => row.id),
    );
    if (!ids.size) return;
    // Pictures keep their shape from a corner; everything else does so only with Shift.
    const keepRatio =
      handle.length === 2 &&
      (ids.size > 1 || selection.some((row) => row.type === "image" || row.type === "ink"));
    let resized = false;
    trackPointer(
      (ev) => {
        const now = view.toWorld(ev);
        if (!resized) {
          resized = true;
          gesture.current = true;
          setDragging(true);
        }
        commitObjects(
          scaleBoardSelection(
            orig,
            ids,
            handle,
            now.x - start.x,
            now.y - start.y,
            keepRatio !== ev.shiftKey,
          ),
          false,
        );
      },
      () => {
        if (!resized) return;
        gesture.current = false;
        setDragging(false);
        commitObjects(rehomeBoardObjects(current.current.objects));
      },
    );
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    setMenu(null);
    if (event.button === 1 || (event.button === 0 && (space || tool === "pan" || presenting))) {
      startPan(event);
      return;
    }
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".board-resize, .board-port, .board-widget-ui")) {
      return;
    }
    const world = view.toWorld(event);
    if (tool === "draw") {
      startInk(world);
      return;
    }
    const hit = hitBoardObject(current.current.objects, world.x, world.y);
    if (tool === "connector") {
      if (!hit) {
        setConnectorFrom(null);
        return;
      }
      if (connectorFrom && connectorFrom !== hit.id) {
        commitObjects(connectBoardObjects(current.current.objects, connectorFrom, hit.id));
        setConnectorFrom(null);
        setTool("select");
        return;
      }
      startConnector(hit, world);
      return;
    }
    if (tool === "comment") {
      if (hit) {
        setCommentFor(hit.id);
        setTool("select");
      }
      return;
    }
    if (tool === "frame" || tool === "shape") {
      dragRect(world, (rect) => {
        const drawn =
          rect && rect.w >= BOARD_GRID * 2 && rect.h >= BOARD_GRID
            ? { w: snapBoardCoord(rect.w), h: snapBoardCoord(rect.h) }
            : undefined;
        place(tool, drawn ? rect! : world, drawn);
      });
      return;
    }
    if (tool !== "select") {
      // Placing on release keeps the new editor from losing focus to this press.
      trackPointer(
        () => undefined,
        () => place(tool, world),
      );
      return;
    }
    const target = pickBoardHit(current.current.objects, world.x, world.y, 10 / cam.z);
    if (target?.type === "connector") {
      setSelected(
        !event.shiftKey
          ? [target.id]
          : selected.includes(target.id)
            ? selected.filter((id) => id !== target.id)
            : [...selected, target.id],
      );
      setEditing(null);
      return;
    }
    if (target && !target.locked) startMove(target, world, event.shiftKey);
    else startMarquee(world, event.shiftKey, target);
  }

  /** Drag from one object to another, or click one and then the other. */
  function startConnector(from: BoardObject, start: Point) {
    setConnectorFrom(from.id);
    trackPointer(
      (ev) => {
        const to = view.toWorld(ev);
        if (Math.hypot(to.x - start.x, to.y - start.y) * view.live.current.z > 6) {
          setWire({ from: start, to });
        }
      },
      (ev) => {
        setWire(null);
        const to = view.toWorld(ev);
        const hit = hitBoardObject(current.current.objects, to.x, to.y);
        if (!hit || hit.id === from.id) return;
        commitObjects(connectBoardObjects(current.current.objects, from.id, hit.id));
        setConnectorFrom(null);
        setTool("select");
      },
    );
  }

  function onDoubleClick(event: ReactMouseEvent) {
    if (tool !== "select" || presenting) return;
    if ((event.target as HTMLElement).closest("button, input, textarea, .board-widget-ui")) return;
    const world = view.toWorld(event);
    const hit = pickBoardHit(current.current.objects, world.x, world.y, 10 / cam.z);
    if (hit?.type === "connector") edit(hit.id);
    else if (!hit || hit.type === "frame") place("sticky", world);
  }

  function onContextMenu(event: ReactMouseEvent) {
    event.preventDefault();
    if (presenting) return;
    const world = view.toWorld(event);
    menuAt.current = world;
    const hit = pickBoardHit(current.current.objects, world.x, world.y, 10 / cam.z);
    if (!hit) setSelected([]);
    else if (!selected.includes(hit.id)) {
      setSelected(selectionStickyStackIds(current.current.objects, hit.id));
    }
    setMenu({ x: event.clientX, y: event.clientY });
  }

  function onDrop(event: ReactDragEvent) {
    const images = Array.from(event.dataTransfer?.files ?? []).filter(isBoardImageFile);
    if (!images.length) return;
    event.preventDefault();
    void addImages(images, view.toWorld(event));
  }

  // --- keyboard and clipboard ----------------------------------------------------------------

  function endNudge() {
    if (!nudging.current) return;
    nudging.current = false;
    gesture.current = false;
    commitObjects(rehomeBoardObjects(current.current.objects, new Set(selected)));
  }

  function escape() {
    if (presenting) stopPresenting();
    else if (commentFor || connectorFrom || menu || shapeOpen || swapShape) {
      setCommentFor(null);
      setConnectorFrom(null);
      setMenu(null);
      setShapeOpen(false);
      setSwapShape(false);
    } else if (tool !== "select") setTool("select");
    else if (selected.length) setSelected([]);
    else setPanel(null);
    setEditing(null);
  }

  function onModKey(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase();
    if (key === "f" && !event.shiftKey) setPanel("outline");
    else if (key === "0") view.fit();
    else if (key === "=" || key === "+") view.zoomTo(view.live.current.z * 1.2);
    else if (key === "-") view.zoomTo(view.live.current.z / 1.2);
    else if (presenting) return false;
    else if (key === "z") history.step(event.shiftKey ? 1 : -1);
    else if (key === "y") history.step(1);
    else if (key === "d") duplicateSelected();
    else if (key === "a") selectAll();
    else if (key === "l" && event.shiftKey) {
      if (selected.length) toggleLock();
    } else if (key === "]" || key === "}") layerSelected(event.shiftKey ? "front" : "forward");
    else if (key === "[" || key === "{") layerSelected(event.shiftKey ? "back" : "backward");
    else return false;
    return true;
  }

  function onPlainKey(event: KeyboardEvent): boolean {
    const key = event.key;
    const onControl =
      event.target instanceof HTMLElement &&
      Boolean(event.target.closest("button, a, summary, [role='tab']"));
    if (key === "Escape") {
      escape();
      return true;
    }
    if (key === "j" || key === "J") {
      present(1);
      return true;
    }
    if (key === "k" || key === "K") {
      present(-1);
      return true;
    }
    if (presenting) {
      if (["ArrowRight", "ArrowDown", "PageDown"].includes(key)) present(1);
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(key)) present(-1);
      else return false;
      return true;
    }
    if (key === "Delete" || key === "Backspace") {
      removeSelected();
      return true;
    }
    const nudge = NUDGE[key];
    if (nudge && !onControl) {
      const ids = selectionMoveIds(current.current.objects, selected);
      if (!ids.size) return false;
      const by = BOARD_GRID * (event.shiftKey ? 5 : 1);
      nudging.current = true;
      gesture.current = true;
      commitObjects(
        translateBoardObjects(current.current.objects, ids, nudge.x * by, nudge.y * by),
        false,
      );
      return true;
    }
    if (key === "Enter" && only && !onControl) {
      if (only.type === "card" && only.cite) props.onOpenCite(only.cite);
      else edit(only.id);
      return true;
    }
    if (key === "Tab" && only && !onControl && only.type !== "connector" && !event.shiftKey) {
      spawnChild(only.id, "e");
      return true;
    }
    const next = BOARD_TOOL_KEYS[key.toLowerCase()];
    if (!next || event.shiftKey) return false;
    pickTool(next);
    setShapeOpen(next === "shape");
    return true;
  }

  function selectAll() {
    setSelected(objects.filter((row) => row.type !== "connector").map((row) => row.id));
  }

  useEffect(() => {
    const modalOpen = Boolean(cardOpen || run || planFor);
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.isComposing || modalOpen) return;
      if (typingTarget(event.target)) {
        if (event.key === "Escape" && !elsewhere(event.target)) {
          (event.target as HTMLElement).blur();
        }
        return;
      }
      if (elsewhere(event.target)) return;
      if (event.code === "Space") {
        if ((event.target as HTMLElement | null)?.closest?.("button, a, summary")) return;
        event.preventDefault();
        if (presenting) present(1);
        else setSpace(true);
        return;
      }
      const used = event.metaKey || event.ctrlKey ? onModKey(event) : onPlainKey(event);
      if (used) event.preventDefault();
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.code === "Space") setSpace(false);
      if (NUDGE[event.key]) endNudge();
    }
    function onBlur() {
      setSpace(false);
      endNudge();
    }
    function onCopy(event: ClipboardEvent) {
      if (modalOpen || typingTarget(event.target) || elsewhere(event.target)) return;
      if (window.getSelection()?.toString()) return;
      const text = copyText();
      if (!text || !event.clipboardData) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", text);
      clip.current = text;
      if (event.type === "cut") removeSelected();
    }
    function onPaste(event: ClipboardEvent) {
      if (modalOpen || presenting) return;
      if (typingTarget(event.target) || elsewhere(event.target)) return;
      const images = filesFromClipboard(event.clipboardData);
      if (images.length) {
        event.preventDefault();
        void addImages(images, pointer.current ?? undefined);
        return;
      }
      const text = event.clipboardData?.getData("text/plain") || clip.current || "";
      if (text && pasteText(text)) event.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("copy", onCopy);
    window.addEventListener("cut", onCopy);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("cut", onCopy);
      window.removeEventListener("paste", onPaste);
    };
  });

  // --- what to draw --------------------------------------------------------------------------

  const stickies = selection.filter((row) => row.type === "sticky");
  const stackId = stickies[0]?.stackId;
  const oneStack = Boolean(stackId) && stickies.every((row) => row.stackId === stackId);
  const canStack = stickies.length >= 2 && !oneStack;
  const canUnstack = stickies.some((row) => row.stackId);
  const stackCount = oneStack && stickies.length === selected.length ? stickies.length : 0;

  function screenBox(ids: string[]): ScreenBox | null {
    const box = selectionBounds(objects, ids);
    if (!box) return null;
    return {
      left: (box.x - cam.x) * cam.z,
      top: (box.y - cam.y) * cam.z,
      width: box.w * cam.z,
      height: box.h * cam.z,
    };
  }

  const selBox = selected.length && !presenting ? screenBox(selected) : null;
  const showBar = selBox && tool === "select" && !editing && !dragging && !marquee;
  const commentObj = commentFor ? byId.get(commentFor) : undefined;
  const commentBox = commentObj && !presenting ? screenBox([commentObj.id]) : null;
  const editWire = editing ? byId.get(editing) : undefined;
  const wireEnds =
    editWire?.type === "connector"
      ? [byId.get(editWire.fromId ?? ""), byId.get(editWire.toId ?? "")]
      : [];
  const wireMid =
    wireEnds[0] && wireEnds[1]
      ? boardConnectorShape(wireEnds[0], wireEnds[1], editWire).mid
      : undefined;
  const freshHere = fresh.filter((id) => byId.has(id));
  const gridStep = BOARD_GRID * cam.z * (cam.z < 0.5 ? 5 : 1);
  const status = props.saveStatus;

  return (
    <div className={`board-workspace${presenting ? " presenting" : ""}`}>
      <div className="board-main">
        <div
          ref={root}
          className={`board-stage tool-${space ? "pan" : tool}`}
          style={{
            backgroundSize: `${gridStep}px ${gridStep}px`,
            backgroundPosition: `${-cam.x * cam.z}px ${-cam.y * cam.z}px`,
          }}
          onPointerDownCapture={(event) => {
            // The press may unmount the field being typed in, and React sends no blur for that.
            const field = document.activeElement;
            if (
              field !== event.target &&
              typingTarget(field) &&
              event.currentTarget.contains(field)
            ) {
              (field as HTMLElement).blur();
            }
          }}
          onPointerDown={onPointerDown}
          onPointerMove={(event) => {
            pointer.current = view.toWorld(event);
          }}
          onPointerLeave={() => {
            pointer.current = null;
          }}
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenu}
          onDragOver={(event) => {
            if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) {
              event.preventDefault();
            }
          }}
          onDrop={onDrop}
          tabIndex={0}
          role="region"
          aria-label="Board canvas"
        >
          <div
            className="board-world"
            style={{
              transform: `translate(${-cam.x * cam.z}px, ${-cam.y * cam.z}px) scale(${cam.z})`,
            }}
          >
            {frames.map((obj) => (
              <BoardObjectView
                key={obj.id}
                boardId={board.id}
                obj={obj}
                selected={selected.includes(obj.id)}
                editing={editing === obj.id}
                comments={openComments.get(obj.id) ?? 0}
                fresh={fresh.includes(obj.id)}
                cites={cites}
                actions={actions}
              />
            ))}
            <svg className="board-wires" aria-hidden>
              <BoardConnectors objects={objects} selected={selected} />
              {wire ? (
                <path className="board-wire-preview" d={boardLineShape(wire.from, wire.to).d} />
              ) : null}
            </svg>
            {objects.map((obj) =>
              obj.type === "frame" || obj.type === "connector" ? null : (
                <BoardObjectView
                  key={obj.id}
                  boardId={board.id}
                  obj={obj}
                  selected={selected.includes(obj.id) || connectorFrom === obj.id}
                  editing={editing === obj.id}
                  comments={openComments.get(obj.id) ?? 0}
                  fresh={fresh.includes(obj.id)}
                  cites={cites}
                  actions={actions}
                />
              ),
            )}
            <svg className="board-wires over" aria-hidden>
              {inkDraft && inkDraft.length > 1 ? (
                <polyline
                  className={`board-ink-draft color-${ink.color}`}
                  strokeWidth={ink.width}
                  points={inkDraft.map((pt) => `${pt.x},${pt.y}`).join(" ")}
                />
              ) : null}
              {guides.map((row) =>
                row.axis === "x" ? (
                  <line
                    key="x"
                    className="guide"
                    x1={row.at}
                    x2={row.at}
                    y1={row.from}
                    y2={row.to}
                  />
                ) : (
                  <line
                    key="y"
                    className="guide"
                    x1={row.from}
                    x2={row.to}
                    y1={row.at}
                    y2={row.at}
                  />
                ),
              )}
            </svg>
            {editWire && wireMid ? (
              <div className="board-wire-editor" style={{ left: wireMid.x, top: wireMid.y }}>
                <BoardTextEditor
                  key={editWire.id}
                  value={editWire.label ?? ""}
                  label="Connector label"
                  single
                  onDone={(text) => finishText(editWire.id, text, 0)}
                />
              </div>
            ) : null}
            {marquee ? (
              <div
                className={`board-marquee${tool === "select" ? "" : " draw"}`}
                style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
              />
            ) : null}
          </div>
          {selBox && tool === "select" ? (
            <BoardSelectionFrame
              box={selBox}
              selected={only}
              multi={selected.length > 1}
              locked={allLocked || Boolean(editing)}
              onResizeStart={startResize}
              onPortStart={startPort}
            />
          ) : null}
        </div>

        {!objects.length && tool === "select" ? (
          <div className="board-hint">
            <strong>This board is empty</strong>
            <span>
              Double-click to add a sticky, press F to draw a frame, or paste a list or a link.
            </span>
          </div>
        ) : null}

        {presenting ? (
          <div className="board-present-bar board-float" role="toolbar" aria-label="Presentation">
            <button type="button" aria-label="Previous frame" onClick={() => present(-1)}>
              <BoardIcon name="prev" />
            </button>
            <span data-testid="board-present-hint" role="status">
              <strong>{frames[presentIndex]?.text || "Frame"}</strong>
              <span className="board-present-count">
                Presenting frame {presentIndex + 1} of {frames.length}
              </span>
            </span>
            <button type="button" aria-label="Next frame" onClick={() => present(1)}>
              <BoardIcon name="next" />
            </button>
            <button type="button" className="board-overlay-text" onClick={stopPresenting}>
              Exit
            </button>
          </div>
        ) : (
          <>
            <BoardDock
              tool={tool}
              shapeOpen={shapeOpen}
              shape={shape}
              ink={ink}
              onTool={pickTool}
              onShapeOpen={setShapeOpen}
              onShape={(kind) => {
                setShape(kind);
                pickTool("shape");
                setShapeOpen(false);
              }}
              onInk={setInk}
              onCard={() => setCardOpen(true)}
              onImages={(files) => void addImages(files)}
            />
            <div className="board-actions board-float">
              {props.onAskLocus ? (
                <Tooltip
                  label={selected.length ? "Ask about the selection" : "Ask about this board"}
                >
                  <button type="button" className="board-ask" onClick={() => askLocus()}>
                    <BoardIcon name="ask" size={16} /> Ask Locus
                  </button>
                </Tooltip>
              ) : null}
              <Tooltip label="Present frames (J)">
                <button type="button" aria-label="Present" onClick={() => present(1)}>
                  <BoardIcon name="present" />
                </button>
              </Tooltip>
              <Tooltip label={`Outline and search (${shortcutHint("board-find")})`}>
                <button
                  type="button"
                  aria-label="Outline"
                  aria-pressed={panel === "outline"}
                  onClick={() => setPanel(panel === "outline" ? null : "outline")}
                >
                  <BoardIcon name="outline" />
                </button>
              </Tooltip>
              <Tooltip label="Comments">
                <button
                  type="button"
                  aria-label={openCount ? `Comments, ${openCount} open` : "Comments"}
                  aria-pressed={panel === "comments"}
                  onClick={() => setPanel(panel === "comments" ? null : "comments")}
                >
                  <BoardIcon name="comment" />
                  {openCount ? <span className="board-count">{openCount}</span> : null}
                </button>
              </Tooltip>
            </div>
            <div className="board-corner left">
              <div className="board-history board-float">
                <Tooltip label={`Undo (${shortcutHint("undo")})`}>
                  <button
                    type="button"
                    aria-label="Undo"
                    disabled={!history.canUndo}
                    onClick={() => history.step(-1)}
                  >
                    <BoardIcon name="undo" />
                  </button>
                </Tooltip>
                <Tooltip label={`Redo (${shortcutHint("redo")})`}>
                  <button
                    type="button"
                    aria-label="Redo"
                    disabled={!history.canRedo}
                    onClick={() => history.step(1)}
                  >
                    <BoardIcon name="redo" />
                  </button>
                </Tooltip>
              </div>
              {status === "error" ? (
                <div className="board-save error board-float" role="alert">
                  <span title={props.saveError}>Not saved</span>
                  <button type="button" onClick={props.onRetrySave}>
                    Retry
                  </button>
                </div>
              ) : status ? (
                <span className="board-save">{status === "saving" ? "Saving…" : "Saved"}</span>
              ) : null}
            </div>
            <div className="board-corner right">
              {map && view.size.width ? (
                <BoardMinimap
                  objects={objects}
                  cam={cam}
                  stage={view.size}
                  onMove={view.centerOn}
                />
              ) : null}
              <div className="board-zoom board-float">
                <Tooltip label="Map">
                  <button
                    type="button"
                    aria-label="Map"
                    aria-pressed={map}
                    onClick={() => setMap(!map)}
                  >
                    <BoardIcon name="map" />
                  </button>
                </Tooltip>
                <Tooltip label="Zoom out">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    onClick={() => view.zoomTo(cam.z / 1.2)}
                  >
                    −
                  </button>
                </Tooltip>
                <Tooltip label="Zoom to 100%">
                  <button
                    type="button"
                    className="board-zoom-level"
                    aria-label={`Zoom ${Math.round(cam.z * 100)}%, reset to 100%`}
                    onClick={() => view.zoomTo(1)}
                  >
                    {Math.round(cam.z * 100)}%
                  </button>
                </Tooltip>
                <Tooltip label="Zoom in">
                  <button
                    type="button"
                    aria-label="Zoom in"
                    onClick={() => view.zoomTo(cam.z * 1.2)}
                  >
                    +
                  </button>
                </Tooltip>
                <Tooltip label={`Zoom to fit (${shortcutHint("board-fit")})`}>
                  <button type="button" aria-label="Zoom to fit" onClick={() => view.fit()}>
                    <BoardIcon name="fit" />
                  </button>
                </Tooltip>
              </div>
            </div>
            {freshHere.length ? (
              <div className="board-fresh board-float" role="status">
                <span>
                  {freshHere.length === 1 ? "1 new object" : `${freshHere.length} new objects`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelected(freshHere);
                    view.fit(freshHere.map((id) => byId.get(id)!));
                    setFresh([]);
                  }}
                >
                  Show
                </button>
              </div>
            ) : null}
          </>
        )}

        {showBar ? (
          <BoardSelectionBar
            box={selBox}
            stage={view.size}
            objects={selection}
            locked={allLocked}
            stackCount={stackCount}
            onPatch={patchSelected}
            onFontSize={(dir) => {
              const ids = new Set(selected);
              commitObjects(
                current.current.objects.map((row) =>
                  ids.has(row.id) && !row.locked && ["sticky", "text", "shape"].includes(row.type)
                    ? { ...row, fontSize: stepBoardFontSize(row.fontSize, dir) }
                    : row,
                ),
              );
            }}
            onShape={() => setSwapShape((open) => !open)}
            onAlign={alignSelected}
            onDistribute={distributeSelected}
            onTidy={tidySelected}
            onFrame={frameSelected}
            onStack={canStack ? stackSelected : undefined}
            onUnstack={canUnstack ? unstackSelected : undefined}
            onRun={() => openRun()}
            onAsk={props.onAskLocus ? askLocus : undefined}
            onBrief={
              props.onBriefCite && (only?.cite?.kind === "jira" || only?.cite?.kind === "linear")
                ? () => props.onBriefCite?.(only.cite!)
                : undefined
            }
            onLabel={() => only && edit(only.id)}
            onDuplicate={duplicateSelected}
            onComment={() => only && setCommentFor(only.id)}
            onLock={toggleLock}
            onDelete={removeSelected}
          />
        ) : null}
        {showBar && swapShape && only?.type === "shape" ? (
          <div
            className="board-shape-overlay"
            style={{
              left: Math.max(8, Math.min(selBox.left, view.size.width - 336)),
              top: Math.max(8, Math.min(selBox.top + selBox.height + 12, view.size.height - 428)),
            }}
          >
            <BoardShapePicker
              value={only.shape}
              onPick={(kind) => {
                update({ ...only, shape: kind });
                setShape(kind);
                setSwapShape(false);
              }}
              onClose={() => setSwapShape(false)}
            />
          </div>
        ) : null}
        {commentObj && commentBox ? (
          <BoardCommentPopover
            key={commentObj.id}
            subject={boardObjectLabel(commentObj)}
            comments={board.comments.filter(
              (row) => row.objectId === commentObj.id && !row.resolved,
            )}
            box={commentBox}
            stage={view.size}
            onSubmit={submitComment}
            onResolve={(row, resolved) => void resolveComment(row, resolved)}
            onClose={() => setCommentFor(null)}
          />
        ) : null}
      </div>

      {panel && !presenting ? (
        <BoardPanel
          board={board}
          tab={panel}
          selected={selected}
          onTab={setPanel}
          onClose={() => setPanel(null)}
          onGo={go}
          onOpenComments={(id) => {
            go(id);
            setCommentFor(id);
          }}
          onResolve={(row, resolved) => void resolveComment(row, resolved)}
        />
      ) : null}

      {menu ? (
        <BoardContextMenu
          x={menu.x}
          y={menu.y}
          hasSelection={selected.length > 0}
          multi={selected.length > 1}
          canDistribute={selected.length > 2}
          isFrame={only?.type === "frame"}
          canStack={canStack}
          canUnstack={canUnstack}
          locked={allLocked}
          connector={only?.type === "connector"}
          onClose={() => setMenu(null)}
          onDuplicate={duplicateSelected}
          onCopy={copySelected}
          onCut={() => {
            copySelected();
            removeSelected();
          }}
          onDelete={removeSelected}
          onLayer={layerSelected}
          onAlign={alignSelected}
          onDistribute={distributeSelected}
          onFrame={frameSelected}
          onStack={stackSelected}
          onUnstack={unstackSelected}
          onTidy={tidySelected}
          onLock={toggleLock}
          onComment={() => selected[0] && setCommentFor(selected[0])}
          onEdit={() => only && edit(only.id)}
          onFit={() => view.fit(selection)}
          onRun={() => openRun()}
          onExportFrame={() => {
            if (!only) return;
            void exportBoardPng(current.current, only.id).catch((err: unknown) =>
              showNotice(err instanceof Error ? err.message : "Could not export the frame"),
            );
          }}
          onPinPlan={props.onPinPlan && only ? () => setPlanFor(only.id) : undefined}
          onAsk={props.onAskLocus ? askLocus : undefined}
          onAddSticky={() => place("sticky", menuAt.current ?? view.center())}
          onSelectAll={selectAll}
          onFitAll={() => view.fit()}
        />
      ) : null}
      {cardOpen ? (
        <BoardCardPicker onClose={() => setCardOpen(false)} onPick={(cite) => addCard(cite)} />
      ) : null}
      {run ? (
        <BoardRunDialog
          title={run.title}
          onRun={(input) =>
            props.onRun({ ...input, frameId: run.frameId, objectIds: run.objectIds })
          }
          onClose={() => setRun(null)}
        />
      ) : null}
      {planFor ? (
        <BoardPlanPicker
          onPick={(sessionId) => {
            props.onPinPlan?.(planFor, sessionId);
            setPlanFor(null);
          }}
          onClose={() => setPlanFor(null)}
        />
      ) : null}
    </div>
  );
}
