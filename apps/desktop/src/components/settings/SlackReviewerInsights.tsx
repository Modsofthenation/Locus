/**
 * Reviews → Reviewers: what a reviewer is doing and how well it does it, at a glance. The live
 * status line, stat tiles, severity bar and spend gauge on each card, and the summary above the
 * cards when there are several reviewers. Everything here comes from data the tab already loads
 * (`GET /api/slack/reviewers/runs` and `GET /api/budgets`); nothing here edits settings.
 */
import {
  formatSlackPollInterval,
  SLACK_REVIEW_SEVERITIES,
  type DailyBudgetStatus,
  type SlackReviewActive,
  type SlackReviewerFeedback,
  type SlackReviewerPollStatus,
  type SlackReviewerStats,
  type SlackReviewerToday,
  type SlackReviewRun,
  type SlackReviewSeverity,
} from "@locus/shared";
import { SlackReviewTraceToggle } from "./SlackReviewTraceView";
import { Ago, OUTCOME_LABELS, OpenChatButton, PrLink } from "./SlackReviewRunRow";

/** Share of the daily cap at which the gauge turns amber. */
export const BUDGET_WARN_SHARE = 0.8;

/** A reviewer's failures count as a problem from this share of its reviews, with enough reviews. */
const FAILING_SHARE = 0.25;
const FAILING_MIN_REVIEWS = 4;

export type ReviewerMissing = "channel" | "model";

/** Everything the insights need about one reviewer. */
export interface ReviewerInsightData {
  stats?: SlackReviewerStats;
  feedback?: SlackReviewerFeedback;
  today?: SlackReviewerToday;
  /** This reviewer's queued and running reviews, oldest first. */
  active: SlackReviewActive[];
  /** This reviewer's newest finished run. */
  lastRun?: SlackReviewRun;
  poll?: SlackReviewerPollStatus;
}

export function percent(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

export function money(value: number): string {
  return `$${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

/** ok below 80% of the cap, warn from 80%, over at or past the cap. */
export function budgetLevel(spent: number, cap: number | undefined): "ok" | "warn" | "over" {
  if (!cap || cap <= 0) return "ok";
  const share = spent / cap;
  return share >= 1 ? "over" : share >= BUDGET_WARN_SHARE ? "warn" : "ok";
}

/** "Live events", "Polling every 20s", plus "quiet hours"; undefined when the reviewer is off. */
export function pollLabel(poll: SlackReviewerPollStatus | undefined): string | undefined {
  if (!poll) return undefined;
  const base = poll.events
    ? "Live events"
    : poll.channelMs !== undefined
      ? `Polling every ${formatSlackPollInterval(poll.channelMs)}`
      : poll.autoReviewMs !== undefined
        ? `Checking open PRs every ${formatSlackPollInterval(poll.autoReviewMs)}`
        : undefined;
  if (!base) return poll.offHours ? "Quiet hours" : undefined;
  return poll.offHours ? `${base} · quiet hours` : base;
}

/** The reviewer's failures are a problem: the last run failed, or a quarter of its reviews did. */
export function reviewerFailing(data: Pick<ReviewerInsightData, "stats" | "lastRun">): boolean {
  if (data.lastRun?.outcome === "failed") return true;
  const stats = data.stats;
  if (!stats) return false;
  const total = stats.reviews + stats.failed;
  return total >= FAILING_MIN_REVIEWS && stats.failed / total >= FAILING_SHARE;
}

export interface ReviewerAttention {
  reviewerId: string;
  name: string;
  kind: "setup" | "failing";
  label: string;
}

/** Reviewers that need someone to look: setup gaps first, then failing ones. */
export function reviewerAttention(
  rows: Array<{
    id: string;
    name: string;
    enabled: boolean;
    missing?: ReviewerMissing;
    data: Pick<ReviewerInsightData, "stats" | "lastRun">;
  }>,
): ReviewerAttention[] {
  const setup: ReviewerAttention[] = [];
  const failing: ReviewerAttention[] = [];
  for (const row of rows) {
    if (row.missing) {
      setup.push({
        reviewerId: row.id,
        name: row.name,
        kind: "setup",
        label: row.missing === "channel" ? "needs a channel" : "needs a model",
      });
    } else if (row.enabled && reviewerFailing(row.data)) {
      failing.push({
        reviewerId: row.id,
        name: row.name,
        kind: "failing",
        label: row.data.lastRun?.outcome === "failed" ? "last review failed" : "reviews failing",
      });
    }
  }
  return [...setup, ...failing];
}

/**
 * The line under a reviewer's name: what it is reviewing now, or its last result, and how it
 * listens for new PRs.
 */
export function ReviewerLiveStatus(props: {
  reviewerId: string;
  data: ReviewerInsightData;
  on: boolean;
  onOpenChat?: (channelId: string, threadTs: string) => void;
}) {
  const { data } = props;
  const running = data.active.find((row) => row.status === "running");
  const queued = data.active.filter((row) => row.status !== "running").length;
  const poll = props.on ? pollLabel(data.poll) : undefined;
  let body;
  if (running) {
    body = (
      <>
        <span className="slack-reviewer-outcome running">
          {running.kind === "answer" ? "Answering" : "Reviewing"}
        </span>
        <PrLink url={running.url} pr={running.pr} />
        <span className="meta">
          <Ago iso={running.since} prefix="started " />
          {queued ? ` · ${queued} queued` : ""}
        </span>
        <SlackReviewTraceToggle traceId={running.traceId} />
      </>
    );
  } else if (queued) {
    const next = data.active[0]!;
    body = (
      <>
        <span className="slack-reviewer-outcome">Queued</span>
        <PrLink url={next.url} pr={next.pr} />
        {queued > 1 ? <span className="meta">+{queued - 1} more</span> : null}
      </>
    );
  } else if (data.lastRun) {
    const run = data.lastRun;
    body = (
      <>
        <span className="meta">Last:</span>
        <span className={`slack-reviewer-outcome ${run.outcome}`}>
          {OUTCOME_LABELS[run.outcome]}
        </span>
        <PrLink url={run.url} pr={run.pr} />
        <span className="meta">
          {run.comments !== undefined
            ? `${run.comments} comment${run.comments === 1 ? "" : "s"} · `
            : ""}
          <Ago iso={run.at} />
        </span>
        <OpenChatButton
          channelId={run.channelId}
          threadTs={run.threadTs}
          onOpenChat={props.onOpenChat}
        />
      </>
    );
  } else {
    body = <span className="meta">No reviews yet</span>;
  }
  return (
    <div
      className="slack-reviewer-live"
      data-testid={`slack-reviewer-live-${props.reviewerId}`}
      aria-live="polite"
    >
      <div className="slack-reviewer-live-main">{body}</div>
      {poll ? (
        <span
          className={`slack-reviewer-listen${data.poll?.events ? " live" : ""}`}
          data-testid={`slack-reviewer-listen-${props.reviewerId}`}
        >
          {poll}
        </span>
      ) : null}
    </div>
  );
}

/** Reviews, precision, fixed, spend per week and votes over the stats window. */
export function ReviewerStatTiles(props: { reviewerId: string; data: ReviewerInsightData }) {
  const { stats, feedback } = props.data;
  if (!stats || !(stats.reviews || stats.failed || stats.answers || stats.postedTotal)) {
    return null;
  }
  const up = stats.votes.up || feedback?.up || 0;
  const down = stats.votes.down || feedback?.down || 0;
  const tiles: Array<{ key: string; label: string; value: string; sub?: string; tone?: string }> = [
    {
      key: "reviews",
      label: "Reviews",
      value: stats.reviews.toLocaleString("en-US"),
      sub: stats.failed ? `${stats.failed} failed` : `${stats.days} days`,
      tone: reviewerFailing(props.data) ? "bad" : undefined,
    },
    {
      key: "precision",
      label: "Precision",
      value: percent(stats.precisionAll),
      sub: stats.postedTotal
        ? `${stats.postedTotal} finding${stats.postedTotal === 1 ? "" : "s"}`
        : "no findings",
    },
    {
      key: "fixed",
      label: "Fixed",
      value: percent(stats.resolveRate),
      sub: stats.resolved ? `${stats.resolved} resolved` : undefined,
    },
  ];
  if (stats.usdPerWeek !== undefined) {
    tiles.push({
      key: "spend",
      label: "Spend",
      value: `~${money(stats.usdPerWeek)}`,
      sub: "per week",
    });
  }
  if (up || down) {
    tiles.push({ key: "votes", label: "Votes", value: `👍 ${up} · 👎 ${down}` });
  }
  return (
    <dl
      className="slack-reviewer-tiles"
      data-testid={`slack-reviewer-tiles-${props.reviewerId}`}
      title={`Last ${stats.days} days`}
    >
      {tiles.map((tile) => (
        <div
          key={tile.key}
          className={`slack-reviewer-tile${tile.tone ? ` ${tile.tone}` : ""}`}
          data-testid={`slack-reviewer-tile-${tile.key}`}
        >
          <dt>{tile.label}</dt>
          <dd>
            <strong>{tile.value}</strong>
            {tile.sub ? <span>{tile.sub}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const SEVERITY_LABELS: Record<SlackReviewSeverity, string> = {
  blocker: "blocker",
  major: "major",
  minor: "minor",
  nit: "nit",
};

/** Findings posted in the window, split by severity. */
export function ReviewerSeverityBar(props: { reviewerId: string; stats?: SlackReviewerStats }) {
  const stats = props.stats;
  if (!stats?.postedTotal) return null;
  const rows = SLACK_REVIEW_SEVERITIES.map(
    (severity) => [severity, stats.posted[severity] ?? 0] as const,
  ).filter(([, count]) => count > 0);
  const summary = rows.map(([severity, count]) => `${count} ${SEVERITY_LABELS[severity]}`);
  return (
    <div
      className="slack-reviewer-severity"
      data-testid={`slack-reviewer-severity-${props.reviewerId}`}
    >
      <div
        className="slack-reviewer-severity-bar"
        role="img"
        aria-label={`Findings posted: ${summary.join(", ")}`}
      >
        {rows.map(([severity, count]) => (
          <span
            key={severity}
            className={`sev-${severity}`}
            style={{ flexGrow: count }}
            title={`${count} ${SEVERITY_LABELS[severity]}`}
          />
        ))}
      </div>
      <span className="slack-reviewer-severity-legend">
        {rows.map(([severity, count]) => (
          <span key={severity} className="slack-reviewer-severity-key">
            <i className={`sev-${severity}`} aria-hidden="true" />
            {count} {SEVERITY_LABELS[severity]}
          </span>
        ))}
      </span>
    </div>
  );
}

/**
 * Today's spend: this reviewer's share of everything Locus spent, against the daily cap from
 * Settings → Budgets when there is one. Reviewer spend counts toward that cap.
 */
export function ReviewerBudgetGauge(props: {
  reviewerId: string;
  today?: SlackReviewerToday;
  budget?: DailyBudgetStatus | null;
}) {
  const mine = props.today?.usd;
  const cap = props.budget?.capUsd;
  const total = props.budget?.spentUsd;
  if (!cap) {
    if (mine === undefined || mine <= 0) return null;
    return (
      <p
        className="hint slack-reviewer-budget-line"
        data-testid={`slack-reviewer-budget-${props.reviewerId}`}
      >
        Today ~{money(mine)} · no daily cap
      </p>
    );
  }
  const spent = total ?? 0;
  const level = budgetLevel(spent, cap);
  const share = Math.min(1, spent / cap);
  const mineShare = mine ? Math.min(share, mine / cap) : 0;
  return (
    <div
      className={`slack-reviewer-budget ${level}`}
      data-testid={`slack-reviewer-budget-${props.reviewerId}`}
      data-level={level}
    >
      <div
        className="slack-reviewer-budget-track"
        role="meter"
        aria-label="Today's spend against the daily cap"
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={Math.min(spent, cap)}
        aria-valuetext={`${money(spent)} of ${money(cap)}`}
      >
        <span className="slack-reviewer-budget-all" style={{ width: `${share * 100}%` }} />
        <span className="slack-reviewer-budget-mine" style={{ width: `${mineShare * 100}%` }} />
      </div>
      <span className="slack-reviewer-budget-text">
        {mine ? <>This reviewer ~{money(mine)} · </> : null}
        Locus today {money(spent)} of {money(cap)}
        {level === "over" ? " · cap reached" : level === "warn" ? " · near the cap" : ""}
      </span>
    </div>
  );
}

/** The insights strip on a reviewer card: live status, stat tiles, severity bar, spend gauge. */
export function ReviewerInsights(props: {
  reviewerId: string;
  data: ReviewerInsightData;
  on: boolean;
  budget?: DailyBudgetStatus | null;
  onOpenChat?: (channelId: string, threadTs: string) => void;
}) {
  return (
    <div
      className="slack-reviewer-insights"
      data-testid={`slack-reviewer-insights-${props.reviewerId}`}
    >
      <ReviewerLiveStatus
        reviewerId={props.reviewerId}
        data={props.data}
        on={props.on}
        onOpenChat={props.onOpenChat}
      />
      <ReviewerStatTiles reviewerId={props.reviewerId} data={props.data} />
      <ReviewerSeverityBar reviewerId={props.reviewerId} stats={props.data.stats} />
      <ReviewerBudgetGauge
        reviewerId={props.reviewerId}
        today={props.data.today}
        budget={props.budget}
      />
    </div>
  );
}

/** Above the cards when there are several reviewers: totals and who needs attention. */
export function ReviewersSummary(props: {
  rows: Array<{
    id: string;
    name: string;
    on: boolean;
    enabled: boolean;
    missing?: ReviewerMissing;
    data: ReviewerInsightData;
  }>;
  budget?: DailyBudgetStatus | null;
  onFocus: (id: string) => void;
}) {
  const { rows } = props;
  const watching = rows.filter((row) => row.on).length;
  const reviews = rows.reduce((sum, row) => sum + (row.data.stats?.reviews ?? 0), 0);
  const failed = rows.reduce((sum, row) => sum + (row.data.stats?.failed ?? 0), 0);
  const perWeek = rows.reduce((sum, row) => sum + (row.data.stats?.usdPerWeek ?? 0), 0);
  const priced = rows.some((row) => row.data.stats?.usdPerWeek !== undefined);
  const today = rows.reduce((sum, row) => sum + (row.data.today?.usd ?? 0), 0);
  const running = rows.reduce((sum, row) => sum + row.data.active.length, 0);
  const attention = reviewerAttention(rows);
  const cap = props.budget?.capUsd;
  const level = cap ? budgetLevel(props.budget?.spentUsd ?? 0, cap) : "ok";
  return (
    <section
      className="slack-reviewers-summary"
      data-testid="slack-reviewers-summary"
      aria-label="All reviewers"
    >
      <dl className="slack-reviewer-tiles">
        <div className="slack-reviewer-tile">
          <dt>Watching</dt>
          <dd>
            <strong>
              {watching} of {rows.length}
            </strong>
            {running ? <span>{running} in progress</span> : <span>reviewers on</span>}
          </dd>
        </div>
        <div
          className={`slack-reviewer-tile${failed && failed / Math.max(1, reviews + failed) >= FAILING_SHARE ? " bad" : ""}`}
        >
          <dt>Reviews</dt>
          <dd>
            <strong>{reviews.toLocaleString("en-US")}</strong>
            <span>{failed ? `${failed} failed · 30 days` : "30 days"}</span>
          </dd>
        </div>
        {priced ? (
          <div className="slack-reviewer-tile">
            <dt>Spend</dt>
            <dd>
              <strong>~{money(perWeek)}</strong>
              <span>per week</span>
            </dd>
          </div>
        ) : null}
        {today > 0 || cap ? (
          <div
            className={`slack-reviewer-tile${level === "ok" ? "" : level === "warn" ? " warn" : " bad"}`}
          >
            <dt>Today</dt>
            <dd>
              <strong>~{money(today)}</strong>
              <span>
                {cap ? `${money(props.budget?.spentUsd ?? 0)} / ${money(cap)} cap` : "reviewers"}
              </span>
            </dd>
          </div>
        ) : null}
      </dl>
      {attention.length ? (
        <div className="slack-reviewers-attention" data-testid="slack-reviewers-attention">
          <span className="meta">Needs attention:</span>
          {attention.map((row) => (
            <button
              key={row.reviewerId}
              type="button"
              className={`slack-reviewer-attention-chip ${row.kind}`}
              onClick={() => props.onFocus(row.reviewerId)}
            >
              <strong>{row.name}</strong> {row.label}
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
