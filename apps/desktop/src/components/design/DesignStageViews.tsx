import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { CanvasPreview, type CanvasViewport } from "./CanvasPreview";
import { postCanvasTool } from "./canvasBridge";

/** Zoom presets for the design canvas. "auto" is the old behaviour: shrink to the pane. */
export const CANVAS_ZOOMS = ["auto", "fit", 0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export type CanvasZoom = (typeof CANVAS_ZOOMS)[number];

export function formatCanvasZoom(zoom: CanvasZoom): string {
  if (zoom === "auto") return "Responsive";
  if (zoom === "fit") return "Fit";
  return `${Math.round(zoom * 100)}%`;
}

export function parseCanvasZoom(value: string): CanvasZoom {
  const hit = CANVAS_ZOOMS.find((z) => String(z) === value);
  return hit ?? "auto";
}

/** The next zoom step in or out from a resolved scale (Fit resolves to its number). */
export function stepCanvasZoom(scale: number, dir: "in" | "out"): CanvasZoom {
  const fixed = CANVAS_ZOOMS.filter(
    (z): z is Exclude<CanvasZoom, "auto" | "fit"> => typeof z === "number",
  );
  if (dir === "in") return fixed.find((z) => z > scale + 0.001) ?? fixed[fixed.length - 1]!;
  return [...fixed].reverse().find((z) => z < scale - 0.001) ?? fixed[0]!;
}

export const CUSTOM_WIDTH_MIN = 280;
export const CUSTOM_WIDTH_MAX = 2560;

export function clampCustomWidth(value: number): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  return Math.min(CUSTOM_WIDTH_MAX, Math.max(CUSTOM_WIDTH_MIN, Math.round(value)));
}

/**
 * Width and height of an element's content box, kept current. Returns a callback ref so it
 * works for elements that mount later (the zoom host only exists while zoomed).
 */
export function useElementSize<T extends HTMLElement>(): [
  (node: T | null) => void,
  { width: number; height: number },
] {
  const [node, setNode] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!node) return;
    const read = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    read();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(read);
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);
  return [setNode, size];
}

/** Scale that fits `width` into `available`, never above 1. */
export function fitScale(width: number, available: number): number {
  if (!width || !available) return 1;
  return Math.min(1, Math.max(0.1, available / width));
}

/** Lays out children at `width` × `height` CSS px and scales the result. */
export function ZoomedFrame(props: {
  scale: number;
  width: number;
  height: number;
  children: ReactNode;
}) {
  const { scale, width, height } = props;
  return (
    <div
      className="design-zoom"
      data-scale={scale.toFixed(2)}
      style={{ width: Math.round(width * scale), height: Math.round(height * scale) }}
    >
      <div
        className="design-zoom-inner"
        style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }}
      >
        {props.children}
      </div>
    </div>
  );
}

export type CompareMode = "side" | "slider";

/** The canvas beside (or under a wipe of) an earlier step or a saved variant. */
export function DesignCompareView(props: {
  mode: CompareMode;
  label: string;
  srcDoc: string;
  pageBg?: string;
  onMode: (mode: CompareMode) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const [wipe, setWipe] = useState(50);
  return (
    <div className={`design-compare is-${props.mode}`} data-testid="design-compare">
      <div className="design-compare-bar" role="toolbar" aria-label="Compare">
        <span className="meta">
          <strong>{props.label}</strong> vs now
        </span>
        <div className="control-cluster" role="group" aria-label="Compare layout">
          {(["side", "slider"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`btn small ${props.mode === mode ? "on" : ""}`}
              aria-pressed={props.mode === mode}
              onClick={() => props.onMode(mode)}
            >
              {mode === "side" ? "Side by side" : "Slider"}
            </button>
          ))}
        </div>
        {props.mode === "slider" ? (
          <input
            type="range"
            min={0}
            max={100}
            value={wipe}
            className="design-compare-wipe"
            aria-label="Wipe between the two designs"
            onChange={(event) => setWipe(Number(event.target.value))}
          />
        ) : null}
        <button type="button" className="btn small ghost" onClick={props.onClose}>
          Close compare
        </button>
      </div>
      <div className="design-compare-body">
        <div
          className="design-compare-side is-then"
          style={props.mode === "slider" ? { clipPath: `inset(0 ${100 - wipe}% 0 0)` } : undefined}
        >
          <span className="design-compare-label">{props.label}</span>
          <iframe
            title="Comparison canvas"
            sandbox="allow-scripts"
            srcDoc={props.srcDoc}
            style={props.pageBg ? { background: props.pageBg } : undefined}
          />
        </div>
        {props.mode === "slider" ? (
          <div className="design-compare-divider" style={{ left: `${wipe}%` }} aria-hidden="true" />
        ) : null}
        <div className="design-compare-side is-now">
          <span className="design-compare-label">Now</span>
          {props.children}
        </div>
      </div>
    </div>
  );
}

export const ALL_VIEWPORTS: Array<{ id: CanvasViewport; label: string; width: number }> = [
  { id: "desktop", label: "Desktop", width: 1280 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "phone", label: "Phone", width: 390 },
];
const ALL_GAP = 16;
const ALL_CAPTION = 26;

/** Desktop, tablet and phone side by side at one scale, scrolling together. */
export function AllViewportsView(props: {
  srcDoc: string;
  httpSrc?: string;
  httpIsolated?: boolean;
  paintReady: boolean;
  pageKey: string;
  pageBg?: string;
  /** The desktop frame becomes the primary canvas (comments, inspect, export). */
  frameRef: RefObject<HTMLIFrameElement | null>;
  onReady?: (pageKey: string) => void;
  readyNonce?: number;
  syncScroll: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [measure, size] = useElementSize<HTMLDivElement>();
  const tabletRef = useRef<HTMLIFrameElement | null>(null);
  const phoneRef = useRef<HTMLIFrameElement | null>(null);
  const refs = [props.frameRef, tabletRef, phoneRef];
  const total = ALL_VIEWPORTS.reduce((sum, vp) => sum + vp.width, 0);
  const scale = fitScale(total, Math.max(0, size.width - ALL_GAP * (ALL_VIEWPORTS.length - 1)));
  const height = Math.max(200, (size.height - ALL_CAPTION) / scale);
  const syncRef = useRef(props.syncScroll);
  syncRef.current = props.syncScroll;

  useEffect(() => {
    // Look frames up in the DOM: each column double-buffers two iframes, and the one that just
    // loaded (and pinged ready) is not the ref yet.
    const columns = () =>
      [...(hostRef.current?.querySelectorAll<HTMLElement>(".design-all-col") ?? [])].map((col) => [
        ...col.querySelectorAll("iframe"),
      ]);
    function onMessage(event: MessageEvent) {
      const cols = columns();
      let from = -1;
      let source: HTMLIFrameElement | undefined;
      cols.forEach((frames, index) => {
        const hit = frames.find((f) => f.contentWindow && event.source === f.contentWindow);
        if (hit) {
          from = index;
          source = hit;
        }
      });
      if (from < 0 || !source) return;
      const data = event.data as { type?: string; ratio?: number } | null;
      if (data?.type === "locus-canvas-ready") {
        postCanvasTool(source, { type: "locus-tools-sync", on: syncRef.current });
        return;
      }
      if (data?.type !== "locus-tools-scrolled" || !syncRef.current) return;
      const ratio = Number(data.ratio);
      if (!Number.isFinite(ratio)) return;
      cols.forEach((frames, index) => {
        if (index === from) return;
        for (const frame of frames) postCanvasTool(frame, { type: "locus-tools-scroll", ratio });
      });
    }
    window.addEventListener("message", onMessage);
    for (const frames of columns()) {
      for (const frame of frames) {
        postCanvasTool(frame, { type: "locus-tools-sync", on: props.syncScroll });
      }
    }
    return () => window.removeEventListener("message", onMessage);
  }, [props.syncScroll]);

  return (
    <div
      className="design-all-viewports"
      ref={(node) => {
        hostRef.current = node;
        measure(node);
      }}
      data-testid="design-all-viewports"
    >
      {ALL_VIEWPORTS.map((vp, index) => (
        <figure key={vp.id} className="design-all-col">
          <figcaption>
            {vp.label} <span className="meta">{vp.width}px</span>
          </figcaption>
          <ZoomedFrame scale={scale} width={vp.width} height={height}>
            <CanvasPreview
              srcDoc={props.srcDoc}
              httpSrc={props.httpSrc}
              httpIsolated={props.httpIsolated}
              paintReady={props.paintReady}
              pageKey={props.pageKey}
              viewport={vp.id}
              width={vp.width}
              height={height}
              exactWidth
              pageBg={props.pageBg}
              frameRef={refs[index]!}
              title={index === 0 ? undefined : `${vp.label} canvas`}
              onReady={index === 0 ? props.onReady : undefined}
              readyNonce={props.readyNonce}
            />
          </ZoomedFrame>
        </figure>
      ))}
    </div>
  );
}
