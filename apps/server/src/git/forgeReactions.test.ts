import { describe, expect, it } from "vitest";
import type { GitForgeAccount } from "@locus/shared";
import { ForgeClient } from "./forge.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function account(kind: GitForgeAccount["kind"]): GitForgeAccount {
  return {
    id: `${kind}-1`,
    kind,
    name: kind,
    token: "tok",
    apiBaseUrl: kind === "gitlab" ? "https://gitlab.com/api/v4" : "https://api.github.com",
  };
}

function clientFor(handler: (url: string) => Response): { forge: ForgeClient; urls: string[] } {
  const urls: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    urls.push(String(input));
    return handler(String(input));
  };
  return { forge: new ForgeClient(fetchFn), urls };
}

const own = (comment: { body: string }) => comment.body.startsWith("**#");

describe("reviewCommentReactions", () => {
  it("GitHub: reads who reacted only on picked comments with a thumb in the rollup", async () => {
    const { forge, urls } = clientFor((url) => {
      if (url.endsWith("/repos/acme/api/pulls/7/comments?per_page=100")) {
        return json([
          {
            id: 11,
            body: "**#1 · major**: B is wrong",
            user: { login: "locus-bot" },
            path: "src/a.ts",
            line: 2,
            original_commit_id: "abc1234",
            reactions: { "+1": 2, "-1": 1, heart: 1 },
          },
          {
            id: 12,
            body: "**#2 · minor**: Slow",
            user: { login: "locus-bot" },
            path: "src/b.ts",
            line: 5,
            reactions: { "+1": 0, "-1": 0, heart: 2 },
          },
          { id: 13, body: "thanks", user: { login: "ann" }, reactions: { "+1": 3 } },
        ]);
      }
      if (url.endsWith("/repos/acme/api/pulls/comments/11/reactions?per_page=100")) {
        return json([
          { content: "+1", user: { login: "bob", type: "User" } },
          { content: "+1", user: { login: "ci-helper", type: "Bot" } },
          { content: "-1", user: { login: "carol", type: "User" } },
          { content: "heart", user: { login: "dan", type: "User" } },
        ]);
      }
      throw new Error(`unexpected ${url}`);
    });
    const rows = await forge.reviewCommentReactions(account("github"), "acme", "api", 7, own);
    expect(rows).toEqual([
      {
        commentId: "11",
        body: "**#1 · major**: B is wrong",
        path: "src/a.ts",
        line: 2,
        author: "locus-bot",
        commitId: "abc1234",
        reactions: [
          { user: "bob", vote: "up" },
          { user: "ci-helper", vote: "up", bot: true },
          { user: "carol", vote: "down" },
        ],
      },
    ]);
    expect(urls).toHaveLength(2);
  });

  it("GitLab: reads award emoji on picked diff notes", async () => {
    const base = "https://gitlab.com/api/v4/projects/acme%2Fapi/merge_requests/7/notes";
    const { forge } = clientFor((url) => {
      if (url === `${base}?per_page=100&sort=asc`) {
        return json([
          {
            id: 21,
            body: "**#1 · major**: B is wrong",
            author: { username: "locus-bot" },
            position: { new_path: "src/a.ts", new_line: 2, head_sha: "abc1234" },
          },
          { id: 22, body: "merged", system: true, author: { username: "ann" } },
          { id: 23, body: "**#2 · minor**: general", author: { username: "locus-bot" } },
        ]);
      }
      if (url === `${base}/21/award_emoji?per_page=100`) {
        return json([
          { name: "thumbsup", user: { username: "bob" } },
          { name: "thumbsdown", user: { username: "carol" } },
          { name: "rocket", user: { username: "dan" } },
        ]);
      }
      throw new Error(`unexpected ${url}`);
    });
    const rows = await forge.reviewCommentReactions(account("gitlab"), "acme", "api", 7, own);
    expect(rows).toEqual([
      {
        commentId: "21",
        body: "**#1 · major**: B is wrong",
        path: "src/a.ts",
        line: 2,
        author: "locus-bot",
        commitId: "abc1234",
        reactions: [
          { user: "bob", vote: "up" },
          { user: "carol", vote: "down" },
        ],
      },
    ]);
  });

  it("returns nothing on forges without comment reactions, or on errors", async () => {
    const { forge } = clientFor(() => json({ message: "boom" }, 500));
    expect(await forge.reviewCommentReactions(account("bitbucket"), "acme", "api", 7, own)).toEqual(
      [],
    );
    expect(await forge.reviewCommentReactions(account("github"), "acme", "api", 7, own)).toEqual(
      [],
    );
  });
});
