import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseSlackReviewers,
  type AiProvider,
  type GitForgeAccount,
  type LocusConfig,
  type PullFile,
} from "@locus/shared";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import type { JsonStore } from "../core/store.js";
import type { ReviewCheckoutInput } from "./reviewCheckout.js";
import { SlackLocalReviewError } from "./reviewLocal.js";
import {
  SlackReviewerService,
  type SlackReviewerForge,
  type SlackReviewerSlack,
} from "./slackReviewer.js";

const PATCH = ["@@ -1,3 +1,4 @@", " a", "-b", "+B", "+C", " d"].join("\n");
const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  PATCH,
  "",
].join("\n");

const provider: AiProvider = {
  id: "anthropic",
  name: "Anthropic",
  kind: "anthropic" as AiProvider["kind"],
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-test",
  models: ["m1"],
  defaultModel: "m1",
  enabled: true,
  extraHeaders: {},
};

const account: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "ghp_test",
  apiBaseUrl: "https://api.github.com",
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function harness(reviewer: Record<string, unknown> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "slack-local-review-"));
  dirs.push(dataDir);
  const config = {
    providers: [provider],
    skills: [],
    forges: [account],
    integrations: [],
    slackReviewers: parseSlackReviewers([
      { id: "r1", channelId: "C1", verifyFindings: false, ...reviewer },
    ]),
  } as unknown as LocusConfig;
  const h = {
    posts: 0,
    reviews: 0,
    requests: [] as CompleteRequest[],
    compare: {} as Record<string, PullFile[]>,
    checkouts: [] as ReviewCheckoutInput[],
    pull: { headRef: "feat/x", headSha: "head2" },
    reply: {
      verdict: "comment",
      summary: "One bug.",
      comments: [{ path: "src/a.ts", line: 2, severity: "major", body: "B is wrong here" }],
    } as Record<string, unknown>,
    service: undefined as unknown as SlackReviewerService,
  };
  const slack: SlackReviewerSlack = {
    peekHistory: async () => [],
    replies: async () => [],
    post: async (channelId, text) => {
      h.posts += 1;
      return { ts: `${500 + h.posts}.0`, channelId, text };
    },
    react: async () => ({ ok: true }) as never,
  };
  const forge: SlackReviewerForge = {
    getPull: async (_account, owner, repo, number) =>
      ({
        repoId: "",
        forge: "github",
        number,
        title: "Add B",
        baseRef: "main",
        state: "open",
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        updatedAt: "",
        author: "alice",
        files: [{ path: "src/a.ts", status: "modified", patch: PATCH }],
        comments: [],
        commits: [],
        checks: [],
        ...h.pull,
      }) as never,
    postReview: async () => {
      h.reviews += 1;
      return undefined as never;
    },
    compareCommits: async (_account, _owner, _repo, base, head) => h.compare[`${base}...${head}`],
  };
  const complete = async function* (req: CompleteRequest): AsyncIterable<ChatEvent> {
    h.requests.push({ ...req, messages: [...req.messages] });
    yield { type: "text", text: JSON.stringify(h.reply) };
    yield { type: "usage", inputTokens: 1000, outputTokens: 50 };
  };
  const store = { dataDir, loadConfig: async () => config } as unknown as JsonStore;
  h.service = new SlackReviewerService(store, {
    slack,
    forge,
    complete,
    freshForgeToken: async (row) => row,
    channelPollMs: 0,
    threadPollMs: 0,
    checkout: async (input) => {
      h.checkouts.push(input);
      throw new Error("no network in tests");
    },
    retryDelayMs: 0,
    sleep: async () => undefined,
    autoReviewPollMs: 0,
    osv: async () => ({ advisories: [], checked: false }),
  });
  return h;
}

const REPO = "github.com/acme/api";

describe("local review", () => {
  it("reviews a pushed base/head pair without posting, and returns findings and usage", async () => {
    const h = await harness({ cloneRepo: true });
    h.compare["base1...head1"] = [{ path: "src/a.ts", status: "modified", patch: PATCH }];
    const result = await h.service.reviewLocal("r1", {
      repo: REPO,
      base: "base1",
      head: "head1",
      branch: "feat/x",
      baseBranch: "main",
      title: "Add B",
    });
    expect(result).toMatchObject({
      reviewerId: "r1",
      repo: REPO,
      branch: "feat/x",
      outcome: "commented",
      summary: "One bug.",
      findings: [{ id: 1, path: "src/a.ts", line: 2, severity: "major" }],
      usage: { inputTokens: 1000, outputTokens: 50 },
    });
    expect(h.requests[0]!.messages[0]!.content).toContain("2+ B");
    // The head is on the forge: the clone is tried at it.
    expect(h.checkouts.map((row) => row.headSha)).toEqual(["head1"]);
    expect(h.posts).toBe(0);
    expect(h.reviews).toBe(0);
  });

  it("reviews a sent diff with clone-based tools off when no commit matches it", async () => {
    const h = await harness({ cloneRepo: true });
    const result = await h.service.reviewLocal("r1", { repo: REPO, base: "base1", diff: DIFF });
    expect(result.outcome).toBe("commented");
    expect(h.requests[0]!.messages[0]!.content).toContain("2+ B");
    expect(h.checkouts).toEqual([]);
    expect(result.traceId).toBeTruthy();
    const trace = await h.service.trace(result.traceId!);
    expect(JSON.stringify(trace)).toContain("no commit on the forge matches it");
  });

  it("fails cleanly when the head isn't on the forge", async () => {
    const h = await harness();
    const result = await h.service.reviewLocal("r1", { repo: REPO, base: "b", head: "nope" });
    expect(result.outcome).toBe("failed");
    expect(result.reason).toContain("Push the branch");
    expect(h.requests).toHaveLength(0);
  });

  it("refuses bad requests and unknown reviewers", async () => {
    const h = await harness();
    await expect(h.service.reviewLocal("r1", { repo: "acme/api", base: "b" })).rejects.toThrow(
      SlackLocalReviewError,
    );
    await expect(
      h.service.reviewLocal("zz", { repo: REPO, base: "b", diff: DIFF }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("carries a local dismissal over to the branch's PR", async () => {
    const h = await harness();
    await h.service.reviewLocal("r1", {
      repo: REPO,
      base: "base1",
      diff: DIFF,
      branch: "feat/x",
    });
    await expect(
      h.service.dismissLocal("r1", { repo: REPO, branch: "feat/x", ids: [9] }),
    ).rejects.toThrow(/None of them matched/);
    const dismissed = await h.service.dismissLocal("r1", {
      repo: REPO,
      branch: "feat/x",
      ids: [1],
      reason: "by design",
    });
    expect(dismissed).toMatchObject({ dismissed: [{ id: 1, path: "src/a.ts" }], total: 1 });

    // A second local review of the branch is told about it too.
    const again = await h.service.reviewLocal("r1", {
      repo: REPO,
      base: "base1",
      diff: DIFF,
      branch: "feat/x",
    });
    expect(again.dismissed).toBe(1);
    expect(again.findings).toEqual([]);

    // The PR for the branch: the same finding is treated as already dismissed.
    const run = await h.service.reviewNow("r1", "https://github.com/acme/api/pull/7", undefined, {
      dryRun: true,
    });
    expect(run.findings ?? []).toEqual([]);
    const other = await harness();
    other.pull.headRef = "feat/y";
    const plain = await other.service.reviewNow(
      "r1",
      "https://github.com/acme/api/pull/7",
      undefined,
      {
        dryRun: true,
      },
    );
    expect(plain.findings).toHaveLength(1);
  });
});
