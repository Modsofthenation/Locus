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

describe("Review context → cross-repo impact", () => {
  it("turns the search on and saves repos and limits, clamped", () => {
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
    expect(host.textContent).toContain("Check other linked repos for uses of changed APIs");
    expect(host.querySelector('[data-testid="slack-reviewer-cross-repo-repos-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-cross-repo-r1"]').click());
    expect(reviewer.crossRepoImpact.enabled).toBe(true);

    edit("slack-reviewer-cross-repo-repos-r1", "Acme/Web\nacme/*-worker");
    expect(reviewer.crossRepoImpact.repos).toEqual(["acme/web", "acme/*-worker"]);
    edit("slack-reviewer-cross-repo-max-repos-r1", "50");
    expect(reviewer.crossRepoImpact.maxRepos).toBe(20);
    edit("slack-reviewer-cross-repo-max-hits-r1", "12");
    expect(reviewer.crossRepoImpact.maxHits).toBe(12);
    expect(reviewer.crossRepoImpact.maxContracts).toBe(15);
  });
});
