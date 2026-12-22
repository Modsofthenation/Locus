import { describe, expect, it } from "vitest";
import {
  slackReviewChatItems,
  slackReviewResultMarkdown,
  splitSlackReviewReply,
} from "./slackReviewChat.js";
import type { SlackReviewRun } from "./slackReviewRequests.js";
import type { SlackReviewTrace } from "./slackReviewTrace.js";

const at = "2026-12-22T10:00:00.000Z";
const run: SlackReviewRun = {
  reviewerId: "r1",
  pr: "acme/api#7",
  url: "https://github.com/acme/api/pull/7",
  outcome: "commented",
  comments: 1,
  summary: "The limiter runs too late.",
  findings: [
    {
      id: 1,
      path: "src/a.ts",
      startLine: 3,
      line: 5,
      severity: "major",
      category: "bug",
      body: "Move it up.",
      suggestion: "use(`a`)\n```\nx",
    },
  ],
  at,
};
const trace = (steps: SlackReviewTrace["steps"], patch: Partial<SlackReviewTrace> = {}) => ({
  id: "t",
  reviewerId: "r1",
  pr: "acme/api#7",
  kind: "review" as const,
  startedAt: at,
  steps,
  ...patch,
});

describe("slackReviewChatItems", () => {
  it("turns a review's trace into a request, agent messages and a readable result", () => {
    const items = slackReviewChatItems({
      id: "x",
      run,
      trace: trace([
        { kind: "note", text: "Cloned", at },
        { kind: "prompt", text: "the diff", at },
        { kind: "thinking", text: "Who calls it?", at },
        { kind: "text", text: "Checking callers.", at },
        { kind: "tool", id: "a", tool: "read_file", args: '{"path":"src/b.ts"}', output: "ok", at },
        {
          kind: "tool",
          id: "b",
          tool: "run_shell",
          args: '{"cmd":"l…',
          output: "no",
          refused: true,
          at,
        },
        { kind: "text", text: 'Done.\n```json\n{"verdict":"comment"}\n```', at },
        { kind: "note", text: "one", at },
        { kind: "note", text: "two", at },
      ]),
    });
    expect(items.map((item) => item.kind)).toEqual([
      "request",
      "notes",
      "agent",
      "agent",
      "notes",
      "result",
    ]);
    expect(items[0]).toMatchObject({ text: "Review acme/api#7", prompt: "the diff" });
    expect(items[2]).toMatchObject({
      thinking: "Who calls it?",
      text: "Checking callers.",
      tools: [
        { name: "read_file", arguments: { path: "src/b.ts" }, result: "ok" },
        // Arguments the trace cut mid-JSON are still shown.
        { name: "run_shell", arguments: { input: '{"cmd":"l…' }, error: "Refused: no" },
      ],
    });
    expect(items[3]).toMatchObject({ text: "Done.", raw: expect.stringContaining("verdict") });
    expect(items[4]).toMatchObject({ notes: ["one", "two"] });
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shows a question with who asked it, and its answer once", () => {
    const answered: SlackReviewRun = {
      ...run,
      outcome: "answered",
      question: "Why major?",
      asker: "bob",
      answer: "Because {x}.",
    };
    const text = trace([{ kind: "text", text: "Because {x}.", at }], { kind: "answer" });
    const items = slackReviewChatItems({ id: "x", run: answered, trace: text });
    expect(items.map((item) => item.kind)).toEqual(["request", "agent"]);
    expect(items[0]).toMatchObject({ who: "bob", text: "Why major?" });
    // With the trace gone the saved answer stands in for it.
    expect(slackReviewChatItems({ id: "x", run: answered }).at(-1)).toMatchObject({
      kind: "result",
      text: "Because {x}.",
    });
    expect(slackReviewChatItems({ id: "x", run: { ...answered, fromApp: true } })[0]).toMatchObject(
      { who: "You" },
    );
  });

  it("leaves a live tool call running and closes one a finished trace never answered", () => {
    const steps: SlackReviewTrace["steps"] = [{ kind: "tool", id: "a", tool: "grep", at }];
    const call = (live: boolean) => {
      const item = slackReviewChatItems({ id: "x", run, trace: trace(steps, { live }) })[1]!;
      return item.kind === "agent" ? item.tools[0]! : undefined;
    };
    expect(call(true)!.finishedAt).toBeUndefined();
    expect(call(false)).toMatchObject({ finishedAt: at, result: "(no output recorded)" });
  });

  it("explains runs that never reached the model", () => {
    const text = slackReviewResultMarkdown({
      ...run,
      outcome: "skipped",
      reason: "it is a draft",
      comments: undefined,
      findings: undefined,
      summary: undefined,
    });
    expect(text).toBe("**Skipped**\n\nit is a draft");
  });
});

it("lists findings with their lines and fences suggestions safely", () => {
  const text = slackReviewResultMarkdown(run);
  expect(text).toContain("**Commented** · 1 comment");
  expect(text).toContain("**#1 major** · bug · `src/a.ts:3-5`");
  expect(text).toContain("````\nuse(`a`)\n```\nx\n````");
});

it("keeps a reply without JSON whole", () => {
  expect(splitSlackReviewReply("Use {a} here")).toEqual({ text: "Use {a} here", raw: "" });
  expect(splitSlackReviewReply('{ "a": 1 }')).toEqual({ text: "", raw: '{ "a": 1 }' });
});
