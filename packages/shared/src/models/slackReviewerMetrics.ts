/**
 * Slack PR reviewer metrics in the Prometheus text format, for `GET /api/metrics`. Two kinds:
 *
 * - Counters since the server started (`SlackReviewerMetricCounters`): runs by outcome, review
 *   duration, cost, tokens and posted findings. They reset on restart, which `rate()` handles.
 * - Gauges from the accuracy ledger over the last 30 days (precision range, unacknowledged
 *   findings, spend) and from the live queue (queued and running reviews).
 *
 * Pure helpers; the server observes runs and serves the text.
 */
import type { SlackReviewerStats } from "./slackReviewStats.js";
import type { SlackReviewOutcome, SlackReviewRun } from "./slackReviewRequests.js";
import type { SlackReviewSeverity } from "./slackReviewer.js";

/** Review duration histogram buckets, in seconds. */
export const SLACK_REVIEW_DURATION_BUCKETS = [10, 30, 60, 120, 300, 600, 1200, 1800] as const;

export interface SlackReviewerMetricCounters {
  runs: Partial<Record<SlackReviewOutcome, number>>;
  /** Per bucket in `SLACK_REVIEW_DURATION_BUCKETS` (not cumulative), plus +Inf at the end. */
  durationBuckets: number[];
  durationSum: number;
  durationCount: number;
  usd: number;
  inputTokens: number;
  outputTokens: number;
  findings: Partial<Record<SlackReviewSeverity, number>>;
}

export function emptySlackReviewerMetricCounters(): SlackReviewerMetricCounters {
  return {
    runs: {},
    durationBuckets: SLACK_REVIEW_DURATION_BUCKETS.map(() => 0).concat(0),
    durationSum: 0,
    durationCount: 0,
    usd: 0,
    inputTokens: 0,
    outputTokens: 0,
    findings: {},
  };
}

/**
 * Count one finished live run. `seconds` is how long a review took from the start of its run
 * (not its time in the queue); answers leave it out.
 */
export function observeSlackReviewRun(
  counters: SlackReviewerMetricCounters,
  run: Pick<SlackReviewRun, "outcome" | "usd" | "usage" | "findings">,
  seconds?: number,
): void {
  counters.runs[run.outcome] = (counters.runs[run.outcome] ?? 0) + 1;
  if (seconds !== undefined && Number.isFinite(seconds) && seconds >= 0) {
    const index = SLACK_REVIEW_DURATION_BUCKETS.findIndex((le) => seconds <= le);
    counters.durationBuckets[index < 0 ? SLACK_REVIEW_DURATION_BUCKETS.length : index]! += 1;
    counters.durationSum += seconds;
    counters.durationCount += 1;
  }
  if (run.usd) counters.usd += run.usd;
  if (run.usage) {
    counters.inputTokens += run.usage.inputTokens ?? 0;
    counters.outputTokens += run.usage.outputTokens ?? 0;
  }
  for (const finding of run.findings ?? []) {
    counters.findings[finding.severity] = (counters.findings[finding.severity] ?? 0) + 1;
  }
}

export interface SlackReviewerMetricsRow {
  id: string;
  name?: string;
  enabled: boolean;
  counters?: SlackReviewerMetricCounters;
  /** Jobs waiting for a slot, and running now. */
  queued: number;
  running: number;
  /** The ledger over its default window (30 days). */
  stats?: SlackReviewerStats;
  /** A signed forge webhook arrived in the last hour, so polling has slowed. */
  webhooksLive?: boolean;
}

/** Prometheus label value escaping: backslash, double quote and newline. */
function esc(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function labels(row: Record<string, string>): string {
  const parts = Object.entries(row).map(([k, v]) => `${k}="${esc(v)}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
}

function num(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
}

/** What the whole service reports, beside its reviewers. */
export interface SlackReviewerServiceMetrics {
  /** Saves of the reviewers' state file that failed since the server started. */
  stateSaveFailures: number;
}

/** The whole exposition: every family once, with HELP and TYPE, a sample per reviewer. */
export function formatSlackReviewerMetrics(
  rows: SlackReviewerMetricsRow[],
  service?: SlackReviewerServiceMetrics,
): string {
  const out: string[] = [];
  const family = (
    name: string,
    type: "counter" | "gauge" | "histogram",
    help: string,
    samples: string[],
  ) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
  };
  const who = (row: SlackReviewerMetricsRow) => ({ reviewer: row.id });
  const each = (fn: (row: SlackReviewerMetricsRow) => string[]) => rows.flatMap(fn);

  family(
    "locus_reviewer_enabled",
    "gauge",
    "1 when the Slack reviewer is turned on.",
    each((row) => [
      `locus_reviewer_enabled${labels({ ...who(row), name: row.name ?? row.id })} ${row.enabled ? 1 : 0}`,
    ]),
  );
  family(
    "locus_reviewer_jobs",
    "gauge",
    "Reviews and answers queued or running now.",
    each((row) => [
      `locus_reviewer_jobs${labels({ ...who(row), state: "queued" })} ${row.queued}`,
      `locus_reviewer_jobs${labels({ ...who(row), state: "running" })} ${row.running}`,
    ]),
  );
  family(
    "locus_reviewer_runs_total",
    "counter",
    "Finished runs since the server started, by outcome (dry runs and benchmarks left out).",
    each((row) =>
      Object.entries(row.counters?.runs ?? {}).map(
        ([outcome, n]) => `locus_reviewer_runs_total${labels({ ...who(row), outcome })} ${n}`,
      ),
    ),
  );
  family(
    "locus_reviewer_review_duration_seconds",
    "histogram",
    "How long a review ran, from its start to its result.",
    each((row) => {
      const c = row.counters;
      if (!c) return [];
      let total = 0;
      const buckets = SLACK_REVIEW_DURATION_BUCKETS.map((le, i) => {
        total += c.durationBuckets[i] ?? 0;
        return `locus_reviewer_review_duration_seconds_bucket${labels({ ...who(row), le: String(le) })} ${total}`;
      });
      return [
        ...buckets,
        `locus_reviewer_review_duration_seconds_bucket${labels({ ...who(row), le: "+Inf" })} ${c.durationCount}`,
        `locus_reviewer_review_duration_seconds_sum${labels(who(row))} ${num(c.durationSum)}`,
        `locus_reviewer_review_duration_seconds_count${labels(who(row))} ${c.durationCount}`,
      ];
    }),
  );
  family(
    "locus_reviewer_cost_usd_total",
    "counter",
    "Model spend since the server started, in US dollars.",
    each((row) =>
      row.counters
        ? [`locus_reviewer_cost_usd_total${labels(who(row))} ${num(row.counters.usd)}`]
        : [],
    ),
  );
  family(
    "locus_reviewer_tokens_total",
    "counter",
    "Model tokens since the server started.",
    each((row) =>
      row.counters
        ? [
            `locus_reviewer_tokens_total${labels({ ...who(row), kind: "input" })} ${row.counters.inputTokens}`,
            `locus_reviewer_tokens_total${labels({ ...who(row), kind: "output" })} ${row.counters.outputTokens}`,
          ]
        : [],
    ),
  );
  family(
    "locus_reviewer_findings_total",
    "counter",
    "Findings posted since the server started, by severity.",
    each((row) =>
      Object.entries(row.counters?.findings ?? {}).map(
        ([severity, n]) => `locus_reviewer_findings_total${labels({ ...who(row), severity })} ${n}`,
      ),
    ),
  );
  family(
    "locus_reviewer_precision_30d",
    "gauge",
    "Share of rated findings that held up over 30 days (upper), and counting unrated findings as wrong (floor).",
    each((row) => [
      ...(row.stats?.precisionAll !== undefined
        ? [
            `locus_reviewer_precision_30d${labels({ ...who(row), bound: "upper" })} ${num(row.stats.precisionAll)}`,
          ]
        : []),
      ...(row.stats?.precisionFloor !== undefined
        ? [
            `locus_reviewer_precision_30d${labels({ ...who(row), bound: "floor" })} ${num(row.stats.precisionFloor)}`,
          ]
        : []),
    ]),
  );
  family(
    "locus_reviewer_unacknowledged_findings_30d",
    "gauge",
    "Findings on PRs that merged or closed with no rating, dismissal or fix over 30 days.",
    each((row) =>
      row.stats
        ? [
            `locus_reviewer_unacknowledged_findings_30d${labels(who(row))} ${row.stats.unacknowledgedTotal ?? 0}`,
          ]
        : [],
    ),
  );
  family(
    "locus_reviewer_cost_usd_30d",
    "gauge",
    "Model spend over 30 days, from the ledger (survives restarts).",
    each((row) =>
      row.stats
        ? [`locus_reviewer_cost_usd_30d${labels(who(row))} ${num(row.stats.usd ?? 0)}`]
        : [],
    ),
  );
  family(
    "locus_reviewer_webhooks_live",
    "gauge",
    "1 when a signed forge webhook arrived in the last hour, so polling has slowed.",
    each((row) => [`locus_reviewer_webhooks_live${labels(who(row))} ${row.webhooksLive ? 1 : 0}`]),
  );
  if (service) {
    family(
      "locus_reviewer_state_save_failures_total",
      "counter",
      "Failed saves of the reviewers' state (reviewed commits, dismissals, queue) since the server started.",
      [`locus_reviewer_state_save_failures_total ${service.stateSaveFailures}`],
    );
  }
  return `${out.join("\n")}\n`;
}
