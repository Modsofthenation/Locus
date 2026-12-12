import { describe, expect, it } from "vitest";
import {
  SLACK_LOCAL_BRANCH_KEEP_DAYS,
  dismissSlackLocalFindings,
  formatSlackLocalFindings,
  parseSlackLocalFailOn,
  parseSlackLocalReviewRequest,
  parseSlackRepoSlug,
  pruneSlackLocalBranches,
  slackLocalBranchDismissed,
  slackLocalBranchKey,
  slackLocalDiffFiles,
  slackLocalReviewFails,
  slackLocalReviewPull,
  slackLocalSameFiles,
  slackRepoFromRemote,
  type SlackLocalBranchRecord,
} from "./slackReviewLocal.js";

const DAY = 24 * 60 * 60 * 1000;

describe("slackRepoFromRemote", () => {
  it("maps https, scp-style and ssh remotes to host/owner/repo", () => {
    expect(slackRepoFromRemote("https://github.com/acme/api.git")).toBe("github.com/acme/api");
    expect(slackRepoFromRemote("https://user:tok@github.com/acme/api")).toBe("github.com/acme/api");
    expect(slackRepoFromRemote("git@github.com:acme/api.git")).toBe("github.com/acme/api");
    expect(slackRepoFromRemote("ssh://git@gitlab.com:2222/group/sub/api.git")).toBe(
      "gitlab.com/group/sub/api",
    );
    expect(slackRepoFromRemote("git@ssh.dev.azure.com:v3/org/project/repo")).toBe(
      "ssh.dev.azure.com/org/project/repo",
    );
  });

  it("refuses local paths and hostless remotes", () => {
    expect(slackRepoFromRemote("/srv/git/api.git")).toBeUndefined();
    expect(slackRepoFromRemote("file:///srv/git/api.git")).toBeUndefined();
    expect(slackRepoFromRemote("https://github.com/acme")).toBeUndefined();
    expect(slackRepoFromRemote("")).toBeUndefined();
  });
});

describe("parseSlackLocalReviewRequest", () => {
  it("keeps the fields it knows and needs head or diff", () => {
    expect(
      parseSlackLocalReviewRequest({
        repo: "github.com/acme/api",
        base: "abc123",
        head: "def456",
        branch: "feat/x",
        baseBranch: "main",
        title: " Add x ",
        extra: 1,
      }),
    ).toEqual({
      repo: "github.com/acme/api",
      base: "abc123",
      head: "def456",
      branch: "feat/x",
      baseBranch: "main",
      title: "Add x",
    });
    expect(() => parseSlackLocalReviewRequest({ repo: "github.com/acme/api", base: "a" })).toThrow(
      /head .*or diff/,
    );
    expect(() => parseSlackLocalReviewRequest({ repo: "acme/api", base: "a", head: "b" })).toThrow(
      /host\/owner\/repo/,
    );
    expect(() =>
      parseSlackLocalReviewRequest({ repo: "github.com/acme/api", base: "a b", head: "b" }),
    ).toThrow(/base/);
  });

  it("makes the pipeline's PR shape with number 0", () => {
    expect(slackLocalReviewPull("gitlab.com/group/sub/api")).toEqual({
      host: "gitlab.com",
      owner: "group/sub",
      repo: "api",
      number: 0,
      repoUrl: "https://gitlab.com/group/sub/api",
    });
    expect(parseSlackRepoSlug("github.com/acme")).toBeUndefined();
  });
});

describe("slackLocalDiffFiles", () => {
  it("splits a git diff per file with status and hunks", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 111..222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@",
      " keep",
      "--- removed line that starts with dashes",
      "+added",
      "diff --git a/new.ts b/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.ts",
      "@@ -0,0 +1 @@",
      "+hello",
      "diff --git a/old.ts b/old.ts",
      "deleted file mode 100644",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      "diff --git a/x.ts b/y.ts",
      "similarity index 100%",
      "rename from x.ts",
      "rename to y.ts",
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
      "",
    ].join("\n");
    expect(slackLocalDiffFiles(diff)).toEqual([
      {
        path: "src/a.ts",
        status: "modified",
        patch: "@@ -1,2 +1,2 @@\n keep\n--- removed line that starts with dashes\n+added",
      },
      { path: "new.ts", status: "added", patch: "@@ -0,0 +1 @@\n+hello" },
      { path: "old.ts", status: "removed", patch: "@@ -1 +0,0 @@\n-bye" },
      { path: "y.ts", status: "renamed", previousPath: "x.ts" },
      { path: "logo.png", status: "modified" },
    ]);
  });

  it("reads a diff without diff --git lines", () => {
    const diff = [
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1 +1 @@",
      "-c",
      "+d",
    ].join("\n");
    const files = slackLocalDiffFiles(diff);
    expect(files.map((row) => [row.path, row.patch])).toEqual([
      ["a.ts", "@@ -1 +1 @@\n-a\n+b"],
      ["b.ts", "@@ -1 +1 @@\n-c\n+d"],
    ]);
    expect(slackLocalSameFiles(files, [...files].reverse())).toBe(true);
    expect(slackLocalSameFiles(files, files.slice(1))).toBe(false);
  });
});

describe("local branch records", () => {
  const pr = { host: "GitHub.com", owner: "Acme", repo: "API" };
  const finding = { path: "src/a.ts", line: 2, severity: "major" as const, body: "B is wrong" };

  it("dismisses by number, once, and carries over to the PR of the branch", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    const record: SlackLocalBranchRecord = {
      at: new Date(now).toISOString(),
      base: "abc",
      findings: [finding, { ...finding, line: 9, body: "Other" }],
    };
    expect(dismissSlackLocalFindings(record, [1, 7], now).map((row) => row.id)).toEqual([1]);
    expect(dismissSlackLocalFindings(record, "all", now).map((row) => row.id)).toEqual([2]);
    expect(record.dismissed).toHaveLength(2);
    const key = slackLocalBranchKey(pr, "refs/heads/feat/x");
    expect(key).toBe("github.com/acme/api#feat/x");
    const records = { [key]: record };
    expect(slackLocalBranchDismissed(records, pr, "feat/x", now)).toHaveLength(2);
    expect(slackLocalBranchDismissed(records, pr, "other", now)).toEqual([]);
    const later = now + (SLACK_LOCAL_BRANCH_KEEP_DAYS + 1) * DAY;
    expect(slackLocalBranchDismissed(records, pr, "feat/x", later)).toEqual([]);
    expect(pruneSlackLocalBranches(records, later)).toEqual({});
    expect(Object.keys(pruneSlackLocalBranches(records, now))).toEqual([key]);
  });
});

describe("fail-on and the terminal list", () => {
  it("fails on the level or worse, major by default", () => {
    expect(parseSlackLocalFailOn(undefined)).toBe("major");
    expect(parseSlackLocalFailOn("NIT")).toBe("nit");
    expect(parseSlackLocalFailOn("never")).toBe("none");
    expect(parseSlackLocalFailOn("huge")).toBeUndefined();
    const rows = [{ severity: "minor" as const }];
    expect(slackLocalReviewFails(rows, "major")).toBe(false);
    expect(slackLocalReviewFails(rows, "minor")).toBe(true);
    expect(slackLocalReviewFails([{ severity: "blocker" }], "major")).toBe(true);
    expect(slackLocalReviewFails([{ severity: "blocker" }], "none")).toBe(false);
    expect(slackLocalReviewFails([], "nit")).toBe(false);
  });

  it("lists findings with severity, category, file:line and body", () => {
    expect(
      formatSlackLocalFindings([
        {
          id: 1,
          path: "src/a.ts",
          line: 2,
          severity: "major",
          category: "bug",
          body: "B\nis wrong",
        },
      ]),
    ).toEqual(["#1 major · bug  src/a.ts:2", "    B\n    is wrong"]);
    expect(formatSlackLocalFindings([])).toEqual(["No findings."]);
  });
});
