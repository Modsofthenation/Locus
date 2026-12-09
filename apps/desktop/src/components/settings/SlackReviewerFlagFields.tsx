/**
 * Reviews → Reviewers → Review context → **Feature flags** (`flagContext`): flag checks the diff
 * adds, removes or changes code inside, risky code with no flag, and the flags' rollout read from
 * a LaunchDarkly or Unleash account in Settings → Integrations.
 */
import { useEffect, useState } from "react";
import {
  parseSlackReviewFlagContext,
  type SlackReviewer,
  type SlackReviewFlagContext,
  type SlackReviewFlagProvider,
} from "@locus/shared";
import { Select } from "@/components/layout/Select";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const PROVIDERS: Array<{ value: SlackReviewFlagProvider; label: string }> = [
  { value: "none", label: "None (diff only)" },
  { value: "launchdarkly", label: "LaunchDarkly" },
  { value: "unleash", label: "Unleash" },
];

/** A text field that saves on blur or Enter. */
function CommitText(props: {
  id: string;
  label: string;
  hint: string;
  value: string;
  placeholder?: string;
  onCommit: (value: string) => void;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const commit = () => {
    if (text !== props.value) props.onCommit(text);
  };
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        value={text}
        spellCheck={false}
        placeholder={props.placeholder}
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

export function SlackReviewerFlagFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const flags = reviewer.flagContext;
  const set = (patch: Partial<SlackReviewFlagContext>) =>
    onPatch({ flagContext: parseSlackReviewFlagContext({ ...flags, ...patch }) });
  const id = reviewer.id;
  return (
    <>
      <SettingsToggleRow
        label="Feature flags"
        hint="Finds flag checks the diff adds or removes, changes inside an existing check, and risky code (auth, payments, migrations, data deletion) with no flag, so the risk line says how much traffic the change really reaches. Reads the diff only; with a rollout source it also reads each flag's rollout (read-only, 10 seconds at most)."
        on={flags.enabled}
        testId={`slack-reviewer-flags-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {flags.enabled ? (
        <>
          <div className="grid-2">
            <div className="field">
              <label>Rollout from</label>
              <Select
                ariaLabel="Rollout from"
                value={flags.provider}
                options={PROVIDERS}
                testId={`slack-reviewer-flags-provider-${id}`}
                onChange={(provider) => set({ provider })}
              />
              <span className="hint">
                Uses the {flags.provider === "unleash" ? "Unleash" : "LaunchDarkly"} account in
                Settings → Integrations.
              </span>
            </div>
            <SettingsToggleRow
              label="Point out risky code with no flag"
              hint="Tells the model which auth, payments, migration or data-deletion changes ship with no flag check, for the risk line. Not a finding on its own."
              on={flags.warnUnflagged}
              testId={`slack-reviewer-flags-unflagged-${id}`}
              onChange={(warnUnflagged) => set({ warnUnflagged })}
            />
          </div>
          {flags.provider !== "none" ? (
            <div className="grid-2">
              <CommitText
                id={`slack-reviewer-flags-env-${id}`}
                label="Environment"
                hint="Whose rollout counts: a LaunchDarkly environment key or an Unleash environment."
                value={flags.environment}
                placeholder="production"
                onCommit={(environment) => set({ environment })}
              />
              <CommitText
                id={`slack-reviewer-flags-project-${id}`}
                label="Project"
                hint="LaunchDarkly project key or Unleash project id."
                value={flags.project}
                placeholder="default"
                onCommit={(project) => set({ project })}
              />
            </div>
          ) : null}
          <CommitText
            id={`slack-reviewer-flags-helpers-${id}`}
            label="Your own flag helpers"
            hint="Comma-separated function names that check a flag, beyond the built-in SDK ones (useFlag, isEnabled, variation, useGate, isFeatureEnabled…), e.g. features.isOn."
            value={flags.helpers.join(", ")}
            placeholder="features.isOn, useRollout"
            onCommit={(text) =>
              set({
                helpers: text
                  .split(",")
                  .map((row) => row.trim())
                  .filter(Boolean),
              })
            }
          />
        </>
      ) : null}
    </>
  );
}
