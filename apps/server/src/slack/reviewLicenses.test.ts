import { describe, expect, it } from "vitest";
import {
  analyzeSlackDependencyChanges,
  SLACK_REVIEW_DEPENDENCY_LICENSES_DEFAULT,
  type PullFile,
} from "@locus/shared";
import {
  LICENSE_CACHE_TTL_MS,
  lookupDependencyLicenses,
  type LicenseCacheEntry,
} from "./reviewLicenses.js";
import { runModelFreeChecks } from "./reviewDeps.js";

const policy = { ...SLACK_REVIEW_DEPENDENCY_LICENSES_DEFAULT, enabled: true };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A lockfile adding the given npm packages, with an optional licence line each. */
function npmLock(rows: Array<{ name: string; version: string; license?: string }>): PullFile {
  const lines = ["@@ -1,0 +1,40 @@"];
  for (const row of rows) {
    lines.push(`+    "node_modules/${row.name}": {`, `+      "version": "${row.version}",`);
    if (row.license) lines.push(`+      "license": "${row.license}"`);
    lines.push("+    },");
  }
  return { path: "package-lock.json", status: "modified", patch: lines.join("\n") };
}

const CARGO: PullFile = {
  path: "Cargo.lock",
  status: "modified",
  patch: ["@@ -1,2 +1,6 @@", "+[[package]]", '+name = "gpl-crate"', '+version = "0.3.1"'].join(
    "\n",
  ),
};

const PYPI: PullFile = {
  path: "requirements.txt",
  status: "modified",
  patch: ["@@ -1,1 +1,2 @@", " flask==3.0.0", "+agpl-thing==2.1.0"].join("\n"),
};

describe("lookupDependencyLicenses", () => {
  it("uses the lockfile licence without a request", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return json({});
    }) as unknown as typeof fetch;
    const report = analyzeSlackDependencyChanges([
      npmLock([
        { name: "ok-pkg", version: "1.0.0", license: "MIT" },
        { name: "bad-pkg", version: "2.0.0", license: "GPL-3.0-only" },
      ]),
    ]);
    const result = await lookupDependencyLicenses(report, policy, {
      fetch: fetchImpl,
      cache: new Map(),
    });
    expect(calls).toBe(0);
    expect(result.fetched).toBe(0);
    expect(result.note).toBeUndefined();
    expect(result.licenses.map((row) => [row.name, row.source, row.status])).toEqual([
      ["bad-pkg", "lockfile", "violation"],
      ["ok-pkg", "lockfile", "ok"],
    ]);
  });

  it("asks each ecosystem's registry when the lockfile has no licence", async () => {
    const calls: Array<{ url: string; ua?: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ua: (init?.headers as Record<string, string>)["user-agent"] });
      if (url.includes("registry.npmjs.org")) return json({ license: "ISC" });
      if (url.includes("crates.io")) return json({ version: { license: "GPL-2.0 OR MIT" } });
      if (url.includes("pypi.org")) return json({ info: { license_expression: "AGPL-3.0-only" } });
      return json({}, 500);
    }) as unknown as typeof fetch;
    const report = analyzeSlackDependencyChanges([
      npmLock([{ name: "@scope/thing", version: "1.2.3" }]),
      CARGO,
      PYPI,
    ]);
    const result = await lookupDependencyLicenses(report, policy, {
      fetch: fetchImpl,
      cache: new Map(),
    });
    expect(calls.map((row) => row.url).sort()).toEqual([
      "https://crates.io/api/v1/crates/gpl-crate/0.3.1",
      "https://pypi.org/pypi/agpl-thing/2.1.0/json",
      "https://registry.npmjs.org/@scope%2Fthing/1.2.3",
    ]);
    expect(calls.every((row) => row.ua?.startsWith("locus-review"))).toBe(true);
    const byName = Object.fromEntries(result.licenses.map((row) => [row.name, row]));
    expect(byName["@scope/thing"]).toMatchObject({
      source: "registry",
      status: "ok",
      license: "ISC",
    });
    expect(byName["gpl-crate"]).toMatchObject({ status: "ok", expression: "GPL-2.0 OR MIT" });
    expect(byName["agpl-thing"]).toMatchObject({
      status: "violation",
      offending: ["AGPL-3.0-only (denied: AGPL-*)"],
      path: "requirements.txt",
      line: 2,
    });
    expect(result.fetched).toBe(3);
  });

  it("reports a package the registry gives no licence for as unknown", async () => {
    const fetchImpl = (async () => json({ name: "x" })) as unknown as typeof fetch;
    const report = analyzeSlackDependencyChanges([npmLock([{ name: "x", version: "1.0.0" }])]);
    const result = await lookupDependencyLicenses(report, policy, {
      fetch: fetchImpl,
      cache: new Map(),
    });
    expect(result.licenses).toMatchObject([{ name: "x", status: "unknown", source: "registry" }]);
  });

  it("caches answers for a day", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return json({ license: "MIT" });
    }) as unknown as typeof fetch;
    const cache = new Map<string, LicenseCacheEntry>();
    let clock = 1_000;
    const report = analyzeSlackDependencyChanges([npmLock([{ name: "a", version: "1.0.0" }])]);
    const opts = { fetch: fetchImpl, cache, now: () => clock };
    await lookupDependencyLicenses(report, policy, opts);
    const again = await lookupDependencyLicenses(report, policy, opts);
    expect(calls).toBe(1);
    expect(again.fetched).toBe(0);
    expect(again.licenses[0]).toMatchObject({ status: "ok", source: "registry" });
    clock += LICENSE_CACHE_TTL_MS + 1;
    await lookupDependencyLicenses(report, policy, opts);
    expect(calls).toBe(2);
  });

  it("caps lookups per review and says how many weren't checked", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return json({ license: "MIT" });
    }) as unknown as typeof fetch;
    const rows = Array.from({ length: 5 }, (_, i) => ({ name: `p${i}`, version: "1.0.0" }));
    const report = analyzeSlackDependencyChanges([npmLock(rows)]);
    const result = await lookupDependencyLicenses(
      report,
      { ...policy, maxLookups: 2 },
      { fetch: fetchImpl, cache: new Map() },
    );
    expect(calls).toBe(2);
    expect(result.licenses).toHaveLength(2);
    expect(result.note).toBe("Licence check: 3 packages not checked: 3 over the 2-lookup cap");
  });

  it("turns failures and timeouts into a note, never a throw", async () => {
    const failing = (async (url: string) => {
      if (url.includes("/a/")) throw new Error("offline");
      if (url.includes("/b/")) return json({}, 503);
      return json({}, 404);
    }) as unknown as typeof fetch;
    const report = analyzeSlackDependencyChanges([
      npmLock([
        { name: "a", version: "1.0.0" },
        { name: "b", version: "1.0.0" },
        { name: "c", version: "1.0.0" },
      ]),
    ]);
    const result = await lookupDependencyLicenses(report, policy, {
      fetch: failing,
      cache: new Map(),
    });
    expect(result.licenses).toEqual([]);
    expect(result.note).toMatch(/^Licence check: 3 packages not checked: 3 lookups failed/);

    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
      })) as unknown as typeof fetch;
    const slow = await lookupDependencyLicenses(report, policy, {
      fetch: hanging,
      cache: new Map(),
      timeoutMs: 20,
    });
    expect(slow.licenses).toEqual([]);
    expect(slow.note).toContain("3 packages not checked");
  });
});

describe("runModelFreeChecks with dependencyLicenses", () => {
  const reviewer = {
    secretScan: false,
    dependencyCheck: true,
    dependencyAdvisories: false,
    dependencyLicenses: policy,
  };
  const files = [npmLock([{ name: "bad", version: "1.0.0", license: "SSPL-1.0" }])];

  it("adds findings, context lines, notes and the run summary", async () => {
    const checks = await runModelFreeChecks(reviewer, files, {
      licenses: (report, p) => lookupDependencyLicenses(report, p, { cache: new Map() }),
    });
    expect(checks.licenses).toHaveLength(1);
    expect(checks.licenseFindings).toMatchObject([
      { path: "package-lock.json", line: 2, severity: "major", category: "security" },
    ]);
    expect(checks.dependencySection).toContain("- licence: bad 1.0.0 is SSPL-1.0");
    expect(checks.dependencySection).toContain("Known vulnerabilities and licence issues");
    expect(checks.dependencySummary?.licenses).toMatchObject({ checked: 1, violations: 1 });
    expect(checks.notes).toEqual([
      "Dependency check: 1 change in package-lock.json; licences: 1 checked, 1 not accepted, 0 unknown",
      "Licence not accepted: bad 1.0.0 (lockfile: SSPL-1.0)",
    ]);
  });

  it("does nothing when off, and survives a lookup that throws", async () => {
    let called = 0;
    const off = await runModelFreeChecks(
      { ...reviewer, dependencyLicenses: { ...policy, enabled: false } },
      files,
      {
        licenses: async () => {
          called++;
          return { licenses: [], fetched: 0 };
        },
      },
    );
    expect(called).toBe(0);
    expect(off.licenseFindings).toEqual([]);
    expect(off.dependencySummary?.licenses).toBeUndefined();
    const broken = await runModelFreeChecks(reviewer, files, {
      licenses: async () => {
        throw new Error("boom");
      },
    });
    expect(broken.licenseFindings).toEqual([]);
    expect(broken.notes).toContain("Licence check failed: boom");
    expect(broken.dependencySection).toContain("Licence check failed: boom");
  });
});
