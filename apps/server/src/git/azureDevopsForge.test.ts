import { describe, expect, it } from "vitest";
import type { GitForgeAccount } from "@locus/shared";
import { ForgeClient } from "./forge.js";

const account: GitForgeAccount = {
  id: "az",
  kind: "azuredevops",
  name: "Azure DevOps",
  token: "pat",
  apiBaseUrl: "https://dev.azure.com/acme",
};

const ROOT = "https://dev.azure.com/acme/Web/_apis/git/repositories/api";
const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const FIRST = "d".repeat(40);

interface Call {
  method: string;
  url: string;
  body?: unknown;
}

type Route = (call: Call) => Response | undefined;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status });
}

function client(route: Route): { forge: ForgeClient; calls: Call[] } {
  const calls: Call[] = [];
  const forge = new ForgeClient(async (input, init) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
    };
    calls.push(call);
    return route(call) ?? json({ message: `no route for ${call.method} ${call.url}` }, 404);
  });
  return { forge, calls };
}

const path = (url: string) => decodeURIComponent(new URL(url).pathname);
const query = (url: string, key: string) => new URL(url).searchParams.get(key);

/** `items` answers: `src/a.ts` at the base and head commits. */
function items(call: Call): Response | undefined {
  if (!call.url.startsWith(`${ROOT}/items?`) || call.method !== "GET") return undefined;
  const file = query(call.url, "path");
  const version = query(call.url, "versionDescriptor.version");
  if (file === "/src/a.ts" && version === BASE) return json({ content: "one\ntwo\nthree\n" });
  if (file === "/src/a.ts" && version === HEAD) return json({ content: "one\nTWO\nthree\n" });
  if (file === "/src/new.ts" && version === HEAD) return json({ content: "fresh\n" });
  if (file === "/REVIEW.md" && version === "main") return json({ content: "# Review\n" });
  return json({ message: "not found" }, 404);
}

function diff(common = BASE): Route {
  return (call) =>
    call.url.startsWith(`${ROOT}/diffs/commits?`)
      ? json({
          commonCommit: common,
          changes: [
            { item: { path: "/src", isFolder: true, gitObjectType: "tree" }, changeType: "edit" },
            { item: { path: "/src/a.ts", gitObjectType: "blob" }, changeType: "edit" },
            { item: { path: "/src/new.ts", gitObjectType: "blob" }, changeType: "add" },
          ],
        })
      : undefined;
}

const threads = {
  value: [
    {
      id: 5,
      threadContext: {
        filePath: "/src/a.ts",
        rightFileStart: { line: 1, offset: 1 },
        rightFileEnd: { line: 2, offset: 1 },
      },
      pullRequestThreadContext: { iterationContext: { secondComparingIteration: 1 } },
      comments: [
        {
          id: 1,
          content: "This drops the error.",
          commentType: "text",
          author: { displayName: "Carol" },
          publishedDate: "2026-01-02T00:00:00Z",
        },
        { id: 2, content: "Agreed.", commentType: "text", author: { displayName: "Dan" } },
      ],
    },
    {
      id: 6,
      comments: [{ id: 1, content: "Policy updated", commentType: "system" }],
    },
    { id: 7, comments: [{ id: 1, content: "General note", commentType: "text" }] },
  ],
};

describe("Azure DevOps forge for the Slack reviewer", () => {
  it("reads a PR with files diffed from the merge base, anchored comments and commits", async () => {
    const { forge, calls } = client((call) => {
      if (call.url.startsWith(`${ROOT}/pullrequests/12?`)) {
        return json({
          pullRequestId: 12,
          title: "Add retry",
          description: "Body",
          status: "active",
          url: `${ROOT}/pullRequests/12`,
          sourceRefName: "refs/heads/feature",
          targetRefName: "refs/heads/main",
          lastMergeSourceCommit: { commitId: HEAD },
          lastMergeTargetCommit: { commitId: "e".repeat(40) },
          createdBy: { displayName: "Alice" },
          labels: [{ name: "no-review", active: true }],
        });
      }
      if (call.url.startsWith(`${ROOT}/pullRequests/12/threads?`)) return json(threads);
      if (call.url.startsWith(`${ROOT}/pullRequests/12/commits?`)) {
        return json({
          value: [
            { commitId: HEAD, comment: "fix", author: { name: "A", date: "2026-01-03T00:00:00Z" } },
            { commitId: FIRST, comment: "start", author: { date: "2026-01-01T00:00:00Z" } },
          ],
        });
      }
      return diff()(call) ?? items(call);
    });
    const pull = await forge.getPull(account, "acme/Web", "api", 12);
    expect(pull).toMatchObject({
      number: 12,
      headSha: HEAD,
      baseRef: "main",
      url: "https://dev.azure.com/acme/Web/_git/api/pullrequest/12",
      labels: ["no-review"],
    });
    // The merge-base answer is the base side, not the target branch's tip.
    const diffCall = calls.find((row) => row.url.includes("/diffs/commits"))!;
    expect(query(diffCall.url, "baseVersion")).toBe("e".repeat(40));
    expect(pull.files).toEqual([
      {
        path: "src/a.ts",
        status: "modified",
        patch: "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three",
      },
      { path: "src/new.ts", status: "added", patch: "@@ -0,0 +1,1 @@\n+fresh" },
    ]);
    expect(pull.comments).toEqual([
      expect.objectContaining({ path: "src/a.ts", line: 2, side: "RIGHT", author: "Carol" }),
      expect.objectContaining({ path: "src/a.ts", line: 2, body: "Agreed." }),
      expect.objectContaining({ body: "General note" }),
    ]);
    expect(pull.comments[2]).not.toHaveProperty("path");
    expect(pull.commits.map((row) => row.sha)).toEqual([HEAD, FIRST]);
  });

  it("lists every state for a repo build", async () => {
    const { forge, calls } = client((call) =>
      call.url.includes("/pullrequests?")
        ? json({ value: [{ pullRequestId: 3, status: "completed", title: "t" }] })
        : undefined,
    );
    const rows = await forge.listPulls(account, "acme/Web", "api", "all");
    expect(query(calls[0]!.url, "searchCriteria.status")).toBe("all");
    expect(rows[0]).toMatchObject({
      state: "merged",
      url: "https://dev.azure.com/acme/Web/_git/api/pullrequest/3",
    });
  });

  it("posts findings as anchored threads and the summary as a closed general thread", async () => {
    const { forge, calls } = client((call) =>
      call.method === "POST" && call.url.startsWith(`${ROOT}/pullRequests/12/threads?`)
        ? json({ id: 1 })
        : undefined,
    );
    await forge.postReview(account, "acme/Web", "api", 12, {
      event: "COMMENT",
      body: "Summary",
      comments: [
        { path: "src/a.ts", line: 9, startLine: 7, side: "RIGHT", body: "Range" },
        { path: "src/b.ts", line: 3, side: "LEFT", body: "Removed line" },
      ],
    });
    expect(calls.map((row) => row.body)).toEqual([
      {
        comments: [{ parentCommentId: 0, content: "Range", commentType: 1 }],
        status: 1,
        threadContext: {
          filePath: "/src/a.ts",
          rightFileStart: { line: 7, offset: 1 },
          rightFileEnd: { line: 9, offset: 1 },
        },
      },
      expect.objectContaining({
        threadContext: {
          filePath: "/src/b.ts",
          leftFileStart: { line: 3, offset: 1 },
          leftFileEnd: { line: 3, offset: 1 },
        },
      }),
      { comments: [{ parentCommentId: 0, content: "Summary", commentType: 1 }], status: 4 },
    ]);
  });

  it("folds a refused comment into the summary, and throws when the first is refused", async () => {
    let n = 0;
    const { forge, calls } = client((call) => {
      if (call.method !== "POST") return undefined;
      n += 1;
      return n === 2 ? json({ message: "bad line" }, 400) : json({ id: n });
    });
    await forge.postReview(account, "acme/Web", "api", 12, {
      event: "COMMENT",
      body: "Summary",
      comments: [
        { path: "src/a.ts", line: 2, body: "One" },
        { path: "src/a.ts", line: 900, body: "Two" },
      ],
    });
    const summary = (calls.at(-1)!.body as { comments: Array<{ content: string }> }).comments[0]!;
    expect(summary.content).toContain("couldn't be placed on their line");
    expect(summary.content).toContain("`src/a.ts:900`");

    const refused = client(() => json({ message: "no" }, 400));
    await expect(
      refused.forge.postReview(account, "acme/Web", "api", 12, {
        event: "COMMENT",
        body: "S",
        comments: [{ path: "x.ts", line: 1, body: "c" }],
      }),
    ).rejects.toThrow();
    expect(refused.calls).toHaveLength(1);
  });

  it("reads a file at a branch, and diffs two commits only when the base is an ancestor", async () => {
    const { forge } = client((call) => diff()(call) ?? items(call));
    expect(await forge.readFile(account, "acme/Web", "api", "REVIEW.md", "main")).toBe(
      "# Review\n",
    );
    expect(await forge.readFile(account, "acme/Web", "api", "nope.md", "main")).toBeUndefined();
    const files = await forge.compareCommits(account, "acme/Web", "api", BASE, HEAD);
    expect(files?.map((row) => row.path)).toEqual(["src/a.ts", "src/new.ts"]);

    const rebased = client((call) => diff("f".repeat(40))(call) ?? items(call));
    expect(
      await rebased.forge.compareCommits(account, "acme/Web", "api", BASE, HEAD),
    ).toBeUndefined();
  });

  it("sets the merge gate as a PR status on the head's iteration", async () => {
    const { forge, calls } = client((call) => {
      if (call.url.startsWith(`${ROOT}/pullRequests/12/iterations?`)) {
        return json({
          value: [
            { id: 1, sourceRefCommit: { commitId: FIRST } },
            { id: 2, sourceRefCommit: { commitId: HEAD } },
          ],
        });
      }
      if (call.method === "POST" && call.url.startsWith(`${ROOT}/pullRequests/12/statuses?`)) {
        return json({ id: 1 });
      }
      if (call.method === "POST" && call.url.startsWith(`${ROOT}/commits/${HEAD}/statuses?`)) {
        return json({ id: 2 });
      }
      return undefined;
    });
    await forge.setCommitStatus(account, "acme/Web", "api", {
      sha: HEAD,
      number: 12,
      state: "failure",
      context: "locus/review",
      description: "1 major finding open",
      targetUrl: "https://slack.com/archives/C1/p1",
    });
    expect(calls.at(-1)!.body).toEqual({
      state: "failed",
      description: "1 major finding open",
      context: { genre: "locus", name: "review" },
      targetUrl: "https://slack.com/archives/C1/p1",
      iterationId: 2,
    });
    await forge.setCommitStatus(account, "acme/Web", "api", {
      sha: HEAD,
      state: "pending",
      context: "review",
      description: "Reviewing",
    });
    expect(path(calls.at(-1)!.url)).toBe(
      `/acme/Web/_apis/git/repositories/api/commits/${HEAD}/statuses`,
    );
    expect(calls.at(-1)!.body).toMatchObject({ state: "pending", context: { name: "review" } });
  });

  it("cuts a branch and pushes one file for a REVIEW.md proposal", async () => {
    const { forge, calls } = client((call) => {
      if (call.method === "GET" && call.url.startsWith(`${ROOT}/refs?`)) {
        return json({ value: [{ name: "refs/heads/main", objectId: BASE }] });
      }
      if (call.method === "GET" && call.url.startsWith(`${ROOT}/items?`)) return json({});
      if (call.method === "POST" && call.url.startsWith(`${ROOT}/refs?`)) {
        return json({ value: [{ success: true }] });
      }
      if (call.method === "POST" && call.url.startsWith(`${ROOT}/pushes?`)) return json({});
      return undefined;
    });
    await forge.commitFileToNewBranch(account, "acme/Web", "api", {
      branch: "locus/review-conventions-2026-12-10",
      base: "main",
      path: "REVIEW.md",
      content: "# Review\n\nnew\n",
      message: "Add review conventions",
    });
    const posts = calls.filter((row) => row.method === "POST");
    expect(posts[0]!.body).toEqual([
      {
        name: "refs/heads/locus/review-conventions-2026-12-10",
        oldObjectId: "0".repeat(40),
        newObjectId: BASE,
      },
    ]);
    expect(posts[1]!.body).toEqual({
      refUpdates: [{ name: "refs/heads/locus/review-conventions-2026-12-10", oldObjectId: BASE }],
      commits: [
        {
          comment: "Add review conventions",
          changes: [
            {
              changeType: "edit",
              item: { path: "/REVIEW.md" },
              newContent: { content: "# Review\n\nnew\n", contentType: "rawtext" },
            },
          ],
        },
      ],
    });

    const taken = client((call) => {
      if (call.method === "GET" && call.url.includes("/refs?")) {
        return json({ value: [{ name: "refs/heads/main", objectId: BASE }] });
      }
      if (call.method === "GET") return json({}, 404);
      return json({ value: [{ success: false, updateStatus: "createBranchPermissionRequired" }] });
    });
    await expect(
      taken.forge.commitFileToNewBranch(account, "acme/Web", "api", {
        branch: "x",
        base: "main",
        path: "REVIEW.md",
        content: "c",
        message: "m",
        expectNew: true,
      }),
    ).rejects.toThrow("createBranchPermissionRequired");
  });

  it("reads review history pinned to iterations, with the first iteration's merge base", async () => {
    const { forge } = client((call) => {
      if (call.url.startsWith(`${ROOT}/pullRequests/12?`)) {
        return json({ title: "Add retry", createdBy: { displayName: "Alice" } });
      }
      if (call.url.startsWith(`${ROOT}/pullRequests/12/threads?`)) return json(threads);
      if (call.url.startsWith(`${ROOT}/pullRequests/12/iterations?`)) {
        return json({
          value: [
            { id: 2, sourceRefCommit: { commitId: HEAD }, commonRefCommit: { commitId: BASE } },
            { id: 1, sourceRefCommit: { commitId: FIRST }, commonRefCommit: { commitId: BASE } },
          ],
        });
      }
      if (call.url.startsWith(`${ROOT}/pullRequests/12/commits?`)) {
        return json({ value: [{ commitId: HEAD }, { commitId: FIRST }] });
      }
      return undefined;
    });
    const history = await forge.reviewHistory(account, "acme/Web", "api", 12);
    expect(history).toMatchObject({ title: "Add retry", author: "Alice", baseSha: BASE });
    expect(history!.commits.map((row) => row.sha)).toEqual([FIRST, HEAD]);
    expect(history!.comments).toEqual([
      expect.objectContaining({
        path: "src/a.ts",
        commitId: FIRST,
        originalLine: 2,
        originalStartLine: 1,
        author: "Carol",
      }),
      expect.objectContaining({ body: "Agreed.", commitId: FIRST }),
    ]);
  });
});
