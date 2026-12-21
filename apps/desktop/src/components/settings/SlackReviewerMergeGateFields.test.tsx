import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "@locus/shared";
import { SlackReviewerMergeGateFields } from "./SlackReviewerMergeGateFields";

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

describe("Posting → merge gate", () => {
  it("turns the gate on and saves its name and options", () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const render = () =>
      act(() =>
        root.render(
          <SlackReviewerMergeGateFields
            reviewer={reviewer}
            onPatch={(patch) => {
              reviewer = typeof patch === "function" ? patch(reviewer) : { ...reviewer, ...patch };
              render();
            }}
          />,
        ),
      );
    render();
    expect(host.textContent).toContain("Merge gate");
    expect(host.querySelector('[data-testid="slack-reviewer-merge-gate-context-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-merge-gate-r1"]').click());
    expect(reviewer.mergeGate.enabled).toBe(true);

    edit("slack-reviewer-merge-gate-context-r1", "  ci/locus  ");
    expect(reviewer.mergeGate.context).toBe("ci/locus");
    edit("slack-reviewer-merge-gate-context-r1", "");
    expect(reviewer.mergeGate.context).toBe("locus/review");

    act(() => q('[data-testid="slack-reviewer-merge-gate-fail-r1"]').click());
    expect(reviewer.mergeGate.failOnError).toBe(true);
    act(() => q('[data-testid="slack-reviewer-merge-gate-pending-r1"]').click());
    expect(reviewer.mergeGate.pendingWhileReviewing).toBe(false);

    expect(reviewer.codeScanning).toBe(false);
    act(() => q('[data-testid="slack-reviewer-code-scanning-r1"]').click());
    expect(reviewer.codeScanning).toBe(true);
  });
});
