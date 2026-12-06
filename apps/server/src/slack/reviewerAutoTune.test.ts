import { describe, expect, it } from "vitest";
import {
  parseSlackReviewers,
  slackReviewStatsDay,
  type LocusConfig,
  type SlackReviewStatsDay,
} from "@locus/shared";
import type { JsonStore } from "../core/store.js";
import type { StateFile } from "./reviewerState.js";
import { SlackReviewAutoTuner, SlackTuneError } from "./reviewerAutoTune.js";

const DAY = 24 * 60 * 60 * 1000;

function setup(reviewer: Record<string, unknown> = {}, bucket?: Omit<SlackReviewStatsDay, "day">) {
  let now = Date.parse("2026-12-04T12:00:00Z");
  let config = {
    slackReviewers: parseSlackReviewers([{ id: "r1", channelId: "C1", ...reviewer }]),
  } as unknown as LocusConfig;
  const saves: LocusConfig[] = [];
  const state: StateFile = {
    reviewers: {
      r1: {
        channelId: "C1",
        reviewed: {},
        stats: [
          {
            day: slackReviewStatsDay(now),
            ...(bucket ?? {
              byCategory: { style: { posted: 20, "false-positive": 10 }, bug: { posted: 5 } },
              byConfidence: { low: { posted: 12, "false-positive": 2 } },
            }),
          },
        ],
      },
    },
  };
  const store = {
    loadConfig: async () => structuredClone(config),
    saveConfig: async (next: LocusConfig) => {
      config = structuredClone(next);
      saves.push(config);
    },
  } as unknown as JsonStore;
  const tuner = new SlackReviewAutoTuner({
    store,
    loadState: async () => state,
    saveState: async () => undefined,
    now: () => now,
  });
  return {
    tuner,
    state,
    saves,
    reviewer: () => config.slackReviewers![0]!,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("SlackReviewAutoTuner", () => {
  it("applies a hint by hand, logs it, and reverts it", async () => {
    const t = setup();
    const before = await t.tuner.tuning("r1");
    expect(before.mode).toBe("off");
    expect(before.hints.map((row) => [row.kind, row.value])).toEqual([["skipCategory", "style"]]);

    const { entry, patch } = await t.tuner.apply("r1", { kind: "skipCategory", value: "style" });
    expect(patch).toEqual({ skipCategories: ["style"] });
    expect(entry).toMatchObject({ by: "settings", kind: "skipCategory", value: "style" });
    expect(entry.evidence).toMatchObject({ posted: 20, falsePositives: 10, precision: 0.5 });
    expect(t.reviewer().skipCategories).toEqual(["style"]);
    expect(t.state.reviewers.r1!.tuneLog).toEqual([entry]);

    // Followed now: no hint left, and applying again is a conflict.
    expect((await t.tuner.tuning("r1")).hints).toEqual([]);
    await expect(
      t.tuner.apply("r1", { kind: "skipCategory", value: "style" }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      t.tuner.apply("r1", { kind: "skipCategory", value: "bogus" }),
    ).rejects.toBeInstanceOf(SlackTuneError);

    const reverted = await t.tuner.revert("r1", entry.id);
    expect(reverted.patch).toEqual({ skipCategories: [] });
    expect(t.reviewer().skipCategories).toEqual([]);
    expect(t.state.reviewers.r1!.tuneLog![0]).toMatchObject({ revertedBy: "settings" });
    await expect(t.tuner.revert("r1", entry.id)).rejects.toMatchObject({ status: 409 });
    await expect(t.tuner.revert("r1", "nope")).rejects.toMatchObject({ status: 404 });
    await expect(t.tuner.tuning("missing")).rejects.toMatchObject({ status: 404 });
  });

  it("auto-applies only in apply mode, at most once a week, and holds after a revert", async () => {
    const off = setup({ autoTune: "suggest" });
    expect(await off.tuner.maybeTune("r1")).toBeUndefined();
    expect(off.saves).toHaveLength(0);

    const t = setup(
      { autoTune: "apply" },
      {
        byCategory: {
          style: { posted: 20, "false-positive": 10 },
          design: { posted: 20, "false-positive": 11 },
          security: { posted: 20, "false-positive": 19 },
        },
      },
    );
    const first = await t.tuner.maybeTune("r1");
    // The worst eligible category goes first; security is never skipped.
    expect(first).toMatchObject({ by: "auto-tune", kind: "skipCategory", value: "design" });
    expect(t.reviewer().skipCategories).toEqual(["design"]);

    // Within the week: nothing more, and the plan says when.
    t.advance(2 * DAY);
    expect(await t.tuner.maybeTune("r1")).toBeUndefined();
    const plan = (await t.tuner.tuning("r1")).plan;
    expect(plan.hint).toMatchObject({ value: "style" });
    expect(plan.held).toBeTruthy();

    // A week on, the next one.
    t.advance(6 * DAY);
    expect(await t.tuner.maybeTune("r1")).toMatchObject({ value: "style" });
    expect(t.reviewer().skipCategories).toEqual(["design", "style"]);
    expect(t.reviewer().skipCategories).not.toContain("security");

    // Reverted by hand: auto-tune leaves it alone for a long while.
    const log = t.state.reviewers.r1!.tuneLog!;
    await t.tuner.revert("r1", log[0]!.id);
    t.advance(8 * DAY);
    expect(await t.tuner.maybeTune("r1")).toBeUndefined();
    expect(t.reviewer().skipCategories).toEqual(["design"]);
  });
});
