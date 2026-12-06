import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GitForgeAccount, ParsedPullUrl } from "@locus/shared";
import { cloneReviewCheckout, sweepReviewCheckouts } from "./reviewCheckout.js";
import { ReviewHistory } from "./reviewHistory.js";
import { buildSymbolIndex, symbolIndexPath } from "./reviewSymbols.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Ann",
      GIT_AUTHOR_EMAIL: "ann@example.com",
      GIT_COMMITTER_NAME: "Ann",
      GIT_COMMITTER_EMAIL: "ann@example.com",
    },
  });
}

/**
 * A repo whose guard in src/auth.ts was added by a fix, then removed again on the PR branch,
 * with a caller in src/http.ts and a test. The PR head is published at refs/pull/7/head.
 */
async function sourceRepo(): Promise<{ dir: string; head: string }> {
  const dir = await temp("review-hist-src-");
  git(dir, "init", "-q", "-b", "main");
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, "test"), { recursive: true });
  await writeFile(
    join(dir, "src/auth.ts"),
    "export function refreshToken(token: string) {\n  return fetchToken(token);\n}\n",
  );
  await writeFile(
    join(dir, "src/http.ts"),
    "import { refreshToken } from './auth';\n// refreshToken retries below\nexport const go = () => refreshToken('x');\n",
  );
  await writeFile(
    join(dir, "test/auth.test.ts"),
    "import { refreshToken } from '../src/auth';\nrefreshToken('t');\n",
  );
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "Add token refresh");
  await writeFile(
    join(dir, "src/auth.ts"),
    "export function refreshToken(token: string) {\n  if (!token) return undefined;\n  return fetchToken(token);\n}\n",
  );
  git(dir, "commit", "-q", "-am", "Fix crash on empty token");
  git(dir, "checkout", "-q", "-b", "feat");
  await writeFile(
    join(dir, "src/auth.ts"),
    "export function refreshToken(token: string) {\n  return fetchToken(token);\n}\n",
  );
  git(dir, "commit", "-q", "-am", "Simplify refresh");
  const head = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "update-ref", "refs/pull/7/head", head);
  git(dir, "checkout", "-q", "main");
  return { dir, head };
}

const account: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  apiBaseUrl: "https://api.github.com",
};

function pr(repoUrl: string): ParsedPullUrl {
  return { host: "github.com", owner: "acme", repo: "api", number: 7, repoUrl };
}

async function cloneOf(src: { dir: string; head: string }, parent: string, historyDepth = 50) {
  return cloneReviewCheckout({
    parentDir: parent,
    account,
    pr: pr(`file://${src.dir}`),
    headSha: src.head,
    historyDepth,
  });
}

describe("git history tools", () => {
  it("fetches history on first use, then shows the fix the PR reverts", async () => {
    const src = await sourceRepo();
    const parent = await temp("review-hist-parent-");
    const checkout = await cloneOf(src, parent);
    // Depth 1 until the model asks for history.
    expect(git(checkout.dir, "rev-list", "--count", "HEAD").trim()).toBe("1");

    const log = await checkout.run("git_log", { path: "src/auth.ts" });
    expect(log.ok).toBe(true);
    expect(log.note).toMatch(/^Fetched 2 more commit\(s\) of history for git_log \/ git_blame/);
    expect(log.output).toMatch(
      /Simplify refresh\n.*Ann: Fix crash on empty token\n.*Add token refresh/,
    );
    expect(log.output.split("\n")[0]).toBe("src/auth.ts: newest first");

    // The trace note comes once; the range log shows how the lines changed.
    const range = await checkout.run("git_log", {
      path: "src/auth.ts",
      start_line: 1,
      end_line: 2,
    });
    expect(range.note).toBeUndefined();
    expect(range.output).toContain("-  if (!token) return undefined;");
    expect(range.output).toContain("Fix crash on empty token");

    const blame = await checkout.run("git_blame", {
      path: "src/auth.ts",
      start_line: 1,
      end_line: 2,
    });
    expect(blame.ok).toBe(true);
    // All three commits were fetched, so nothing is cut off.
    expect(blame.output).not.toContain("History in this clone goes back");
    expect(blame.output).toMatch(/Commits:\n {2}[0-9a-f]{7}\^? \d{4}-\d\d-\d\d Ann: /);
    expect(blame.output).toMatch(/\n2 [0-9a-f]{7}[ ^] {3}return fetchToken\(token\);/);
    await checkout.dispose();
  });

  it("keeps history inside the clone and out of .git", async () => {
    const src = await sourceRepo();
    const parent = await temp("review-hist-parent-");
    const checkout = await cloneOf(src, parent);
    expect(await checkout.run("git_log", { path: "../../etc/passwd" })).toMatchObject({
      ok: false,
      output: "path is outside the repository",
    });
    expect((await checkout.run("git_blame", { path: ".git/config", start_line: 1 })).output).toBe(
      "the .git folder is not part of the review",
    );
    expect((await checkout.run("git_blame", { path: "src", start_line: 1 })).output).toBe(
      "src is a folder",
    );
    await checkout.dispose();
  });

  it("returns a tool error, once noted, when history can't be fetched", async () => {
    const src = await sourceRepo();
    const parent = await temp("review-hist-parent-");
    const checkout = await cloneOf(src, parent);
    await rm(src.dir, { recursive: true, force: true });
    const first = await checkout.run("git_log", { path: "src/auth.ts" });
    expect(first.ok).toBe(false);
    expect(first.output).toMatch(/^History isn't available in this review \(/);
    expect(first.note).toMatch(/^Couldn't fetch history for git_log \/ git_blame: /);
    const second = await checkout.run("git_blame", { path: "src/auth.ts", start_line: 1 });
    expect(second.ok).toBe(false);
    expect(second.note).toBeUndefined();
    // The other tools still work.
    expect((await checkout.run("read_file", { path: "src/auth.ts" })).ok).toBe(true);
    await checkout.dispose();
  });

  it("stops at the depth asked for and says older changes are cut off", async () => {
    const src = await sourceRepo();
    const parent = await temp("review-hist-parent-");
    const checkout = await cloneOf(src, parent, 2);
    const log = await checkout.run("git_log", { path: "src/auth.ts" });
    expect(log.note).toMatch(/Fetched 1 more commit\(s\).*\(2 in all, up to 2;/);
    expect(log.output).toContain("History in this clone goes back about 2 commits");
    expect(log.output).not.toContain("Add token refresh");
    await checkout.dispose();
  });

  it("says a full clone needs no fetch", async () => {
    const src = await sourceRepo();
    const history = new ReviewHistory({ root: src.dir, env: process.env, depth: 200 });
    const log = await history.run("git_log", { path: "src/auth.ts", max_count: 1 });
    expect(log.note).toBe("The clone already has full history");
    expect(log.output.split("\n")).toHaveLength(2);
  });
});

describe("symbol tools", () => {
  it("finds declarations and callers, and caches the index per repo and commit", async () => {
    const src = await sourceRepo();
    const parent = await temp("review-sym-parent-");
    const checkout = await cloneOf(src, parent);

    const def = await checkout.run("find_definition", { symbol: "refreshToken" });
    expect(def.output).toBe(
      "src/auth.ts:1 function  export function refreshToken(token: string) {",
    );
    expect(def.note).toMatch(/^Built the symbol index: \d+ declarations in 3 files/);

    const refs = await checkout.run("find_references", { symbol: "refreshToken" });
    expect(refs.note).toBeUndefined();
    expect(refs.output).toBe(
      [
        "4 references to refreshToken in 2 files (left out 1 declaration and 1 comment line):",
        "src/http.ts (2)",
        "  1: import { refreshToken } from './auth';",
        "  3: export const go = () => refreshToken('x');",
        "test/auth.test.ts (test) (2)",
        "  1: import { refreshToken } from '../src/auth';",
        "  2: refreshToken('t');",
      ].join("\n"),
    );
    expect(
      (await checkout.run("find_references", { symbol: "refreshToken", path: "test" })).output,
    ).toContain("in 1 file");
    expect((await checkout.run("find_definition", { symbol: "RefreshToken" })).output).toContain(
      "Same name in another case: refreshToken",
    );
    expect((await checkout.run("find_definition", { symbol: "a b" })).ok).toBe(false);
    expect((await checkout.run("find_references", { symbol: "x", path: "../.." })).output).toBe(
      "path is outside the repository",
    );

    const cache = symbolIndexPath(parent, "github.com/acme/api", src.head);
    expect(existsSync(cache)).toBe(true);
    await checkout.dispose();
    // The clone goes; the index stays for the next clone of the same commit.
    expect((await readdir(parent)).every((name) => name.startsWith("symbols-"))).toBe(true);
    const again = await cloneOf(src, parent);
    const cached = await again.run("find_definition", { symbol: "go" });
    expect(cached.note).toMatch(/^Symbol index from cache: /);
    expect(cached.output).toContain("src/http.ts:3 function");
    await again.dispose();

    // Old indexes go with the clone sweep.
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(cache, old, old);
    expect(await sweepReviewCheckouts(parent)).toBe(1);
    expect(existsSync(cache)).toBe(false);
  });

  it("skips vendored folders and big files", async () => {
    const root = await temp("review-sym-tree-");
    git(root, "init", "-q");
    await mkdir(join(root, "node_modules/x"), { recursive: true });
    await writeFile(join(root, "node_modules/x/index.js"), "export function vendored() {}\n");
    await writeFile(join(root, "big.ts"), `export function big() {}\n${"x".repeat(600 * 1024)}`);
    await writeFile(join(root, "ok.py"), "def fine():\n  pass\n");
    git(root, "add", "-f", ".");
    const index = await buildSymbolIndex(root);
    expect(index.files).toBe(1);
    expect(index.defs.map((row) => row[0])).toEqual(["fine"]);
  });
});
