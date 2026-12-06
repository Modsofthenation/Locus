import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SlackReviewAnalyzers } from "@locus/shared";
import { SlackReviewerAnalyzersField } from "./SlackReviewerAnalyzers";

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

describe("SlackReviewerAnalyzersField", () => {
  it("saves absolute paths and registry ids, and flags relative ones", () => {
    const saved: SlackReviewAnalyzers[] = [];
    act(() =>
      root.render(
        <SlackReviewerAnalyzersField
          reviewerId="r1"
          value={{}}
          onCommit={(value) => saved.push(value)}
        />,
      ),
    );
    edit("slack-reviewer-semgrep-r1", "/etc/rules.yml\np/default\n.semgrep.yml");
    expect(saved.at(-1)).toEqual({ semgrep: { configs: ["/etc/rules.yml", "p/default"] } });
    expect(host.textContent).toContain("Not saved: .semgrep.yml");

    edit("slack-reviewer-ast-grep-r1", "/opt/sg");
    expect(saved.at(-1)).toEqual({
      semgrep: { configs: ["/etc/rules.yml", "p/default"] },
      astGrep: { rulesDir: "/opt/sg" },
    });
  });
});
