import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlackReviewer, type SlackReviewer, type SlackRuleSuggestion } from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackReviewerRules: vi.fn(),
  slackReviewerRulesRun: vi.fn(),
  slackReviewerRuleAdd: vi.fn(),
  slackReviewerRuleDismiss: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import { SlackReviewerRuleSuggestions } from "./SlackReviewerRuleSuggestions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const suggestion: SlackRuleSuggestion = {
  id: "r1",
  key: "k",
  repo: "github.com/acme/api",
  kind: "semgrep",
  title: "Fetch needs a timeout",
  rule: "Give every fetch a timeout.",
  path: ".semgrep/locus-fetch-needs-a-timeout.yml",
  content: 'rules:\n  - id: "locus-fetch"\n',
  prs: 3,
  examples: [{ pr: "acme/api#1", path: "src/a.ts", body: "No timeout.", how: "fixed" }],
  members: ["m"],
  at: "2026-12-08T00:00:00Z",
  status: "pending",
};

function reviewer(over: Record<string, unknown> = {}): SlackReviewer {
  return parseSlackReviewer({ id: "r", channelId: "C1", ...over })!;
}

async function render(row: SlackReviewer, onPatch = vi.fn(), onPersist = vi.fn(async () => true)) {
  await act(async () => {
    root.render(
      <SlackReviewerRuleSuggestions reviewer={row} onPatch={onPatch} onPersist={onPersist} />,
    );
  });
  return { onPatch, onPersist };
}

const q = (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe("SlackReviewerRuleSuggestions", () => {
  it("is off by default and turns on through the toggle", async () => {
    const { onPatch } = await render(reviewer());
    expect(apiMock.slackReviewerRules).not.toHaveBeenCalled();
    expect(q("slack-reviewer-rules-r-list")).toBeNull();
    act(() => {
      q("slack-reviewer-rules-r-enabled")!.click();
    });
    expect(onPatch).toHaveBeenCalledWith({
      ruleSuggestions: expect.objectContaining({ enabled: true, minOccurrences: 3 }),
    });
  });

  it("lists suggestions and adds one after saving the reviewer", async () => {
    apiMock.slackReviewerRules.mockResolvedValue({
      enabled: true,
      evidence: 4,
      lastRun: "2026-12-08T10:00:00Z",
      suggestions: [suggestion],
    });
    apiMock.slackReviewerRuleAdd.mockResolvedValue({
      ...suggestion,
      status: "added",
      pull: { url: "https://x/pull/9", number: 9, branch: "b" },
    });
    const { onPersist } = await render(reviewer({ ruleSuggestions: { enabled: true } }));
    expect(host.textContent).toContain("4 confirmed findings kept");
    expect(q("slack-reviewer-rules-r-row-r1")!.textContent).toContain("Fetch needs a timeout");
    expect(q("slack-reviewer-rules-r-row-r1")!.textContent).toContain("locus-fetch");
    await act(async () => {
      q("slack-reviewer-rules-r-add-r1")!.click();
    });
    expect(onPersist).toHaveBeenCalled();
    expect(apiMock.slackReviewerRuleAdd).toHaveBeenCalledWith("r", "r1");
    expect(q("slack-reviewer-rules-r-note")!.textContent).toBe("Opened PR #9.");
  });

  it("keeps at least one kind of rule", async () => {
    apiMock.slackReviewerRules.mockResolvedValue({ enabled: true, evidence: 0, suggestions: [] });
    const { onPatch } = await render(
      reviewer({ ruleSuggestions: { enabled: true, kinds: ["semgrep"] } }),
    );
    act(() => {
      q("slack-reviewer-rules-r-kind-semgrep")!.click();
    });
    expect(onPatch).not.toHaveBeenCalled();
    act(() => {
      q("slack-reviewer-rules-r-kind-review-md")!.click();
    });
    expect(onPatch).toHaveBeenCalledWith({
      ruleSuggestions: expect.objectContaining({ kinds: ["review-md", "semgrep"] }),
    });
  });
});
