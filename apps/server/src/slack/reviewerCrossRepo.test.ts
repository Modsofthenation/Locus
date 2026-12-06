import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SLACK_REVIEW_CROSS_REPO_DEFAULT,
  type GitForgeAccount,
  type LinkedRepo,
  type PullFile,
} from "@locus/shared";
import {
  cloneAndGrepRepo,
  crossRepoTargets,
  parseCrossRepoGrep,
  readCrossRepoImpact,
  type CrossRepoGrep,
} from "./reviewerCrossRepo.js";

function linked(
  name: string,
  extra: Partial<LinkedRepo["checkout"]> = {},
  updatedAt = "2026-01-01",
): LinkedRepo {
  return {
    id: name,
    name,
    checkout: { forge: "github", url: `https://github.com/${name}.git`, ref: "main", ...extra },
    createdAt: "2026-01-01",
    updatedAt,
  };
}

const pr = { owner: "acme", repo: "api", repoUrl: "https://github.com/acme/api" };
const removesExport: PullFile[] = [
  {
    path: "src/auth/refresh.ts",
    status: "modified",
    patch:
      "@@ -10,2 +10,1 @@\n import { http } from './http';\n-export async function refreshSession(token: string) {",
  },
];
const settings = { ...SLACK_REVIEW_CROSS_REPO_DEFAULT, enabled: true };
const github: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  apiBaseUrl: "https://api.github.com",
  token: "t0ken",
};

describe("crossRepoTargets", () => {
  it("leaves the PR's own repo out, filters by pattern, dedupes and caps", () => {
    const repos = [
      linked("acme/api"),
      linked("acme/web", {}, "2026-03-01"),
      linked("acme/web", { accountId: "other" }),
      linked("acme/worker", {}, "2026-02-01"),
      linked("other/thing"),
    ];
    expect(
      crossRepoTargets(repos, pr, { patterns: [], max: 8 }).map((row) => row.checkout.url),
    ).toEqual([
      "https://github.com/acme/web.git",
      "https://github.com/acme/worker.git",
      "https://github.com/other/thing.git",
    ]);
    expect(
      crossRepoTargets(repos, pr, { patterns: ["acme/*"], max: 8 }).map((row) => row.name),
    ).toEqual(["acme/web", "acme/worker"]);
    expect(crossRepoTargets(repos, pr, { patterns: [], max: 1 })).toHaveLength(1);
  });
});

describe("parseCrossRepoGrep", () => {
  it("reads -z output and drops the revision prefix", () => {
    expect(
      parseCrossRepoGrep(
        "abc:src/a:b.ts\u000042\u0000await refreshSession(t)\nabc:x\u0000bad\u0000y\n",
        "abc",
      ),
    ).toEqual([{ path: "src/a:b.ts", line: 42, text: "await refreshSession(t)" }]);
  });
});

describe("readCrossRepoImpact", () => {
  it("fetches nothing when the PR changes no contract", async () => {
    let listed = 0;
    let grepped = 0;
    const out = await readCrossRepoImpact({
      settings,
      pr,
      files: [
        {
          path: "src/a.ts",
          status: "modified",
          patch: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
        },
      ],
      linkedRepos: async () => {
        listed++;
        return [linked("acme/web")];
      },
      forges: [],
      parentDir: "/nowhere",
      grep: async () => {
        grepped++;
        return [];
      },
    });
    expect(out.section).toBe("");
    expect(out.usage).toBe("");
    expect(out.note).toContain("no changed exports");
    expect(listed).toBe(0);
    expect(grepped).toBe(0);
  });

  it("says so when there is no other linked repo", async () => {
    const out = await readCrossRepoImpact({
      settings,
      pr,
      files: removesExport,
      linkedRepos: async () => [linked("acme/api")],
      forges: [],
      parentDir: "/nowhere",
      grep: async () => {
        throw new Error("should not run");
      },
    });
    expect(out.note).toBe(
      "Cross-repo impact: 1 contract, but no other linked repo to search (Settings → Repos)",
    );
    expect(out.usage).toBe("");
  });

  it("searches each other repo with one grep, attributes hits and builds the section", async () => {
    const calls: Array<{ repo: string; ref?: string; token?: string; patterns: number }> = [];
    const grep: CrossRepoGrep = async ({ target, patterns }) => {
      calls.push({
        repo: target.repo,
        ...(target.ref ? { ref: target.ref } : {}),
        ...(target.account?.token ? { token: target.account.token } : {}),
        patterns: patterns.length,
      });
      if (target.repo === "acme/web") {
        return [
          { path: "src/api/client.ts", line: 42, text: "  await refreshSession(token)" },
          { path: "src/api/other.ts", line: 3, text: "refreshSessionLater()" },
        ];
      }
      return [];
    };
    const out = await readCrossRepoImpact({
      settings,
      pr,
      files: removesExport,
      linkedRepos: async () => [linked("acme/web"), linked("acme/worker"), linked("acme/api")],
      forges: [github],
      freshToken: async (account) => ({ ...account, token: "fresh" }),
      parentDir: "/nowhere",
      grep,
    });
    expect(calls).toEqual([
      { repo: "acme/web", ref: "main", token: "fresh", patterns: 1 },
      { repo: "acme/worker", ref: "main", token: "fresh", patterns: 1 },
    ]);
    expect(out.hits).toEqual([
      {
        contract: 0,
        repo: "acme/web",
        path: "src/api/client.ts",
        line: 42,
        text: "  await refreshSession(token)",
      },
    ]);
    expect(out.reposSearched).toEqual(["acme/web", "acme/worker"]);
    expect(out.section).toContain("`refreshSession` (removed in src/auth/refresh.ts:11)");
    expect(out.section).toContain("- acme/web:src/api/client.ts:42 `await refreshSession(token)`");
    expect(out.note).toBe("Cross-repo impact: 1 contract, searched 2 repos, 1 use in acme/web");
    expect(out.usage).toBe("checked 2 other repos (1 use)");
  });

  it("keeps going when one repo fails, and notes it", async () => {
    const out = await readCrossRepoImpact({
      settings,
      pr,
      files: removesExport,
      linkedRepos: async () => [linked("acme/web"), linked("acme/worker")],
      forges: [],
      parentDir: "/nowhere",
      grep: async ({ target }) => {
        if (target.repo === "acme/web") throw new Error("Repository not found");
        return [{ path: "a.py", line: 1, text: "refreshSession()" }];
      },
    });
    expect(out.reposSearched).toEqual(["acme/worker"]);
    expect(out.note).toContain("couldn't search acme/web (Repository not found)");
    expect(out.usage).toBe("checked 1 other repo (1 use)");
  });

  it("stops at the deadline with what it has, even if a search ignores the signal", async () => {
    const started = Date.now();
    const out = await readCrossRepoImpact({
      settings,
      pr,
      files: removesExport,
      linkedRepos: async () => [linked("acme/web"), linked("acme/slow")],
      forges: [],
      parentDir: "/nowhere",
      timeoutMs: 50,
      grep: async ({ target }) =>
        target.repo === "acme/slow"
          ? new Promise(() => undefined)
          : [{ path: "a.ts", line: 1, text: "refreshSession()" }],
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(out.reposSearched).toEqual(["acme/web"]);
    expect(out.note).toContain("stopped after 0s");
    expect(out.note).toContain("not searched: acme/slow");
  });

  it("runs at most `concurrency` searches at once and caps hits", async () => {
    let running = 0;
    let peak = 0;
    const out = await readCrossRepoImpact({
      settings: { ...settings, maxHits: 2 },
      pr,
      files: removesExport,
      linkedRepos: async () => ["a", "b", "c", "d", "e"].map((row) => linked(`acme/${row}`)),
      forges: [],
      parentDir: "/nowhere",
      concurrency: 2,
      grep: async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return [{ path: "a.ts", line: 1, text: "refreshSession()" }];
      },
    });
    expect(peak).toBe(2);
    expect(out.hits).toHaveLength(2);
    expect(out.usage).toBe("checked 5 other repos (5 uses)");
    expect(out.section).toContain("… 3 more uses not shown");
  });
});

describe("cloneAndGrepRepo", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  it("fetches a branch at depth 1, greps it without node_modules, and deletes the clone", async () => {
    root = await mkdtemp(join(tmpdir(), "xrepo-test-"));
    const origin = join(root, "origin");
    await mkdir(join(origin, "src"), { recursive: true });
    await mkdir(join(origin, "node_modules", "dep"), { recursive: true });
    await writeFile(
      join(origin, "src", "client.ts"),
      "import x from 'y';\nawait refreshSession(token);\n",
    );
    await writeFile(join(origin, "node_modules", "dep", "index.js"), "refreshSession();\n");
    const run = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: origin,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      });
    run("init", "-q", "-b", "trunk");
    run("add", "-A");
    run("commit", "-q", "-m", "init");
    const parentDir = join(root, "checkouts");
    const lines = await cloneAndGrepRepo({
      target: { repo: "acme/web", url: `file://${origin}`, ref: "trunk" },
      patterns: ["(^|[^A-Za-z0-9_$])refreshSession([^A-Za-z0-9_$]|$)", "neverMatchesAnything"],
      parentDir,
      signal: new AbortController().signal,
    });
    expect(lines).toEqual([
      { path: "src/client.ts", line: 2, text: "await refreshSession(token);" },
    ]);
    expect(await readdir(parentDir)).toEqual([]);
  });
});
