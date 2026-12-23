import { BOARD_STICKY_COLORS, type BoardShapeKind, type BoardStickyColor } from "@locus/shared";
import { useRef } from "react";
import { Tooltip } from "@/components/layout/Tooltip";
import { BoardIcon, type BoardIconName } from "./BoardIcons";
import { colorName } from "./BoardSelectionBar";
import { BoardShapePicker } from "./BoardShapePicker";

export type BoardTool =
  | "select"
  | "pan"
  | "sticky"
  | "text"
  | "shape"
  | "draw"
  | "connector"
  | "frame"
  | "comment"
  | "table"
  | "timeline"
  | "mermaid";

type DockRow = { id: BoardTool; label: string; hint?: string };

const TOOLS: DockRow[] = [
  { id: "select", label: "Select", hint: "V" },
  { id: "pan", label: "Pan", hint: "H" },
  { id: "sticky", label: "Sticky", hint: "N" },
  { id: "text", label: "Text", hint: "T" },
  { id: "shape", label: "Shape", hint: "R" },
  { id: "draw", label: "Draw", hint: "P" },
  { id: "connector", label: "Connector", hint: "L" },
  { id: "frame", label: "Frame", hint: "F" },
  { id: "comment", label: "Comment", hint: "C" },
];

const INSERTS: DockRow[] = [
  { id: "table", label: "Table" },
  { id: "timeline", label: "Timeline" },
  { id: "mermaid", label: "Diagram", hint: "M" },
];

export const BOARD_TOOL_KEYS: Record<string, BoardTool> = Object.fromEntries(
  [...TOOLS, ...INSERTS].flatMap((row) => (row.hint ? [[row.hint.toLowerCase(), row.id]] : [])),
);

const INK_WIDTHS = [
  { width: 2.5, label: "Thin" },
  { width: 5, label: "Medium" },
  { width: 10, label: "Thick" },
];

function DockButton(props: {
  label: string;
  hint?: string;
  icon: BoardIconName;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={props.hint ? `${props.label} (${props.hint})` : props.label}>
      <button
        type="button"
        className={props.pressed ? "active" : ""}
        aria-label={props.label}
        aria-pressed={props.pressed}
        onClick={props.onClick}
      >
        <BoardIcon name={props.icon} />
      </button>
    </Tooltip>
  );
}

export function BoardDock(props: {
  tool: BoardTool;
  shapeOpen: boolean;
  shape: BoardShapeKind;
  ink: { color: BoardStickyColor; width: number };
  onTool: (tool: BoardTool) => void;
  onShapeOpen: (open: boolean) => void;
  onShape: (kind: BoardShapeKind) => void;
  onInk: (ink: { color: BoardStickyColor; width: number }) => void;
  onCard: () => void;
  onImages: (files: File[]) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const button = (row: DockRow) => (
    <DockButton
      key={row.id}
      label={row.label}
      hint={row.hint}
      icon={row.id}
      pressed={props.tool === row.id}
      onClick={() => {
        props.onTool(row.id);
        props.onShapeOpen(row.id === "shape" && !props.shapeOpen);
      }}
    />
  );
  return (
    <div className="board-dock board-float">
      <div
        className="board-toolbar"
        role="toolbar"
        aria-label="Board tools"
        aria-orientation="vertical"
      >
        {TOOLS.map(button)}
        <span className="board-dock-sep" role="separator" />
        {INSERTS.map(button)}
        <DockButton label="Card" icon="card" onClick={props.onCard} />
        <DockButton label="Image" icon="image" onClick={() => file.current?.click()} />
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          aria-label="Add images"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length) props.onImages(files);
          }}
        />
      </div>
      {props.tool === "draw" ? (
        <div className="board-dock-flyout" role="group" aria-label="Pen">
          <div className="board-ink-colors">
            {BOARD_STICKY_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`board-swatch ink color-${color}${props.ink.color === color ? " active" : ""}`}
                aria-label={colorName(color)}
                aria-pressed={props.ink.color === color}
                onClick={() => props.onInk({ ...props.ink, color })}
              />
            ))}
          </div>
          <div className="board-ink-widths">
            {INK_WIDTHS.map((row) => (
              <button
                key={row.width}
                type="button"
                className={props.ink.width === row.width ? "active" : ""}
                aria-label={row.label}
                aria-pressed={props.ink.width === row.width}
                onClick={() => props.onInk({ ...props.ink, width: row.width })}
              >
                <span style={{ height: row.width }} />
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {props.shapeOpen ? (
        <BoardShapePicker
          value={props.shape}
          onPick={props.onShape}
          onClose={() => props.onShapeOpen(false)}
        />
      ) : null}
    </div>
  );
}
