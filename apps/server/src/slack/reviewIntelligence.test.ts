import { expect, it } from "vitest";
import {
  parsePullUrl,
  parseSlackReviewer,
  parseSlackRepoReviewConfig,
  slackAccuracyWatchSignature,
  type SlackShadowRecord,
  type PullFile,
  type SlackReviewOutcomeRecord,
} from "@locus/shared";
import { assess, questionFocus, weeklyPerformance } from "./reviewIntelligence.js";
import { validatedRoute } from "./reviewRouting.js";
const url = "https://github.com/acme/api/pull/17";
const files: PullFile[] = [
  { path: "api/auth.ts", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new" },
];
const state = { channelId: "C", reviewed: {} };
it("isolates incident evidence by host, repository, path and pull", () => {
  const prior: SlackReviewOutcomeRecord = {
    url: url.replace("17", "11"),
    kind: "fix",
    subject: "race",
    ref: "abcdef",
    daysAfterMerge: 2,
    at: "2026-01-01",
    path: "api/auth.ts",
    verdict: "missed",
    pr: "acme/api#11",
    key: "k",
  };
  const rs = {
    ...state,
    outcomes: [
      prior,
      { ...prior, url, subject: "same pull" },
      {
        ...prior,
        url: prior.url.replace("github.com", "elsewhere.com"),
        subject: "different host",
      },
    ],
  };
  const info = assess(url, files, rs, true);
  expect(info.score).toBe(70);
  expect(info.context).toContain(prior.url);
  expect(info.context).not.toMatch(/different host|same pull/);
  expect(assess(url, files, rs, false).score).toBe(55);
});
it("correlates downstream changes using bounded hashed names", () => {
  const other = "https://github.com/acme/web/pull/4";
  const web = assess(
    other,
    [{ path: "client.ts", status: "modified", patch: "+return row.storeId;" }],
    state,
    false,
    { contracts: [], hits: [] },
  );
  expect(web.keys).not.toContain("storeId");
  const info = assess(
    url,
    files,
    {
      ...state,
      reviewed: {
        key: { url: other, contracts: web.keys, sha: "123", at: "now", outcome: "clean" },
      },
    },
    false,
    {
      contracts: [
        { kind: "schema-field", name: "storeId", path: "api/auth.ts", line: 2, change: "removed" },
      ],
      hits: [{ contract: 0, repo: "acme/web", path: "a.ts", line: 3, text: "" }],
    },
  );
  expect(info.impact[0]).toContain(other);
});
it("handles global and path-specific invariants", () => {
  const config = parseSlackRepoReviewConfig(
    "review.yml",
    "businessRules:\n  - Prices cannot be negative\n  - glob: 'api/**'\n    prompt: Check tenancy",
  ).config;
  expect(config?.prompt).toContain("Prices cannot be negative");
  expect(config?.pathPrompts[0]?.prompt).toContain("Check tenancy");
});
it("selects a cheaper model only on sufficient paired evidence", () => {
  const reviewer = parseSlackReviewer({
    id: "r",
    channelId: "C",
    model: "main",
    providerId: "p",
    shadows: [{ id: "s", name: "Small", override: { model: "small" } }],
  })!;
  const at = new Date().toISOString(),
    pr = parsePullUrl(url)!;
  const findings = [{ path: "file", line: 1, body: "issue", severity: "major" as const }];
  const records: SlackShadowRecord[] = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    pr: "github.com/acme/api#" + i,
    version: slackAccuracyWatchSignature(reviewer),
    url,
    label: "api",
    headSha: "a",
    at,
    live: { status: "done", model: "main", usd: 1, findings },
    shadows: { s: { status: "done", model: "small", usd: 0.5, findings } },
    comments: [{ path: "file", line: 1, at }],
  }));
  expect(validatedRoute(reviewer, records, pr, Date.now())?.model).toBe("small");
  expect(validatedRoute(reviewer, records.slice(1), pr, Date.now())).toBeUndefined();
  expect(
    validatedRoute({ ...reviewer, minConfidence: "high" }, records, pr, Date.now()),
  ).toBeUndefined();
  records[1]!.shadows.s!.findings = [];
  expect(validatedRoute(reviewer, records, pr, Date.now())).toBeUndefined();
});
it("separates QA, deployment and test requests", () => {
  expect(questionFocus("How should I test this?")).toContain("fixture");
  expect(questionFocus("safe to deploy?")).toContain("rollback");
  expect(questionFocus("regression test")).toContain("assertion");
  expect(questionFocus("why?")).toBe("");
});
it("excludes dry runs from performance and counts only priced runs for cost", () => {
  const row = {
    at: new Date().toISOString(),
    url,
    pr: "api#1",
    reviewerId: "r",
    outcome: "clean" as const,
  };
  const text = weeklyPerformance(
    [{ ...row, usd: 0.1, elapsedMs: 2000 }, row, { ...row, dryRun: true, usd: 100 }],
    "r",
    Date.now(),
  );
  expect(text).toContain("2 runs · 2 complete · median 2s (n=1) · $0.100/run (n=1)");
});
