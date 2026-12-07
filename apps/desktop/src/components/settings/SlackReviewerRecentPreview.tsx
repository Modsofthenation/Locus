import { useCallback, useEffect, useState } from "react";
import {
  slackBenchmarkMatches,
  slackReviewPreviewHeadline,
  slackReviewPreviewRepos,
  summarizeSlackReviewPreview,
  SLACK_REVIEW_PREVIEW_DEFAULT_COUNT,
  SLACK_REVIEW_PREVIEW_MAX_COUNT,
  SLACK_REVIEW_PREVIEW_MAX_REPOS,
  type SlackReviewer,
  type SlackReviewPreview,
  type SlackReviewPreviewCase,
  type SlackReviewPreviewEstimate,
} from "@locus/shared";
import { api } from "@/lib/api";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { PrLink } from "./SlackReviewRunRow";

/** How often a preview in progress is polled. */
const POLL_MS = 2_000;

function usd(value: number): string {
  return `$${value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2)}`;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function busy(preview: SlackReviewPreview | null): boolean {
  return preview?.status === "reading" || preview?.status === "running";
}

/** "About $0.40 for 5 PRs (from its recent reviews), at most $0.25 per PR." */
export function previewCostText(estimate: SlackReviewPreviewEstimate, count: number): string {
  const cap = estimate.capUsd !== undefined ? `, at most ${usd(estimate.capUsd)} per PR` : "";
  if (estimate.perPrUsd === undefined) {
    return `Cost unknown for this model${cap}. Daily budget caps still apply.`;
  }
  const basis = estimate.basis === "history" ? "from its recent reviews" : "from the model's price";
  return `About ${usd(estimate.perPrUsd * count)} for ${count} PR${count === 1 ? "" : "s"} (${basis})${cap}.`;
}

function progressText(preview: SlackReviewPreview): string {
  const done = preview.cases.filter(
    (row) => row.status !== "queued" && row.status !== "running",
  ).length;
  if (preview.status === "reading") {
    return `Reading merged PRs… ${preview.cases.length} of ${preview.count} found`;
  }
  return `Reviewing… ${done} of ${preview.cases.length} PRs done`;
}

const STATUS_NOTE: Partial<Record<SlackReviewPreview["status"], string>> = {
  cancelled: "Cancelled.",
  stopped: "Stopped early.",
  failed: "Preview failed.",
};

function CaseRow(props: { row: SlackReviewPreviewCase; tolerance: number }) {
  const { row } = props;
  const findings = row.findings ?? [];
  return (
    <li data-testid={`slack-preview-case-${row.caseId}`}>
      <PrLink url={row.url} pr={row.pr} />
      {row.title ? ` ${row.title}` : ""}
      {row.status === "done" ? (
        findings.length ? (
          <ol>
            {findings.map((finding, index) => {
              const matched = row.expected.some((expected) =>
                slackBenchmarkMatches(expected, finding, props.tolerance),
              );
              return (
                <li key={`${finding.path}:${finding.line ?? ""}:${index}`}>
                  <strong>{finding.severity ?? "finding"}</strong>{" "}
                  <code>
                    {finding.path}
                    {finding.line ? `:${finding.line}` : ""}
                  </code>{" "}
                  {finding.body}
                  {matched ? (
                    <span className="hint"> · people later commented on or fixed this</span>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <span className="hint"> · nothing flagged</span>
        )
      ) : (
        <span className="hint">
          {" "}
          · {row.status}
          {row.reason ? `: ${row.reason}` : ""}
        </span>
      )}
    </li>
  );
}

/**
 * Setup → Preview on recent PRs: review the last few merged PRs of the reviewer's repos as dry
 * runs on its current settings, show what it would have flagged, then turn it on.
 */
export function SlackReviewerRecentPreview(props: {
  reviewer: SlackReviewer;
  /** A new reviewer that hasn't reviewed anything yet: shown first, as the next step. */
  prominent?: boolean;
  /** The reviewer is on and watching. */
  on: boolean;
  /** What is missing before it can run, if anything. */
  missing?: "channel" | "model";
  onPersist: () => Promise<boolean>;
  /** Turn the reviewer on (or go to the missing field). */
  onTurnOn: () => void;
}) {
  const { reviewer } = props;
  const id = reviewer.id;
  const suggested = slackReviewPreviewRepos(reviewer);
  const [picked, setPicked] = useState<string[]>(() =>
    suggested.slice(0, SLACK_REVIEW_PREVIEW_MAX_REPOS),
  );
  const [typed, setTyped] = useState("");
  const [count, setCount] = useState(SLACK_REVIEW_PREVIEW_DEFAULT_COUNT);
  const [maxUsd, setMaxUsd] = useState<string | null>(null);
  const [preview, setPreview] = useState<SlackReviewPreview | null>(null);
  const [estimate, setEstimate] = useState<SlackReviewPreviewEstimate | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const state = await api.slackReviewerPreview(id);
      setPreview(state.preview);
      setEstimate(state.estimate);
    } catch {
      // A reviewer not saved yet has no preview; the start button says why if it fails.
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const inProgress = busy(preview);
  useEffect(() => {
    if (!inProgress) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [inProgress, load]);

  const repos = [...new Set([...picked, ...(typed.trim() ? [typed.trim()] : [])])];
  const perPr = estimate?.perPrUsd;
  // Stop at about twice the estimate unless a limit was typed.
  const autoMax = perPr !== undefined ? Math.max(0.05, Math.ceil(perPr * count * 200) / 100) : null;
  const maxText = maxUsd ?? (autoMax !== null ? autoMax.toFixed(2) : "");

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings first");
      const cap = Number(maxText);
      const started = await api.slackReviewerPreviewStart(id, {
        repos,
        count,
        ...(maxText.trim() && cap > 0 ? { maxUsd: cap } : {}),
      });
      setPreview(started);
    } catch (err) {
      setError(errorText(err, "Could not start the preview"));
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    try {
      const next = await api.slackReviewerPreviewCancel(id);
      if (next) setPreview(next);
    } catch (err) {
      setError(errorText(err, "Could not cancel the preview"));
    }
  };

  const testId = (name: string) => `slack-preview-${name}-${id}`;
  const summary = preview ? summarizeSlackReviewPreview(preview) : null;
  const finished = preview && !inProgress;
  const skipped = preview?.skipped.filter((row) => row.url) ?? [];
  return (
    <section
      className={`slack-reviewer-recent${props.prominent ? " prominent" : ""}`}
      data-testid={testId("section")}
    >
      <h4 className="slack-reviewer-section">Preview on recent PRs</h4>
      <p className="hint">
        {props.prominent ? "Before turning it on, see " : "See "}
        what this reviewer would have said on your last merged PRs, with its current settings.
        Nothing is posted or counted in its stats.
      </p>
      {suggested.length ? (
        <div className="slack-reviewer-skill-chips" role="group" aria-label="Repos to preview">
          {suggested.map((repo) => {
            const on = picked.includes(repo);
            return (
              <button
                key={repo}
                type="button"
                className={`btn small ghost${on ? " on" : ""}`}
                aria-pressed={on}
                disabled={inProgress}
                onClick={() =>
                  setPicked((list) => (on ? list.filter((row) => row !== repo) : [...list, repo]))
                }
              >
                {repo}
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="slack-reviewer-test-row">
        <input
          value={typed}
          placeholder={suggested.length ? "Another repo, e.g. acme/api" : "acme/api"}
          spellCheck={false}
          aria-label="Repository"
          disabled={inProgress}
          data-testid={testId("repo")}
          onChange={(e) => setTyped(e.target.value)}
        />
        <input
          type="number"
          className="slack-benchmark-count"
          min={1}
          max={SLACK_REVIEW_PREVIEW_MAX_COUNT}
          value={count}
          aria-label="Merged PRs to review"
          title="Merged PRs to review"
          disabled={inProgress}
          onChange={(e) =>
            setCount(
              Math.min(SLACK_REVIEW_PREVIEW_MAX_COUNT, Math.max(1, Number(e.target.value) || 1)),
            )
          }
        />
        <input
          className="slack-benchmark-count"
          value={maxText}
          inputMode="decimal"
          placeholder="Stop at $"
          aria-label="Stop at $"
          title="Stop starting reviews once the preview has spent this much"
          disabled={inProgress}
          data-testid={testId("max")}
          onChange={(e) => setMaxUsd(e.target.value)}
        />
        {inProgress ? (
          <button
            type="button"
            className="btn small"
            data-testid={testId("cancel")}
            onClick={() => void cancel()}
          >
            Cancel
          </button>
        ) : (
          <BusyButton
            className="btn small"
            busy={starting}
            busyLabel="Starting…"
            disabled={!repos.length || repos.length > SLACK_REVIEW_PREVIEW_MAX_REPOS}
            data-testid={testId("start")}
            onClick={() => void start()}
          >
            Preview {count} PR{count === 1 ? "" : "s"}
          </BusyButton>
        )}
      </div>
      {estimate ? (
        <p className="hint" data-testid={testId("estimate")}>
          {previewCostText(estimate, count)}
        </p>
      ) : null}
      {repos.length > SLACK_REVIEW_PREVIEW_MAX_REPOS ? (
        <p className="hint warn-text">Pick at most {SLACK_REVIEW_PREVIEW_MAX_REPOS} repos.</p>
      ) : null}
      {error ? <InlineError message={error} /> : null}

      {preview && inProgress ? (
        <p className="hint" role="status" data-testid={testId("progress")}>
          {progressText(preview)}
        </p>
      ) : null}

      {preview && summary && (finished || summary.prs) ? (
        <div className="slack-reviewer-dry-findings" data-testid={testId("report")}>
          <p>
            <strong data-testid={testId("headline")}>{slackReviewPreviewHeadline(summary)}</strong>
            {summary.usd !== undefined ? ` Spent ${usd(summary.usd)}.` : ""}
            {finished && STATUS_NOTE[preview.status] ? ` ${STATUS_NOTE[preview.status]}` : ""}
            {finished && preview.reason ? ` ${preview.reason}` : ""}
          </p>
          {preview.cases.length ? (
            <ul className="slack-reviewer-recent-prs">
              {preview.cases.map((row) => (
                <CaseRow key={row.caseId} row={row} tolerance={preview.tolerance} />
              ))}
            </ul>
          ) : null}
          {skipped.length ? (
            <details className="slack-benchmark-cases">
              <summary>
                {skipped.length} PR{skipped.length === 1 ? "" : "s"} left out
              </summary>
              <ul>
                {skipped.map((row, index) => (
                  <li key={`${row.url}-${index}`}>
                    {row.url}: {row.reason}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      {finished && summary?.prs ? (
        props.on ? (
          <p className="hint" data-testid={testId("on")}>
            It&apos;s on and reviewing new PRs.
          </p>
        ) : (
          <div className="slack-reviewer-actions">
            <button
              type="button"
              className="btn small primary"
              data-testid={testId("turn-on")}
              onClick={props.onTurnOn}
            >
              Turn it on
            </button>
            {props.missing ? (
              <span className="hint">
                {props.missing === "channel" ? "Choose a channel first." : "Choose a model first."}
              </span>
            ) : null}
          </div>
        )
      ) : null}
    </section>
  );
}
