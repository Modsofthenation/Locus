import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlackReviewConversation } from "@locus/shared";

const apiMock = vi.hoisted(() => ({
  slackReviewConversations: vi.fn(),
  slackReviewConversation: vi.fn(),
  slackReviewerTrace: vi.fn(),
  slackReviewAsk: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));

import { SlackReviewChats } from "./SlackReviewChats";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = "2026-12-22T10:00:00.000Z";
const head = {
  id: "c1",
  reviewerId: "r1",
  pr: "acme/api#7",
  url: "https://github.com/acme/api/pull/7",
  channelId: "C1",
  threadTs: "101.0",
  updatedAt: at,
  reviews: 1,
  answers: 0,
  outcome: "commented" as const,
};
const chat: SlackReviewConversation = {
  ...head,
  runs: [
    {
      reviewerId: "r1",
      pr: head.pr,
      url: head.url,
      outcome: "commented",
      summary: "Limiter runs too late. ![x](https://evil.test/a.png)",
      at,
      traceId: "t1",
    },
  ],
  active: [],
};
const trace = {
  id: "t1",
  reviewerId: "r1",
  pr: head.pr,
  kind: "review",
  startedAt: at,
  steps: [
    { kind: "prompt", text: "the whole diff", at },
    { kind: "text", text: "Checking callers.", at },
    { kind: "tool", id: "a", tool: "read_file", args: '{"path":"src/b.ts"}', output: "ok", at },
    { kind: "text", text: '{"verdict":"comment"}', at },
  ],
};

describe("SlackReviewChats", () => {
  let host: HTMLDivElement;
  let root: Root;
  const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
  const tick = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  function Host() {
    const [selected, setSelected] = useState<string | null>(null);
    return (
      <SlackReviewChats
        selected={selected}
        onSelect={setSelected}
        reviewers={[{ id: "r1", name: "API reviews" }]}
      />
    );
  }
  beforeEach(async () => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    for (const mock of Object.values(apiMock)) mock.mockReset();
    apiMock.slackReviewConversations.mockResolvedValue({ conversations: [head], total: 60 });
    apiMock.slackReviewConversation.mockResolvedValue(chat);
    apiMock.slackReviewerTrace.mockResolvedValue(trace);
    apiMock.slackReviewAsk.mockResolvedValue({ ok: true });
    await act(async () => root.render(<Host />));
    await tick();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });
  const open = async () => {
    await act(async () => all("review-chats-row")[0]!.click());
    await tick();
  };

  it("reads a review as a chat, with the raw prompt and JSON folded away", async () => {
    await open();
    const thread = all("review-chat-thread")[0]!;
    expect(thread.textContent).toContain("Review acme/api#7");
    expect(thread.textContent).toContain("Checking callers.");
    expect(thread.textContent).toContain("src/b.ts");
    expect(all("review-chat-result")[0]!.textContent).toContain("Limiter runs too late.");
    // PR text can steer the model: its images are links, never loaded.
    expect(thread.querySelector("img")).toBeNull();
    expect(thread.textContent).not.toContain("the whole diff");
    expect(thread.textContent).not.toContain('"verdict"');
    // A finished trace never changes, so polling the chat doesn't fetch it again.
    await tick(31_000);
    expect(apiMock.slackReviewConversation.mock.calls.length).toBeGreaterThan(1);
    expect(apiMock.slackReviewerTrace).toHaveBeenCalledTimes(1);
  });

  it("sends a question and shows a refusal without losing the text", async () => {
    await open();
    const input = all("review-chat-input")[0] as HTMLTextAreaElement;
    const type = (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("Why major?");
    apiMock.slackReviewAsk.mockRejectedValueOnce(new Error("Reviewer is off"));
    await act(async () => all("review-chat-send")[0]!.click());
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("Reviewer is off");
    expect(input.value).toBe("Why major?");
    await act(async () => all("review-chat-send")[0]!.click());
    expect(apiMock.slackReviewAsk).toHaveBeenLastCalledWith("c1", "Why major?");
    expect(input.value).toBe("");
  });

  it("follows a running review and says why a chat can't be answered", async () => {
    apiMock.slackReviewConversation.mockResolvedValue({
      ...chat,
      runs: [],
      active: [{ ...chat.runs[0], kind: "review", status: "running", since: at }],
      replyBlocked: "No Slack thread",
    });
    apiMock.slackReviewerTrace.mockResolvedValue({ ...trace, live: true });
    await open();
    expect(all("review-chat-thread")[0]!.textContent).toContain("Reviewing…");
    expect(all("review-chat-blocked")[0]!.textContent).toBe("No Slack thread");
    expect(all("review-chat-input")).toHaveLength(0);
    const before = apiMock.slackReviewerTrace.mock.calls.length;
    await tick(4_100);
    expect(apiMock.slackReviewerTrace.mock.calls.length).toBe(before + 2);
  });

  it("asks for more conversations", async () => {
    await act(async () => all("review-chats-more")[0]!.click());
    await tick();
    expect(apiMock.slackReviewConversations).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 100 }),
    );
  });
});
