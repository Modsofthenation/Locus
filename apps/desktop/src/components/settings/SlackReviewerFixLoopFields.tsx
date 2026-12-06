/**
 * Reviews → Reviewers → In the thread → **Fix until clean** (`fixLoop`): after "fix #2" starts a
 * fix agent, re-review its push, check the findings (rerunning proving tests) and send what is
 * still open back, up to a number of rounds.
 */
import {
  parseSlackReviewFixLoop,
  type SlackReviewer,
  type SlackReviewFixLoop,
} from "@locus/shared";
import { SettingsToggleRow } from "./SettingsBits";
import { RangeNumberField } from "./SlackReviewerFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

export function SlackReviewerFixLoopFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const loop = reviewer.fixLoop;
  const set = (patch: Partial<SlackReviewFixLoop>) =>
    onPatch({ fixLoop: parseSlackReviewFixLoop({ ...loop, ...patch }) });
  const off = !reviewer.fixInThread;
  const id = reviewer.id;
  return (
    <>
      <SettingsToggleRow
        label="Fix until clean"
        hint={
          off
            ? 'Needs "Fix findings from the thread".'
            : "After a fix starts, the reviewer waits for the agent's push, re-reviews the new commits and says in the thread which picked findings are fixed. Anything still open goes back to the same agent, up to the rounds below. Pushing still waits for your approval in Locus; nothing here approves or merges."
        }
        on={loop.enabled}
        disabled={off}
        testId={`slack-reviewer-fix-loop-${id}`}
        onChange={(enabled) => set({ enabled })}
      />
      {loop.enabled && !off ? (
        <>
          <div className="grid-2">
            <RangeNumberField
              id={`slack-reviewer-fix-loop-rounds-${id}`}
              label="Fix rounds"
              hint="The first fix included (1–5). Then it says which findings need a person."
              value={loop.maxRounds}
              min={1}
              max={5}
              onCommit={(maxRounds) => set({ maxRounds })}
            />
            <RangeNumberField
              id={`slack-reviewer-fix-loop-wait-${id}`}
              label="Minutes to wait for a push"
              hint="With no push by then it stops waiting and says so (15–2,880)."
              value={loop.waitMinutes}
              min={15}
              max={2_880}
              onCommit={(waitMinutes) => set({ waitMinutes })}
            />
          </div>
          <SettingsToggleRow
            label="Require proof"
            hint={
              reviewer.proveFindings.enabled
                ? "A finding Prove findings reproduced counts as fixed only when its failing test passes at the fix's head (rerun in the same no-network container). If the test can't run it is reported as not verified."
                : "Only matters with Prove findings on (Execution and verification): without it no finding has a test, and the re-review decides."
            }
            on={loop.requireProof}
            testId={`slack-reviewer-fix-loop-proof-${id}`}
            onChange={(requireProof) => set({ requireProof })}
          />
        </>
      ) : null}
    </>
  );
}
