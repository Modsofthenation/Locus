/**
 * Production context from service-level sources (`productionContext.datadog`, `.pagerduty`): which
 * Datadog services and PagerDuty services a PR touches (from a glob map), the requests to make for
 * them, parsing what comes back, and the lines the "Production context" section shows. Pure: the
 * server makes the calls (`apps/server/src/slack/reviewerProductionServices.ts`).
 */
import { reviewGlobToRegExp, reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { reviewPlural } from "./slackReviewFormat.js";
import type { SlackReviewProductionContext } from "./slackReviewerConfig.js";

/** Datadog or PagerDuty services looked up per review, per source. */
export const SLACK_REVIEW_PRODUCTION_SERVICES_MAX = 3;
/** Error-log patterns kept per Datadog service. */
export const SLACK_DATADOG_LOG_PATTERNS = 3;
/** Alerting monitors kept per Datadog service. */
export const SLACK_DATADOG_MONITORS_MAX = 3;
/** Incidents asked for from PagerDuty (one page). */
export const SLACK_PAGERDUTY_PAGE_SIZE = 100;
/** The log facet error patterns are grouped by. */
export const SLACK_DATADOG_LOG_FACET = "@error.message";

/** Datadog sites, as Settings offers them. */
export const SLACK_DATADOG_SITES = [
  { site: "datadoghq.com", label: "US1 (datadoghq.com)" },
  { site: "us3.datadoghq.com", label: "US3 (us3.datadoghq.com)" },
  { site: "us5.datadoghq.com", label: "US5 (us5.datadoghq.com)" },
  { site: "datadoghq.eu", label: "EU1 (datadoghq.eu)" },
  { site: "ap1.datadoghq.com", label: "AP1 (ap1.datadoghq.com)" },
  { site: "ap2.datadoghq.com", label: "AP2 (ap2.datadoghq.com)" },
  { site: "ddog-gov.com", label: "US1-FED (ddog-gov.com)" },
] as const;

const DATADOG_HOST = /(?:^|\.)(?:datadoghq\.com|datadoghq\.eu|ddog-gov\.com)$/i;

/**
 * The Datadog site for what Settings holds: a site (`datadoghq.eu`), a short name (`us3`, `eu`,
 * `ap1`, `gov`) or a URL on the site (`https://app.datadoghq.eu`, `https://api.us5.datadoghq.com`).
 * Undefined when it isn't a Datadog host (a proxy URL is used as is, see `slackDatadogApiBase`).
 */
export function slackDatadogSite(value: string): string | undefined {
  const raw = value.trim().toLowerCase();
  if (!raw) return "datadoghq.com";
  const short: Record<string, string> = {
    us: "datadoghq.com",
    us1: "datadoghq.com",
    us3: "us3.datadoghq.com",
    us5: "us5.datadoghq.com",
    eu: "datadoghq.eu",
    eu1: "datadoghq.eu",
    ap1: "ap1.datadoghq.com",
    ap2: "ap2.datadoghq.com",
    gov: "ddog-gov.com",
    "us1-fed": "ddog-gov.com",
    "ddog-gov": "ddog-gov.com",
  };
  if (short[raw]) return short[raw];
  let host = raw;
  if (/^[a-z]+:\/\//.test(raw)) {
    try {
      host = new URL(raw).hostname;
    } catch {
      return undefined;
    }
  }
  host = host.replace(/\/.*$/, "");
  if (!DATADOG_HOST.test(host)) return undefined;
  // api.us5.datadoghq.com, app.datadoghq.eu, us5.datadoghq.com → the site.
  return host.replace(/^(?:api|app|http-intake\.logs)\./, "");
}

/**
 * The API origin for a Datadog account: `https://api.<site>` for a Datadog site (any of the forms
 * `slackDatadogSite` takes), else the URL itself without a trailing slash (a proxy in front of the
 * API). Undefined when it is neither.
 */
export function slackDatadogApiBase(value: string): string | undefined {
  const site = slackDatadogSite(value);
  if (site) return `https://api.${site}`;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** A service map as Settings edits it: `owner/repo[:path/glob] = service, service`, one per line. */
export function formatSlackServiceMapText(map: Record<string, string[]>): string {
  return Object.entries(map)
    .map(([pattern, names]) => `${pattern} = ${names.join(", ")}`)
    .join("\n");
}

/** The inverse of `formatSlackServiceMapText`; lines without `=` or a service are dropped. */
export function parseSlackServiceMapText(value: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const line of value.split("\n")) {
    const at = line.indexOf("=");
    if (at < 0) continue;
    const pattern = line.slice(0, at).trim();
    const names = line
      .slice(at + 1)
      .split(/[,\s]+/)
      .map((row) => row.trim())
      .filter(Boolean);
    if (pattern && names.length) out[pattern] = [...new Set([...(out[pattern] ?? []), ...names])];
  }
  return out;
}

/** A service the PR touches and the changed files that mapped to it. */
export interface SlackProductionServiceHit {
  service: string;
  files: string[];
}

/**
 * The services a PR touches from a service map: each key is an `owner/repo` pattern (`*` allowed,
 * any case), optionally followed by `:` and a path glob (`acme/mono:services/billing/**`). Each
 * changed file takes the services of the first key that matches it. Services with the most files
 * first, at most `max`.
 */
export function slackProductionServicesFor(
  map: Record<string, string[]>,
  repo: { owner: string; repo: string },
  paths: readonly string[],
  max = SLACK_REVIEW_PRODUCTION_SERVICES_MAX,
): SlackProductionServiceHit[] {
  const full = `${repo.owner}/${repo.repo}`.toLowerCase();
  const rules = Object.entries(map).flatMap(([key, names]) => {
    const at = key.indexOf(":");
    const repoGlob = (at < 0 ? key : key.slice(0, at)).trim().toLowerCase().replace(/\*\*/g, "*");
    const pathGlob = at < 0 ? "" : key.slice(at + 1).trim();
    if (!repoGlob || !reviewGlobToRegExp(repoGlob).test(full)) return [];
    return [{ pathGlob, names }];
  });
  if (!rules.length) return [];
  const byService = new Map<string, SlackProductionServiceHit>();
  for (const path of paths) {
    const rule = rules.find((row) => !row.pathGlob || reviewPathMatchesGlob(path, row.pathGlob));
    if (!rule) continue;
    for (const name of rule.names) {
      const hit = byService.get(name) ?? { service: name, files: [] };
      if (!hit.files.includes(path)) hit.files.push(path);
      byService.set(name, hit);
    }
  }
  return [...byService.values()]
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.files.length - a.row.files.length || a.index - b.index)
    .slice(0, Math.max(0, max))
    .map(({ row }) => row);
}

// ---------------------------------------------------------------------------------------------
// Datadog

/** `service:<name>` plus `env:<env>` when one is set. */
export function slackDatadogFilter(service: string, env: string): string {
  const clean = (value: string) => value.replace(/[\s,{}()"]/g, "");
  return [`service:${clean(service)}`, env.trim() ? `env:${clean(env.trim())}` : ""]
    .filter(Boolean)
    .join(",");
}

/** A metric query from its template: `$filter`, `$service` and `$env` filled in. */
export function slackDatadogMetricQuery(template: string, service: string, env: string): string {
  return template
    .replace(/\$filter\b/g, slackDatadogFilter(service, env))
    .replace(/\$service\b/g, service)
    .replace(/\$env\b/g, env.trim());
}

/** Seconds since the epoch. */
function epoch(ms: number): number {
  return Math.floor(ms / 1000);
}

/** The last day, compared with the 7 days before it: the metrics read 8 days. */
const DAY_MS = 86_400_000;
const BASELINE_DAYS = 7;

/** `GET /api/v1/query` over the last 8 days (the last day and the 7 before it). */
export function slackDatadogMetricsUrl(base: string, query: string, now: number): string {
  const url = new URL(`${base}/api/v1/query`);
  url.searchParams.set("from", String(epoch(now - (BASELINE_DAYS + 1) * DAY_MS)));
  url.searchParams.set("to", String(epoch(now)));
  url.searchParams.set("query", query);
  return url.toString();
}

/** A metric over the last day and the 7 days before it. */
export interface SlackDatadogWindow {
  /** Sum of the points (counts). */
  sum: number;
  /** Mean of the points (latency). */
  avg?: number;
  points: number;
}

export interface SlackDatadogSeries {
  recent: SlackDatadogWindow;
  baseline: SlackDatadogWindow;
}

function windowOf(values: number[]): SlackDatadogWindow {
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    sum,
    ...(values.length ? { avg: sum / values.length } : {}),
    points: values.length,
  };
}

/**
 * `/api/v1/query` output split at `now - 24h`: the last day, and the days before it. Every series
 * returned is added up (a query can return one per group). Undefined when it isn't that JSON or
 * says it failed.
 */
export function parseSlackDatadogSeries(
  body: unknown,
  now: number,
): SlackDatadogSeries | undefined {
  const value = rec(body);
  if (text(value.status) === "error" || !Array.isArray(value.series)) return undefined;
  const cut = now - DAY_MS;
  const recent: number[] = [];
  const baseline: number[] = [];
  for (const series of value.series) {
    const points = rec(series).pointlist;
    if (!Array.isArray(points)) continue;
    for (const point of points) {
      if (!Array.isArray(point)) continue;
      const [at, v] = point as [unknown, unknown];
      if (typeof at !== "number" || typeof v !== "number" || !Number.isFinite(v)) continue;
      (at >= cut ? recent : baseline).push(v);
    }
  }
  return { recent: windowOf(recent), baseline: windowOf(baseline) };
}

/** `POST /api/v2/logs/analytics/aggregate`: error logs of the service in the last day by message. */
export function slackDatadogLogsRequest(
  base: string,
  service: string,
  env: string,
): { url: string; body: Record<string, unknown> } {
  const query = [`service:${service}`, "status:error", env.trim() ? `env:${env.trim()}` : ""]
    .filter(Boolean)
    .join(" ");
  return {
    url: `${base}/api/v2/logs/analytics/aggregate`,
    body: {
      filter: { query, from: "now-1d", to: "now", indexes: ["*"] },
      compute: [{ aggregation: "count", type: "total" }],
      group_by: [
        {
          facet: SLACK_DATADOG_LOG_FACET,
          limit: SLACK_DATADOG_LOG_PATTERNS,
          sort: { aggregation: "count", order: "desc", type: "measure" },
        },
      ],
    },
  };
}

export interface SlackDatadogLogPattern {
  message: string;
  count: number;
}

/** Error-log patterns from the aggregate output, busiest first. Undefined when it isn't that JSON. */
export function parseSlackDatadogLogs(body: unknown): SlackDatadogLogPattern[] | undefined {
  const data = rec(rec(body).data);
  if (!Array.isArray(data.buckets)) return undefined;
  const out: SlackDatadogLogPattern[] = [];
  for (const bucket of data.buckets) {
    const row = rec(bucket);
    const by = rec(row.by);
    const message = text(by[SLACK_DATADOG_LOG_FACET]);
    const computes = rec(row.computes);
    const count = Number(computes.c0 ?? Object.values(computes)[0]);
    if (!message || !Number.isFinite(count) || count <= 0) continue;
    out.push({ message, count: Math.floor(count) });
  }
  return out.sort((a, b) => b.count - a.count).slice(0, SLACK_DATADOG_LOG_PATTERNS);
}

/**
 * `GET /api/v1/monitor` for the monitors tagged with the service: `monitor_tags` (the monitor's own
 * tags) or `tags` (its scope), with only alerting and warning groups.
 */
export function slackDatadogMonitorsUrl(
  base: string,
  service: string,
  by: "monitor_tags" | "tags",
): string {
  const url = new URL(`${base}/api/v1/monitor`);
  url.searchParams.set(by, `service:${service}`);
  url.searchParams.set("group_states", "alert,warn");
  url.searchParams.set("with_downtimes", "false");
  url.searchParams.set("page", "0");
  url.searchParams.set("page_size", "50");
  return url.toString();
}

export interface SlackDatadogMonitor {
  id: number;
  name: string;
  /** `Alert` or `Warn`. */
  state: string;
  priority?: number;
  /** Groups alerting or warning, when the monitor has groups. */
  groups?: number;
}

/** Monitors alerting or warning now, worst first (Alert before Warn, then priority). */
export function parseSlackDatadogMonitors(body: unknown): SlackDatadogMonitor[] | undefined {
  if (!Array.isArray(body)) return undefined;
  const out: SlackDatadogMonitor[] = [];
  for (const row of body) {
    const value = rec(row);
    const state = text(value.overall_state);
    if (state !== "Alert" && state !== "Warn") continue;
    const id = Number(value.id);
    const name = text(value.name);
    if (!Number.isFinite(id) || !name) continue;
    const priority = Number(value.priority);
    const groups = Object.keys(rec(rec(value.state).groups)).length;
    out.push({
      id,
      name,
      state,
      ...(Number.isFinite(priority) && priority > 0 ? { priority } : {}),
      ...(groups ? { groups } : {}),
    });
  }
  return out.sort(
    (a, b) =>
      (a.state === "Alert" ? 0 : 1) - (b.state === "Alert" ? 0 : 1) ||
      (a.priority ?? 9) - (b.priority ?? 9) ||
      a.id - b.id,
  );
}

/** What Datadog says about one service. A part that couldn't be read is left out. */
export interface SlackProductionDatadogService {
  service: string;
  files: string[];
  hits?: SlackDatadogSeries;
  errors?: SlackDatadogSeries;
  p95?: SlackDatadogSeries;
  logs?: SlackDatadogLogPattern[];
  monitors?: SlackDatadogMonitor[];
}

/** Error rate (0–1) over the last day and the baseline, when there were requests. */
export function slackDatadogErrorRate(
  row: Pick<SlackProductionDatadogService, "hits" | "errors">,
): { recent?: number; baseline?: number } {
  const rate = (errors?: number, hits?: number) =>
    errors !== undefined && hits ? errors / hits : undefined;
  const recent = rate(row.errors?.recent.sum, row.hits?.recent.sum);
  const baseline = rate(row.errors?.baseline.sum, row.hits?.baseline.sum);
  return {
    ...(recent !== undefined ? { recent } : {}),
    ...(baseline !== undefined ? { baseline } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// PagerDuty

/** `GET /incidents` for the services, created in the last `lookbackDays`, newest first. */
export function slackPagerDutyIncidentsUrl(
  base: string,
  serviceIds: readonly string[],
  lookbackDays: number,
  now: number,
): string {
  const url = new URL(`${base.replace(/\/+$/, "")}/incidents`);
  for (const id of serviceIds) url.searchParams.append("service_ids[]", id);
  url.searchParams.set("since", new Date(now - lookbackDays * DAY_MS).toISOString());
  url.searchParams.set("until", new Date(now).toISOString());
  for (const status of ["triggered", "acknowledged", "resolved"]) {
    url.searchParams.append("statuses[]", status);
  }
  url.searchParams.set("sort_by", "created_at:desc");
  url.searchParams.set("limit", String(SLACK_PAGERDUTY_PAGE_SIZE));
  return url.toString();
}

export interface SlackPagerDutyIncident {
  id: string;
  number?: number;
  title: string;
  /** `triggered`, `acknowledged` or `resolved`. */
  status: string;
  urgency?: string;
  createdAt?: string;
  serviceId: string;
  serviceName?: string;
}

/** Incidents from `/incidents` output. Undefined when it isn't that JSON. */
export function parseSlackPagerDutyIncidents(body: unknown): SlackPagerDutyIncident[] | undefined {
  const value = rec(body);
  if (!Array.isArray(value.incidents)) return undefined;
  const out: SlackPagerDutyIncident[] = [];
  for (const row of value.incidents) {
    const item = rec(row);
    const id = text(item.id);
    const title = text(item.title) || text(item.summary);
    const service = rec(item.service);
    const serviceId = text(service.id);
    if (!id || !title || !serviceId) continue;
    const number = Number(item.incident_number);
    const urgency = text(item.urgency);
    const createdAt = text(item.created_at);
    const serviceName = text(service.summary);
    out.push({
      id,
      ...(Number.isFinite(number) && number > 0 ? { number } : {}),
      title,
      status: text(item.status) || "triggered",
      ...(urgency ? { urgency } : {}),
      ...(createdAt ? { createdAt } : {}),
      serviceId,
      ...(serviceName ? { serviceName } : {}),
    });
  }
  return out;
}

/** What PagerDuty says about one mapped service. */
export interface SlackProductionPagerDutyService {
  id: string;
  name?: string;
  files: string[];
  /** Open first (triggered, then acknowledged), then newest. */
  incidents: SlackPagerDutyIncident[];
  /** Triggered or acknowledged now. */
  open: number;
}

const OPEN_RANK: Record<string, number> = { triggered: 0, acknowledged: 1 };

/** Group incidents by the mapped services, open first then newest. Services with none are kept. */
export function slackPagerDutyServices(
  hits: readonly SlackProductionServiceHit[],
  incidents: readonly SlackPagerDutyIncident[],
): SlackProductionPagerDutyService[] {
  return hits.map((hit) => {
    const own = incidents
      .filter((row) => row.serviceId === hit.service)
      .sort(
        (a, b) =>
          (OPEN_RANK[a.status] ?? 2) - (OPEN_RANK[b.status] ?? 2) ||
          (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0),
      );
    const name = own.find((row) => row.serviceName)?.serviceName;
    return {
      id: hit.service,
      ...(name ? { name } : {}),
      files: hit.files,
      incidents: own,
      open: own.filter((row) => row.status in OPEN_RANK).length,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Lines for the section, the trace and the usage line

function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function pct(value: number): string {
  const p = value * 100;
  if (p === 0) return "0%";
  if (p < 0.01) return "<0.01%";
  return `${p < 1 ? p.toFixed(2) : p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}

function ms(seconds: number): string {
  const v = seconds * 1000;
  return v >= 10_000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`;
}

function filesNote(files: readonly string[]): string {
  if (!files.length) return "";
  const shown = files.slice(0, 2).join(", ");
  return files.length > 2 ? `${shown} +${files.length - 2} more` : shown;
}

function age(iso: string | undefined, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const mins = Math.max(0, Math.round((now - at) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** Whether a Datadog service has a monitor alerting or warning now. */
export function slackDatadogAlerting(row: SlackProductionDatadogService): boolean {
  return Boolean(row.monitors?.length);
}

/**
 * One line per Datadog service: error rate and p95 in the last day against the 7 days before, the
 * top error-log patterns, the monitors alerting now, and the changed files it covers.
 */
export function formatSlackDatadogService(row: SlackProductionDatadogService): string {
  const bits: string[] = [];
  const rate = slackDatadogErrorRate(row);
  if (rate.recent !== undefined) {
    bits.push(
      `error rate ${pct(rate.recent)} in 24h${rate.baseline !== undefined ? ` vs ${pct(rate.baseline)} over the 7d before` : ""} (${Math.round(row.hits?.recent.sum ?? 0).toLocaleString("en-US")} requests)`,
    );
  } else if (row.hits && !row.hits.recent.sum && row.hits.baseline.sum) {
    bits.push("no requests in 24h");
  }
  const p95Now = row.p95?.recent.avg;
  if (p95Now !== undefined) {
    const p95Base = row.p95?.baseline.avg;
    bits.push(`p95 ${ms(p95Now)}${p95Base !== undefined ? ` vs ${ms(p95Base)}` : ""}`);
  }
  if (row.logs?.length) {
    bits.push(
      `error logs in 24h: ${row.logs
        .map((log) => `"${oneLine(log.message, 80)}" ×${log.count.toLocaleString("en-US")}`)
        .join(", ")}`,
    );
  }
  if (row.monitors?.length) {
    const shown = row.monitors.slice(0, SLACK_DATADOG_MONITORS_MAX).map((m) => {
      const meta = [
        m.state,
        m.priority ? `P${m.priority}` : "",
        m.groups ? reviewPlural(m.groups, "group") : "",
      ]
        .filter(Boolean)
        .join(", ");
      return `${oneLine(m.name, 80)} (${meta})`;
    });
    const more = row.monitors.length - shown.length;
    bits.push(`ALERTING NOW: ${shown.join("; ")}${more > 0 ? `; +${more} more` : ""}`);
  } else if (row.monitors) {
    bits.push("no monitor alerting");
  }
  const files = filesNote(row.files);
  return [`${row.service}: ${bits.join("; ") || "no data"}`, files ? `covers ${files}` : ""]
    .filter(Boolean)
    .join(" — ");
}

/** One line per PagerDuty service: counts, open now, then the incidents (at most `max`). */
export function formatSlackPagerDutyService(
  row: SlackProductionPagerDutyService,
  input: { lookbackDays: number; now: number; max: number },
): string {
  const name = row.name ? `${row.name} (${row.id})` : row.id;
  const counts = `${reviewPlural(row.incidents.length, "incident")} in ${input.lookbackDays}d${row.open ? `, ${row.open} OPEN NOW` : ""}`;
  const shown = row.incidents.slice(0, input.max).map((inc) => {
    const meta = [
      inc.status,
      inc.urgency ? `${inc.urgency} urgency` : "",
      age(inc.createdAt, input.now),
    ]
      .filter(Boolean)
      .join(", ");
    return `${inc.number ? `#${inc.number}` : inc.id} (${meta}) ${oneLine(inc.title, 100)}`;
  });
  const more = row.incidents.length - shown.length;
  const files = filesNote(row.files);
  return [
    `${name} ${counts}`,
    shown.length ? `${shown.join("; ")}${more > 0 ? `; +${more} more` : ""}` : "",
    files ? `covers ${files}` : "",
  ]
    .filter(Boolean)
    .join(" — ");
}

/** The services in trouble now: an alerting monitor or an open PagerDuty incident. */
export function slackProductionTroubledServices(input: {
  datadog: readonly SlackProductionDatadogService[];
  pagerduty: readonly SlackProductionPagerDutyService[];
}): Array<{ service: string; why: string; files: string[] }> {
  const out: Array<{ service: string; why: string; files: string[] }> = [];
  for (const row of input.datadog) {
    if (slackDatadogAlerting(row)) {
      out.push({
        service: row.service,
        why: reviewPlural(row.monitors!.length, "monitor alerting", "monitors alerting"),
        files: row.files,
      });
    }
  }
  for (const row of input.pagerduty) {
    if (row.open) {
      out.push({
        service: row.name ?? row.id,
        why: reviewPlural(row.open, "open PagerDuty incident"),
        files: row.files,
      });
    }
  }
  return out;
}

/** The service lines of the section (Datadog, then PagerDuty), and the instruction to go with them. */
export function slackProductionServiceLines(input: {
  datadog: readonly SlackProductionDatadogService[];
  pagerduty: readonly SlackProductionPagerDutyService[];
  lookbackDays: number;
  now: number;
  maxItems: number;
}): { lines: string[]; instruction: string } {
  const lines: string[] = [];
  if (input.datadog.length) {
    lines.push("Datadog services this change touches (last 24h vs the 7 days before):");
    for (const row of input.datadog) lines.push(`- ${formatSlackDatadogService(row)}`);
  }
  if (input.pagerduty.length) {
    if (lines.length) lines.push("");
    lines.push(`PagerDuty services this change touches (last ${input.lookbackDays} days):`);
    for (const row of input.pagerduty) {
      lines.push(
        `- ${formatSlackPagerDutyService(row, { lookbackDays: input.lookbackDays, now: input.now, max: input.maxItems })}`,
      );
    }
  }
  if (!lines.length) return { lines, instruction: "" };
  const troubled = slackProductionTroubledServices(input);
  const instruction = [
    "A service with an open incident or an alerting monitor is unstable now: a change to it is riskier, so rate the risk higher and review its changes with extra care.",
    troubled.length
      ? `In trouble now: ${troubled.map((row) => `${row.service} (${row.why})`).join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { lines, instruction };
}

/** Trace bits: "2 Datadog services (1 alerting monitor)", "3 PagerDuty incidents (1 open)". */
export function formatSlackProductionServicesNote(input: {
  /** Undefined: Datadog wasn't read. */
  datadog?: readonly SlackProductionDatadogService[];
  /** Undefined: PagerDuty wasn't read. */
  pagerduty?: readonly SlackProductionPagerDutyService[];
}): string[] {
  const out: string[] = [];
  if (input.datadog) {
    const alerting = input.datadog.reduce((n, row) => n + (row.monitors?.length ?? 0), 0);
    out.push(
      `${reviewPlural(input.datadog.length, "Datadog service")}${alerting ? ` (${reviewPlural(alerting, "alerting monitor")})` : ""}`,
    );
  }
  if (input.pagerduty) {
    const total = input.pagerduty.reduce((n, row) => n + row.incidents.length, 0);
    const open = input.pagerduty.reduce((n, row) => n + row.open, 0);
    out.push(`${reviewPlural(total, "PagerDuty incident")}${open ? ` (${open} open)` : ""}`);
  }
  return out;
}

/** Counts for the usage line. */
export function slackProductionServiceCounts(input: {
  datadog: readonly SlackProductionDatadogService[];
  pagerduty: readonly SlackProductionPagerDutyService[];
}): { alerting: number; pages: number; openPages: number } {
  return {
    alerting: input.datadog.reduce((n, row) => n + (row.monitors?.length ?? 0), 0),
    pages: input.pagerduty.reduce((n, row) => n + row.incidents.length, 0),
    openPages: input.pagerduty.reduce((n, row) => n + row.open, 0),
  };
}

/** The service maps and switches the server needs. */
export type SlackProductionServiceSettings = Pick<
  SlackReviewProductionContext,
  | "datadog"
  | "datadogServices"
  | "datadogEnv"
  | "datadogQueries"
  | "pagerduty"
  | "pagerdutyServices"
>;

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
