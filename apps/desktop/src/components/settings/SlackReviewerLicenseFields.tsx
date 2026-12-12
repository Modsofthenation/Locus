/**
 * Reviews → Reviewers → Review context → **Check licences of new packages**
 * (`dependencyLicenses`): the deny and allow lists, and how serious a finding is.
 */
import {
  parseSlackReviewDependencyLicenses,
  type SlackReviewDependencyLicenses,
  type SlackReviewSeverity,
  type SlackReviewer,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { SettingsToggleRow } from "./SettingsBits";
import { ListField, RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const SEVERITY: SelectOption<SlackReviewSeverity>[] = [
  { value: "blocker", label: "Blocker" },
  { value: "major", label: "Major" },
  { value: "minor", label: "Minor" },
  { value: "nit", label: "Nit" },
];

const UNKNOWN: SelectOption<SlackReviewSeverity | "off">[] = [
  ...SEVERITY,
  { value: "off", label: "Don't report" },
];

export function SlackReviewerLicenseFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.dependencyLicenses;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewDependencyLicenses>) =>
    onPatch({ dependencyLicenses: parseSlackReviewDependencyLicenses({ ...value, ...patch }) });
  return (
    <>
      <SettingsToggleRow
        label="Check licences of new packages"
        hint="Reads the licence of each added or upgraded package from the lockfile (npm), else from its registry (npm, PyPI, crates.io, RubyGems; package names and versions only). A licence on the deny list, or off the allow list, becomes a finding on the line that adds it. SPDX expressions count: MIT OR GPL-3.0 passes when either is allowed."
        on={value.enabled}
        testId={`slack-reviewer-deps-licenses-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <div className="grid-2">
            <ListField
              label="Deny"
              value={value.deny}
              placeholder={"AGPL-*\nGPL-*\nSSPL-*"}
              hint="SPDX ids or globs, one per line. Checked first: a denied licence is flagged even if allowed."
              testId={`slack-reviewer-deps-licenses-deny-${id}`}
              onCommit={(deny) => set({ deny })}
            />
            <ListField
              label="Allow only"
              value={value.allow}
              placeholder={"MIT\nApache-2.0\nBSD-*"}
              hint="Optional. When set, any licence not listed is flagged."
              testId={`slack-reviewer-deps-licenses-allow-${id}`}
              onCommit={(allow) => set({ allow })}
            />
          </div>
          <div className="grid-2">
            <div className="field">
              <label>Licence not accepted</label>
              <Select
                ariaLabel="Licence not accepted"
                testId={`slack-reviewer-deps-licenses-severity-${id}`}
                value={value.severity}
                options={SEVERITY}
                onChange={(severity) => set({ severity })}
              />
            </div>
            <div className="field">
              <label>Licence unknown</label>
              <Select
                ariaLabel="Licence unknown"
                testId={`slack-reviewer-deps-licenses-unknown-${id}`}
                value={value.unknown}
                options={UNKNOWN}
                onChange={(unknown) => set({ unknown })}
              />
            </div>
            <RangeNumberField
              id={`slack-reviewer-deps-licenses-max-${id}`}
              label="Registry lookups per review"
              hint="Lockfile licences don't count; answers are cached for a day (1–100)."
              value={value.maxLookups}
              min={1}
              max={100}
              onCommit={(maxLookups) => set({ maxLookups })}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
