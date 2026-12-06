import { describe, expect, it } from "vitest";
import {
  NUDGES_OFF_ENV,
  firedNudgeCounts,
  nudgeEnabled,
  nudgesOffFromEnv,
  nudgesOffList,
  parseNudgesOff,
} from "./nudgeAblation.js";

describe("nudge ablation switch", () => {
  it("is all-on by default", () => {
    expect(nudgesOffFromEnv({}).size).toBe(0);
    expect(nudgeEnabled("verify", nudgesOffFromEnv({}))).toBe(true);
  });

  it("switches named nudges off, case-insensitively", () => {
    const off = nudgesOffFromEnv({ [NUDGES_OFF_ENV]: "Verify,search_wander" });
    expect(nudgeEnabled("verify", off)).toBe(false);
    expect(nudgeEnabled("search_wander", off)).toBe(false);
    expect(nudgeEnabled("red_verify", off)).toBe(true);
    expect(nudgesOffList(off)).toEqual(["search_wander", "verify"]);
  });

  it("switches everything off with all", () => {
    const off = parseNudgesOff("all");
    expect(nudgeEnabled("self_correct", off)).toBe(false);
    expect(nudgeEnabled(undefined, off)).toBe(true);
  });

  it("keeps only counters that fired", () => {
    expect(firedNudgeCounts({ verifyNudges: 1, searchWanderNudges: 0, selfCorrects: 2 })).toEqual({
      verifyNudges: 1,
      selfCorrects: 2,
    });
  });
});
