import { useState, type ReactNode } from "react";
import { BoardIcon, type BoardIconName } from "./BoardIcons";

/** The title strip on a table or timeline. Drag the strip to move it; click the name to edit it. */
export function BoardWidgetTitle(props: {
  icon: BoardIconName;
  value: string;
  label: string;
  onSelect: () => void;
  onChange: (value: string) => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="board-widget-tab">
      <BoardIcon name={props.icon} size={14} />
      {draft !== null ? (
        <input
          className="board-widget-ui"
          value={draft}
          autoFocus
          aria-label={props.label}
          onChange={(event) => setDraft(event.target.value)}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onBlur={() => {
            const next = draft.trim();
            if (next && next !== props.value) props.onChange(next);
            setDraft(null);
          }}
        />
      ) : (
        <button
          type="button"
          className="board-widget-ui board-widget-title"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => {
            props.onSelect();
            setDraft(props.value);
          }}
        >
          {props.value}
        </button>
      )}
      {props.children}
    </div>
  );
}
