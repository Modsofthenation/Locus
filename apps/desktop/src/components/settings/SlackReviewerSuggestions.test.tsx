import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSlackReviewer, type SlackReviewer, type SlackReviewerStats } from "@locus/shared";
import { SlackReviewerSuggestions } from "./SlackReviewerSuggestions";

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

const stats = {
  reviews: 12,
  days: 30,
  signals: { ciFailing: 5, uiFiles: 4 },
} as unknown as SlackReviewerStats;

function mount() {
  const seen: { reviewer?: SlackReviewer } = {};
  function Harness() {
    const [reviewer, setReviewer] = useState(parseSlackReviewer({ id: "r1", channelId: "C1" })!);
    seen.reviewer = reviewer;
    return (
      <SlackReviewerSuggestions
        reviewer={reviewer}
        stats={stats}
        testId="t"
        onPatch={(patch) =>
          setReviewer((row) => (typeof patch === "function" ? patch(row) : { ...row, ...patch }))
        }
      />
    );
  }
  act(() => root.render(<Harness />));
  return seen;
}

function click(testId: string) {
  const button = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  expect(button).not.toBeNull();
  act(() => button!.click());
}

describe("SlackReviewerSuggestions", () => {
  it("turns a suggested feature on and hides another", () => {
    const seen = mount();
    expect(host.textContent).toContain("Explain why CI failed.");
    expect(host.textContent).toContain("Visual check.");
    click("t-tip-on-ciFailing");
    expect(seen.reviewer!.ciFailures.enabled).toBe(true);
    expect(seen.reviewer!.ciContext).toBe(true);
    expect(host.querySelector('[data-testid="t-tip-ciFailing"]')).toBeNull();
    click("t-tip-hide-uiFiles");
    expect(seen.reviewer!.hiddenTips).toEqual(["uiFiles"]);
    expect(seen.reviewer!.visualCheck.enabled).toBe(false);
    expect(host.querySelector('[data-testid="t-suggestions"]')).toBeNull();
  });
});
