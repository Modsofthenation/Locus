/**
 * Production context from Datadog and PagerDuty (`productionContext.datadog`, `.pagerduty`): for
 * the services a PR's changed files map to, Datadog's error rate and p95 over the last day against
 * the 7 days before, the top error-log patterns and the monitors alerting now, and PagerDuty's
 * incidents in the lookback window. Read with the accounts in Settings → Integrations (keys in the
 * vault). Every call goes through the `fetchFn` it is given (with its timeout); an error leaves
 * that part out and is reported in `problems`.
 */
import {
  integrationHasToken,
  parseSlackDatadogLogs,
  parseSlackDatadogMonitors,
  parseSlackDatadogSeries,
  parseSlackPagerDutyIncidents,
  slackDatadogApiBase,
  slackDatadogLogsRequest,
  slackDatadogMetricQuery,
  slackDatadogMetricsUrl,
  slackDatadogMonitorsUrl,
  slackPagerDutyIncidentsUrl,
  slackPagerDutyServices,
  slackProductionServicesFor,
  type IntegrationAccount,
  type SlackDatadogMonitor,
  type SlackProductionDatadogService,
  type SlackProductionPagerDutyService,
  type SlackReviewProductionContext,
} from "@locus/shared";

type Settings = Pick<
  SlackReviewProductionContext,
  | "datadog"
  | "datadogServices"
  | "datadogEnv"
  | "datadogQueries"
  | "pagerduty"
  | "pagerdutyServices"
  | "lookbackDays"
>;

/** The Datadog account to read with: enabled, with an API key and an application key. */
export function datadogAccount(
  rows: IntegrationAccount[] | undefined,
): IntegrationAccount | undefined {
  return (rows ?? []).find(
    (row) =>
      row.kind === "datadog" && integrationHasToken(row) && Boolean(row.sessionToken?.trim()),
  );
}

/** The PagerDuty account to read with. */
export function pagerDutyAccount(
  rows: IntegrationAccount[] | undefined,
): IntegrationAccount | undefined {
  return (rows ?? []).find((row) => row.kind === "pagerduty" && integrationHasToken(row));
}

/** Whether Datadog is on, has an account and maps a service for this repo (any file). */
export function datadogWanted(settings: Settings, rows: IntegrationAccount[] | undefined): boolean {
  return (
    settings.datadog &&
    Object.keys(settings.datadogServices).length > 0 &&
    Boolean(datadogAccount(rows))
  );
}

export function pagerDutyWanted(
  settings: Settings,
  rows: IntegrationAccount[] | undefined,
): boolean {
  return (
    settings.pagerduty &&
    Object.keys(settings.pagerdutyServices).length > 0 &&
    Boolean(pagerDutyAccount(rows))
  );
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 120);
}

async function getJson(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<unknown> {
  const res = await fetchFn(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `HTTP ${res.status}${body ? `: ${body.replace(/\s+/g, " ").slice(0, 100)}` : ""}`,
    );
  }
  return (await res.json()) as unknown;
}

/**
 * Datadog for the mapped services (at most 3): per service, the three metric queries, the error
 * logs and the monitors (by monitor tag and by scope tag), all side by side. A part that fails is
 * left out of that service; `problems` names the first failure.
 */
export async function readDatadogServices(input: {
  settings: Settings;
  account: IntegrationAccount;
  pr: { owner: string; repo: string };
  paths: readonly string[];
  fetchFn: typeof fetch;
  now: number;
}): Promise<{ services: SlackProductionDatadogService[]; problems: string[] }> {
  const { settings, account, now } = input;
  const hits = slackProductionServicesFor(settings.datadogServices, input.pr, input.paths);
  if (!hits.length) return { services: [], problems: [] };
  const base = slackDatadogApiBase(account.baseUrl);
  if (!base) return { services: [], problems: [`Datadog: unknown site ${account.baseUrl}`] };
  const headers = {
    "DD-API-KEY": account.token?.trim() ?? "",
    "DD-APPLICATION-KEY": account.sessionToken?.trim() ?? "",
    Accept: "application/json",
  };
  const problems = new Set<string>();
  const attempt = async <T>(
    what: string,
    run: () => Promise<T | undefined>,
  ): Promise<T | undefined> => {
    try {
      const out = await run();
      if (out === undefined) problems.add(`Datadog ${what}: unexpected response`);
      return out;
    } catch (err) {
      problems.add(`Datadog ${what}: ${errorText(err)}`);
      return undefined;
    }
  };
  const env = settings.datadogEnv;
  const services = await Promise.all(
    hits.map(async (hit): Promise<SlackProductionDatadogService> => {
      const metric = (template: string) =>
        attempt("metrics", async () =>
          parseSlackDatadogSeries(
            await getJson(
              input.fetchFn,
              slackDatadogMetricsUrl(
                base,
                slackDatadogMetricQuery(template, hit.service, env),
                now,
              ),
              { headers },
            ),
            now,
          ),
        );
      const monitors = (by: "monitor_tags" | "tags") =>
        attempt("monitors", async () =>
          parseSlackDatadogMonitors(
            await getJson(input.fetchFn, slackDatadogMonitorsUrl(base, hit.service, by), {
              headers,
            }),
          ),
        );
      const logsReq = slackDatadogLogsRequest(base, hit.service, env);
      const [hitsSeries, errors, p95, logs, byTag, byScope] = await Promise.all([
        metric(settings.datadogQueries.hits),
        metric(settings.datadogQueries.errors),
        metric(settings.datadogQueries.p95),
        attempt("logs", async () =>
          parseSlackDatadogLogs(
            await getJson(input.fetchFn, logsReq.url, {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify(logsReq.body),
            }),
          ),
        ),
        monitors("monitor_tags"),
        monitors("tags"),
      ]);
      let alerting: SlackDatadogMonitor[] | undefined;
      if (byTag || byScope) {
        const seen = new Map<number, SlackDatadogMonitor>();
        for (const row of [...(byTag ?? []), ...(byScope ?? [])]) {
          if (!seen.has(row.id)) seen.set(row.id, row);
        }
        alerting = sortMonitors([...seen.values()]);
      }
      return {
        service: hit.service,
        files: hit.files,
        ...(hitsSeries ? { hits: hitsSeries } : {}),
        ...(errors ? { errors } : {}),
        ...(p95 ? { p95 } : {}),
        ...(logs ? { logs } : {}),
        ...(alerting ? { monitors: alerting } : {}),
      };
    }),
  );
  return { services, problems: [...problems].slice(0, 1) };
}

/** Alert before Warn, then priority, then id, as `parseSlackDatadogMonitors` orders them. */
function sortMonitors(rows: SlackDatadogMonitor[]): SlackDatadogMonitor[] {
  return rows.sort(
    (a, b) =>
      (a.state === "Alert" ? 0 : 1) - (b.state === "Alert" ? 0 : 1) ||
      (a.priority ?? 9) - (b.priority ?? 9) ||
      a.id - b.id,
  );
}

/** PagerDuty incidents for the mapped services (at most 3) in the lookback window: one call. */
export async function readPagerDutyServices(input: {
  settings: Settings;
  account: IntegrationAccount;
  pr: { owner: string; repo: string };
  paths: readonly string[];
  fetchFn: typeof fetch;
  now: number;
}): Promise<{ services: SlackProductionPagerDutyService[]; problems: string[] }> {
  const hits = slackProductionServicesFor(input.settings.pagerdutyServices, input.pr, input.paths);
  if (!hits.length) return { services: [], problems: [] };
  const url = slackPagerDutyIncidentsUrl(
    input.account.baseUrl,
    hits.map((row) => row.service),
    input.settings.lookbackDays,
    input.now,
  );
  try {
    const body = await getJson(input.fetchFn, url, {
      headers: {
        Authorization: `Token token=${input.account.token?.trim() ?? ""}`,
        Accept: "application/vnd.pagerduty+json;version=2",
      },
    });
    const incidents = parseSlackPagerDutyIncidents(body);
    if (!incidents) return { services: [], problems: ["PagerDuty: unexpected response"] };
    return { services: slackPagerDutyServices(hits, incidents), problems: [] };
  } catch (err) {
    return { services: [], problems: [`PagerDuty: ${errorText(err)}`] };
  }
}
