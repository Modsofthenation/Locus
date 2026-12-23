import { cameraToFit, type BoardObject } from "@locus/shared";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export type BoardCamera = { x: number; y: number; z: number };

export const BOARD_ZOOM_MIN = 0.1;
export const BOARD_ZOOM_MAX = 4;

const FIT_MAX = 1.25;

/** Room the dock and the corner controls take from the stage. */
const CHROME = { left: 64, top: 60, right: 16, bottom: 60 };

function fitCamera(rows: BoardObject[], view: { w: number; h: number }, chrome: boolean) {
  const inset =
    chrome && view.w > 480 && view.h > 360 ? CHROME : { left: 0, top: 0, right: 0, bottom: 0 };
  const w = view.w - inset.left - inset.right;
  const h = view.h - inset.top - inset.bottom;
  let cam = cameraToFit(rows, { w, h });
  if (chrome && cam.z > FIT_MAX) {
    // A few small objects should not fill the screen.
    cam = {
      z: FIT_MAX,
      x: cam.x + (w / cam.z - w / FIT_MAX) / 2,
      y: cam.y + (h / cam.z - h / FIT_MAX) / 2,
    };
  }
  return { z: cam.z, x: cam.x - inset.left / cam.z, y: cam.y - inset.top / cam.z };
}

/** Where each board was left, for as long as the app is open. */
const remembered = new Map<string, BoardCamera>();

export function useBoardCamera(
  boardId: string,
  stage: RefObject<HTMLDivElement | null>,
  objects: BoardObject[],
) {
  const [cam, setCam] = useState<BoardCamera>(
    () => remembered.get(boardId) ?? { x: -40, y: -40, z: 1 },
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  const live = useRef(cam);
  live.current = cam;
  const opened = useRef(remembered.has(boardId));

  function move(next: BoardCamera) {
    live.current = next;
    setCam(next);
  }

  function viewport() {
    const rect = stage.current?.getBoundingClientRect();
    return { w: rect?.width || 800, h: rect?.height || 560 };
  }

  function fit(rows: BoardObject[] = objects, chrome = true) {
    move(fitCamera(rows, viewport(), chrome));
  }

  function zoomTo(nextZ: number, origin?: { x: number; y: number }) {
    const from = live.current;
    const z = Math.min(BOARD_ZOOM_MAX, Math.max(BOARD_ZOOM_MIN, nextZ));
    const view = viewport();
    const world = origin ?? { x: view.w / 2 / from.z + from.x, y: view.h / 2 / from.z + from.y };
    move({
      z,
      x: world.x - (world.x - from.x) * (from.z / z),
      y: world.y - (world.y - from.y) * (from.z / z),
    });
  }

  function toWorld(event: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = stage.current?.getBoundingClientRect();
    const { x, y, z } = live.current;
    return {
      x: (event.clientX - (rect?.left ?? 0)) / z + x,
      y: (event.clientY - (rect?.top ?? 0)) / z + y,
    };
  }

  function center(): { x: number; y: number } {
    const view = viewport();
    const { x, y, z } = live.current;
    return { x: x + view.w / 2 / z, y: y + view.h / 2 / z };
  }

  function centerOn(point: { x: number; y: number }) {
    const view = viewport();
    const { z } = live.current;
    move({ z, x: point.x - view.w / 2 / z, y: point.y - view.h / 2 / z });
  }

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      setSize((cur) =>
        cur.width === rect.width && cur.height === rect.height
          ? cur
          : { width: rect.width, height: rect.height },
      );
      if (opened.current) return;
      opened.current = true;
      if (objects.length) move(fitCamera(objects, { w: rect.width, h: rect.height }, true));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // The first measurement decides the opening view; later ones only track the size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (opened.current) remembered.set(boardId, cam);
  }, [boardId, cam]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // React listens for wheel passively, and a passive listener cannot stop page zoom.
    const onWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("textarea, .board-obj.selected .board-widget-ui") && !event.ctrlKey) {
        return;
      }
      event.preventDefault();
      const from = live.current;
      const unit = event.deltaMode === 1 ? 16 : 1;
      if (event.ctrlKey || event.metaKey) {
        const delta = Math.max(-60, Math.min(60, event.deltaY * unit));
        zoomTo(from.z * Math.exp(-delta * 0.006), toWorld(event));
        return;
      }
      const sideways = event.shiftKey && !event.deltaX;
      move({
        z: from.z,
        x: from.x + ((sideways ? event.deltaY : event.deltaX) * unit) / from.z,
        y: from.y + (sideways ? 0 : event.deltaY * unit) / from.z,
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // Everything the handler reads is in refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { cam, live, size, move, viewport, fit, zoomTo, toWorld, center, centerOn };
}
