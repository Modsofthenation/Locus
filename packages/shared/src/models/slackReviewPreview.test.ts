import { describe, expect, it } from "vitest";
import { parseSlackReviewer } from "./slackReviewer.js";
import { newSlackReviewer } from "./slackReviewerConfig.js";
import {
  estimateSlackReviewPreviewUsd,
  parseSlackReviewPreviewCount,
  slackReviewPreviewHeadline,
  slackReviewPreviewRepos,
  summarizeSlackReviewPreview,
  type SlackReviewPreviewCase,
} from "./slackReviewPreview.js";

const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" })!;

function done(
  pr: string,
  findings: Array<{ line: number; severity: string }>,
  expected: number[] = [],
): SlackReviewPreviewCase {
  return {
    caseId: pr,
    pr,
    url: `https://github.com/acme/api/pull/${pr}`,
    headSha: "abcdef1",
    status: "done",
    expected: expected.map((line, i) => ({
      id: `e${i + 1}`,
      path: "src/a.ts",
      line,
      note: "x",
      source: "human-comment",
    })),
    findings: findings.map((row) => ({ path: "src/a.ts", ...row })),
    usd: 0.1,
  };
}

describe("preview summary", () => {
  it("counts findings, flagged PRs and matches with later comments", () => {
    const summary = summarizeSlackReviewPreview({
      tolerance: 5,
      cases: [
        done(
          "1",
          [
            { line: 10, severity: "major" },
            { line: 80, severity: "minor" },
          ],
          [12],
        ),
        done("2", []),
        done("3", [{ line: 3, severity: "blocker" }]),
        { ...done("4", []), status: "failed", reason: "model error" },
      ],
    });
    expect(summary).toMatchObject({
      prs: 3,
      failed: 1,
      findings: 3,
      flaggedPrs: 2,
      matched: 1,
      expected: 1,
      found: 1,
      bySeverity: { blocker: 1, major: 1, minor: 1 },
    });
    expect(summary.usd).toBeCloseTo(0.4);
    expect(slackReviewPreviewHeadline(summary)).toBe(
      "Would have flagged 3 issues on 3 PRs; 1 matches things people later commented on or fixed.",
    );
  });

  it("words the empty and no-history cases", () => {
    const base = summarizeSlackReviewPreview({ tolerance: 5, cases: [] });
    expect(slackReviewPreviewHeadline(base)).toBe("No PRs reviewed yet.");
    expect(slackReviewPreviewHeadline({ ...base, prs: 1 })).toBe(
      "Would have flagged nothing on 1 PR.",
    );
    expect(slackReviewPreviewHeadline({ ...base, prs: 2, findings: 1 })).toBe(
      "Would have flagged 1 issue on 2 PRs.",
    );
    expect(
      slackReviewPreviewHeadline({ ...base, prs: 5, findings: 7, expected: 4, matched: 3 }),
    ).toBe(
      "Would have flagged 7 issues on 5 PRs; 3 match things people later commented on or fixed.",
    );
  });
});

describe("preview inputs", () => {
  it("clamps the PR count and keeps only exact repos", () => {
    expect(parseSlackReviewPreviewCount(undefined)).toBe(5);
    expect(parseSlackReviewPreviewCount(0)).toBe(1);
    expect(parseSlackReviewPreviewCount("30")).toBe(10);
    expect(parseSlackReviewPreviewCount("x")).toBe(5);
    expect(
      slackReviewPreviewRepos({ repos: ["acme/api", "acme/*", " acme/api ", "acme/web"] }),
    ).toEqual(["acme/api", "acme/web"]);
  });
});

describe("preview estimate", () => {
  const rates = { inputUsdPerMillion: 4, outputUsdPerMillion: 20 };

  it("uses the average of past reviews once there are three", () => {
    expect(
      estimateSlackReviewPreviewUsd({ reviewer, rates, pastUsd: [0.1, 0.2, 0.3] }),
    ).toMatchObject({ basis: "history" });
    expect(
      estimateSlackReviewPreviewUsd({ reviewer, rates, pastUsd: [0.1, 0.2, 0.3] }).perPrUsd,
    ).toBeCloseTo(0.2);
    expect(estimateSlackReviewPreviewUsd({ reviewer, rates, pastUsd: [0.1] }).basis).toBe("price");
  });

  it("prices the diff limit, prompt and reply, and never exceeds the per-review cap", () => {
    const plain = { ...reviewer, cloneRepo: false, verifyFindings: false, maxDiffChars: 8_000 };
    // (6,000 + 2,000) input tokens at $4/M and 2,048 output at $20/M.
    const once = (8_000 * 4 + plain.maxOutputTokens * 20) / 1_000_000;
    expect(estimateSlackReviewPreviewUsd({ reviewer: plain, rates }).perPrUsd).toBeCloseTo(once);
    expect(
      estimateSlackReviewPreviewUsd({
        reviewer: { ...plain, cloneRepo: true, verifyFindings: true },
        rates,
      }).perPrUsd,
    ).toBeCloseTo(once * 2.5);
    expect(
      estimateSlackReviewPreviewUsd({ reviewer: { ...plain, maxCostUsd: 0.01 }, rates }),
    ).toEqual({ perPrUsd: 0.01, basis: "price", capUsd: 0.01 });
    expect(estimateSlackReviewPreviewUsd({ reviewer: plain })).toEqual({ basis: "unknown" });
  });
});

describe("new reviewers", () => {
  it("start on the low-noise preset; saved reviewers keep the plain defaults", () => {
    const fresh = newSlackReviewer("n");
    expect(fresh).toMatchObject({
      id: "n",
      channelId: "",
      minSeverity: "major",
      minConfidence: "medium",
      skipCategories: ["style"],
      maxComments: 5,
      verifyFindings: true,
      verifyScope: "serious",
    });
    expect(parseSlackReviewer({ id: "s", channelId: "C1" })).toMatchObject({
      minSeverity: "minor",
      minConfidence: "low",
      skipCategories: [],
    });
    // Another preset picked when adding replaces low noise rather than stacking on it.
    expect(newSlackReviewer("t", 0, "thorough")).toMatchObject({
      minSeverity: "minor",
      maxComments: 12,
    });
  });
});
