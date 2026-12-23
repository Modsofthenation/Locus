import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  forgeAccessProblem,
  formatRemoteError,
  isDraftPull,
  isForgeAuthError,
  type CloneProgress,
  type PullCheck,
} from "@locus/shared";
import { CloneProgressCard } from "@/components/chat/CloneProgressCard";
import { ErrorBanner as ErrorBannerView, Skeleton } from "@/components/layout/Skeleton";
import { Splitter } from "@/components/layout/Splitter";
import { isDockerDownError } from "@/lib/automations";
import { formatMarkdown } from "@/lib/markdown";
import { stepSplitValue } from "@/lib/splitter";
import { openSettings, useStore } from "@/state/store";

export function Markdown({ text }: { text: string }) {
  return <div className="pr-md" dangerouslySetInnerHTML={{ __html: formatMarkdown(text) }} />;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

export function pullChip(row: { state: string; draft?: boolean }): { label: string; tone: string } {
  if (isDraftPull(row)) return { label: "draft", tone: "draft" };
  return { label: row.state, tone: row.state };
}

export function checkTone(status: PullCheck["status"]): "ok" | "bad" | "busy" | "muted" {
  if (status === "success") return "ok";
  if (status === "failure" || status === "error") return "bad";
  if (status === "in_progress" || status === "queued") return "busy";
  return "muted";
}

export type FetchProblem = "needs_token" | "rate_limited" | "error";

/** Classify a pull/issue list failure so the pane can say why in place. */
export function fetchProblem(error: string | null): FetchProblem | null {
  if (!error) return null;
  const message = formatRemoteError(error);
  return forgeAccessProblem(message) ?? (isForgeAuthError(message) ? "needs_token" : "error");
}

export function blockedText(what: string, problem: FetchProblem): string {
  if (problem === "needs_token") return `Can't load ${what} — add a token.`;
  if (problem === "rate_limited")
    return `Can't load ${what} — the limit for reads without a token is used up. Add a token or try again later.`;
  return `Can't load ${what}.`;
}

export function ErrorBanner({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const { dispatch } = useStore();
  // A raw docker.sock dial error is one plain sentence here; Check again lives on the callout.
  const message = isDockerDownError(error)
    ? "Docker isn't running. Start Docker, then try again."
    : formatRemoteError(error);
  return (
    <ErrorBannerView
      message={message}
      onRetry={onRetry}
      action={
        isForgeAuthError(message) ? (
          <button type="button" className="btn small" onClick={() => openSettings(dispatch, "git")}>
            Open Git settings
          </button>
        ) : null
      }
    />
  );
}

export function PullListSkeleton({ label = "Loading pull requests" }: { label?: string }) {
  return (
    <div className="pr-skeleton-list" data-testid="pr-list-skeleton">
      <Skeleton lines={6} label={label} />
    </div>
  );
}

export function PullDetailSkeleton({ label = "Loading pull request" }: { label?: string }) {
  return (
    <div className="pr-skeleton-detail" data-testid="pr-detail-skeleton">
      <Skeleton lines={5} label={label} />
    </div>
  );
}

export type IdeOpen = { label: string; cloning: boolean; waitHint: string };

export function IdeOpenBanner({ open, progress }: { open: IdeOpen; progress?: CloneProgress }) {
  if (open.cloning) {
    return (
      <div className="pr-ide-opening" data-testid="pr-ide-opening" data-cloning="true">
        <CloneProgressCard
          progress={progress ?? { percent: 0, phase: "Starting" }}
          title={open.label}
          waitHint={open.waitHint}
        />
      </div>
    );
  }
  return (
    <div
      className="pr-ide-opening notice-row"
      data-testid="pr-ide-opening"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="notice-dot" aria-hidden="true" />
      <p>{open.label}</p>
    </div>
  );
}

const LIST_MIN = 240;
const LIST_MAX = 560;
const LIST_DEFAULT = 340;

const clampWidth = (width: number) =>
  Math.min(LIST_MAX, Math.max(LIST_MIN, Math.round(width) || LIST_DEFAULT));

function loadWidth(key: string): number {
  try {
    const raw = localStorage.getItem(key)?.trim();
    return raw ? clampWidth(Number(raw)) : LIST_DEFAULT;
  } catch {
    return LIST_DEFAULT;
  }
}

/** A list beside a detail, with a gutter that resizes the list and remembers the width. */
export function SplitPane(props: {
  storageKey: string;
  label: string;
  className?: string;
  /** Show the detail alone. */
  focused?: boolean;
  list: ReactNode;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(() => loadWidth(props.storageKey));

  useEffect(() => {
    try {
      localStorage.setItem(props.storageKey, String(width));
    } catch {
      // The width still holds until the pane closes.
    }
  }, [props.storageKey, width]);

  function onGutterDown(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const origin = event.clientX;
    const node = event.currentTarget;
    const id = event.pointerId;
    if (typeof node.setPointerCapture === "function") node.setPointerCapture(id);
    const move = (ev: PointerEvent) => setWidth(clampWidth(width + ev.clientX - origin));
    const up = () => {
      if (typeof node.releasePointerCapture === "function") node.releasePointerCapture(id);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  return (
    <div
      className={`pr-inbox-split${props.className ? ` ${props.className}` : ""}${props.focused ? " focused" : ""}`}
      style={props.focused ? undefined : { gridTemplateColumns: `${width}px 6px minmax(0, 1fr)` }}
    >
      <div className="pr-inbox-list" hidden={props.focused}>
        {props.list}
      </div>
      <Splitter
        className="pr-inbox-gutter"
        orientation="vertical"
        label={props.label}
        value={width}
        min={LIST_MIN}
        max={LIST_MAX}
        valueText={`${width} pixels`}
        hidden={props.focused}
        onPointerDown={onGutterDown}
        onKeyDown={(event) => {
          const next = stepSplitValue({
            key: event.key,
            shift: event.shiftKey,
            value: width,
            min: LIST_MIN,
            max: LIST_MAX,
            axis: "vertical",
            step: 16,
          });
          if (next == null) return;
          event.preventDefault();
          setWidth(next);
        }}
        onDoubleClick={() => setWidth(LIST_DEFAULT)}
      />
      <div className="pr-inbox-detail">{props.children}</div>
    </div>
  );
}

/** Leave full screen with Escape. */
export function useEscape(active: boolean, leave: () => void) {
  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) leave();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}
