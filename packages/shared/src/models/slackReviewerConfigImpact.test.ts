import { describe, expect, it } from "vitest";
import {
  parseSlackReviewCrossRepoImpact,
  parseSlackReviewFixLoop,
  parseSlackReviewProductionContext,
  SLACK_REVIEW_CROSS_REPO_DEFAULT,
  SLACK_REVIEW_FIX_LOOP_DEFAULT,
  SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT,
} from "./slackReviewer.js";

describe("parseSlackReviewProductionContext", () => {
  it("defaults to on with nothing saved", () => {
    expect(parseSlackReviewProductionContext(undefined)).toEqual(
      SLACK_REVIEW_PRODUCTION_CONTEXT_DEFAULT,
    );
    expect(parseSlackReviewProductionContext(false).enabled).toBe(false);
  });

  it("clamps numbers and normalizes the project map", () => {
    const parsed = parseSlackReviewProductionContext({
      enabled: true,
      sentry: false,
      lookbackDays: 400,
      maxItems: 0,
      hotEvents: -5,
      strictOnHot: true,
      sentryProjects: { " Acme/API ": "api, worker ,", "acme/*": ["web", 3], empty: [] },
    });
    expect(parsed).toMatchObject({
      sentry: false,
      incidents: true,
      lookbackDays: 90,
      maxItems: 1,
      hotEvents: 1,
      strictOnHot: true,
    });
    expect(parsed.sentryProjects).toEqual({ "acme/api": ["api", "worker"], "acme/*": ["web"] });
  });

  it("does not share the default project map between parses", () => {
    const a = parseSlackReviewProductionContext({});
    a.sentryProjects["x/y"] = ["z"];
    expect(parseSlackReviewProductionContext({}).sentryProjects).toEqual({});
  });
});

describe("parseSlackReviewCrossRepoImpact", () => {
  it("is off by default and true turns it on", () => {
    expect(parseSlackReviewCrossRepoImpact(undefined)).toEqual(SLACK_REVIEW_CROSS_REPO_DEFAULT);
    expect(parseSlackReviewCrossRepoImpact(true).enabled).toBe(true);
  });

  it("clamps limits and lowercases repo patterns", () => {
    expect(
      parseSlackReviewCrossRepoImpact({
        enabled: true,
        repos: ["Acme/Web", " ", 7],
        maxRepos: 99,
        maxContracts: 0,
        maxHits: 1_000,
      }),
    ).toEqual({ enabled: true, repos: ["acme/web"], maxRepos: 20, maxContracts: 1, maxHits: 100 });
  });
});

describe("parseSlackReviewFixLoop", () => {
  it("is off by default and true turns it on", () => {
    expect(parseSlackReviewFixLoop(undefined)).toEqual(SLACK_REVIEW_FIX_LOOP_DEFAULT);
    expect(parseSlackReviewFixLoop(true)).toEqual({
      ...SLACK_REVIEW_FIX_LOOP_DEFAULT,
      enabled: true,
    });
  });

  it("clamps rounds and wait time", () => {
    expect(
      parseSlackReviewFixLoop({ enabled: true, maxRounds: 9, requireProof: false, waitMinutes: 1 }),
    ).toEqual({ enabled: true, maxRounds: 5, requireProof: false, waitMinutes: 15 });
  });
});
