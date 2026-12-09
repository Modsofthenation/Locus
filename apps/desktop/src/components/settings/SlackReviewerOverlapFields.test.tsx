import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "@locus/shared";
import { SlackReviewerContextSection } from "./SlackReviewerContextSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function q<T extends Element = HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

function edit(testId: string, value: string) {
  const el = q<HTMLInputElement | HTMLTextAreaElement>(`[data-testid="${testId}"]`);
  const prototype =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

describe("Review context → open-PR overlap", () => {
  it("turns the check on and saves its switches and limits, clamped", () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const render = () =>
      act(() =>
        root.render(
          <SlackReviewerContextSection
            reviewer={reviewer}
            onPatch={(patch) => {
              reviewer = typeof patch === "function" ? patch(reviewer) : { ...reviewer, ...patch };
              render();
            }}
          />,
        ),
      );
    render();
    expect(host.textContent).toContain("Check for clashes with other open PRs");
    expect(host.querySelector('[data-testid="slack-reviewer-overlap-max-prs-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-overlap-r1"]').click());
    expect(reviewer.overlapCheck.enabled).toBe(true);

    act(() => q('[data-testid="slack-reviewer-overlap-lines-r1"]').click());
    expect(reviewer.overlapCheck.sameLines).toBe(false);
    edit("slack-reviewer-overlap-max-prs-r1", "80");
    expect(reviewer.overlapCheck.maxPrs).toBe(50);
    edit("slack-reviewer-overlap-near-r1", "0");
    expect(reviewer.overlapCheck.nearLines).toBe(0);
    expect(reviewer.overlapCheck.maxHits).toBe(8);
  });
});
