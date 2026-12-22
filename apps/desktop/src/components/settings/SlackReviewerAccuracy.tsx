import type { ReactNode } from "react";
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
import { SlackReviewerRuleSuggestions } from "./SlackReviewerRuleSuggestions";
import { SlackReviewerSuggestions } from "./SlackReviewerSuggestions";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function percent(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

function usd(value: number): string {
  return `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`;
}

/** Precision band: ok from 90%, warn from 60%, danger below. */
function precisionTone(value: number | undefined): "ok" | "warn" | "danger" | "none" {
  if (value === undefined) return "none";
  return value >= 0.9 ? "ok" : value >= 0.6 ? "warn" : "danger";
}

/** A percentage with a thin bar under it. */
function Meter(props: { value: number | undefined; tone: string; children?: ReactNode }) {
  return (
    <span className={`slack-accuracy-meter tone-${props.tone}`}>
      <span className="slack-accuracy-meter-value">{props.children ?? percent(props.value)}</span>
      {props.value !== undefined ? (
        <span className="slack-accuracy-meter-track" aria-hidden="true">
          <span
            className="slack-accuracy-meter-fill"
            style={{ width: `${Math.max(0, Math.min(1, props.value)) * 100}%` }}
          />
        </span>
      ) : null}
    </span>
  );
}

/** One row of an accuracy table. Fixed and votes are left out where the source has none. */
type AccuracyRow = {
  key: string;
  posted: number;
  falsePositives: number;
  precision: number | undefined;
  resolved?: number;
  fixRate?: number;
  up?: number;
  down?: number;
};

/**
 * Posted, false positives, precision, fixed (fix rate) and 👍 / 👎 per row. Every table shares one
 * column layout, so severity, category and confidence line up when stacked; the vote column only
 * shows when someone voted.
 */
function AccuracyTable(props: {
  label: string;
  rows: AccuracyRow[];
  votes: boolean;
  testId?: string;
}) {
  if (!props.rows.length) return null;
  const fixed = props.rows.some((row) => row.resolved !== undefined);
  return (
    <table className="slack-accuracy-table" data-testid={props.testId}>
      <colgroup>
        <col className="slack-accuracy-col-label" />
        <col className="slack-accuracy-col-num" />
        <col className="slack-accuracy-col-num" />
        <col className="slack-accuracy-col-meter" />
        <col className="slack-accuracy-col-meter" />
        {props.votes ? <col className="slack-accuracy-col-num" /> : null}
      </colgroup>
      <thead>
        <tr>
          <th>{props.label}</th>
          <th className="num">Posted</th>
          <th className="num">False pos.</th>
          <th>Precision</th>
          <th>{fixed ? "Fixed" : ""}</th>
          {props.votes ? <th className="num">👍 / 👎</th> : null}
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.key}>
            <td className="slack-accuracy-label">{row.key}</td>
            <td className="num">{row.posted}</td>
            <td
              className={`num${row.falsePositives ? " slack-accuracy-fp" : " slack-accuracy-zero"}`}
            >
              {row.falsePositives}
            </td>
            <td>
              <Meter value={row.precision} tone={precisionTone(row.precision)} />
            </td>
            <td>
              {row.resolved !== undefined ? (
                <Meter value={row.fixRate} tone="accent">
                  {row.resolved}
                  {row.fixRate !== undefined ? (
                    <span className="slack-accuracy-sub"> ({percent(row.fixRate)})</span>
                  ) : null}
                </Meter>
              ) : null}
            </td>
            {props.votes ? (
              row.up === undefined ? (
                <td />
              ) : (
                <td className={`num${row.up || row.down ? "" : " slack-accuracy-zero"}`}>
                  {row.up} / {row.down ?? 0}
                </td>
              )
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Category or confidence rows with anything to show. */
function breakdownRows(
  rows: Array<[string, SlackReviewFindingSummary | undefined]>,
): AccuracyRow[] {
  return rows
    .filter(
      (entry): entry is [string, SlackReviewFindingSummary] =>
        entry[1] !== undefined &&
        Boolean(
          entry[1].posted ||
          entry[1].resolved ||
          entry[1].up ||
          entry[1].down ||
          entry[1].dismissed["false-positive"],
        ),
    )
    .map(([key, row]) => ({
      key,
      posted: row.posted,
      falsePositives: row.dismissed["false-positive"],
      precision: row.precision,
      resolved: row.resolved,
      fixRate: row.fixRate,
      up: row.up,
      down: row.down,
    }));
}

/** A headline number with a label above and an optional line of detail below. */
function Tile(props: { label: string; value: ReactNode; detail?: ReactNode; tone?: string }) {
  return (
    <div className={`slack-accuracy-tile${props.tone ? ` tone-${props.tone}` : ""}`}>
      <div className="slack-accuracy-tile-label">{props.label}</div>
      <div className="slack-accuracy-tile-value">{props.value}</div>
      {props.detail ? <div className="slack-accuracy-tile-detail">{props.detail}</div> : null}
    </div>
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
        label="Adapt reviews to risk"
        hint="Use incident history, consumer matches and the diff to vary specialist passes and verification. High risk can add model calls. Critical changes require human approval."
        on={!!reviewer.adaptiveReview}
        onChange={(adaptiveReview) => onPatch({ adaptiveReview })}
      />
      <SettingsToggleRow
        label="Use validated shadow models per repository"
        hint="Allow a same-provider model with at least 10 paired PRs and 10 human comments in 30 days, comparable results and at least 10% lower cost. Explicit routes take priority."
        on={!!reviewer.shadowRouting}
        onChange={(shadowRouting) => onPatch({ shadowRouting })}
      />
      <SettingsToggleRow
        label="Keep a live summary in the Slack thread"
        hint="Update a separate status message after each review. Findings and their votes stay on the original replies."
        on={!!reviewer.livingSummary}
        onChange={(livingSummary) => onPatch({ livingSummary })}
      />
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
      <>
        <SlackReviewerTuning
          reviewer={props.reviewer}
          hints={hints}
          testId={testId}
          onPatch={props.onPatch}
          onPersist={props.onPersist}
        />
        <SlackReviewerRuleSuggestions
          reviewer={props.reviewer}
          onPatch={props.onPatch}
          onPersist={props.onPersist}
        />
      </>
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
  const categoryRows = breakdownRows(
    CATEGORY_KEYS.map((key) => [
      key === SLACK_REVIEW_NO_CATEGORY ? "no category" : key,
      byCategory[key],
    ]),
  );
  const originRows = breakdownRows(
    Object.entries(stats.byOrigin ?? {}).map(([key, row]) => [key.replace(/^origin /, ""), row]),
  );
  const confidenceRows = breakdownRows(
    SLACK_REVIEW_CONFIDENCES.map((key) => [key, byConfidence[key]]),
  );
  const severityRows: AccuracyRow[] = severities.map((severity) => ({
    key: severity,
    posted: stats.posted[severity] ?? 0,
    falsePositives: stats.falsePositives[severity] ?? 0,
    precision: stats.precision[severity],
  }));
  const votes = [...categoryRows, ...confidenceRows].some((row) => row.up || row.down);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return (
    <>
      <h4 className="slack-reviewer-section">
        Accuracy <span className="slack-accuracy-window">last {stats.days} days</span>
      </h4>
      <div className="slack-accuracy" data-testid={testId}>
        <div className="slack-accuracy-tiles">
          <Tile
            label="Reviews"
            value={stats.reviews}
            detail={stats.failed ? `${stats.failed} failed` : undefined}
          />
          <Tile
            label="Findings posted"
            value={stats.postedTotal}
            detail={
              stats.verified
                ? `${stats.verified} double-checked (${stats.rejected} dropped, ${stats.downgraded} downgraded)`
                : undefined
            }
          />
          {stats.precisionAll !== undefined ? (
            <Tile
              label="Precision"
              value={
                stats.precisionFloor !== undefined &&
                Math.round(stats.precisionFloor * 100) !== Math.round(stats.precisionAll * 100)
                  ? `${percent(stats.precisionFloor)}–${percent(stats.precisionAll)}`
                  : percent(stats.precisionAll)
              }
              detail={
                stats.unacknowledgedTotal
                  ? `${plural(stats.unacknowledgedTotal, "finding", "findings")} merged with no feedback: somewhere in this range`
                  : "False-positive dismissals only"
              }
            />
          ) : null}
          {stats.spotChecks ? (
            <Tile
              label="Spot checks"
              value={
                stats.spotChecks.precision !== undefined
                  ? percent(stats.spotChecks.precision)
                  : "no ratings yet"
              }
              detail={`${stats.spotChecks.up + stats.spotChecks.down} of ${stats.spotChecks.asked} rated (👍 ${stats.spotChecks.up} · 👎 ${stats.spotChecks.down}): random findings from the digest`}
            />
          ) : null}
          <Tile
            label="Resolve rate"
            value={percent(stats.resolveRate)}
            detail={
              stats.missed
                ? `${plural(stats.missed, "point", "points")} people raised that no finding matched`
                : "Findings a follow-up found fixed"
            }
          />
          <Tile
            label="Dismissed"
            value={dismissedTotal}
            tone={stats.dismissed["false-positive"] ? "danger" : undefined}
            detail={
              dismissedTotal
                ? `${stats.dismissed["false-positive"]} false positive, ${stats.dismissed["by-design"]} by design, ${stats.dismissed["wont-fix"]} won't fix`
                : "none"
            }
          />
          {stats.escaped ? (
            <Tile
              label="After merge"
              value={`${stats.escaped.caught} caught · ${stats.escaped.missed} missed`}
              tone={stats.escaped.missed ? "danger" : undefined}
              detail="Reverts, bug fixes and new Sentry issues on reviewed PRs"
            />
          ) : null}
          {stats.usdPerWeek !== undefined ? (
            <Tile label="Spend" value={usd(stats.usdPerWeek)} detail="per week" />
          ) : null}
          {stats.votes.up || stats.votes.down ? (
            <Tile
              label="Votes"
              value={`👍 ${stats.votes.up} · 👎 ${stats.votes.down}`}
              detail="On the review"
            />
          ) : null}
        </div>
        {originRows.length ? (
          <details>
            <summary>Results by repository, model, check and matching path</summary>
            <p className="hint">
              One finding can have several sources. Matching paths show which instructions applied.
            </p>
            <AccuracyTable label="Source" rows={originRows} votes={votes} />
          </details>
        ) : null}
        {severityRows.length || categoryRows.length || confidenceRows.length ? (
          <div className="slack-accuracy-tables">
            <AccuracyTable label="Severity" rows={severityRows} votes={votes} />
            <AccuracyTable
              label="Category"
              testId={`${testId}-category`}
              rows={categoryRows}
              votes={votes}
            />
            <AccuracyTable
              label="Confidence"
              testId={`${testId}-confidence`}
              rows={confidenceRows}
              votes={votes}
            />
          </div>
        ) : null}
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
        <details className="slack-accuracy-notes">
          <summary>How these are counted</summary>
          <p className="hint">
            Precision is 1 − false-positive dismissals ÷ findings posted, so a wrong finding nobody
            dismissed still counts as right: treat it as an upper bound. The lower end of the
            Precision tile also counts findings still open with no dismissal, fix or vote when their
            PR merged. Spot checks are findings the digest picked at random for people to rate, so
            they are the least biased estimate once enough are rated.
            {Object.keys(byCategory).length || Object.keys(byConfidence).length
              ? " Fixed is earlier findings a follow-up found resolved, as a share of those posted. Counts by category and confidence start with this version."
              : ""}{" "}
            Precision bars are green from 90%, amber from 60% and red below.
          </p>
        </details>
        {props.reviewer && props.onPatch ? (
          <SlackReviewerSuggestions
            reviewer={props.reviewer}
            stats={stats}
            testId={testId}
            onPatch={props.onPatch}
          />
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
