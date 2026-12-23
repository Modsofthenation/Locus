import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer } from "@locus/shared";
import { SlackReviewerPersonaFields } from "./SlackReviewerPersonaFields";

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

function set(testId: string, value: string) {
  const el = q<HTMLInputElement | HTMLSelectElement>(`[data-testid="${testId}"]`);
  const select = el instanceof HTMLSelectElement;
  const prototype = select ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
  });
  act(() => {
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

describe("Reviewer → Persona", () => {
  it("saves the reviewer's persona and one per PR author", () => {
    let reviewer: SlackReviewer = parseSlackReviewer({ id: "r1", channelId: "C1" })!;
    const render = () =>
      act(() =>
        root.render(
          <SlackReviewerPersonaFields
            reviewer={reviewer}
            onPatch={(patch) => {
              reviewer = { ...reviewer, ...patch };
              render();
            }}
          />,
        ),
      );
    render();
    expect(q<HTMLSelectElement>('[data-testid="slack-reviewer-persona-r1"]').value).toBe("none");

    set("slack-reviewer-persona-r1", "grumpy-staff");
    expect(reviewer.persona).toBe("grumpy-staff");

    act(() => q('[data-testid="slack-reviewer-author-persona-add-r1"]').click());
    set("slack-reviewer-author-persona-0", "pirate");
    // No login yet: the row stays on screen, unsaved.
    expect(reviewer.authorPersonas).toEqual({});
    set("slack-reviewer-author-login-0", "@Alice");
    expect(reviewer.authorPersonas).toEqual({ alice: "pirate" });

    act(() => q('[aria-label="Remove PR author 1"]').click());
    expect(reviewer.authorPersonas).toEqual({});
  });
});
