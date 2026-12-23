import {
  BOARD_ALIGN_OPS,
  BOARD_ARROW_KINDS,
  BOARD_DISTRIBUTE_OPS,
  BOARD_LINE_KINDS,
  BOARD_PORTS,
  BOARD_RESIZE_HANDLES,
  BOARD_STICKY_COLORS,
  type BoardAiActionId,
  type BoardAlignOp,
  type BoardDistributeOp,
  type BoardObject,
  type BoardPort,
  type BoardResizeHandle,
  type BoardStickyColor,
} from "@locus/shared";
import {
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { IconChat, IconCluster, IconFrame, IconStack } from "@/components/layout/Icons";
import { MenuItem, MenuLabel, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { Tooltip } from "@/components/layout/Tooltip";
import { BoardIcon } from "./BoardIcons";

export type ScreenBox = { left: number; top: number; width: number; height: number };

const GAP = 12;
const EDGE = 8;
/** Clear of the buttons along the top and the dock on the left. */
const TOP = 62;
const LEFT = 62;

const LINE_NAMES = { elbow: "Elbow", straight: "Straight", curved: "Curved" } as const;
const ARROW_NAMES = { end: "One arrow", both: "Both ends", none: "No arrows" } as const;

export function colorName(color: BoardStickyColor): string {
  return color === "paper" ? "Neutral" : `${color[0]!.toUpperCase()}${color.slice(1)}`;
}

/** Above the selection, below it when there is no room, and always inside the stage. */
export function placeSelectionBar(
  box: ScreenBox,
  bar: { width: number; height: number },
  stage: { width: number; height: number },
): { left: number; top: number; below: boolean } {
  const above = box.top - bar.height - GAP;
  const under = box.top + box.height + GAP;
  const below = above < TOP;
  const center = box.left + box.width / 2 - bar.width / 2;
  const maxLeft = Math.max(LEFT, stage.width - bar.width - EDGE);
  const maxTop = Math.max(EDGE, stage.height - bar.height - EDGE);
  return {
    left: Math.min(Math.max(center, LEFT), maxLeft),
    top: Math.min(Math.max(below ? under : above, EDGE), maxTop),
    below,
  };
}

function BarButton(props: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  accent?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip label={props.label}>
      <button
        type="button"
        className={`board-overlay-btn${props.danger ? " danger" : ""}${props.accent ? " ask" : ""}`}
        aria-label={props.label}
        aria-pressed={props.pressed}
        onClick={props.onClick}
      >
        {props.children}
      </button>
    </Tooltip>
  );
}

/** The outline, resize handles, and connector dots around a selection. */
export function BoardSelectionFrame(props: {
  box: ScreenBox;
  selected?: BoardObject;
  multi: boolean;
  locked: boolean;
  onResizeStart: (event: ReactPointerEvent, handle: BoardResizeHandle) => void;
  onPortStart: (event: ReactPointerEvent, port: BoardPort) => void;
}) {
  const type = props.selected?.type;
  const connector = type === "connector" && !props.multi;
  const ports =
    !props.multi && !props.locked && type && !["frame", "connector", "ink"].includes(type);
  return (
    <div className={`board-overlay${connector ? " wire" : ""}`} style={props.box}>
      {!connector && !props.locked
        ? BOARD_RESIZE_HANDLES.filter((handle) => !ports || handle.length === 2).map((handle) => (
            <button
              key={handle}
              type="button"
              tabIndex={-1}
              className={`board-resize ${handle}`}
              aria-label={`Resize ${handle}`}
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                props.onResizeStart(event, handle);
              }}
            />
          ))
        : null}
      {ports
        ? BOARD_PORTS.map((port) => (
            <button
              key={port}
              type="button"
              tabIndex={-1}
              className={`board-port ${port}`}
              aria-label={`Connect ${port}`}
              title="Drag to connect, or click to add a linked note"
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                props.onPortStart(event, port);
              }}
            />
          ))
        : null}
    </div>
  );
}

export function BoardSelectionBar(props: {
  box: ScreenBox;
  stage: { width: number; height: number };
  objects: BoardObject[];
  locked: boolean;
  stackCount: number;
  onPatch: (patch: Partial<BoardObject>, types?: BoardObject["type"][]) => void;
  onFontSize: (dir: 1 | -1) => void;
  onShape: () => void;
  onAlign: (op: BoardAlignOp) => void;
  onDistribute: (axis: BoardDistributeOp) => void;
  onTidy: () => void;
  onFrame: () => void;
  onStack?: () => void;
  onUnstack?: () => void;
  onRun: () => void;
  onAsk?: (action: BoardAiActionId) => void;
  onBrief?: () => void;
  onLabel: () => void;
  onDuplicate: () => void;
  onComment: () => void;
  onLock: () => void;
  onDelete: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 40 });
  useLayoutEffect(() => {
    const rect = bar.current?.getBoundingClientRect();
    if (!rect?.width) return;
    setSize((cur) =>
      cur.width === rect.width && cur.height === rect.height
        ? cur
        : { width: rect.width, height: rect.height },
    );
  });

  const first = props.objects[0];
  if (!first) return null;
  const types = new Set(props.objects.map((row) => row.type));
  const multi = props.objects.length > 1;
  const connector = types.size === 1 && first.type === "connector";
  const all = (...want: BoardObject["type"][]) => [...types].every((row) => want.includes(row));
  const place = placeSelectionBar(props.box, size, props.stage);
  const pick = (patch: Partial<BoardObject>) => props.onPatch(patch, ["connector"]);

  return (
    <div
      ref={bar}
      className={`board-overlay-bar board-float${place.below ? " below" : ""}`}
      role="toolbar"
      aria-label="Selection"
      style={{ left: place.left, top: place.top }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {multi ? (
        <span className="board-overlay-size">
          {props.stackCount ? `Stack of ${props.stackCount}` : `${props.objects.length} selected`}
        </span>
      ) : null}
      {props.locked ? null : (
        <>
          {!all("card", "image", "table", "timeline", "mermaid", "text") ? (
            <OverflowMenu
              className="board-bar-menu"
              toggleClassName="board-overlay-btn"
              title="Color"
              label={<span className={`board-swatch color-${first.color ?? "paper"}`} />}
            >
              {BOARD_STICKY_COLORS.map((color) => (
                <MenuItem
                  key={color}
                  active={first.color === color}
                  onClick={() =>
                    props.onPatch({ color }, ["sticky", "shape", "frame", "ink", "connector"])
                  }
                >
                  <span className={`board-swatch color-${color}`} aria-hidden />
                  {colorName(color)}
                </MenuItem>
              ))}
            </OverflowMenu>
          ) : null}
          {all("sticky", "text", "shape") ? (
            <>
              <BarButton label="Smaller text" onClick={() => props.onFontSize(-1)}>
                A−
              </BarButton>
              <BarButton label="Larger text" onClick={() => props.onFontSize(1)}>
                A+
              </BarButton>
            </>
          ) : null}
          {first.type === "shape" && !multi ? (
            <BarButton label="Change shape" onClick={props.onShape}>
              <BoardIcon name="shape" size={16} />
            </BarButton>
          ) : null}
          {connector ? (
            <>
              <OverflowMenu
                className="board-bar-menu"
                toggleClassName="board-overlay-btn"
                title="Line style"
                label={<BoardIcon name="route" size={16} />}
              >
                {BOARD_LINE_KINDS.map((line) => (
                  <MenuItem
                    key={line}
                    active={(first.line ?? "elbow") === line}
                    onClick={() => pick({ line })}
                  >
                    {LINE_NAMES[line]}
                  </MenuItem>
                ))}
                <MenuSep />
                {BOARD_ARROW_KINDS.map((arrows) => (
                  <MenuItem
                    key={arrows}
                    active={(first.arrows ?? "end") === arrows}
                    onClick={() => pick({ arrows })}
                  >
                    {ARROW_NAMES[arrows]}
                  </MenuItem>
                ))}
                <MenuSep />
                <MenuItem
                  checked={Boolean(first.dashed)}
                  onClick={() => pick({ dashed: first.dashed ? undefined : true })}
                >
                  Dashed
                </MenuItem>
                {!multi ? (
                  <MenuItem onClick={() => pick({ fromId: first.toId, toId: first.fromId })}>
                    Reverse direction
                  </MenuItem>
                ) : null}
              </OverflowMenu>
              {!multi ? (
                <button type="button" className="board-overlay-text" onClick={props.onLabel}>
                  {first.label ? "Edit label" : "Add label"}
                </button>
              ) : null}
            </>
          ) : null}
          {multi && !connector ? (
            <>
              <OverflowMenu
                className="board-bar-menu"
                toggleClassName="board-overlay-btn"
                title="Align and distribute"
                label={<BoardIcon name="align" size={16} />}
              >
                <MenuLabel>Align</MenuLabel>
                {BOARD_ALIGN_OPS.map((op) => (
                  <MenuItem key={op} onClick={() => props.onAlign(op)}>
                    Align {op}
                  </MenuItem>
                ))}
                <MenuSep />
                {BOARD_DISTRIBUTE_OPS.map((axis) => (
                  <MenuItem
                    key={axis}
                    disabled={props.objects.length < 3}
                    onClick={() => props.onDistribute(axis)}
                  >
                    Distribute {axis}
                  </MenuItem>
                ))}
              </OverflowMenu>
              <BarButton label="Frame selection" onClick={props.onFrame}>
                <IconFrame />
              </BarButton>
            </>
          ) : null}
          {(multi && !connector) || first.type === "frame" ? (
            <BarButton label="Tidy up" onClick={props.onTidy}>
              <BoardIcon name="tidy" size={16} />
            </BarButton>
          ) : null}
          {props.onStack ? (
            <BarButton label="Stack stickies" onClick={props.onStack}>
              <IconStack />
            </BarButton>
          ) : null}
          {props.onUnstack ? (
            <BarButton label="Unstack" onClick={props.onUnstack}>
              <IconStack />
            </BarButton>
          ) : null}
          {multi && types.has("sticky") && props.onAsk ? (
            <BarButton label="Cluster stickies" onClick={() => props.onAsk?.("cluster")}>
              <IconCluster />
            </BarButton>
          ) : null}
          <span className="board-overlay-sep" />
        </>
      )}
      {!connector ? (
        <>
          <BarButton label="Run" onClick={props.onRun}>
            <BoardIcon name="run" size={16} />
          </BarButton>
          {props.onAsk ? (
            <BarButton label="Ask Locus" accent onClick={() => props.onAsk?.("ask")}>
              <BoardIcon name="ask" size={16} />
            </BarButton>
          ) : null}
          {props.onBrief ? (
            <button type="button" className="board-overlay-text" onClick={props.onBrief}>
              Brief from Brain
            </button>
          ) : null}
          {!multi ? (
            <BarButton label="Comment" onClick={props.onComment}>
              <IconChat />
            </BarButton>
          ) : null}
          <span className="board-overlay-sep" />
        </>
      ) : null}
      <BarButton
        label={props.locked ? "Unlock" : "Lock"}
        pressed={props.locked}
        onClick={props.onLock}
      >
        <BoardIcon name={props.locked ? "lock" : "unlock"} size={16} />
      </BarButton>
      {!connector ? (
        <BarButton label="Duplicate" onClick={props.onDuplicate}>
          <BoardIcon name="duplicate" size={16} />
        </BarButton>
      ) : null}
      {!props.locked ? (
        <BarButton label="Delete" danger onClick={props.onDelete}>
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 7h16M10 3h4M6 7l1 14h10l1-14M10 11v6M14 11v6" />
          </svg>
        </BarButton>
      ) : null}
    </div>
  );
}
