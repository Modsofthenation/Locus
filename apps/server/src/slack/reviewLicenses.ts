/**
 * Licence check (`dependencyLicenses`): the licence of each package a PR adds or upgrades, from
 * the lockfile when it carries one, else from the package's registry (npm, PyPI, crates.io,
 * RubyGems; Go isn't checked). Lookups share one timeout, run a few at a time, are capped per
 * review and cached for a day. Never fails a review: a failed lookup is a note.
 */
import {
  judgeSlackLicense,
  slackLicenseFromRegistry,
  slackLicenseRegistryUrl,
  slackLicenseTargets,
  type SlackDependencyLicense,
  type SlackDependencyReport,
  type SlackLicenseTarget,
  type SlackReviewDependencyLicenses,
} from "@locus/shared";
import { errorText } from "./reviewerHelpers.js";

/** All licence lookups of one review together. */
export const LICENSE_TIMEOUT_MS = 8_000;
/** Lookups in flight at once. */
export const LICENSE_CONCURRENCY = 6;
/** How long a registry answer is reused. */
export const LICENSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Packages kept in the cache. */
export const LICENSE_CACHE_MAX = 500;

export interface LicenseCacheEntry {
  /** What the registry gave (undefined: it lists none). */
  license?: string;
  at: number;
}

/** Shared across reviews in this process. Tests pass their own. */
const defaultCache = new Map<string, LicenseCacheEntry>();

export interface LicenseLookupResult {
  licenses: SlackDependencyLicense[];
  /** Why some packages weren't checked, for the trace and the model. */
  note?: string;
  /** Registry requests made (cache hits and lockfile licences excluded). */
  fetched: number;
}

function cacheKey(target: SlackLicenseTarget): string {
  return `${target.ecosystem}:${target.name.toLowerCase()}@${target.version ?? "latest"}`;
}

/**
 * Find and judge the licence of each added or upgraded package. A package the lockfile gives a
 * licence for is never looked up; at most `policy.maxLookups` registry reads per review.
 */
export async function lookupDependencyLicenses(
  report: SlackDependencyReport,
  policy: SlackReviewDependencyLicenses,
  opts: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    cache?: Map<string, LicenseCacheEntry>;
    now?: () => number;
  } = {},
): Promise<LicenseLookupResult> {
  const doFetch = opts.fetch ?? fetch;
  const cache = opts.cache ?? defaultCache;
  const now = opts.now ?? Date.now;
  const targets = slackLicenseTargets(report);
  const licenses: SlackDependencyLicense[] = [];
  const queue: SlackLicenseTarget[] = [];
  for (const target of targets) {
    if (target.license) {
      licenses.push(judgeSlackLicense(target, target.license, "lockfile", policy));
      continue;
    }
    const hit = cache.get(cacheKey(target));
    if (hit && now() - hit.at < LICENSE_CACHE_TTL_MS) {
      licenses.push(judgeSlackLicense(target, hit.license, "registry", policy));
      continue;
    }
    queue.push(target);
  }
  const capped = queue.slice(0, policy.maxLookups);
  const skipped = queue.length - capped.length;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? LICENSE_TIMEOUT_MS);
  let failed = 0;
  let succeeded = 0;
  let lastError = "";
  let fetched = 0;
  const one = async (target: SlackLicenseTarget) => {
    const url = slackLicenseRegistryUrl(target);
    if (!url) {
      failed++;
      lastError = `no registry URL for ${target.name}`;
      return;
    }
    try {
      fetched++;
      const res = await doFetch(url, {
        headers: {
          accept: "application/json",
          // crates.io refuses requests without a User-Agent.
          "user-agent": "locus-review (dependency licence check)",
        },
        signal,
      });
      if (res.status === 404) {
        // No such version on the registry: nothing to judge, not a licence problem.
        failed++;
        lastError = `${target.name}: not found on the registry`;
        return;
      }
      if (!res.ok) {
        failed++;
        lastError = `HTTP ${res.status}`;
        return;
      }
      const license = slackLicenseFromRegistry(target.ecosystem, await res.json());
      cache.set(cacheKey(target), { ...(license ? { license } : {}), at: now() });
      while (cache.size > LICENSE_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      licenses.push(judgeSlackLicense(target, license, "registry", policy));
      succeeded++;
    } catch (err) {
      failed++;
      lastError = errorText(err);
    }
  };
  let next = 0;
  const worker = async () => {
    while (next < capped.length && !signal.aborted) {
      const target = capped[next++]!;
      await one(target);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(LICENSE_CONCURRENCY, capped.length) }, () => worker()),
  );
  const unreached = capped.length - succeeded - failed;
  const notChecked = failed + unreached + skipped;
  const parts = [
    failed ? `${failed} lookup${failed === 1 ? "" : "s"} failed (${lastError})` : "",
    unreached ? `${unreached} timed out` : "",
    skipped ? `${skipped} over the ${policy.maxLookups}-lookup cap` : "",
  ].filter(Boolean);
  // Keep the report's order (most notable changes first).
  const order = new Map(targets.map((row, i) => [cacheKey(row), i]));
  licenses.sort((a, b) => (order.get(cacheKey(a)) ?? 0) - (order.get(cacheKey(b)) ?? 0));
  return {
    licenses,
    fetched,
    ...(parts.length
      ? {
          note: `Licence check: ${notChecked} package${notChecked === 1 ? "" : "s"} not checked: ${parts.join("; ")}`,
        }
      : {}),
  };
}
