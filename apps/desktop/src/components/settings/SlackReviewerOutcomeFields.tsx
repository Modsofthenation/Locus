/**
 * Reviews → Reviewers → In the thread → **Watch what happens after merge** (`outcomeWatch`): for
 * a few days after a reviewed PR merges, look for a revert, a bug fix of its lines or a new Sentry
 * issue, say in the thread whether the review caught it, and add misses to a benchmark set.
 */
import {
  parseSlackReviewOutcomeWatch,
  SLACK_ESCAPED_BUGS_SET,
  type SlackReviewer,
  type SlackReviewOutcomeWatch,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export function SlackReviewerOutcomeFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const watch = reviewer.outcomeWatch;
  const set = (patch: Partial<SlackReviewOutcomeWatch>) =>
    onPatch({ outcomeWatch: parseSlackReviewOutcomeWatch({ ...watch, ...patch }) });
  const id = reviewer.id;
  return (
    <>
      <SettingsToggleRow
        label="Watch what happens after merge"
        hint="For a few days after a reviewed PR merges, look for a revert, a bug-fix commit that changes lines it added, or a new Sentry issue in a file it changed. Each one is counted in Accuracy as caught (a finding flagged it) or missed. One forge listing per PR every 6 hours, a few PRs per poll; no model call."
        on={watch.enabled}
        testId={`slack-reviewer-outcome-watch-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {watch.enabled ? (
        <>
          <RangeNumberField
            id={`slack-reviewer-outcome-days-${id}`}
            label="Days to watch after merge"
            hint="1–60. Later reverts and fixes aren't counted."
            value={watch.days}
            min={1}
            max={60}
            onCommit={(days) => set({ days })}
          />
          <SettingsToggleRow
            label="Reverts and bug fixes"
            hint="Read the base branch's commits since the merge (needs a forge that lists commits, like GitHub)."
            on={watch.commits}
            testId={`slack-reviewer-outcome-commits-${id}`}
            onChange={(commits) => set({ commits })}
          />
          <SettingsToggleRow
            label="New Sentry issues"
            hint="Issues first seen after the merge with a frame in a changed file, read with the Sentry account in Settings → Integrations and the projects under Production context."
            on={watch.sentry}
            testId={`slack-reviewer-outcome-sentry-${id}`}
            onChange={(sentry) => set({ sentry })}
          />
          <SettingsToggleRow
            label="Say it in the review thread"
            hint="One line per outcome, saying which finding flagged it or that the review missed it."
            on={watch.postInThread}
            testId={`slack-reviewer-outcome-post-${id}`}
            onChange={(postInThread) => set({ postInThread })}
          />
          <SettingsToggleRow
            label={`Add misses to the "${SLACK_ESCAPED_BUGS_SET}" benchmark`}
            hint="Each missed outcome becomes an expected finding on that PR, so benchmark runs and the accuracy watch score against bugs that really shipped."
            on={watch.addToBenchmark}
            testId={`slack-reviewer-outcome-benchmark-${id}`}
            onChange={(addToBenchmark) => set({ addToBenchmark })}
          />
        </>
      ) : null}
    </>
  );
}
