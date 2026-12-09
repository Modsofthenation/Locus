import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "@locus/shared";
import { SlackReviewerOutcomeFields } from "./SlackReviewerOutcomeFields";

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

describe("In the thread → outcome watch", () => {
  it("turns the watch on and saves days, clamped, and the sources", () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const render = () =>
      act(() =>
        root.render(
          <SlackReviewerOutcomeFields
            reviewer={reviewer}
            onPatch={(patch) => {
              reviewer = typeof patch === "function" ? patch(reviewer) : { ...reviewer, ...patch };
              render();
            }}
          />,
        ),
      );
    render();
    expect(host.textContent).toContain("Watch what happens after merge");
    expect(host.querySelector('[data-testid="slack-reviewer-outcome-days-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-outcome-watch-r1"]').click());
    expect(reviewer.outcomeWatch.enabled).toBe(true);
    edit("slack-reviewer-outcome-days-r1", "90");
    expect(reviewer.outcomeWatch.days).toBe(60);
    act(() => q('[data-testid="slack-reviewer-outcome-sentry-r1"]').click());
    expect(reviewer.outcomeWatch.sentry).toBe(false);
    expect(host.textContent).toContain('Add misses to the "Escaped bugs" benchmark');
  });
});
