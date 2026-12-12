/**
 * Production context (`productionContext`): the unresolved Sentry issues with a stack frame in the
 * changed files, the recent incident.io incidents that name them, and Datadog and PagerDuty for the
 * services they map to (`reviewerProductionServices.ts`), read with the accounts in
 * Settings → Integrations, sent to the model as a fenced section. Never fails or holds up a
 * review: the calls run side by side under one overall timeout, and a missing account, an error
 * or a timeout leaves that part out with a trace note. With `strictOnHot`, a review of hot code
 * runs with stricter settings for this run only (`applyProductionStrictness`).
 */
import {
  buildSlackReviewProduction,
  formatSlackProductionNote,
  formatSlackProductionUsage,
  integrationHasToken,
  parseSlackProductionIncidents,
  parseSlackSentryIssues,
  rankSlackProductionIssues,
  slackProductionHotFiles,
  slackProductionStrictFloor,
  slackProductionStrictSettings,
  slackReviewProductionFiles,
  slackSentrySearches,
  formatSlackProductionServicesNote,
  slackProductionServiceCounts,
  slackProductionTroubledServices,
  type IntegrationAccount,
  type SlackProductionDatadogService,
  type SlackProductionPagerDutyService,
  type SlackProductionIncident,
  type SlackProductionIssue,
  type SlackReviewer,
  type SlackReviewSeverity,
} from "@locus/shared";
import { IntegrationsClient } from "../integrations/integrations.js";
import {
  datadogAccount,
  datadogWanted,
  pagerDutyAccount,
  pagerDutyWanted,
  readDatadogServices,
  readPagerDutyServices,
} from "./reviewerProductionServices.js";

/** All lookups of one review together. */
export const REVIEW_PRODUCTION_TIMEOUT_MS = 10_000;
/** Recent incidents listed from incident.io before filtering. */
const INCIDENT_PAGE_SIZE = 100;

type ProductionClient = {
  call: (
    name: "sentry_search" | "incidentio_search",
    args: Record<string, unknown>,
    rows: IntegrationAccount[] | undefined,
  ) => Promise<{ ok: boolean; output: string }>;
};

export interface ReviewProductionRead {
  /** The fenced "Production context" section, empty with nothing found. */
  section: string;
  /** Changed files with at least `hotEvents` Sentry events in the window. */
  hotFiles: string[];
  /** Changed files a recent incident names (by file or directory). */
  incidentFiles: string[];
  issues: SlackProductionIssue[];
  incidents: SlackProductionIncident[];
  /** Datadog services the change touches (`datadog`). */
  datadog: SlackProductionDatadogService[];
  /** PagerDuty services the change touches (`pagerduty`). */
  pagerduty: SlackProductionPagerDutyService[];
  /** Changed files of a service with an alerting monitor or an open PagerDuty incident. */
  alertFiles: string[];
  /** For the trace; empty when there was nothing to look up. */
  note: string;
  /** For the usage line: "prod: 3 issues, 1 incident", empty with nothing found. */
  usage: string;
}

export const NO_PRODUCTION: ReviewProductionRead = {
  section: "",
  hotFiles: [],
  incidentFiles: [],
  issues: [],
  incidents: [],
  datadog: [],
  pagerduty: [],
  alertFiles: [],
  note: "",
  usage: "",
};

/** A fetch that gives up after `ms`, or when the review's own lookups are abandoned. */
function fetchWithTimeout(fetchFn: typeof fetch, ms: number, stop: AbortSignal): typeof fetch {
  return (input, init) =>
    fetchFn(input, {
      ...init,
      signal: AbortSignal.any([
        ...(init?.signal ? [init.signal] : []),
        AbortSignal.timeout(ms),
        stop,
      ]),
    });
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 120);
}

export async function readProductionContext(input: {
  reviewer: Pick<SlackReviewer, "productionContext" | "ignorePaths">;
  pr: { owner: string; repo: string };
  files: ReadonlyArray<{ path: string; status?: string; patch?: string }>;
  integrations: IntegrationAccount[] | undefined;
  fetchFn?: typeof fetch;
  client?: ProductionClient;
  timeoutMs?: number;
  now?: number;
}): Promise<ReviewProductionRead> {
  const settings = input.reviewer.productionContext;
  if (!settings.enabled) return NO_PRODUCTION;
  const rows = input.integrations ?? [];
  const has = (kind: "sentry" | "incidentio") =>
    rows.some((row) => row.kind === kind && integrationHasToken(row));
  const useSentry = settings.sentry && has("sentry");
  const useIncidents = settings.incidents && has("incidentio");
  const useDatadog = datadogWanted(settings, rows);
  const usePagerDuty = pagerDutyWanted(settings, rows);
  // Nothing happens without an account.
  if (!useSentry && !useIncidents && !useDatadog && !usePagerDuty) return NO_PRODUCTION;
  const files = slackReviewProductionFiles(input.files, {
    ignorePaths: input.reviewer.ignorePaths,
  });
  // Services are mapped from every changed file still in the PR (a new file is still the service's).
  const paths = input.files.filter((row) => row.status !== "removed").map((row) => row.path);
  const sentrySearched = useSentry && files.length > 0;
  const incidentsSearched = useIncidents && files.length > 0;
  const datadogRead = useDatadog && paths.length > 0;
  const pagerDutyRead = usePagerDuty && paths.length > 0;
  if (!sentrySearched && !incidentsSearched && !datadogRead && !pagerDutyRead) {
    return NO_PRODUCTION;
  }
  const now = input.now ?? Date.now();
  const timeoutMs = input.timeoutMs ?? REVIEW_PRODUCTION_TIMEOUT_MS;
  const stop = new AbortController();
  const timedFetch = fetchWithTimeout(input.fetchFn ?? fetch, timeoutMs, stop.signal);
  const client = input.client ?? new IntegrationsClient(timedFetch);
  const problems: string[] = [];

  const sentry = async (): Promise<SlackProductionIssue[]> => {
    const searches = slackSentrySearches(files, settings, input.pr);
    const found = await Promise.all(
      searches.map(async (search) => {
        const got = await client
          .call("sentry_search", { ...search.args }, rows)
          .catch((err: unknown) => ({ ok: false, output: errorText(err) }));
        const issues = got.ok ? parseSlackSentryIssues(got.output, search.files) : undefined;
        if (!issues) problems.push(`Sentry: ${got.output.split("\n")[0]!.slice(0, 120)}`);
        return issues ?? [];
      }),
    );
    return found.flat();
  };

  const incidents = async (): Promise<SlackProductionIncident[]> => {
    const got = await client
      .call("incidentio_search", { page_size: INCIDENT_PAGE_SIZE }, rows)
      .catch((err: unknown) => ({ ok: false, output: errorText(err) }));
    const parsed = got.ok
      ? parseSlackProductionIncidents(got.output, {
          files,
          repo: input.pr.repo,
          lookbackDays: settings.lookbackDays,
          now,
          max: settings.maxItems,
        })
      : undefined;
    if (!parsed) problems.push(`incident.io: ${got.output.split("\n")[0]!.slice(0, 120)}`);
    return parsed ?? [];
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const services = { pr: input.pr, paths, fetchFn: timedFetch, now, settings };
  const datadog = async (): Promise<SlackProductionDatadogService[]> => {
    const got = await readDatadogServices({ ...services, account: datadogAccount(rows)! });
    problems.push(...got.problems);
    return got.services;
  };
  const pagerduty = async (): Promise<SlackProductionPagerDutyService[]> => {
    const got = await readPagerDutyServices({ ...services, account: pagerDutyAccount(rows)! });
    problems.push(...got.problems);
    return got.services;
  };
  const work = Promise.all([
    sentrySearched ? sentry() : Promise.resolve([]),
    incidentsSearched ? incidents() : Promise.resolve([]),
    datadogRead ? datadog() : Promise.resolve([]),
    pagerDutyRead ? pagerduty() : Promise.resolve([]),
  ]);
  const raced = await Promise.race([work, timedOut]).catch(() => "failed" as const);
  clearTimeout(timer);
  if (raced === "timeout" || raced === "failed") {
    stop.abort();
    return {
      ...NO_PRODUCTION,
      note: `Production context: ${raced === "timeout" ? `gave up after ${Math.round(timeoutMs / 1000)}s` : "lookup failed"}`,
    };
  }
  const [allIssues, foundIncidents, foundDatadog, foundPagerDuty] = raced;
  const ranked = rankSlackProductionIssues(allIssues);
  const { hot } = slackProductionHotFiles(ranked, settings.hotEvents);
  const issues = ranked.slice(0, settings.maxItems);
  const incidentFiles = [
    ...new Set(foundIncidents.map((row) => row.file).filter((row): row is string => Boolean(row))),
  ];
  const section = buildSlackReviewProduction({
    issues,
    incidents: foundIncidents,
    hotFiles: hot,
    lookbackDays: settings.lookbackDays,
    now,
    datadog: foundDatadog,
    pagerduty: foundPagerDuty,
    maxItems: settings.maxItems,
  });
  const troubled = slackProductionTroubledServices({
    datadog: foundDatadog,
    pagerduty: foundPagerDuty,
  });
  const alertFiles = [...new Set(troubled.flatMap((row) => row.files))];
  const note = [
    formatSlackProductionNote({
      ...(sentrySearched ? { issues: issues.length } : {}),
      hotFiles: hot.length,
      ...(incidentsSearched ? { incidents: foundIncidents.length } : {}),
      extra: formatSlackProductionServicesNote({
        ...(datadogRead ? { datadog: foundDatadog } : {}),
        ...(pagerDutyRead ? { pagerduty: foundPagerDuty } : {}),
      }),
    }),
    ...problems.map((row) => `couldn't read ${row}`),
  ].join("; ");
  return {
    section,
    hotFiles: hot,
    incidentFiles,
    issues,
    incidents: foundIncidents,
    datadog: foundDatadog,
    pagerduty: foundPagerDuty,
    alertFiles,
    note,
    usage: formatSlackProductionUsage({
      issues: issues.length,
      incidents: foundIncidents.length,
      ...slackProductionServiceCounts({ datadog: foundDatadog, pagerduty: foundPagerDuty }),
    }),
  };
}

/** What strict-on-hot looks at in a read. */
type StrictRead = Pick<ReviewProductionRead, "hotFiles" | "incidentFiles"> &
  Partial<Pick<ReviewProductionRead, "alertFiles">>;

/** What the run carries for strict-on-hot: the reviewer and its floor function. */
interface StrictRun {
  reviewer: SlackReviewer;
  effective: { minSeverityFor: (path: string) => SlackReviewSeverity };
}

/**
 * With `strictOnHot` and a hot file or one a recent incident names, raise this run's settings
 * (never the saved reviewer): the floor down to `minor` unless the request set one, every finding
 * double-checked, and more findings proved when proving is on. Safe to call again after the
 * settings are resolved again. Returns what was raised, for the trace; empty when nothing was.
 */
export function applyProductionStrictness(
  run: StrictRun,
  read: StrictRead,
  opts: { requestFloor?: boolean } = {},
): string[] {
  if (!productionStrict(run.reviewer, read)) return [];
  const { patch, raised } = slackProductionStrictSettings(run.reviewer, opts);
  if (raised.length) run.reviewer = { ...run.reviewer, ...patch };
  // Path rules' own floors come down too; a floor the request set stays.
  if (!opts.requestFloor) {
    run.effective = {
      ...run.effective,
      minSeverityFor: slackProductionStrictFloor(run.effective.minSeverityFor),
    };
  }
  return raised;
}

/**
 * Whether strict-on-hot applies: it is on and a changed file is hot, named by an incident, or in a
 * service with an alerting Datadog monitor or an open PagerDuty incident.
 */
export function productionStrict(
  reviewer: Pick<SlackReviewer, "productionContext">,
  read: StrictRead,
): boolean {
  return (
    reviewer.productionContext.strictOnHot &&
    Boolean(read.hotFiles.length || read.incidentFiles.length || read.alertFiles?.length)
  );
}

/** Usage line bit for a run: the counts, and "🔥 hot" when strict mode applied. */
export function productionUsageBit(read: ReviewProductionRead, strict: boolean): string {
  return formatSlackProductionUsage({
    issues: read.issues.length,
    incidents: read.incidents.length,
    ...slackProductionServiceCounts({ datadog: read.datadog, pagerduty: read.pagerduty }),
    strict,
  });
}
