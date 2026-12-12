/**
 * Model-free checks before a review: the dependency changes in manifests and lockfiles (with an
 * OSV advisory lookup) and the secret scan. Neither ever fails a review.
 */
import {
  analyzeSlackDependencyChanges,
  buildSlackDependencyContext,
  formatSlackDependencyForge,
  slackLicenseContextLines,
  slackLicenseFindings,
  summarizeSlackLicenses,
  type SlackDependencyLicense,
  parseSlackOsvBatch,
  scanSlackReviewSecrets,
  slackDependencyOsvQueries,
  slackDependencyReportHasNews,
  slackOsvDetail,
  summarizeSlackDependencies,
  SLACK_DEPENDENCY_OSV_DETAILS_MAX,
  type GitForgeAccount,
  type PullFile,
  type SlackDependencyAdvisory,
  type SlackDependencyReport,
  type SlackDependencySummary,
  type SlackReviewComment,
  type SlackReviewer,
  type SlackSecretHit,
} from "@locus/shared";
import { errorText } from "./reviewerHelpers.js";
import { lookupDependencyLicenses, type LicenseLookupResult } from "./reviewLicenses.js";

export const OSV_API = "https://api.osv.dev/v1";
/** The whole OSV lookup, batch and advisory reads together. */
export const OSV_TIMEOUT_MS = 8_000;

export interface OsvLookupResult {
  advisories: SlackDependencyAdvisory[];
  /** The lookup ran to an answer. */
  checked: boolean;
  /** Why it didn't, for the trace. */
  note?: string;
}

/**
 * Known vulnerabilities in the versions a PR adds: one `querybatch` call, then the full advisory
 * for at most `SLACK_DEPENDENCY_OSV_DETAILS_MAX` hits (for severity and the fixed version). A
 * failed or slow lookup returns no advisories and a note.
 */
export async function lookupOsvAdvisories(
  report: SlackDependencyReport,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<OsvLookupResult> {
  const queries = slackDependencyOsvQueries(report);
  if (!queries.length) return { advisories: [], checked: false };
  const doFetch = opts.fetch ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? OSV_TIMEOUT_MS);
  try {
    const res = await doFetch(`${OSV_API}/querybatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queries }),
      signal,
    });
    if (!res.ok)
      return { advisories: [], checked: false, note: `OSV lookup failed: HTTP ${res.status}` };
    const ids = parseSlackOsvBatch(await res.json(), queries.length);
    const advisories: SlackDependencyAdvisory[] = [];
    const reads: Array<Promise<void>> = [];
    for (const [i, list] of ids.entries()) {
      const query = queries[i]!;
      const change = report.changes.find(
        (row) => row.ecosystem === query.package.ecosystem && row.name === query.package.name,
      );
      for (const id of list) {
        const advisory: SlackDependencyAdvisory = {
          ecosystem: query.package.ecosystem,
          name: query.package.name,
          version: query.version,
          id,
          severity: "major",
          path: change?.path ?? "",
          ...(change?.line ? { line: change.line } : {}),
        };
        advisories.push(advisory);
        if (reads.length >= SLACK_DEPENDENCY_OSV_DETAILS_MAX) continue;
        reads.push(
          doFetch(`${OSV_API}/vulns/${encodeURIComponent(id)}`, { signal })
            .then(async (detail) => {
              if (!detail.ok) return;
              Object.assign(advisory, slackOsvDetail(await detail.json(), query.package.name));
            })
            .catch(() => undefined),
        );
      }
    }
    await Promise.all(reads);
    return { advisories, checked: true };
  } catch (err) {
    return { advisories: [], checked: false, note: `OSV lookup failed: ${errorText(err)}` };
  }
}

export interface ModelFreeChecks {
  secretHits: SlackSecretHit[];
  dependencies: SlackDependencyReport | undefined;
  advisories: SlackDependencyAdvisory[];
  /** Licences of added and upgraded packages (`dependencyLicenses`), judged. */
  licenses: SlackDependencyLicense[];
  /** One finding per licence issue under the reviewer's policy. */
  licenseFindings: SlackReviewComment[];
  dependencySummary: SlackDependencySummary | undefined;
  /** Fenced context section for the model, or empty. */
  dependencySection: string;
  /** Trace notes. */
  notes: string[];
}

/** Run the secret scan and the dependency check the reviewer has on, over every PR file. */
export async function runModelFreeChecks(
  reviewer: Pick<SlackReviewer, "secretScan" | "dependencyCheck" | "dependencyAdvisories"> &
    Partial<Pick<SlackReviewer, "dependencyLicenses">>,
  files: PullFile[],
  opts: {
    osv?: typeof lookupOsvAdvisories;
    licenses?: typeof lookupDependencyLicenses;
    fetch?: typeof fetch;
  } = {},
): Promise<ModelFreeChecks> {
  const notes: string[] = [];
  const secretHits = reviewer.secretScan ? scanSlackReviewSecrets(files) : [];
  if (secretHits.length) {
    notes.push(
      `Secret scan: ${secretHits.map((hit) => `${hit.kind} at ${hit.path}:${hit.line} (${hit.masked})`).join("; ")}`,
    );
  }
  const report = reviewer.dependencyCheck ? analyzeSlackDependencyChanges(files) : undefined;
  if (!report || !slackDependencyReportHasNews(report)) {
    return {
      secretHits,
      dependencies: undefined,
      advisories: [],
      licenses: [],
      licenseFindings: [],
      dependencySummary: undefined,
      dependencySection: "",
      notes,
    };
  }
  const policy = reviewer.dependencyLicenses?.enabled ? reviewer.dependencyLicenses : undefined;
  // The licence lookups run alongside the OSV one.
  const licensing: Promise<LicenseLookupResult | undefined> = policy
    ? (opts.licenses ?? lookupDependencyLicenses)(report, policy, {
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      }).catch((err: unknown) => ({
        licenses: [],
        fetched: 0,
        note: `Licence check failed: ${errorText(err)}`,
      }))
    : Promise.resolve(undefined);
  let lookup: OsvLookupResult = { advisories: [], checked: false };
  if (reviewer.dependencyAdvisories) {
    lookup = await (opts.osv ?? lookupOsvAdvisories)(report, {
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    }).catch((err: unknown) => ({
      advisories: [],
      checked: false,
      note: `OSV lookup failed: ${errorText(err)}`,
    }));
    if (lookup.note) notes.push(lookup.note);
  }
  const licensed = await licensing;
  const licenses = licensed?.licenses ?? [];
  if (licensed?.note) notes.push(licensed.note);
  const summary = summarizeSlackDependencies(report, lookup.advisories, lookup.checked);
  if (policy && licensed) summary.licenses = summarizeSlackLicenses(licenses, policy);
  notes.push(
    `Dependency check: ${report.changes.length} change${report.changes.length === 1 ? "" : "s"} in ${report.files.join(", ")}${lookup.checked ? `; OSV: ${lookup.advisories.length} known vulnerabilit${lookup.advisories.length === 1 ? "y" : "ies"}` : ""}${summary.licenses ? `; licences: ${summary.licenses.checked} checked, ${summary.licenses.violations} not accepted, ${summary.licenses.unknown} unknown` : ""}`,
  );
  for (const row of licenses) {
    if (row.status === "ok") continue;
    notes.push(
      `Licence ${row.status === "violation" ? "not accepted" : "unknown"}: ${row.name}${row.version ? ` ${row.version}` : ""} (${row.source}${row.license ? `: ${row.license.slice(0, 80)}` : ""})`,
    );
  }
  return {
    secretHits,
    dependencies: report,
    advisories: lookup.advisories,
    licenses,
    licenseFindings: policy ? slackLicenseFindings(licenses, policy) : [],
    dependencySummary: summary,
    dependencySection: buildSlackDependencyContext(
      report,
      lookup.advisories,
      reviewer.dependencyAdvisories && !lookup.checked && lookup.note
        ? "The advisory lookup failed: vulnerabilities weren't checked."
        : "",
      policy ? slackLicenseContextLines(licenses, policy, licensed?.note ?? "") : [],
    ),
    notes,
  };
}

/** The "Dependency changes" section of the forge review, collapsed where the forge renders HTML. */
export function dependencyForgeSection(
  run: { checks: Pick<ModelFreeChecks, "dependencies" | "advisories"> },
  account: Pick<GitForgeAccount, "kind">,
): string[] {
  const style = account.kind === "github" || account.kind === "gitlab" ? "details" : "plain";
  const text = formatSlackDependencyForge(run.checks.dependencies, run.checks.advisories, style);
  return text ? [text] : [];
}
