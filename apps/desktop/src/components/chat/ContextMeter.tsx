import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  cachedSharePercent,
  contextFillLevel,
  contextPartMeta,
  contextSnapshot,
  contextWindowSourceLabel,
  isCliProviderKind,
  providerKindLabel,
  formatCompactNotice,
  formatContextPercent,
  formatContextUsage,
  formatTokenCount,
  visibleContextParts,
  type AgentSession,
} from "@locus/shared";
import { IconClose } from "@/components/layout/Icons";
import { useDialogFocus } from "@/lib/useDialogFocus";
import {
  fixedContainingOrigin,
  placeMenuPop,
  type PopBox,
  type PopOrigin,
} from "@/components/layout/OverflowMenu";

/** Stable card width so placement does not use a clipped getBoundingClientRect. */
export const CONTEXT_POP_WIDTH = 260;
const CONTEXT_POP_INSET = 16;
/** At or above this fill the chip warns and offers a fresh chat. */
export const CONTEXT_FULL_WARN_RATIO = 0.8;

export function contextPopWidth(viewportWidth: number, card = CONTEXT_POP_WIDTH): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return card;
  return Math.max(0, Math.min(card, viewportWidth - CONTEXT_POP_INSET));
}

export function placeContextPop(opts: {
  trigger: PopBox;
  popHeight: number;
  viewport: { width: number; height: number };
  pane?: PopBox & { width: number };
  origin?: PopOrigin;
}): { up: boolean; top: number; left: number; width: number } {
  const width = contextPopWidth(
    Math.min(opts.viewport.width, opts.pane?.width ?? opts.viewport.width),
  );
  return {
    ...placeMenuPop({
      trigger: opts.trigger,
      pop: { width, height: opts.popHeight },
      viewport: opts.viewport,
      bounds: opts.pane,
      origin: opts.origin,
      align: "left",
      prefer: "up",
    }),
    width,
  };
}

export function ContextMeter(props: {
  session: Pick<AgentSession, "model" | "context" | "charsPerToken" | "lastCompact" | "usage">;
  preview?: {
    percentage: number;
    usage: string;
    used: number;
    limit: number;
    /** Estimated tokens in the unsent draft (and pins). */
    draft?: number;
    /** Output tokens the provider holds back from the window. */
    reserved?: number;
    inspect: () => void;
  };
  kind?: string;
  baseUrl?: string;
  /** Provider name for the source line (falls back to a label for the kind). */
  providerName?: string;
  /** Per-model window overrides from Settings, used before the first prompt is measured. */
  contextWindows?: Record<string, number>;
  canClear?: boolean;
  onClear?: () => void;
  /** Start a new chat on the same workspace (the /fork action), offered when context is nearly full. */
  onNewChat?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{
    up: boolean;
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useDialogFocus(open, () => setOpen(false), pop);
  const chip = useRef<HTMLButtonElement>(null);
  const breakdown = contextSnapshot({
    model: props.session.model,
    kind: props.kind,
    baseUrl: props.baseUrl,
    name: props.providerName,
    contextWindows: props.contextWindows,
    context: props.session.context,
    charsPerToken: props.session.charsPerToken,
  });
  const level = contextFillLevel(breakdown.used, breakdown.window);
  const parts = visibleContextParts(breakdown.parts);
  const percent = formatContextPercent(breakdown.used, breakdown.window);
  const nearlyFull =
    breakdown.window > 0 && breakdown.used / breakdown.window >= CONTEXT_FULL_WARN_RATIO;
  const usage = formatContextUsage(breakdown.used, breakdown.window, {
    measured: breakdown.measured,
  });
  // Only the last prompt's cache hit says anything about this context; lifetime totals do not.
  const cachedTokens = breakdown.cachedInputTokens;
  const cachedShare = cachedSharePercent(cachedTokens, breakdown.used);
  const kindForLabel = breakdown.providerKind ?? props.kind;
  const cli = breakdown.cli ?? isCliProviderKind(kindForLabel);
  const sourceName = providerKindLabel(kindForLabel) ?? props.providerName;
  const sourceLine = [
    sourceName,
    breakdown.used > 0 ? (breakdown.measured ? "measured" : "estimated") : undefined,
    contextWindowSourceLabel(breakdown.windowSource),
  ]
    .filter(Boolean)
    .join(" · ");
  const headlinePercent = props.preview ? `${props.preview.percentage}%` : percent;

  useEffect(() => {
    if (!open) return;
    function onDoc(event: MouseEvent) {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    function relayout() {
      const menu = pop.current;
      const trigger = chip.current;
      if (!menu || !trigger) {
        setPlace(null);
        return;
      }
      const paneEl = trigger.closest(".chat");
      const paneRect = paneEl?.getBoundingClientRect();
      setPlace(
        placeContextPop({
          trigger: trigger.getBoundingClientRect(),
          popHeight: menu.offsetHeight,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          pane: paneRect
            ? {
                top: paneRect.top,
                left: paneRect.left,
                right: paneRect.right,
                bottom: paneRect.bottom,
                width: paneRect.width,
              }
            : undefined,
          origin: fixedContainingOrigin(menu),
        }),
      );
    }
    relayout();
    window.addEventListener("resize", relayout);
    window.addEventListener("scroll", relayout, true);
    const pane = chip.current?.closest(".chat");
    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            relayout();
          })
        : null;
    if (observer) {
      if (chip.current) observer.observe(chip.current);
      if (pane) observer.observe(pane);
    }
    return () => {
      window.removeEventListener("resize", relayout);
      window.removeEventListener("scroll", relayout, true);
      observer?.disconnect();
    };
  }, [open, parts.length, percent, usage, cachedTokens, props.session.lastCompact]);

  const width =
    place?.width ??
    contextPopWidth(typeof window === "undefined" ? CONTEXT_POP_WIDTH : window.innerWidth);
  const { preview } = props;
  if (percent === "0%" && !preview) return null;

  const popStyle: CSSProperties = {
    position: "fixed",
    width,
    minWidth: width,
    maxWidth: `calc(100vw - ${CONTEXT_POP_INSET}px)`,
    right: "auto",
    bottom: "auto",
    height: "auto",
    ...(place
      ? { top: place.top, left: place.left, visibility: "visible" }
      : { top: 0, left: 0, visibility: "hidden" }),
  };

  return (
    <div
      className={`context-meter ${level}${nearlyFull ? " nearly-full" : ""}${place?.up ? " up" : ""}`}
      ref={root}
    >
      <button
        ref={chip}
        type="button"
        className={preview ? "desk-ring" : "context-meter-chip"}
        style={
          preview
            ? {
                background:
                  "conic-gradient(var(--accent) " + preview.percentage + "%, var(--line) 0)",
              }
            : undefined
        }
        aria-label={
          (percent === "0%" ? "Inspect context" : "Context usage") +
          (preview ? " · " + preview.percentage + "%" : "")
        }
        aria-description={
          preview
            ? percent +
              " context used by conversation · " +
              preview.usage +
              " including draft and reserved output"
            : undefined
        }
        aria-expanded={open}
        title={
          preview
            ? "Including draft and reserved output · " + preview.usage
            : nearlyFull
              ? "Context window nearly full: older turns will be compacted. Start a new chat to keep answers sharp."
              : "Context window"
        }
        onClick={() =>
          percent === "0%" && preview ? preview.inspect() : setOpen((value) => !value)
        }
      >
        {preview ? (
          <span>{preview.percentage}%</span>
        ) : (
          <>
            <ContextBar parts={parts} window={breakdown.window} />
            <span className="context-meter-label" data-testid="context-meter-label">
              {nearlyFull ? `Context ${percent} full` : `${percent} context`}
            </span>
          </>
        )}
      </button>
      {nearlyFull && props.onNewChat ? (
        <button
          type="button"
          className="btn small ghost context-meter-fresh"
          data-testid="context-new-chat"
          title="Start a new chat on this workspace (/fork)"
          onClick={() => props.onNewChat?.()}
        >
          New chat
        </button>
      ) : null}
      {open ? (
        <div
          ref={pop}
          className={`context-meter-pop${place ? " placed" : ""}`}
          role="dialog"
          aria-label="Context breakdown"
          style={popStyle}
        >
          <div className="context-meter-pop-head">
            <strong>Context</strong>
            <button
              type="button"
              className="context-meter-close"
              aria-label="Close context breakdown"
              onClick={() => setOpen(false)}
            >
              <IconClose />
            </button>
          </div>
          <div className="context-meter-summary">
            <span data-testid="context-headline">{headlinePercent} full</span>
            <span>{formatTokenCount(breakdown.window)} window</span>
          </div>
          <p className="context-meter-source" data-testid="context-source">
            {sourceLine}
          </p>
          <dl className="context-estimate">
            <div>
              <dt>Last prompt</dt>
              <dd>{usage}</dd>
            </div>
            {preview?.draft ? (
              <div>
                <dt>Draft</dt>
                <dd>+{formatTokenCount(preview.draft)}</dd>
              </div>
            ) : null}
            {(preview?.reserved ?? breakdown.reserved) > 0 ? (
              <div>
                <dt>Reserved output</dt>
                <dd>+{formatTokenCount(preview?.reserved ?? breakdown.reserved)}</dd>
              </div>
            ) : null}
            {preview ? (
              <div>
                <dt>Remaining</dt>
                <dd>{formatTokenCount(Math.max(0, preview.limit - preview.used))}</dd>
              </div>
            ) : null}
          </dl>
          {cachedTokens ? (
            <p className="context-meter-cache" data-testid="context-cache">
              Cached {formatTokenCount(cachedTokens)}
              {cachedShare != null ? ` (${cachedShare}% of prompt)` : ""}
            </p>
          ) : null}
          {props.session.lastCompact ? (
            <p className="context-meter-cache" data-testid="context-compact">
              {formatCompactNotice(props.session.lastCompact)}
            </p>
          ) : null}
          {cli ? (
            <p className="context-meter-note" data-testid="context-cli-note">
              {sourceName ?? "This CLI"} compacts its own history. CLI overhead is its own system
              prompt, tools, MCP and rules.
            </p>
          ) : null}
          {breakdown.windowSource === "fallback" ? (
            <p className="context-meter-note" data-testid="context-window-assumed">
              Unknown model: set its window in Settings → Providers.
            </p>
          ) : null}
          <ContextBar parts={parts} window={breakdown.window} large />
          {parts.length ? (
            <ul>
              {parts.map((part) => {
                const meta = contextPartMeta(part.id);
                return (
                  <li key={part.id}>
                    <span className="context-meter-swatch" style={{ background: meta.color }} />
                    <span className="context-meter-part-label">{meta.label}</span>
                    <span className="context-meter-part-tokens">
                      {formatTokenCount(part.tokens)}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="context-meter-empty">No prompt tokens yet</p>
          )}
          {preview && (
            <button
              className="btn small context-inspect"
              onClick={() => {
                setOpen(false);
                preview.inspect();
              }}
            >
              Inspect context and pins
            </button>
          )}
          {nearlyFull && props.onNewChat ? (
            <button
              type="button"
              className="btn small context-meter-clear"
              onClick={() => {
                setOpen(false);
                props.onNewChat?.();
              }}
            >
              New chat on this workspace
            </button>
          ) : null}
          {props.canClear && props.onClear ? (
            <button
              type="button"
              className="btn small ghost context-meter-clear"
              onClick={() => {
                setOpen(false);
                props.onClear?.();
              }}
            >
              Clear chat
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ContextBar(props: {
  parts: { id: string; tokens: number }[];
  window: number;
  large?: boolean;
}) {
  const window = Math.max(1, props.window);
  return (
    <span className={`context-meter-bar${props.large ? " large" : ""}`} aria-hidden="true">
      {props.parts.map((part) => (
        <span
          key={part.id}
          className="context-meter-seg"
          style={{
            width: `${(part.tokens / window) * 100}%`,
            background: contextPartMeta(part.id).color,
          }}
        />
      ))}
    </span>
  );
}
