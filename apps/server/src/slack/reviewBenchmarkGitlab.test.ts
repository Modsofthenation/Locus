import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSlackReviewers, type GitForgeAccount, type LocusConfig } from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import { ForgeClient } from "../git/forge.js";
import { gitlabDiscussionComments } from "../git/gitlabReviewHistory.js";
import { SlackReviewerService } from "./slackReviewer.js";

const gitlab: GitForgeAccount = {
  id: "gl",
  kind: "gitlab",
  name: "GitLab",
  username: "locus-reviewer",
  token: "glpat-test",
  apiBaseUrl: "https://gitlab.com/api/v4",
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const MR = "/api/v4/projects/acme%2Fapi/merge_requests";

/**
 * MR !5: bob comments on c1 at src/a.ts:10–12 (carol replies), a note on a removed line, a
 * system note, a Locus finding; c2 "Fix review comments" changes src/a.ts 40–41. MR !6 has no
 * diff notes.
 */
function gitlabApi(calls: string[]) {
  return async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    const path = new URL(url).pathname;
    const query = new URL(url).search;
    if (path === MR && query.includes("state=all")) {
      return json([
        {
          iid: 5,
          title: "Add parser",
          web_url: "https://gitlab.com/acme/api/-/merge_requests/5",
          state: "merged",
          updated_at: "2026-11-09T00:00:00Z",
        },
        {
          iid: 6,
          title: "Docs",
          web_url: "https://gitlab.com/acme/api/-/merge_requests/6",
          state: "merged",
          updated_at: "2026-11-08T00:00:00Z",
        },
        {
          iid: 7,
          title: "WIP",
          web_url: "https://gitlab.com/acme/api/-/merge_requests/7",
          state: "opened",
          updated_at: "2026-11-10T00:00:00Z",
        },
      ]);
    }
    if (path === `${MR}/5`) {
      return json({
        iid: 5,
        title: "Add parser",
        author: { username: "alice" },
        diff_refs: { base_sha: "ba5e1111", head_sha: "c2c2c2c2" },
      });
    }
    if (path === `${MR}/6`) {
      return json({ iid: 6, title: "Docs", author: { username: "alice" } });
    }
    if (path === `${MR}/5/discussions`) {
      return json([
        {
          notes: [
            {
              id: 11,
              type: "DiffNote",
              body: "Off by one here",
              author: { username: "bob" },
              created_at: "2026-11-01T10:00:00Z",
              position: {
                head_sha: "c1c1c1c1",
                old_path: "src/a.ts",
                new_path: "src/a.ts",
                new_line: 12,
                old_line: null,
                line_range: { start: { new_line: 10 }, end: { new_line: 12 } },
              },
            },
            {
              id: 12,
              type: "DiffNote",
              body: "Agreed",
              author: { username: "carol" },
              created_at: "2026-11-01T10:05:00Z",
              position: { head_sha: "c1c1c1c1", new_path: "src/a.ts", new_line: 12 },
            },
          ],
        },
        {
          notes: [
            {
              id: 13,
              type: "DiffNote",
              body: "Why remove this?",
              author: { username: "bob" },
              created_at: "2026-11-01T10:10:00Z",
              position: {
                head_sha: "c1c1c1c1",
                old_path: "src/a.ts",
                new_path: "src/a.ts",
                old_line: 5,
                new_line: null,
              },
            },
          ],
        },
        {
          notes: [
            { id: 14, system: true, body: "added 1 commit", created_at: "2026-11-02T00:00:00Z" },
          ],
        },
        {
          notes: [
            {
              id: 15,
              type: "DiffNote",
              body: "**#1 · major**: an old Locus finding",
              author: { username: "locus-reviewer" },
              created_at: "2026-11-01T09:00:00Z",
              position: { head_sha: "c1c1c1c1", new_path: "src/a.ts", new_line: 30 },
            },
          ],
        },
      ]);
    }
    if (path === `${MR}/6/discussions`) {
      return json([{ notes: [{ id: 21, body: "LGTM", author: { username: "bob" } }] }]);
    }
    if (path === `${MR}/5/commits`) {
      // Newest first, as GitLab lists them.
      return json([
        { id: "c2c2c2c2", message: "Fix review comments", parent_ids: ["c1c1c1c1"] },
        { id: "c1c1c1c1", message: "Add parser", parent_ids: ["ba5e1111"] },
      ]);
    }
    if (path === `${MR}/6/commits`) {
      return json([{ id: "d1d1d1d1", message: "Docs", parent_ids: ["ba5e2222"] }]);
    }
    const repoApi = "/api/v4/projects/acme%2Fapi/repository";
    if (path === `${repoApi}/merge_base`) {
      const refs = new URL(url).searchParams.getAll("refs[]");
      return json({ id: refs[0] });
    }
    if (path === `${repoApi}/compare`) {
      const from = new URL(url).searchParams.get("from");
      if (from === "ba5e1111") {
        return json({
          commits: [{ id: "c1c1c1c1" }],
          diffs: [
            {
              old_path: "src/a.ts",
              new_path: "src/a.ts",
              diff: "@@ -10,2 +10,6 @@\n ctx\n+a\n+b\n+c\n+d\n",
            },
          ],
        });
      }
      if (from === "c1c1c1c1") {
        return json({
          commits: [{ id: "c2c2c2c2" }],
          diffs: [
            {
              old_path: "src/a.ts",
              new_path: "src/a.ts",
              diff: "@@ -40,3 +40,3 @@\n x\n-old\n+new\n y\n",
            },
          ],
        });
      }
    }
    return json({ message: "404 Not Found" }, 404);
  };
}

async function service(calls: string[], forges: GitForgeAccount[] = [gitlab]) {
  const dataDir = await mkdtemp(join(tmpdir(), "slack-benchmark-gitlab-"));
  dirs.push(dataDir);
  const config = {
    providers: [],
    skills: [],
    forges,
    integrations: [],
    slackReviewers: parseSlackReviewers([{ id: "r1", channelId: "C1" }]),
  } as unknown as LocusConfig;
  const store = { dataDir, loadConfig: async () => config } as unknown as JsonStore;
  return new SlackReviewerService(store, {
    slack: {
      peekHistory: async () => [],
      replies: async () => [],
      post: async () => ({ ts: "1.0" }) as never,
      react: async () => ({ ok: true }) as never,
    },
    forge: new ForgeClient(gitlabApi(calls) as typeof fetch),
    freshForgeToken: async (row) => row,
  });
}

describe("benchmark from GitLab history", () => {
  it("maps MR discussions to inline comments pinned to their head", () => {
    const rows = gitlabDiscussionComments([
      {
        id: 1,
        body: "Range",
        author: { username: "bob" },
        created_at: "t1",
        position: {
          head_sha: "abc",
          new_path: "a.ts",
          new_line: 9,
          line_range: { start: { new_line: 7 }, end: { new_line: 9 } },
        },
      },
      { id: 2, body: "reply", author: { username: "carol" }, created_at: "t2" },
      { id: 3, body: "moved", system: true },
    ]);
    expect(rows).toEqual([
      {
        id: "1",
        body: "Range",
        author: "bob",
        path: "a.ts",
        line: 9,
        originalLine: 9,
        side: "RIGHT",
        originalStartLine: 7,
        commitId: "abc",
        createdAt: "t1",
      },
      {
        id: "2",
        body: "reply",
        author: "carol",
        path: "a.ts",
        line: 9,
        originalLine: 9,
        side: "RIGHT",
        originalStartLine: 7,
        commitId: "abc",
        createdAt: "t2",
      },
    ]);
    // A note on a removed line is the left side; a note with no position isn't inline.
    expect(
      gitlabDiscussionComments([
        { id: 4, body: "x", position: { old_path: "b.ts", old_line: 3, new_line: null } },
      ])[0],
    ).toMatchObject({ path: "b.ts", line: 3, side: "LEFT" });
    expect(gitlabDiscussionComments([{ id: 5, body: "general" }])).toEqual([]);
  });

  it("builds cases from merged MRs: diff notes on the reviewed head, and later fixes", async () => {
    const calls: string[] = [];
    const svc = await service(calls);
    const built = await svc.benchmarks.build("r1", {
      repo: "https://gitlab.com/acme/api",
      count: 5,
    });
    expect(built.set.repo).toBe("acme/api");
    expect(built.set.cases).toHaveLength(1);
    const [row] = built.set.cases;
    expect(row).toMatchObject({
      url: "https://gitlab.com/acme/api/-/merge_requests/5",
      pr: "acme/api#5",
      title: "Add parser",
      baseSha: "ba5e1111",
      headSha: "c1c1c1c1",
    });
    // The reply folds into bob's note; the left-side note, the system note and the Locus
    // finding are left out; c2 is a fix commit away from the note, so it's a later fix.
    expect(row!.expected).toEqual([
      {
        id: "e1",
        path: "src/a.ts",
        line: 12,
        startLine: 10,
        note: "Off by one here\ncarol: Agreed",
        source: "human-comment",
        author: "bob",
      },
      {
        id: "e2",
        path: "src/a.ts",
        line: 41,
        note: 'Changed later by c2c2c2c: "Fix review comments"',
        source: "later-fix",
      },
    ]);
    expect(built.skipped).toEqual([
      {
        url: "https://gitlab.com/acme/api/-/merge_requests/6",
        reason: "no human inline review comments",
      },
    ]);
    // The reviewed diff and the fix commit were both read with GitLab's compare.
    expect(calls.filter((url) => url.includes("/repository/compare"))).toHaveLength(2);
  });

  it("explains why a forge without review history can't build cases", async () => {
    const calls: string[] = [];
    const bitbucket: GitForgeAccount = {
      id: "bb",
      kind: "bitbucket",
      name: "Bitbucket",
      token: "t",
      apiBaseUrl: "https://api.bitbucket.org/2.0",
    };
    const svc = await service(calls, [bitbucket]);
    const built = await svc.benchmarks.build("r1", {
      urls: ["https://bitbucket.org/acme/api/pull-requests/3"],
    });
    expect(built.set.cases).toEqual([]);
    expect(built.skipped).toEqual([
      {
        url: "https://bitbucket.org/acme/api/pull-requests/3",
        reason:
          "building cases from history isn't supported on Bitbucket: add them by hand with their base and head SHA",
      },
    ]);
    expect(calls).toEqual([]);
  });
});
