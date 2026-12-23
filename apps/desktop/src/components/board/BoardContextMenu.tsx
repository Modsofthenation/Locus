import {
  BOARD_AI_ACTIONS,
  BOARD_ALIGN_OPS,
  BOARD_DISTRIBUTE_OPS,
  type BoardAiActionId,
  type BoardAlignOp,
  type BoardDistributeOp,
  type BoardLayerOp,
} from "@locus/shared";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  fixedContainingOrigin,
  MenuItem,
  MenuLabel,
  MenuSep,
  placePointerMenu,
} from "@/components/layout/OverflowMenu";

export function BoardContextMenu(props: {
  x: number;
  y: number;
  hasSelection: boolean;
  multi: boolean;
  canDistribute: boolean;
  isFrame: boolean;
  canStack: boolean;
  canUnstack: boolean;
  locked: boolean;
  connector: boolean;
  onClose: () => void;
  onDuplicate: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onLayer: (op: BoardLayerOp) => void;
  onAlign: (op: BoardAlignOp) => void;
  onDistribute: (axis: BoardDistributeOp) => void;
  onFrame: () => void;
  onStack: () => void;
  onUnstack: () => void;
  onComment: () => void;
  onEdit: () => void;
  onFit: () => void;
  onRun: () => void;
  onLock: () => void;
  onTidy: () => void;
  onCut: () => void;
  onExportFrame?: () => void;
  onPinPlan?: () => void;
  onAsk?: (action: BoardAiActionId) => void;
  onAddSticky: () => void;
  onSelectAll: () => void;
  onFitAll: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    const origin = fixedContainingOrigin(menu);
    const rect = menu.getBoundingClientRect();
    const next = placePointerMenu({
      x: props.x,
      y: props.y,
      pop: {
        width: rect.width > 0 ? rect.width : 220,
        height: rect.height > 0 ? rect.height : 1,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      origin,
    });
    setPlace((cur) => (cur && cur.left === next.left && cur.top === next.top ? cur : next));
  }, [props.x, props.y]);

  const menu = (
    <>
      <button
        type="button"
        className="board-ctx-backdrop"
        aria-label="Close menu"
        onPointerDown={props.onClose}
      />
      <div
        ref={root}
        className={`menu-pop board-ctx${place ? " placed" : ""}`}
        role="menu"
        aria-label="Board"
        style={{ left: place?.left ?? props.x, top: place?.top ?? props.y }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("[role^='menuitem']")) props.onClose();
        }}
      >
        {props.onAsk
          ? BOARD_AI_ACTIONS.map((row) => (
              <MenuItem key={row.id} onClick={() => props.onAsk?.(row.id)}>
                {row.label}
              </MenuItem>
            ))
          : null}
        {props.onAsk ? <MenuSep /> : null}
        {!props.hasSelection ? (
          <>
            <MenuItem onClick={props.onAddSticky}>Add sticky here</MenuItem>
            <MenuItem onClick={props.onSelectAll}>Select all</MenuItem>
            <MenuItem onClick={props.onFitAll}>Zoom to fit</MenuItem>
          </>
        ) : (
          <>
            {!props.connector ? (
              <MenuItem onClick={props.onRun}>
                {props.isFrame ? "Run this frame" : "Run this selection"}
              </MenuItem>
            ) : null}
            {props.isFrame && props.onPinPlan ? (
              <MenuItem onClick={props.onPinPlan}>Add a plan to this frame</MenuItem>
            ) : null}
            {props.isFrame && props.onExportFrame ? (
              <MenuItem onClick={props.onExportFrame}>Export frame as PNG</MenuItem>
            ) : null}
            <MenuSep />
            <MenuItem onClick={props.onEdit}>Edit</MenuItem>
            <MenuItem disabled={props.connector} onClick={props.onComment}>
              Comment
            </MenuItem>
            <MenuItem onClick={props.onLock}>{props.locked ? "Unlock" : "Lock"}</MenuItem>
            <MenuItem onClick={props.onFit}>Zoom to selection</MenuItem>
            <MenuSep />
            <MenuItem onClick={props.onDuplicate}>Duplicate</MenuItem>
            <MenuItem onClick={props.onCopy}>Copy</MenuItem>
            <MenuItem disabled={props.locked} onClick={props.onCut}>
              Cut
            </MenuItem>
            <MenuItem danger disabled={props.locked} onClick={props.onDelete}>
              Delete
            </MenuItem>
            <MenuSep />
            <MenuLabel>Layer</MenuLabel>
            <MenuItem onClick={() => props.onLayer("front")}>Bring to front</MenuItem>
            <MenuItem onClick={() => props.onLayer("forward")}>Bring forward</MenuItem>
            <MenuItem onClick={() => props.onLayer("backward")}>Send backward</MenuItem>
            <MenuItem onClick={() => props.onLayer("back")}>Send to back</MenuItem>
            {props.multi ? (
              <>
                <MenuSep />
                <MenuLabel>Arrange</MenuLabel>
                <MenuItem onClick={props.onTidy}>Tidy up</MenuItem>
                {BOARD_ALIGN_OPS.map((op) => (
                  <MenuItem key={op} onClick={() => props.onAlign(op)}>
                    Align {op}
                  </MenuItem>
                ))}
                {BOARD_DISTRIBUTE_OPS.map((axis) => (
                  <MenuItem
                    key={axis}
                    disabled={!props.canDistribute}
                    onClick={() => props.onDistribute(axis)}
                  >
                    Distribute {axis}
                  </MenuItem>
                ))}
                <MenuItem onClick={props.onFrame}>Frame selection</MenuItem>
              </>
            ) : null}
            {props.isFrame ? <MenuItem onClick={props.onTidy}>Tidy up this frame</MenuItem> : null}
            {props.canStack ? <MenuItem onClick={props.onStack}>Stack stickies</MenuItem> : null}
            {props.canUnstack ? <MenuItem onClick={props.onUnstack}>Unstack</MenuItem> : null}
          </>
        )}
      </div>
    </>
  );

  return createPortal(menu, document.body);
}
