import { describe, expect, it } from "vitest";
import {
  analyzeSlackDependencyChanges,
  buildSlackDependencyContext,
  compareSlackVersions,
  formatSlackDependencyForge,
  formatSlackDependencyNote,
  parseSlackOsvBatch,
  slackDependencyFindings,
  slackDependencyOsvQueries,
  slackOsvDetail,
  slackOsvSeverity,
  slackTyposquatOf,
  summarizeSlackDependencies,
  type SlackDependencyAdvisory,
} from "./slackReviewDeps.js";

function file(path: string, patch: string[]) {
  return { path, status: "modified" as const, patch: patch.join("\n") };
}

const brief = (report: ReturnType<typeof analyzeSlackDependencyChanges>) =>
  report.changes.map(
    (row) =>
      `${row.kind} ${row.ecosystem}:${row.name} ${row.from ?? ""}>${row.to ?? ""}${row.exact ? "" : " ~"}${row.major ? " major" : ""}${row.typosquatOf ? ` squat:${row.typosquatOf}` : ""}${row.installScript ? " script" : ""} @${row.path}:${row.line ?? "-"}`,
  );

describe("analyzeSlackDependencyChanges", () => {
  it("reads package.json and package-lock.json, preferring lock versions and manifest lines", () => {
    const report = analyzeSlackDependencyChanges([
      file("package.json", [
        "@@ -1,10 +1,12 @@",
        " {",
        '   "name": "app",',
        '-  "version": "1.0.0",',
        '+  "version": "1.1.0",',
        '   "scripts": {',
        '+    "postinstall": "node setup.js",',
        '     "build": "tsc"',
        "   },",
        '   "dependencies": {',
        '-    "express": "^4.18.0",',
        '+    "express": "^5.0.0",',
        '+    "lodahs": "^4.17.21",',
        '     "zod": "^3.0.0"',
        "   }",
      ]),
      file("package-lock.json", [
        "@@ -20,6 +20,12 @@",
        '     "node_modules/express": {',
        '-      "version": "4.18.2",',
        '+      "version": "5.0.1",',
        '     "node_modules/lodahs": {',
        '+      "version": "4.17.21",',
        '+      "hasInstallScript": true,',
        '     "node_modules/@scope/old": {',
        '-      "version": "2.0.0",',
        '     "node_modules/a/node_modules/semver": {',
        '-      "version": "7.5.0",',
        '+      "version": "6.3.1",',
      ]),
    ]);
    expect(brief(report)).toEqual([
      "added npm:lodahs >4.17.21 squat:lodash script @package.json:10",
      "upgraded npm:express 4.18.2>5.0.1 major @package.json:9",
      "downgraded npm:semver 7.5.0>6.3.1 major @package-lock.json:27",
      "removed npm:@scope/old 2.0.0> ~ @package-lock.json:-",
    ]);
    expect(report.scripts).toEqual([{ path: "package.json", line: 5, script: "postinstall" }]);
    expect(report.files).toEqual(["package.json", "package-lock.json"]);
  });

  it("reads a manifest alone, with ranges as inexact", () => {
    const report = analyzeSlackDependencyChanges([
      file("web/package.json", [
        "@@ -5,3 +5,4 @@",
        '   "devDependencies": {',
        '+    "vitest": "^2.0.0",',
        '+    "left-pad": "1.3.0"',
      ]),
    ]);
    expect(brief(report)).toEqual([
      "added npm:left-pad >1.3.0 @web/package.json:7",
      "added npm:vitest >^2.0.0 ~ @web/package.json:6",
    ]);
    expect(slackDependencyOsvQueries(report)).toEqual([
      { package: { name: "left-pad", ecosystem: "npm" }, version: "1.3.0" },
    ]);
  });

  it("reads yarn.lock (classic and berry) and pnpm-lock.yaml", () => {
    const report = analyzeSlackDependencyChanges([
      file("yarn.lock", [
        "@@ -1,8 +1,8 @@",
        ' "@babel/core@^7.0.0", "@babel/core@^7.1.0":',
        '-  version "7.20.0"',
        '+  version "7.24.0"',
        ' "react@npm:^18.0.0":',
        "-  version: 18.2.0",
        "+  version: 18.3.1",
      ]),
      file("pnpm-lock.yaml", [
        "@@ -30,4 +30,4 @@",
        " packages:",
        "-  /chalk@4.1.2:",
        "+  /chalk@5.3.0:",
        "+  '@types/node@20.11.0':",
      ]),
    ]);
    expect(brief(report)).toEqual([
      "upgraded npm:chalk 4.1.2>5.3.0 major @pnpm-lock.yaml:31",
      "added npm:@types/node >20.11.0 @pnpm-lock.yaml:32",
      "upgraded npm:@babel/core 7.20.0>7.24.0 @yarn.lock:2",
      "upgraded npm:react 18.2.0>18.3.1 @yarn.lock:4",
    ]);
  });

  it("reads Python, Go, Rust and Ruby files", () => {
    const report = analyzeSlackDependencyChanges([
      file("requirements.txt", [
        "@@ -1,2 +1,3 @@",
        "-requests==2.25.0",
        "+requests==2.31.0",
        "+reqeusts>=1.0  # typo",
        " flask",
      ]),
      file("pyproject.toml", [
        "@@ -1,6 +1,7 @@",
        " [tool.poetry.dependencies]",
        ' python = "^3.11"',
        '+httpx = "^0.27"',
        '+pydantic = { version = "2.6.0", extras = ["email"] }',
      ]),
      file("poetry.lock", [
        "@@ -1,4 +1,4 @@",
        " [[package]]",
        ' name = "urllib3"',
        '-version = "1.26.5"',
        '+version = "2.2.1"',
      ]),
      file("go.mod", [
        "@@ -3,5 +3,5 @@",
        " require (",
        "-\tgithub.com/gin-gonic/gin v1.8.0",
        "+\tgithub.com/gin-gonic/gin v1.9.1",
        " )",
        "+require golang.org/x/net v0.23.0 // indirect",
      ]),
      file("Cargo.toml", [
        "@@ -1,3 +1,4 @@",
        " [dependencies]",
        '+serde = "1.0"',
        '+tokio = { version = "=1.36.0" }',
      ]),
      file("Gemfile.lock", [
        "@@ -1,3 +1,3 @@",
        "   specs:",
        "-    rails (7.0.8)",
        "+    rails (7.1.3)",
      ]),
    ]);
    expect(brief(report)).toEqual([
      "added PyPI:reqeusts >>=1.0 ~ squat:requests @requirements.txt:2",
      "upgraded PyPI:urllib3 1.26.5>2.2.1 major @poetry.lock:3",
      "added Go:golang.org/x/net >v0.23.0 @go.mod:6",
      "added PyPI:httpx >^0.27 ~ @pyproject.toml:3",
      "added PyPI:pydantic >2.6.0 @pyproject.toml:4",
      "added crates.io:serde >1.0 ~ @Cargo.toml:2",
      "added crates.io:tokio >=1.36.0 @Cargo.toml:3",
      "upgraded Go:github.com/gin-gonic/gin v1.8.0>v1.9.1 @go.mod:4",
      "upgraded RubyGems:rails 7.0.8>7.1.3 @Gemfile.lock:2",
      "upgraded PyPI:requests 2.25.0>2.31.0 @requirements.txt:1",
    ]);
    // Cargo's "=1.36.0" pin goes to OSV without the "="; Go keeps its "v".
    expect(
      slackDependencyOsvQueries(report).map((row) => `${row.package.name}@${row.version}`),
    ).toEqual([
      "urllib3@2.2.1",
      "golang.org/x/net@v0.23.0",
      "pydantic@2.6.0",
      "tokio@1.36.0",
      "github.com/gin-gonic/gin@v1.9.1",
      "rails@7.1.3",
      "requests@2.31.0",
    ]);
  });

  it("returns nothing for files that aren't manifests or lockfiles", () => {
    const report = analyzeSlackDependencyChanges([
      file("src/a.ts", ["@@ -1 +1 @@", '+"lodash": "1.0.0"']),
    ]);
    expect(report).toEqual({ files: [], changes: [], scripts: [] });
    expect(buildSlackDependencyContext(report)).toBe("");
  });
});

describe("dependency helpers", () => {
  it("compares versions and spots near-names of popular packages only", () => {
    expect(compareSlackVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareSlackVersions("^2.0.0", "2.0.0")).toBe(0);
    expect(slackTyposquatOf("npm", "expres")).toBe("express");
    expect(slackTyposquatOf("npm", "express")).toBeUndefined();
    expect(slackTyposquatOf("npm", "preact")).toBeUndefined();
    expect(slackTyposquatOf("npm", "@acme/lodash")).toBeUndefined();
    expect(slackTyposquatOf("PyPI", "python_dateutil")).toBeUndefined();
    expect(slackTyposquatOf("Go", "github.com/x/y")).toBeUndefined();
  });

  it("parses OSV batch and advisory responses", () => {
    expect(
      parseSlackOsvBatch({ results: [{ vulns: [{ id: "GHSA-1" }, { id: "CVE-2" }] }, {}] }, 3),
    ).toEqual([["GHSA-1", "CVE-2"], [], []]);
    expect(parseSlackOsvBatch(null, 1)).toEqual([[]]);
    expect(slackOsvSeverity({ database_specific: { severity: "CRITICAL" } })).toBe("blocker");
    expect(slackOsvSeverity({ database_specific: { severity: "MODERATE" } })).toBe("minor");
    expect(slackOsvSeverity({ severity: [{ type: "CVSS_V3", score: "7.5" }] })).toBe("major");
    expect(slackOsvSeverity({})).toBe("major");
    expect(
      slackOsvDetail(
        {
          summary: "Prototype pollution",
          database_specific: { severity: "HIGH" },
          affected: [
            { package: { name: "other" }, ranges: [{ events: [{ fixed: "9.9.9" }] }] },
            {
              package: { name: "lodash" },
              ranges: [{ events: [{ introduced: "0" }, { fixed: "4.17.21" }] }],
            },
          ],
        },
        "lodash",
      ),
    ).toEqual({ summary: "Prototype pollution", fixed: "4.17.21", severity: "major" });
  });

  it("formats the context, findings, note and forge section", () => {
    const report = analyzeSlackDependencyChanges([
      file("package.json", [
        "@@ -1,3 +1,3 @@",
        '   "dependencies": {',
        '-    "lodash": "4.17.15"',
        '+    "lodash": "4.17.20"',
      ]),
    ]);
    const advisories: SlackDependencyAdvisory[] = [
      {
        ecosystem: "npm",
        name: "lodash",
        version: "4.17.20",
        id: "GHSA-x",
        summary: "Injection",
        severity: "major",
        fixed: "4.17.21",
        path: "package.json",
        line: 2,
      },
    ];
    const context = buildSlackDependencyContext(report, advisories);
    expect(context).toContain('source="dependencies"');
    expect(context).toContain("upgraded lodash 4.17.15 → 4.17.20");
    expect(context).toContain(
      "known vulnerability: lodash 4.17.20: GHSA-x Injection (fixed in 4.17.21)",
    );
    expect(slackDependencyFindings(advisories)).toEqual([
      {
        path: "package.json",
        line: 2,
        severity: "major",
        confidence: "high",
        category: "security",
        source: "dependency-check",
        body: "lodash 4.17.20 has a known vulnerability, GHSA-x: Injection. Upgrade to 4.17.21 or later.",
      },
    ]);
    const summary = summarizeSlackDependencies(report, advisories, true);
    expect(formatSlackDependencyNote(summary)).toBe("deps: 1 upgraded, 1 known vulnerability");
    expect(formatSlackDependencyNote(undefined)).toBe("");
    const forge = formatSlackDependencyForge(report, advisories, "details");
    expect(forge).toMatch(
      /^<details>\n<summary>Dependency changes \(1 upgraded, 1 known vulnerability\)<\/summary>/,
    );
    expect(formatSlackDependencyForge(report, [], "plain")).toMatch(
      /^\*\*Dependency changes \(1 upgraded\)\*\*/,
    );
  });
});
