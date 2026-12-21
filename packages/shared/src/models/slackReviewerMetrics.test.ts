import { describe, expect, it } from "vitest";
import {
  emptySlackReviewerMetricCounters,
  formatSlackReviewerMetrics,
  observeSlackReviewRun,
} from "./slackReviewerMetrics.js";
import type { SlackReviewerStats } from "./slackReviewStats.js";

describe("observeSlackReviewRun", () => {
  it("counts outcomes, duration buckets, spend, tokens and findings", () => {
    const c = emptySlackReviewerMetricCounters();
    observeSlackReviewRun(
      c,
      {
        outcome: "commented",
        usd: 0.25,
        usage: { inputTokens: 1000, outputTokens: 200 },
        findings: [
          { path: "a", line: 1, severity: "major", body: "x" },
          { path: "a", line: 2, severity: "nit", body: "y" },
        ],
      } as never,
      45,
    );
    observeSlackReviewRun(c, { outcome: "failed" }, 4000);
    observeSlackReviewRun(c, { outcome: "answered" });
    expect(c.runs).toEqual({ commented: 1, failed: 1, answered: 1 });
    expect(c.durationBuckets).toEqual([0, 0, 1, 0, 0, 0, 0, 0, 1]);
    expect(c.durationCount).toBe(2);
    expect(c.usd).toBe(0.25);
    expect(c.findings).toEqual({ major: 1, nit: 1 });
  });
});

describe("formatSlackReviewerMetrics", () => {
  it("writes each family once with cumulative histogram buckets", () => {
    const c = emptySlackReviewerMetricCounters();
    observeSlackReviewRun(c, { outcome: "clean", usd: 0.1 }, 20);
    observeSlackReviewRun(c, { outcome: "clean" }, 90);
    const text = formatSlackReviewerMetrics([
      {
        id: "r1",
        name: 'Team "api"',
        enabled: true,
        counters: c,
        queued: 2,
        running: 1,
        webhooksLive: true,
        stats: {
          precisionAll: 0.8,
          precisionFloor: 0.5,
          unacknowledgedTotal: 3,
          usd: 4.5,
        } as SlackReviewerStats,
      },
      { id: "r2", enabled: false, queued: 0, running: 0 },
    ]);
    const lines = text.trim().split("\n");
    expect(lines.filter((l) => l.startsWith("# TYPE locus_reviewer_runs_total"))).toHaveLength(1);
    expect(lines).toContain('locus_reviewer_enabled{reviewer="r1",name="Team \\"api\\""} 1');
    expect(lines).toContain('locus_reviewer_enabled{reviewer="r2",name="r2"} 0');
    expect(lines).toContain('locus_reviewer_jobs{reviewer="r1",state="queued"} 2');
    expect(lines).toContain('locus_reviewer_runs_total{reviewer="r1",outcome="clean"} 2');
    expect(lines).toContain(
      'locus_reviewer_review_duration_seconds_bucket{reviewer="r1",le="10"} 0',
    );
    expect(lines).toContain(
      'locus_reviewer_review_duration_seconds_bucket{reviewer="r1",le="30"} 1',
    );
    expect(lines).toContain(
      'locus_reviewer_review_duration_seconds_bucket{reviewer="r1",le="120"} 2',
    );
    expect(lines).toContain(
      'locus_reviewer_review_duration_seconds_bucket{reviewer="r1",le="+Inf"} 2',
    );
    expect(lines).toContain('locus_reviewer_review_duration_seconds_sum{reviewer="r1"} 110');
    expect(lines).toContain('locus_reviewer_cost_usd_total{reviewer="r1"} 0.1');
    expect(lines).toContain('locus_reviewer_precision_30d{reviewer="r1",bound="floor"} 0.5');
    expect(lines).toContain('locus_reviewer_unacknowledged_findings_30d{reviewer="r1"} 3');
    expect(lines).toContain('locus_reviewer_webhooks_live{reviewer="r1"} 1');
    expect(lines).toContain('locus_reviewer_webhooks_live{reviewer="r2"} 0');
    expect(text.endsWith("\n")).toBe(true);
  });
});
