import { describe, expect, it } from "vitest";
import {
  buildSlackReviewSystem,
  formatSlackReviewBody,
  mergeSlackReviewResults,
  parseSlackReviewer,
  parseSlackReviewResult,
} from "./slackReviewer.js";
import {
  formatSlackRiskVar,
  formatSlackTestPlanVar,
  formatSlackTriageDetail,
  formatSlackTriageForge,
  formatSlackWalkthroughVar,
  mergeSlackReviewTriage,
  parseSlackReviewTriage,
  SLACK_REVIEW_TEST_PLAN_MAX,
  SLACK_REVIEW_TRIAGE_NOTE,
  SLACK_REVIEW_WALKTHROUGH_MAX,
} from "./slackReviewTriage.js";

describe("review triage", () => {
  it("parses risk, walkthrough and test plan, and still parses replies without them", () => {
    const old = parseSlackReviewResult(
      '{"verdict":"comment","summary":"One bug.","comments":[{"path":"a.ts","line":2,"severity":"major","body":"x"}]}',
    );
    expect(old.triage).toBeUndefined();
    expect(old.comments).toHaveLength(1);

    const full = parseSlackReviewResult(
      JSON.stringify({
        verdict: "comment",
        summary: "Fine.",
        comments: [],
        risk: { level: "HIGH", reason: "Touches  token\nrefresh." },
        walkthrough: [
          { path: "src/auth/refresh.ts", note: "Refreshes on 401." },
          "src/http/retry.ts: Retries with backoff.",
          { path: "x", note: "" },
        ],
        test_plan: ["Log out while a refresh is in flight.", "", 3],
      }),
    );
    expect(full.triage).toEqual({
      risk: { level: "high", reason: "Touches token refresh." },
      walkthrough: [
        { path: "src/auth/refresh.ts", note: "Refreshes on 401." },
        { path: "src/http/retry.ts", note: "Retries with backoff." },
      ],
      testPlan: ["Log out while a refresh is in flight."],
    });
  });

  it("accepts a bare risk level, ignores unknown levels and caps the lists", () => {
    expect(parseSlackReviewTriage({ risk: "low", risk_reason: "docs only" })).toEqual({
      risk: { level: "low", reason: "docs only" },
    });
    expect(parseSlackReviewTriage({ risk: "severe" })).toBeUndefined();
    const many = parseSlackReviewTriage({
      walkthrough: Array.from({ length: 20 }, (_, i) => ({ path: `f${i}.ts`, note: "n" })),
      testPlan: Array.from({ length: 20 }, (_, i) => `check ${i}`),
    })!;
    expect(many.walkthrough).toHaveLength(SLACK_REVIEW_WALKTHROUGH_MAX);
    expect(many.testPlan).toHaveLength(SLACK_REVIEW_TEST_PLAN_MAX);
  });

  it("merges parts: highest risk, every walkthrough row, test plan once each", () => {
    expect(
      mergeSlackReviewTriage([
        { risk: { level: "low" }, testPlan: ["a"] },
        undefined,
        {
          risk: { level: "high", reason: "auth" },
          walkthrough: [{ path: "b", note: "c" }],
          testPlan: ["a", "b"],
        },
      ]),
    ).toEqual({
      risk: { level: "high", reason: "auth" },
      walkthrough: [{ path: "b", note: "c" }],
      testPlan: ["a", "b"],
    });
    const merged = mergeSlackReviewResults([
      { verdict: "comment", summary: "one", comments: [], triage: { risk: { level: "medium" } } },
      { verdict: "comment", summary: "two", comments: [] },
    ]);
    expect(merged.triage).toEqual({ risk: { level: "medium" } });
  });

  it("asks for triage in the system prompt only when it is on", () => {
    const base = { prompt: "", maxComments: 5 };
    expect(buildSlackReviewSystem({ ...base, triage: true })).toContain(SLACK_REVIEW_TRIAGE_NOTE);
    expect(buildSlackReviewSystem({ ...base, triage: false })).not.toContain('"risk"');
    // Stable per reviewer: the same settings give the same bytes.
    expect(buildSlackReviewSystem({ ...base, triage: true })).toBe(
      buildSlackReviewSystem({ ...base, triage: true }),
    );
  });

  it("renders the Slack placeholders with model text escaped", () => {
    const triage = {
      risk: { level: "medium" as const, reason: "<!channel> & co" },
      walkthrough: [
        { path: "a`b.ts", note: "x <y>" },
        { path: "", note: "general" },
      ],
      testPlan: ["run <tests>"],
    };
    expect(formatSlackRiskVar(triage)).toBe(
      "\n:large_yellow_circle: *Risk: medium*: &lt;!channel&gt; &amp; co",
    );
    expect(formatSlackWalkthroughVar(triage)).toBe(
      "\n*Walkthrough*\n• `a'b.ts`: x &lt;y&gt;\n• general",
    );
    expect(formatSlackTestPlanVar(triage)).toBe("\n*Test plan*\n• run &lt;tests&gt;");
    expect(formatSlackTriageDetail(triage)).toMatch(/^:clipboard: \*Walkthrough\*/);
    expect(formatSlackRiskVar(undefined)).toBe("");
    expect(formatSlackTriageDetail({ risk: { level: "low" } })).toBe("");
  });

  it("puts walkthrough and test plan in a details block on forges that render HTML", () => {
    const triage = {
      risk: { level: "high" as const, reason: "auth" },
      walkthrough: [{ path: "a.ts", note: "<script>" }],
      testPlan: ["log out"],
    };
    const details = formatSlackTriageForge(triage, "details");
    expect(details).toContain("**Risk: high**: auth");
    expect(details).toContain("<details>\n<summary>Walkthrough and test plan</summary>");
    expect(details).toContain("- `a.ts`: &lt;script&gt;");
    expect(details).toContain("- [ ] log out");
    const plain = formatSlackTriageForge(triage, "plain");
    expect(plain).not.toContain("<details>");
    expect(plain).toContain("**Walkthrough**");
    expect(formatSlackTriageForge({ risk: { level: "low" } }, "details")).toBe("**Risk: low**");
    expect(formatSlackTriageForge(undefined, "details")).toBe("");

    const body = formatSlackReviewBody({
      summary: "Fine.",
      general: [],
      footer: "Automated review",
      sections: [plain],
    });
    expect(body.indexOf("**Risk: high**")).toBeGreaterThan(body.indexOf("Fine."));
    expect(body.indexOf("**Risk: high**")).toBeLessThan(body.indexOf("---"));
  });

  it("defaults triage on, its detail reply off", () => {
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" })!;
    expect(reviewer.triage).toBe(true);
    expect(reviewer.triageDetail).toBe(false);
    const off = parseSlackReviewer({
      id: "r",
      channelId: "C1",
      triage: false,
      triageDetail: true,
    })!;
    expect(off.triage).toBe(false);
    expect(off.triageDetail).toBe(true);
  });
});
