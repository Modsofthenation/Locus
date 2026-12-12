/**
 * Production context (`productionContext`): what the changed code does in production, from the
 * Sentry and incident.io accounts in Settings → Integrations. Pure: which changed files are worth
 * looking up, the Sentry searches for them, parsing and ranking what comes back, which recent
 * incidents name them, which files are hot, and the fenced "Production context" section. The
 * server makes the calls (`apps/server/src/slack/reviewerProduction.ts`).
 */
import { wrapUntrusted } from "../untrusted.js";
import { reviewGlobToRegExp, reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { reviewPlural } from "./slackReviewFormat.js";
import { DEFAULT_REVIEW_IGNORE_GLOBS } from "./slackReviewerConfig.js";
import type {
  SlackReviewer,
  SlackReviewProductionContext,
  SlackReviewSeverity,
} from "./slackReviewerConfig.js";
import { isSlackTestPath } from "./slackReviewTools.js";
import {
  slackProductionServiceLines,
  type SlackProductionDatadogService,
  type SlackProductionPagerDutyService,
} from "./slackReviewProductionServices.js";

/** Changed files looked up per review. */
export const SLACK_REVIEW_PRODUCTION_FILES_MAX = 10;
/** Sentry searches per review. */
export const SLACK_REVIEW_PRODUCTION_CALLS_MAX = 3;
/** Issues asked for per Sentry search. */
export const SLACK_REVIEW_PRODUCTION_SEARCH_LIMIT = 25;
/** Characters of the section's fenced body. */
export const SLACK_REVIEW_PRODUCTION_CHARS = 3_000;

const SOURCE_EXT =
  /\.(?:[cm]?[jt]sx?|py|go|rb|java|kts?|swift|rs|php|cs|scala|exs?|c|cc|cpp|h|hpp|m|mm|dart|vue|svelte|erl|clj|lua)$/i;

/** Directory and file stems too common to say which incident is about this change. */
const GENERIC_TERMS = new Set([
  "src",
  "lib",
  "libs",
  "app",
  "apps",
  "api",
  "pkg",
  "cmd",
  "internal",
  "packages",
  "package",
  "components",
  "component",
  "utils",
  "util",
  "helpers",
  "common",
  "shared",
  "core",
  "main",
  "index",
  "server",
  "client",
  "service",
  "services",
  "models",
  "model",
  "types",
  "test",
  "tests",
  "config",
  "web",
  "base",
  "data",
  "mod",
  "init",
  "__init__",
]);

type ChangedFile = {
  path: string;
  status?: string;
  patch?: string;
  additions?: number;
  deletions?: number;
};

function changedLines(file: ChangedFile): number {
  if (typeof file.additions === "number" || typeof file.deletions === "number") {
    return (file.additions ?? 0) + (file.deletions ?? 0);
  }
  let n = 0;
  for (const line of (file.patch ?? "").split("\n")) {
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    )
      n++;
  }
  return n;
}

/**
 * The changed source files worth looking up, most-changed first, at most `max`. Left out: deleted
 * and new files (no production history), lockfiles, generated and vendored files, tests, docs and
 * config, and anything in `ignorePaths`.
 */
export function slackReviewProductionFiles(
  files: readonly ChangedFile[],
  opts: { max?: number; ignorePaths?: readonly string[] } = {},
): string[] {
  const max = opts.max ?? SLACK_REVIEW_PRODUCTION_FILES_MAX;
  const ignore = [...DEFAULT_REVIEW_IGNORE_GLOBS, ...(opts.ignorePaths ?? [])];
  return files
    .map((file, index) => ({ file, index, lines: changedLines(file) }))
    .filter(({ file }) => {
      if (file.status === "removed" || file.status === "added") return false;
      if (!SOURCE_EXT.test(file.path) || /\.d\.ts$/i.test(file.path)) return false;
      if (isSlackTestPath(file.path)) return false;
      if (/(?:^|\/)(?:docs?|examples?|fixtures?|mocks?|__mocks__|stories)\//i.test(file.path))
        return false;
      if (/\.(?:stories|fixture|mock)\.[^/]+$/i.test(file.path)) return false;
      return !ignore.some((glob) => reviewPathMatchesGlob(file.path, glob));
    })
    .sort((a, b) => b.lines - a.lines || a.index - b.index)
    .slice(0, max)
    .map(({ file }) => file.path);
}

/**
 * The Sentry `stack.filename` pattern for a changed file: its directory and stem with any
 * extension (`*auth/refresh.*`), so built `.js` frames match a `.ts` source and a deploy prefix
 * (`app:///`, `/srv/app/`) doesn't matter. A file at the root gets `*\/main.*`.
 */
export function slackSentryFilenamePattern(path: string): string {
  const parts = path.split("/").filter(Boolean);
  const name = parts.at(-1) ?? path;
  const stem = name.replace(/\.[^.]+$/, "") || name;
  const dir = parts.length > 1 ? parts.at(-2)! : "";
  return dir ? `*${dir}/${stem}.*` : `*/${stem}.*`;
}

function quoteSentry(value: string): string {
  return `"${value.replace(/["\\]/g, "")}"`;
}

/** One Sentry issue search: a `sentry_search` call and the files it covers. */
export interface SlackSentrySearch {
  /** `sentry_search` arguments. */
  args: {
    query: string;
    statsPeriod: string;
    sort: "freq";
    limit: number;
    project?: string;
    org?: string;
  };
  files: string[];
}

/** `sentryProjects` as Settings edits it: `owner/repo = project1, project2`, one repo per line. */
export function formatSlackSentryProjectsText(map: Record<string, string[]>): string {
  return Object.entries(map)
    .map(([pattern, slugs]) => `${pattern} = ${slugs.join(", ")}`)
    .join("\n");
}

/** The inverse of `formatSlackSentryProjectsText`; lines without `=` or a project are dropped. */
export function parseSlackSentryProjectsText(value: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const line of value.split("\n")) {
    const at = line.indexOf("=");
    if (at < 0) continue;
    const pattern = line.slice(0, at).trim().toLowerCase();
    const slugs = line
      .slice(at + 1)
      .split(/[,\s]+/)
      .map((row) => row.trim())
      .filter(Boolean);
    if (pattern && slugs.length) out[pattern] = [...new Set([...(out[pattern] ?? []), ...slugs])];
  }
  return out;
}

/** Sentry project slugs for `owner/repo` from `sentryProjects` (first matching pattern; `*` glob, any case). */
export function slackSentryProjectsFor(
  map: Record<string, string[]>,
  repo: { owner: string; repo: string },
): string[] {
  const full = `${repo.owner}/${repo.repo}`.toLowerCase();
  for (const [pattern, slugs] of Object.entries(map)) {
    const glob = pattern.trim().toLowerCase().replace(/\*\*/g, "*");
    if (glob && reviewGlobToRegExp(glob).test(full)) return slugs;
  }
  return [];
}

/**
 * The Sentry searches for the changed files: unresolved issues with a stack frame in one of them,
 * most frequent first, over the lookback window. Files are batched with Sentry's list syntax
 * (`stack.filename:["*a/b.*", "*c/d.*"]`) so a review makes at most `maxCalls` calls: one batch per
 * mapped project (at most `maxCalls` projects), else the files split over `maxCalls` batches with no
 * project (every project the token can see). A project written `org/slug` also names the org.
 */
export function slackSentrySearches(
  files: readonly string[],
  settings: Pick<SlackReviewProductionContext, "lookbackDays" | "sentryProjects">,
  repo: { owner: string; repo: string },
  opts: { maxCalls?: number } = {},
): SlackSentrySearch[] {
  if (!files.length) return [];
  const maxCalls = Math.max(1, opts.maxCalls ?? SLACK_REVIEW_PRODUCTION_CALLS_MAX);
  const projects = slackSentryProjectsFor(settings.sentryProjects, repo).slice(0, maxCalls);
  const targets: Array<string | undefined> = projects.length ? projects : [undefined];
  const batchesPer = Math.max(1, Math.floor(maxCalls / targets.length));
  const size = Math.ceil(files.length / Math.min(batchesPer, files.length));
  const batches: string[][] = [];
  for (let i = 0; i < files.length; i += size) batches.push(files.slice(i, i + size));
  const statsPeriod = `${settings.lookbackDays}d`;
  const out: SlackSentrySearch[] = [];
  for (const target of targets) {
    const [org, project] = target?.includes("/")
      ? (target.split("/", 2) as [string, string])
      : [undefined, target];
    for (const batch of batches) {
      const patterns = batch.map((path) => quoteSentry(slackSentryFilenamePattern(path)));
      const filter =
        patterns.length === 1
          ? `stack.filename:${patterns[0]}`
          : `stack.filename:[${patterns.join(", ")}]`;
      out.push({
        args: {
          query: `is:unresolved ${filter}`,
          statsPeriod,
          sort: "freq",
          limit: SLACK_REVIEW_PRODUCTION_SEARCH_LIMIT,
          ...(project ? { project } : {}),
          ...(org ? { org } : {}),
        },
        files: batch,
      });
    }
  }
  return out;
}

/** A Sentry issue as the prompt shows it. */
export interface SlackProductionIssue {
  shortId: string;
  title: string;
  culprit?: string;
  project?: string;
  events: number;
  users: number;
  lastSeen?: string;
  permalink?: string;
  /** The changed file it matched, when it can be told. */
  file?: string;
}

/** An incident.io incident that names a changed file, its module or the repo. */
export interface SlackProductionIncident {
  reference: string;
  name: string;
  summary?: string;
  status?: string;
  severity?: string;
  createdAt?: string;
  permalink?: string;
  /** What it named: a changed file, its directory, or the repo. */
  matched: string;
  /** The changed file it names, when it names one or its directory. */
  file?: string;
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function json(output: string): Record<string, unknown> | undefined {
  try {
    return rec(JSON.parse(output));
  } catch {
    return undefined;
  }
}

function stemOf(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  return name.replace(/\.[^.]+$/, "");
}

/** The changed file an issue's frame most likely sits in: metadata filename, then the culprit. */
function attribute(
  issue: { culprit?: string; metadata: Record<string, unknown>; title: string },
  files: readonly string[],
): string | undefined {
  const filename = text(issue.metadata.filename).replace(/^[a-z]+:\/\/\/?/i, "");
  const noExt = (path: string) => path.replace(/\.[^./]+$/, "");
  if (filename) {
    const hit = files
      .filter((path) => {
        const want = noExt(path).split("/");
        const have = noExt(filename).split("/");
        // The last two segments agree (dir/stem), or the stem for a root file.
        const n = Math.min(2, want.length, have.length);
        return n > 0 && want.slice(-n).join("/") === have.slice(-n).join("/");
      })
      .sort((a, b) => b.length - a.length)[0];
    if (hit) return hit;
  }
  const culprit = issue.culprit ?? "";
  for (const path of files) {
    const bare = noExt(path);
    const tail = bare.split("/").slice(-2).join("/");
    if (culprit.includes(tail) || culprit.includes(tail.replace(/\//g, "."))) return path;
  }
  for (const path of files) {
    const stem = stemOf(path);
    if (stem.length >= 4 && !GENERIC_TERMS.has(stem.toLowerCase()) && culprit.includes(stem))
      return path;
  }
  return files.length === 1 ? files[0] : undefined;
}

/**
 * Issues from `sentry_search` output (`{ issues: [...] }`, the compact shape the integrations
 * client returns), each attributed to the changed file it most likely matched. Undefined when the
 * output isn't that JSON.
 */
export function parseSlackSentryIssues(
  output: string,
  files: readonly string[],
): SlackProductionIssue[] | undefined {
  const body = json(output);
  if (!body || !Array.isArray(body.issues)) return undefined;
  const out: SlackProductionIssue[] = [];
  for (const row of body.issues) {
    const value = rec(row);
    const shortId = text(value.shortId) || text(value.id);
    const title = text(value.title);
    if (!shortId || !title) continue;
    const culprit = text(value.culprit);
    const project = text(value.project);
    const lastSeen = text(value.lastSeen);
    const permalink = text(value.permalink);
    const file = attribute({ culprit, metadata: rec(value.metadata), title }, files);
    out.push({
      shortId,
      title,
      ...(culprit ? { culprit } : {}),
      ...(project ? { project } : {}),
      events: num(value.count),
      users: num(value.userCount),
      ...(lastSeen ? { lastSeen } : {}),
      ...(permalink ? { permalink } : {}),
      ...(file ? { file } : {}),
    });
  }
  return out;
}

/** De-duplicate by short id (the busier copy wins), busiest first: events, then users. */
export function rankSlackProductionIssues(
  issues: readonly SlackProductionIssue[],
): SlackProductionIssue[] {
  const byId = new Map<string, SlackProductionIssue>();
  for (const row of issues) {
    const seen = byId.get(row.shortId);
    if (!seen || row.events > seen.events || (!seen.file && row.file)) {
      byId.set(row.shortId, seen && !row.file && seen.file ? { ...row, file: seen.file } : row);
    }
  }
  return [...byId.values()].sort(
    (a, b) => b.events - a.events || b.users - a.users || a.shortId.localeCompare(b.shortId),
  );
}

/** Events per changed file across its issues, and the files at or over `hotEvents`. */
export function slackProductionHotFiles(
  issues: readonly SlackProductionIssue[],
  hotEvents: number,
): { events: Record<string, number>; hot: string[] } {
  const events: Record<string, number> = {};
  for (const row of issues) {
    if (!row.file) continue;
    events[row.file] = (events[row.file] ?? 0) + row.events;
  }
  const hot = Object.entries(events)
    .filter(([, n]) => n >= hotEvents)
    .sort((a, b) => b[1] - a[1])
    .map(([path]) => path);
  return { events, hot };
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentions(haystack: string, term: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_])${escapeRe(term)}(?![A-Za-z0-9_])`, "i").test(haystack);
}

/** Terms an incident may use for a changed file: its name, stem and directory. */
function fileTerms(path: string): Array<{ term: string; kind: "file" | "module" }> {
  const parts = path.split("/").filter(Boolean);
  const name = parts.at(-1) ?? path;
  const stem = stemOf(path);
  const dir = parts.length > 1 ? parts.at(-2)! : "";
  const out: Array<{ term: string; kind: "file" | "module" }> = [{ term: name, kind: "file" }];
  const usable = (value: string) => value.length >= 4 && !GENERIC_TERMS.has(value.toLowerCase());
  if (usable(stem)) out.push({ term: stem, kind: "file" });
  if (usable(dir)) out.push({ term: dir, kind: "module" });
  return out;
}

/**
 * Incidents from `incidentio_search` output created within `lookbackDays` of `now` whose name or
 * summary names a changed file (its name or stem), its directory, or the repo, newest first, at
 * most `max`. Undefined when the output isn't that JSON.
 */
export function parseSlackProductionIncidents(
  output: string,
  input: {
    files: readonly string[];
    repo: string;
    lookbackDays: number;
    now: number;
    max: number;
  },
): SlackProductionIncident[] | undefined {
  const body = json(output);
  if (!body || !Array.isArray(body.incidents)) return undefined;
  const since = input.now - input.lookbackDays * 86_400_000;
  const repoTerm = input.repo.length >= 4 && !GENERIC_TERMS.has(input.repo.toLowerCase());
  const out: SlackProductionIncident[] = [];
  for (const row of body.incidents) {
    const value = rec(row);
    const name = text(value.name);
    const reference = text(value.reference) || text(value.id);
    if (!name || !reference) continue;
    const createdAt = text(value.created_at);
    const created = createdAt ? Date.parse(createdAt) : NaN;
    if (!Number.isFinite(created) || created < since || created > input.now + 3_600_000) continue;
    const summary = text(value.summary);
    const haystack = `${name}\n${summary}`;
    let matched = "";
    let file: string | undefined;
    for (const path of input.files) {
      const hit = fileTerms(path).find((row) => mentions(haystack, row.term));
      if (hit) {
        matched = hit.kind === "file" ? path : `${hit.term}/`;
        file = path;
        break;
      }
    }
    if (!matched && repoTerm && mentions(haystack, input.repo)) matched = input.repo;
    if (!matched) continue;
    const status = text(value.status);
    const severity = text(value.severity);
    const permalink = text(value.permalink);
    out.push({
      reference,
      name,
      ...(summary ? { summary } : {}),
      ...(status ? { status } : {}),
      ...(severity ? { severity } : {}),
      createdAt,
      ...(permalink ? { permalink } : {}),
      matched,
      ...(file ? { file } : {}),
    });
  }
  return out
    .sort((a, b) => Date.parse(b.createdAt!) - Date.parse(a.createdAt!))
    .slice(0, input.max);
}

/** "2h ago", "3d ago", "just now"; empty when `iso` doesn't parse. */
export function slackProductionAge(iso: string | undefined, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const mins = Math.max(0, Math.round((now - at) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** One line per issue: id, project, events and users in the window, last seen, title, file. */
export function formatSlackProductionIssue(
  issue: SlackProductionIssue,
  input: { lookbackDays: number; now: number; hot?: boolean },
): string {
  const where = issue.project ? ` (${issue.project})` : "";
  const counts = `${issue.events.toLocaleString("en-US")} ${issue.events === 1 ? "event" : "events"} / ${issue.users.toLocaleString("en-US")} ${issue.users === 1 ? "user" : "users"} in ${input.lookbackDays}d`;
  const age = slackProductionAge(issue.lastSeen, input.now);
  const culprit =
    issue.culprit && !issue.title.includes(issue.culprit)
      ? ` in ${oneLine(issue.culprit, 80)}`
      : "";
  return [
    `${issue.shortId}${where} ${counts}${age ? `, last seen ${age}` : ""}`,
    `${oneLine(issue.title, 160)}${culprit}`,
    issue.file ? `${issue.file}${input.hot ? " (hot)" : ""}` : "",
  ]
    .filter(Boolean)
    .join(" — ");
}

/** One line per incident: reference, status and severity, age, name, what it named. */
export function formatSlackProductionIncident(
  incident: SlackProductionIncident,
  now: number,
): string {
  const meta = [incident.status, incident.severity].filter(Boolean).join(", ");
  const age = slackProductionAge(incident.createdAt, now);
  const summary = incident.summary ? `: ${oneLine(incident.summary, 160)}` : "";
  return `${incident.reference}${meta ? ` (${meta})` : ""}${age ? ` ${age}` : ""} — ${oneLine(incident.name, 120)}${summary} — names ${incident.matched}`;
}

/**
 * The "Production context" section: an instruction, then the Sentry issues and incidents fenced as
 * untrusted data, one line each, cut to `maxChars`. Empty with nothing to show.
 */
export function buildSlackReviewProduction(input: {
  issues: readonly SlackProductionIssue[];
  incidents: readonly SlackProductionIncident[];
  hotFiles: readonly string[];
  lookbackDays: number;
  now: number;
  maxChars?: number;
  /** Datadog services the change touches (`productionContext.datadog`). */
  datadog?: readonly SlackProductionDatadogService[];
  /** PagerDuty services the change touches (`productionContext.pagerduty`). */
  pagerduty?: readonly SlackProductionPagerDutyService[];
  /** Incidents shown per PagerDuty service. Default 5. */
  maxItems?: number;
}): string {
  const { issues, incidents, lookbackDays, now } = input;
  const datadog = input.datadog ?? [];
  const pagerduty = input.pagerduty ?? [];
  if (!issues.length && !incidents.length && !datadog.length && !pagerduty.length) return "";
  const max = input.maxChars ?? SLACK_REVIEW_PRODUCTION_CHARS;
  const hot = new Set(input.hotFiles);
  // Service status first: it is short, and an alert matters more than the busiest issue.
  const services = slackProductionServiceLines({
    datadog,
    pagerduty,
    lookbackDays,
    now,
    maxItems: input.maxItems ?? 5,
  });
  const lines: string[] = [...services.lines];
  if (issues.length) {
    if (lines.length) lines.push("");
    lines.push(
      `Unresolved Sentry issues with a stack frame in a changed file (last ${lookbackDays} days, busiest first):`,
    );
    for (const row of issues) {
      lines.push(
        `- ${formatSlackProductionIssue(row, { lookbackDays, now, hot: Boolean(row.file && hot.has(row.file)) })}`,
      );
    }
  }
  if (incidents.length) {
    if (lines.length) lines.push("");
    lines.push(`incident.io incidents in the last ${lookbackDays} days that name this code:`);
    for (const row of incidents) lines.push(`- ${formatSlackProductionIncident(row, now)}`);
  }
  // Whole lines only: drop from the end until it fits.
  let body = lines.join("\n");
  while (body.length > max && lines.length > 2) {
    lines.pop();
    body = `${lines.join("\n")}\n…`;
  }
  if (body.length > max) body = `${body.slice(0, max - 1)}…`;
  const hotNote = hot.size
    ? ` Hot files (at least this many errors in production): ${[...hot].join(", ")}; review changes there with extra care.`
    : "";
  const sources = [
    issues.length || (!datadog.length && !pagerduty.length) ? "Sentry" : "",
    incidents.length || (!datadog.length && !pagerduty.length) ? "incident.io" : "",
    datadog.length ? "Datadog" : "",
    pagerduty.length ? "PagerDuty" : "",
  ].filter(Boolean);
  const serviceNote = services.instruction ? ` ${services.instruction}` : "";
  return [
    `Production context for the changed files (${sources.join(", ")}): what this code does in production now. Check whether the change fixes, worsens or touches a failing path listed here, and name the issue id or incident in a finding when it is relevant. Don't raise a finding only because an error or incident exists.${hotNote}${serviceNote}`,
    wrapUntrusted({
      kind: "tool-output",
      source: "production-context",
      text: body,
      maxBytes: max + 200,
    }),
  ].join("\n");
}

/** Trace note: "Production context: 3 Sentry issues (2 hot files), 1 incident". */
export function formatSlackProductionNote(input: {
  /** Undefined: Sentry wasn't searched. */
  issues?: number;
  hotFiles: number;
  /** Undefined: incident.io wasn't searched. */
  incidents?: number;
  /** More bits (Datadog, PagerDuty: `formatSlackProductionServicesNote`). */
  extra?: readonly string[];
}): string {
  const bits: string[] = [];
  if (input.issues !== undefined) {
    bits.push(
      `${reviewPlural(input.issues, "Sentry issue")}${input.hotFiles ? ` (${reviewPlural(input.hotFiles, "hot file")})` : ""}`,
    );
  }
  if (input.incidents !== undefined) bits.push(reviewPlural(input.incidents, "incident"));
  bits.push(...(input.extra ?? []));
  return `Production context: ${bits.join(", ") || "nothing searched"}`;
}

/**
 * Usage line bit: "prod: 3 issues, 1 incident, 1 alerting monitor, 2 PagerDuty incidents (1 open)"
 * (empty with nothing), "🔥 hot" when strict mode applied.
 */
export function formatSlackProductionUsage(input: {
  issues: number;
  incidents: number;
  strict?: boolean;
  /** Datadog monitors alerting now on the touched services. */
  alerting?: number;
  /** PagerDuty incidents on the touched services in the window, and how many are open. */
  pages?: number;
  openPages?: number;
}): string {
  const bits = [
    input.issues ? reviewPlural(input.issues, "issue") : "",
    input.incidents ? reviewPlural(input.incidents, "incident") : "",
    input.alerting ? reviewPlural(input.alerting, "alerting monitor") : "",
    input.pages
      ? `${reviewPlural(input.pages, "PagerDuty incident")}${input.openPages ? ` (${input.openPages} open)` : ""}`
      : "",
  ].filter(Boolean);
  if (!bits.length && !input.strict) return "";
  return [bits.length ? `prod: ${bits.join(", ")}` : "", input.strict ? "🔥 hot" : ""]
    .filter(Boolean)
    .join(" · ");
}

const FLOOR_RANK: Record<SlackReviewSeverity, number> = { blocker: 3, major: 2, minor: 1, nit: 0 };

/** The reviewer settings strict-on-hot can raise. */
export type SlackProductionStrictFields = Pick<
  SlackReviewer,
  "minSeverity" | "verifyFindings" | "verifyScope" | "proveFindings"
>;

/**
 * Stricter settings for a review of hot code (`strictOnHot`): the severity floor down to `minor`
 * (unless the request set a floor, or it is already lower), every finding double-checked, and with
 * `proveFindings` on, as many findings tried as it allows (5). Never makes anything less strict;
 * proving stays off when it is off, since it needs a container. `raised` says what changed, for
 * the trace; empty when nothing did.
 */
export function slackProductionStrictSettings(
  reviewer: SlackProductionStrictFields,
  opts: { requestFloor?: boolean } = {},
): { patch: Partial<SlackProductionStrictFields>; raised: string[] } {
  const patch: Partial<SlackProductionStrictFields> = {};
  const raised: string[] = [];
  if (!opts.requestFloor && FLOOR_RANK[reviewer.minSeverity] > FLOOR_RANK.minor) {
    patch.minSeverity = "minor";
    raised.push(`floor ${reviewer.minSeverity} → minor`);
  }
  if (!reviewer.verifyFindings || reviewer.verifyScope !== "all") {
    patch.verifyFindings = true;
    patch.verifyScope = "all";
    raised.push("double-check every finding");
  }
  if (reviewer.proveFindings.enabled && reviewer.proveFindings.maxFindings < 5) {
    patch.proveFindings = { ...reviewer.proveFindings, maxFindings: 5 };
    raised.push(`prove up to 5 findings (was ${reviewer.proveFindings.maxFindings})`);
  }
  return { patch, raised };
}

/** A floor function that never lets a finding's floor sit above `minor` (unless the request set one). */
export function slackProductionStrictFloor(
  floorFor: (path: string) => SlackReviewSeverity,
): (path: string) => SlackReviewSeverity {
  return (path) => {
    const floor = floorFor(path);
    return FLOOR_RANK[floor] > FLOOR_RANK.minor ? "minor" : floor;
  };
}
