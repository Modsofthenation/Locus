import { useCallback, useEffect, useState } from "react";
import {
  SLACK_REVIEW_TUNE_APPLY_PRECISION,
  type SlackReviewAccuracyHint,
  type SlackReviewAutoTune,
  type SlackReviewer,
  type SlackReviewTuneEntry,
  type SlackReviewTuning,
} from "@locus/shared";
import { api } from "@/lib/api";
import { Select, type SelectOption } from "@/components/layout/Select";
import { InlineError } from "@/components/layout/Skeleton";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const MODE_OPTIONS: SelectOption<SlackReviewAutoTune>[] = [
  { value: "off", label: "Off" },
  {
    value: "suggest",
    label: "Suggest",
    hint: "Show what auto-tune would change; apply hints yourself",
  },
  {
    value: "apply",
    label: "Apply",
    hint: "At most one change a week, logged below and revertible",
  },
];

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function when(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

/** "Skip "style"" or "Minimum confidence medium". */
export function tuneChangeLabel(row: Pick<SlackReviewAccuracyHint, "kind" | "value">): string {
  return row.kind === "skipCategory"
    ? `Skip "${row.value}" findings`
    : `Minimum confidence ${row.value}`;
}

function evidenceText(evidence: SlackReviewAccuracyHint["evidence"]): string {
  return `${percent(evidence.precision)} precision over ${evidence.posted} posted (${evidence.falsePositives} false positive) in ${evidence.days} days`;
}

/**
 * Accuracy → hints with an Apply button, the `autoTune` mode, and the log of changes made from
 * hints (by hand or by auto-tune) with Revert. Apply and Revert save the reviewer first, change the
 * saved settings on the server (so the change is logged), then patch the draft to match.
 */
export function SlackReviewerTuning(props: {
  reviewer: SlackReviewer;
  /** Structured hints from the stats on screen. */
  hints: SlackReviewAccuracyHint[];
  testId: string;
  onPatch: (patch: Patch) => void;
  onPersist: () => Promise<boolean>;
}) {
  const { reviewer } = props;
  const id = reviewer.id;
  const [tuning, setTuning] = useState<SlackReviewTuning | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const stats = await api.slackReviewerStats(id);
      setTuning(stats.tuning ?? null);
    } catch {
      // An older server without tuning: hints still show, without the log.
      setTuning(null);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, task: () => Promise<{ patch: Partial<SlackReviewer> }>) => {
    setBusy(key);
    setError(null);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings first");
      const { patch } = await task();
      props.onPatch(patch);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the settings");
    } finally {
      setBusy(null);
    }
  };

  const hints = tuning?.hints ?? props.hints;
  const log = tuning?.log ?? [];
  const plan = tuning?.plan;
  return (
    <div data-testid={`${props.testId}-tuning`}>
      {hints.map((hint) => {
        const key = `${hint.kind}:${hint.value}`;
        return (
          <p key={key} className="hint">
            <span data-testid={`${props.testId}-hint`}>{hint.reason}</span>{" "}
            <button
              type="button"
              className="btn small"
              disabled={busy !== null}
              data-testid={`${props.testId}-apply-${hint.kind}-${hint.value}`}
              onClick={() => void act(key, () => api.slackReviewerTuneApply(id, hint))}
            >
              {busy === key ? "Applying…" : "Apply"}
            </button>
          </p>
        );
      })}
      <div className="field slack-accuracy-autotune">
        <label>Auto-tune</label>
        <Select
          ariaLabel="Auto-tune"
          testId={`${props.testId}-autotune`}
          value={reviewer.autoTune}
          options={MODE_OPTIONS}
          onChange={(autoTune) => props.onPatch({ autoTune })}
        />
      </div>
      <p className="hint">
        Auto-tune acts on a category or confidence below{" "}
        {percent(SLACK_REVIEW_TUNE_APPLY_PRECISION)} precision over at least 10 posted findings,
        never skips bug or security findings or blockers, never loosens a setting, and leaves alone
        what you reverted for 30 days.
      </p>
      {reviewer.autoTune !== "off" && plan?.hint ? (
        <p className="hint" data-testid={`${props.testId}-plan`}>
          {reviewer.autoTune === "apply" && !plan.held ? "Next" : "Would apply"}:{" "}
          {tuneChangeLabel(plan.hint)} ({evidenceText(plan.hint.evidence)})
          {plan.held ? ` · held: ${plan.held}` : ""}.
        </p>
      ) : null}
      {log.length ? (
        <ul className="slack-reviewer-tune-log" data-testid={`${props.testId}-log`}>
          {log.map((row: SlackReviewTuneEntry) => (
            <li key={row.id}>
              {when(row.at)} · {row.by === "auto-tune" ? "Auto-tune" : "Settings"}:{" "}
              {tuneChangeLabel(row)} <span className="hint">({evidenceText(row.evidence)})</span>
              {row.revertedAt ? (
                <span className="hint"> · reverted {when(row.revertedAt)}</span>
              ) : (
                <>
                  {" "}
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={busy !== null}
                    data-testid={`${props.testId}-revert-${row.id}`}
                    onClick={() =>
                      void act(`revert:${row.id}`, () => api.slackReviewerTuneRevert(id, row.id))
                    }
                  >
                    {busy === `revert:${row.id}` ? "Reverting…" : "Revert"}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <InlineError message={error} /> : null}
    </div>
  );
}
