import { useState } from "react";
import type { AgentSession } from "@locus/shared";
import { showErrorNotice } from "@/lib/notice";
import { runSampleTask, sampleRetryChoices, sampleRunMissed } from "@/lib/sampleTask";
import { useStore } from "@/state/store";

/**
 * Under a sample run that missed: name it as a near miss and offer the same task on another
 * model (or a race), rather than a "Needs a human" dead end on someone's first run.
 */
export function SampleRetryCard({ session }: { session: AgentSession }) {
  const { state, dispatch } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  if (!sampleRunMissed(session)) return null;
  const choices = sampleRetryChoices(state.config, session);
  const racing = Boolean(session.compare);

  async function retry(key: string, opts: { providerId?: string; model?: string; race?: boolean }) {
    setBusy(key);
    try {
      await runSampleTask({ config: state.config, dispatch, race: opts.race ?? false, ...opts });
    } catch (err) {
      showErrorNotice(err, "Could not start the sample task");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="sample-retry" data-testid="sample-retry" aria-label="Try another model">
      <p className="sample-retry-title">
        Near miss: {session.model || "this model"} didn’t get the receipt total right.
      </p>
      <p className="sample-retry-body">
        {choices.length
          ? "Small models often miss on the first try. Run the same task on another model:"
          : "Small models often miss on the first try. Add another provider in Settings, or race a few attempts and keep the best one."}
      </p>
      <div className="sample-retry-actions">
        {choices.map((choice, index) => {
          const key = `${choice.providerId}:${choice.model}`;
          return (
            <button
              key={key}
              type="button"
              className={`btn small${index === 0 ? " primary" : ""}`}
              disabled={busy !== null}
              onClick={() =>
                void retry(key, { providerId: choice.providerId, model: choice.model })
              }
            >
              {busy === key ? "Starting…" : `Try ${choice.label}`}
            </button>
          );
        })}
        {racing ? null : (
          <button
            type="button"
            className={`btn small${choices.length ? " ghost" : " primary"}`}
            disabled={busy !== null}
            onClick={() => void retry("race", { race: true })}
          >
            {busy === "race" ? "Starting…" : "Race three attempts"}
          </button>
        )}
      </div>
    </section>
  );
}
