import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseSlackReviewers,
  type SlackReviewAccuracyHint,
  type SlackReviewer,
  type SlackShadowsResponse,
  type SlackShadowTally,
} from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackReviewerShadows: vi.fn(),
  slackReviewerStats: vi.fn(),
  slackReviewerTuneApply: vi.fn(),
  slackReviewerTuneRevert: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import { SlackReviewerShadows } from "./SlackReviewerShadows";
import { SlackReviewerTuning } from "./SlackReviewerTuning";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tally = (extra: Partial<SlackShadowTally> = {}): SlackShadowTally => ({
  reviews: 1,
  findings: 1,
  humanComments: 1,
  matchedHuman: 0,
  recall: 0,
  falsePositives: 0,
  fixed: 0,
  up: 0,
  down: 0,
  usd: 0.1,
  ...extra,
});

const reviewerWith = (extra: Record<string, unknown> = {}): SlackReviewer =>
  parseSlackReviewers([
    {
      id: "r1",
      channelId: "C1",
      prompt: "Be strict.",
      shadows: [{ id: "s1", name: "Cheap", override: { prompt: "LOOK HARDER" } }],
      ...extra,
    },
  ])[0]!;

describe("Slack reviewer Shadow and tuning sections", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    Object.values(apiMock).forEach((fn) => fn.mockReset());
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("shows live vs shadow and promotes a shadow's settings through onPatch", async () => {
    const reviewer = reviewerWith();
    const summary: SlackShadowsResponse = {
      shadows: reviewer.shadows,
      windows: [7, 30].map((days) => ({
        days,
        since: "2026-11-27T00:00:00.000Z",
        live: tally(),
        shadows: [
          {
            shadowId: "s1",
            name: "Cheap",
            ran: 1,
            failed: 0,
            skipped: 1,
            live: tally(),
            shadow: tally({ findings: 2, matchedHuman: 1, recall: 1, usd: 0.02 }),
          },
        ],
      })),
      recent: [],
      pending: [],
    };
    apiMock.slackReviewerShadows.mockResolvedValue(summary);
    const patches: Array<SlackReviewer> = [];
    const onPatch = vi.fn((patch: unknown) => {
      if (typeof patch === "function") patches.push(patch(reviewer) as SlackReviewer);
    });
    await act(async () => {
      root.render(
        <SlackReviewerShadows
          reviewer={reviewer}
          providers={[]}
          onPatch={onPatch}
          onPersist={async () => true}
        />,
      );
    });
    const week = host.querySelector('[data-testid="slack-reviewer-shadow-r1-window-7"]');
    expect(week?.textContent).toContain("Cheap (edited prompt)");
    expect(week?.textContent).toContain("1/1 (100%)");
    expect(week?.textContent).toContain("1 skipped, 0 failed");

    const promote = host.querySelector<HTMLButtonElement>(
      '[data-testid="slack-reviewer-shadow-r1-promote-s1"]',
    )!;
    act(() => promote.click());
    expect(patches[0]).toMatchObject({ prompt: "LOOK HARDER", shadows: [] });
  });

  it("applies a hint on the server and patches the draft with what changed", async () => {
    const reviewer = reviewerWith({ shadows: [] });
    const hint: SlackReviewAccuracyHint = {
      kind: "skipCategory",
      value: "style",
      reason: 'style findings: 50% precision over 12 posted. Consider adding "style".',
      evidence: { days: 30, posted: 12, falsePositives: 6, precision: 0.5 },
    };
    apiMock.slackReviewerStats.mockResolvedValue({
      tuning: { mode: "off", log: [], hints: [hint], plan: {} },
    });
    apiMock.slackReviewerTuneApply.mockResolvedValue({
      entry: { id: "t1", at: "2026-12-04T00:00:00.000Z", by: "settings", ...hint },
      patch: { skipCategories: ["style"] },
    });
    const onPatch = vi.fn();
    const onPersist = vi.fn(async () => true);
    await act(async () => {
      root.render(
        <SlackReviewerTuning
          reviewer={reviewer}
          hints={[]}
          testId="acc"
          onPatch={onPatch}
          onPersist={onPersist}
        />,
      );
    });
    const apply = host.querySelector<HTMLButtonElement>(
      '[data-testid="acc-apply-skipCategory-style"]',
    )!;
    await act(async () => {
      apply.click();
    });
    expect(onPersist).toHaveBeenCalled();
    expect(apiMock.slackReviewerTuneApply).toHaveBeenCalledWith("r1", hint);
    expect(onPatch).toHaveBeenCalledWith({ skipCategories: ["style"] });
  });
});
