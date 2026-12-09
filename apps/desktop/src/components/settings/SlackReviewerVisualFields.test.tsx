import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "@locus/shared";
import { SlackReviewerVisualFields } from "./SlackReviewerVisualFields";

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

describe("Execution → visual check", () => {
  it("turns it on and saves the preview, routes and widths, cleaned", () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const render = (cli = false) =>
      act(() =>
        root.render(
          <SlackReviewerVisualFields
            reviewer={reviewer}
            cli={cli}
            onPatch={(patch) => {
              reviewer = typeof patch === "function" ? patch(reviewer) : { ...reviewer, ...patch };
              render(cli);
            }}
          />,
        ),
      );
    render();
    expect(host.textContent).toContain("Visual check");
    expect(host.querySelector('[data-testid="slack-reviewer-visual-preview-r1"]')).toBeNull();

    act(() => q('[data-testid="slack-reviewer-visual-r1"]').click());
    expect(reviewer.visualCheck.enabled).toBe(true);

    edit("slack-reviewer-visual-preview-r1", "https://pr-{number}.acme.dev");
    expect(reviewer.visualCheck.previewUrl).toBe("https://pr-{number}.acme.dev");
    edit("slack-reviewer-visual-base-r1", "file:///etc");
    expect(reviewer.visualCheck.baseUrl).toBe("");
    edit("slack-reviewer-visual-routes-r1", "src/pages/** = /settings, /billing\nnonsense");
    expect(reviewer.visualCheck.routes).toEqual({ "src/pages/**": ["/settings", "/billing"] });
    edit("slack-reviewer-visual-widths-r1", "1440, 100");
    expect(reviewer.visualCheck.widths).toEqual([1440, 320]);
    edit("slack-reviewer-visual-max-routes-r1", "40");
    expect(reviewer.visualCheck.maxRoutes).toBe(8);

    render(true);
    expect(host.textContent).toContain("can't be sent images");
  });
});
