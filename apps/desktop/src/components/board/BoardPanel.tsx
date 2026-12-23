import {
  boardFramesInPresentationOrder,
  boardObjectName,
  type BoardComment,
  type BoardDocument,
  type BoardObject,
} from "@locus/shared";
import { useMemo, useState } from "react";
import { IconClose } from "@/components/layout/Icons";
import { FormTabs } from "@/components/layout/Select";
import { compactRelativeTime } from "@/lib/mobileShell";
import { BoardIcon } from "./BoardIcons";

export type BoardPanelTab = "outline" | "comments";

const TYPE_NAME: Record<BoardObject["type"], string> = {
  sticky: "Sticky",
  text: "Text",
  shape: "Shape",
  connector: "Connector",
  frame: "Frame",
  card: "Card",
  image: "Image",
  table: "Table",
  timeline: "Timeline",
  ink: "Drawing",
  mermaid: "Diagram",
};

export function boardObjectLabel(obj: BoardObject | undefined): string {
  return obj ? boardObjectName(obj) || `Empty ${TYPE_NAME[obj.type].toLowerCase()}` : "Deleted";
}

/** Everything an object says, so a search finds words inside tables and timelines too. */
function searchText(obj: BoardObject): string {
  return [
    obj.text,
    obj.label,
    obj.cite?.label,
    obj.cite?.key,
    ...(obj.table?.columns.map((row) => row.name) ?? []),
    ...(obj.table?.rows.flatMap((row) => Object.values(row.cells)) ?? []),
    ...(obj.timeline?.items.map((row) => row.title) ?? []),
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

export function BoardPanel(props: {
  board: BoardDocument;
  tab: BoardPanelTab;
  selected: string[];
  onTab: (tab: BoardPanelTab) => void;
  onClose: () => void;
  onGo: (id: string) => void;
  onOpenComments: (objectId: string) => void;
  onResolve: (comment: BoardComment, resolved: boolean) => void;
}) {
  const open = props.board.comments.filter((row) => !row.resolved).length;
  return (
    <aside className="board-panel" aria-label="Board panel">
      <div className="board-panel-head">
        <FormTabs
          ariaLabel="Board panel"
          value={props.tab}
          tabs={[
            { id: "outline", label: "Outline" },
            { id: "comments", label: open ? `Comments ${open}` : "Comments" },
          ]}
          onChange={props.onTab}
        />
        <button
          type="button"
          className="btn icon ghost small"
          aria-label="Close panel"
          onClick={props.onClose}
        >
          <IconClose />
        </button>
      </div>
      {props.tab === "outline" ? <Outline {...props} /> : <Comments {...props} />}
    </aside>
  );
}

function Outline(props: { board: BoardDocument; selected: string[]; onGo: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const { frames, loose, inside } = useMemo(() => {
    const rows = props.board.objects.filter((row) => row.type !== "connector");
    const ordered = boardFramesInPresentationOrder(rows);
    const known = new Set(ordered.map((row) => row.id));
    const map = new Map<string, BoardObject[]>();
    const rest: BoardObject[] = [];
    for (const row of rows) {
      if (row.type === "frame") continue;
      if (row.frameId && known.has(row.frameId)) {
        map.set(row.frameId, [...(map.get(row.frameId) ?? []), row]);
      } else rest.push(row);
    }
    return { frames: ordered, loose: rest, inside: map };
  }, [props.board.objects]);
  const q = query.trim().toLowerCase();
  const hits = q ? props.board.objects.filter((row) => searchText(row).includes(q)) : [];

  const line = (row: BoardObject, frame = false) => (
    <button
      key={row.id}
      type="button"
      className={`board-outline-row${frame ? " is-frame" : ""}${props.selected.includes(row.id) ? " active" : ""}${row.done ? " done" : ""}`}
      onClick={() => props.onGo(row.id)}
    >
      <BoardIcon name={row.type} size={14} />
      <span>{boardObjectLabel(row)}</span>
      {frame ? <small>{inside.get(row.id)?.length ?? 0}</small> : null}
      {row.locked ? <BoardIcon name="lock" size={12} /> : null}
    </button>
  );

  return (
    <div className="board-panel-body">
      <input
        className="board-field"
        type="search"
        value={query}
        autoFocus
        aria-label="Find on this board"
        placeholder="Find on this board"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && hits[0]) props.onGo(hits[0].id);
        }}
      />
      {q ? (
        <>
          <p className="board-panel-note" role="status">
            {hits.length === 1 ? "1 match" : `${hits.length} matches`}
          </p>
          {hits.slice(0, 100).map((row) => line(row))}
        </>
      ) : (
        <>
          {frames.map((frame) => (
            <section key={frame.id}>
              {line(frame, true)}
              <div className="board-outline-children">
                {(inside.get(frame.id) ?? []).map((row) => line(row))}
              </div>
            </section>
          ))}
          {loose.length ? (
            <section>
              {frames.length ? <p className="board-panel-note">Outside frames</p> : null}
              {loose.map((row) => line(row))}
            </section>
          ) : null}
          {!frames.length && !loose.length ? (
            <p className="board-panel-note">Nothing on this board yet.</p>
          ) : null}
        </>
      )}
    </div>
  );
}

function Comments(props: {
  board: BoardDocument;
  onOpenComments: (objectId: string) => void;
  onResolve: (comment: BoardComment, resolved: boolean) => void;
}) {
  const [resolved, setResolved] = useState(false);
  const rows = props.board.comments
    .filter((row) => Boolean(row.resolved) === resolved)
    .slice()
    .reverse();
  const done = props.board.comments.filter((row) => row.resolved).length;
  return (
    <div className="board-panel-body">
      {done || resolved ? (
        <button type="button" className="btn small" onClick={() => setResolved(!resolved)}>
          {resolved ? "Show open" : `Show resolved (${done})`}
        </button>
      ) : null}
      {!rows.length ? (
        <p className="board-panel-note">
          {resolved ? "No resolved comments." : "No open comments. Press C, then click an object."}
        </p>
      ) : null}
      {rows.map((row) => (
        <BoardCommentRow
          key={row.id}
          comment={row}
          subject={boardObjectLabel(props.board.objects.find((obj) => obj.id === row.objectId))}
          onSubject={() => props.onOpenComments(row.objectId)}
          onResolve={props.onResolve}
        />
      ))}
    </div>
  );
}

export function BoardCommentRow(props: {
  comment: BoardComment;
  subject?: string;
  onSubject?: () => void;
  onResolve: (comment: BoardComment, resolved: boolean) => void;
}) {
  const { comment } = props;
  return (
    <article className={`board-comment${comment.resolved ? " resolved" : ""}`}>
      {props.subject ? (
        <button type="button" className="board-comment-subject" onClick={props.onSubject}>
          {props.subject}
        </button>
      ) : null}
      <header>
        <strong>{comment.author === "agent" ? "Locus" : "You"}</strong>
        <time dateTime={comment.createdAt}>{compactRelativeTime(comment.createdAt)}</time>
        <button
          type="button"
          className="btn ghost small"
          onClick={() => props.onResolve(comment, !comment.resolved)}
        >
          {comment.resolved ? "Reopen" : "Resolve"}
        </button>
      </header>
      <p>{comment.body}</p>
    </article>
  );
}
