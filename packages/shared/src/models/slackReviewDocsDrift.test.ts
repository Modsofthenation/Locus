import { describe, expect, it } from "vitest";
import type { PullFile } from "./repo.js";
import {
  buildSlackReviewDocsDrift,
  slackDocsDriftFindings,
  slackDocsDriftIsDoc,
  slackDocsDriftMentions,
  slackDocsDriftNames,
  slackDocsDriftPathspecs,
  slackDocsDriftPattern,
  type SlackDocsDriftName,
} from "./slackReviewDocsDrift.js";
import {
  parseSlackReviewDocsDrift,
  SLACK_REVIEW_DOCS_DRIFT_DEFAULT,
} from "./slackReviewerConfig.js";

const settings = { ...SLACK_REVIEW_DOCS_DRIFT_DEFAULT, enabled: true };
const isDoc = (path: string) => slackDocsDriftIsDoc(path, settings);

function file(path: string, patch: string, status: PullFile["status"] = "modified"): PullFile {
  return { path, status, patch };
}

describe("parseSlackReviewDocsDrift", () => {
  it("defaults off with the doc globs, and clamps", () => {
    expect(parseSlackReviewDocsDrift(undefined)).toEqual(SLACK_REVIEW_DOCS_DRIFT_DEFAULT);
    expect(parseSlackReviewDocsDrift(true).enabled).toBe(true);
    const parsed = parseSlackReviewDocsDrift({
      enabled: true,
      paths: ["handbook/**"],
      ignore: [],
      severity: "nit",
      maxNames: 500,
      maxMentions: 0,
      linkedRepos: true,
    });
    expect(parsed).toEqual({
      enabled: true,
      paths: ["handbook/**"],
      ignore: [],
      severity: "nit",
      maxNames: 40,
      maxMentions: 1,
      linkedRepos: true,
    });
    expect(parseSlackReviewDocsDrift({ paths: [], severity: "huge" })).toMatchObject({
      paths: SLACK_REVIEW_DOCS_DRIFT_DEFAULT.paths,
      severity: "minor",
    });
  });
});

describe("slackDocsDriftIsDoc", () => {
  it("matches the default doc globs and leaves changelogs out", () => {
    expect(isDoc("README.md")).toBe(true);
    expect(isDoc("packages/cli/README")).toBe(true);
    expect(isDoc("docs/guide/setup.txt")).toBe(true);
    expect(isDoc("site/pages/api.mdx")).toBe(true);
    expect(isDoc("manual/index.rst")).toBe(true);
    expect(isDoc("src/cli.ts")).toBe(false);
    expect(isDoc("CHANGELOG.md")).toBe(false);
    expect(isDoc("node_modules/x/README.md")).toBe(false);
  });

  it("turns a bare glob into one that matches anywhere for git grep", () => {
    expect(slackDocsDriftPathspecs({ paths: ["docs/**", "*.adoc"] })).toEqual([
      ":(glob)docs/**",
      ":(glob)**/*.adoc",
    ]);
  });
});

describe("slackDocsDriftNames", () => {
  it("reads a renamed CLI flag from an option definition", () => {
    const names = slackDocsDriftNames(
      [
        file(
          "src/cli.ts",
          [
            "@@ -10,3 +10,3 @@",
            " program",
            '-  .option("-r, --retries <n>", "how many times to retry")',
            '+  .option("-r, --max-retries <n>", "how many times to retry")',
            "   .action(run);",
          ].join("\n"),
        ),
      ],
      { isDoc },
    );
    expect(names).toEqual([
      {
        kind: "cli-flag",
        name: "--retries",
        newName: "--max-retries",
        path: "src/cli.ts",
        line: 11,
        change: "renamed",
      },
    ]);
  });

  it("takes removed exports, env reads, config keys and .env.example keys", () => {
    const names = slackDocsDriftNames(
      [
        file(
          "src/auth.ts",
          "@@ -1,2 +1,1 @@\n-export function refreshSession(token: string) {}\n const apiUrl = process.env.API_URL;",
        ),
        file("src/env.ts", "@@ -4,1 +4,0 @@\n-const region = process.env.UPLOAD_BUCKET_REGION;"),
        file("config/default.yaml", "@@ -3,2 +3,1 @@\n-uploadTimeoutMs: 3000\n logLevel: info"),
        file(".env.example", "@@ -1,1 +1,0 @@\n-SENTRY_RELEASE_TAG=dev"),
      ],
      { isDoc },
    );
    expect(names.map((row) => [row.kind, row.name, row.change])).toEqual([
      ["symbol", "refreshSession", "removed"],
      ["env", "UPLOAD_BUCKET_REGION", "removed"],
      ["config-key", "uploadTimeoutMs", "removed"],
      ["env", "SENTRY_RELEASE_TAG", "removed"],
    ]);
  });

  it("skips noise: common flags, flags passed to other tools, plain keys, moved names, tests and docs", () => {
    const names = slackDocsDriftNames(
      [
        // Common flags, and a flag passed to git rather than defined.
        file(
          "src/cli.ts",
          '@@ -1,3 +1,0 @@\n-  .option("--help")\n-  .option("--verbose")\n-  spawn("git", ["fetch", "--no-tags"]);',
        ),
        // A short, plain config key and a value change.
        file(
          "config/settings.json",
          '@@ -1,2 +1,2 @@\n-  "timeout": 30,\n-  "maxConnections": 5,\n+  "maxConnections": 10,',
        ),
        // Moved to another file: still defined there.
        file("src/old.ts", '@@ -1,1 +1,0 @@\n-  .option("--dry-run-only")'),
        file("src/new.ts", '@@ -0,0 +1,1 @@\n+  .option("--dry-run-only")'),
        // Tests and docs don't count.
        file("src/cli.test.ts", '@@ -1,1 +1,0 @@\n-  .option("--test-only-flag")'),
        file("docs/cli.md", "@@ -1,1 +1,0 @@\n-export function documentedOnly() {}"),
      ],
      { isDoc },
    );
    expect(names).toEqual([]);
  });

  it("drops a changed signature (same name) and caps", () => {
    const sig = file(
      "src/api.ts",
      "@@ -1,1 +1,1 @@\n-export function loadAccount(id: string) {}\n+export function loadAccount(id: string, opts: Opts) {}",
    );
    expect(slackDocsDriftNames([sig], { isDoc })).toEqual([]);
    const many = file(
      "src/many.ts",
      `@@ -1,5 +1,0 @@\n${["alphaThing", "betaThing", "gammaThing", "deltaThing", "epsilonThing"].map((name) => `-export function ${name}() {}`).join("\n")}`,
    );
    expect(slackDocsDriftNames([many], { isDoc, max: 2 }).map((row) => row.name)).toEqual([
      "alphaThing",
      "betaThing",
    ]);
  });
});

describe("slackDocsDriftPattern", () => {
  it("matches a flag as a whole flag and a route with any parameter", () => {
    const flag = new RegExp(slackDocsDriftPattern({ kind: "cli-flag", name: "--retries" }));
    expect(flag.test("Run `locus sync --retries 3`.")).toBe(true);
    expect(flag.test("Use --retries-max instead")).toBe(false);
    expect(flag.test("see --max-retries")).toBe(false);
    const route = new RegExp(slackDocsDriftPattern({ kind: "route", name: "/users/:id" }));
    expect(route.test("GET /api/users/{id} returns a user")).toBe(true);
    const symbol = new RegExp(slackDocsDriftPattern({ kind: "symbol", name: "refreshSession" }));
    expect(symbol.test("Call `refreshSession()` after login.")).toBe(true);
    expect(symbol.test("Call refreshSessionNow")).toBe(false);
  });
});

const renamed: SlackDocsDriftName = {
  kind: "cli-flag",
  name: "--retries",
  newName: "--max-retries",
  path: "src/cli.ts",
  line: 11,
  change: "renamed",
};
const removed: SlackDocsDriftName = {
  kind: "env",
  name: "UPLOAD_BUCKET_REGION",
  path: "src/env.ts",
  line: 4,
  change: "removed",
};

describe("slackDocsDriftMentions", () => {
  const opts = (files: PullFile[] = [], maxMentions = 20) => ({
    settings: { ...settings, maxMentions },
    files,
  });

  it("keeps doc lines that still name an old name", () => {
    const mentions = slackDocsDriftMentions(
      [
        { path: "docs/cli.md", line: 42, text: "Pass `--retries 3` to retry." },
        { path: "src/cli.ts", line: 3, text: "// --retries" },
        { path: "README.md", line: 7, text: "Set UPLOAD_BUCKET_REGION to your region." },
      ],
      [renamed, removed],
      opts(),
    );
    expect(mentions).toEqual([
      { name: 0, path: "docs/cli.md", line: 42, text: "Pass `--retries 3` to retry." },
      { name: 1, path: "README.md", line: 7, text: "Set UPLOAD_BUCKET_REGION to your region." },
    ]);
  });

  it("leaves out a mention the PR updated there, but not one elsewhere in the same doc", () => {
    const doc = file(
      "docs/cli.md",
      [
        "@@ -40,3 +40,4 @@",
        " ## Retries",
        "-Pass `--retries 3` to retry.",
        "+Pass `--max-retries 3` to retry.",
        "+The old `--retries 3` spelling, see below.",
        " ",
      ].join("\n"),
    );
    const mentions = slackDocsDriftMentions(
      [
        { path: "docs/cli.md", line: 42, text: "The old `--retries 3` spelling, see below." },
        { path: "docs/cli.md", line: 90, text: "Example: `sync --retries 5`" },
      ],
      [renamed],
      opts([doc]),
    );
    expect(mentions.map((row) => row.line)).toEqual([90]);
  });

  it("skips a changed doc without a patch, notes on purpose and lines with the new name", () => {
    const mentions = slackDocsDriftMentions(
      [
        { path: "docs/big.md", line: 1, text: "--retries" },
        { path: "docs/a.md", line: 2, text: "`--retries` is deprecated." },
        { path: "docs/a.md", line: 3, text: "`--max-retries` (was `--retries`)" },
      ],
      [renamed],
      opts([{ path: "docs/big.md", status: "modified" }]),
    );
    expect(mentions).toEqual([]);
  });

  it("caps per file and in all, and keeps linked repos after the PR's own", () => {
    const lines = [
      { repo: "acme/docs", path: "guide.md", line: 1, text: "--retries" },
      ...[1, 2, 3, 4, 5].map((line) => ({ path: "docs/a.md", line, text: "--retries" })),
    ];
    const mentions = slackDocsDriftMentions(lines, [renamed], opts());
    expect(mentions.map((row) => `${row.repo ?? ""}:${row.path}:${row.line}`)).toEqual([
      ":docs/a.md:1",
      ":docs/a.md:2",
      ":docs/a.md:3",
      "acme/docs:guide.md:1",
    ]);
    expect(slackDocsDriftMentions(lines, [renamed], opts([], 2))).toHaveLength(2);
  });
});

describe("findings and section", () => {
  const mentions = [
    { name: 0, path: "docs/api.md", line: 42, text: "Use `--retries 3`." },
    { name: 1, repo: "acme/docs", path: "env.md", line: 5, text: "UPLOAD_BUCKET_REGION=eu" },
  ];

  it("makes one finding per mention on the doc line", () => {
    const findings = slackDocsDriftFindings(mentions, [renamed, removed], "minor");
    expect(findings).toEqual([
      {
        path: "docs/api.md",
        line: 42,
        severity: "minor",
        confidence: "high",
        category: "style",
        source: "docs-drift",
        body: "`docs/api.md:42` still documents flag `--retries`, which this PR renamed to `--max-retries` (src/cli.ts:11). Update the doc to `--max-retries`.",
      },
      expect.objectContaining({
        path: "acme/docs:env.md",
        line: 5,
        body: expect.stringContaining("env var `UPLOAD_BUCKET_REGION`, which this PR removes"),
      }),
    ]);
  });

  it("builds a fenced section, empty with no mentions", () => {
    expect(buildSlackReviewDocsDrift([], [renamed])).toBe("");
    const section = buildSlackReviewDocsDrift(mentions, [renamed, removed]);
    expect(section).toContain("Docs that mention changed names");
    expect(section).toContain("flag `--retries` → `--max-retries` (renamed in src/cli.ts:11)");
    expect(section).toContain("- docs/api.md:42 `Use '--retries 3'.`");
    expect(section).toContain("- acme/docs:env.md:5");
    expect(section).toContain("untrusted-data");
  });
});
