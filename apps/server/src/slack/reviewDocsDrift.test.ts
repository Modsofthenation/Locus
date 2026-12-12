import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SLACK_REVIEW_DOCS_DRIFT_DEFAULT, type LinkedRepo, type PullFile } from "@locus/shared";
import { grepCheckoutDocs, readDocsDrift, type DocsDriftGrep } from "./reviewDocsDrift.js";
import type { CrossRepoGrep } from "./reviewerCrossRepo.js";

const settings = { ...SLACK_REVIEW_DOCS_DRIFT_DEFAULT, enabled: true };
const renamesFlag: PullFile[] = [
  {
    path: "src/cli.ts",
    status: "modified",
    patch: [
      "@@ -10,2 +10,2 @@",
      " program",
      '-  .option("--retries <n>", "retry count")',
      '+  .option("--max-retries <n>", "retry count")',
    ].join("\n"),
  },
];

function linked(name: string): LinkedRepo {
  return {
    id: name,
    name,
    checkout: { forge: "github", url: `https://github.com/${name}.git`, ref: "main" },
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("grepCheckoutDocs", () => {
  it("greps the committed docs at HEAD only", async () => {
    const dir = await mkdtemp(join(tmpdir(), "docs-drift-"));
    dirs.push(dir);
    const run = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
    run("init", "-q", ".");
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs/cli.md"), "# CLI\n\nRun `sync --retries 3`.\n");
    await writeFile(join(dir, "README.md"), "Nothing here.\n");
    await writeFile(join(dir, "cli.ts"), 'program.option("--retries <n>")\n');
    run("add", ".");
    run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    const controller = new AbortController();
    const lines = await grepCheckoutDocs({
      dir,
      patterns: ["(^|[^A-Za-z0-9_$-])--retries([^A-Za-z0-9_$-]|$)"],
      pathspecs: [":(glob)**/*.md"],
      signal: controller.signal,
    });
    expect(lines).toEqual([{ path: "docs/cli.md", line: 3, text: "Run `sync --retries 3`." }]);
  });
});

describe("readDocsDrift", () => {
  it("searches nothing when no public name changed", async () => {
    let grepped = 0;
    const out = await readDocsDrift({
      settings,
      files: [
        {
          path: "src/a.ts",
          status: "modified",
          patch: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
        },
      ],
      dir: "/clone",
      grep: async () => {
        grepped++;
        return [];
      },
    });
    expect(grepped).toBe(0);
    expect(out.note).toBe("Docs drift: no removed or renamed public names");
    expect(out.record).toBeUndefined();
  });

  it("skips the repo's docs with a note when there is no clone", async () => {
    const out = await readDocsDrift({ settings, files: renamesFlag });
    expect(out.findings).toEqual([]);
    expect(out.note).toBe(
      "Docs drift: 1 changed name (`--retries`), no stale mentions, this repo's docs skipped: no clone (turn on cloneRepo)",
    );
    expect(out.record).toEqual({ names: 1, mentions: 0 });
  });

  it("reports stale doc lines, leaves out ones the PR updates, and never throws", async () => {
    const grep: DocsDriftGrep = async ({ patterns, pathspecs }) => {
      expect(patterns).toHaveLength(1);
      expect(pathspecs).toContain(":(glob)docs/**");
      return [
        { path: "docs/cli.md", line: 42, text: "Pass `--retries 3`." },
        { path: "docs/updated.md", line: 5, text: "Old: --retries" },
        { path: "CHANGELOG.md", line: 1, text: "Added --retries" },
      ];
    };
    const files: PullFile[] = [
      ...renamesFlag,
      {
        path: "docs/updated.md",
        status: "modified",
        patch: "@@ -5,1 +5,2 @@\n-Old: --retries\n+Old: --retries\n+New: --max-retries",
      },
    ];
    const out = await readDocsDrift({ settings, files, dir: "/clone", grep });
    expect(out.findings).toEqual([
      expect.objectContaining({
        path: "docs/cli.md",
        line: 42,
        severity: "minor",
        source: "docs-drift",
        body: expect.stringContaining("`docs/cli.md:42` still documents flag `--retries`"),
      }),
    ]);
    expect(out.section).toContain("docs/cli.md:42");
    expect(out.note).toBe(
      "Docs drift: 1 changed name (`--retries`), 1 stale mention in docs/cli.md",
    );
    expect(out.usage).toBe("docs drift: 1 stale mention");

    const failing = await readDocsDrift({
      settings,
      files: renamesFlag,
      dir: "/clone",
      grep: async () => {
        throw new Error("boom");
      },
    });
    expect(failing.note).toContain("couldn't search docs (boom)");
    expect(failing.findings).toEqual([]);
  });

  it("with linkedRepos, searches the other linked repos' docs only", async () => {
    const searched: string[] = [];
    const crossGrep: CrossRepoGrep = async ({ target }) => {
      searched.push(target.repo);
      return [
        { path: "guide/cli.md", line: 9, text: "sync --retries 2" },
        { path: "src/client.ts", line: 3, text: "args.push('--retries')" },
      ];
    };
    const out = await readDocsDrift({
      settings: { ...settings, linkedRepos: true },
      files: renamesFlag,
      dir: "/clone",
      grep: async () => [],
      linked: {
        pr: { repoUrl: "https://github.com/acme/api" },
        repos: async () => [linked("acme/api"), linked("acme/docs")],
        patterns: [],
        max: 8,
        forges: [],
        parentDir: "/nowhere",
        grep: crossGrep,
      },
    });
    expect(searched).toEqual(["acme/docs"]);
    expect(out.findings.map((row) => `${row.path}:${row.line}`)).toEqual([
      "acme/docs:guide/cli.md:9",
    ]);
    expect(out.record).toEqual({ names: 1, mentions: 1, linkedRepos: 1 });
  });
});
