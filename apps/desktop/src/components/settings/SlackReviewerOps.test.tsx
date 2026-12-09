import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackReviewerSendDigest: vi.fn(),
  slackReviewerSendImpact: vi.fn(),
  slackReviewerHealth: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import {
  SlackReviewerDigestFields,
  SlackReviewerHealth,
  SlackReviewerPresetPicker,
} from "./SlackReviewerOps";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function q<T extends Element = HTMLElement>(host: Element, selector: string): T {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

describe("reviewer ops in the card", () => {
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

  it("shows a preset's changes before applying them through onPatch", async () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const render = () =>
      root.render(
        <SlackReviewerPresetPicker
          reviewer={reviewer}
          onPatch={(patch) => {
            reviewer = typeof patch === "function" ? patch(reviewer) : { ...reviewer, ...patch };
            render();
          }}
        />,
      );
    await act(async () => render());
    expect(host.querySelector('[data-testid="slack-reviewer-preset-diff"]')).toBeNull();

    act(() => {
      q(host, '[data-testid="slack-reviewer-preset-r1"] summary').dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    act(() =>
      q<HTMLButtonElement>(
        host,
        '[data-testid="slack-reviewer-preset-r1"] [role="menuitem"][data-value="low-noise"]',
      ).click(),
    );
    const rows = [...host.querySelectorAll('[data-testid="slack-reviewer-preset-diff"] tbody tr')];
    expect(rows.map((row) => row.textContent)).toContain("minSeverityminormajor");
    expect(reviewer.minSeverity).toBe("minor");

    await act(async () =>
      q<HTMLButtonElement>(host, '[data-testid="slack-reviewer-preset-apply"]').click(),
    );
    expect(reviewer).toMatchObject({ minSeverity: "major", maxComments: 5 });
    expect(q(host, '[data-testid="slack-reviewer-preset-same"]').textContent).toContain(
      "Applied Low noise",
    );
  });

  it("sends the digest now after saving, and says when nothing was posted", async () => {
    const reviewer = parseSlackReviewer({
      id: "r1",
      channelId: "C1",
      digest: { enabled: true },
    })!;
    const persist = vi.fn(async () => true);
    apiMock.slackReviewerSendDigest
      .mockResolvedValueOnce({ posted: true, ts: "1.0", pulls: 3 })
      .mockResolvedValueOnce({ posted: false, pulls: 0, reason: "No open PRs to list" });
    await act(async () =>
      root.render(
        <SlackReviewerDigestFields reviewer={reviewer} onPatch={() => {}} onPersist={persist} />,
      ),
    );
    expect(host.querySelector("#reviewer-digest-time")).not.toBeNull();
    expect(host.querySelector("#reviewer-nudge-after")).toBeNull();
    const send = q<HTMLButtonElement>(host, '[data-testid="slack-reviewer-digest-now-r1"]');
    await act(async () => send.click());
    expect(persist).toHaveBeenCalled();
    expect(apiMock.slackReviewerSendDigest).toHaveBeenCalledWith("r1");
    expect(q(host, '[data-testid="slack-reviewer-digest-result"]').textContent).toBe(
      "Posted the digest: 3 open PRs.",
    );
    await act(async () => send.click());
    expect(q(host, '[data-testid="slack-reviewer-digest-result"]').textContent).toBe(
      "No open PRs to list",
    );
  });

  it("edits the weekly impact post and sends it now", async () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const persist = vi.fn(async () => true);
    apiMock.slackReviewerSendImpact
      .mockResolvedValueOnce({ posted: true, ts: "1.0", reviews: 12 })
      .mockResolvedValueOnce({
        posted: false,
        reviews: 0,
        reason: "No reviews in the last 7 days",
      });
    const render = () =>
      root.render(
        <SlackReviewerDigestFields
          reviewer={reviewer}
          onPatch={(patch) => {
            reviewer = typeof patch === "function" ? patch(reviewer) : { ...reviewer, ...patch };
            render();
          }}
          onPersist={persist}
        />,
      );
    await act(async () => render());
    expect(host.querySelector("#reviewer-impact-time")).toBeNull();
    await act(async () =>
      q<HTMLInputElement>(host, '[data-testid="slack-reviewer-impact-on-r1"]').click(),
    );
    expect(reviewer.impactReport.enabled).toBe(true);
    const time = q<HTMLInputElement>(host, "#reviewer-impact-time");
    expect(time.value).toBe("16:00");
    expect(q(host, '[data-testid="slack-reviewer-impact-day-r1"]').textContent).toContain("Friday");
    await act(async () =>
      q<HTMLInputElement>(host, '[data-testid="slack-reviewer-impact-trends-r1"]').click(),
    );
    expect(reviewer.impactReport.trends).toBe(true);

    const send = q<HTMLButtonElement>(host, '[data-testid="slack-reviewer-impact-now-r1"]');
    await act(async () => send.click());
    expect(persist).toHaveBeenCalled();
    expect(apiMock.slackReviewerSendImpact).toHaveBeenCalledWith("r1");
    expect(q(host, '[data-testid="slack-reviewer-impact-result"]').textContent).toBe(
      "Posted the impact post: 12 reviews this week.",
    );
    await act(async () => send.click());
    expect(q(host, '[data-testid="slack-reviewer-impact-result"]').textContent).toBe(
      "No reviews in the last 7 days",
    );
  });

  it("runs the health check and lists each check with its fix", async () => {
    const reviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    apiMock.slackReviewerHealth.mockResolvedValue({
      reviewerId: "r1",
      at: "2026-12-02T10:00:00.000Z",
      status: "fail",
      checks: [
        { id: "slack-signed-in", status: "ok", title: "Slack signed in", detail: "Signed in." },
        {
          id: "channel-member",
          status: "fail",
          title: "In the channel",
          detail: "The Locus app is not a member of the channel, so posts fail.",
          fix: "Invite the app in the channel: /invite @Locus.",
        },
      ],
    });
    await act(async () =>
      root.render(<SlackReviewerHealth reviewer={reviewer} onPersist={async () => true} />),
    );
    await act(async () =>
      q<HTMLButtonElement>(host, '[data-testid="slack-reviewer-health-run-r1"]').click(),
    );
    expect(apiMock.slackReviewerHealth).toHaveBeenCalledWith("r1");
    expect(q(host, '[data-testid="slack-health-channel-member"]').textContent).toContain(
      "Fix: Invite the app in the channel: /invite @Locus.",
    );
    expect(q(host, '[data-testid="slack-health-slack-signed-in"]').textContent).toContain("OK");
    expect(q(host, '[data-testid="slack-reviewer-health-r1"]').textContent).toContain(
      "1 to look at",
    );
  });
});
