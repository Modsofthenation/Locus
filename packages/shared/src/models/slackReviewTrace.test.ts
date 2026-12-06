import { describe, expect, it } from "vitest";
import {
  exportSlackReviewTrace,
  formatSlackReviewTraceMarkdown,
  slackReviewTraceFilename,
  appendSlackReviewTraceStep,
  finishSlackReviewTraceTool,
  isSlackReviewTraceId,
  SLACK_REVIEW_TRACE_LIMITS,
  slackReviewTraceArgs,
  summarizeSlackReviewTrace,
  type SlackReviewTrace,
} from "./slackReviewTrace.js";

const at = "2026-11-21T00:00:00.000Z";

function empty(): Pick<SlackReviewTrace, "steps" | "truncated"> {
  return { steps: [] };
}

describe("slack review trace", () => {
  it("joins streamed chunks of the same kind and splits on a change of kind", () => {
    const trace = empty();
    appendSlackReviewTraceStep(trace, { kind: "thinking", text: "a", at });
    appendSlackReviewTraceStep(trace, { kind: "thinking", text: "b", at });
    appendSlackReviewTraceStep(trace, { kind: "text", text: "c", at });
    appendSlackReviewTraceStep(trace, { kind: "thinking", text: "d", at });
    expect(trace.steps).toEqual([
      { kind: "thinking", text: "ab", at },
      { kind: "text", text: "c", at },
      { kind: "thinking", text: "d", at },
    ]);
    expect(trace.truncated).toBeUndefined();
  });

  it("clips long text, args and output and marks the trace truncated", () => {
    const trace = empty();
    const long = "x".repeat(SLACK_REVIEW_TRACE_LIMITS.maxText + 10);
    expect(appendSlackReviewTraceStep(trace, { kind: "text", text: long, at })).toBe(true);
    expect((trace.steps[0] as { text: string }).text).toHaveLength(
      SLACK_REVIEW_TRACE_LIMITS.maxText + 1,
    );
    // Further chunks onto a full step are dropped.
    appendSlackReviewTraceStep(trace, { kind: "text", text: "more", at });
    expect((trace.steps[0] as { text: string }).text.endsWith("more")).toBe(false);
    appendSlackReviewTraceStep(trace, {
      kind: "tool",
      id: "t",
      tool: "grep",
      args: "a".repeat(SLACK_REVIEW_TRACE_LIMITS.maxArgs + 5),
      at,
    });
    expect((trace.steps[1] as { args: string }).args).toHaveLength(
      SLACK_REVIEW_TRACE_LIMITS.maxArgs + 1,
    );
    expect(trace.truncated).toBe(true);
  });

  it("stops adding steps at the step cap", () => {
    const trace = empty();
    for (let i = 0; i < SLACK_REVIEW_TRACE_LIMITS.maxSteps + 3; i++) {
      appendSlackReviewTraceStep(trace, { kind: "note", text: `n${i}`, at });
    }
    expect(trace.steps).toHaveLength(SLACK_REVIEW_TRACE_LIMITS.maxSteps);
    expect(trace.truncated).toBe(true);
  });

  it("puts a tool's output on its call, or adds a step for a result with no call", () => {
    const trace = empty();
    appendSlackReviewTraceStep(trace, { kind: "tool", id: "t1", tool: "read_file", at });
    finishSlackReviewTraceTool(trace, { id: "t1", output: "body", at });
    finishSlackReviewTraceTool(trace, { id: "t9", tool: "grep", output: "hit", refused: true, at });
    expect(trace.steps).toEqual([
      { kind: "tool", id: "t1", tool: "read_file", output: "body", at },
      { kind: "tool", id: "t9", tool: "grep", output: "hit", refused: true, at },
    ]);
    expect(summarizeSlackReviewTrace(trace)).toEqual({ thinking: 0, tools: 2, refused: 1 });
  });

  it("formats args and accepts only UUID ids", () => {
    expect(slackReviewTraceArgs({})).toBeUndefined();
    expect(slackReviewTraceArgs({ path: "a.ts" })).toBe('{"path":"a.ts"}');
    expect(isSlackReviewTraceId("3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f")).toBe(true);
    expect(isSlackReviewTraceId("../state")).toBe(false);
  });
});

describe("trace export", () => {
  const trace: SlackReviewTrace = {
    id: "3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
    reviewerId: "r1",
    pr: "acme/api#7",
    kind: "review",
    model: "claude-opus-5-5",
    startedAt: "2026-11-21T10:00:00.000Z",
    finishedAt: "2026-11-21T10:01:30.000Z",
    steps: [
      { kind: "prompt", text: "Review this\n```ts\nx\n```", at },
      { kind: "thinking", text: "# not a heading", at },
      { kind: "tool", id: "t1", tool: "read_file", args: '{"path":"a.ts"}', output: "", at },
      { kind: "tool", id: "t2", tool: "run_shell", output: "no", refused: true, at },
      { kind: "tool", id: "t3", tool: "grep", args: "not json", at },
      { kind: "note", text: "Retrying", at },
      { kind: "text", text: '{"verdict":"comment"}', at },
    ],
    truncated: true,
  };

  it("names the file after the run", () => {
    expect(slackReviewTraceFilename(trace, "markdown")).toBe(
      "slack-review-acme-api-7-20261121-1000.md",
    );
    expect(slackReviewTraceFilename({ ...trace, kind: "answer", startedAt: "?" }, "json")).toBe(
      "slack-answer-acme-api-7.json",
    );
  });

  it("writes every step as fenced Markdown with a header", () => {
    const md = formatSlackReviewTraceMarkdown(trace);
    expect(md).toContain("# Review trace: acme/api#7");
    expect(md).toContain("- Model: claude-opus-5-5");
    expect(md).toContain("- Finished: 2026-11-21T10:01:30.000Z (90s)");
    expect(md).toContain("tool calls: 3 (1 refused)");
    expect(md).toContain("- Trimmed:");
    // A fence longer than the prompt's own, so its code block can't close ours.
    expect(md).toContain("## 1. Prompt");
    expect(md).toContain("````\nReview this\n```ts\nx\n```\n````");
    expect(md).toContain("```\n# not a heading\n```");
    expect(md).toContain('```json\n{\n  "path": "a.ts"\n}\n```');
    expect(md).toContain("Output:\n\n```\n(empty)\n```");
    expect(md).toContain("## 4. Tool: `run_shell` (refused)");
    expect(md).toContain("## 5. Tool: `grep` (running)");
    expect(md).toContain("```\nnot json\n```");
    expect(md).toContain("## 6. Note");
    expect(md).toContain("## 7. Reply");
    expect(
      formatSlackReviewTraceMarkdown({ ...trace, finishedAt: undefined, steps: [] }),
    ).toContain("still running when exported");
  });

  it("exports JSON as the trace itself", () => {
    const file = exportSlackReviewTrace(trace, "json");
    expect(file.mime).toBe("application/json");
    expect(JSON.parse(file.contents)).toEqual(trace);
    expect(exportSlackReviewTrace(trace, "markdown").filename.endsWith(".md")).toBe(true);
  });
});
