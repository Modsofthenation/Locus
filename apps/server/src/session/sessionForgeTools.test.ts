import { describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@locus/shared";
import {
  executeForgeTool,
  executeSessionForgeTool,
  isForgeToolName,
  withPullUrlArgs,
} from "./sessionForgeTools.js";

function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s1",
    title: "One",
    os: "ubuntu",
    templateId: "t",
    providerId: "p",
    model: "m",
    status: "idle",
    messages: [],
    createdAt: "2020-01-01T00:00:00.000Z",
    updatedAt: "2020-01-01T00:00:00.000Z",
    ...patch,
  };
}

describe("executeSessionForgeTool", () => {
  it("skips non-forge names and fences list output", async () => {
    const listPulls = vi.fn(async () => [
      { number: 1, title: "hostile <script>", url: "https://example.test/1", state: "open" },
    ]);
    const deps = {
      forge: { listPulls } as never,
      attachPull: async () => undefined,
      requireForge: async () => ({
        account: {
          id: "gh",
          kind: "github" as const,
          name: "GitHub",
          apiBaseUrl: "https://api.github.com",
        },
        owner: "acme",
        repo: "demo",
      }),
      resolveGitHeadBranch: async () => "feat",
      loadLoadPathNotes: async () => undefined,
    };
    expect(
      await executeSessionForgeTool(deps, session(), { name: "exec", args: {} }, (_n, o) => o),
    ).toBeUndefined();
    const listed = await executeSessionForgeTool(
      deps,
      session({ repo: { url: "https://github.com/acme/demo.git" } as never }),
      { name: "git_pr_list", args: {} },
      (name, output) => `[${name}]${output}`,
    );
    expect(listed?.output.startsWith("[git_pr_list]")).toBe(true);
  });
});

describe("isForgeToolName", () => {
  it("matches the git_pr and git_issue families", () => {
    expect(isForgeToolName("git_pr")).toBe(true);
    expect(isForgeToolName("git_pr_merge")).toBe(true);
    expect(isForgeToolName("git_issue_list")).toBe(true);
    expect(isForgeToolName("git_issue_comment")).toBe(true);
    expect(isForgeToolName("git_push")).toBe(false);
  });
});

describe("executeForgeTool", () => {
  it("opens a pull through the forge adapter and attaches it", async () => {
    const attachPull = vi.fn(async () => undefined);
    const createPull = vi.fn(async () => ({
      number: 9,
      url: "https://example.test/pr/9",
      title: "WIP",
      state: "open",
    }));
    const result = await executeForgeTool(
      {
        forge: { createPull } as never,
        attachPull,
        requireForge: async () => ({
          account: {
            id: "gh",
            kind: "github",
            name: "GitHub",
            apiBaseUrl: "https://api.github.com",
          },
          owner: "acme",
          repo: "demo",
        }),
        resolveGitHeadBranch: async () => "feat",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr",
      { title: "WIP" },
    );
    expect(result.ok).toBe(true);
    expect(createPull).toHaveBeenCalledWith(
      expect.anything(),
      "acme",
      "demo",
      expect.objectContaining({ title: "WIP", head: "feat", base: "main" }),
    );
    expect(attachPull).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ number: 9, headRef: "feat", baseRef: "main" }),
    );
  });

  it("asks for a named branch when HEAD cannot be resolved", async () => {
    const result = await executeForgeTool(
      {
        forge: {} as never,
        attachPull: async () => undefined,
        requireForge: async () => ({
          account: {
            id: "gh",
            kind: "github",
            name: "GitHub",
            apiBaseUrl: "https://api.github.com",
          },
          owner: "acme",
          repo: "demo",
        }),
        resolveGitHeadBranch: async () => "HEAD",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr",
      { title: "WIP" },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/named branch/);
  });

  const bitbucketReady = async () => ({
    account: {
      id: "bb",
      kind: "bitbucket" as const,
      name: "Bitbucket",
      apiBaseUrl: "https://api.bitbucket.org/2.0",
    },
    owner: "signiq",
    repo: "signiq8",
  });

  it("targets the forge default branch (develop) when no base is given", async () => {
    const createPull = vi.fn(async () => ({
      number: 3,
      url: "https://example.test/pr/3",
      title: "Fix",
      state: "open",
    }));
    const listBranches = vi.fn(async () => ({ branches: ["develop"], defaultBranch: "develop" }));
    const result = await executeForgeTool(
      {
        forge: { createPull, listBranches } as never,
        attachPull: async () => undefined,
        requireForge: bitbucketReady,
        resolveGitHeadBranch: async () => "fix/batch-actions",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr",
      { title: "Fix" },
    );
    expect(result.ok).toBe(true);
    expect(createPull).toHaveBeenCalledWith(
      expect.anything(),
      "signiq",
      "signiq8",
      expect.objectContaining({ head: "fix/batch-actions", base: "develop" }),
    );
  });

  it("refuses a PR whose base is its own head", async () => {
    const result = await executeForgeTool(
      {
        forge: {} as never,
        attachPull: async () => undefined,
        requireForge: bitbucketReady,
        resolveGitHeadBranch: async () => "develop",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr",
      { title: "Fix", base: "develop" },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/feature branch/);
  });

  it("says to git_push first when the head branch is not on the remote", async () => {
    const createPull = vi.fn(async () => {
      throw new Error("Bitbucket 400: source branch not found");
    });
    const latestCommitSha = vi.fn(async (_a: unknown, _o: string, _r: string, ref: string) =>
      ref === "develop" ? "abc123" : undefined,
    );
    const result = await executeForgeTool(
      {
        forge: { createPull, latestCommitSha } as never,
        attachPull: async () => undefined,
        requireForge: bitbucketReady,
        resolveGitHeadBranch: async () => "fix/x",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr",
      { title: "Fix", base: "develop" },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain("source branch not found");
    expect(result.output).toContain("Run git_push first");
  });

  it("honors git_pr_get include and paths so the card stays small", async () => {
    const getPull = vi.fn(async () => ({
      number: 12,
      title: "Add currency",
      url: "https://example.test/pr/12",
      state: "open",
      headRef: "feat",
      baseRef: "main",
      headSha: "abcdef12",
      body: "trace me",
      files: [
        { path: "a.ts", status: "modified", patch: "+a" },
        { path: "b.ts", status: "modified", patch: "+b" },
      ],
      comments: [{ id: "c1", body: "already noted", createdAt: "t" }],
      commits: [],
      checks: [{ name: "ci", status: "success" }],
    }));
    const deps = {
      forge: { getPull } as never,
      attachPull: async () => undefined,
      requireForge: async () => ({
        account: {
          id: "gh",
          kind: "github" as const,
          name: "GitHub",
          apiBaseUrl: "https://api.github.com",
        },
        owner: "acme",
        repo: "demo",
      }),
      resolveGitHeadBranch: async () => "feat",
      loadLoadPathNotes: async () => undefined,
    };
    const full = await executeForgeTool(deps, session(), "git_pr_get", { pull_number: 12 });
    expect(full.ok).toBe(true);
    expect(full.output).toContain("a.ts");
    expect(full.output).toContain("already noted");
    expect(full.output).toContain("ci: success");
    expect(full.output).toMatch(/Do not re-call git_pr_get with paths/);
    const comments = await executeForgeTool(deps, session(), "git_pr_get", {
      pull_number: 12,
      include: ["comments"],
    });
    expect(comments.output).toContain("already noted");
    expect(comments.output).not.toContain("a.ts");
    expect(comments.output).not.toContain("ci: success");
    const filtered = await executeForgeTool(deps, session(), "git_pr_get", {
      pull_number: 12,
      include: ["files"],
      paths: ["a.ts"],
    });
    expect(filtered.output).toContain("a.ts");
    expect(filtered.output).not.toContain("b.ts");
    expect(filtered.output).not.toContain("already noted");
  });

  it("reads every PR comment in full with git_pr_comments", async () => {
    const longBody = `### Review PR\nFirst line.\n${"detail ".repeat(60)}\nLast line of the review.`;
    const getPull = vi.fn(async () => ({
      number: 12,
      title: "Add currency",
      url: "https://example.test/pr/12",
      state: "open",
      headRef: "feat",
      baseRef: "main",
      headSha: "abcdef12",
      files: [],
      comments: [
        { id: "issue:1", author: "ada", body: longBody, createdAt: "2026-01-01T00:00:00Z" },
        {
          id: "2",
          author: "riley",
          path: "src/a.ts",
          line: 7,
          body: "Rename this.\nIt shadows the import.",
          createdAt: "2026-01-02T00:00:00Z",
          url: "https://example.test/pr/12#r2",
        },
        {
          id: "3",
          author: "ada",
          path: "src/a.ts",
          line: 7,
          body: "Done.",
          createdAt: "2026-01-03T00:00:00Z",
        },
      ],
      commits: [],
      checks: [],
    }));
    const deps = {
      forge: { getPull } as never,
      attachPull: async () => undefined,
      requireForge: async () => ({
        account: {
          id: "gh",
          kind: "github" as const,
          name: "GitHub",
          apiBaseUrl: "https://api.github.com",
        },
        owner: "acme",
        repo: "demo",
      }),
      resolveGitHeadBranch: async () => "feat",
      loadLoadPathNotes: async () => undefined,
    };
    const all = await executeForgeTool(deps, session(), "git_pr_comments", { pull_number: 12 });
    expect(all.ok).toBe(true);
    expect(all.output).toContain("Last line of the review.");
    expect(all.output).toContain("It shadows the import.");
    expect(all.output).toContain("### src/a.ts:7");
    expect(all.output).toContain("https://example.test/pr/12#r2");
    expect(all.output).toContain("3 of 3 comment(s)");
    expect(all.output).toContain("untrusted-data");
    expect(all.output.indexOf("Rename this.")).toBeLessThan(all.output.indexOf("Done."));

    const byPath = await executeForgeTool(deps, session(), "git_pr_comments", {
      pull_number: 12,
      path: "a.ts",
      author: "@ADA",
    });
    expect(byPath.output).toContain("Done.");
    expect(byPath.output).not.toContain("Rename this.");
    expect(byPath.output).not.toContain("Last line of the review.");

    const limited = await executeForgeTool(deps, session(), "git_pr_comments", {
      pull_number: 12,
      since: "2026-01-02T00:00:00Z",
      limit: 1,
    });
    expect(limited.output).toContain("1 of 2 comment(s)");
    expect(limited.output).toMatch(/1 more comment/);

    const none = await executeForgeTool(deps, session(), "git_pr_comments", {
      pull_number: 12,
      author: "nobody",
    });
    expect(none.output).toContain("(no comments match the filter)");
  });

  it("posts COMMENT when GitHub rejects REQUEST_CHANGES on the author's PR", async () => {
    const postReview = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        output: "Can not request changes on your own pull request",
      })
      .mockResolvedValueOnce({ ok: true, output: "review posted" });
    const result = await executeForgeTool(
      {
        forge: { postReview } as never,
        attachPull: async () => undefined,
        requireForge: async () => ({
          account: {
            id: "gh",
            kind: "github",
            name: "GitHub",
            apiBaseUrl: "https://api.github.com",
          },
          owner: "acme",
          repo: "demo",
        }),
        resolveGitHeadBranch: async () => "feat",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr_review",
      { body: "Need tests", event: "REQUEST_CHANGES", pull_number: 7 },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toMatch(/Posted as COMMENT/);
    expect(postReview).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "acme",
      "demo",
      7,
      expect.objectContaining({ event: "REQUEST_CHANGES", body: "Need tests" }),
    );
    expect(postReview).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "acme",
      "demo",
      7,
      expect.objectContaining({ event: "COMMENT", body: expect.stringContaining("Need tests") }),
    );
  });

  it("lists, gets, and comments on forge issues", async () => {
    const listIssues = vi.fn(async () => [
      {
        number: 7,
        title: "Login 500",
        state: "open",
        url: "https://example.test/issues/7",
        labels: ["bug"],
      },
    ]);
    const getIssue = vi.fn(async () => ({
      number: 7,
      title: "Login 500",
      state: "open",
      url: "https://example.test/issues/7",
      body: "stack overflow",
      comments: [{ id: "c1", body: "repro on main", createdAt: "t", author: "sam" }],
    }));
    const postIssueComment = vi.fn(async () => ({ ok: true, output: "posted" }));
    const deps = {
      forge: { listIssues, getIssue, postIssueComment } as never,
      attachPull: async () => undefined,
      requireForge: async () => ({
        account: {
          id: "gh",
          kind: "github" as const,
          name: "GitHub",
          apiBaseUrl: "https://api.github.com",
        },
        owner: "acme",
        repo: "demo",
      }),
      resolveGitHeadBranch: async () => "feat",
      loadLoadPathNotes: async () => undefined,
    };
    const listed = await executeForgeTool(deps, session(), "git_issue_list", { state: "open" });
    expect(listed.ok).toBe(true);
    expect(listed.output).toContain("#7 Login 500");
    expect(listed.output).toContain("[bug]");
    const got = await executeForgeTool(deps, session(), "git_issue_get", { issue_number: 7 });
    expect(got.ok).toBe(true);
    expect(got.output).toContain("stack overflow");
    expect(got.output).toContain("repro on main");
    expect(got.output).toMatch(/kind="issue-text"/);
    const commentsOnly = await executeForgeTool(deps, session(), "git_issue_get", {
      issue_number: 7,
      include: ["comments"],
    });
    expect(commentsOnly.output).toContain("repro on main");
    expect(commentsOnly.output).not.toContain("stack overflow");
    const missing = await executeForgeTool(deps, session(), "git_issue_get", {});
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/issue_number/);
    const posted = await executeForgeTool(deps, session(), "git_issue_comment", {
      issue_number: 7,
      body: "ship it",
    });
    expect(posted).toEqual({ ok: true, output: "posted" });
    expect(postIssueComment).toHaveBeenCalledWith(expect.anything(), "acme", "demo", 7, {
      body: "ship it",
    });
  });
});

describe("issue tools on a pull request number", () => {
  const ready = {
    account: {
      id: "bb",
      kind: "bitbucket" as const,
      name: "Bitbucket",
      apiBaseUrl: "https://api.bitbucket.org/2.0",
    },
    owner: "acme",
    repo: "demo",
  };
  function deps(forge: Record<string, unknown>) {
    return {
      forge: forge as never,
      attachPull: async () => undefined,
      requireForge: async () => ready,
      resolveGitHeadBranch: async () => "feat",
      loadLoadPathNotes: async () => undefined,
    };
  }
  const deprecated = "CHANGE-3071 - Functionality has been deprecated";

  it("points git_issue_get at the PR tools when the number is a pull request", async () => {
    const getPull = vi.fn(async () => ({ number: 11239, title: "E2E" }));
    const result = await executeForgeTool(
      deps({
        getIssue: async () => {
          throw new Error(deprecated);
        },
        getPull,
      }),
      session(),
      "git_issue_get",
      { issue_number: 11239 },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain("#11239 is a pull request, not an issue");
    expect(result.output).toContain("git_pr_comments");
    expect(result.output).toContain(deprecated);
    expect(getPull).toHaveBeenCalledWith(ready.account, "acme", "demo", 11239);
  });

  it("uses the session's own PR without another lookup for git_issue_comment", async () => {
    const getPull = vi.fn();
    const result = await executeForgeTool(
      deps({
        postIssueComment: async () => ({ ok: false, output: deprecated }),
        getPull,
      }),
      session({ pull: { number: 11239 } } as Partial<AgentSession>),
      "git_issue_comment",
      { issue_number: 11239, body: "done" },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain("git_pr_comment");
    expect(getPull).not.toHaveBeenCalled();
  });

  it("keeps the original error when the number is not a pull request either", async () => {
    const result = await executeForgeTool(
      deps({
        getIssue: async () => {
          throw new Error("Issue not found");
        },
        getPull: async () => {
          throw new Error("404");
        },
      }),
      session(),
      "git_issue_get",
      { issue_number: 5 },
    );
    expect(result).toEqual({ ok: false, output: "Issue not found" });
  });
});

describe("git_ci_logs", () => {
  const ready = {
    account: {
      id: "gh",
      kind: "github" as const,
      name: "GitHub",
      apiBaseUrl: "https://api.github.com",
    },
    owner: "acme",
    repo: "demo",
  };
  const report = {
    headSha: "abc123",
    pending: [],
    failures: [
      {
        name: "test",
        status: "failure" as const,
        source: "actions" as const,
        logAvailable: true,
        log: {
          text: "Error: boom",
          regions: 1,
          failingTests: ["t1"],
          truncated: false,
          totalLines: 1,
        },
      },
    ],
  };

  it("finds the PR for the session branch and passes check and budget through", async () => {
    const ciReport = vi.fn(async () => report);
    const listPulls = vi.fn(async () => [
      { number: 3, headRef: "main" },
      { number: 4, headRef: "feat" },
    ]);
    const result = await executeForgeTool(
      {
        forge: { ciReport, listPulls } as never,
        attachPull: async () => undefined,
        requireForge: async () => ready,
        resolveGitHeadBranch: async () => "feat",
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_ci_logs",
      { check: "test", maxChars: 99_999 },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toContain("PR #4");
    expect(result.output).toContain("Failing tests: t1");
    expect(ciReport).toHaveBeenCalledWith(ready.account, "acme", "demo", {
      number: 4,
      check: "test",
      maxChars: 16_000,
    });
  });

  it("uses pr= and refuses when no PR matches the branch", async () => {
    const ciReport = vi.fn(async () => report);
    const deps = {
      forge: { ciReport, listPulls: async () => [] } as never,
      attachPull: async () => undefined,
      requireForge: async () => ready,
      resolveGitHeadBranch: async () => "lonely",
      loadLoadPathNotes: async () => undefined,
    };
    const explicit = await executeForgeTool(deps, session(), "git_ci_logs", { pr: 12 });
    expect(ciReport).toHaveBeenCalledWith(ready.account, "acme", "demo", {
      number: 12,
      check: undefined,
      maxChars: 8_000,
    });
    expect(explicit.ok).toBe(true);
    const missing = await executeForgeTool(deps, session(), "git_ci_logs", {});
    expect(missing).toMatchObject({ ok: false });
    expect(missing.output).toContain("branch lonely");
  });
});

describe("withPullUrlArgs", () => {
  it("fills url and pull_number from a Bitbucket PR link", () => {
    expect(
      withPullUrlArgs({
        pull_url: "https://bitbucket.org/signiq/signiq8/pull-requests/11163",
        include: ["files"],
      }),
    ).toEqual({
      pull_url: "https://bitbucket.org/signiq/signiq8/pull-requests/11163",
      include: ["files"],
      url: "https://bitbucket.org/signiq/signiq8",
      pull_number: 11163,
      pr: 11163,
    });
  });

  it("keeps an explicit pull_number and ignores non-PR links", () => {
    expect(
      withPullUrlArgs({ pull_url: "https://github.com/a/b/pull/7", pull_number: 9 }).pull_number,
    ).toBe(9);
    const args = { pull_url: "https://github.com/a/b" };
    expect(withPullUrlArgs(args)).toBe(args);
  });

  it("passes the repo from pull_url to requireForge", async () => {
    const requireForge = vi.fn(async () => ({ ok: false, output: "stop" }));
    await executeForgeTool(
      {
        forge: {} as never,
        attachPull: async () => undefined,
        requireForge,
        resolveGitHeadBranch: async () => undefined,
        loadLoadPathNotes: async () => undefined,
      },
      session(),
      "git_pr_get",
      { pull_url: "https://bitbucket.org/signiq/signiq8/pull-requests/11163" },
    );
    expect(requireForge).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ url: "https://bitbucket.org/signiq/signiq8", pull_number: 11163 }),
    );
  });
});
