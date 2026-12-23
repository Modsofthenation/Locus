import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  BOARD_STICKY_COLORS,
  cameraToFit,
  snapBoardCoord,
  type BoardCiteLiveContext,
  type BoardDocument,
  type BoardObject,
  type BoardRunTarget,
  type BoardStickyColor,
  type BoardSummary,
} from "@locus/shared";
import { api } from "@/lib/api";
import {
  clipOnWords,
  compactRelativeTime,
  groupMobileRows,
  matchesMobileQuery,
} from "@/lib/mobileShell";
import { useStore } from "@/state/store";
import { IconChevron } from "@/components/layout/Icons";
import { Mascot } from "@/components/layout/Mascot";
import { BoardConnectors } from "./BoardConnectors";
import { BoardObjectView, type BoardObjectActions } from "./BoardObjectView";
import { boardObjectLabel } from "./BoardPanel";
import { colorName } from "./BoardSelectionBar";

const TARGETS: { id: BoardRunTarget; label: string }[] = [
  { id: "agent", label: "Agent" },
  { id: "plan", label: "Plan" },
  { id: "design", label: "Design" },
];

const nothing = () => undefined;
/** The phone draws the same objects as the desktop but edits them in a sheet. */
const VIEW_ONLY: BoardObjectActions = {
  change: nothing,
  select: nothing,
  edit: nothing,
  finishText: nothing,
  openCite: nothing,
  openComments: nothing,
  toggleDone: nothing,
  run: nothing,
};

const NO_SELECTION: string[] = [];

type Camera = { x: number; y: number; z: number };

export function MobileBoardList(props: {
  onOpen: (id: string) => void;
  onBack: () => void;
  query?: string;
}) {
  const { state, dispatch } = useStore();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.boards().then(
      (boards) => {
        if (!cancelled) dispatch({ type: "boards", boards });
      },
      (err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load boards");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [dispatch]);

  const rows = (state.boards ?? []).filter(
    (row) => !row.archived && matchesMobileQuery(row.title, props.query ?? ""),
  );
  const groups = groupMobileRows(rows, "today-earlier");

  return (
    <div className="mobile-board" data-testid="mobile-board-list">
      <div className="mobile-board-head">
        <button type="button" className="mobile-text-btn" onClick={props.onBack}>
          Back
        </button>
        <h2>Boards</h2>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      {!rows.length && !error ? (
        <div className="mobile-empty">
          <Mascot pose="idle" size={64} />
          <h2>No boards yet</h2>
          <p>
            Create a board on the desktop, then open it here to add stickies, comment, or run a
            frame.
          </p>
        </div>
      ) : null}
      {groups.map((group) => (
        <section key={group.label} className="mobile-day">
          <h2>{group.label}</h2>
          <ul className="mobile-list">
            {group.items.map((row: BoardSummary) => (
              <li key={row.id}>
                <button type="button" className="mobile-row" onClick={() => props.onOpen(row.id)}>
                  <span className="mobile-row-main">
                    <span className="mobile-row-title">{clipOnWords(row.title, 48)}</span>
                    <span className="mobile-row-mono">
                      {row.objectCount} objects · {compactRelativeTime(row.updatedAt)}
                    </span>
                  </span>
                  <span className="mobile-row-chevron" aria-hidden="true">
                    <IconChevron />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function MobileBoardView(props: {
  boardId: string;
  onBack: () => void;
  onOpenAgent?: (sessionId: string) => void;
}) {
  const { state, dispatch } = useStore();
  const cached = state.boardDocuments[props.boardId];
  const [board, setBoard] = useState<BoardDocument | undefined>(cached);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [commentFor, setCommentFor] = useState<string | null>(null);
  const [commentBody, setCommentBody] = useState("");
  const [editFor, setEditFor] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editColor, setEditColor] = useState<BoardStickyColor>("amber");
  const [runFor, setRunFor] = useState<string | null>(null);
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, z: 0.55 });
  const stage = useRef<HTMLDivElement>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);
  const cites = useMemo<BoardCiteLiveContext>(
    () => ({
      sessions: state.sessions,
      repos: state.repos,
      slack: state.slackConversations,
      automations: state.automations,
    }),
    [state.sessions, state.repos, state.slackConversations, state.automations],
  );

  function fit(objects: BoardObject[]) {
    const rect = stage.current?.getBoundingClientRect();
    setCam(cameraToFit(objects, { w: rect?.width || 360, h: rect?.height || 480 }));
  }

  const opened = Boolean(board);
  useEffect(() => {
    // Fit once the stage is on screen and has a size.
    if (opened && board) fit(board.objects);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, props.boardId]);

  useEffect(() => {
    let cancelled = false;
    void api.board(props.boardId).then(
      (next) => {
        if (cancelled) return;
        setBoard(next);
        dispatch({ type: "board", board: next });
      },
      (err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load board");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [props.boardId, dispatch]);

  useEffect(() => {
    if (cached && cached.id === props.boardId) setBoard(cached);
  }, [cached, props.boardId]);

  const frames = useMemo(
    () => (board?.objects ?? []).filter((row) => row.type === "frame"),
    [board],
  );

  function applyBoard(next: BoardDocument) {
    setBoard(next);
    dispatch({ type: "board", board: next });
  }

  async function addSticky() {
    if (!board) return;
    setBusy(true);
    setError(null);
    try {
      const rect = stage.current?.getBoundingClientRect();
      const obj: BoardObject = {
        id: crypto.randomUUID(),
        type: "sticky",
        x: snapBoardCoord(cam.x + (rect?.width || 360) / 2 / cam.z - 80),
        y: snapBoardCoord(cam.y + (rect?.height || 480) / 2 / cam.z - 70),
        w: 160,
        h: 140,
        text: "",
        color: "amber",
      };
      const next = await api.upsertBoardObjects(board.id, [obj]);
      applyBoard(next);
      setEditFor(obj.id);
      setEditBody("");
      setEditColor("amber");
      setCommentFor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add sticky");
    } finally {
      setBusy(false);
    }
  }

  async function submitComment() {
    if (!board || !commentFor || !commentBody.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.addBoardComment(board.id, commentFor, commentBody.trim());
      applyBoard(next);
      setCommentFor(null);
      setCommentBody("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not comment");
    } finally {
      setBusy(false);
    }
  }

  async function saveSticky() {
    if (!board || !editFor) return;
    setBusy(true);
    setError(null);
    try {
      // Only what this sheet edits, so a move made elsewhere meanwhile stays.
      const next = await api.patchBoard(board.id, {
        changes: {
          add: [],
          patch: [{ id: editFor, set: { text: editBody, color: editColor } }],
          remove: [],
          comments: [],
        },
      });
      applyBoard(next);
      setEditFor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save sticky");
    } finally {
      setBusy(false);
    }
  }

  /** Zoom around a point on the stage, so what is under the fingers stays there. */
  function zoomBy(factor: number, at?: { x: number; y: number }) {
    const rect = stage.current?.getBoundingClientRect();
    const px = at ? at.x - (rect?.left ?? 0) : (rect?.width || 360) / 2;
    const py = at ? at.y - (rect?.top ?? 0) : (rect?.height || 480) / 2;
    setCam((prev) => {
      const z = Math.min(3, Math.max(0.1, prev.z * factor));
      return { z, x: prev.x + px / prev.z - px / z, y: prev.y + py / prev.z - py / z };
    });
  }

  async function deleteSticky() {
    if (!board || !editFor) return;
    setBusy(true);
    setError(null);
    try {
      applyBoard(
        await api.patchBoard(board.id, {
          changes: { add: [], patch: [], remove: [editFor], comments: [] },
        }),
      );
      setEditFor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete sticky");
    } finally {
      setBusy(false);
    }
  }

  async function runFrame(frameId: string, target: BoardRunTarget) {
    if (!board) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.runBoard(board.id, { frameId, target });
      applyBoard(result.board);
      setRunFor(null);
      props.onOpenAgent?.(result.sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run frame");
    } finally {
      setBusy(false);
    }
  }

  function onPointerDown(event: ReactPointerEvent) {
    if (event.button !== 0) return;
    if (!fingers.current.size) moved.current = false;
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  function onPointerMove(event: ReactPointerEvent) {
    const last = fingers.current.get(event.pointerId);
    if (!last) return;
    const now = { x: event.clientX, y: event.clientY };
    const dx = now.x - last.x;
    const dy = now.y - last.y;
    // A tap wobbles a little; only a real drag moves the board.
    if (!moved.current && Math.hypot(dx, dy) < 6) return;
    if (!moved.current) {
      moved.current = true;
      stage.current?.setPointerCapture?.(event.pointerId);
    }
    fingers.current.set(event.pointerId, now);
    const other = [...fingers.current].find(([id]) => id !== event.pointerId)?.[1];
    if (!other) {
      setCam((prev) => ({ ...prev, x: prev.x - dx / prev.z, y: prev.y - dy / prev.z }));
      return;
    }
    const before = Math.hypot(last.x - other.x, last.y - other.y) || 1;
    const after = Math.hypot(now.x - other.x, now.y - other.y);
    zoomBy(after / before, { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
  }

  function onPointerUp(event: ReactPointerEvent) {
    fingers.current.delete(event.pointerId);
  }

  function tap(row: BoardObject) {
    if (moved.current) return;
    setEditFor(null);
    setCommentFor(null);
    setRunFor(null);
    if (row.type === "frame") {
      setRunFor(row.id);
      fit([row]);
    } else if (row.type === "sticky" && !row.locked) {
      setEditFor(row.id);
      setEditBody(row.text ?? "");
      setEditColor((row.color as BoardStickyColor | undefined) ?? "amber");
    } else {
      setCommentFor(row.id);
      setCommentBody("");
    }
  }

  if (error && !board) {
    return (
      <div className="mobile-board" data-testid="mobile-board-view">
        <button type="button" className="mobile-text-btn" onClick={props.onBack}>
          Back
        </button>
        <p className="error-text">{error}</p>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="mobile-board" data-testid="mobile-board-view">
        <p className="hint">Loading board…</p>
      </div>
    );
  }

  const comments = (id: string) =>
    board.comments.filter((row) => row.objectId === id && !row.resolved).length;
  const view = (row: BoardObject) => (
    <BoardObjectView
      key={row.id}
      boardId={board.id}
      obj={row}
      selected={false}
      editing={false}
      comments={comments(row.id)}
      fresh={false}
      cites={cites}
      actions={VIEW_ONLY}
    />
  );

  return (
    <div className="mobile-board" data-testid="mobile-board-view">
      <div className="mobile-board-head">
        <button type="button" className="mobile-text-btn" onClick={props.onBack}>
          Back
        </button>
        <h2>{clipOnWords(board.title, 36)}</h2>
        <button
          type="button"
          className="mobile-text-btn"
          disabled={busy}
          onClick={() => void addSticky()}
        >
          Sticky
        </button>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      <div
        ref={stage}
        className="mobile-board-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={(event) =>
          zoomBy(event.deltaY < 0 ? 1.08 : 0.92, { x: event.clientX, y: event.clientY })
        }
      >
        <div
          className="mobile-board-world"
          style={{
            transform: `translate(${-cam.x * cam.z}px, ${-cam.y * cam.z}px) scale(${cam.z})`,
          }}
        >
          <div inert>
            {frames.map((row) => view(row))}
            <svg className="board-wires" aria-hidden>
              <BoardConnectors objects={board.objects} selected={NO_SELECTION} />
            </svg>
            {board.objects
              .filter((row) => row.type !== "connector" && row.type !== "frame")
              .map((row) => view(row))}
          </div>
          {[...frames, ...board.objects.filter((row) => row.type !== "frame")]
            .filter((row) => row.type !== "connector" && row.type !== "ink")
            .map((row) => (
              <button
                key={row.id}
                type="button"
                className={`mobile-board-hit ${row.type}${[editFor, commentFor, runFor].includes(row.id) ? " active" : ""}`}
                style={{ left: row.x, top: row.y, width: row.w, height: row.h }}
                aria-label={boardObjectLabel(row)}
                onClick={() => tap(row)}
              />
            ))}
        </div>
        <div
          className="mobile-board-zoom"
          data-testid="mobile-board-zoom"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
            −
          </button>
          <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
            +
          </button>
          <button type="button" onClick={() => fit(board.objects)}>
            Fit
          </button>
        </div>
      </div>

      {frames.length ? (
        <div className="mobile-board-frames" data-testid="mobile-board-frames">
          <p className="mobile-row-mono">Frames · tap to run</p>
          <div className="mobile-board-frame-row">
            {frames.map((frame) => (
              <button
                key={frame.id}
                type="button"
                className="mobile-board-frame-chip"
                onClick={() => setRunFor(frame.id)}
              >
                {frame.text || "Frame"}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {editFor ? (
        <div className="mobile-board-sheet" data-testid="mobile-board-sticky">
          <p className="mobile-row-mono">Sticky text</p>
          <textarea
            value={editBody}
            rows={3}
            placeholder="Write a note…"
            onChange={(event) => setEditBody(event.target.value)}
          />
          <div className="mobile-board-colors" role="group" aria-label="Color">
            {BOARD_STICKY_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`board-swatch color-${color}`}
                aria-label={colorName(color)}
                aria-pressed={editColor === color}
                onClick={() => setEditColor(color)}
              />
            ))}
          </div>
          <div className="mobile-board-sheet-actions">
            <button type="button" className="btn small" onClick={() => setEditFor(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn small danger"
              disabled={busy}
              onClick={() => void deleteSticky()}
            >
              Delete
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => {
                setCommentFor(editFor);
                setCommentBody("");
                setEditFor(null);
              }}
            >
              Comment
            </button>
            <button
              type="button"
              className="btn small primary"
              disabled={busy}
              onClick={() => void saveSticky()}
            >
              Save
            </button>
          </div>
        </div>
      ) : null}

      {commentFor ? (
        <div className="mobile-board-sheet" data-testid="mobile-board-comment">
          <p className="mobile-row-mono">
            Comment on {boardObjectLabel(board.objects.find((row) => row.id === commentFor))}
          </p>
          {board.comments
            .filter((row) => row.objectId === commentFor && !row.resolved)
            .map((row) => (
              <p key={row.id}>
                <strong>{row.author === "agent" ? "Locus" : "You"}</strong> {row.body}
              </p>
            ))}
          <textarea
            value={commentBody}
            rows={3}
            placeholder="Add a comment…"
            onChange={(event) => setCommentBody(event.target.value)}
          />
          <div className="mobile-board-sheet-actions">
            <button type="button" className="btn small" onClick={() => setCommentFor(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn small primary"
              disabled={busy || !commentBody.trim()}
              onClick={() => void submitComment()}
            >
              Comment
            </button>
          </div>
        </div>
      ) : null}

      {runFor ? (
        <div className="mobile-board-sheet" data-testid="mobile-board-run">
          <p className="mobile-row-mono">Run this frame</p>
          <div className="mobile-board-sheet-actions">
            {TARGETS.map((row) => (
              <button
                key={row.id}
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={() => void runFrame(runFor, row.id)}
              >
                {row.label}
              </button>
            ))}
            <button type="button" className="btn small" onClick={() => setRunFor(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
