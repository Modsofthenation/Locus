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

describe("Review context → docs drift", () => {
  it("turns the check on and saves globs, limits and linked repos", () => {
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
    expect(host.textContent).toContain("Flag docs that still mention removed or renamed names");
    expect(reviewer.docsDrift.enabled).toBe(false);
    expect(host.querySelector('[data-testid="slack-reviewer-docs-drift-paths-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-docs-drift-r1"]').click());
    expect(reviewer.docsDrift.enabled).toBe(true);

    edit("slack-reviewer-docs-drift-paths-r1", "handbook/**\n*.adoc");
    expect(reviewer.docsDrift.paths).toEqual(["handbook/**", "*.adoc"]);
    edit("slack-reviewer-docs-drift-max-mentions-r1", "500");
    expect(reviewer.docsDrift.maxMentions).toBe(100);
    expect(reviewer.docsDrift.severity).toBe("minor");

    act(() => q('[data-testid="slack-reviewer-docs-drift-linked-r1"]').click());
    expect(reviewer.docsDrift.linkedRepos).toBe(true);
  });
});
