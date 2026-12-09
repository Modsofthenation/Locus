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

function mount(initial: Record<string, unknown>) {
  let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1", ...initial })!;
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
  return () => reviewer;
}

describe("Review context → feature flags", () => {
  it("is on by default with diff-only settings, and saves helpers", () => {
    const get = mount({});
    expect(host.textContent).toContain("Feature flags");
    expect(get().flagContext.enabled).toBe(true);
    // No rollout source: no environment or project fields.
    expect(host.querySelector('[data-testid="slack-reviewer-flags-env-r1"]')).toBeNull();
    edit("slack-reviewer-flags-helpers-r1", "features.isOn, bad name, useRollout");
    expect(get().flagContext.helpers).toEqual(["features.isOn", "useRollout"]);
    act(() => q('[data-testid="slack-reviewer-flags-unflagged-r1"]').click());
    expect(get().flagContext.warnUnflagged).toBe(false);
    act(() => q('[data-testid="slack-reviewer-flags-r1"]').click());
    expect(get().flagContext.enabled).toBe(false);
    expect(host.querySelector('[data-testid="slack-reviewer-flags-helpers-r1"]')).toBeNull();
  });

  it("shows environment and project with a rollout source", () => {
    const get = mount({ flagContext: { provider: "launchdarkly" } });
    expect(host.textContent).toContain("Uses the LaunchDarkly account");
    edit("slack-reviewer-flags-env-r1", "prod");
    edit("slack-reviewer-flags-project-r1", "web-app");
    expect(get().flagContext).toMatchObject({
      provider: "launchdarkly",
      environment: "prod",
      project: "web-app",
    });
  });
});
