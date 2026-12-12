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
  const el = q<HTMLInputElement>(`[data-testid="${testId}"]`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

describe("Review context → explain why CI failed", () => {
  it("shows under the CI toggle, turns on and saves clamped limits", () => {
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
    expect(host.textContent).toContain("Explain why CI failed");
    expect(host.querySelector('[data-testid="slack-reviewer-ci-failures-flaky-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-ci-failures-r1"]').click());
    expect(reviewer.ciFailures.enabled).toBe(true);
    act(() => q('[data-testid="slack-reviewer-ci-failures-flaky-r1"]').click());
    expect(reviewer.ciFailures.flaky).toBe(false);

    edit("slack-reviewer-ci-failures-jobs-r1", "9");
    expect(reviewer.ciFailures.maxJobs).toBe(5);
    edit("slack-reviewer-ci-failures-chars-r1", "6000");
    expect(reviewer.ciFailures.maxLogChars).toBe(6_000);

    // Without CI context there is nothing to explain.
    act(() => q('[data-testid="slack-reviewer-ci-r1"]').click());
    expect(host.textContent).not.toContain("Explain why CI failed");
  });
});
