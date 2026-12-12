/**
 * Reviews → Reviewers → Review context → **Explain why CI failed** (`ciFailures`): how many
 * failing checks to read, how much of each log, and flaky detection.
 */
import {
  parseSlackReviewCiFailures,
  SLACK_REVIEW_CI_FAILURES_MAX_JOBS,
  SLACK_REVIEW_CI_FAILURES_MAX_LOG_CHARS,
  type SlackReviewCiFailures,
  type SlackReviewer,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export function SlackReviewerCiFailuresFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const value = reviewer.ciFailures;
  const id = reviewer.id;
  const set = (patch: Partial<SlackReviewCiFailures>) =>
    onPatch({ ciFailures: parseSlackReviewCiFailures({ ...value, ...patch }) });
  return (
    <>
      <SettingsToggleRow
        label="Explain why CI failed"
        hint="For the most relevant failing checks, the job log (GitHub Actions, GitLab CI) is cut down to its error section and sent with the review. The model ties the failure to the changed line, or says it looks unrelated, and the Slack reply gets a 🔴 CI line per check. Replaces Send failing CI logs."
        on={value.enabled}
        testId={`slack-reviewer-ci-failures-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {value.enabled ? (
        <>
          <SettingsToggleRow
            label="Spot flaky and pre-existing failures"
            hint="A check that also passed on a re-run of the same commit, or fails on the base branch too, is marked likely flaky / pre-existing, and the model is told not to blame the PR for it."
            on={value.flaky}
            testId={`slack-reviewer-ci-failures-flaky-${id}`}
            onChange={(flaky) => set({ flaky })}
          />
          <div className="grid-2">
            <RangeNumberField
              id={`slack-reviewer-ci-failures-jobs-${id}`}
              label="Failing checks read"
              hint={`Tests and builds first, likely flaky ones last (1–${SLACK_REVIEW_CI_FAILURES_MAX_JOBS}).`}
              value={value.maxJobs}
              min={1}
              max={SLACK_REVIEW_CI_FAILURES_MAX_JOBS}
              onCommit={(maxJobs) => set({ maxJobs })}
            />
            <RangeNumberField
              id={`slack-reviewer-ci-failures-chars-${id}`}
              label="Log characters per check"
              hint={`Error lines with context, head and tail (800–${SLACK_REVIEW_CI_FAILURES_MAX_LOG_CHARS.toLocaleString("en-US")}).`}
              value={value.maxLogChars}
              min={800}
              max={SLACK_REVIEW_CI_FAILURES_MAX_LOG_CHARS}
              onCommit={(maxLogChars) => set({ maxLogChars })}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
