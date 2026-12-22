import { reviewEvidence, suggestedChecks } from "./chatEvidence";
import { describe, it, expect } from "vitest";
import type { AgentSession, ChatMessage, ToolCall } from "@locus/shared";
import {
  activityStages,
  possibleConflict,
  repeatedOperation,
  activityDigest,
  chapters,
  contextHints,
  repeatedFailures,
  taskBrief,
} from "./chatReview";
import { commandCheck } from "./chatChecks";
import { latestTurnOutcome, turnTestsLabel } from "./turnOutcome";
import { followups, handover } from "./conversation";
import { retryDelay } from "./turnError";
const at = "2026-10-01T12:00:00Z";
function run(id: string, command = "npm test", exit = 0): ToolCall {
  return {
    id,
    arguments: { command },
    name: "exec",
    startedAt: at,
    finishedAt: at,
    result: "output (exit " + exit + ")",
  };
}
const failed = run("a", "npm test", 1),
  passed = run("b");
const messages: ChatMessage[] = [
  { id: "goal", role: "user", content: "Fix receipts", createdAt: at },
  {
    id: "work",
    role: "assistant",
    content: "",
    createdAt: at,
    toolCalls: [failed, run("c", "npm run lint")],
  },
  { id: "steer", role: "user", content: "Always check totals", createdAt: at, steer: true },
  { id: "hidden", role: "user", content: "never disclose", createdAt: at, hidden: true },
  {
    id: "done",
    role: "assistant",
    content: "Fixed in abcdef1",
    createdAt: at,
    toolCalls: [passed],
  },
];
const session = {
  id: "s",
  title: "Fix",
  messages,
  status: "idle",
  gitBranch: "main",
} as AgentSession;
describe("chat review", () => {
  it("keeps pre-steer work and uses the last check for badges, suggestions and handover", () => {
    const outcome = latestTurnOutcome(session)!;
    expect(outcome.commands).toBe(3);
    expect(outcome.checks).toHaveLength(2);
    expect(turnTestsLabel(outcome.tests)?.ok).toBe(true);
    expect(followups(outcome).flat()).not.toContain("Investigate failure");
    expect(handover(session, outcome)).not.toContain("Failed · npm test");
    expect(chapters([...messages, { ...messages[0]!, id: "next" }])[0]?.outcome?.commands).toBe(3);
  });
  it("deduplicates mirrored calls and skips hidden content", () => {
    const digest = activityDigest([
      ...messages,
      { ...messages[4]!, role: "tool" },
      { ...messages[3]!, role: "assistant", toolCalls: [run("hidden")] },
    ]);
    expect(digest.calls).toBe(3);
    expect(digest.reply?.id).toBe("done");
    expect(digest.checks.every((c) => c.passed)).toBe(true);
  });
  it("distinguishes verification categories and unresolved approvals", () => {
    expect(commandCheck(run("a", "npm run build"))?.category).toBe("Build");
    expect(commandCheck(run("b", "npx playwright test"))?.category).toBe("Browser");
    expect(commandCheck(run("c", "tsc --noEmit"))?.category).toBe("Types");
    expect(commandCheck({ ...passed, approval: "denied" })).toBeUndefined();
    expect(commandCheck({ ...passed, finishedAt: undefined, result: undefined })).toBeUndefined();
  });
  it("stops warning after recovery", () => {
    expect(repeatedFailures([failed, failed])).toEqual([["npm test", 2]]);
    expect(repeatedFailures([failed, failed, passed])).toEqual([]);
  });
  it("uses visible transcript references and excludes hidden instructions", () => {
    expect(contextHints(session, "@commit:abc", [])).toEqual(["Commit abcdef1"]);
    expect(contextHints(session, "@message:never", [])).toEqual([]);
    expect(contextHints(session, "@branch", [])).toEqual(["Branch main"]);
    expect(contextHints(session, "check receipts", ["receipts.ts"])).toEqual(["@receipts.ts"]);
    expect(taskBrief(session)).toContain("Always check totals");
    expect(taskBrief(session)).not.toContain("never disclose");
  });
  it("reads explicit reset delays", () => {
    expect(retryDelay("Retry-After: 30")).toBe(30);
    expect(retryDelay("Please try again in 1.5 minutes.")).toBe(90);
    expect(retryDelay("retry in 250ms")).toBe(1);
    expect(retryDelay("Error 429")).toBe(0);
  });
});

describe("activity and context", () => {
  const write: ToolCall = {
    ...run("edit"),
    name: "file_write",
    arguments: { path: "src/cart.ts", content: "ok" },
    result: "ok",
  };
  const read = { ...write, name: "file_read", arguments: { path: "src/cart.ts" } };
  const withCalls = (...toolCalls: ToolCall[]) => ({
    ...session,
    messages: [messages[0]!, { ...messages[4]!, toolCalls }],
  });
  it("invalidates earlier passes across review surfaces until a new run", () => {
    const task = withCalls(passed, write);
    const result = latestTurnOutcome(task)!;
    expect(result.checks?.[0]?.outdated).toBe(true);
    expect(turnTestsLabel(result.tests)?.text).toContain("rerunning");
    expect(handover(task, result)).toContain("Outdated · npm test");
    expect(followups(result)[0]?.[0]).toBe("Recheck edits");
    expect(activityDigest(task.messages).checks[0]?.outdated).toBe(true);
    const fresh = latestTurnOutcome(withCalls(passed, write, run("new")))!;
    expect(fresh.checks).toHaveLength(1);
    expect(turnTestsLabel(fresh.tests)?.ok).toBe(true);
  });
  it("treats overlapping edits conservatively, ignoring denied writes and keeping failures", () => {
    const overlap = { ...write, finishedAt: "2026-10-01T12:00:01Z" };
    expect(activityDigest(withCalls(overlap, passed).messages).checks[0]?.outdated).toBe(true);
    expect(
      activityDigest(withCalls(passed, { ...write, approval: "denied" }).messages).checks[0]
        ?.outdated,
    ).toBeUndefined();
    expect(activityDigest(withCalls(failed, write).messages).checks[0]?.passed).toBe(false);
  });
  it("suggests explicit references to visible events only", () => {
    const task = withCalls(write, failed);
    expect(contextHints(task, "the file you just edited", [])).toContain("@src/cart.ts");
    expect(contextHints(task, "that failing test", [])).toContain("> Failed command: npm test");
    expect(contextHints(withCalls(failed, passed), "that failing test", [])).toEqual([]);
  });
  it("groups neighbouring stages and only flags repeated matching operations", () => {
    expect(activityStages([read, read, write, passed]).map((s) => s.count)).toEqual([2, 1, 1]);
    expect(repeatedOperation([read, read, read])).toContain("src/cart.ts");
    expect(repeatedOperation([read, write, read])).toBeUndefined();
    expect(
      repeatedOperation([
        write,
        { ...write, arguments: { ...write.arguments, content: "different" } },
        write,
      ]),
    ).toContain("Restored earlier content");
  });
  it("only flags opposing directives with identical objects", () => {
    expect(possibleConflict("Never add dependencies.", "Always add dependencies")).toBe(
      "add dependencies",
    );
    expect(possibleConflict("Always add dependencies.", "Always add dependencies")).toBeUndefined();
    expect(possibleConflict("Never use npm", "Always use pnpm")).toBeUndefined();
  });
});

it("limits reviewer evidence to visible messages through the selected answer", () => {
  const result = reviewEvidence(
    [...messages, { id: "later", role: "assistant", content: "future secret", createdAt: at }],
    "done",
  );
  expect(result[0]?.text).toContain("Always check totals");
  expect(result.find((r) => r.label === "Check results")?.text).toContain("npm test");
  expect(JSON.stringify(result)).not.toMatch(/future secret|never disclose/);
  expect(reviewEvidence(messages, "missing")).toEqual([]);
});
it("scopes verification suggestions to file types and explicit requests", () => {
  expect(suggestedChecks(["README.md"])).toEqual([]);
  expect(suggestedChecks(["README.md"], "run the build")).toEqual(["Build"]);
  expect(suggestedChecks(["widget.tsx"])).toEqual(["Tests", "Types", "Lint", "Browser"]);
  expect(suggestedChecks(["server.ts"])).not.toContain("Browser");
});

it("flags unsupported test claims even without file edits", () => {
  const outcome = latestTurnOutcome({
    messages: [
      messages[0]!,
      { id: "result", role: "assistant", content: "Tests passed.", createdAt: at },
    ],
    status: "idle",
  });
  expect(outcome?.claimsTests).toBe(true);
  expect(outcome?.checks).toEqual([]);
});
