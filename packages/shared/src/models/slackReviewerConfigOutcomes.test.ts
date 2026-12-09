import { describe, expect, it } from "vitest";
import {
  parseSlackReviewer,
  parseSlackReviewerOverride,
  parseSlackReviewFlagContext,
  parseSlackReviewMergeGate,
  parseSlackReviewOutcomeWatch,
  parseSlackReviewOverlapCheck,
  parseSlackReviewRuleSuggestions,
  parseSlackReviewVisualCheck,
  SLACK_REVIEW_FLAG_CONTEXT_DEFAULT,
  SLACK_REVIEW_MERGE_GATE_DEFAULT,
  SLACK_REVIEW_OUTCOME_WATCH_DEFAULT,
  SLACK_REVIEW_OVERLAP_DEFAULT,
  SLACK_REVIEW_RULE_SUGGESTIONS_DEFAULT,
  SLACK_REVIEW_VISUAL_CHECK_DEFAULT,
} from "./slackReviewer.js";

describe("new reviewer settings", () => {
  it("default when nothing is saved", () => {
    expect(parseSlackReviewOutcomeWatch(undefined)).toEqual(SLACK_REVIEW_OUTCOME_WATCH_DEFAULT);
    expect(parseSlackReviewMergeGate(undefined)).toEqual(SLACK_REVIEW_MERGE_GATE_DEFAULT);
    expect(parseSlackReviewOverlapCheck(undefined)).toEqual(SLACK_REVIEW_OVERLAP_DEFAULT);
    expect(parseSlackReviewFlagContext(undefined)).toEqual(SLACK_REVIEW_FLAG_CONTEXT_DEFAULT);
    expect(parseSlackReviewVisualCheck(undefined)).toEqual(SLACK_REVIEW_VISUAL_CHECK_DEFAULT);
    expect(parseSlackReviewRuleSuggestions(undefined)).toEqual(
      SLACK_REVIEW_RULE_SUGGESTIONS_DEFAULT,
    );
    const reviewer = parseSlackReviewer({ id: "r", channelId: "C1" });
    expect(reviewer?.stackedPrs).toBe(true);
    expect(reviewer?.releaseNotes).toBe(false);
    expect(reviewer?.flagContext.enabled).toBe(true);
    expect(reviewer?.mergeGate.enabled).toBe(false);
  });

  it("accepts true as on and clamps numbers", () => {
    expect(parseSlackReviewOutcomeWatch(true).enabled).toBe(true);
    expect(parseSlackReviewOutcomeWatch({ enabled: true, days: 500 }).days).toBe(60);
    expect(parseSlackReviewOverlapCheck({ maxPrs: 0, nearLines: 99, maxHits: 100 })).toMatchObject({
      maxPrs: 1,
      nearLines: 20,
      maxHits: 20,
    });
    expect(parseSlackReviewRuleSuggestions({ minOccurrences: 1, windowDays: 1000 })).toMatchObject({
      minOccurrences: 2,
      windowDays: 180,
    });
  });

  it("keeps a valid gate and falls back on bad values", () => {
    expect(
      parseSlackReviewMergeGate({ enabled: true, context: "  ci/  locus ", blockOn: "blocker" }),
    ).toMatchObject({ enabled: true, context: "ci/ locus", blockOn: "blocker" });
    expect(parseSlackReviewMergeGate({ blockOn: "nit", context: "" })).toMatchObject({
      blockOn: "major",
      context: "locus/review",
    });
  });

  it("cleans flag helpers and provider", () => {
    const parsed = parseSlackReviewFlagContext({
      provider: "split",
      environment: "prod env!",
      helpers: ["flags.on", "bad name", "useGate", "1x"],
    });
    expect(parsed).toMatchObject({
      provider: "none",
      environment: "prodenv",
      helpers: ["flags.on", "useGate"],
    });
    expect(parseSlackReviewFlagContext(false).enabled).toBe(false);
  });

  it("normalizes visual check routes, widths and URLs", () => {
    const parsed = parseSlackReviewVisualCheck({
      enabled: true,
      previewUrl: "https://pr-{number}.preview.acme.dev",
      baseUrl: "javascript:alert(1)",
      routes: { "src/pages/settings/**": "/settings, /settings/billing, nope", empty: [] },
      widths: [100, 5000, 1280, 1280],
    });
    expect(parsed).toMatchObject({
      previewUrl: "https://pr-{number}.preview.acme.dev",
      baseUrl: "",
      routes: { "src/pages/settings/**": ["/settings", "/settings/billing"] },
      widths: [320, 2560, 1280],
    });
  });

  it("lets repo overrides change the per-PR settings", () => {
    const override = parseSlackReviewerOverride({
      mergeGate: { enabled: true },
      stackedPrs: false,
      outcomeWatch: { enabled: true },
    });
    expect(override?.mergeGate?.enabled).toBe(true);
    expect(override?.stackedPrs).toBe(false);
    expect(override).not.toHaveProperty("outcomeWatch");
  });
});
