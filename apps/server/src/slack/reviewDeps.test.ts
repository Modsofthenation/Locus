import { describe, expect, it } from "vitest";
import { analyzeSlackDependencyChanges } from "@locus/shared";
import {
  dependencyForgeSection,
  lookupOsvAdvisories,
  OSV_API,
  runModelFreeChecks,
} from "./reviewDeps.js";

const LOCK = {
  path: "package-lock.json",
  status: "modified" as const,
  patch: [
    "@@ -10,3 +10,3 @@",
    '     "node_modules/lodash": {',
    '-      "version": "4.17.15",',
    '+      "version": "4.17.20",',
  ].join("\n"),
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("lookupOsvAdvisories", () => {
  it("queries the batch endpoint, then reads each advisory for severity and the fixed version", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url.endsWith("/querybatch")) return json({ results: [{ vulns: [{ id: "GHSA-1" }] }] });
      return json({
        summary: "Prototype pollution",
        database_specific: { severity: "CRITICAL" },
        affected: [{ package: { name: "lodash" }, ranges: [{ events: [{ fixed: "4.17.21" }] }] }],
      });
    }) as unknown as typeof fetch;
    const report = analyzeSlackDependencyChanges([LOCK]);
    const result = await lookupOsvAdvisories(report, { fetch: fetchImpl });
    expect(calls).toEqual([
      {
        url: `${OSV_API}/querybatch`,
        body: { queries: [{ package: { name: "lodash", ecosystem: "npm" }, version: "4.17.20" }] },
      },
      { url: `${OSV_API}/vulns/GHSA-1` },
    ]);
    expect(result).toEqual({
      checked: true,
      advisories: [
        {
          ecosystem: "npm",
          name: "lodash",
          version: "4.17.20",
          id: "GHSA-1",
          severity: "blocker",
          summary: "Prototype pollution",
          fixed: "4.17.21",
          path: "package-lock.json",
          line: 11,
        },
      ],
    });
  });

  it("keeps an advisory at major when its details can't be read", async () => {
    const fetchImpl = (async (url: string) =>
      url.endsWith("/querybatch")
        ? json({ results: [{ vulns: [{ id: "GHSA-1" }] }] })
        : json({}, 500)) as unknown as typeof fetch;
    const result = await lookupOsvAdvisories(analyzeSlackDependencyChanges([LOCK]), {
      fetch: fetchImpl,
    });
    expect(result.advisories[0]).toMatchObject({ id: "GHSA-1", severity: "major" });
  });

  it("never throws: an HTTP error or a timeout is a note", async () => {
    const report = analyzeSlackDependencyChanges([LOCK]);
    const failing = (async () => json({}, 503)) as unknown as typeof fetch;
    expect(await lookupOsvAdvisories(report, { fetch: failing })).toEqual({
      advisories: [],
      checked: false,
      note: "OSV lookup failed: HTTP 503",
    });
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
      })) as unknown as typeof fetch;
    const slow = await lookupOsvAdvisories(report, { fetch: hanging, timeoutMs: 20 });
    expect(slow.checked).toBe(false);
    expect(slow.note).toContain("OSV lookup failed");
  });

  it("makes no call without a resolved version", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return json({});
    }) as unknown as typeof fetch;
    const report = analyzeSlackDependencyChanges([
      {
        path: "package.json",
        status: "modified",
        patch: ["@@ -1,2 +1,2 @@", '   "dependencies": {', '+    "zod": "^3.0.0"'].join("\n"),
      },
    ]);
    expect(await lookupOsvAdvisories(report, { fetch: fetchImpl })).toEqual({
      advisories: [],
      checked: false,
    });
    expect(calls).toBe(0);
  });
});

describe("runModelFreeChecks", () => {
  it("runs only what the reviewer has on", async () => {
    let looked = 0;
    const osv = async () => {
      looked++;
      return { advisories: [], checked: true };
    };
    const off = await runModelFreeChecks(
      { secretScan: false, dependencyCheck: false, dependencyAdvisories: true },
      [LOCK],
      { osv },
    );
    expect(off).toMatchObject({ secretHits: [], dependencySection: "", notes: [] });
    const noOsv = await runModelFreeChecks(
      { secretScan: true, dependencyCheck: true, dependencyAdvisories: false },
      [LOCK],
      { osv },
    );
    expect(looked).toBe(0);
    expect(noOsv.dependencySummary).toMatchObject({ upgraded: 1 });
    expect(noOsv.dependencySummary!.advisoriesChecked).toBeUndefined();
    expect(noOsv.notes).toEqual(["Dependency check: 1 change in package-lock.json"]);
    const on = await runModelFreeChecks(
      { secretScan: true, dependencyCheck: true, dependencyAdvisories: true },
      [LOCK],
      { osv },
    );
    expect(looked).toBe(1);
    expect(on.notes).toEqual([
      "Dependency check: 1 change in package-lock.json; OSV: 0 known vulnerabilities",
    ]);
    expect(dependencyForgeSection({ checks: on }, { kind: "bitbucket" })[0]).toMatch(
      /^\*\*Dependency changes/,
    );
  });

  it("tells the model when the advisory lookup failed", async () => {
    const checks = await runModelFreeChecks(
      { secretScan: true, dependencyCheck: true, dependencyAdvisories: true },
      [LOCK],
      { osv: async () => ({ advisories: [], checked: false, note: "OSV lookup failed: offline" }) },
    );
    expect(checks.notes[0]).toBe("OSV lookup failed: offline");
    expect(checks.dependencySection).toContain("vulnerabilities weren't checked");
  });
});
