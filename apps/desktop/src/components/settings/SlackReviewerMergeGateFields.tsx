/**
 * Reviews → Reviewers → Posting and severity → **Merge gate** (`mergeGate`): a commit status on
 * the PR head that branch protection can require, its name, and what blocks it. Also **Code
 * scanning** (`codeScanning`): open findings uploaded to GitHub code scanning as SARIF.
 */
import { useEffect, useState } from "react";
import {
  parseSlackReviewMergeGate,
  type SlackReviewer,
  type SlackReviewGateSeverity,
  type SlackReviewMergeGate,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const BLOCK_OPTIONS: SelectOption<SlackReviewGateSeverity>[] = [
  { value: "blocker", label: "Blockers", hint: "Only an open blocker fails the check" },
  { value: "major", label: "Major and up", hint: "An open blocker or major fails it" },
  { value: "minor", label: "Minor and up", hint: "Anything but nits fails it" },
];

export function SlackReviewerMergeGateFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.mergeGate;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewMergeGate>) =>
    onPatch({ mergeGate: parseSlackReviewMergeGate({ ...value, ...patch }) });
  const [context, setContext] = useState(value.context);
  useEffect(() => setContext(value.context), [value.context]);
  const commitContext = () => {
    const next = parseSlackReviewMergeGate({ ...value, context }).context;
    setContext(next);
    if (next !== value.context) set({ context: next });
  };
  return (
    <>
      <SettingsToggleRow
        label="Merge gate: set a status check on the PR"
        hint="Sets a commit status on the PR head: pending while a review runs, failing while findings at or above the level below are open, passing once they are fixed or dismissed. New commits go back to pending. Require it in branch protection to block merges on it. Locus never approves or merges anything for this."
        on={value.enabled}
        testId={`slack-reviewer-merge-gate-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <div className="grid-2">
            <div className="field">
              <label htmlFor={`slack-reviewer-merge-gate-context-${id}`}>Status name</label>
              <input
                id={`slack-reviewer-merge-gate-context-${id}`}
                data-testid={`slack-reviewer-merge-gate-context-${id}`}
                value={context}
                spellCheck={false}
                onChange={(e) => setContext(e.target.value)}
                onBlur={commitContext}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitContext();
                }}
              />
              <span className="hint">The name to require in branch protection.</span>
            </div>
            <div className="field">
              <label>Block on</label>
              <Select
                ariaLabel="Block on"
                testId={`slack-reviewer-merge-gate-block-${id}`}
                value={value.blockOn}
                options={BLOCK_OPTIONS}
                onChange={(blockOn) => set({ blockOn })}
              />
            </div>
          </div>
          <SettingsToggleRow
            label="Pending while reviewing"
            hint="Set the status to pending as soon as a review starts, so a PR can't merge mid-review."
            on={value.pendingWhileReviewing}
            testId={`slack-reviewer-merge-gate-pending-${id}`}
            onChange={(pendingWhileReviewing) => set({ pendingWhileReviewing })}
          />
          <SettingsToggleRow
            label="Fail when a review doesn't finish"
            hint="A review that fails, or is skipped for size or budget, fails the check. Off: it stays pending with the reason. Drafts and opt-out labels never touch it."
            on={value.failOnError}
            testId={`slack-reviewer-merge-gate-fail-${id}`}
            onChange={(failOnError) => set({ failOnError })}
          />
        </>
      ) : null}
      <SettingsToggleRow
        label="Code scanning: upload findings to GitHub"
        hint="After each review, uploads the PR's open findings to GitHub code scanning as SARIF, so they show as alerts on the PR and the Security tab after the thread scrolls away. Each upload replaces the PR's last one, so fixed and dismissed findings close. GitHub only; the token needs security_events, and private repos need Advanced Security."
        on={reviewer.codeScanning}
        testId={`slack-reviewer-code-scanning-${id}`}
        onChange={(codeScanning) => onPatch({ codeScanning })}
      />
    </>
  );
}
