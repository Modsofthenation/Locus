/**
 * Reviews → Reviewers → Review context → **Coverage of changed lines** (`coverage`): where the CI
 * coverage report is, the team's target, and whether large uncovered ranges become findings.
 */
import { useEffect, useState } from "react";
import {
  parseSlackReviewCoverage,
  type SlackReviewCoverage,
  type SlackReviewer,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function CoverageText(props: {
  id: string;
  label: string;
  hint: string;
  placeholder: string;
  value: string;
  onCommit: (value: string) => void;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="text"
        spellCheck={false}
        value={text}
        placeholder={props.placeholder}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text.trim() !== props.value) props.onCommit(text.trim());
        }}
      />
      <span className="hint">{props.hint}</span>
    </div>
  );
}

export function SlackReviewerCoverageFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.coverage;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewCoverage>) =>
    onPatch({ coverage: parseSlackReviewCoverage({ ...value, ...patch }) });
  return (
    <>
      <SettingsToggleRow
        label="Coverage of changed lines"
        hint="Reads the coverage report CI already made for the PR head (lcov, Cobertura or Istanbul) and tells the model which added lines no test runs, so test findings rest on data. The final reply says how many changed lines are covered. Nothing runs here; no report found is a trace note, never a failed review."
        on={value.enabled}
        testId={`slack-reviewer-coverage-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <div className="grid-2">
            <CoverageText
              id={`slack-reviewer-coverage-artifact-${id}`}
              label="CI artifact"
              placeholder="coverage"
              hint="GitHub Actions artifact name from a run at the head commit; on GitLab, the job whose artifacts hold the report. Empty: don't read artifacts."
              value={value.artifact}
              onCommit={(artifact) => set({ artifact })}
            />
            <CoverageText
              id={`slack-reviewer-coverage-path-${id}`}
              label="Path in the repo"
              placeholder="coverage/lcov.info"
              hint="Tried when there is no artifact: a report file, or a folder holding one, in the clone of the head commit."
              value={value.path}
              onCommit={(path) => set({ path })}
            />
          </div>
          <div className="grid-2">
            <RangeNumberField
              id={`slack-reviewer-coverage-target-${id}`}
              label="Target (%)"
              hint={
                'Adds "below the team\'s N% target" to the reply when changed lines fall short. 0: no target.'
              }
              value={value.minPercent}
              min={0}
              max={100}
              onCommit={(minPercent) => set({ minPercent })}
            />
            <SettingsToggleRow
              label="Flag large uncovered ranges"
              hint="Minor tests findings for the largest runs of changed lines no test runs, in non-test files."
              on={value.findings}
              testId={`slack-reviewer-coverage-findings-${id}`}
              onChange={(findings) => set({ findings })}
            />
          </div>
          {value.findings ? (
            <div className="grid-2">
              <RangeNumberField
                id={`slack-reviewer-coverage-min-lines-${id}`}
                label="Smallest range (lines)"
                hint="Uncovered changed lines a range needs to become a finding (1–200)."
                value={value.minLines}
                min={1}
                max={200}
                onCommit={(minLines) => set({ minLines })}
              />
              <RangeNumberField
                id={`slack-reviewer-coverage-max-findings-${id}`}
                label="Findings per review"
                hint="Largest ranges first (1–10)."
                value={value.maxFindings}
                min={1}
                max={10}
                onCommit={(maxFindings) => set({ maxFindings })}
              />
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
