import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "@locus/shared";
import { parseArgv, UsageError } from "./args.js";
import type { LocusClient } from "./client.js";
import type { Ctx } from "./commands.js";
import { CliExitError } from "./exit.js";
import {
  cmdLocalReview,
  cmdLocalReviewDismiss,
  collectLocalReview,
  parseLocalReviewFlags,
  pickLocalReviewer,
  type GitRunner,
} from "./localReview.js";

/** A git stand-in: answers by the joined args; anything else fails like git would. */
function fakeGit(extra: Record<string, string> = {}): GitRunner & { calls: string[] } {
  const answers: Record<string, string> = {
    "rev-parse --abbrev-ref HEAD": "feat/x\n",
    "config branch.feat/x.remote": "origin\n",
    remote: "origin\n",
    "remote get-url origin": "git@github.com:acme/api.git\n",
    "symbolic-ref --quiet refs/remotes/origin/HEAD": "refs/remotes/origin/main\n",
    "merge-base HEAD origin/main": "base111\n",
    "rev-parse HEAD": "head222\n",
    "log -1 --format=%s": "Add B\n",
    "branch -r --contains head222": "  origin/feat/x\n",
    "diff base111": "diff --git a/a b/a\n@@ -1 +1 @@\n-a\n+b\n",
    "diff --cached base111": "",
    ...extra,
  };
  const calls: string[] = [];
  const git = (async (args: string[]) => {
    const key = args.join(" ");
    calls.push(key);
    if (key in answers) return answers[key]!;
    throw new Error(`fatal: ${key}`);
  }) as GitRunner & { calls: string[] };
  git.calls = calls;
  return git;
}

function ctx(argv: string[], answer: Record<string, unknown> = {}) {
  const parsed = parseArgv(argv);
  const posts: Array<{ path: string; body: unknown }> = [];
  const out: string[] = [];
  const reviewers = [
    parseSlackReviewer({ id: "r1", name: "API", channelId: "C1" })!,
    parseSlackReviewer({ id: "r2", name: "Web", channelId: "C2", repos: ["acme/web"] })!,
  ];
  const client = {
    get: async () => ({ slackReviewers: reviewers }),
    post: async (path: string, body: unknown) => {
      posts.push({ path, body });
      return answer;
    },
  } as unknown as LocusClient;
  const c: Ctx = {
    client,
    flags: parsed.flags,
    args: parsed.tokens.slice(parsed.tokens[1] === "dismiss" ? 2 : 1),
    json: parsed.flags.json === true,
    write: (text) => out.push(text),
    writeln: (text) => out.push(text),
    err: () => undefined,
  };
  return { c, posts, out, reviewers };
}

describe("locus review flags", () => {
  it("parses mode, base, reviewer and fail-on", () => {
    expect(parseLocalReviewFlags(parseArgv(["review"]).flags)).toEqual({
      mode: "head",
      failOn: "major",
    });
    expect(
      parseLocalReviewFlags(
        parseArgv([
          "review",
          "--staged",
          "--base",
          "origin/dev",
          "--reviewer",
          "API",
          "--fail-on",
          "nit",
        ]).flags,
      ),
    ).toEqual({ mode: "staged", base: "origin/dev", reviewer: "API", failOn: "nit" });
    expect(() =>
      parseLocalReviewFlags(parseArgv(["review", "--staged", "--uncommitted"]).flags),
    ).toThrow(UsageError);
    expect(() => parseLocalReviewFlags(parseArgv(["review", "--fail-on", "huge"]).flags)).toThrow(
      /--fail-on/,
    );
  });
});

describe("collectLocalReview", () => {
  it("sends a pushed head with the merge-base of the default branch", async () => {
    const git = fakeGit();
    expect(await collectLocalReview(git, { mode: "head" })).toEqual({
      repo: "github.com/acme/api",
      base: "base111",
      head: "head222",
      branch: "feat/x",
      baseBranch: "main",
      title: "Add B",
    });
  });

  it("sends a diff for an unpushed head and for uncommitted work", async () => {
    const unpushed = fakeGit({
      "branch -r --contains head222": "",
      "diff base111 head222": "DIFF",
    });
    expect(await collectLocalReview(unpushed, { mode: "head" })).toMatchObject({
      head: "head222",
      diff: "DIFF",
    });
    const work = await collectLocalReview(fakeGit(), { mode: "uncommitted" });
    expect(work.diff).toContain("+b");
    expect(work.head).toBeUndefined();
  });

  it("uses --base when given and refuses a remote it can't map", async () => {
    const git = fakeGit({ "rev-parse --verify origin/dev^{commit}": "dev333\n" });
    expect(await collectLocalReview(git, { mode: "head", base: "origin/dev" })).toMatchObject({
      base: "dev333",
      baseBranch: "dev",
    });
    await expect(
      collectLocalReview(fakeGit({ "remote get-url origin": "/srv/api.git" }), { mode: "head" }),
    ).rejects.toThrow(/host\/owner\/repo/);
  });
});

describe("pickLocalReviewer", () => {
  it("takes --reviewer, the only one, or the only one whose repos fit", () => {
    const { reviewers } = ctx(["review"]);
    expect(pickLocalReviewer(reviewers, "github.com/acme/api", "Web").id).toBe("r2");
    expect(pickLocalReviewer(reviewers.slice(0, 1), "github.com/acme/api", undefined).id).toBe(
      "r1",
    );
    // r1 has no repo list, so both fit acme/web.
    expect(() => pickLocalReviewer(reviewers, "github.com/acme/web", undefined)).toThrow(
      /--reviewer/,
    );
  });
});

describe("locus review", () => {
  const finding = {
    id: 1,
    path: "src/a.ts",
    line: 2,
    severity: "major",
    category: "bug",
    body: "B is wrong",
  };

  it("prints findings like the Slack list and exits 1 on major findings", async () => {
    const { c, posts, out } = ctx(["review", "--reviewer", "r1"], {
      outcome: "commented",
      summary: "One bug.",
      findings: [finding],
      traceId: "t1",
    });
    const err = await cmdLocalReview(c, fakeGit()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliExitError);
    expect((err as CliExitError).code).toBe(1);
    expect(posts[0]!.path).toBe("/api/slack/reviewers/r1/local-review");
    expect(posts[0]!.body).toMatchObject({ repo: "github.com/acme/api", head: "head222" });
    expect(out.join("\n")).toContain("#1 major · bug  src/a.ts:2");
    expect(out.join("\n")).toContain("trace t1");
  });

  it("passes with --fail-on blocker, and exits 2 when the review failed", async () => {
    const ok = ctx(["review", "--reviewer", "r1", "--fail-on", "blocker"], {
      outcome: "commented",
      findings: [finding],
    });
    await expect(cmdLocalReview(ok.c, fakeGit())).resolves.toBeUndefined();
    const failed = ctx(["review", "--reviewer", "r1"], {
      outcome: "failed",
      reason: "couldn't read the diff",
      findings: [],
    });
    await expect(cmdLocalReview(failed.c, fakeGit())).rejects.toMatchObject({ code: 2 });
    const empty = ctx(["review", "--reviewer", "r1", "--staged"]);
    await expect(cmdLocalReview(empty.c, fakeGit())).rejects.toThrow(/No staged changes/);
  });

  it("dismisses findings of the branch's last local review", async () => {
    const { c, posts, out } = ctx(
      ["review", "dismiss", "2", "#3", "by", "design", "--reviewer", "r1"],
      {
        dismissed: [{ id: 2, path: "src/a.ts", line: 4, body: "x" }],
        total: 1,
      },
    );
    await cmdLocalReviewDismiss(c, fakeGit());
    expect(posts[0]).toEqual({
      path: "/api/slack/reviewers/r1/local-review/dismiss",
      body: { repo: "github.com/acme/api", branch: "feat/x", ids: [2, 3], reason: "by design" },
    });
    expect(out.join("\n")).toContain("Dismissed #2 src/a.ts:4");
    const none = ctx(["review", "dismiss"]);
    await expect(cmdLocalReviewDismiss(none.c, fakeGit())).rejects.toThrow(/finding number/);
  });
});
