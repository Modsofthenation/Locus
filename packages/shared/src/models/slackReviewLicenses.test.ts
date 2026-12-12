import { describe, expect, it } from "vitest";
import { analyzeSlackDependencyChanges, formatSlackDependencyNote } from "./slackReviewDeps.js";
import {
  evaluateSlackLicense,
  formatSlackSpdx,
  judgeSlackLicense,
  narrowSlackLicensePolicy,
  normalizeSlackLicense,
  parseSlackRepoLicensePolicy,
  parseSlackReviewDependencyLicenses,
  parseSlackSpdx,
  slackLicenseContextLines,
  slackLicenseFindings,
  slackLicenseFromRegistry,
  slackLicenseGlobMatch,
  slackLicenseRegistryUrl,
  slackLicenseTargets,
  summarizeSlackLicenses,
  SLACK_REVIEW_DEPENDENCY_LICENSES_DEFAULT,
} from "./slackReviewLicenses.js";
import {
  parseSlackRepoReviewConfig,
  resolveEffectiveSlackReviewer,
} from "./slackReviewerEffective.js";
import { parseSlackReviewer } from "./slackReviewerConfig.js";

const policy = SLACK_REVIEW_DEPENDENCY_LICENSES_DEFAULT;

describe("parseSlackReviewDependencyLicenses", () => {
  it("defaults to off with copyleft and source-available licences denied", () => {
    expect(parseSlackReviewDependencyLicenses(undefined)).toEqual({
      enabled: false,
      deny: ["AGPL-*", "GPL-*", "SSPL-*", "BUSL-*", "CC-BY-NC-*"],
      allow: [],
      severity: "major",
      unknown: "minor",
      maxLookups: 30,
    });
    expect(parseSlackReviewDependencyLicenses(true).enabled).toBe(true);
  });

  it("clamps and cleans", () => {
    expect(
      parseSlackReviewDependencyLicenses({
        enabled: true,
        deny: ["GPL-*", " GPL-* ", "", 3, "bad<glob>"],
        allow: "MIT, Apache-2.0",
        severity: "BLOCKER",
        unknown: "off",
        maxLookups: 1000,
      }),
    ).toEqual({
      enabled: true,
      deny: ["GPL-*"],
      allow: ["MIT", "Apache-2.0"],
      severity: "blocker",
      unknown: "off",
      maxLookups: 100,
    });
    const odd = parseSlackReviewDependencyLicenses({ deny: [], severity: "huge", unknown: "x" });
    expect(odd).toMatchObject({ deny: [], severity: "major", unknown: "minor" });
  });

  it("is part of a parsed reviewer", () => {
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" });
    expect(reviewer?.dependencyLicenses).toEqual(policy);
  });
});

describe("parseSlackSpdx", () => {
  it("parses ids, operators, precedence and exceptions", () => {
    expect(parseSlackSpdx("MIT")).toEqual({ type: "license", id: "MIT" });
    expect(parseSlackSpdx("MIT OR Apache-2.0 AND BSD-3-Clause")).toEqual({
      type: "or",
      items: [
        { type: "license", id: "MIT" },
        {
          type: "and",
          items: [
            { type: "license", id: "Apache-2.0" },
            { type: "license", id: "BSD-3-Clause" },
          ],
        },
      ],
    });
    expect(formatSlackSpdx(parseSlackSpdx("(MIT OR ISC) AND Zlib")!)).toBe("(MIT OR ISC) AND Zlib");
    expect(parseSlackSpdx("GPL-2.0 with Classpath-exception-2.0")).toEqual({
      type: "license",
      id: "GPL-2.0",
      exception: "Classpath-exception-2.0",
    });
    expect(formatSlackSpdx(parseSlackSpdx("mit or apache-2.0")!)).toBe("mit OR apache-2.0");
  });

  it("reads old spellings", () => {
    expect(formatSlackSpdx(parseSlackSpdx("MIT/Apache-2.0")!)).toBe("MIT OR Apache-2.0");
    expect(formatSlackSpdx(parseSlackSpdx("GPL-2.0+")!)).toBe("GPL-2.0-or-later");
    expect(formatSlackSpdx(parseSlackSpdx("GPLv3")!)).toBe("GPL-3.0-only");
    expect(formatSlackSpdx(parseSlackSpdx("LicenseRef-Acme")!)).toBe("LicenseRef-Acme");
  });

  it("rejects what isn't an expression", () => {
    for (const text of ["", "MIT OR", "(MIT", "MIT)", "MIT Apache-2.0", "AND", "MIT WITH", "a$b"]) {
      expect(parseSlackSpdx(text)).toBeUndefined();
    }
  });
});

describe("normalizeSlackLicense", () => {
  it("maps common spellings and drops texts that say nothing", () => {
    expect(normalizeSlackLicense("MIT License")).toBe("MIT");
    expect(normalizeSlackLicense("Apache License, Version 2.0")).toBe("Apache-2.0");
    expect(normalizeSlackLicense(" MIT ")).toBe("MIT");
    for (const text of ["UNKNOWN", "SEE LICENSE IN LICENSE.md", "", "  ", "x".repeat(200), 3]) {
      expect(normalizeSlackLicense(text)).toBeUndefined();
    }
    expect(normalizeSlackLicense("Permission is hereby granted\nfree of charge")).toBeUndefined();
  });
});

describe("slackLicenseGlobMatch", () => {
  it("matches whole ids, case-insensitively", () => {
    expect(slackLicenseGlobMatch("GPL-*", "GPL-3.0-only")).toBe(true);
    expect(slackLicenseGlobMatch("GPL-*", "gpl-2.0")).toBe(true);
    expect(slackLicenseGlobMatch("GPL-*", "LGPL-2.1-only")).toBe(false);
    expect(slackLicenseGlobMatch("GPL-*", "AGPL-3.0-only")).toBe(false);
    expect(slackLicenseGlobMatch("BSD-?-Clause", "BSD-3-Clause")).toBe(true);
    expect(slackLicenseGlobMatch("MIT", "MIT-0")).toBe(false);
    expect(slackLicenseGlobMatch("Apache-2.0", "Apache-2.0")).toBe(true);
  });
});

describe("evaluateSlackLicense", () => {
  const allowOnly = { deny: [], allow: ["MIT", "Apache-2.0", "BSD-*"] };

  it("accepts permissive licences under the default deny list", () => {
    expect(evaluateSlackLicense("MIT", policy)).toEqual({ status: "ok", expression: "MIT" });
    expect(evaluateSlackLicense("LGPL-2.1-only", policy).status).toBe("ok");
  });

  it("denies by glob", () => {
    expect(evaluateSlackLicense("GPL-3.0-only", policy)).toEqual({
      status: "violation",
      expression: "GPL-3.0-only",
      offending: ["GPL-3.0-only (denied: GPL-*)"],
    });
    expect(evaluateSlackLicense("AGPL-3.0-or-later", policy).status).toBe("violation");
    expect(evaluateSlackLicense("GPL-2.0+", policy).offending).toEqual([
      "GPL-2.0-or-later (denied: GPL-*)",
    ]);
  });

  it("passes OR when any alternative is acceptable", () => {
    expect(evaluateSlackLicense("MIT OR GPL-3.0-only", policy).status).toBe("ok");
    expect(evaluateSlackLicense("GPL-2.0-only OR AGPL-3.0-only", policy)).toMatchObject({
      status: "violation",
      offending: ["GPL-2.0-only (denied: GPL-*)", "AGPL-3.0-only (denied: AGPL-*)"],
    });
  });

  it("needs every part of AND", () => {
    expect(evaluateSlackLicense("MIT AND GPL-3.0-only", policy)).toMatchObject({
      status: "violation",
      offending: ["GPL-3.0-only (denied: GPL-*)"],
    });
    expect(evaluateSlackLicense("MIT AND ISC", policy).status).toBe("ok");
    expect(evaluateSlackLicense("(MIT OR GPL-3.0-only) AND Apache-2.0", policy).status).toBe("ok");
    expect(evaluateSlackLicense("(GPL-3.0-only OR SSPL-1.0) AND MIT", policy).status).toBe(
      "violation",
    );
  });

  it("flags anything outside an allow list", () => {
    expect(evaluateSlackLicense("BSD-3-Clause", allowOnly).status).toBe("ok");
    expect(evaluateSlackLicense("ISC", allowOnly)).toMatchObject({
      status: "violation",
      offending: ["ISC (not in the allow list)"],
    });
    expect(evaluateSlackLicense("ISC OR MIT", allowOnly).status).toBe("ok");
  });

  it("lets deny win over allow, and matches exceptions", () => {
    expect(evaluateSlackLicense("GPL-3.0-only", { deny: ["GPL-*"], allow: ["GPL-*"] }).status).toBe(
      "violation",
    );
    const classpath = {
      deny: [],
      allow: ["MIT", "GPL-2.0-only WITH Classpath-exception-2.0"],
    };
    expect(
      evaluateSlackLicense("GPL-2.0-only WITH Classpath-exception-2.0", classpath).status,
    ).toBe("ok");
    expect(evaluateSlackLicense("GPL-2.0-only", classpath).status).toBe("violation");
  });

  it("calls missing and unparseable licences unknown", () => {
    expect(evaluateSlackLicense(undefined, policy)).toEqual({ status: "unknown" });
    expect(evaluateSlackLicense("SEE LICENSE IN LICENSE", policy).status).toBe("unknown");
    expect(evaluateSlackLicense("Some custom licence", policy).status).toBe("unknown");
  });
});

describe("registry shapes", () => {
  it("builds the metadata URL for each ecosystem", () => {
    const at = (
      ecosystem: "npm" | "PyPI" | "crates.io" | "RubyGems" | "Go",
      name: string,
      version?: string,
    ) => slackLicenseRegistryUrl({ ecosystem, name, ...(version ? { version } : {}), path: "x" });
    expect(at("npm", "lodash", "4.17.21")).toBe("https://registry.npmjs.org/lodash/4.17.21");
    expect(at("npm", "@types/node", "20.1.0")).toBe(
      "https://registry.npmjs.org/@types%2Fnode/20.1.0",
    );
    expect(at("npm", "lodash")).toBe("https://registry.npmjs.org/lodash/latest");
    expect(at("PyPI", "requests", "2.31.0")).toBe("https://pypi.org/pypi/requests/2.31.0/json");
    expect(at("PyPI", "requests")).toBe("https://pypi.org/pypi/requests/json");
    expect(at("crates.io", "serde", "1.0.0")).toBe("https://crates.io/api/v1/crates/serde/1.0.0");
    expect(at("RubyGems", "rails", "7.1.0")).toBe(
      "https://rubygems.org/api/v2/rubygems/rails/versions/7.1.0.json",
    );
    expect(at("Go", "golang.org/x/net", "v0.1.0")).toBeUndefined();
    expect(at("npm", "../../etc", "1")).toBeUndefined();
  });

  it("reads the licence from each registry's response", () => {
    expect(slackLicenseFromRegistry("npm", { license: "MIT" })).toBe("MIT");
    expect(slackLicenseFromRegistry("npm", { license: { type: "ISC" } })).toBe("ISC");
    expect(slackLicenseFromRegistry("npm", { licenses: [{ type: "MIT" }, "GPL-2.0"] })).toBe(
      "(MIT) OR (GPL-2.0)",
    );
    expect(slackLicenseFromRegistry("npm", {})).toBeUndefined();
    expect(
      slackLicenseFromRegistry("PyPI", {
        info: { license_expression: "BSD-3-Clause", license: "x" },
      }),
    ).toBe("BSD-3-Clause");
    expect(
      slackLicenseFromRegistry("PyPI", {
        info: {
          license: "a very long licence text\n...",
          classifiers: ["License :: OSI Approved :: MIT License", "Programming Language :: Python"],
        },
      }),
    ).toBe("MIT");
    expect(slackLicenseFromRegistry("PyPI", { info: { license: "Apache 2.0" } })).toBe(
      "Apache-2.0",
    );
    expect(slackLicenseFromRegistry("PyPI", { info: { license: "UNKNOWN" } })).toBeUndefined();
    expect(
      slackLicenseFromRegistry("crates.io", { version: { license: "MIT OR Apache-2.0" } }),
    ).toBe("MIT OR Apache-2.0");
    expect(slackLicenseFromRegistry("crates.io", { versions: [{ license: "MIT" }] })).toBe("MIT");
    expect(slackLicenseFromRegistry("RubyGems", { licenses: ["MIT"] })).toBe("MIT");
    expect(slackLicenseFromRegistry("Go", { license: "MIT" })).toBeUndefined();
    expect(slackLicenseFromRegistry("npm", null)).toBeUndefined();
  });

  it("multi-licence lists evaluate as a choice", () => {
    const text = slackLicenseFromRegistry("npm", { licenses: ["GPL-2.0", "MIT"] });
    expect(evaluateSlackLicense(text, policy).status).toBe("ok");
  });
});

const PACKAGE_JSON = {
  path: "package.json",
  status: "modified" as const,
  patch: [
    "@@ -5,2 +5,3 @@",
    '   "dependencies": {',
    '+    "left-pad": "^1.3.0",',
    '     "lodash": "4.17.21"',
  ].join("\n"),
};

const LOCK = {
  path: "package-lock.json",
  status: "modified" as const,
  patch: [
    "@@ -10,6 +10,14 @@",
    '+    "node_modules/left-pad": {',
    '+      "version": "1.3.0",',
    '+      "license": "WTFPL"',
    "+    },",
    '     "node_modules/lodash": {',
    '-      "version": "4.17.20",',
    '+      "version": "4.17.21",',
    '       "license": "MIT"',
    "     },",
    '-    "node_modules/gone": {',
    '-      "version": "1.0.0",',
    '-      "license": "GPL-3.0-only"',
    "-    },",
  ].join("\n"),
};

describe("lockfile licences and targets", () => {
  it("takes licences from package-lock.json, added or unchanged lines", () => {
    const report = analyzeSlackDependencyChanges([PACKAGE_JSON, LOCK]);
    const byName = Object.fromEntries(report.changes.map((row) => [row.name, row]));
    expect(byName["left-pad"]).toMatchObject({ kind: "added", to: "1.3.0", license: "WTFPL" });
    expect(byName["lodash"]).toMatchObject({ kind: "upgraded", license: "MIT" });
    expect(byName["gone"]).toMatchObject({ kind: "removed" });
    expect(byName["gone"]!.license).toBeUndefined();
    const targets = slackLicenseTargets(report);
    expect(targets.map((row) => row.name).sort()).toEqual(["left-pad", "lodash"]);
    expect(targets.find((row) => row.name === "left-pad")).toMatchObject({
      version: "1.3.0",
      license: "WTFPL",
      path: "package.json",
      line: 6,
    });
  });

  it("leaves Go out and looks up ranges at their latest", () => {
    const report = analyzeSlackDependencyChanges([
      PACKAGE_JSON,
      {
        path: "go.mod",
        status: "modified",
        patch: ["@@ -3,1 +3,2 @@", " require (", "+\tgolang.org/x/net v0.20.0"].join("\n"),
      },
    ]);
    const targets = slackLicenseTargets(report);
    expect(targets).toEqual([
      { ecosystem: "npm", name: "left-pad", path: "package.json", line: 6 },
    ]);
  });
});

describe("findings, context and summary", () => {
  const target = {
    ecosystem: "npm" as const,
    name: "pkg",
    version: "1.0.0",
    path: "package.json",
    line: 4,
  };
  const rows = [
    judgeSlackLicense(target, "GPL-3.0-only", "registry", policy),
    judgeSlackLicense(
      { ...target, name: "odd", line: 5 },
      "SEE LICENSE IN EULA",
      "registry",
      policy,
    ),
    judgeSlackLicense({ ...target, name: "none", line: 6 }, undefined, "lockfile", policy),
    judgeSlackLicense({ ...target, name: "fine" }, "MIT", "lockfile", policy),
  ];

  it("reports violations at the policy severity and unknowns at the unknown one", () => {
    const findings = slackLicenseFindings(rows, policy);
    expect(
      findings.map((row) => [row.path, row.line, row.severity, row.category, row.source]),
    ).toEqual([
      ["package.json", 4, "major", "security", "dependency-check"],
      ["package.json", 5, "minor", "security", "dependency-check"],
      ["package.json", 6, "minor", "security", "dependency-check"],
    ]);
    expect(findings[0]!.body).toBe(
      "pkg 1.0.0 is licensed GPL-3.0-only, which the licence policy doesn't accept: GPL-3.0-only (denied: GPL-*). Check the licence is acceptable for this project, or use another package.",
    );
    expect(findings[1]!.body).toContain('Licence unknown for odd 1.0.0: "SEE LICENSE IN EULA"');
    expect(findings[2]!.body).toContain("the lockfile lists none");
    expect(slackLicenseFindings(rows, { severity: "blocker", unknown: "off" })).toHaveLength(1);
  });

  it("adds context lines and a run summary", () => {
    expect(slackLicenseContextLines(rows, policy, "Licence check: 1 package not checked")).toEqual([
      "- licence: pkg 1.0.0 is GPL-3.0-only: GPL-3.0-only (denied: GPL-*)",
      '- licence unknown: odd 1.0.0 ("SEE LICENSE IN EULA")',
      "- licence unknown: none 1.0.0",
      "- Licence check: 1 package not checked",
    ]);
    const summary = summarizeSlackLicenses(rows, policy);
    expect(summary).toMatchObject({ checked: 4, violations: 1, unknown: 2 });
    expect(summary.issues[0]).toEqual({
      ecosystem: "npm",
      name: "pkg",
      version: "1.0.0",
      license: "GPL-3.0-only",
      status: "violation",
    });
    expect(
      formatSlackDependencyNote({
        added: 1,
        removed: 0,
        upgraded: 0,
        downgraded: 0,
        major: 0,
        installScripts: 0,
        typosquats: 0,
        advisories: 0,
        licenses: summary,
      }),
    ).toBe("deps: 1 added, 1 licence issue, 2 licences unknown");
  });
});

describe(".locus/review.yml", () => {
  it("parses deny and allow, and ignores the rest with a note", () => {
    const parsed = parseSlackRepoReviewConfig(
      ".locus/review.yml",
      ["dependencyLicenses:", "  deny: [LGPL-*]", "  allow: [MIT, ISC]", "  enabled: true"].join(
        "\n",
      ),
    );
    expect(parsed.config?.dependencyLicenses).toEqual({
      deny: ["LGPL-*"],
      allow: ["MIT", "ISC"],
      ignoredKeys: ["dependencyLicenses.enabled"],
    });
    expect(parsed.config?.ignoredKeys).toEqual(["dependencyLicenses.enabled"]);
  });

  it("only narrows the policy", () => {
    const base = { ...policy, allow: ["MIT", "Apache-2.0", "BSD-*"] };
    const narrowed = narrowSlackLicensePolicy(base, {
      deny: ["LGPL-*", "gpl-*"],
      allow: ["MIT", "BSD-3-Clause", "WTFPL"],
    });
    expect(narrowed.policy.deny).toEqual([...policy.deny, "LGPL-*"]);
    expect(narrowed.policy.allow).toEqual(["MIT", "BSD-3-Clause"]);
    expect(narrowed.changed).toEqual(["licence deny +1", "licence allow 2"]);
    expect(narrowSlackLicensePolicy(policy, { deny: [], allow: ["MIT"] }).policy.allow).toEqual([
      "MIT",
    ]);
    const none = narrowSlackLicensePolicy(
      { ...policy, allow: ["MIT"] },
      { deny: [], allow: ["ISC"] },
    );
    expect(evaluateSlackLicense("MIT", none.policy).status).toBe("violation");
    expect(evaluateSlackLicense("ISC", none.policy).status).toBe("violation");
    expect(parseSlackRepoLicensePolicy("nope")).toBeUndefined();
  });

  it("applies through resolveEffectiveSlackReviewer", () => {
    const reviewer = parseSlackReviewer({
      id: "r",
      channelId: "C1",
      dependencyLicenses: { enabled: true },
    })!;
    const { config } = parseSlackRepoReviewConfig(
      ".locus/review.yml",
      "dependencyLicenses:\n  deny: [MPL-*]\n",
    );
    const resolved = resolveEffectiveSlackReviewer(reviewer, {
      repo: { owner: "acme", repo: "api" },
      repoConfig: config!,
    });
    expect(resolved.reviewer.dependencyLicenses.deny).toContain("MPL-*");
    expect(resolved.reviewer.dependencyLicenses.enabled).toBe(true);
    expect(reviewer.dependencyLicenses.deny).not.toContain("MPL-*");
    expect(resolved.notes.join("\n")).toContain("licence deny +1");
  });
});
