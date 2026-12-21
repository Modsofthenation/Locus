import { useState } from "react";
import type { WorkerBoardRow } from "@locus/shared";
import { showErrorNotice } from "@/lib/notice";
import { runSampleTask, sampleRetryChoices } from "@/lib/sampleTask";
import { useStore } from "@/state/store";

/**
 * Every attempt stopped without a passing change. A sample race offers other models or a fresh
 * race (the same choices as the near-miss card); any other race offers going back to its chat
 * or discarding the attempts, since a group cannot be re-raced in place.
 */
export function NoAttemptFixed(props: {
  rows: WorkerBoardRow[];
  sample: boolean;
  busy: boolean;
  onBack: () => void;
  onDiscardAll: () => void;
  /** After a retry started: close Compare, the new run is selected. */
  onStarted: () => void;
}) {
  const { state, dispatch } = useStore();
  const [starting, setStarting] = useState<string | null>(null);
  const raced = new Set(props.rows.map((row) => `${row.providerId}\n${row.model}`));
  const first = props.rows[0];
  const choices =
    props.sample && first
      ? sampleRetryChoices(state.config, first, 6)
          .filter((choice) => !raced.has(`${choice.providerId}\n${choice.model}`))
          .slice(0, 2)
      : [];

  async function retry(key: string, opts: { providerId?: string; model?: string; race: boolean }) {
    setStarting(key);
    try {
      await runSampleTask({ config: state.config, dispatch, ...opts });
      props.onStarted();
    } catch (err) {
      showErrorNotice(err, "Could not start the sample task");
    } finally {
      setStarting(null);
    }
  }

  const disabled = props.busy || starting !== null;
  return (
    <section className="workers-no-fix" role="status" data-testid="workers-no-fix">
      <p className="workers-no-fix-title">No attempt fixed it</p>
      <p className="hint">
        {props.sample
          ? "None of the attempts changed the receipt with passing tests. Small models often miss; try another model or race again."
          : "None of the attempts made a change that passes its tests. Discard them, then try again with a clearer prompt or other models."}
      </p>
      <div className="workers-board-actions">
        {props.sample ? (
          <>
            {choices.map((choice, index) => {
              const key = `${choice.providerId}:${choice.model}`;
              return (
                <button
                  key={key}
                  type="button"
                  className={`btn small${index === 0 ? " primary" : ""}`}
                  disabled={disabled}
                  onClick={() =>
                    void retry(key, {
                      providerId: choice.providerId,
                      model: choice.model,
                      race: false,
                    })
                  }
                >
                  {starting === key ? "Starting…" : `Try ${choice.label}`}
                </button>
              );
            })}
            <button
              type="button"
              className={`btn small${choices.length ? "" : " primary"}`}
              disabled={disabled}
              onClick={() => void retry("race", { race: true })}
            >
              {starting === "race" ? "Starting…" : "Race again"}
            </button>
          </>
        ) : (
          <button type="button" className="btn small primary" onClick={props.onBack}>
            Back to the chat
          </button>
        )}
        <button
          type="button"
          className="btn small ghost danger"
          disabled={disabled}
          onClick={props.onDiscardAll}
        >
          Discard all attempts
        </button>
      </div>
    </section>
  );
}
