import {
  boardCitePresentation,
  type BoardCite,
  type BoardCiteLiveContext,
  type BoardObject,
} from "@locus/shared";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { mermaidSvg } from "@/lib/mermaidDiagram";
import { BoardIcon } from "./BoardIcons";
import { BoardShapeFace } from "./BoardShapePicker";
import { BoardTableObject } from "./BoardTableObject";
import { BoardTimelineObject } from "./BoardTimelineObject";

const OBJECT_Z = 1000;

const CITE_NAME: Record<BoardCite["kind"], string> = {
  agent: "Agent",
  design: "Design",
  pull: "Pull request",
  slack: "Slack",
  file: "File",
  automation: "Job",
  jira: "Jira",
  linear: "Linear",
  brain: "Brain",
};

/** Stable across renders, so an object only redraws when it changes. */
export type BoardObjectActions = {
  /** `record: false` is one move of a drag; the drag ends with a recorded change. */
  change: (next: BoardObject, record?: boolean) => void;
  select: (id: string) => void;
  edit: (id: string) => void;
  finishText: (id: string, text: string, contentHeight: number) => void;
  openCite: (cite: BoardCite) => void;
  openComments: (id: string) => void;
  toggleDone: (id: string) => void;
  run: (id: string) => void;
};

export function BoardTextEditor(props: {
  value: string;
  label: string;
  /** One line: Enter finishes. */
  single?: boolean;
  onDone: (text: string, contentHeight: number) => void;
}) {
  const [draft, setDraft] = useState(props.value);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.select();
  }, []);
  return (
    <textarea
      ref={field}
      value={draft}
      autoFocus
      aria-label={props.label}
      onChange={(event) => setDraft(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && (props.single || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => props.onDone(draft, event.currentTarget.scrollHeight)}
    />
  );
}

function MermaidFace({ source }: { source: string }) {
  const svg = useMemo(() => mermaidSvg(source), [source]);
  if (!svg) return <pre className="board-mermaid-source">{source || "Diagram"}</pre>;
  return (
    <div
      className="board-mermaid-face"
      data-testid="board-mermaid"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function CardFace(props: {
  obj: BoardObject;
  live: ReturnType<typeof boardCitePresentation> | null;
  onOpen: (cite: BoardCite) => void;
}) {
  const { live } = props;
  const cite = props.obj.cite;
  return (
    <>
      <span className="board-card-kind">
        {cite ? CITE_NAME[cite.kind] : "Card"}
        {live?.stale ? <em>Not found</em> : null}
      </span>
      <span className="board-obj-text">{live?.label || props.obj.text || ""}</span>
      {live?.detail && !live.stale ? (
        <span className={`board-card-detail status-${live.detail.replace(/\W+/g, "-")}`}>
          {live.detail}
        </span>
      ) : null}
      {cite && !live?.stale ? (
        <button
          type="button"
          className="board-card-open"
          aria-label={`Open ${live?.label || CITE_NAME[cite.kind]}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => props.onOpen(cite)}
        >
          Open
        </button>
      ) : null}
    </>
  );
}

export const BoardObjectView = memo(function BoardObjectView(props: {
  boardId: string;
  obj: BoardObject;
  selected: boolean;
  editing: boolean;
  comments: number;
  fresh: boolean;
  cites: BoardCiteLiveContext;
  actions: BoardObjectActions;
}) {
  const { obj, actions } = props;
  const live =
    obj.type === "card" && obj.cite ? boardCitePresentation(obj.cite, props.cites) : null;
  const flags = `${props.selected ? " selected" : ""}${obj.locked ? " locked" : ""}${props.fresh ? " fresh" : ""}`;
  const finish = (text: string, height: number) => actions.finishText(obj.id, text, height);
  const pin = props.comments ? (
    <button
      type="button"
      className="board-comment-pin"
      aria-label={`${props.comments} open ${props.comments === 1 ? "comment" : "comments"}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => actions.openComments(obj.id)}
    >
      {props.comments}
    </button>
  ) : null;

  if (obj.type === "frame") {
    return (
      <div
        className={`board-obj frame color-${obj.color ?? "paper"}${flags}`}
        style={{ left: obj.x, top: obj.y, width: obj.w, height: obj.h, zIndex: obj.z ?? 0 }}
      >
        <div className="board-frame-head">
          {props.editing ? (
            <BoardTextEditor
              value={obj.text ?? ""}
              label="Frame title"
              single
              onDone={(text) => actions.finishText(obj.id, text, 0)}
            />
          ) : (
            <span
              className="board-frame-title"
              onDoubleClick={(event) => {
                event.stopPropagation();
                actions.edit(obj.id);
              }}
            >
              {obj.text || "Frame"}
            </span>
          )}
          <button
            type="button"
            className="board-run"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => actions.run(obj.id)}
          >
            Run
          </button>
        </div>
        {pin}
      </div>
    );
  }

  return (
    <div
      className={`board-obj ${obj.type} color-${obj.color ?? "paper"} shape-${obj.shape ?? "rect"}${flags}${obj.stackId ? " stacked" : ""}${obj.done ? " done" : ""}${live?.stale ? " stale" : ""}`}
      data-object={obj.id}
      style={{
        left: obj.x,
        top: obj.y,
        width: obj.w,
        height: obj.h,
        zIndex: OBJECT_Z + (obj.z ?? 0),
        fontSize:
          obj.fontSize && (obj.type === "sticky" || obj.type === "text" || obj.type === "shape")
            ? obj.fontSize
            : undefined,
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (obj.type === "card" && obj.cite) actions.openCite(obj.cite);
        else actions.edit(obj.id);
      }}
    >
      {obj.type === "image" && obj.assetId ? (
        <img
          className="board-obj-image"
          src={`/api/boards/${props.boardId}/assets/${encodeURIComponent(obj.assetId)}`}
          alt={obj.text || "Image"}
          draggable={false}
        />
      ) : obj.type === "card" ? (
        <CardFace obj={obj} live={live} onOpen={actions.openCite} />
      ) : obj.type === "table" ? (
        <BoardTableObject
          obj={obj}
          onSelect={() => actions.select(obj.id)}
          onChange={actions.change}
        />
      ) : obj.type === "timeline" ? (
        <BoardTimelineObject
          obj={obj}
          onSelect={() => actions.select(obj.id)}
          onChange={actions.change}
        />
      ) : obj.type === "ink" && obj.ink ? (
        <svg
          className="board-ink"
          viewBox={`0 0 ${Math.max(1, obj.w)} ${Math.max(1, obj.h)}`}
          preserveAspectRatio="none"
        >
          <polyline
            points={obj.ink.points.map((pt) => `${pt.x},${pt.y}`).join(" ")}
            strokeWidth={obj.ink.width ?? 2.5}
          />
        </svg>
      ) : obj.type === "shape" ? (
        <BoardShapeFace kind={obj.shape}>
          {props.editing ? (
            <BoardTextEditor value={obj.text ?? ""} label="Shape text" onDone={finish} />
          ) : (
            <span className="board-obj-text">{obj.text || ""}</span>
          )}
        </BoardShapeFace>
      ) : props.editing ? (
        <BoardTextEditor
          value={obj.text ?? ""}
          label={
            obj.type === "sticky"
              ? "Sticky text"
              : obj.type === "mermaid"
                ? "Diagram source"
                : "Text"
          }
          onDone={finish}
        />
      ) : obj.type === "mermaid" ? (
        <MermaidFace source={obj.text ?? ""} />
      ) : (
        <span className="board-obj-text">{obj.text || obj.cite?.label || ""}</span>
      )}
      {obj.type === "sticky" && !props.editing ? (
        <button
          type="button"
          className="board-done"
          aria-pressed={Boolean(obj.done)}
          aria-label={obj.done ? "Mark as not done" : "Mark as done"}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={() => actions.toggleDone(obj.id)}
        >
          <BoardIcon name="done" size={12} />
        </button>
      ) : null}
      {pin}
    </div>
  );
});
