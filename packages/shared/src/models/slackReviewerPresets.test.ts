import { describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "./slackReviewer.js";
import {
  applySlackReviewerPreset,
  isSlackReviewerPreset,
  slackReviewerPresetDiff,
  SLACK_REVIEWER_PRESETS,
  SLACK_REVIEWER_SECURITY_ADDENDUM,
} from "./slackReviewerPresets.js";

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({ id: "r", channelId: "C1", prompt: "Be strict.", ...over })!;
}

describe("reviewer presets", () => {
  it("low-noise raises the floors and leaves out style", () => {
    const next = applySlackReviewerPreset(reviewer({ skipCategories: ["tests"] }), "low-noise");
    expect(next).toMatchObject({
      minSeverity: "major",
      minConfidence: "medium",
      skipCategories: ["tests", "style"],
      maxComments: 5,
      verifyFindings: true,
      verifyScope: "serious",
      prompt: "Be strict.",
    });
  });

  it("strict-security appends the addendum once and never skips security", () => {
    const base = reviewer({ skipCategories: ["security", "style"], verifyFindings: false });
    const once = applySlackReviewerPreset(base, "strict-security");
    expect(once.prompt).toBe(`Be strict.\n\n${SLACK_REVIEWER_SECURITY_ADDENDUM}`);
    expect(once).toMatchObject({
      skipCategories: ["style"],
      minSeverity: "minor",
      verifyFindings: true,
      verifyScope: "all",
      cloneRepo: true,
    });
    expect(applySlackReviewerPreset(once, "strict-security").prompt).toBe(once.prompt);
    expect(slackReviewerPresetDiff(once, "strict-security")).toEqual([]);
    expect(applySlackReviewerPreset(reviewer({ prompt: "" }), "strict-security").prompt).toBe(
      SLACK_REVIEWER_SECURITY_ADDENDUM,
    );
  });

  it("budget caps cost and never raises a limit already lower", () => {
    const next = applySlackReviewerPreset(
      reviewer({ maxCostUsd: 0.1, maxDiffChars: 10_000, unlimitedTokens: true }),
      "budget",
    );
    expect(next).toMatchObject({
      cloneRepo: false,
      verifyScope: "serious",
      verifyToolRounds: 0,
      maxCostUsd: 0.1,
      maxDiffChars: 10_000,
      maxOutputTokens: 1_536,
      unlimitedTokens: false,
      splitLargePrs: false,
      ciLogs: false,
    });
    expect(applySlackReviewerPreset(reviewer(), "budget").maxCostUsd).toBe(0.25);
  });

  it("thorough looks further and never lowers a limit already higher", () => {
    const next = applySlackReviewerPreset(reviewer({ maxToolRounds: 30 }), "thorough");
    expect(next).toMatchObject({
      cloneRepo: true,
      maxToolRounds: 30,
      verifyScope: "uncertain",
      verifyToolRounds: 6,
      maxDiffChars: 96_000,
      splitLargePrs: true,
    });
  });

  it("lists only what would change, with readable before and after", () => {
    const diff = slackReviewerPresetDiff(reviewer(), "low-noise");
    expect(diff).toEqual([
      { field: "minSeverity", from: "minor", to: "major" },
      { field: "minConfidence", from: "low", to: "medium" },
      { field: "skipCategories", from: "none", to: "style" },
      { field: "maxComments", from: "8", to: "5" },
      { field: "verifyScope", from: "uncertain", to: "serious" },
    ]);
    expect(slackReviewerPresetDiff(reviewer(), "budget")).toContainEqual({
      field: "maxCostUsd",
      from: "no cap",
      to: "$0.25",
    });
  });

  it("keeps every field the preset doesn't set, and survives a parse round trip", () => {
    for (const preset of SLACK_REVIEWER_PRESETS) {
      const base = reviewer({ name: "API", repos: ["acme/api"], forgeMode: "verdict" });
      const next = applySlackReviewerPreset(base, preset);
      expect(next).toMatchObject({ name: "API", repos: ["acme/api"], forgeMode: "verdict" });
      expect(parseSlackReviewer(next)).toEqual(next);
    }
    expect(isSlackReviewerPreset("budget")).toBe(true);
    expect(isSlackReviewerPreset("cheap")).toBe(false);
  });
});

describe("presets and newer settings", () => {
  it("strict-security adds the security pass without dropping chosen passes", () => {
    const off = applySlackReviewerPreset(reviewer(), "strict-security");
    expect(off.specialistPasses).toBe(true);
    expect(off.specialistPassesList).toEqual(["security"]);
    const on = applySlackReviewerPreset(
      reviewer({ specialistPasses: true, specialistPassesList: ["tests"] }),
      "strict-security",
    );
    expect(on.specialistPassesList).toEqual(["security", "tests"]);
  });

  it("budget turns off extra passes and answer lookups; thorough turns passes on", () => {
    const budget = applySlackReviewerPreset(
      reviewer({ specialistPasses: true, answerToolRounds: 4 }),
      "budget",
    );
    expect(budget.specialistPasses).toBe(false);
    expect(budget.answerToolRounds).toBe(0);
    expect(applySlackReviewerPreset(reviewer(), "thorough").specialistPasses).toBe(true);
  });

  it("thorough turns cross-repo impact on and budget off, keeping its limits", () => {
    const base = reviewer({
      crossRepoImpact: {
        enabled: false,
        repos: ["acme/*"],
        maxRepos: 3,
        maxContracts: 15,
        maxHits: 30,
      },
    });
    const thorough = applySlackReviewerPreset(base, "thorough");
    expect(thorough.crossRepoImpact).toEqual({ ...base.crossRepoImpact, enabled: true });
    expect(slackReviewerPresetDiff(base, "thorough")).toContainEqual({
      field: "crossRepoImpact",
      from: "off",
      to: "on",
    });
    const budget = applySlackReviewerPreset(thorough, "budget");
    expect(budget.crossRepoImpact).toEqual({ ...base.crossRepoImpact, enabled: false });
    expect(slackReviewerPresetDiff(base, "budget").map((row) => row.field)).not.toContain(
      "crossRepoImpact",
    );
  });
  it("thorough turns open-PR overlap on and budget off, keeping its limits", () => {
    const base = reviewer({ overlapCheck: { enabled: false, maxPrs: 5, nearLines: 1 } });
    const thorough = applySlackReviewerPreset(base, "thorough");
    expect(thorough.overlapCheck).toEqual({ ...base.overlapCheck, enabled: true });
    expect(slackReviewerPresetDiff(base, "thorough")).toContainEqual({
      field: "overlapCheck",
      from: "off",
      to: "on",
    });
    expect(applySlackReviewerPreset(thorough, "budget").overlapCheck.enabled).toBe(false);
  });
});
