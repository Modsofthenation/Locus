import {
  SLACK_REVIEW_CATEGORIES,
  SLACK_REVIEW_CONFIDENCES,
  SLACK_REVIEW_NO_CATEGORY,
  SLACK_REVIEW_SEVERITIES,
  slackReviewAccuracyHintList,
  slackReviewAccuracyHints,
  type AiProvider,
  type SlackReviewCategoryKey,
  type SlackReviewFindingSummary,
  type SlackReviewer,
  type SlackReviewerStats,
  type SlackReviewVerifyScope,
} from "@locus/shared";
import { Select, type SelectOption } from "@/components/layout/Select";
import { ModelPicker } from "./ModelPicker";
import { SettingsToggleRow } from "./SettingsBits";
import { SlackReviewerTuning } from "./SlackReviewerTuning";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function percent(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

function usd(value: number): string {
  return `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`;
}

/**
 * Posted, false positives, precision, fixed (fix rate) and per-finding 👍 / 👎 for each category
 * or confidence with anything to show.
 */
function FindingBreakdown(props: {
  label: string;
  rows: Array<[string, SlackReviewFindingSummary | undefined]>;
  testId: string;
}) {
  const rows = props.rows.filter(
    (entry): entry is [string, SlackReviewFindingSummary] =>
      entry[1] !== undefined &&
      Boolean(
        entry[1].posted ||
        entry[1].resolved ||
        entry[1].up ||
        entry[1].down ||
        entry[1].dismissed["false-positive"],
      ),
  );
  if (!rows.length) return null;
  return (
    <table className="model-cost-table" data-testid={props.testId}>
      <thead>
        <tr>
          <th>{props.label}</th>
          <th className="num">Posted</th>
          <th className="num">False positives</th>
          <th className="num">Precision</th>
          <th className="num">Fixed</th>
          <th className="num">👍 / 👎</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([key, row]) => (
          <tr key={key}>
            <td>{key}</td>
            <td className="num">{row.posted}</td>
            <td className="num">{row.dismissed["false-positive"]}</td>
            <td className="num">{percent(row.precision)}</td>
            <td className="num">
              {row.resolved}
              {row.fixRate !== undefined ? ` (${percent(row.fixRate)})` : ""}
            </td>
            <td className="num">
              {row.up} / {row.down}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const CATEGORY_KEYS: SlackReviewCategoryKey[] = [
  ...SLACK_REVIEW_CATEGORIES,
  SLACK_REVIEW_NO_CATEGORY,
];

const VERIFY_SCOPE_OPTIONS: SelectOption<SlackReviewVerifyScope>[] = [
  { value: "serious", label: "Blocker and major" },
  {
    value: "uncertain",
    label: "Blocker, major and unsure minor",
    hint: "Minor findings the model marks low confidence too",
  },
  { value: "all", label: "Every finding but nits" },
];

/**
 * Behaviour → "Double-check findings before posting": the `verifyFindings` switch, which findings
 * it checks (`verifyScope`), and an optional second-opinion model for the check (empty uses the
 * review's model, with a hint that another model is a more independent check).
 */
export function SlackReviewerVerifyFields(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  /** The review runs on a CLI agent, whose own costs the picker can't show. */
  cli?: boolean;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  const pinned = Boolean(reviewer.verifyProviderId);
  return (
    <>
      <SettingsToggleRow
        label="Double-check findings before posting"
        hint="One small extra call, only when a review has a finding to check: each is checked against the code around its line, and dropped or downgraded when the code doesn't back it up. An unsure one marked low confidence drops a level. The verdict follows what's left, so a false major no longer requests changes. If the check fails, the findings are posted as they are."
        on={reviewer.verifyFindings}
        testId={`slack-reviewer-verify-${reviewer.id}`}
        onChange={(verifyFindings) => onPatch({ verifyFindings })}
      />
      {reviewer.verifyFindings ? (
        <div className="field">
          <label>Check</label>
          <Select
            ariaLabel="Findings to double-check"
            testId={`slack-reviewer-verify-scope-${reviewer.id}`}
            value={reviewer.verifyScope}
            options={VERIFY_SCOPE_OPTIONS}
            onChange={(verifyScope) => onPatch({ verifyScope })}
          />
        </div>
      ) : null}
      {reviewer.verifyFindings ? (
        <SettingsToggleRow
          label="Use a different model for the check"
          hint={
            pinned
              ? "A second opinion: the check runs on the model below."
              : "Off: the check uses the review's own model. A different model makes a more independent check, since it doesn't share the reviewer's blind spots."
          }
          on={pinned}
          testId={`slack-reviewer-verify-model-${reviewer.id}`}
          onChange={(next) => {
            if (!next) {
              onPatch((row) => {
                const { verifyProviderId: _p, verifyModel: _m, ...rest } = row;
                return rest;
              });
              return;
            }
            const start =
              props.providers.find((row) => row.id === reviewer.providerId) ?? props.providers[0];
            if (start) {
              onPatch({
                verifyProviderId: start.id,
                verifyModel:
                  start.id === reviewer.providerId && reviewer.model
                    ? reviewer.model
                    : start.defaultModel,
              });
            }
          }}
        />
      ) : null}
      {reviewer.verifyFindings && pinned ? (
        <ModelPicker
          providers={props.providers}
          providerId={reviewer.verifyProviderId ?? ""}
          model={reviewer.verifyModel ?? ""}
          showCosts={!props.cli}
          onChange={({ providerId, model }) =>
            onPatch({ verifyProviderId: providerId, verifyModel: model })
          }
        />
      ) : null}
    </>
  );
}

/**
 * A reviewer's accuracy over the last 30 days: findings, precision per severity, dismissals, spend.
 * With `reviewer`, `onPatch` and `onPersist`, its hints get an Apply button, and the auto-tune
 * mode and change log show below them.
 */
export function SlackReviewerAccuracy(props: {
  reviewerId: string;
  stats?: SlackReviewerStats;
  reviewer?: SlackReviewer;
  onPatch?: (patch: Patch) => void;
  onPersist?: () => Promise<boolean>;
}) {
  const { stats } = props;
  const testId = `slack-reviewer-accuracy-${props.reviewerId}`;
  const tuning = (hints: ReturnType<typeof slackReviewAccuracyHintList>) =>
    props.reviewer && props.onPatch && props.onPersist ? (
      <SlackReviewerTuning
        reviewer={props.reviewer}
        hints={hints}
        testId={testId}
        onPatch={props.onPatch}
        onPersist={props.onPersist}
      />
    ) : null;
  if (!stats || (!stats.reviews && !stats.postedTotal && !stats.answers && !stats.failed)) {
    return (
      <>
        <h4 className="slack-reviewer-section">Accuracy</h4>
        <p className="hint" data-testid={testId}>
          No reviews in the last 30 days yet. Findings posted, dismissals and spend show up here.
        </p>
        {tuning([])}
      </>
    );
  }
  const severities = SLACK_REVIEW_SEVERITIES.filter((severity) => stats.posted[severity]);
  const dismissedTotal =
    stats.dismissed["false-positive"] + stats.dismissed["by-design"] + stats.dismissed["wont-fix"];
  // Summaries from a server before categories were counted have no breakdowns.
  const byCategory = stats.byCategory ?? {};
  const byConfidence = stats.byConfidence ?? {};
  const findingVotes = stats.findingVotes ?? { up: 0, down: 0, bySeverity: {} };
  const hints = stats.byCategory && stats.byConfidence ? slackReviewAccuracyHints(stats) : [];
  return (
    <>
      <h4 className="slack-reviewer-section">Accuracy</h4>
      <div data-testid={testId}>
        <p className="hint">
          Last {stats.days} days: {stats.reviews} {stats.reviews === 1 ? "review" : "reviews"},{" "}
          {stats.postedTotal} {stats.postedTotal === 1 ? "finding" : "findings"} posted
          {stats.verified
            ? `, ${stats.verified} double-checked (${stats.rejected} dropped, ${stats.downgraded} downgraded)`
            : ""}
          . Resolve rate {percent(stats.resolveRate)}
          {stats.missed
            ? ` · ${stats.missed} ${stats.missed === 1 ? "point" : "points"} people raised that no finding matched`
            : ""}
          {stats.usdPerWeek !== undefined ? ` · ${usd(stats.usdPerWeek)} / week` : ""}
          {stats.votes.up || stats.votes.down
            ? ` · 👍 ${stats.votes.up} · 👎 ${stats.votes.down}`
            : ""}
          .
        </p>
        {severities.length ? (
          <table className="model-cost-table">
            <thead>
              <tr>
                <th>Severity</th>
                <th className="num">Posted</th>
                <th className="num">False positives</th>
                <th className="num">Precision</th>
              </tr>
            </thead>
            <tbody>
              {severities.map((severity) => (
                <tr key={severity}>
                  <td>{severity}</td>
                  <td className="num">{stats.posted[severity] ?? 0}</td>
                  <td className="num">{stats.falsePositives[severity] ?? 0}</td>
                  <td className="num">{percent(stats.precision[severity])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <p className="hint">
          Dismissed:{" "}
          {dismissedTotal
            ? `${stats.dismissed["false-positive"]} false positive, ${stats.dismissed["by-design"]} by design, ${stats.dismissed["wont-fix"]} won't fix`
            : "none"}
          . Precision is 1 − false-positive dismissals ÷ findings posted, so a wrong finding nobody
          dismissed still counts as right.
        </p>
        <FindingBreakdown
          label="Category"
          testId={`${testId}-category`}
          rows={CATEGORY_KEYS.map((key) => [
            key === SLACK_REVIEW_NO_CATEGORY ? "no category" : key,
            byCategory[key],
          ])}
        />
        <FindingBreakdown
          label="Confidence"
          testId={`${testId}-confidence`}
          rows={SLACK_REVIEW_CONFIDENCES.map((key) => [key, byConfidence[key]])}
        />
        {findingVotes.up || findingVotes.down ? (
          <p className="hint">
            Per-finding votes in threads (&quot;#2 👍&quot;): 👍 {findingVotes.up} · 👎{" "}
            {findingVotes.down}
            {SLACK_REVIEW_SEVERITIES.filter((severity) => findingVotes.bySeverity[severity])
              .map((severity) => {
                const row = findingVotes.bySeverity[severity]!;
                return ` · ${severity} ${row.up}/${row.down}`;
              })
              .join("")}
            .
          </p>
        ) : null}
        {Object.keys(byCategory).length || Object.keys(byConfidence).length ? (
          <p className="hint">
            Precision per category and confidence is the same upper bound. Fixed is earlier findings
            a follow-up found resolved, as a share of those posted. Counts by category and
            confidence start with this version.
          </p>
        ) : null}
        {props.reviewer && props.onPatch && props.onPersist
          ? tuning(
              stats.byCategory && stats.byConfidence
                ? slackReviewAccuracyHintList(stats, props.reviewer)
                : [],
            )
          : hints.map((hint) => (
              <p key={hint} className="hint" data-testid={`${testId}-hint`}>
                {hint}
              </p>
            ))}
      </div>
    </>
  );
}
