import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  parsePullUrl,
  parseSlackReviewer,
  slackReviewPullKey,
  type GitForgeAccount,
  type SlackReviewRun,
} from "@locus/shared";
import { ForgeClient } from "../git/forge.js";
import type { SarifUploadInput } from "../git/forgeCodeScanning.js";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewedEntry, ReviewJob, StateFile } from "./reviewerState.js";
import { slackReviewerSarif, uploadReviewSarif } from "./reviewerCodeScanning.js";

const account: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "t",
  apiBaseUrl: "https://api.github.com",
};
const url = "https://github.com/acme/api/pull/7";
const pr = parsePullUrl(url)!;
const key = slackReviewPullKey(pr);

const finding = (body: string, line = 2) => ({
  path: "src/a.ts",
  line,
  severity: "major" as const,
  category: "bug" as const,
  body,
});

const entry = (fields: Partial<ReviewedEntry> = {}): ReviewedEntry => ({
  sha: "abc1234",
  reviewedSha: "abc1234",
  at: "2026-12-08T09:00:00Z",
  outcome: "commented",
  url,
  findings: [finding("Refresh races with logout"), finding("Token is logged", 9)],
  dismissed: [finding("Token is logged", 9)],
  ...fields,
});

function setup(reviewerFields: Record<string, unknown> = { codeScanning: true }, refuse?: string) {
  const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1", ...reviewerFields })!;
  const uploads: SarifUploadInput[] = [];
  const state: StateFile = {
    reviewers: { r1: { channelId: "C1", reviewed: { [key]: entry() } } as never },
  };
  const ctx = {
    forge: {
      uploadSarif: async (_a: GitForgeAccount, _o: string, _r: string, input: SarifUploadInput) => {
        if (refuse) throw new Error(refuse);
        uploads.push(input);
        return {};
      },
    },
    now: () => Date.parse("2026-12-08T10:00:00Z"),
    loadState: async () => state,
    saveState: async () => undefined,
  } as unknown as SlackReviewerContext;
  const job: ReviewJob = { reviewer, pr, url, channelId: "C1", messageTs: "1.0" };
  return { reviewer, uploads, state, ctx, job };
}

const run = (outcome: SlackReviewRun["outcome"] = "commented"): SlackReviewRun => ({
  reviewerId: "r1",
  pr: "acme/api#7",
  url,
  at: "",
  outcome,
});

describe("uploadReviewSarif", () => {
  it("uploads the open findings on the PR ref, leaving dismissed ones out", async () => {
    const t = setup();
    const ok = await uploadReviewSarif(t.ctx, {
      reviewer: t.reviewer,
      job: t.job,
      sha: "abc1234",
      account,
      run: run(),
    });
    expect(ok).toBe(true);
    expect(t.uploads).toHaveLength(1);
    expect(t.uploads[0]).toMatchObject({ commitSha: "abc1234", ref: "refs/pull/7/head" });
    const results = (t.uploads[0]!.sarif as any).runs[0].results;
    expect(results.map((r: any) => r.message.text)).toEqual(["Refresh races with logout"]);
    expect(results[0].properties).toMatchObject({ pr: "acme/api#7", prUrl: url, finding: 1 });
  });

  it("skips when off, on dry runs, off GitHub, and for unfinished reviews", async () => {
    const off = setup({});
    const base = { sha: "abc", account, run: run() };
    expect(
      await uploadReviewSarif(off.ctx, { ...base, reviewer: off.reviewer, job: off.job }),
    ).toBe(false);
    const t = setup();
    const go = (fields: Record<string, unknown>) =>
      uploadReviewSarif(t.ctx, { ...base, reviewer: t.reviewer, job: t.job, ...fields });
    expect(await go({ job: { ...t.job, dryRun: true } })).toBe(false);
    expect(await go({ account: { ...account, kind: "gitlab" } })).toBe(false);
    expect(await go({ run: run("skipped") })).toBe(false);
    expect(await go({ run: undefined })).toBe(false);
    expect(t.uploads).toHaveLength(0);
  });

  it("keeps a refused upload for the health check, and a success clears it", async () => {
    const t = setup({ codeScanning: true }, "Resource not accessible by integration");
    const input = { reviewer: t.reviewer, job: t.job, sha: "abc", account, run: run() };
    expect(await uploadReviewSarif(t.ctx, input)).toBe(false);
    expect(t.state.reviewers.r1!.codeScanningError).toEqual({
      at: "2026-12-08T10:00:00.000Z",
      pr: "acme/api#7",
      message: "Resource not accessible by integration",
    });
    const ok = setup();
    ok.state.reviewers.r1!.codeScanningError = t.state.reviewers.r1!.codeScanningError;
    expect(await uploadReviewSarif(ok.ctx, { ...input, reviewer: ok.reviewer, job: ok.job })).toBe(
      true,
    );
    expect(ok.state.reviewers.r1!.codeScanningError).toBeUndefined();
  });
});

describe("slackReviewerSarif", () => {
  it("downloads one PR, or every PR reviewed in the last 30 days", () => {
    const rs = {
      channelId: "C1",
      reviewed: {
        [key]: entry(),
        "github.com/acme/api#3": entry({
          url: "https://github.com/acme/api/pull/3",
          at: "2026-10-01T00:00:00Z",
        }),
        "github.com/acme/web#1": entry({
          url: "https://github.com/acme/web/pull/1",
          dismissed: [],
        }),
      },
    } as never;
    const now = Date.parse("2026-12-08T10:00:00Z");
    const one = slackReviewerSarif(rs, { pr: url, now }) as any;
    expect(one.runs[0].results).toHaveLength(1);
    const all = slackReviewerSarif(rs, { now }) as any;
    expect(all.runs[0].results.map((r: any) => r.properties.pr)).toEqual([
      "acme/api#7",
      "acme/web#1",
      "acme/web#1",
    ]);
    expect(
      slackReviewerSarif(rs, { pr: "https://github.com/acme/api/pull/99", now }),
    ).toBeUndefined();
    expect(slackReviewerSarif(rs, { pr: "not a url", now })).toBeUndefined();
  });

  it("leaves out findings a later review no longer stands behind", () => {
    const rs = {
      channelId: "C1",
      reviewed: { [key]: entry({ findingsSha: "old", reviewedSha: "new" }) },
    } as never;
    const sarif = slackReviewerSarif(rs, { pr: url, now: 0 }) as any;
    expect(sarif.runs[0].results).toEqual([]);
  });
});

describe("ForgeClient.uploadSarif", () => {
  it("posts gzipped base64 SARIF to GitHub code scanning", async () => {
    const calls: Array<{ url: string; method?: string; body: any }> = [];
    const forge = new ForgeClient(async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ id: "u1" }), { status: 202 });
    });
    const result = await forge.uploadSarif(account, "acme", "api", {
      commitSha: "abc",
      ref: "refs/pull/7/head",
      sarif: { version: "2.1.0", runs: [] },
      toolName: "Locus PR reviewer",
    });
    expect(result).toEqual({ id: "u1" });
    expect(calls[0]).toMatchObject({
      url: "https://api.github.com/repos/acme/api/code-scanning/sarifs",
      method: "POST",
      body: { commit_sha: "abc", ref: "refs/pull/7/head", tool_name: "Locus PR reviewer" },
    });
    const decoded = JSON.parse(gunzipSync(Buffer.from(calls[0]!.body.sarif, "base64")).toString());
    expect(decoded).toEqual({ version: "2.1.0", runs: [] });
  });

  it("refuses other forges", async () => {
    const forge = new ForgeClient(async () => new Response("{}"));
    await expect(
      forge.uploadSarif({ ...account, kind: "gitea" }, "acme", "api", {
        commitSha: "a",
        ref: "refs/pull/1/head",
        sarif: {},
      }),
    ).rejects.toThrow(/not supported on gitea/);
  });
});
