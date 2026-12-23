import { useEffect, useState } from "react";
import {
  api,
  type WorkspaceDebugState,
  type WorkspaceDebugVariable,
  type WorkspaceDiagnostic,
  type WorkspaceLocation,
} from "@/lib/api";

export type WorkspacePanelId = "problems" | "references" | "debug" | "search";

const PANELS: Array<{ id: WorkspacePanelId; label: string }> = [
  { id: "problems", label: "Problems" },
  { id: "references", label: "References" },
  { id: "debug", label: "Debug" },
  { id: "search", label: "Search" },
];

/** Where the panels are drawn when a pane around the editor owns the tab row. */
export type WorkspaceDock = {
  host: HTMLElement | null;
  panel: WorkspacePanelId | null;
  onPanel: (panel: WorkspacePanelId | null) => void;
  onProblemCount: (count: number) => void;
};

export function WorkspacePanelTabs({
  active,
  problems,
  onPick,
}: {
  active: WorkspacePanelId | null;
  problems: number;
  onPick: (panel: WorkspacePanelId) => void;
}) {
  return PANELS.map((panel) => (
    <button
      key={panel.id}
      type="button"
      data-panel={panel.id}
      className={active === panel.id ? "active" : ""}
      aria-pressed={active === panel.id}
      onClick={() => onPick(panel.id)}
    >
      {panel.label}
      {panel.id === "problems" && problems ? ` ${problems}` : ""}
    </button>
  ));
}

export function ProblemsPanel({
  items,
  activePath,
  onOpen,
  onAskAgent,
  testCommand,
  onRun,
}: {
  items: WorkspaceDiagnostic[];
  activePath: string;
  onOpen: (path: string, line: number) => void;
  onAskAgent?: (draft: string) => void;
  testCommand: (path: string, message: string) => string | null | undefined;
  onRun: (command: string) => void;
}) {
  if (!items.length) return <p className="hint">No problems in the open files.</p>;
  return (
    <ul className="workspace-problems" aria-label="Problems">
      {items.map((diag, i) => {
        const path = diag.path || activePath;
        const line = diag.startLine + 1;
        const command = testCommand(path, diag.message);
        return (
          <li key={`${path}:${diag.startLine}:${diag.message}:${i}`}>
            <button type="button" onClick={() => onOpen(path, line)}>
              <span className={`workspace-problem-kind ${diag.severity}`}>{diag.severity}</span>{" "}
              {path}:{line} · {diag.message}
            </button>
            {onAskAgent ? (
              <button
                type="button"
                className="btn small ghost workspace-problems-fix"
                onClick={() =>
                  onAskAgent(`Fix this ${diag.severity} in ${path}:${line}: ${diag.message}`)
                }
              >
                Fix with agent
              </button>
            ) : null}
            {command ? (
              <button
                type="button"
                className="btn small ghost workspace-problems-fix"
                onClick={() => onRun(command)}
              >
                Run test
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function ReferencesPanel({
  items,
  onOpen,
}: {
  items: WorkspaceLocation[] | null;
  onOpen: (path: string, line: number) => void;
}) {
  if (!items) {
    return <p className="hint">Put the caret on a symbol and press Shift+F12 to list its uses.</p>;
  }
  if (!items.length) return <p className="hint">No references found.</p>;
  return (
    <ul className="workspace-problems" aria-label="References">
      {items.map((item, i) => (
        <li key={`${item.path}:${item.line}:${item.character}:${i}`}>
          <button type="button" onClick={() => onOpen(item.path, item.line + 1)}>
            {item.path}:{item.line + 1}
          </button>
        </li>
      ))}
    </ul>
  );
}

export type DebugAction = "start" | "continue" | "stepOver" | "stepInto" | "stepOut" | "stop";

const STEPS: Array<{ action: DebugAction; label: string }> = [
  { action: "continue", label: "Continue" },
  { action: "stepOver", label: "Step over" },
  { action: "stepInto", label: "Step in" },
  { action: "stepOut", label: "Step out" },
];

export function DebugPanel({
  sessionId,
  debug,
  error,
  program,
  busy,
  onAction,
  onOpen,
}: {
  sessionId: string;
  debug: WorkspaceDebugState | null;
  /** The request itself failed, as opposed to the program. */
  error: string | null;
  program: string;
  busy: boolean;
  onAction: (action: DebugAction) => void;
  onOpen: (path: string, line: number) => void;
}) {
  const status = debug?.status ?? "idle";
  const paused = status === "paused";
  const live = paused || status === "running";
  const problem = error ?? debug?.error;
  return (
    <div className="workspace-debug" role="region" aria-label="Debug">
      <div className="workspace-debug-actions">
        <button
          type="button"
          className="btn small"
          disabled={!program || busy}
          title={program ? `Run ${program} under the debugger` : "Open a file to debug"}
          onClick={() => onAction("start")}
        >
          {live ? "Restart" : "Launch"}
        </button>
        {STEPS.map((step) => (
          <button
            key={step.action}
            type="button"
            className="btn small ghost"
            disabled={!paused || busy}
            onClick={() => onAction(step.action)}
          >
            {step.label}
          </button>
        ))}
        <button
          type="button"
          className="btn small ghost"
          disabled={!live}
          onClick={() => onAction("stop")}
        >
          Stop
        </button>
        <span className="hint" role="status">
          {status}
          {debug?.program ? ` · ${debug.program}` : ""}
        </span>
      </div>
      {problem ? (
        <pre className="workspace-debug-error" role="alert">
          {problem}
        </pre>
      ) : null}
      {status === "idle" && !problem ? (
        <p className="hint">
          Click a line number to set a breakpoint, then Launch. Works with Node and Python files.
        </p>
      ) : null}
      <div className="workspace-debug-columns">
        {debug?.stack.length ? (
          <section>
            <h4>Call stack</h4>
            <ul className="workspace-problems" aria-label="Call stack">
              {debug.stack.map((frame, i) => (
                <li key={`${frame.id}:${i}`}>
                  <button
                    type="button"
                    // Library and runtime frames sit outside the workspace.
                    disabled={!frame.path || /^(?:\/|[A-Za-z]:|\w+:)/.test(frame.path)}
                    title={frame.path}
                    onClick={() => onOpen(frame.path, frame.line)}
                  >
                    {frame.name || "(anonymous)"} · {frame.path.split("/").pop()}:{frame.line}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {paused ? (
          <section>
            <h4>Variables</h4>
            {debug?.variables.length ? (
              <ul className="workspace-debug-vars" aria-label="Variables">
                {debug.variables.map((row) => (
                  <DebugValue
                    key={`${row.name}:${row.ref ?? ""}`}
                    sessionId={sessionId}
                    row={row}
                  />
                ))}
              </ul>
            ) : (
              <p className="hint">None in this frame.</p>
            )}
          </section>
        ) : null}
        <Watches sessionId={sessionId} debug={debug} paused={paused} />
      </div>
    </div>
  );
}

function DebugValue({ sessionId, row }: { sessionId: string; row: WorkspaceDebugVariable }) {
  const [children, setChildren] = useState<WorkspaceDebugVariable[] | null>(null);
  const [failed, setFailed] = useState(false);
  const text = (
    <>
      <span className="workspace-debug-name">{row.name}</span> = {row.value}
    </>
  );
  if (!row.ref) return <li>{text}</li>;
  async function toggle() {
    if (children) {
      setChildren(null);
      return;
    }
    setFailed(false);
    try {
      setChildren((await api.workspaceDebugVariables(sessionId, row.ref!)).variables);
    } catch {
      setFailed(true);
    }
  }
  return (
    <li>
      <button type="button" aria-expanded={Boolean(children)} onClick={() => void toggle()}>
        {children ? "▾" : "▸"} {text}
      </button>
      {failed ? <span className="hint"> Could not read this value.</span> : null}
      {children ? (
        <ul>
          {children.length ? (
            children.map((child) => (
              <DebugValue
                key={`${child.name}:${child.ref ?? ""}`}
                sessionId={sessionId}
                row={child}
              />
            ))
          ) : (
            <li className="hint">Empty</li>
          )}
        </ul>
      ) : null}
    </li>
  );
}

const WATCH_PREFIX = "locus.ideWatches.";

function loadWatches(sessionId: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(WATCH_PREFIX + sessionId) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((row) => typeof row === "string") : [];
  } catch {
    return [];
  }
}

function saveWatches(sessionId: string, rows: string[]): void {
  try {
    if (rows.length) localStorage.setItem(WATCH_PREFIX + sessionId, JSON.stringify(rows));
    else localStorage.removeItem(WATCH_PREFIX + sessionId);
  } catch {
    /* quota / private mode */
  }
}

type WatchValue = { value: string; ref?: string; error?: string };

function Watches({
  sessionId,
  debug,
  paused,
}: {
  sessionId: string;
  debug: WorkspaceDebugState | null;
  paused: boolean;
}) {
  const [rows, setRows] = useState(() => loadWatches(sessionId));
  const [draft, setDraft] = useState("");
  const [values, setValues] = useState<Record<string, WatchValue>>({});

  useEffect(() => setRows(loadWatches(sessionId)), [sessionId]);

  useEffect(() => {
    setValues({});
    if (!paused || !rows.length) return;
    let cancelled = false;
    void Promise.all(
      rows.map(async (row): Promise<[string, WatchValue]> => {
        try {
          return [row, await api.workspaceDebugEvaluate(sessionId, row)];
        } catch {
          return [row, { value: "", error: "Could not evaluate" }];
        }
      }),
    ).then((next) => {
      if (!cancelled) setValues(Object.fromEntries(next));
    });
    return () => {
      cancelled = true;
    };
    // `debug` is a new object on every pause, which is when watches need another look.
  }, [sessionId, rows, debug, paused]);

  function commit(next: string[]) {
    setRows(next);
    saveWatches(sessionId, next);
  }

  return (
    <section>
      <h4>Watch</h4>
      <ul className="workspace-debug-vars" aria-label="Watches">
        {rows.map((row) => {
          const value = values[row];
          return (
            <li key={row} className="workspace-watch">
              {value && !value.error ? (
                <ul>
                  <DebugValue
                    key={value.ref ?? ""}
                    sessionId={sessionId}
                    row={{ name: row, value: value.value, ref: value.ref }}
                  />
                </ul>
              ) : (
                <span>
                  <span className="workspace-debug-name">{row}</span>
                  {value?.error ? <span className="hint"> {value.error}</span> : null}
                </span>
              )}
              <button
                type="button"
                className="workspace-watch-remove"
                aria-label={`Remove watch ${row}`}
                onClick={() => commit(rows.filter((item) => item !== row))}
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const next = draft.trim();
          if (next && !rows.includes(next)) commit([...rows, next]);
          setDraft("");
        }}
      >
        <input
          className="workspace-find-replace"
          value={draft}
          placeholder="Add expression"
          aria-label="Add watch expression"
          onChange={(event) => setDraft(event.target.value)}
        />
      </form>
    </section>
  );
}
