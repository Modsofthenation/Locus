import { useEffect, useState } from "react";
import {
  applySlackReviewerPreset,
  parseSlackDigestTime,
  slackReviewerPresetDiff,
  SLACK_REVIEWER_PRESET_INFO,
  SLACK_REVIEWER_PRESETS,
  SLACK_STALE_NUDGE_LIMITS,
  DEFAULT_SLACK_SPOT_CHECKS,
  SLACK_SPOT_CHECK_LIMITS,
  type SlackReviewer,
  type SlackReviewerHealthReport,
  type SlackReviewerHealthStatus,
  type SlackReviewerPreset,
} from "@locus/shared";
import { api } from "@/lib/api";
import { Select, type SelectOption } from "@/components/layout/Select";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

const PRESET_OPTIONS: SelectOption<SlackReviewerPreset | "">[] = [
  { value: "", label: "Choose a preset" },
  ...SLACK_REVIEWER_PRESETS.map((preset) => ({
    value: preset,
    label: SLACK_REVIEWER_PRESET_INFO[preset].label,
    hint: SLACK_REVIEWER_PRESET_INFO[preset].description,
  })),
];

/**
 * Reviews → Reviewers → Presets: pick a preset, see exactly which settings it changes, then apply.
 * Applying only patches the card; Save keeps it like any other edit.
 */
export function SlackReviewerPresetPicker(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const [preset, setPreset] = useState<SlackReviewerPreset | "">("");
  const [applied, setApplied] = useState<string | null>(null);
  const diff = preset ? slackReviewerPresetDiff(props.reviewer, preset) : [];
  return (
    <details
      className="slack-reviewer-details"
      data-testid={`slack-reviewer-presets-${props.reviewer.id}`}
    >
      <summary>Presets</summary>
      <p className="hint">
        A preset changes a handful of settings at once. Anything it doesn't list stays as it is.
      </p>
      <div className="field">
        <label>Preset</label>
        <Select
          ariaLabel="Preset"
          testId={`slack-reviewer-preset-${props.reviewer.id}`}
          value={preset}
          options={PRESET_OPTIONS}
          onChange={(next) => {
            setPreset(next);
            setApplied(null);
          }}
        />
      </div>
      {preset ? (
        diff.length ? (
          <>
            <p className="hint">{SLACK_REVIEWER_PRESET_INFO[preset].description}</p>
            <table className="model-cost-table" data-testid="slack-reviewer-preset-diff">
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Now</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {diff.map((row) => (
                  <tr key={row.field}>
                    <td>
                      <code>{row.field}</code>
                    </td>
                    <td>{row.from}</td>
                    <td>{row.to}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="slack-reviewer-actions">
              <button
                type="button"
                className="btn small"
                data-testid="slack-reviewer-preset-apply"
                onClick={() => {
                  props.onPatch((row) => applySlackReviewerPreset(row, preset));
                  setApplied(
                    `Applied ${SLACK_REVIEWER_PRESET_INFO[preset].label}: ${diff.length} setting${diff.length === 1 ? "" : "s"} changed. Save to keep it.`,
                  );
                }}
              >
                Apply {SLACK_REVIEWER_PRESET_INFO[preset].label}
              </button>
            </div>
          </>
        ) : (
          <p className="hint" data-testid="slack-reviewer-preset-same">
            {applied ?? "This reviewer already matches the preset."}
          </p>
        )
      ) : null}
    </details>
  );
}

const WEEKDAY_OPTIONS: SelectOption<string>[] = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
].map((label, day) => ({ value: String(day), label }));

function TimeField(props: {
  value: string;
  onCommit: (value: string) => void;
  id?: string;
  label?: string;
}) {
  const id = props.id ?? "reviewer-digest-time";
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const commit = () => {
    const next = parseSlackDigestTime(text);
    if (!next) {
      setText(props.value);
      return;
    }
    setText(next);
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={id}>{props.label ?? "Time (this computer's time zone)"}</label>
      <input
        id={id}
        type="time"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </div>
  );
}

function BoundedNumber(props: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  hint?: string;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const commit = () => {
    const raw = Math.round(Number(text));
    const next = Number.isFinite(raw) ? Math.min(props.max, Math.max(props.min, raw)) : props.value;
    setText(String(next));
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={props.max}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      {props.hint ? <span className="hint">{props.hint}</span> : null}
    </div>
  );
}

/** Reviews → Reviewers → Digest and nudges. */
export function SlackReviewerDigestFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
  onPersist: () => Promise<boolean>;
}) {
  const { reviewer, onPatch } = props;
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sendingImpact, setSendingImpact] = useState(false);
  const [impactResult, setImpactResult] = useState<string | null>(null);
  const digest = reviewer.digest;
  const nudge = reviewer.staleNudge;
  const impact = reviewer.impactReport;
  const cannotPost = !reviewer.enabled || !reviewer.channelId;

  async function sendNow() {
    setSending(true);
    setError(null);
    setResult(null);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings first");
      const sent = await api.slackReviewerSendDigest(reviewer.id);
      setResult(
        sent.posted
          ? `Posted the digest: ${sent.pulls} open PR${sent.pulls === 1 ? "" : "s"}.`
          : (sent.reason ?? "Nothing was posted."),
      );
    } catch (err) {
      setError(errorText(err, "Could not post the digest"));
    } finally {
      setSending(false);
    }
  }

  async function sendImpactNow() {
    setSendingImpact(true);
    setError(null);
    setImpactResult(null);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings first");
      const sent = await api.slackReviewerSendImpact(reviewer.id);
      setImpactResult(
        sent.posted
          ? `Posted the impact post: ${sent.reviews} review${sent.reviews === 1 ? "" : "s"} this week.`
          : (sent.reason ?? "Nothing was posted."),
      );
    } catch (err) {
      setError(errorText(err, "Could not post the impact post"));
    } finally {
      setSendingImpact(false);
    }
  }

  return (
    <details
      className="slack-reviewer-details"
      data-testid={`slack-reviewer-digest-${reviewer.id}`}
    >
      <summary>Digest and nudges</summary>
      <SettingsToggleRow
        label="Daily digest"
        hint="One post in the channel a day listing open PRs, most urgent first: blockers, failing CI, majors, then age. Each line says who the PR is waiting on. Nothing is posted when no PR is open. No model call."
        on={digest.enabled}
        testId={`slack-reviewer-digest-on-${reviewer.id}`}
        onChange={(enabled) => onPatch((row) => ({ ...row, digest: { ...row.digest, enabled } }))}
      />
      {digest.enabled ? (
        <div className="grid-2">
          <TimeField
            value={digest.time}
            onCommit={(time) => onPatch((row) => ({ ...row, digest: { ...row.digest, time } }))}
          />
          <SettingsToggleRow
            label="Weekdays only"
            on={digest.weekdaysOnly}
            onChange={(weekdaysOnly) =>
              onPatch((row) => ({ ...row, digest: { ...row.digest, weekdaysOnly } }))
            }
          />
          <BoundedNumber
            id="reviewer-digest-spot-checks"
            label="Spot checks (0 = off)"
            value={digest.spotChecks ?? DEFAULT_SLACK_SPOT_CHECKS}
            min={SLACK_SPOT_CHECK_LIMITS[0]}
            max={SLACK_SPOT_CHECK_LIMITS[1]}
            onCommit={(spotChecks) =>
              onPatch((row) => ({ ...row, digest: { ...row.digest, spotChecks } }))
            }
          />
        </div>
      ) : null}
      <SettingsToggleRow
        label="Nudge stale PRs"
        hint={`One gentle reply in the review thread when a PR has had no new commits and no replies for a while. Mentions the author only with "Mention the PR author" on and their Slack ID mapped. No model call.`}
        on={nudge.enabled}
        testId={`slack-reviewer-nudge-on-${reviewer.id}`}
        onChange={(enabled) =>
          onPatch((row) => ({ ...row, staleNudge: { ...row.staleNudge, enabled } }))
        }
      />
      {nudge.enabled ? (
        <div className="grid-2">
          <BoundedNumber
            id="reviewer-nudge-after"
            label="After hours idle"
            value={nudge.afterHours}
            min={SLACK_STALE_NUDGE_LIMITS.afterHours[0]}
            max={SLACK_STALE_NUDGE_LIMITS.afterHours[1]}
            onCommit={(afterHours) =>
              onPatch((row) => ({ ...row, staleNudge: { ...row.staleNudge, afterHours } }))
            }
          />
          <BoundedNumber
            id="reviewer-nudge-max"
            label="Nudges per PR at most"
            value={nudge.maxPerPr}
            min={SLACK_STALE_NUDGE_LIMITS.maxPerPr[0]}
            max={SLACK_STALE_NUDGE_LIMITS.maxPerPr[1]}
            onCommit={(maxPerPr) =>
              onPatch((row) => ({ ...row, staleNudge: { ...row.staleNudge, maxPerPr } }))
            }
          />
        </div>
      ) : null}
      <SettingsToggleRow
        label="Weekly impact post"
        hint="One post in the channel a week with what the reviewer did in the last 7 days: reviews, findings by severity, how many were fixed, false positives, precision, 👍 / 👎, spend and the top catch. Only numbers Locus has are shown, and nothing is posted after a week with no review. No model call."
        on={impact.enabled}
        testId={`slack-reviewer-impact-on-${reviewer.id}`}
        onChange={(enabled) =>
          onPatch((row) => ({ ...row, impactReport: { ...row.impactReport, enabled } }))
        }
      />
      {impact.enabled ? (
        <div className="grid-2">
          <div className="field">
            <label>Day</label>
            <Select
              ariaLabel="Day"
              testId={`slack-reviewer-impact-day-${reviewer.id}`}
              value={String(impact.weekday)}
              options={WEEKDAY_OPTIONS}
              onChange={(day) =>
                onPatch((row) => ({
                  ...row,
                  impactReport: { ...row.impactReport, weekday: Number(day) },
                }))
              }
            />
          </div>
          <TimeField
            id="reviewer-impact-time"
            value={impact.time}
            onCommit={(time) =>
              onPatch((row) => ({ ...row, impactReport: { ...row.impactReport, time } }))
            }
          />
        </div>
      ) : null}
      {impact.enabled ? (
        <SettingsToggleRow
          label="Add trends"
          hint="A Trends block in the weekly post: the 3 finding categories with the most findings this week, the change from last week, and the repo and folder most of them came from, plus the category that dropped most. Counts by area, never by person: it points at where docs, tests or a REVIEW.md rule would help."
          on={impact.trends === true}
          testId={`slack-reviewer-impact-trends-${reviewer.id}`}
          onChange={(trends) =>
            onPatch((row) => ({ ...row, impactReport: { ...row.impactReport, trends } }))
          }
        />
      ) : null}
      <div className="slack-reviewer-actions">
        <BusyButton
          className="btn small"
          busy={sending}
          busyLabel="Posting…"
          disabledReason={cannotPost ? "Turn the reviewer on with a channel first" : undefined}
          disabled={cannotPost}
          data-testid={`slack-reviewer-digest-now-${reviewer.id}`}
          onClick={() => void sendNow()}
        >
          Send digest now
        </BusyButton>
        <BusyButton
          className="btn small"
          busy={sendingImpact}
          busyLabel="Posting…"
          disabledReason={cannotPost ? "Turn the reviewer on with a channel first" : undefined}
          disabled={cannotPost}
          data-testid={`slack-reviewer-impact-now-${reviewer.id}`}
          onClick={() => void sendImpactNow()}
        >
          Send impact post now
        </BusyButton>
      </div>
      {result ? (
        <p className="hint" data-testid="slack-reviewer-digest-result">
          {result}
        </p>
      ) : null}
      {impactResult ? (
        <p className="hint" data-testid="slack-reviewer-impact-result">
          {impactResult}
        </p>
      ) : null}
      {error ? <InlineError message={error} /> : null}
    </details>
  );
}

const HEALTH_LABEL: Record<SlackReviewerHealthStatus, string> = {
  ok: "OK",
  warn: "Check",
  fail: "Fix",
};

/** Reviews → Reviewers → Health: cheap setup checks with a fix for each problem. */
export function SlackReviewerHealth(props: {
  reviewer: SlackReviewer;
  onPersist: () => Promise<boolean>;
}) {
  const [report, setReport] = useState<SlackReviewerHealthReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setError(null);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings first");
      setReport(await api.slackReviewerHealth(props.reviewer.id));
    } catch (err) {
      setError(errorText(err, "Could not run the check"));
    } finally {
      setRunning(false);
    }
  }

  const problems = report?.checks.filter((row) => row.status !== "ok").length ?? 0;
  return (
    <div
      className="slack-reviewer-health"
      data-testid={`slack-reviewer-health-${props.reviewer.id}`}
    >
      <h4 className="slack-reviewer-section">Health</h4>
      <p className="hint">
        Checks Slack sign-in, channel access and scopes, Socket Mode, the Git account and repos, the
        model and spend caps. No model call.
      </p>
      <div className="slack-reviewer-actions">
        <BusyButton
          className="btn small"
          busy={running}
          busyLabel="Checking…"
          data-testid={`slack-reviewer-health-run-${props.reviewer.id}`}
          onClick={() => void run()}
        >
          Run check
        </BusyButton>
        {report ? (
          <span className={`slack-health-status ${report.status}`}>
            {problems ? `${problems} to look at` : "All good"}
          </span>
        ) : null}
      </div>
      {error ? <InlineError message={error} /> : null}
      {report ? (
        <ul className="slack-health-checks">
          {report.checks.map((row) => (
            <li key={row.id} className={row.status} data-testid={`slack-health-${row.id}`}>
              <span className={`slack-health-status ${row.status}`}>
                {HEALTH_LABEL[row.status]}
              </span>
              <div>
                <strong>{row.title}</strong>
                <span className="hint">{row.detail}</span>
                {row.fix ? <span className="hint">Fix: {row.fix}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
