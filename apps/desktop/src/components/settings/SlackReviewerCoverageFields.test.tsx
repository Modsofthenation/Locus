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

describe("Review context → coverage of changed lines", () => {
  it("turns coverage on and saves the artifact, path, target and findings, clamped", () => {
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
    expect(host.textContent).toContain("Coverage of changed lines");
    expect(host.querySelector('[data-testid="slack-reviewer-coverage-artifact-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-coverage-r1"]').click());
    expect(reviewer.coverage.enabled).toBe(true);
    edit("slack-reviewer-coverage-artifact-r1", " unit-coverage ");
    expect(reviewer.coverage.artifact).toBe("unit-coverage");
    edit("slack-reviewer-coverage-path-r1", "./coverage/lcov.info");
    expect(reviewer.coverage.path).toBe("coverage/lcov.info");
    edit("slack-reviewer-coverage-target-r1", "120");
    expect(reviewer.coverage.minPercent).toBe(100);

    expect(host.querySelector('[data-testid="slack-reviewer-coverage-min-lines-r1"]')).toBeNull();
    act(() => q('[data-testid="slack-reviewer-coverage-findings-r1"]').click());
    expect(reviewer.coverage.findings).toBe(true);
    edit("slack-reviewer-coverage-min-lines-r1", "8");
    expect(reviewer.coverage.minLines).toBe(8);
    edit("slack-reviewer-coverage-max-findings-r1", "0");
    expect(reviewer.coverage.maxFindings).toBe(1);
  });
});
