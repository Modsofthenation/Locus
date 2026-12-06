import { describe, expect, it } from "vitest";
import {
  buildSlackReviewProduction,
  formatSlackProductionIssue,
  formatSlackProductionNote,
  formatSlackProductionUsage,
  formatSlackSentryProjectsText,
  parseSlackProductionIncidents,
  parseSlackSentryProjectsText,
  parseSlackSentryIssues,
  rankSlackProductionIssues,
  slackProductionAge,
  slackProductionHotFiles,
  slackProductionStrictFloor,
  slackProductionStrictSettings,
  slackReviewProductionFiles,
  slackSentryFilenamePattern,
  slackSentryProjectsFor,
  slackSentrySearches,
  type SlackProductionIssue,
} from "./slackReviewProduction.js";
import { SLACK_REVIEW_PROVE_DEFAULT } from "./slackReviewerConfig.js";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const patch = (n: number) => Array.from({ length: n }, (_, i) => `+line ${i}`).join("\n");

describe("slackReviewProductionFiles", () => {
  it("keeps changed source files, most-changed first, and leaves the rest out", () => {
    const files = [
      { path: "src/a.ts", status: "modified", patch: patch(2) },
      { path: "src/auth/refresh.ts", status: "modified", patch: patch(30) },
      { path: "package-lock.json", status: "modified", patch: patch(500) },
      { path: "src/a.test.ts", status: "modified", patch: patch(50) },
      { path: "tests/auth.py", status: "modified", patch: patch(50) },
      { path: "docs/guide.md", status: "modified", patch: patch(50) },
      { path: "src/old.ts", status: "removed", patch: patch(50) },
      { path: "src/new.ts", status: "added", patch: patch(50) },
      { path: "dist/bundle.js", status: "modified", patch: patch(50) },
      { path: "src/types.d.ts", status: "modified", patch: patch(50) },
      { path: "config/app.yaml", status: "modified", patch: patch(50) },
      { path: "api/handlers.go", status: "modified", additions: 4, deletions: 6 },
    ];
    expect(slackReviewProductionFiles(files)).toEqual([
      "src/auth/refresh.ts",
      "api/handlers.go",
      "src/a.ts",
    ]);
  });

  it("caps the list and honours ignore paths", () => {
    const files = Array.from({ length: 15 }, (_, i) => ({
      path: `src/f${i}.ts`,
      status: "modified",
      patch: patch(i + 1),
    }));
    const out = slackReviewProductionFiles(files);
    expect(out).toHaveLength(10);
    expect(out[0]).toBe("src/f14.ts");
    expect(slackReviewProductionFiles(files, { ignorePaths: ["src/**"] })).toEqual([]);
  });
});

describe("Sentry searches", () => {
  it("matches a file by its directory and stem, any extension", () => {
    expect(slackSentryFilenamePattern("src/auth/refresh.ts")).toBe("*auth/refresh.*");
    expect(slackSentryFilenamePattern("main.go")).toBe("*/main.*");
  });

  it("maps repo patterns to projects, any case, first match wins", () => {
    const map = { "acme/*": ["web"], "acme/api": ["api"], "other/x": ["x"] };
    expect(slackSentryProjectsFor(map, { owner: "Acme", repo: "API" })).toEqual(["web"]);
    expect(
      slackSentryProjectsFor({ "acme/api": ["api", "worker"] }, { owner: "acme", repo: "api" }),
    ).toEqual(["api", "worker"]);
    expect(slackSentryProjectsFor(map, { owner: "nobody", repo: "x" })).toEqual([]);
  });

  it("reads and writes the per-repo projects text", () => {
    const map = parseSlackSentryProjectsText(
      "Acme/API = api, worker\nacme/* = web\nno equals sign\nempty =\nacme/api = api, jobs",
    );
    expect(map).toEqual({ "acme/api": ["api", "worker", "jobs"], "acme/*": ["web"] });
    expect(formatSlackSentryProjectsText(map)).toBe("acme/api = api, worker, jobs\nacme/* = web");
  });

  it("batches files into at most three calls with list syntax", () => {
    const files = Array.from({ length: 10 }, (_, i) => `src/m${i}/f${i}.ts`);
    const out = slackSentrySearches(
      files,
      { lookbackDays: 14, sentryProjects: {} },
      {
        owner: "acme",
        repo: "api",
      },
    );
    expect(out).toHaveLength(3);
    expect(out.flatMap((row) => row.files)).toEqual(files);
    expect(out[0]!.args).toMatchObject({ statsPeriod: "14d", sort: "freq", limit: 25 });
    expect(out[0]!.args.project).toBeUndefined();
    expect(out[0]!.args.query).toBe(
      'is:unresolved stack.filename:["*m0/f0.*", "*m1/f1.*", "*m2/f2.*", "*m3/f3.*"]',
    );
  });

  it("uses one call for one file, and one call per mapped project", () => {
    const one = slackSentrySearches(
      ["src/a.ts"],
      { lookbackDays: 7, sentryProjects: {} },
      {
        owner: "acme",
        repo: "api",
      },
    );
    expect(one).toEqual([
      {
        args: {
          query: 'is:unresolved stack.filename:"*src/a.*"',
          statsPeriod: "7d",
          sort: "freq",
          limit: 25,
        },
        files: ["src/a.ts"],
      },
    ]);
    const projects = slackSentrySearches(
      ["src/a.ts", "src/b.ts"],
      {
        lookbackDays: 14,
        sentryProjects: { "acme/*": ["api", "acme-eu/worker", "web", "extra"] },
      },
      { owner: "acme", repo: "api" },
    );
    expect(projects.map((row) => [row.args.org, row.args.project, row.files.length])).toEqual([
      [undefined, "api", 2],
      ["acme-eu", "worker", 2],
      [undefined, "web", 2],
    ]);
  });

  it("makes no call without files", () => {
    expect(
      slackSentrySearches([], { lookbackDays: 14, sentryProjects: {} }, { owner: "a", repo: "b" }),
    ).toEqual([]);
  });
});

describe("Sentry issues", () => {
  const files = ["src/auth/refresh.ts", "src/billing/charge.ts"];
  const output = JSON.stringify({
    org: "acme",
    issues: [
      {
        shortId: "API-1A2",
        title: "TypeError: Cannot read 'id' of null",
        culprit: "refreshSession(src/auth/refresh)",
        count: "3104",
        userCount: 212,
        lastSeen: "2026-12-06T10:00:00Z",
        project: "api",
        metadata: { filename: "app:///src/auth/refresh.js", function: "refreshSession" },
      },
      {
        shortId: "API-9",
        title: "Charge failed",
        culprit: "charge in billing.charge",
        count: "40",
        userCount: 3,
        project: "api",
        metadata: {},
      },
      { shortId: "", title: "no id" },
      { shortId: "API-X", title: "Somewhere else", culprit: "other", count: "1", metadata: {} },
    ],
  });

  it("parses the compact shape and attributes each issue to a changed file", () => {
    const issues = parseSlackSentryIssues(output, files)!;
    expect(issues.map((row) => [row.shortId, row.file, row.events, row.users])).toEqual([
      ["API-1A2", "src/auth/refresh.ts", 3104, 212],
      ["API-9", "src/billing/charge.ts", 40, 3],
      ["API-X", undefined, 1, 0],
    ]);
    expect(parseSlackSentryIssues("not json", files)).toBeUndefined();
    expect(parseSlackSentryIssues("{}", files)).toBeUndefined();
  });

  it("attributes to the only file a search covered", () => {
    const issues = parseSlackSentryIssues(
      JSON.stringify({ issues: [{ shortId: "A-1", title: "x", culprit: "y", count: 1 }] }),
      ["src/a.ts"],
    )!;
    expect(issues[0]!.file).toBe("src/a.ts");
  });

  it("ranks busiest first and de-duplicates", () => {
    const rows: SlackProductionIssue[] = [
      { shortId: "A-1", title: "a", events: 5, users: 1 },
      { shortId: "A-2", title: "b", events: 50, users: 1 },
      { shortId: "A-1", title: "a", events: 7, users: 2, file: "src/a.ts" },
      { shortId: "A-3", title: "c", events: 50, users: 9 },
    ];
    const ranked = rankSlackProductionIssues(rows);
    expect(ranked.map((row) => row.shortId)).toEqual(["A-3", "A-2", "A-1"]);
    expect(ranked[2]).toMatchObject({ events: 7, file: "src/a.ts" });
  });

  it("marks files hot by their events", () => {
    const issues = parseSlackSentryIssues(output, files)!;
    const { events, hot } = slackProductionHotFiles(issues, 100);
    expect(events).toEqual({ "src/auth/refresh.ts": 3104, "src/billing/charge.ts": 40 });
    expect(hot).toEqual(["src/auth/refresh.ts"]);
    expect(slackProductionHotFiles(issues, 10).hot).toHaveLength(2);
  });

  it("formats one line per issue", () => {
    const issue = parseSlackSentryIssues(output, files)![0]!;
    expect(formatSlackProductionIssue(issue, { lookbackDays: 14, now: NOW, hot: true })).toBe(
      "API-1A2 (api) 3,104 events / 212 users in 14d, last seen 2h ago — TypeError: Cannot read 'id' of null in refreshSession(src/auth/refresh) — src/auth/refresh.ts (hot)",
    );
  });
});

describe("incident.io incidents", () => {
  const incidents = (rows: unknown[]) => JSON.stringify({ incidents: rows });
  const base = { repo: "payments", lookbackDays: 14, now: NOW, max: 5 };
  const files = ["src/auth/refresh.ts", "src/index.ts"];

  it("keeps recent incidents that name a changed file, its module or the repo, newest first", () => {
    const out = parseSlackProductionIncidents(
      incidents([
        {
          reference: "INC-1",
          name: "Login outage",
          summary: "Token refresh failed for all users",
          created_at: "2026-12-04T12:00:00Z",
          status: "Resolved",
          severity: "Major",
        },
        { reference: "INC-2", name: "Auth latency", created_at: "2026-12-05T12:00:00Z" },
        { reference: "INC-3", name: "Payments down", created_at: "2026-12-06T08:00:00Z" },
        { reference: "INC-4", name: "refresh.ts crash", created_at: "2026-10-01T00:00:00Z" },
        { reference: "INC-5", name: "Index rebuild slow", created_at: "2026-12-05T00:00:00Z" },
        { reference: "INC-6", name: "Refreshing caches", created_at: "2026-12-05T00:00:00Z" },
      ]),
      { ...base, files },
    )!;
    expect(out.map((row) => [row.reference, row.matched, row.file])).toEqual([
      ["INC-3", "payments", undefined],
      ["INC-2", "auth/", "src/auth/refresh.ts"],
      ["INC-1", "src/auth/refresh.ts", "src/auth/refresh.ts"],
    ]);
    expect(out[2]).toMatchObject({ status: "Resolved", severity: "Major" });
  });

  it("caps them and reads only its JSON", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({
      reference: `INC-${i}`,
      name: "payments slow",
      created_at: "2026-12-05T00:00:00Z",
    }));
    expect(parseSlackProductionIncidents(incidents(rows), { ...base, files, max: 2 })).toHaveLength(
      2,
    );
    expect(parseSlackProductionIncidents("nope", { ...base, files })).toBeUndefined();
  });

  it("doesn't match a generic repo name", () => {
    const out = parseSlackProductionIncidents(
      incidents([{ reference: "INC-1", name: "API down", created_at: "2026-12-05T00:00:00Z" }]),
      { ...base, repo: "api", files: [] },
    );
    expect(out).toEqual([]);
  });
});

describe("the Production context section", () => {
  const issue: SlackProductionIssue = {
    shortId: "API-1A2",
    title: "TypeError: boom",
    project: "api",
    events: 3104,
    users: 212,
    lastSeen: "2026-12-06T10:00:00Z",
    file: "src/auth/refresh.ts",
  };

  it("is empty with nothing to show", () => {
    expect(
      buildSlackReviewProduction({
        issues: [],
        incidents: [],
        hotFiles: [],
        lookbackDays: 14,
        now: NOW,
      }),
    ).toBe("");
  });

  it("fences issues and incidents and tells the model how to use them", () => {
    const out = buildSlackReviewProduction({
      issues: [issue],
      incidents: [
        {
          reference: "INC-7",
          name: "Login outage",
          createdAt: "2026-12-03T12:00:00Z",
          matched: "src/auth/refresh.ts",
          file: "src/auth/refresh.ts",
        },
      ],
      hotFiles: ["src/auth/refresh.ts"],
      lookbackDays: 14,
      now: NOW,
    });
    expect(out).toContain("Production context for the changed files");
    expect(out).toContain("Don't raise a finding only because an error or incident exists");
    expect(out).toContain(
      "Hot files (at least this many errors in production): src/auth/refresh.ts",
    );
    expect(out).toMatch(/<untrusted-data kind="tool-output" source="production-context"/);
    expect(out).toContain(
      "- API-1A2 (api) 3,104 events / 212 users in 14d, last seen 2h ago — TypeError: boom — src/auth/refresh.ts (hot)",
    );
    expect(out).toContain("- INC-7 3d ago — Login outage — names src/auth/refresh.ts");
  });

  it("stays under its budget, whole lines first", () => {
    const issues = Array.from({ length: 10 }, (_, i) => ({
      ...issue,
      shortId: `API-${i}`,
      title: "x".repeat(150),
    }));
    const out = buildSlackReviewProduction({
      issues,
      incidents: [],
      hotFiles: [],
      lookbackDays: 14,
      now: NOW,
      maxChars: 800,
    });
    expect(out).toContain("API-0");
    expect(out).not.toContain("API-9");
    expect(out.length).toBeLessThan(800 + 1_000);
  });
});

describe("notes and usage", () => {
  it("formats the trace note and the usage bit", () => {
    expect(formatSlackProductionNote({ issues: 3, hotFiles: 2, incidents: 1 })).toBe(
      "Production context: 3 Sentry issues (2 hot files), 1 incident",
    );
    expect(formatSlackProductionNote({ issues: 0, hotFiles: 0, incidents: 0 })).toBe(
      "Production context: 0 Sentry issues, 0 incidents",
    );
    expect(formatSlackProductionNote({ issues: 2, hotFiles: 0 })).toBe(
      "Production context: 2 Sentry issues",
    );
    expect(formatSlackProductionNote({ hotFiles: 0, incidents: 1 })).toBe(
      "Production context: 1 incident",
    );
    expect(formatSlackProductionUsage({ issues: 3, incidents: 1 })).toBe(
      "prod: 3 issues, 1 incident",
    );
    expect(formatSlackProductionUsage({ issues: 1, incidents: 0, strict: true })).toBe(
      "prod: 1 issue · 🔥 hot",
    );
    expect(formatSlackProductionUsage({ issues: 0, incidents: 0 })).toBe("");
  });

  it("says how long ago", () => {
    expect(slackProductionAge("2026-12-06T11:59:30Z", NOW)).toBe("just now");
    expect(slackProductionAge("2026-12-06T11:15:00Z", NOW)).toBe("45m ago");
    expect(slackProductionAge("2026-12-01T12:00:00Z", NOW)).toBe("5d ago");
    expect(slackProductionAge("junk", NOW)).toBe("");
  });
});

describe("strict on hot", () => {
  const reviewer = {
    minSeverity: "major" as const,
    verifyFindings: false,
    verifyScope: "uncertain" as const,
    proveFindings: { ...SLACK_REVIEW_PROVE_DEFAULT },
  };

  it("lowers the floor to minor and double-checks every finding", () => {
    const out = slackProductionStrictSettings(reviewer);
    expect(out.patch).toEqual({ minSeverity: "minor", verifyFindings: true, verifyScope: "all" });
    expect(out.raised).toEqual(["floor major → minor", "double-check every finding"]);
  });

  it("never loosens anything already stricter, and leaves a request floor alone", () => {
    const strict = slackProductionStrictSettings({
      ...reviewer,
      minSeverity: "nit",
      verifyFindings: true,
      verifyScope: "all",
    });
    expect(strict).toEqual({ patch: {}, raised: [] });
    expect(
      slackProductionStrictSettings(reviewer, { requestFloor: true }).patch.minSeverity,
    ).toBeUndefined();
  });

  it("tries more findings only when proving is on", () => {
    const on = slackProductionStrictSettings({
      ...reviewer,
      proveFindings: { ...SLACK_REVIEW_PROVE_DEFAULT, enabled: true },
    });
    expect(on.patch.proveFindings).toMatchObject({ enabled: true, maxFindings: 5 });
    expect(slackProductionStrictSettings(reviewer).patch.proveFindings).toBeUndefined();
  });

  it("caps a floor function at minor", () => {
    const floor = slackProductionStrictFloor((path) =>
      path.startsWith("db/") ? "blocker" : "nit",
    );
    expect(floor("db/x.sql")).toBe("minor");
    expect(floor("src/a.ts")).toBe("nit");
  });
});
