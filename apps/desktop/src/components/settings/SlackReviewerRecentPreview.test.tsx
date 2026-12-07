import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlackReviewer, type SlackReviewPreview } from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackReviewerPreview: vi.fn(),
  slackReviewerPreviewStart: vi.fn(),
  slackReviewerPreviewCancel: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import { previewCostText, SlackReviewerRecentPreview } from "./SlackReviewerRecentPreview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reviewer = parseSlackReviewer({
  id: "r1",
  channelId: "",
  repos: ["acme/api", "acme/*"],
})!;

const base: SlackReviewPreview = {
  id: "p1",
  reviewerId: "r1",
  status: "running",
  repos: ["acme/api"],
  count: 2,
  tolerance: 5,
  startedAt: "2026-12-07T10:00:00.000Z",
  skipped: [{ url: "https://github.com/acme/api/pull/3", reason: "couldn't diff" }],
  cases: [
    {
      caseId: "c1",
      pr: "acme/api#1",
      url: "https://github.com/acme/api/pull/1",
      title: "Add parser",
      headSha: "c1c1c1c",
      expected: [
        { id: "e1", path: "src/a.ts", line: 12, note: "Off by one", source: "human-comment" },
      ],
      status: "done",
      findings: [
        { path: "src/a.ts", line: 13, severity: "major", body: "Off by one" },
        { path: "src/b.ts", line: 4, severity: "blocker", body: "Null deref" },
      ],
      usd: 0.04,
    },
    {
      caseId: "c2",
      pr: "acme/api#2",
      url: "https://github.com/acme/api/pull/2",
      headSha: "d1d1d1d",
      expected: [],
      status: "running",
    },
  ],
};

describe("SlackReviewerRecentPreview", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    for (const fn of Object.values(apiMock)) fn.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const q = (id: string) =>
    host.querySelector<HTMLElement>(`[data-testid="slack-preview-${id}-r1"]`);

  it("shows the estimate, starts on the picked repo, shows progress and cancels", async () => {
    apiMock.slackReviewerPreview.mockResolvedValue({
      preview: null,
      estimate: { perPrUsd: 0.1, basis: "price", capUsd: 0.25 },
    });
    apiMock.slackReviewerPreviewStart.mockResolvedValue({ ...base, status: "reading", cases: [] });
    apiMock.slackReviewerPreviewCancel.mockResolvedValue({ ...base, status: "cancelled" });
    const persist = vi.fn(async () => true);
    await act(async () =>
      root.render(
        <SlackReviewerRecentPreview
          reviewer={reviewer}
          prominent
          on={false}
          missing="channel"
          onPersist={persist}
          onTurnOn={() => undefined}
        />,
      ),
    );
    expect(q("section")!.className).toContain("prominent");
    // Only exact repos are offered, and picked by default.
    const chips = [...host.querySelectorAll('[aria-label="Repos to preview"] button')];
    expect(chips.map((row) => row.textContent)).toEqual(["acme/api"]);
    expect(q("estimate")!.textContent).toBe(
      "About $0.50 for 5 PRs (from the model's price), at most $0.25 per PR.",
    );
    expect((q("max") as HTMLInputElement).value).toBe("1.00");

    await act(async () => q("start")!.click());
    expect(persist).toHaveBeenCalled();
    expect(apiMock.slackReviewerPreviewStart).toHaveBeenCalledWith("r1", {
      repos: ["acme/api"],
      count: 5,
      maxUsd: 1,
    });
    expect(q("progress")!.textContent).toBe("Reading merged PRs… 0 of 2 found");
    await act(async () => q("cancel")!.click());
    expect(apiMock.slackReviewerPreviewCancel).toHaveBeenCalledWith("r1");
    expect(q("cancel")).toBeNull();
  });

  it("reports what it would have flagged and offers to turn the reviewer on", async () => {
    const done: SlackReviewPreview = {
      ...base,
      status: "done",
      finishedAt: "2026-12-07T10:05:00.000Z",
      cases: [base.cases[0]!, { ...base.cases[1]!, status: "done", findings: [] }],
    };
    apiMock.slackReviewerPreview.mockResolvedValue({
      preview: done,
      estimate: { basis: "unknown" },
    });
    const turnOn = vi.fn();
    await act(async () =>
      root.render(
        <SlackReviewerRecentPreview
          reviewer={reviewer}
          on={false}
          onPersist={async () => true}
          onTurnOn={turnOn}
        />,
      ),
    );
    expect(q("headline")!.textContent).toBe(
      "Would have flagged 2 issues on 2 PRs; 1 matches things people later commented on or fixed.",
    );
    const first = host.querySelector('[data-testid="slack-preview-case-c1"]')!;
    expect(first.textContent).toContain("Add parser");
    expect(first.textContent).toContain("people later commented on or fixed this");
    expect(host.querySelector('[data-testid="slack-preview-case-c2"]')!.textContent).toContain(
      "nothing flagged",
    );
    expect(q("report")!.textContent).toContain("1 PR left out");
    expect(q("estimate")!.textContent).toContain("Cost unknown for this model");
    await act(async () => q("turn-on")!.click());
    expect(turnOn).toHaveBeenCalled();
  });

  it("says it is on instead of offering to turn it on", async () => {
    apiMock.slackReviewerPreview.mockResolvedValue({
      preview: { ...base, status: "done", cases: [base.cases[0]!] },
      estimate: { basis: "unknown" },
    });
    await act(async () =>
      root.render(
        <SlackReviewerRecentPreview
          reviewer={reviewer}
          on
          onPersist={async () => true}
          onTurnOn={() => undefined}
        />,
      ),
    );
    expect(q("turn-on")).toBeNull();
    expect(q("on")!.textContent).toContain("It's on");
  });
});

describe("previewCostText", () => {
  it("names the basis and the cap", () => {
    expect(previewCostText({ perPrUsd: 0.2, basis: "history" }, 1)).toBe(
      "About $0.20 for 1 PR (from its recent reviews).",
    );
    expect(previewCostText({ basis: "unknown", capUsd: 0.5 }, 3)).toBe(
      "Cost unknown for this model, at most $0.50 per PR. Daily budget caps still apply.",
    );
  });
});
