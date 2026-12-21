import { useEffect, useMemo, useState } from "react";
import type { AgentSession, AutomationRun } from "@locus/shared";
import { LANE_LABEL, isLive, type SwarmRun } from "@/lib/agentSwarm";
import type { SwarmAlert, SwarmBudget } from "@/lib/swarmAlerts";
import {
  LANE_ORDER,
  formatDuration,
  formatSpend,
  formatTokens,
  notePeak,
  readPeak,
  swarmPulse,
  swarmTotals,
} from "@/lib/swarmMetrics";
import { swarmTodayOutcomes, todaySummary } from "@/lib/swarmOutcomes";

const SPARK_W = 120;
const SPARK_H = 28;

/** Tool calls per bucket over the last five minutes, stacked by lane. */
function PulseSpark(props: { pulse: ReturnType<typeof swarmPulse> }) {
  const { buckets, bucketMs } = props.pulse;
  const max = Math.max(1, ...buckets.map((b) => b.total));
  const step = SPARK_W / buckets.length;
  const bar = Math.max(1, step - 2);
  return (
    <svg
      className="swarm-spark"
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      width="100%"
      height={SPARK_H}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Tool calls over the last ${Math.round((bucketMs * buckets.length) / 60_000)} minutes`}
    >
      <line
        className="swarm-spark-base"
        x1={0}
        x2={SPARK_W}
        y1={SPARK_H - 0.5}
        y2={SPARK_H - 0.5}
      />
      {buckets.map((bucket, index) => {
        const ago = Math.round((buckets.length - index) * (bucketMs / 1000));
        let y = SPARK_H;
        return (
          <g key={index} className="swarm-spark-col">
            {/* Hit target taller than the bars, so empty buckets still have a tooltip. */}
            <rect x={index * step} y={0} width={step} height={SPARK_H} fill="transparent">
              <title>
                {bucket.total
                  ? `${bucket.total} call${bucket.total === 1 ? "" : "s"} · ${LANE_ORDER.filter(
                      (l) => bucket.lanes[l],
                    )
                      .map((l) => `${bucket.lanes[l]} ${LANE_LABEL[l].toLowerCase()}`)
                      .join(", ")} · ${ago}s ago`
                  : `No calls · ${ago}s ago`}
              </title>
            </rect>
            {LANE_ORDER.map((lane) => {
              const n = bucket.lanes[lane];
              if (!n) return null;
              const h = Math.max(1, (n / max) * (SPARK_H - 2));
              y -= h;
              return (
                <rect
                  key={lane}
                  className={`swarm-spark-seg lane-${lane}`}
                  x={index * step + 1}
                  y={y}
                  width={bar}
                  height={Math.max(0.5, h - 1)}
                  rx={1}
                />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

function mixLabel(mix: Record<string, number>, total: number): string {
  return LANE_ORDER.filter((lane) => mix[lane])
    .map((lane) => `${LANE_LABEL[lane]} ${Math.round((mix[lane]! / total) * 100)}%`)
    .join(", ");
}

/** A small ring for the share of today's finished runs that showed evidence of success. */
function SuccessRing(props: { rate: number }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  const pct = Math.round(props.rate * 100);
  return (
    <svg className="swarm-ring" viewBox="0 0 24 24" width={24} height={24} aria-hidden="true">
      <title>{`${pct}% verified by passing tests`}</title>
      <circle className="swarm-ring-track" cx={12} cy={12} r={r} />
      <circle
        className="swarm-ring-fill"
        cx={12}
        cy={12}
        r={r}
        strokeDasharray={`${c * props.rate} ${c}`}
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

function Stat(props: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  tone?: "warn" | "danger" | "good";
  title?: string;
  children?: React.ReactNode;
  extra?: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={`swarm-stat${props.className ? ` ${props.className}` : ""}${props.tone ? ` is-${props.tone}` : ""}`}
      title={props.title}
      data-testid={props.testId}
    >
      <span className="swarm-stat-label">{props.label}</span>
      <span className="swarm-stat-value">
        {props.value}
        {props.children}
      </span>
      {props.sub ? <span className="swarm-stat-sub">{props.sub}</span> : null}
      {props.extra}
    </div>
  );
}

/**
 * The strip above the hive. Always the same six tiles, so it never reflows as runs come and go:
 * spend (and the hourly budget when one is set), tool calls and the kind of work, time owed to
 * waiting runs (and stalled ones), today's outcomes, the busiest moment, and the models in play.
 */
export function SwarmStats(props: {
  rows: SwarmRun[];
  sessions: AgentSession[];
  runs?: AutomationRun[];
  now: number;
  dormant: boolean;
  /** The swarm's burn against an hourly budget, when one is set. */
  budget?: SwarmBudget;
  /** Live runs that have gone quiet. */
  stalled?: number;
}) {
  const { rows, now } = props;
  const pulse = useMemo(() => swarmPulse(props.sessions, now), [props.sessions, now]);
  const totals = useMemo(() => swarmTotals(rows, now), [rows, now]);
  const today = useMemo(
    () => swarmTodayOutcomes(props.sessions, props.runs, now),
    [props.sessions, props.runs, now],
  );
  const inFlight = rows.filter((row) => isLive(row) || row.phase === "needs-you").length;
  const [peak, setPeak] = useState(() => readPeak(now));
  useEffect(() => setPeak(notePeak(inFlight, now)), [inFlight, now]);

  if (props.dormant && !today.ended && !today.pulls && !pulse.total && !peak) return null;

  const budget = props.budget;
  const burn =
    totals.burnUsdPerMin != null
      ? `${formatSpend(totals.burnUsdPerMin)}/min`
      : totals.burnTokensPerMin
        ? `${formatTokens(totals.burnTokensPerMin)} tok/min`
        : "Not burning";
  const summary = todaySummary(today);
  const stalled = props.stalled ?? 0;
  const lanes = LANE_ORDER.filter((lane) => pulse.mix[lane]);
  const lead = lanes.length
    ? lanes.reduce((a, b) => (pulse.mix[b]! > pulse.mix[a]! ? b : a), lanes[0]!)
    : undefined;
  return (
    <div className="swarm-stats" data-testid="swarm-stats" aria-label="Swarm numbers" role="group">
      <Stat
        label="Spend in flight"
        value={totals.usd != null ? formatSpend(totals.usd) : "—"}
        sub={
          budget
            ? `${formatSpend(budget.usdPerHour)}/h of ${formatSpend(budget.limit)}/h budget`
            : burn
        }
        tone={budget?.over ? "danger" : budget?.near ? "warn" : undefined}
        title={
          budget
            ? "LLM spend of the chats in the swarm, and the live runs' burn projected over an hour against your hourly budget"
            : "LLM spend of the chats in the swarm, and how fast the live ones are spending this turn"
        }
        testId="swarm-stat-spend"
        extra={
          budget ? (
            <span
              className="swarm-meter swarm-budget-meter"
              aria-hidden="true"
              data-testid="swarm-stat-budget"
            >
              <span
                style={{ width: `${Math.min(100, (budget.usdPerHour / budget.limit) * 100)}%` }}
              />
            </span>
          ) : null
        }
      />
      <Stat
        label="Tool calls"
        value={`${pulse.perMin < 10 ? pulse.perMin.toFixed(1) : Math.round(pulse.perMin)}/min`}
        sub={
          <>
            <PulseSpark pulse={pulse} />
            {`${pulse.total} in 5 min`}
            {lead ? (
              <span className="swarm-stat-mixline" title={mixLabel(pulse.mix, pulse.total)}>
                {` · mostly ${LANE_LABEL[lead].toLowerCase()}`}
              </span>
            ) : null}
          </>
        }
        testId="swarm-stat-pulse"
      />
      <Stat
        label="Waiting on you"
        value={totals.waiting ? formatDuration(totals.waitMs) : "Nobody"}
        sub={
          totals.waiting
            ? `${totals.waiting} run${totals.waiting === 1 ? "" : "s"} · longest ${formatDuration(totals.longestWaitMs)}`
            : "All clear"
        }
        tone={
          totals.longestWaitMs > 10 * 60_000
            ? "danger"
            : totals.waiting || stalled
              ? "warn"
              : undefined
        }
        testId="swarm-stat-wait"
        extra={
          stalled ? (
            <span
              className="swarm-stat-sub swarm-stat-stalled"
              data-testid="swarm-stat-stalled"
              title="Live runs with no message or tool call for a while"
            >
              {stalled} stalled
            </span>
          ) : null
        }
      />
      <Stat
        label="Today"
        value={summary.value}
        sub={summary.sub}
        tone={summary.tone === "good" ? "good" : summary.tone === "bad" ? "danger" : undefined}
        title="Chats and job runs that ended today. Verified means its tests passed (or the job succeeded); a run that changed nothing or ran no tests is not counted as a success."
        className="swarm-stat-today"
        testId="swarm-stat-today"
      >
        {today.verified ? <SuccessRing rate={today.verified / today.ended} /> : null}
      </Stat>
      <Stat
        label="Peak today"
        value={String(Math.max(peak, inFlight))}
        sub="in flight at once"
        testId="swarm-stat-peak"
      />
      <div className="swarm-stat swarm-stat-models" data-testid="swarm-stat-models">
        <span className="swarm-stat-label">Models</span>
        {totals.models.length ? (
          <ul>
            {totals.models.slice(0, 2).map((share) => (
              <li key={share.model} title={share.model}>
                <span className="swarm-model-name">{share.model}</span>
                <span className="swarm-model-n">
                  ×{share.runs}
                  {share.usd != null ? ` · ${formatSpend(share.usd)}` : ""}
                </span>
              </li>
            ))}
            {totals.models.length > 2 ? (
              <li
                className="swarm-model-more"
                title={totals.models
                  .slice(2)
                  .map((share) => share.model)
                  .join(", ")}
              >
                +{totals.models.length - 2} more
              </li>
            ) : null}
          </ul>
        ) : (
          <span className="swarm-stat-sub">None in flight</span>
        )}
      </div>
    </div>
  );
}

const CHECK_LABEL = {
  success: "checks passing",
  failure: "checks failing",
  pending: "checks running",
  neutral: "no required checks",
} as const;

/** One run's numbers, as small chips under its status line in the roster. */
export function SwarmRunChips(props: { row: SwarmRun; now: number; alerts?: SwarmAlert[] }) {
  const stats = props.row.stats;
  const chips: React.ReactNode[] = [];
  for (const alert of props.alerts ?? []) {
    chips.push(
      <span
        key={`alert-${alert.kind}`}
        className={`swarm-chip swarm-chip-alert is-${alert.level}`}
        data-testid={`swarm-alert-${alert.kind}`}
      >
        {alert.kind === "budget" ? "$ " : "⏸ "}
        {alert.text}
      </span>,
    );
  }
  if (!stats) return chips.length ? <span className="swarm-chips">{chips}</span> : null;
  const tokens = stats.tokens ?? stats.turnTokens;
  if (stats.usd != null || tokens) {
    const spend = stats.usd != null ? formatSpend(stats.usd) : `${formatTokens(tokens!)} tok`;
    const rate =
      isLive(props.row) && stats.burnUsdPerMin != null
        ? ` · ${formatSpend(stats.burnUsdPerMin)}/min`
        : isLive(props.row) && stats.burnTokensPerMin
          ? ` · ${formatTokens(stats.burnTokensPerMin)}/min`
          : "";
    chips.push(
      <span key="cost" className="swarm-chip" title="Spend for this chat · burn rate this turn">
        {spend}
        {rate}
      </span>,
    );
  }
  if (stats.context) {
    const pct = stats.context.pct;
    chips.push(
      <span
        key="ctx"
        className={`swarm-chip swarm-chip-ctx${pct >= 92 ? " is-danger" : pct >= 80 ? " is-warn" : ""}`}
        title={`Context ${formatTokens(stats.context.used)} of ${formatTokens(stats.context.window)} tokens${stats.compactedAt ? " · compacted this turn" : ""}`}
      >
        <span className="swarm-meter" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
        ctx {pct}%{stats.compactedAt ? " · compacted" : ""}
      </span>,
    );
  }
  if (stats.calls) {
    const { total, failed, avgMs } = stats.calls;
    chips.push(
      <span
        key="calls"
        className={`swarm-chip${failed && failed / total >= 0.25 ? " is-danger" : ""}`}
        title={avgMs != null ? `Average tool call ${formatDuration(avgMs)}` : undefined}
      >
        {total} call{total === 1 ? "" : "s"}
        {failed ? ` · ${failed} failed` : ""}
        {avgMs != null ? ` · ~${formatDuration(avgMs)}` : ""}
      </span>,
    );
  }
  if (stats.slow) {
    chips.push(
      <span key="slow" className="swarm-chip is-warn" title={stats.slow.label}>
        Slow call · open {formatDuration(stats.slow.ms)}
      </span>,
    );
  }
  if (stats.pull) {
    const checks = stats.pull.checks;
    chips.push(
      <span
        key="pr"
        className="swarm-chip swarm-chip-pr"
        title={`${stats.pull.title} · ${stats.pull.url}${checks ? ` · ${CHECK_LABEL[checks]}` : ""}`}
      >
        {checks ? <i className={`swarm-ci ci-${checks}`} aria-label={CHECK_LABEL[checks]} /> : null}
        PR #{stats.pull.number}
        {stats.pull.state && stats.pull.state !== "open" ? ` · ${stats.pull.state}` : ""}
      </span>,
    );
  }
  if (stats.files) {
    chips.push(
      <span
        key="files"
        className="swarm-chip"
        title={
          stats.files.editedPaths.length
            ? `Edited: ${stats.files.editedPaths.join(", ")}`
            : undefined
        }
      >
        {stats.files.read} read · {stats.files.edited} edited
      </span>,
    );
  }
  if (stats.collisions?.length) {
    const first = stats.collisions[0]!;
    chips.push(
      <span
        key="clash"
        className="swarm-chip is-danger"
        title={stats.collisions.map((c) => `${c.path} (also ${c.with})`).join("\n")}
      >
        ⚠{" "}
        {stats.collisions.length === 1
          ? first.path.split("/").pop()
          : `${stats.collisions.length} files`}{" "}
        also edited by {first.with.length > 28 ? `${first.with.slice(0, 27)}…` : first.with}
      </span>,
    );
  }
  if (stats.subagentTokens) {
    chips.push(
      <span
        key="subs"
        className="swarm-chip"
        title={
          stats.subagentTokens.top
            ? `Hungriest: ${stats.subagentTokens.top.task} (${formatTokens(stats.subagentTokens.top.tokens)} tokens)`
            : undefined
        }
      >
        subagents {formatTokens(stats.subagentTokens.total)} tok
      </span>,
    );
  }
  if (stats.processes) {
    chips.push(
      <span key="procs" className="swarm-chip" title="Background processes still running">
        {stats.processes} process{stats.processes === 1 ? "" : "es"}
      </span>,
    );
  }
  if (stats.waitReason) {
    chips.push(
      <span key="wait" className="swarm-chip is-warn">
        {stats.waitReason === "approval" ? "Approve a tool call" : "Answer a question"}
      </span>,
    );
  }
  if (!chips.length) return null;
  return <span className="swarm-chips">{chips}</span>;
}
