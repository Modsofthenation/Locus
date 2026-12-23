import {
  BOARD_STICKY_COLORS,
  addBoardTimelineItem,
  boardDayUtc,
  boardTimelineSpan,
  shiftBoardTimelineItem,
  type BoardObject,
  type BoardTimeline,
  type BoardTimelineItem,
  type BoardTimelineScale,
} from "@locus/shared";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Select } from "@/components/layout/Select";
import { colorName } from "./BoardSelectionBar";
import { BoardWidgetTitle } from "./BoardWidgetTitle";

function monthLabel(day: string): string {
  const t = boardDayUtc(day);
  return new Date(t).toLocaleString("en", { month: "long", timeZone: "UTC" });
}

function dayLabel(day: string): string {
  return String(new Date(boardDayUtc(day)).getUTCDate());
}

function rangeDays(start: string, end: string): number {
  return Math.max(1, Math.round((boardDayUtc(end) - boardDayUtc(start)) / 86_400_000) + 1);
}

function columnsFor(scale: BoardTimelineScale, start: string, end: string): string[] {
  const days: string[] = [];
  const last = boardDayUtc(end);
  let t = boardDayUtc(start);
  const step = scale === "months" ? 30 : scale === "weeks" ? 7 : 1;
  while (t <= last) {
    days.push(new Date(t).toISOString().slice(0, 10));
    t += step * 86_400_000;
  }
  return days.length ? days : [start];
}

export function BoardTimelineObject(props: {
  obj: BoardObject;
  onChange: (next: BoardObject, record?: boolean) => void;
  onSelect: () => void;
}) {
  const timeline = props.obj.timeline;
  const chart = useRef<HTMLDivElement>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  if (!timeline) return <span className="board-obj-text">{props.obj.text || "Timeline"}</span>;
  const data = timeline;

  const span = boardTimelineSpan(data.items);
  const cols = columnsFor(data.scale, span.start, span.end);
  const total = rangeDays(span.start, span.end);
  const today = new Date().toISOString().slice(0, 10);
  const todayOff =
    today >= span.start && today <= span.end
      ? ((boardDayUtc(today) - boardDayUtc(span.start)) / 86_400_000 / total) * 100
      : undefined;

  function patch(next: BoardTimeline, record = true) {
    props.onChange({ ...props.obj, timeline: next }, record);
  }

  function patchItem(id: string, change: Partial<BoardTimelineItem>) {
    patch({
      ...data,
      items: data.items.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...change };
        // Moving one date past the other drags the other along.
        if (next.end < next.start) {
          if (change.start) next.end = next.start;
          else next.start = next.end;
        }
        return next;
      }),
    });
  }

  function finishEdit(item: BoardTimelineItem) {
    const title = draft.trim();
    if (title && title !== item.title) patchItem(item.id, { title });
    setEditId(null);
  }

  function barStyle(item: BoardTimelineItem): { left: string; width: string } {
    const start = Math.max(0, (boardDayUtc(item.start) - boardDayUtc(span.start)) / 86_400_000);
    const dur = rangeDays(item.start, item.end);
    return {
      left: `${(start / total) * 100}%`,
      width: `${Math.max(4, (dur / total) * 100)}%`,
    };
  }

  /** Drag a bar to move it, or its right edge to change how long it takes. */
  function startDrag(event: ReactPointerEvent, item: BoardTimelineItem, edge: boolean) {
    if (props.obj.locked) return;
    event.preventDefault();
    event.stopPropagation();
    props.onSelect();
    const origin = event.clientX;
    const width = chart.current?.getBoundingClientRect().width || 1;
    let next = data;
    const move = (ev: PointerEvent) => {
      const days = Math.round(((ev.clientX - origin) / width) * total);
      const shifted = shiftBoardTimelineItem(item, days);
      const moved = edge
        ? { ...item, end: shifted.end < item.start ? item.start : shifted.end }
        : shifted;
      next = { ...data, items: data.items.map((row) => (row.id === item.id ? moved : row)) };
      patch(next, false);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (next !== data) patch(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  return (
    <div className="board-timeline">
      <BoardWidgetTitle
        icon="timeline"
        value={props.obj.text || "Timeline"}
        label="Timeline title"
        onSelect={props.onSelect}
        onChange={(text) => props.onChange({ ...props.obj, text })}
      >
        <label
          className="board-widget-ui board-timeline-scale"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Select
            compact
            ariaLabel="Timeline scale"
            value={data.scale}
            options={[
              { value: "days", label: "Days" },
              { value: "weeks", label: "Weeks" },
              { value: "months", label: "Months" },
            ]}
            onChange={(value) => patch({ ...timeline, scale: value as BoardTimelineScale })}
          />
        </label>
      </BoardWidgetTitle>
      <div className="board-timeline-body">
        <aside
          className="board-timeline-list board-widget-ui"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <p>{timeline.items.length === 1 ? "1 task" : `${timeline.items.length} tasks`}</p>
          {timeline.items.map((item) =>
            editId === item.id ? (
              <form
                key={item.id}
                className="board-timeline-edit"
                onSubmit={(event) => {
                  event.preventDefault();
                  finishEdit(item);
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) finishEdit(item);
                }}
              >
                <input
                  value={draft}
                  autoFocus
                  aria-label="Task title"
                  onChange={(event) => setDraft(event.target.value)}
                />
                <input
                  type="date"
                  value={item.start}
                  aria-label="Start date"
                  onChange={(event) =>
                    event.target.value && patchItem(item.id, { start: event.target.value })
                  }
                />
                <input
                  type="date"
                  value={item.end}
                  aria-label="End date"
                  onChange={(event) =>
                    event.target.value && patchItem(item.id, { end: event.target.value })
                  }
                />
                <div className="board-timeline-colors" role="group" aria-label="Color">
                  {BOARD_STICKY_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`board-swatch color-${color}`}
                      aria-label={colorName(color)}
                      aria-pressed={(item.color ?? "amber") === color}
                      onClick={() => patchItem(item.id, { color })}
                    />
                  ))}
                </div>
                <div className="board-timeline-edit-actions">
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      setEditId(null);
                      patch({ ...data, items: data.items.filter((row) => row.id !== item.id) });
                    }}
                  >
                    Delete
                  </button>
                  <button type="submit">Done</button>
                </div>
              </form>
            ) : (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  props.onSelect();
                  setEditId(item.id);
                  setDraft(item.title);
                }}
              >
                {item.title}
              </button>
            ),
          )}
          <button
            type="button"
            className="board-table-add-row"
            aria-label="Add task"
            onClick={() => {
              props.onSelect();
              patch(addBoardTimelineItem(timeline));
            }}
          >
            + Task
          </button>
        </aside>
        <div
          ref={chart}
          className="board-timeline-chart board-widget-ui"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="board-timeline-head">
            {cols.map((day) => (
              <div key={day} className="board-timeline-col">
                {timeline.scale === "days" ? dayLabel(day) : monthLabel(day)}
                {timeline.scale !== "months" ? (
                  <span>{timeline.scale === "weeks" ? dayLabel(day) : ""}</span>
                ) : null}
              </div>
            ))}
          </div>
          {typeof todayOff === "number" ? (
            <div className="board-timeline-today" style={{ left: `${todayOff}%` }}>
              <span>Today</span>
            </div>
          ) : null}
          <div className="board-timeline-lanes">
            {timeline.items.map((item) => (
              <div key={item.id} className="board-timeline-lane">
                <button
                  type="button"
                  className={`board-timeline-bar color-${item.color ?? "amber"}`}
                  style={barStyle(item)}
                  aria-label={`${item.title} ${item.start} to ${item.end}`}
                  onPointerDown={(event) => startDrag(event, item, false)}
                >
                  {item.title}
                  <span
                    className="board-timeline-grip"
                    aria-hidden
                    onPointerDown={(event) => startDrag(event, item, true)}
                  />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
