/**
 * Reviews → Reviewers → Review context → **Flag docs that still mention removed or renamed
 * names** (`docsDrift`): which docs to search, how loud, and how much to report.
 */
import {
  parseSlackReviewDocsDrift,
  type SlackReviewDocsDrift,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { SettingsToggleRow } from "./SettingsBits";
import { ListField, RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

const SEVERITY_OPTIONS: SelectOption<SlackReviewSeverity>[] = [
  { value: "major", label: "Major" },
  { value: "minor", label: "Minor" },
  { value: "nit", label: "Nit" },
];

export function SlackReviewerDocsDriftFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.docsDrift;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewDocsDrift>) =>
    onPatch({ docsDrift: parseSlackReviewDocsDrift({ ...value, ...patch }) });
  return (
    <>
      <SettingsToggleRow
        label="Flag docs that still mention removed or renamed names"
        hint="When the PR removes or renames an export, CLI flag, config key, env var, route or event, the repo's docs in the clone are searched for the old name. Each mention the PR doesn't update is reported on the doc line. Needs Advanced → Clone the repo and check around the diff."
        on={value.enabled}
        testId={`slack-reviewer-docs-drift-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <ListField
            label="Doc files"
            value={value.paths}
            placeholder={"**/*.md\ndocs/**"}
            hint="Globs, one per line. A glob without / matches the file name anywhere."
            testId={`slack-reviewer-docs-drift-paths-${id}`}
            onCommit={(paths) => set({ paths })}
          />
          <ListField
            label="Leave out"
            value={value.ignore}
            placeholder={"**/CHANGELOG*"}
            hint="Globs of docs that name old things on purpose, like changelogs."
            testId={`slack-reviewer-docs-drift-ignore-${id}`}
            onCommit={(ignore) => set({ ignore })}
          />
          <div className="grid-2">
            <div className="field">
              <label>Severity</label>
              <Select
                ariaLabel="Docs drift severity"
                testId={`slack-reviewer-docs-drift-severity-${id}`}
                value={value.severity}
                options={SEVERITY_OPTIONS}
                onChange={(severity) => set({ severity })}
              />
            </div>
            <RangeNumberField
              id={`slack-reviewer-docs-drift-max-names-${id}`}
              label="Changed names searched"
              hint="Removed first, then renamed (1–40)."
              value={value.maxNames}
              min={1}
              max={40}
              onCommit={(maxNames) => set({ maxNames })}
            />
            <RangeNumberField
              id={`slack-reviewer-docs-drift-max-mentions-${id}`}
              label="Mentions reported"
              hint="Per review, at most 3 per name per file (1–100)."
              value={value.maxMentions}
              min={1}
              max={100}
              onCommit={(maxMentions) => set({ maxMentions })}
            />
          </div>
          <SettingsToggleRow
            label="Also search the other linked repos' docs"
            hint="Fetches the linked repos picked under Check other linked repos (default branch, shallow, deleted afterwards). Their mentions go in the review body as owner/repo:path:line."
            on={value.linkedRepos}
            testId={`slack-reviewer-docs-drift-linked-${id}`}
            onChange={(linkedRepos) => set({ linkedRepos })}
          />
        </>
      ) : null}
    </>
  );
}
