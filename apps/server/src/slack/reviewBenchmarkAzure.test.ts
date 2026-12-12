import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSlackReviewers, type GitForgeAccount, type LocusConfig } from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import { ForgeClient } from "../git/forge.js";
import { SlackReviewerService } from "./slackReviewer.js";

const azure: GitForgeAccount = {
  id: "az",
  kind: "azuredevops",
  name: "Azure DevOps",
  username: "locus-bot",
  token: "pat",
  apiBaseUrl: "https://dev.azure.com/acme",
};

const ROOT = "/acme/Web/_apis/git/repositories/api";
const BASE = "b".repeat(40);
const FIRST = "1".repeat(40);
const HEAD = "2".repeat(40);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** PR 12: Carol comments on iteration 1 (FIRST) at src/a.ts:1–2, Dan replies; HEAD came later. */
function azureApi(calls: string[]) {
  return async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const path = decodeURIComponent(url.pathname);
    const q = (key: string) => url.searchParams.get(key);
    if (path === `${ROOT}/pullRequests/12`) {
      return json({ title: "Add retry", createdBy: { displayName: "Alice" } });
    }
    if (path === `${ROOT}/pullRequests/12/threads`) {
      return json({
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
                publishedDate: "2026-11-02T00:00:00Z",
              },
              {
                id: 2,
                content: "Agreed.",
                commentType: "text",
                author: { displayName: "Dan" },
                publishedDate: "2026-11-02T01:00:00Z",
              },
            ],
          },
        ],
      });
    }
    if (path === `${ROOT}/pullRequests/12/iterations`) {
      return json({
        value: [
          { id: 1, sourceRefCommit: { commitId: FIRST }, commonRefCommit: { commitId: BASE } },
          { id: 2, sourceRefCommit: { commitId: HEAD }, commonRefCommit: { commitId: BASE } },
        ],
      });
    }
    if (path === `${ROOT}/pullRequests/12/commits`) {
      return json({ value: [{ commitId: HEAD, comment: "Docs" }, { commitId: FIRST }] });
    }
    if (path === `${ROOT}/diffs/commits`) {
      const base = q("baseVersion");
      return json({
        commonCommit: base,
        changes: base === BASE ? [{ item: { path: "/src/a.ts", gitObjectType: "blob" } }] : [],
      });
    }
    if (path === `${ROOT}/items` && q("path") === "/src/a.ts") {
      const at = q("versionDescriptor.version");
      if (at === BASE) return json({ content: "a\n" });
      if (at === FIRST) return json({ content: "a\nb\n" });
    }
    return json({ message: "not found" }, 404);
  };
}

async function service(calls: string[]) {
  const dataDir = await mkdtemp(join(tmpdir(), "slack-benchmark-azure-"));
  dirs.push(dataDir);
  const config = {
    providers: [],
    skills: [],
    forges: [azure],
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
    forge: new ForgeClient(azureApi(calls) as typeof fetch),
    freshForgeToken: async (row) => row,
  });
}

describe("benchmark from Azure DevOps history", () => {
  it("builds a case pinned to the iteration a comment was made on", async () => {
    const calls: string[] = [];
    const svc = await service(calls);
    const url = "https://acme.visualstudio.com/Web/_git/api/pullrequest/12";
    const built = await svc.benchmarks.build("r1", { urls: [url] });
    expect(built.skipped).toEqual([]);
    expect(built.set.cases).toHaveLength(1);
    expect(built.set.cases[0]).toMatchObject({
      url,
      pr: "acme/Web/api#12",
      title: "Add retry",
      baseSha: BASE,
      headSha: FIRST,
      expected: [
        {
          id: "e1",
          path: "src/a.ts",
          line: 2,
          startLine: 1,
          note: "This drops the error.\nDan: Agreed.",
          source: "human-comment",
          author: "Carol",
        },
      ],
    });
    // The reviewed diff is read from Azure's diff from the merge base.
    expect(calls.some((row) => row.includes(`baseVersion=${BASE}`))).toBe(true);
  });
});
