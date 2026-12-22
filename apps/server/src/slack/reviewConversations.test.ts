import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SlackReviewActive, SlackReviewRun } from "@locus/shared";
import { reviewConversationId, ReviewConversationStore } from "./reviewConversations.js";

const run = (n: number, patch: Partial<SlackReviewRun> = {}): SlackReviewRun => ({
  reviewerId: "r1",
  pr: `acme/api#${n}`,
  url: `https://github.com/acme/api/pull/${n}`,
  outcome: "commented",
  channelId: "C1",
  threadTs: `${n}.0`,
  at: `2026-12-22T10:00:${String(n).padStart(2, "0")}.000Z`,
  ...patch,
});

describe("ReviewConversationStore", () => {
  let dir: string;
  let store: ReviewConversationStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "locus-chats-"));
    store = new ReviewConversationStore(dir);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("groups a thread's reviews and answers, newest conversation first, across restarts", () => {
    store.add(run(1));
    store.add(run(2, { summary: "Looks risky" }));
    store.add(run(1, { outcome: "answered", question: "Why?", answer: "Because" }));
    store.close();
    store = new ReviewConversationStore(dir);
    const list = store.list([], { limit: 10 });
    expect(list.total).toBe(2);
    expect(list.conversations).toMatchObject([
      { pr: "acme/api#1", reviews: 1, answers: 1, preview: "Because" },
      { pr: "acme/api#2", reviews: 1, answers: 0, preview: "Looks risky" },
    ]);
    const chat = store.get(list.conversations[0]!.id, [])!;
    expect(chat.runs.map((row) => row.outcome)).toEqual(["commented", "answered"]);
    expect(store.get("nope", [])).toBeUndefined();
    expect(store.list([], { limit: 1 })).toMatchObject({ total: 2, conversations: [{}] });
    expect(store.list([], { limit: 9, query: "API#2" }).total).toBe(1);
    expect(store.list([], { limit: 9, reviewerId: "r2" }).total).toBe(0);
  });

  it("keeps separate threads, reviewers and unthreaded runs apart", () => {
    const ids = [
      run(1),
      run(1, { threadTs: "9.0" }),
      run(1, { reviewerId: "r2" }),
      run(1, { channelId: undefined, threadTs: undefined }),
    ].map(reviewConversationId);
    expect(new Set(ids).size).toBe(4);
    expect(reviewConversationId(run(1, { url: "https://github.com/Acme/API/pull/1/files" }))).toBe(
      ids[0],
    );
  });

  it("puts running conversations first, with or without earlier runs", () => {
    store.add(run(1));
    store.add(run(2));
    const active = (n: number): SlackReviewActive => {
      const { reviewerId, pr, url, channelId, threadTs } = run(n);
      const row = { reviewerId, pr, url, channelId, threadTs };
      return {
        ...row,
        kind: "review",
        status: "running",
        since: "2026-12-22T11:00:00.000Z",
        conversationId: reviewConversationId(row),
      };
    };
    const replay = { ...active(4), conversationId: undefined, replay: true };
    const list = store.list([active(1), active(3), replay], { limit: 10 });
    expect(list.conversations.map((row) => [row.pr, row.live, row.reviews])).toEqual([
      ["acme/api#3", "running", 0],
      ["acme/api#1", "running", 1],
      ["acme/api#2", undefined, 1],
    ]);
  });

  it("seeds once from the runs already kept, and drops the oldest past the cap", () => {
    store.close();
    store = new ReviewConversationStore(dir, 3);
    store.seed([run(2), run(1)]);
    store.seed([run(9)]);
    expect(store.list([], { limit: 9 }).conversations.map((row) => row.pr)).toEqual([
      "acme/api#2",
      "acme/api#1",
    ]);
    store.add(run(3));
    store.add(run(4));
    expect(store.list([], { limit: 9 }).conversations.map((row) => row.pr)).toEqual([
      "acme/api#4",
      "acme/api#3",
      "acme/api#2",
    ]);
  });

  it("falls back to memory when its file can't be read", () => {
    writeFileSync(join(dir, "history.sqlite"), "not a database, just some text".repeat(50));
    store.add(run(1));
    expect(store.list([], { limit: 9 }).total).toBe(1);
  });
});
