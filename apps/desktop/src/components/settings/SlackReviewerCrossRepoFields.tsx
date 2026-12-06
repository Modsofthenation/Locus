/**
 * Reviews → Reviewers → Review context → **Check other linked repos for uses of changed APIs**
 * (`crossRepoImpact`): which linked repos to search, and how much to send.
 */
import {
  parseSlackReviewCrossRepoImpact,
  type SlackReviewCrossRepoImpact,
  type SlackReviewer,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { ListField, RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export function SlackReviewerCrossRepoFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.crossRepoImpact;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewCrossRepoImpact>) =>
    onPatch({ crossRepoImpact: parseSlackReviewCrossRepoImpact({ ...value, ...patch }) });
  return (
    <>
      <SettingsToggleRow
        label="Check other linked repos for uses of changed APIs"
        hint="When the PR removes, renames or changes the signature of an export, or changes a route, event, schema field or env key, the other repos in Settings → Repos are fetched (default branch, shallow, deleted afterwards) and searched for the old name. Uses go with the review, and one the change breaks is reported in the review body as owner/repo:path:line. Nothing is fetched for a PR that changes no such name."
        on={value.enabled}
        testId={`slack-reviewer-cross-repo-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <ListField
            label="Repos to search"
            value={value.repos}
            placeholder={"acme/web\nacme/*-worker"}
            hint="owner/repo patterns, one per line (* allowed). Empty: every linked repo but the PR's own."
            testId={`slack-reviewer-cross-repo-repos-${id}`}
            onCommit={(repos) => set({ repos })}
          />
          <div className="grid-2">
            <RangeNumberField
              id={`slack-reviewer-cross-repo-max-repos-${id}`}
              label="Repos per review"
              hint="Fetched 3 at a time, 90 seconds in all (1–20)."
              value={value.maxRepos}
              min={1}
              max={20}
              onCommit={(maxRepos) => set({ maxRepos })}
            />
            <RangeNumberField
              id={`slack-reviewer-cross-repo-max-contracts-${id}`}
              label="Changed names searched"
              hint="Removed first, then renamed, then new signatures (1–40)."
              value={value.maxContracts}
              min={1}
              max={40}
              onCommit={(maxContracts) => set({ maxContracts })}
            />
            <RangeNumberField
              id={`slack-reviewer-cross-repo-max-hits-${id}`}
              label="Uses sent to the model"
              hint="Across all repos, ~1,000 tokens at most (1–100)."
              value={value.maxHits}
              min={1}
              max={100}
              onCommit={(maxHits) => set({ maxHits })}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
