/**
 * Reviews → Reviewers → Execution and verification → **Prove findings with a test**
 * (`proveFindings`): a no-network Docker container where the model tries to reproduce serious bug
 * findings with a failing test, and runs the existing tests near the change.
 */
import { useEffect, useState } from "react";
import { parseSlackReviewProve, type SlackReviewer, type SlackReviewProve } from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function ProveNumber(props: {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const commit = () => {
    const n = Math.round(Number(text));
    const next = Number.isFinite(n) ? Math.min(props.max, Math.max(props.min, n)) : props.value;
    setText(String(next));
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={props.max}
        value={text}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <span className="hint">{props.hint}</span>
    </div>
  );
}

export function SlackReviewerProveFields(props: {
  reviewer: SlackReviewer;
  /** The reviewer runs on a CLI agent: the prover needs an API model. */
  cli?: boolean;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch, cli } = props;
  const prove = reviewer.proveFindings;
  const set = (patch: Partial<SlackReviewProve>) =>
    onPatch({ proveFindings: parseSlackReviewProve({ ...prove, ...patch }) });
  const [image, setImage] = useState(prove.image);
  useEffect(() => setImage(prove.image), [prove.image]);
  const id = reviewer.id;
  return (
    <>
      <SettingsToggleRow
        label="Prove findings with a test"
        hint={
          cli
            ? "Needs an API model: with a CLI agent the reviewer says it skipped this."
            : "After the double-check, blocker and major bug findings go to a prover that writes a test and runs it in a Docker container with no network and no credentials. A finding whose test fails for the stated reason is marked ✅ reproduced and posted with the test; one whose test passes drops a confidence level. This runs the PR's code, but only inside that container. Needs Docker and the clone; costs about one review per finding."
        }
        on={prove.enabled}
        disabled={!reviewer.cloneRepo}
        testId={`slack-reviewer-prove-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {prove.enabled ? (
        <>
          <div className="grid-2">
            <ProveNumber
              id={`slack-reviewer-prove-max-${id}`}
              label="Findings to prove"
              hint="Per review, most serious first (1–5)."
              value={prove.maxFindings}
              min={1}
              max={5}
              onCommit={(maxFindings) => set({ maxFindings })}
            />
            <ProveNumber
              id={`slack-reviewer-prove-timeout-${id}`}
              label="Seconds per finding"
              hint="Writing and running the test included (60–900)."
              value={prove.timeoutSec}
              min={60}
              max={900}
              onCommit={(timeoutSec) => set({ timeoutSec })}
            />
          </div>
          <SettingsToggleRow
            label="Also run the existing tests"
            hint="Runs the tests next to the changed files at the PR head. A failure the change clearly causes is posted as a reproduced finding; others are only noted."
            on={prove.runExistingTests}
            testId={`slack-reviewer-prove-existing-${id}`}
            onChange={(runExistingTests) => set({ runExistingTests })}
          />
          <SettingsToggleRow
            label="Install dependencies first"
            hint="Fetches the lockfile's packages (npm ci --ignore-scripts, go mod download, cargo fetch) in a separate container that has network but runs no package scripts. Off: only what the image already has."
            on={prove.installDependencies}
            testId={`slack-reviewer-prove-deps-${id}`}
            onChange={(installDependencies) => set({ installDependencies })}
          />
          <div className="field">
            <label htmlFor={`slack-reviewer-prove-image-${id}`}>Docker image</label>
            <input
              id={`slack-reviewer-prove-image-${id}`}
              value={image}
              placeholder="locus/agent"
              spellCheck={false}
              data-testid={`slack-reviewer-prove-image-${id}`}
              onChange={(e) => setImage(e.target.value)}
              onBlur={() => {
                if (image.trim() !== prove.image) set({ image: image.trim() });
              }}
            />
            <span className="hint">
              Must already be on this machine (it isn't pulled). Empty: the Locus agent image.
            </span>
          </div>
        </>
      ) : null}
    </>
  );
}
