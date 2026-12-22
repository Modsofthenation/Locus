import { useEffect, useRef, useState } from "react";
import { formatDesignHistorySource, type DesignHistory } from "@locus/shared";

function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then) || then <= 0) return "";
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(then).toLocaleDateString();
}

/** Scrubbable list of saved canvas steps. Newest first; the current step is marked. */
export function DesignHistoryPanel(props: {
  history: DesignHistory;
  busy?: boolean;
  compareAt?: number | null;
  onRestore: (at: number) => void;
  onCompare: (at: number | null) => void;
}) {
  const { steps, at } = props.history;
  const [scrub, setScrub] = useState(at);
  const timer = useRef<number | null>(null);
  useEffect(() => setScrub(at), [at]);
  useEffect(
    () => () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    },
    [],
  );

  function scrubTo(next: number) {
    setScrub(next);
    if (timer.current != null) window.clearTimeout(timer.current);
    // Restore once the thumb rests, not on every pixel of the drag.
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (next !== at) props.onRestore(next);
    }, 250);
  }

  return (
    <section className="design-side-section" aria-label="Canvas history">
      <div className="design-side-head">
        <span>History</span>
        <span className="meta">
          {steps.length ? `${at + 1} of ${steps.length}` : "No steps yet"}
        </span>
      </div>
      {steps.length > 1 ? (
        <input
          type="range"
          className="design-history-scrub"
          min={0}
          max={steps.length - 1}
          value={Math.max(0, scrub)}
          disabled={props.busy}
          aria-label="Scrub canvas history"
          aria-valuetext={steps[Math.max(0, scrub)]?.label}
          onChange={(event) => scrubTo(Number(event.target.value))}
        />
      ) : null}
      {steps.length ? (
        <ol className="design-history-list" reversed>
          {steps
            .map((step, index) => ({ step, index }))
            .reverse()
            .map(({ step, index }) => (
              <li
                key={`${index}-${step.at}`}
                className={`design-history-row${index === at ? " is-current" : ""}${index > at ? " is-redo" : ""}`}
              >
                <button
                  type="button"
                  className="design-history-step"
                  disabled={props.busy || index === at}
                  aria-current={index === at ? "step" : undefined}
                  title={index === at ? "On the canvas now" : "Restore this step"}
                  onClick={() => props.onRestore(index)}
                >
                  <span className="design-history-label">
                    v{index + 1} · {step.label}
                  </span>
                  <span className="meta">
                    {formatDesignHistorySource(step.source)}
                    {relativeTime(step.at) ? ` · ${relativeTime(step.at)}` : ""}
                  </span>
                </button>
                {index === at ? null : (
                  <button
                    type="button"
                    className={`btn small ghost${props.compareAt === index ? " on" : ""}`}
                    aria-pressed={props.compareAt === index}
                    title="Show this step beside the canvas"
                    onClick={() => props.onCompare(props.compareAt === index ? null : index)}
                  >
                    Compare
                  </button>
                )}
              </li>
            ))}
        </ol>
      ) : (
        <p className="hint">
          Steps appear here as the agent and your edits change the canvas. They are kept when you
          close the app.
        </p>
      )}
    </section>
  );
}
