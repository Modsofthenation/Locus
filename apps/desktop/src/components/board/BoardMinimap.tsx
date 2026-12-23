import { boardContentBounds, type BoardObject } from "@locus/shared";
import { memo, useRef, type PointerEvent as ReactPointerEvent } from "react";

const WIDTH = 180;
const HEIGHT = 120;

type Camera = { x: number; y: number; z: number };

const Dots = memo(function Dots(props: { objects: BoardObject[] }) {
  return (
    <>
      {props.objects.map((row) =>
        row.type === "connector" ? null : (
          <rect
            key={row.id}
            className={`${row.type} color-${row.color ?? "paper"}`}
            x={row.x}
            y={row.y}
            width={row.w}
            height={row.h}
          />
        ),
      )}
    </>
  );
});

export function BoardMinimap(props: {
  objects: BoardObject[];
  cam: Camera;
  stage: { width: number; height: number };
  onMove: (center: { x: number; y: number }) => void;
}) {
  const root = useRef<SVGSVGElement>(null);
  const view = {
    x: props.cam.x,
    y: props.cam.y,
    w: props.stage.width / props.cam.z,
    h: props.stage.height / props.cam.z,
  };
  const content = boardContentBounds(props.objects, 60);
  const x = Math.min(content.x, view.x);
  const y = Math.min(content.y, view.y);
  const w = Math.max(content.x + content.w, view.x + view.w) - x;
  const h = Math.max(content.y + content.h, view.y + view.h) - y;
  const scale = Math.max(w / WIDTH, h / HEIGHT);
  const box = {
    x: x - (WIDTH * scale - w) / 2,
    y: y - (HEIGHT * scale - h) / 2,
    w: WIDTH * scale,
    h: HEIGHT * scale,
  };

  function start(event: ReactPointerEvent) {
    event.preventDefault();
    // Hold the scale still for the whole drag, or the map would slide under the pointer.
    const held = box;
    const go = (ev: { clientX: number; clientY: number }) => {
      const rect = root.current?.getBoundingClientRect();
      if (!rect?.width) return;
      props.onMove({
        x: held.x + ((ev.clientX - rect.left) / rect.width) * held.w,
        y: held.y + ((ev.clientY - rect.top) / rect.height) * held.h,
      });
    };
    go(event);
    const up = () => {
      window.removeEventListener("pointermove", go);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", go);
    window.addEventListener("pointerup", up);
  }

  return (
    <svg
      ref={root}
      className="board-minimap"
      width={WIDTH}
      height={HEIGHT}
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      role="img"
      aria-label="Board map"
      onPointerDown={start}
    >
      <Dots objects={props.objects} />
      <rect className="view" x={view.x} y={view.y} width={view.w} height={view.h} />
    </svg>
  );
}
