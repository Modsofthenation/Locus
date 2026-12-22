import { CANVAS_FRAME_SRCDOC_ATTR, canvasIframeSandbox } from "@locus/shared";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { canvasSeqFromDocument, stampCanvasSeq } from "@/lib/canvasHtml";
import { canvasFrameSrc, isCanvasFrameReady, postCanvasFrameHtml } from "@/lib/canvasFrame";

/**
 * The double-buffered canvas iframe. Two slots swap so a new page paints behind the current one
 * and only comes forward once it has posted locus-canvas-ready (or the fallback fires).
 */

export type CanvasViewport = "desktop" | "tablet" | "phone" | "landscape";

type CanvasPage = {
  raw: string;
  html: string;
  key: number;
  seq: number;
  httpSrc?: string;
  httpIsolated?: boolean;
};
type SlotId = "a" | "b";

/** Promote a pending iframe if locus-canvas-ready never arrives (HTTP unique-origin, truncated HTML). */
export const CANVAS_READY_FALLBACK_MS = 1600;

function makeCanvasPage(
  raw: string,
  key: number,
  seq: number,
  httpBase?: string,
  httpIsolated?: boolean,
): CanvasPage {
  return {
    raw,
    html: httpBase ? raw : stampCanvasSeq(raw, seq),
    key,
    seq,
    httpSrc: httpBase,
    httpIsolated,
  };
}

function otherSlot(id: SlotId): SlotId {
  return id === "a" ? "b" : "a";
}

function isCanvasReady(data: unknown): data is { type: "locus-canvas-ready"; seq: number } {
  if (!data || typeof data !== "object") return false;
  const row = data as Record<string, unknown>;
  return row.type === "locus-canvas-ready" && typeof row.seq === "number";
}

/** Chromium skips srcdoc loads created while an ancestor is opacity:0 or unlaid-out. */
export function isCanvasHostHidden(node: Element | null): boolean {
  let el: HTMLElement | null = node instanceof HTMLElement ? node : null;
  while (el) {
    const inline = el.style;
    if (inline.display === "none" || inline.visibility === "hidden" || inline.opacity === "0") {
      return true;
    }
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function canvasHostHasBox(node: HTMLElement): boolean {
  const { width, height } = node.getBoundingClientRect();
  return width >= 2 && height >= 2;
}

export function CanvasPreview(props: {
  srcDoc: string;
  httpSrc?: string;
  httpIsolated?: boolean;
  paintReady: boolean;
  pageKey: string;
  viewport: CanvasViewport;
  width: number;
  height?: number;
  phoneId?: string;
  pageBg?: string;
  frameRef: RefObject<HTMLIFrameElement | null>;
  onReady?: (pageKey: string) => void;
  readyNonce?: number;
  /** Frame title; secondary frames (all viewports, compare) use their own. */
  title?: string;
  /** Lay out at the full width instead of shrinking to the stage (zoom and all-viewports). */
  exactWidth?: boolean;
}) {
  const seqRef = useRef(1);
  const keyRef = useRef(1);
  const latestRaw = useRef(props.srcDoc);
  latestRaw.current = props.srcDoc;
  const latestHttp = useRef(props.httpSrc);
  latestHttp.current = props.httpSrc;
  const latestIsolated = useRef(props.httpIsolated);
  latestIsolated.current = props.httpIsolated;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const needsReload = useRef(false);
  const [pages, setPages] = useState<{ a: CanvasPage | null; b: CanvasPage | null }>(() => ({
    a: props.paintReady
      ? makeCanvasPage(props.srcDoc, 1, 1, props.httpSrc, props.httpIsolated)
      : null,
    b: null,
  }));
  const [frontSlot, setFrontSlot] = useState<SlotId | null>(null);
  const [pendingSlot, setPendingSlot] = useState<SlotId | null>(props.paintReady ? "a" : null);
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState(props.pageKey);
  const [canMount, setCanMount] = useState(false);
  const [boot, setBoot] = useState({ a: 0, b: 0 });
  const pagesRef = useRef(pages);
  const pendingSlotRef = useRef(pendingSlot);
  pagesRef.current = pages;
  pendingSlotRef.current = pendingSlot;

  const front = frontSlot ? pages[frontSlot] : null;
  const pending = pendingSlot ? pages[pendingSlot] : null;

  if (page !== props.pageKey) {
    setPage(props.pageKey);
    setReady(false);
    if (props.paintReady && props.srcDoc !== front?.raw) {
      seqRef.current += 1;
      keyRef.current += 1;
      const target = frontSlot ? otherSlot(frontSlot) : (pendingSlot ?? "a");
      setPages((current) => ({
        ...current,
        [target]: makeCanvasPage(
          props.srcDoc,
          keyRef.current,
          seqRef.current,
          props.httpSrc,
          props.httpIsolated,
        ),
      }));
      setPendingSlot(target);
    }
  }

  function markPendingReady() {
    if (!pendingSlotRef.current) return;
    setReady(true);
  }

  function markReady(seq: number) {
    const loading = pendingSlotRef.current ? pagesRef.current[pendingSlotRef.current] : null;
    if (!loading) return;
    // seq 0 is what the preview guard posts when currentScript is missing.
    if (seq !== 0 && loading.seq !== seq) return;
    setReady(true);
  }

  function injectFrame(frame: HTMLIFrameElement) {
    if (frame.getAttribute("data-canvas-http") === "1") return;
    postCanvasFrameHtml(frame.contentWindow, frame.getAttribute(CANVAS_FRAME_SRCDOC_ATTR) ?? "");
  }

  function framePosted(frame: HTMLIFrameElement, source: MessageEventSource | null): boolean {
    if (!source) return false;
    try {
      return Boolean(frame.contentWindow && source === frame.contentWindow);
    } catch {
      return false;
    }
  }

  useLayoutEffect(() => {
    function onMessage(event: MessageEvent) {
      const root = boxRef.current;
      if (!root || !event.source) return;
      if (isCanvasReady(event.data)) {
        let matched = false;
        for (const frame of root.querySelectorAll("iframe")) {
          if (!framePosted(frame, event.source)) continue;
          matched = true;
          if (frame.classList.contains("is-pending")) {
            markPendingReady();
            return;
          }
          markReady(event.data.seq);
          return;
        }
        // Unique-origin sandboxes sometimes wrap contentWindow so strict
        // equality fails. A pending page still needs the ready ping.
        if (!matched && pendingSlotRef.current) {
          markPendingReady();
          markReady(event.data.seq);
        }
        return;
      }
      for (const frame of root.querySelectorAll("iframe")) {
        if (!framePosted(frame, event.source)) continue;
        if (isCanvasFrameReady(event.data)) {
          injectFrame(frame);
          return;
        }
      }
    }
    window.addEventListener("message", onMessage);

    const node = boxRef.current;
    let cancelled = false;
    let raf = 0;
    function arm() {
      if (cancelled) return;
      if (node && isCanvasHostHidden(node)) {
        raf = requestAnimationFrame(arm);
        return;
      }
      setCanMount(true);
    }
    arm();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  useLayoutEffect(() => {
    if (!canMount) return;
    const node = boxRef.current;
    if (!node) return;
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            if (!canvasHostHasBox(node)) {
              needsReload.current = true;
              return;
            }
            if (!needsReload.current) return;
            needsReload.current = false;
            setReady(false);
            const slot = pendingSlotRef.current;
            if (slot) setBoot((current) => ({ ...current, [slot]: current[slot] + 1 }));
          })
        : null;
    ro?.observe(node);
    if (!canvasHostHasBox(node)) needsReload.current = true;
    return () => ro?.disconnect();
  }, [canMount]);

  useEffect(() => {
    if (props.srcDoc === front?.raw && (props.httpSrc ?? "") === (front?.httpSrc ?? "")) {
      setReady(false);
      setPendingSlot(null);
      return;
    }
    if (!props.paintReady) return;
    if (props.srcDoc === pending?.raw && (props.httpSrc ?? "") === (pending?.httpSrc ?? "")) return;
    if (ready) return;
    // Do not rewrite srcDoc on an in-flight iframe once a page is already on
    // screen. Chromium often ignores later srcdoc assignments until a click.
    // latestRaw is applied when this pending page promotes.
    if (pending && front) return;
    seqRef.current += 1;
    const seq = seqRef.current;
    const target = frontSlot ? otherSlot(frontSlot) : (pendingSlot ?? "a");
    setPages((current) => ({
      ...current,
      [target]: makeCanvasPage(
        props.srcDoc,
        frontSlot ? ++keyRef.current : (current[target]?.key ?? ++keyRef.current),
        seq,
        props.httpSrc,
        props.httpIsolated,
      ),
    }));
    setPendingSlot(target);
  }, [
    props.srcDoc,
    props.httpSrc,
    props.paintReady,
    front,
    pending,
    frontSlot,
    pendingSlot,
    ready,
  ]);

  useEffect(() => {
    if (!ready || !pendingSlot || !pending) return;
    const id = requestAnimationFrame(() => {
      const queued = latestRaw.current !== pending.raw ? latestRaw.current : null;
      if (queued) {
        seqRef.current += 1;
        keyRef.current += 1;
        const nextPage = makeCanvasPage(
          queued,
          keyRef.current,
          seqRef.current,
          latestHttp.current,
          latestIsolated.current,
        );
        if (frontSlot) {
          // Remount the pending slot behind the current front instead of
          // flashing the stale snapshot.
          setPages((current) => ({ ...current, [pendingSlot]: nextPage }));
          setBoot((current) => ({ ...current, [pendingSlot]: current[pendingSlot] + 1 }));
          setReady(false);
          return;
        }
        // No front yet: promote the loaded page in place, then load queued
        // onto the other slot. setBoot here would remount the only visible iframe.
        const next = otherSlot(pendingSlot);
        setFrontSlot(pendingSlot);
        setPages((current) => ({ ...current, [next]: nextPage }));
        setPendingSlot(next);
        setReady(false);
        return;
      }
      setFrontSlot(pendingSlot);
      setPendingSlot(null);
      setReady(false);
    });
    return () => cancelAnimationFrame(id);
  }, [ready, pending, pendingSlot, frontSlot]);

  useEffect(() => {
    const root = boxRef.current;
    if (!root) return;
    for (const frame of root.querySelectorAll("iframe")) injectFrame(frame);
  }, [pages, boot, canMount]);

  useEffect(() => {
    if (!pendingSlot || ready) return;
    const id = window.setTimeout(() => markPendingReady(), CANVAS_READY_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [pendingSlot, ready, pending?.key]);

  useEffect(() => {
    if (!props.paintReady) {
      props.onReady?.(props.pageKey);
      return;
    }
    if (pending) return;
    if (front?.raw !== props.srcDoc) return;
    props.onReady?.(props.pageKey);
  }, [
    props.paintReady,
    props.pageKey,
    props.srcDoc,
    props.onReady,
    props.readyNonce,
    pending,
    front,
  ]);

  function onPendingLoad(event: { currentTarget: HTMLIFrameElement }) {
    const frame = event.currentTarget;
    injectFrame(frame);
    // HTTP canvases skip the canvas-frame runner. Unique-origin sandbox hides
    // contentDocument, so load itself means the page (and preview guard) ran.
    if (frame.getAttribute("data-canvas-http") === "1") {
      markPendingReady();
      return;
    }
    const doc = frame.contentDocument;
    const seq = canvasSeqFromDocument(doc);
    if (seq != null) {
      markReady(seq);
      return;
    }
    // about:blank has an accessible empty document and must not promote.
    // A unique-origin sandbox hides contentDocument. The runner has loaded;
    // wait for the nested canvas to post locus-canvas-ready.
    if (!doc) return;
    if (!doc.querySelector("[data-locus-preview-guard]")) return;
    markPendingReady();
  }

  const showFrames = canMount && (pages.a || pages.b);

  return (
    <div
      ref={boxRef}
      className="design-frame"
      data-viewport={props.viewport}
      data-phone={props.phoneId}
      style={{
        width: props.exactWidth ? props.width : Math.min(props.width, 1600),
        ...(props.exactWidth ? { maxWidth: "none", flex: "none" } : {}),
        ...(props.height ? { height: props.height } : {}),
        ...(props.pageBg ? { ["--canvas-page-bg" as string]: props.pageBg } : {}),
      }}
    >
      <div className="design-frame-pages">
        {showFrames
          ? (["a", "b"] as const).map((id) => {
              const slotPage = pages[id];
              if (!slotPage) return null;
              const isFront = frontSlot === id;
              const isPending = pendingSlot === id;
              return (
                <iframe
                  key={`canvas-${id}-${slotPage.key}-${boot[id]}`}
                  ref={(node) => {
                    if (isFront || (!frontSlot && isPending)) props.frameRef.current = node;
                  }}
                  className={
                    isFront
                      ? "is-front"
                      : isPending
                        ? `is-pending${ready ? " is-ready" : ""}${frontSlot ? "" : " is-solo"}`
                        : "is-idle"
                  }
                  title={props.title ?? "Design canvas"}
                  sandbox={canvasIframeSandbox(Boolean(slotPage.httpSrc && slotPage.httpIsolated))}
                  src={
                    slotPage.httpSrc
                      ? `${slotPage.httpSrc}${slotPage.httpSrc.includes("?") ? "&" : "?"}c=${slotPage.seq}`
                      : canvasFrameSrc()
                  }
                  data-srcdoc={slotPage.httpSrc ? undefined : slotPage.html}
                  data-canvas-http={slotPage.httpSrc ? "1" : undefined}
                  onLoad={isPending ? onPendingLoad : undefined}
                />
              );
            })
          : null}
      </div>
    </div>
  );
}
