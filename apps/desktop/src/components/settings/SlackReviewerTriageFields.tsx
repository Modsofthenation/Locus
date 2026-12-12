import { useEffect, useState } from "react";
import {
  parseSlackSpecialistWhen,
  SLACK_SPECIALIST_FOCUS,
  SLACK_SPECIALIST_PASSES,
  SLACK_SPECIALIST_RELEVANT_PATHS,
  type SlackReviewer,
  type SlackSpecialistWhen,
  type SlackSuggestReviewersMode,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** Posting and severity: risk, walkthrough and test plan (`triage`, `triageDetail`). */
export function SlackReviewerTriageFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  return (
    <>
      <SettingsToggleRow
        label="Risk, walkthrough and test plan"
        hint="The model also says how risky the change is, what changed per file, and a few checks to run. The final reply gets a one-line risk ({risk}); the PR review gets all three, the walkthrough and test plan folded away on GitHub and GitLab. Adds a little output per review."
        on={reviewer.triage}
        testId={`slack-reviewer-triage-${reviewer.id}`}
        onChange={(triage) => onPatch({ triage })}
      />
      {reviewer.triage ? (
        <SettingsToggleRow
          label="Post the walkthrough and test plan in Slack"
          hint="A second reply right after the final one, so the main reply stays short. Custom templates can place them with {walkthrough} and {testPlan} instead."
          on={reviewer.triageDetail}
          testId={`slack-reviewer-triage-detail-${reviewer.id}`}
          onChange={(triageDetail) => onPatch({ triageDetail })}
        />
      ) : null}
      <SettingsToggleRow
        label="Draft a release note"
        hint={
          'The model also writes one user-facing changelog line, or "none" for changes users won\'t notice. It shows under the risk line of the final reply ({risk}) and in the PR review. A few output tokens, no extra call.'
        }
        on={reviewer.releaseNotes}
        testId={`slack-reviewer-release-notes-${reviewer.id}`}
        onChange={(releaseNotes) => onPatch({ releaseNotes })}
      />
    </>
  );
}

const SUGGEST_OPTIONS: SelectOption<SlackSuggestReviewersMode>[] = [
  { value: "off", label: "Don't suggest" },
  { value: "names", label: "By name", hint: "Nobody is notified" },
  {
    value: "mention",
    label: "Mention them",
    hint: "People mapped under PR authors in Slack are @-mentioned",
  },
];

/** In the thread: suggested human reviewers (`suggestReviewers`). */
export function SlackReviewerSuggestField(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  return (
    <div className="field">
      <label>Suggest human reviewers</label>
      <Select
        ariaLabel="Suggest human reviewers"
        testId={`slack-reviewer-suggest-${reviewer.id}`}
        value={reviewer.suggestReviewers}
        options={SUGGEST_OPTIONS}
        onChange={(suggestReviewers) => onPatch({ suggestReviewers })}
      />
      <span className="hint">
        Up to 3 people in the final reply ({"{reviewers}"}): owners of the changed files in
        CODEOWNERS on the base branch, then who changed those files recently in the clone. The PR
        author and bots are left out. No model call.
      </span>
    </div>
  );
}

function whenText(when: SlackSpecialistWhen) {
  return {
    min: when.minDiffLines !== undefined ? String(when.minDiffLines) : "",
    paths: (when.paths ?? []).join("\n"),
  };
}

/** Execution and verification: specialist passes (`specialistPasses` and friends). */
export function SlackReviewerSpecialistFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const [draft, setDraft] = useState(() => whenText(reviewer.specialistWhen));
  useEffect(() => setDraft(whenText(reviewer.specialistWhen)), [reviewer.specialistWhen]);
  const commitWhen = () => {
    const { minDiffLines: _min, paths: _paths, ...kept } = reviewer.specialistWhen;
    const next = parseSlackSpecialistWhen({
      ...kept,
      ...(draft.min.trim() ? { minDiffLines: draft.min.trim() } : {}),
      paths: draft.paths.split(/[\n,]/),
    });
    if (JSON.stringify(next) !== JSON.stringify(reviewer.specialistWhen)) {
      onPatch({ specialistWhen: next });
    }
  };
  const count = reviewer.specialistPassesList.length;
  return (
    <>
      <SettingsToggleRow
        label="Specialist passes on large or risky PRs"
        hint={`Besides the main review, PRs that match the condition below get ${count || "no"} extra focused ${count === 1 ? "review" : "reviews"}, 2 at a time, with the same clone and tools. Their findings are merged with the main one: the same issue is posted once, and one two passes agree on is marked more certain. Each pass costs about one review; the cost cap covers them all. Not with large PRs reviewed in parts. .locus/review.yml can't turn this on.`}
        on={reviewer.specialistPasses}
        testId={`slack-reviewer-specialists-${reviewer.id}`}
        onChange={(specialistPasses) => onPatch({ specialistPasses })}
      />
      {reviewer.specialistPasses ? (
        <>
          <div className="field">
            <label>Passes</label>
            <div className="slack-reviewer-skill-chips" role="group" aria-label="Specialist passes">
              {SLACK_SPECIALIST_PASSES.map((pass) => {
                const on = reviewer.specialistPassesList.includes(pass);
                return (
                  <button
                    key={pass}
                    type="button"
                    className={`btn small ghost${on ? " on" : ""}`}
                    aria-pressed={on}
                    title={`${SLACK_SPECIALIST_FOCUS[pass]}${
                      SLACK_SPECIALIST_RELEVANT_PATHS[pass]
                        ? " Runs only when a matching file changed (see below)."
                        : ""
                    }`}
                    data-testid={`slack-reviewer-specialist-${pass}-${reviewer.id}`}
                    onClick={() =>
                      onPatch({
                        specialistPassesList: SLACK_SPECIALIST_PASSES.filter((row) =>
                          row === pass ? !on : reviewer.specialistPassesList.includes(row),
                        ),
                      })
                    }
                  >
                    {pass}
                  </button>
                );
              })}
            </div>
            <span className="hint">
              iac, privacy and performance are off unless you pick them. Hover a pass for what it
              looks for.
            </span>
          </div>
          <SettingsToggleRow
            label="Only run a pass when relevant files changed"
            hint="iac runs only when Terraform, Kubernetes, Helm, CloudFormation/CDK, Dockerfile or GitHub Actions files changed. Off: every chosen pass runs on every picked PR."
            on={reviewer.specialistWhen.relevantOnly !== false}
            testId={`slack-reviewer-specialist-relevant-${reviewer.id}`}
            onChange={(on) => {
              const { relevantOnly: _relevant, ...rest } = reviewer.specialistWhen;
              onPatch({ specialistWhen: on ? rest : { ...rest, relevantOnly: false } });
            }}
          />
          <div className="grid-2">
            <div className="field">
              <label htmlFor={`specialist-min-${reviewer.id}`}>
                At least this many changed lines
              </label>
              <input
                id={`specialist-min-${reviewer.id}`}
                type="number"
                inputMode="numeric"
                min={0}
                value={draft.min}
                placeholder="Any size"
                data-testid={`slack-reviewer-specialist-min-${reviewer.id}`}
                onChange={(e) => setDraft((row) => ({ ...row, min: e.target.value }))}
                onBlur={commitWhen}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitWhen();
                }}
              />
              <span className="hint">
                Added plus deleted lines, lockfiles and ignored paths left out.
              </span>
            </div>
            <div className="field">
              <label htmlFor={`specialist-paths-${reviewer.id}`}>And touching (globs)</label>
              <textarea
                id={`specialist-paths-${reviewer.id}`}
                rows={2}
                spellCheck={false}
                value={draft.paths}
                placeholder={"src/auth/**\nmigrations/**"}
                data-testid={`slack-reviewer-specialist-paths-${reviewer.id}`}
                onChange={(e) => setDraft((row) => ({ ...row, paths: e.target.value }))}
                onBlur={commitWhen}
              />
              <span className="hint">Empty: any path. Both must hold when both are set.</span>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
