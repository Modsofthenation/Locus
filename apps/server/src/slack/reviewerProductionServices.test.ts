import { describe, expect, it } from "vitest";
import {
  SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT,
  type IntegrationAccount,
  type SlackReviewer,
} from "@locus/shared";
import { productionStrict, readProductionContext } from "./reviewerProduction.js";
import {
  datadogAccount,
  readDatadogServices,
  readPagerDutyServices,
} from "./reviewerProductionServices.js";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const HOUR = 3_600_000;
const datadog = {
  id: "d",
  kind: "datadog",
  enabled: true,
  baseUrl: "https://api.datadoghq.eu",
  token: "api-key",
  sessionToken: "app-key",
} as IntegrationAccount;
const pagerduty = {
  id: "p",
  kind: "pagerduty",
  enabled: true,
  baseUrl: "https://api.pagerduty.com",
  token: "pd-token",
} as IntegrationAccount;
const pr = { owner: "acme", repo: "mono" };
const files = [
  { path: "services/billing/charge.ts", status: "modified", patch: "+a" },
  { path: "services/billing/new.ts", status: "added", patch: "+a" },
];
const settings = {
  ...SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT,
  datadogServices: { "acme/mono:services/billing/**": ["billing"] },
  datadogEnv: "prod",
  pagerdutyServices: { "acme/mono": ["PBILL"] },
};

type Call = { url: string; init?: RequestInit };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A fetch that answers each Datadog and PagerDuty endpoint; `override` replaces an answer. */
function fakeFetch(override: Partial<Record<string, () => Promise<Response>>> = {}) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const u = new URL(url);
    const key = u.pathname.includes("/api/v1/query")
      ? `query:${u.searchParams.get("query")!.split(":")[0]}:${u.searchParams.get("query")!.includes(".errors") ? "errors" : u.searchParams.get("query")!.includes(".hits") ? "hits" : "p95"}`
      : u.pathname.includes("logs/analytics")
        ? "logs"
        : u.pathname.includes("/api/v1/monitor")
          ? u.searchParams.has("monitor_tags")
            ? "monitor_tags"
            : "tags"
          : u.pathname.includes("/incidents")
            ? "incidents"
            : "unknown";
    const custom = override[key];
    if (custom) return custom();
    if (key.endsWith(":hits")) {
      return json({
        status: "ok",
        series: [
          {
            pointlist: [
              [NOW - HOUR, 1000],
              [NOW - 48 * HOUR, 7000],
            ],
          },
        ],
      });
    }
    if (key.endsWith(":errors")) {
      return json({
        status: "ok",
        series: [
          {
            pointlist: [
              [NOW - HOUR, 50],
              [NOW - 48 * HOUR, 7],
            ],
          },
        ],
      });
    }
    if (key.endsWith(":p95")) {
      return json({
        status: "ok",
        series: [
          {
            pointlist: [
              [NOW - HOUR, 0.9],
              [NOW - 48 * HOUR, 0.3],
            ],
          },
        ],
      });
    }
    if (key === "logs") {
      return json({
        data: { buckets: [{ by: { "@error.message": "Ledger timeout" }, computes: { c0: 40 } }] },
      });
    }
    if (key === "monitor_tags") {
      return json([{ id: 7, name: "Billing 5xx", overall_state: "Alert", priority: 1 }]);
    }
    if (key === "tags") {
      return json([
        { id: 7, name: "Billing 5xx", overall_state: "Alert", priority: 1 },
        { id: 8, name: "Billing latency", overall_state: "Warn" },
      ]);
    }
    if (key === "incidents") {
      return json({
        incidents: [
          {
            id: "Q1",
            incident_number: 42,
            title: "Billing down",
            status: "acknowledged",
            urgency: "high",
            created_at: "2026-12-06T09:00:00Z",
            service: { id: "PBILL", summary: "Billing" },
          },
        ],
      });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { fn, calls };
}

describe("readDatadogServices", () => {
  it("calls the site's endpoints with both keys and reads every part", async () => {
    const { fn, calls } = fakeFetch();
    const out = await readDatadogServices({
      settings,
      account: datadog,
      pr,
      paths: files.map((row) => row.path),
      fetchFn: fn,
      now: NOW,
    });
    expect(out.problems).toEqual([]);
    expect(calls).toHaveLength(6);
    for (const call of calls) {
      expect(call.url.startsWith("https://api.datadoghq.eu/api/")).toBe(true);
      const headers = call.init?.headers as Record<string, string>;
      expect(headers["DD-API-KEY"]).toBe("api-key");
      expect(headers["DD-APPLICATION-KEY"]).toBe("app-key");
    }
    const logs = calls.find((row) => row.url.includes("logs/analytics"))!;
    expect(logs.init?.method).toBe("POST");
    expect(JSON.parse(String(logs.init?.body)).filter.query).toBe(
      "service:billing status:error env:prod",
    );
    const queries = calls
      .filter((row) => row.url.includes("/api/v1/query"))
      .map((row) => new URL(row.url).searchParams.get("query"));
    expect(queries).toContain("sum:trace.http.request.errors{service:billing,env:prod}.as_count()");
    const [service] = out.services;
    expect(service!.files).toEqual(["services/billing/charge.ts", "services/billing/new.ts"]);
    expect(service!.errors!.recent.sum).toBe(50);
    expect(service!.logs).toEqual([{ message: "Ledger timeout", count: 40 }]);
    expect(service!.monitors!.map((row) => row.id)).toEqual([7, 8]);
  });

  it("builds the URL from a site name and a US site", async () => {
    const { fn, calls } = fakeFetch();
    await readDatadogServices({
      settings,
      account: { ...datadog, baseUrl: "https://app.us5.datadoghq.com" },
      pr,
      paths: ["services/billing/charge.ts"],
      fetchFn: fn,
      now: NOW,
    });
    expect(calls.every((row) => row.url.startsWith("https://api.us5.datadoghq.com/"))).toBe(true);
  });

  it("leaves out a part that fails and says why", async () => {
    const { fn } = fakeFetch({
      logs: async () => new Response('{"errors":["Forbidden"]}', { status: 403 }),
      monitor_tags: async () => {
        throw new Error("The operation was aborted due to timeout");
      },
    });
    const out = await readDatadogServices({
      settings,
      account: datadog,
      pr,
      paths: ["services/billing/charge.ts"],
      fetchFn: fn,
      now: NOW,
    });
    expect(out.services[0]!.logs).toBeUndefined();
    expect(out.services[0]!.monitors!.map((row) => row.id)).toEqual([7, 8]);
    expect(out.services[0]!.errors).toBeDefined();
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toMatch(
      /^Datadog (logs: HTTP 403|monitors: The operation was aborted)/,
    );
  });

  it("does nothing when no file maps to a service", async () => {
    const { fn, calls } = fakeFetch();
    const out = await readDatadogServices({
      settings,
      account: datadog,
      pr,
      paths: ["docs/x.md"],
      fetchFn: fn,
      now: NOW,
    });
    expect(out).toEqual({ services: [], problems: [] });
    expect(calls).toHaveLength(0);
  });

  it("needs both keys", () => {
    expect(datadogAccount([datadog])).toBe(datadog);
    expect(datadogAccount([{ ...datadog, sessionToken: undefined }])).toBeUndefined();
    expect(datadogAccount([{ ...datadog, enabled: false }])).toBeUndefined();
  });
});

describe("readPagerDutyServices", () => {
  it("makes one call with the token and groups incidents", async () => {
    const { fn, calls } = fakeFetch();
    const out = await readPagerDutyServices({
      settings,
      account: pagerduty,
      pr,
      paths: ["services/billing/charge.ts"],
      fetchFn: fn,
      now: NOW,
    });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://api.pagerduty.com/incidents");
    expect(url.searchParams.getAll("service_ids[]")).toEqual(["PBILL"]);
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Token token=pd-token");
    expect(headers.Accept).toBe("application/vnd.pagerduty+json;version=2");
    expect(out.services[0]).toMatchObject({ id: "PBILL", name: "Billing", open: 1 });
  });

  it("reports an HTTP error and a bad body", async () => {
    const unauthorized = fakeFetch({
      incidents: async () => json({ error: { message: "Unauthorized" } }, 401),
    });
    const a = await readPagerDutyServices({
      settings,
      account: pagerduty,
      pr,
      paths: ["a.ts"],
      fetchFn: unauthorized.fn,
      now: NOW,
    });
    expect(a.services).toEqual([]);
    expect(a.problems[0]).toMatch(/^PagerDuty: HTTP 401/);
    const odd = fakeFetch({ incidents: async () => json({ nope: true }) });
    const b = await readPagerDutyServices({
      settings,
      account: pagerduty,
      pr,
      paths: ["a.ts"],
      fetchFn: odd.fn,
      now: NOW,
    });
    expect(b.problems).toEqual(["PagerDuty: unexpected response"]);
  });
});

function reviewer(over: Partial<SlackReviewer["productionContext"]> = {}) {
  return { ignorePaths: [], productionContext: { ...settings, ...over } };
}

describe("readProductionContext with Datadog and PagerDuty", () => {
  it("adds the services to the section, the note and the usage line", async () => {
    const { fn } = fakeFetch();
    const read = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [datadog, pagerduty],
      fetchFn: fn,
      now: NOW,
    });
    expect(read.section).toContain("Production context for the changed files (Datadog, PagerDuty)");
    expect(read.section).toContain("ALERTING NOW: Billing 5xx (Alert, P1)");
    expect(read.section).toContain("Billing (PBILL) 1 incident in 14d, 1 OPEN NOW");
    expect(read.section).toContain("rate the risk higher");
    expect(read.note).toBe(
      "Production context: 1 Datadog service (2 alerting monitors), 1 PagerDuty incident (1 open)",
    );
    expect(read.usage).toBe("prod: 2 alerting monitors, 1 PagerDuty incident (1 open)");
    expect(read.alertFiles).toEqual(["services/billing/charge.ts", "services/billing/new.ts"]);
    expect(productionStrict({ productionContext: { ...settings, strictOnHot: true } }, read)).toBe(
      true,
    );
  });

  it("does nothing without a map, an account, or when switched off", async () => {
    const { fn, calls } = fakeFetch();
    const empty = await readProductionContext({
      reviewer: reviewer({ datadogServices: {}, pagerdutyServices: {} }),
      pr,
      files,
      integrations: [datadog, pagerduty],
      fetchFn: fn,
      now: NOW,
    });
    expect(empty.note).toBe("");
    const off = await readProductionContext({
      reviewer: reviewer({ datadog: false, pagerduty: false }),
      pr,
      files,
      integrations: [datadog, pagerduty],
      fetchFn: fn,
      now: NOW,
    });
    expect(off.note).toBe("");
    const none = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [],
      fetchFn: fn,
      now: NOW,
    });
    expect(none.note).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("gives up after the overall timeout", async () => {
    const hang = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    const read = await readProductionContext({
      reviewer: reviewer(),
      pr,
      files,
      integrations: [pagerduty],
      fetchFn: hang,
      now: NOW,
      timeoutMs: 30,
    });
    expect(read.note).toBe("Production context: gave up after 0s");
    expect(read.section).toBe("");
  });

  it("notes a failed source and keeps the other", async () => {
    const { fn } = fakeFetch({ incidents: async () => json({}, 500) });
    const read = await readProductionContext({
      reviewer: reviewer({ datadog: false }),
      pr,
      files,
      integrations: [datadog, pagerduty],
      fetchFn: fn,
      now: NOW,
    });
    expect(read.note).toBe(
      "Production context: 0 PagerDuty incidents; couldn't read PagerDuty: HTTP 500: {}",
    );
  });
});
