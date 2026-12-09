/**
 * Reviews → Reviewers → Review context → **Check for clashes with other open PRs**
 * (`overlapCheck`): which clashes to look for, and how much to read and send.
 */
import {
  parseSlackReviewOverlapCheck,
  type SlackReviewOverlapCheck,
  type SlackReviewer,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export function SlackReviewerOverlapFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.overlapCheck;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewOverlapCheck>) =>
    onPatch({ overlapCheck: parseSlackReviewOverlapCheck({ ...value, ...patch }) });
  return (
    <>
      <SettingsToggleRow
        label="Check for clashes with other open PRs"
        hint="Reads the diffs of the repo's other open PRs into the same branch (cached until they change; stacked PRs left out) and flags ones that edit the same lines, or that use a name this PR removes or renames (and the other way round). Clashes go with the review and show as an Overlaps line in the final reply."
        on={value.enabled}
        testId={`slack-reviewer-overlap-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <SettingsToggleRow
            label="Same lines edited"
            hint="Both PRs change the same place in a file, or the other PR removes or renames a file this one edits: a likely merge conflict."
            on={value.sameLines}
            testId={`slack-reviewer-overlap-lines-${id}`}
            onChange={(sameLines) => set({ sameLines })}
          />
          <SettingsToggleRow
            label="Names one PR removes and the other uses"
            hint="Exports, routes, events, schema fields and env keys, read the same way as the cross-repo check."
            on={value.contracts}
            testId={`slack-reviewer-overlap-contracts-${id}`}
            onChange={(contracts) => set({ contracts })}
          />
          <div className="grid-2">
            <RangeNumberField
              id={`slack-reviewer-overlap-max-prs-${id}`}
              label="Open PRs compared"
              hint="Most recently updated first, 4 read at a time, 30 seconds in all (1–50)."
              value={value.maxPrs}
              min={1}
              max={50}
              onCommit={(maxPrs) => set({ maxPrs })}
            />
            <RangeNumberField
              id={`slack-reviewer-overlap-near-${id}`}
              label="Lines apart that still clash"
              hint="0 = only the very same lines (0–20)."
              value={value.nearLines}
              min={0}
              max={20}
              onCommit={(nearLines) => set({ nearLines })}
            />
            <RangeNumberField
              id={`slack-reviewer-overlap-max-hits-${id}`}
              label="Clashes reported"
              hint="Name clashes first, then removed files, then same lines (1–20)."
              value={value.maxHits}
              min={1}
              max={20}
              onCommit={(maxHits) => set({ maxHits })}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
