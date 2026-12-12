import { describe, expect, it } from "vitest";
import type { GitForgeAccount } from "@locus/shared";
import { ForgeClient } from "./forge.js";
import { oldestFirst } from "./forgeContentDiff.js";

type Route = (url: string) => unknown;

function client(route: Route): { forge: ForgeClient; urls: string[] } {
  const urls: string[] = [];
  const forge = new ForgeClient(async (input) => {
    const url = String(input);
    urls.push(url);
    const body = route(url);
    return body === undefined
      ? new Response('{"message":"not found"}', { status: 404 })
      : new Response(JSON.stringify(body), { status: 200 });
  });
  return { forge, urls };
}

const bitbucket: GitForgeAccount = {
  id: "bb",
  kind: "bitbucket",
  name: "Bitbucket",
  token: "t",
  apiBaseUrl: "https://api.bitbucket.org/2.0",
};
const gitea: GitForgeAccount = {
  id: "gt",
  kind: "gitea",
  name: "Gitea",
  token: "t",
  apiBaseUrl: "https://git.example.com/api/v1",
};

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

describe("review history on Bitbucket Cloud", () => {
  it("reads inline comments, replies on their parent's line, and commits oldest first", async () => {
    const root = "https://api.bitbucket.org/2.0/repositories/ws/api/pullrequests/4";
    const { forge } = client((url) => {
      if (url === root) return { title: "Fix", author: { nickname: "alice" } };
      if (url.startsWith(`${root}/comments`)) {
        return {
          values: [
            {
              id: 1,
              content: { raw: "Null check?" },
              user: { nickname: "carol" },
              created_on: "2026-01-02T00:00:00Z",
              inline: { path: "src/a.ts", to: 7, from: null },
            },
            { id: 2, content: { raw: "Yes" }, user: { nickname: "alice" }, parent: { id: 1 } },
            { id: 3, content: { raw: "Old" }, inline: { path: "src/b.ts", to: null, from: 3 } },
            { id: 4, content: { raw: "General" } },
            { id: 5, deleted: true, content: { raw: "x" }, inline: { path: "a", to: 1 } },
          ],
        };
      }
      if (url.startsWith(`${root}/commits`)) {
        return {
          values: [
            { hash: C, message: "second", date: "2026-01-03T00:00:00Z", parents: [{ hash: B }] },
            { hash: B, message: "first", date: "2026-01-01T00:00:00Z", parents: [{ hash: A }] },
          ],
        };
      }
      return undefined;
    });
    const history = await forge.reviewHistory(bitbucket, "ws", "api", 4);
    expect(history).toMatchObject({ title: "Fix", author: "alice" });
    expect(history!.commits.map((row) => [row.sha, row.parents])).toEqual([
      [B, [A]],
      [C, [B]],
    ]);
    expect(history!.comments).toEqual([
      expect.objectContaining({ path: "src/a.ts", line: 7, side: "RIGHT", author: "carol" }),
      expect.objectContaining({ id: "2", path: "src/a.ts", line: 7 }),
      expect.objectContaining({ path: "src/b.ts", line: 3, side: "LEFT" }),
    ]);
    expect(history!.comments[0]).not.toHaveProperty("commitId");
  });
});

describe("review history and compare on Gitea / Forgejo", () => {
  const root = "https://git.example.com/api/v1/repos/acme/api";

  it("reads review comments pinned to their commit", async () => {
    const { forge } = client((url) => {
      if (url === `${root}/pulls/9`) return { title: "T", user: { login: "alice" } };
      if (url.startsWith(`${root}/pulls/9/reviews?`)) {
        return [
          { id: 11, comments_count: 2 },
          { id: 12, comments_count: 0 },
        ];
      }
      if (url === `${root}/pulls/9/reviews/11/comments`) {
        return [
          {
            id: 1,
            body: "Race here",
            user: { login: "carol" },
            path: "src/a.go",
            commit_id: B,
            position: 12,
            created_at: "2026-01-02T00:00:00Z",
          },
          { id: 2, body: "Was removed", path: "src/b.go", original_position: 4, commit_id: B },
        ];
      }
      if (url.startsWith(`${root}/pulls/9/commits?`)) {
        return [
          { sha: C, commit: { message: "two" }, parents: [{ sha: B }] },
          { sha: B, commit: { message: "one" }, parents: [{ sha: A }] },
        ];
      }
      return undefined;
    });
    const history = await forge.reviewHistory(gitea, "acme", "api", 9);
    expect(history!.commits.map((row) => row.sha)).toEqual([B, C]);
    expect(history!.comments).toEqual([
      expect.objectContaining({ path: "src/a.go", line: 12, originalLine: 12, commitId: B }),
      expect.objectContaining({ path: "src/b.go", line: 4, side: "LEFT" }),
    ]);
  });

  it("diffs two commits from the files each listed commit touched", async () => {
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const file = (text: string) => ({ type: "file", encoding: "base64", content: b64(text) });
    const compare = (parent: string) => ({
      commits: [
        { sha: B, parents: [{ sha: parent }], files: [{ filename: "a.txt", status: "modified" }] },
        {
          sha: C,
          parents: [{ sha: B }],
          files: [
            { filename: "new.txt", status: "added" },
            { filename: "tmp.txt", status: "added" },
          ],
        },
      ],
    });
    const route = (parent: string) => (url: string) => {
      if (url.startsWith(`${root}/compare/`)) return compare(parent);
      if (url === `${root}/contents/a.txt?ref=${A}`) return file("x\n");
      if (url === `${root}/contents/a.txt?ref=${C}`) return file("y\n");
      if (url === `${root}/contents/new.txt?ref=${C}`) return file("n\n");
      if (url === `${root}/contents/tmp.txt?ref=${C}`) return file("t\n");
      return undefined;
    };
    const { forge, urls } = client(route(A));
    const files = await forge.compareCommits(gitea, "acme", "api", A, C);
    expect(urls[0]).toBe(`${root}/compare/${A}...${C}`);
    expect(files).toEqual([
      { path: "a.txt", status: "modified", patch: "@@ -1,1 +1,1 @@\n-x\n+y" },
      { path: "new.txt", status: "added", patch: "@@ -0,0 +1,1 @@\n+n" },
      { path: "tmp.txt", status: "added", patch: "@@ -0,0 +1,1 @@\n+t" },
    ]);
    // Not an ancestor (force-push): no diff, so a re-review sends the whole PR.
    const pushed = client(route("f".repeat(40)));
    expect(await pushed.forge.compareCommits(gitea, "acme", "api", A, C)).toBeUndefined();
  });
});

describe("oldestFirst", () => {
  it("follows parents, else sorts by date", () => {
    expect(
      oldestFirst([
        { sha: C, message: "", parents: [B] },
        { sha: B, message: "", parents: [A] },
      ]).map((row) => row.sha),
    ).toEqual([B, C]);
    expect(
      oldestFirst([
        { sha: C, message: "", createdAt: "2026-01-02" },
        { sha: B, message: "", createdAt: "2026-01-01" },
      ]).map((row) => row.sha),
    ).toEqual([B, C]);
  });
});
