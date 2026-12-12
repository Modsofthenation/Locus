import type { ReactNode } from "react";
import { toolKindLabel, type ToolCallState, type ToolKind } from "@locus/shared";

/** Line glyphs on a 16×16 grid, drawn in currentColor so themes tint them. */
const GLYPHS: Record<ToolKind, ReactNode> = {
  terminal: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
      <path d="M4.5 6.5 6.5 8.25 4.5 10M8.5 10.5h3" />
    </>
  ),
  read: (
    <>
      <path d="M4 1.75h5l3.25 3.25v9.25H4z" />
      <path d="M9 1.75V5h3.25M6 8h4.25M6 10.5h4.25" />
    </>
  ),
  list: (
    <>
      <path d="M1.75 4.25V12.5h12.5V5.5H7.5L6 3.75H2.25" />
    </>
  ),
  write: (
    <>
      <path d="M4 1.75h5l3.25 3.25v9.25H4z" />
      <path d="M9 1.75V5h3.25M8.25 7.5v4.5M6 9.75h4.5" />
    </>
  ),
  edit: (
    <>
      <path d="M10.5 2.25 13.75 5.5 6 13.25H2.75V10z" />
      <path d="M9 3.75 12.25 7" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.25 10.25 3.5 3.5" />
    </>
  ),
  web: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M1.75 8h12.5M8 1.75c-3.5 3.5-3.5 9 0 12.5M8 1.75c3.5 3.5 3.5 9 0 12.5" />
    </>
  ),
  browser: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
      <path d="M1.5 5.75h13" />
      <circle cx="3.75" cy="4.1" r=".3" />
      <circle cx="5.25" cy="4.1" r=".3" />
    </>
  ),
  git: (
    <>
      <circle cx="4.5" cy="3.5" r="1.75" />
      <circle cx="4.5" cy="12.5" r="1.75" />
      <circle cx="11.5" cy="6" r="1.75" />
      <path d="M4.5 5.25v5.5M11.5 7.75c0 2.5-4 1.75-6.25 3.5" />
    </>
  ),
  agent: (
    <>
      <rect x="3" y="5" width="10" height="8.25" rx="2.25" />
      <path d="M8 5V2.75M6 9h.01M10 9h.01M1.5 8.5v2M14.5 8.5v2" />
      <circle cx="8" cy="2.25" r=".6" />
    </>
  ),
  memory: (
    <>
      <path d="M4 1.75h8v12.5L8 11.5l-4 2.75z" />
    </>
  ),
  ask: (
    <>
      <path d="M2.25 3.25h11.5v7.5H8l-3.25 2.5v-2.5h-2.5z" />
      <path d="M6.5 5.75a1.5 1.5 0 1 1 2.1 1.4c-.4.2-.6.5-.6.9M8 9.25h.01" />
    </>
  ),
  canvas: (
    <>
      <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" />
      <path d="m1.75 11 3.75-3.75 3 3 2-2 3.75 3.75" />
      <circle cx="10.75" cy="5.5" r="1" />
    </>
  ),
  code: (
    <>
      <path d="M5.5 4.25 1.75 8l3.75 3.75M10.5 4.25 14.25 8l-3.75 3.75M9.25 2.75l-2.5 10.5" />
    </>
  ),
  mcp: (
    <>
      <path d="M5.75 1.75v3M10.25 1.75v3M3.75 4.75h8.5V7a4.25 4.25 0 0 1-8.5 0zM8 11.25v3" />
    </>
  ),
  tool: (
    <>
      <path d="M10.25 1.9a3.25 3.25 0 0 0-3.4 4.4L2 11.15 4.85 14l4.85-4.85a3.25 3.25 0 0 0 4.4-3.4l-2.1 2.1-2-.5-.5-2z" />
    </>
  ),
};

export function ToolKindIcon({ kind, title }: { kind: ToolKind; title?: string }) {
  return (
    <span
      className="tool-kind"
      data-kind={kind}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {GLYPHS[kind]}
      </svg>
    </span>
  );
}

const STATE_LABEL: Record<ToolCallState, string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  approval: "Waiting for approval",
};

/** Spinner while running, tick when done, cross on failure, pulsing dot while it waits. */
export function ToolStateMark({ state }: { state: ToolCallState }) {
  return (
    <span
      className="tool-state"
      data-state={state}
      role="img"
      aria-label={STATE_LABEL[state]}
      title={STATE_LABEL[state]}
    >
      {state === "running" ? (
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            opacity=".25"
          />
          <path
            d="M8 2a6 6 0 0 1 6 6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      ) : state === "done" ? (
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path
            d="m3.5 8.5 3 3 6-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : state === "failed" ? (
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path
            d="m4.5 4.5 7 7m0-7-7 7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <circle cx="8" cy="8" r="4" fill="currentColor" />
        </svg>
      )}
    </span>
  );
}

/** `[icon 3]` badge for a collapsed group. */
export function ToolKindBadge({ kind, count }: { kind: ToolKind; count: number }) {
  const label = toolKindLabel(kind, count);
  return (
    <span className="tool-kind-badge" data-kind={kind} title={label} aria-label={label} role="img">
      <ToolKindIcon kind={kind} />
      <span aria-hidden="true">{count}</span>
    </span>
  );
}
