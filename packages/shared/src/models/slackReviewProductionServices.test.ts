import { describe, expect, it } from "vitest";
import {
  formatSlackDatadogService,
  formatSlackPagerDutyService,
  formatSlackProductionServicesNote,
  formatSlackServiceMapText,
  parseSlackDatadogLogs,
  parseSlackDatadogMonitors,
  parseSlackDatadogSeries,
  parseSlackPagerDutyIncidents,
  parseSlackServiceMapText,
  slackDatadogApiBase,
  slackDatadogErrorRate,
  slackDatadogLogsRequest,
  slackDatadogMetricQuery,
  slackDatadogMetricsUrl,
  slackDatadogMonitorsUrl,
  slackDatadogSite,
  slackPagerDutyIncidentsUrl,
  slackPagerDutyServices,
  slackProductionServicesFor,
  slackProductionTroubledServices,
} from "./slackReviewProductionServices.js";
import {
  buildSlackReviewProduction,
  formatSlackProductionNote,
  formatSlackProductionUsage,
} from "./slackReviewProduction.js";
import {
  parseSlackReviewProductionContext,
  SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT,
} from "./slackReviewerConfig.js";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const HOUR = 3_600_000;

describe("Datadog sites", () => {
  it("builds the API origin for every site and form", () => {
    expect(slackDatadogApiBase("")).toBe("https://api.datadoghq.com");
    expect(slackDatadogApiBase("datadoghq.com")).toBe("https://api.datadoghq.com");
    expect(slackDatadogApiBase("datadoghq.eu")).toBe("https://api.datadoghq.eu");
    expect(slackDatadogApiBase("eu")).toBe("https://api.datadoghq.eu");
    expect(slackDatadogApiBase("us3")).toBe("https://api.us3.datadoghq.com");
    expect(slackDatadogApiBase("us5.datadoghq.com")).toBe("https://api.us5.datadoghq.com");
    expect(slackDatadogApiBase("ap1")).toBe("https://api.ap1.datadoghq.com");
    expect(slackDatadogApiBase("ddog-gov.com")).toBe("https://api.ddog-gov.com");
    expect(slackDatadogApiBase("gov")).toBe("https://api.ddog-gov.com");
    expect(slackDatadogApiBase("https://app.datadoghq.eu/")).toBe("https://api.datadoghq.eu");
    expect(slackDatadogApiBase("https://api.us5.datadoghq.com")).toBe(
      "https://api.us5.datadoghq.com",
    );
  });

  it("keeps a proxy URL and refuses junk", () => {
    expect(slackDatadogSite("https://dd-proxy.internal/dd/")).toBeUndefined();
    expect(slackDatadogApiBase("https://dd-proxy.internal/dd/")).toBe(
      "https://dd-proxy.internal/dd",
    );
    expect(slackDatadogApiBase("not a url")).toBeUndefined();
    expect(slackDatadogApiBase("ftp://x.example")).toBeUndefined();
  });
});

describe("service maps", () => {
  const map = {
    "acme/mono:services/billing/**": ["billing-api"],
    "acme/mono:services/auth/**": ["auth", "auth-worker"],
    "acme/*": ["web"],
  };

  it("maps changed files to services, first rule per file, busiest first", () => {
    const out = slackProductionServicesFor(map, { owner: "Acme", repo: "mono" }, [
      "services/billing/charge.ts",
      "services/billing/refund.ts",
      "services/auth/login.ts",
      "README.md",
    ]);
    expect(out).toEqual([
      {
        service: "billing-api",
        files: ["services/billing/charge.ts", "services/billing/refund.ts"],
      },
      { service: "auth", files: ["services/auth/login.ts"] },
      { service: "auth-worker", files: ["services/auth/login.ts"] },
    ]);
    expect(
      slackProductionServicesFor(map, { owner: "acme", repo: "mono" }, ["README.md"], 3),
    ).toEqual([{ service: "web", files: ["README.md"] }]);
    expect(slackProductionServicesFor(map, { owner: "other", repo: "x" }, ["a.ts"])).toEqual([]);
    expect(
      slackProductionServicesFor(map, { owner: "acme", repo: "mono" }, ["services/auth/a.ts"], 1),
    ).toHaveLength(1);
  });

  it("round-trips the Settings text", () => {
    const text = "acme/api = api, api-worker\nacme/mono:services/** = mono\nbad line\nx =";
    const parsed = parseSlackServiceMapText(text);
    expect(parsed).toEqual({
      "acme/api": ["api", "api-worker"],
      "acme/mono:services/**": ["mono"],
    });
    expect(parseSlackServiceMapText(formatSlackServiceMapText(parsed))).toEqual(parsed);
  });

  it("parses the config keys with defaults", () => {
    const d = parseSlackReviewProductionContext(undefined);
    expect(d.datadog).toBe(true);
    expect(d.pagerduty).toBe(true);
    expect(d.datadogServices).toEqual({});
    expect(d.datadogQueries).toEqual(SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT.datadogQueries);
    const parsed = parseSlackReviewProductionContext({
      datadog: false,
      datadogServices: { "acme/api": "api, worker", "": ["x"] },
      datadogEnv: " prod ",
      datadogQueries: { p95: "p95:trace.express.request{$filter}", hits: "  " },
      pagerdutyServices: { "acme/*": ["PABC"] },
    });
    expect(parsed.datadog).toBe(false);
    expect(parsed.datadogServices).toEqual({ "acme/api": ["api", "worker"] });
    expect(parsed.datadogEnv).toBe("prod");
    expect(parsed.datadogQueries.p95).toBe("p95:trace.express.request{$filter}");
    expect(parsed.datadogQueries.hits).toBe(
      SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT.datadogQueries.hits,
    );
    expect(parsed.pagerdutyServices).toEqual({ "acme/*": ["PABC"] });
  });
});

describe("Datadog requests and responses", () => {
  const base = "https://api.datadoghq.eu";

  it("fills the metric query and builds the 8-day URL", () => {
    const q = slackDatadogMetricQuery(
      "sum:trace.http.request.errors{$filter}.as_count()",
      "billing",
      "prod",
    );
    expect(q).toBe("sum:trace.http.request.errors{service:billing,env:prod}.as_count()");
    expect(slackDatadogMetricQuery("avg:x{service:$service}", "b", "")).toBe("avg:x{service:b}");
    const url = new URL(slackDatadogMetricsUrl(base, q, NOW));
    expect(url.origin + url.pathname).toBe("https://api.datadoghq.eu/api/v1/query");
    expect(Number(url.searchParams.get("to"))).toBe(NOW / 1000);
    expect(Number(url.searchParams.get("from"))).toBe((NOW - 8 * 24 * HOUR) / 1000);
    expect(url.searchParams.get("query")).toBe(q);
  });

  it("splits a series at 24h and sums every series", () => {
    const series = parseSlackDatadogSeries(
      {
        status: "ok",
        series: [
          {
            pointlist: [
              [NOW - 2 * HOUR, 10],
              [NOW - 48 * HOUR, 70],
              [NOW - 3 * HOUR, null],
            ],
          },
          { pointlist: [[NOW - HOUR, 5]] },
        ],
      },
      NOW,
    );
    expect(series).toEqual({
      recent: { sum: 15, avg: 7.5, points: 2 },
      baseline: { sum: 70, avg: 70, points: 1 },
    });
    expect(parseSlackDatadogSeries({ status: "error", error: "bad" }, NOW)).toBeUndefined();
    expect(parseSlackDatadogSeries("nope", NOW)).toBeUndefined();
  });

  it("asks for error logs grouped by message and parses the buckets", () => {
    const req = slackDatadogLogsRequest(base, "billing", "prod");
    expect(req.url).toBe("https://api.datadoghq.eu/api/v2/logs/analytics/aggregate");
    expect(req.body.filter).toEqual({
      query: "service:billing status:error env:prod",
      from: "now-1d",
      to: "now",
      indexes: ["*"],
    });
    expect(
      parseSlackDatadogLogs({
        data: {
          buckets: [
            { by: { "@error.message": "Timeout" }, computes: { c0: 802 } },
            { by: { "@error.message": "Boom" }, computes: { c0: 12 } },
            { by: {}, computes: { c0: 4 } },
          ],
        },
      }),
    ).toEqual([
      { message: "Timeout", count: 802 },
      { message: "Boom", count: 12 },
    ]);
    expect(parseSlackDatadogLogs({ errors: ["Forbidden"] })).toBeUndefined();
  });

  it("asks for alerting monitors by tag and keeps Alert and Warn", () => {
    const url = new URL(slackDatadogMonitorsUrl(base, "billing", "monitor_tags"));
    expect(url.pathname).toBe("/api/v1/monitor");
    expect(url.searchParams.get("monitor_tags")).toBe("service:billing");
    expect(url.searchParams.get("group_states")).toBe("alert,warn");
    expect(new URL(slackDatadogMonitorsUrl(base, "billing", "tags")).searchParams.get("tags")).toBe(
      "service:billing",
    );
    expect(
      parseSlackDatadogMonitors([
        { id: 2, name: "Latency", overall_state: "Warn" },
        {
          id: 1,
          name: "5xx",
          overall_state: "Alert",
          priority: 1,
          state: { groups: { a: {}, b: {} } },
        },
        { id: 3, name: "OK one", overall_state: "OK" },
      ]),
    ).toEqual([
      { id: 1, name: "5xx", state: "Alert", priority: 1, groups: 2 },
      { id: 2, name: "Latency", state: "Warn" },
    ]);
    expect(parseSlackDatadogMonitors({ errors: [] })).toBeUndefined();
  });

  it("formats a service line", () => {
    const line = formatSlackDatadogService({
      service: "billing",
      files: ["services/billing/a.ts", "services/billing/b.ts", "services/billing/c.ts"],
      hits: { recent: { sum: 10_000, points: 24 }, baseline: { sum: 70_000, points: 168 } },
      errors: { recent: { sum: 240, points: 24 }, baseline: { sum: 210, points: 168 } },
      p95: {
        recent: { sum: 0, avg: 0.82, points: 24 },
        baseline: { sum: 0, avg: 0.31, points: 168 },
      },
      logs: [{ message: "Timeout calling ledger", count: 802 }],
      monitors: [{ id: 1, name: "Billing 5xx", state: "Alert", priority: 1 }],
    });
    expect(line).toBe(
      'billing: error rate 2.4% in 24h vs 0.30% over the 7d before (10,000 requests); p95 820ms vs 310ms; error logs in 24h: "Timeout calling ledger" ×802; ALERTING NOW: Billing 5xx (Alert, P1) — covers services/billing/a.ts, services/billing/b.ts +1 more',
    );
    expect(slackDatadogErrorRate({})).toEqual({});
    expect(formatSlackDatadogService({ service: "x", files: [], monitors: [] })).toBe(
      "x: no monitor alerting",
    );
  });
});

describe("PagerDuty", () => {
  it("builds the incidents URL", () => {
    const url = new URL(
      slackPagerDutyIncidentsUrl("https://api.eu.pagerduty.com/", ["PA", "PB"], 14, NOW),
    );
    expect(url.origin + url.pathname).toBe("https://api.eu.pagerduty.com/incidents");
    expect(url.searchParams.getAll("service_ids[]")).toEqual(["PA", "PB"]);
    expect(url.searchParams.get("since")).toBe("2026-11-22T12:00:00.000Z");
    expect(url.searchParams.get("until")).toBe("2026-12-06T12:00:00.000Z");
    expect(url.searchParams.getAll("statuses[]")).toEqual([
      "triggered",
      "acknowledged",
      "resolved",
    ]);
  });

  it("parses, groups and formats incidents, open first", () => {
    const incidents = parseSlackPagerDutyIncidents({
      incidents: [
        {
          id: "Q1",
          incident_number: 1201,
          title: "Old outage",
          status: "resolved",
          urgency: "low",
          created_at: "2026-12-01T12:00:00Z",
          service: { id: "PA", summary: "Billing" },
        },
        {
          id: "Q2",
          incident_number: 1234,
          title: "Billing 5xx spike",
          status: "triggered",
          urgency: "high",
          created_at: "2026-12-06T10:00:00Z",
          service: { id: "PA", summary: "Billing" },
        },
        { id: "Q3", title: "no service" },
      ],
    })!;
    expect(incidents).toHaveLength(2);
    expect(parseSlackPagerDutyIncidents({ error: { message: "x" } })).toBeUndefined();
    const [billing, other] = slackPagerDutyServices(
      [
        { service: "PA", files: ["services/billing/a.ts"] },
        { service: "PB", files: ["x.ts"] },
      ],
      incidents,
    );
    expect(billing!.open).toBe(1);
    expect(billing!.incidents.map((row) => row.id)).toEqual(["Q2", "Q1"]);
    expect(other).toEqual({ id: "PB", files: ["x.ts"], incidents: [], open: 0 });
    expect(formatSlackPagerDutyService(billing!, { lookbackDays: 14, now: NOW, max: 1 })).toBe(
      "Billing (PA) 2 incidents in 14d, 1 OPEN NOW — #1234 (triggered, high urgency, 2h ago) Billing 5xx spike; +1 more — covers services/billing/a.ts",
    );
    expect(slackProductionTroubledServices({ datadog: [], pagerduty: [billing!, other!] })).toEqual(
      [{ service: "Billing", why: "1 open PagerDuty incident", files: ["services/billing/a.ts"] }],
    );
    expect(formatSlackProductionServicesNote({ pagerduty: [billing!, other!] })).toEqual([
      "2 PagerDuty incidents (1 open)",
    ]);
  });
});

describe("the section, the note and the usage line", () => {
  const datadog = [
    {
      service: "billing",
      files: ["services/billing/a.ts"],
      monitors: [{ id: 1, name: "Billing 5xx", state: "Alert" }],
    },
  ];

  it("puts services first and says an alert raises the risk", () => {
    const out = buildSlackReviewProduction({
      issues: [],
      incidents: [],
      hotFiles: [],
      lookbackDays: 14,
      now: NOW,
      datadog,
      pagerduty: [],
    });
    expect(out).toContain("Production context for the changed files (Datadog)");
    expect(out).toContain("rate the risk higher");
    expect(out).toContain("In trouble now: billing (1 monitor alerting).");
    expect(out).toContain("Datadog services this change touches");
    expect(out).toContain(
      "- billing: ALERTING NOW: Billing 5xx (Alert) — covers services/billing/a.ts",
    );
    expect(out).toMatch(/<untrusted-data kind="tool-output" source="production-context"/);
  });

  it("extends the trace note and the usage line", () => {
    expect(
      formatSlackProductionNote({
        issues: 1,
        hotFiles: 0,
        extra: formatSlackProductionServicesNote({ datadog, pagerduty: [] }),
      }),
    ).toBe(
      "Production context: 1 Sentry issue, 1 Datadog service (1 alerting monitor), 0 PagerDuty incidents",
    );
    expect(
      formatSlackProductionUsage({ issues: 0, incidents: 0, alerting: 1, pages: 2, openPages: 1 }),
    ).toBe("prod: 1 alerting monitor, 2 PagerDuty incidents (1 open)");
  });
});
