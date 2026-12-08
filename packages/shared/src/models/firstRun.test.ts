import { describe, expect, it } from "vitest";
import { FIRST_RUN_TARGET_MS, firstRunReport, markFirstRun, parseFirstRun } from "./firstRun.js";

describe("firstRun", () => {
  it("sets each mark once", () => {
    let times = markFirstRun({}, "installedAt", "2026-12-01T00:00:00Z");
    const same = markFirstRun(times, "installedAt", "2026-12-02T00:00:00Z");
    expect(same).toBe(times);
    times = markFirstRun(times, "sampleStartedAt", "2026-12-01T00:01:00Z");
    expect(times).toEqual({
      installedAt: "2026-12-01T00:00:00Z",
      sampleStartedAt: "2026-12-01T00:01:00Z",
    });
  });

  it("reports stage times and the target", () => {
    const report = firstRunReport({
      installedAt: "2026-12-01T00:00:00Z",
      sampleStartedAt: "2026-12-01T00:01:00Z",
      sampleMergedAt: "2026-12-01T00:02:30Z",
    });
    expect(report).toMatchObject({
      setupMs: 60_000,
      sampleMs: 90_000,
      totalMs: 150_000,
      targetMs: FIRST_RUN_TARGET_MS,
      metTarget: true,
    });
    expect(
      firstRunReport({
        installedAt: "2026-12-01T00:00:00Z",
        sampleMergedAt: "2026-12-01T00:05:00Z",
      }).metTarget,
    ).toBe(false);
  });

  it("leaves the total unset when the install predates the marks", () => {
    const report = firstRunReport({
      sampleStartedAt: "2026-12-01T00:01:00Z",
      sampleMergedAt: "2026-12-01T00:02:00Z",
    });
    expect(report.totalMs).toBeUndefined();
    expect(report.metTarget).toBeUndefined();
    expect(report.sampleMs).toBe(60_000);
  });

  it("parses only valid timestamps", () => {
    expect(parseFirstRun({ installedAt: "nope", sampleStartedAt: "2026-12-01T00:00:00Z" })).toEqual(
      { sampleStartedAt: "2026-12-01T00:00:00Z" },
    );
    expect(parseFirstRun(null)).toEqual({});
  });
});
