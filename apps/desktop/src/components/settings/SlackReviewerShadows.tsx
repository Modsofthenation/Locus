import { useCallback, useEffect, useState } from "react";
import {
  applySlackBenchmarkOverride,
  SLACK_REVIEWER_SHADOWS_MAX,
  SLACK_REVIEWER_SHADOW_USD_DEFAULT,
  type AiProvider,
  type SlackReviewer,
  type SlackReviewerShadow,
  type SlackShadowsResponse,
  type SlackShadowTally,
} from "@locus/shared";
import { api } from "@/lib/api";
import { InlineError } from "@/components/layout/Skeleton";
import { ModelPicker } from "./ModelPicker";
import { SettingsToggleRow } from "./SettingsBits";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

function percent(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

function usd(value: number | undefined): string {
  if (value === undefined) return "—";
  return `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`;
}

function nextShadowId(shadows: SlackReviewerShadow[]): string {
  for (let n = 1; ; n++) {
    const id = `shadow-${n}`;
    if (!shadows.some((row) => row.id === id)) return id;
  }
}

/** What a shadow changes, in a few words. */
function overrideLabel(shadow: SlackReviewerShadow): string {
  const parts: string[] = [];
  if (shadow.override.model) parts.push(shadow.override.model);
  if (shadow.override.prompt !== undefined) parts.push("edited prompt");
  return parts.join(" · ") || "same settings";
}

function TallyCells(props: { tally: SlackShadowTally }) {
  const { tally } = props;
  return (
    <>
      <td className="num">{tally.findings}</td>
      <td className="num">
        {tally.matchedHuman}/{tally.humanComments} ({percent(tally.recall)})
      </td>
      <td className="num">{tally.falsePositives}</td>
      <td className="num">{tally.fixed}</td>
      <td className="num">
        {tally.up} / {tally.down}
      </td>
      <td className="num">{usd(tally.usd)}</td>
    </>
  );
}

/**
 * Reviews → Reviewers → Shadow: up to two alternative settings (model, prompt) that re-review each
 * live-reviewed PR as a dry run, posting nothing, and how they compare with the live reviews over
 * 7 and 30 days. Promote applies a shadow's settings to the reviewer through the normal save.
 */
export function SlackReviewerShadows(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  onPatch: (patch: Patch) => void;
  onPersist: () => Promise<boolean>;
}) {
  const { reviewer, onPatch } = props;
  const id = reviewer.id;
  const testId = (part: string) => `slack-reviewer-shadow-${id}-${part}`;
  const [open, setOpen] = useState(reviewer.shadows.length > 0);
  const [summary, setSummary] = useState<SlackShadowsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSummary(await api.slackReviewerShadows(id));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load shadow results");
    }
  }, [id]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const patchShadow = (shadowId: string, change: Partial<SlackReviewerShadow>) =>
    onPatch((row) => ({
      ...row,
      shadows: row.shadows.map((item) => (item.id === shadowId ? { ...item, ...change } : item)),
    }));

  const add = () =>
    onPatch((row) => {
      const shadowId = nextShadowId(row.shadows);
      return {
        ...row,
        shadows: [
          ...row.shadows,
          {
            id: shadowId,
            name: `Shadow ${row.shadows.length + 1}`,
            override: {},
            sampleRate: 1,
            maxUsdPerDay: SLACK_REVIEWER_SHADOW_USD_DEFAULT,
          },
        ].slice(0, SLACK_REVIEWER_SHADOWS_MAX),
      };
    });

  const promote = (shadow: SlackReviewerShadow) =>
    onPatch((row) => ({
      ...applySlackBenchmarkOverride(row, shadow.override),
      shadows: row.shadows.filter((item) => item.id !== shadow.id),
    }));

  return (
    <details
      className="slack-reviewer-benchmark"
      open={open}
      data-testid={testId("section")}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>Shadow</summary>
      <p className="hint">
        After each live review, a shadow reviews the same PR at the same commit with other settings,
        as a dry run: nothing is posted. Shadow runs start only while the reviewer has nothing else
        to do, spend tokens, count against daily budget caps, and stop at their own daily limit.
        They are compared with the live reviews on people&apos;s later inline comments (within 5
        lines), false-positive dismissals, findings fixed, and 👍 / 👎.
      </p>
      {reviewer.shadows.map((shadow) => (
        <div key={shadow.id} className="slack-reviewer-shadow" data-testid={testId(shadow.id)}>
          <div className="slack-reviewer-test-row">
            <input
              value={shadow.name}
              aria-label="Shadow name"
              onChange={(e) => patchShadow(shadow.id, { name: e.target.value })}
            />
            <input
              type="number"
              className="slack-benchmark-count"
              min={0}
              max={100}
              value={Math.round(shadow.sampleRate * 100)}
              aria-label="Share of live reviews to shadow (%)"
              title="Share of live reviews to shadow (%)"
              onChange={(e) =>
                patchShadow(shadow.id, {
                  sampleRate: Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)),
                })
              }
            />
            <input
              type="number"
              className="slack-benchmark-count"
              min={0.05}
              step={0.05}
              value={shadow.maxUsdPerDay}
              aria-label="Daily limit ($)"
              title="Daily limit ($)"
              onChange={(e) =>
                patchShadow(shadow.id, { maxUsdPerDay: Number(e.target.value) || 0.05 })
              }
            />
            <button
              type="button"
              className="btn small"
              data-testid={testId(`promote-${shadow.id}`)}
              title="Use this shadow's settings for live reviews"
              onClick={() => promote(shadow)}
            >
              Promote
            </button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() =>
                onPatch((row) => ({
                  ...row,
                  shadows: row.shadows.filter((item) => item.id !== shadow.id),
                }))
              }
            >
              Remove
            </button>
          </div>
          <SettingsToggleRow
            label="Different model"
            on={shadow.override.providerId !== undefined}
            testId={testId(`model-${shadow.id}`)}
            onChange={(on) => {
              const { providerId: _p, model: _m, ...rest } = shadow.override;
              const start =
                props.providers.find((row) => row.id === reviewer.providerId) ?? props.providers[0];
              patchShadow(shadow.id, {
                override:
                  on && start ? { ...rest, providerId: start.id, model: start.defaultModel } : rest,
              });
            }}
          />
          {shadow.override.providerId !== undefined ? (
            <ModelPicker
              providers={props.providers}
              providerId={shadow.override.providerId}
              model={shadow.override.model ?? ""}
              showCosts={false}
              onChange={({ providerId, model }) =>
                patchShadow(shadow.id, { override: { ...shadow.override, providerId, model } })
              }
            />
          ) : null}
          <SettingsToggleRow
            label="Different prompt"
            on={shadow.override.prompt !== undefined}
            testId={testId(`prompt-on-${shadow.id}`)}
            onChange={(on) => {
              const { prompt: _p, ...rest } = shadow.override;
              patchShadow(shadow.id, {
                override: on ? { ...rest, prompt: reviewer.prompt } : rest,
              });
            }}
          />
          {shadow.override.prompt !== undefined ? (
            <div className="field">
              <label htmlFor={testId(`prompt-${shadow.id}`)}>Review prompt for this shadow</label>
              <textarea
                id={testId(`prompt-${shadow.id}`)}
                rows={5}
                value={shadow.override.prompt}
                onChange={(e) =>
                  patchShadow(shadow.id, {
                    override: { ...shadow.override, prompt: e.target.value },
                  })
                }
              />
            </div>
          ) : null}
        </div>
      ))}
      {reviewer.shadows.length < SLACK_REVIEWER_SHADOWS_MAX ? (
        <button type="button" className="btn small" data-testid={testId("add")} onClick={add}>
          Add shadow
        </button>
      ) : null}

      {summary?.windows.map((window) => (
        <table
          key={window.days}
          className="model-cost-table"
          data-testid={testId(`window-${window.days}`)}
        >
          <thead>
            <tr>
              <th>Last {window.days} days</th>
              <th className="num">Reviews</th>
              <th className="num">Findings</th>
              <th className="num">Matched comments</th>
              <th className="num">False positives</th>
              <th className="num">Fixed</th>
              <th className="num">👍 / 👎</th>
              <th className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Live (all)</td>
              <td className="num">{window.live.reviews}</td>
              <TallyCells tally={window.live} />
            </tr>
            {window.shadows.flatMap((row) => {
              const shadow = summary.shadows.find((item) => item.id === row.shadowId);
              const label = shadow ? `${row.name} (${overrideLabel(shadow)})` : row.name;
              return [
                <tr key={`${row.shadowId}-live`}>
                  <td className="hint">Live, same PRs</td>
                  <td className="num">{row.ran}</td>
                  <TallyCells tally={row.live} />
                </tr>,
                <tr key={`${row.shadowId}-shadow`}>
                  <td>
                    {label}
                    {row.skipped || row.failed ? (
                      <span className="hint">
                        {" "}
                        ({row.skipped} skipped, {row.failed} failed)
                      </span>
                    ) : null}
                  </td>
                  <td className="num">{row.ran}</td>
                  <TallyCells tally={row.shadow} />
                </tr>,
              ];
            })}
          </tbody>
        </table>
      ))}
      {summary?.pending.length ? (
        <p className="hint">
          Waiting: {summary.pending.map((row) => `${row.pr} (${row.shadowId})`).join(", ")}.
        </p>
      ) : null}
      {summary?.recent.length ? (
        <details>
          <summary>Recent PRs ({summary.recent.length})</summary>
          <ul>
            {summary.recent.map((row) => (
              <li key={row.id}>
                <a href={row.url} target="_blank" rel="noreferrer">
                  {row.label}
                </a>{" "}
                <span className="hint">
                  live {row.live.findings} findings
                  {Object.entries(row.shadows)
                    .map(
                      ([shadowId, side]) =>
                        ` · ${shadowId} ${side.status === "done" ? `${side.findings} findings` : `${side.status}${side.reason ? ` (${side.reason})` : ""}`}`,
                    )
                    .join("")}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="hint">
        Matched comments is people&apos;s inline comments after the review with a finding within 5
        lines: a recall proxy. Changes here save with the reviewer; results show after the next live
        reviews.
      </p>
      {error ? <InlineError message={error} onRetry={() => void load()} /> : null}
    </details>
  );
}
