import { describe, expect, it } from "vitest";
import { CODING_FAILED_VERIFY_NEEDS_HUMAN, type AgentSession } from "@locus/shared";
import { verifyFailure, verifyFailureLabel, verifyRetryPrompt } from "./verifyFailure";

function session(over: Partial<AgentSession>): AgentSession {
  return {
    id: "s",
    title: "t",
    status: "idle",
    needsHuman: CODING_FAILED_VERIFY_NEEDS_HUMAN,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  } as AgentSession;
}

const user = { id: "u", role: "user", content: "fix it", createdAt: "2026-01-01T00:00:00.000Z" };

function turn(calls: Array<Record<string, unknown>>) {
  return {
    id: "a",
    role: "assistant",
    content: "",
    createdAt: "2026-01-01T00:00:01.000Z",
    toolCalls: calls.map((call, index) => ({
      id: `c${index}`,
      startedAt: "2026-01-01T00:00:01.000Z",
      ...call,
    })),
  };
}

describe("verifyFailure", () => {
  it("names the failing tests and command from the last verify run this turn", () => {
    const failure = verifyFailure(
      session({
        messages: [
          user,
          turn([
            {
              name: "exec",
              arguments: { command: "npm test" },
              error: "--- FAIL: TestOld (0.00s)",
            },
            { name: "apply_patch", arguments: {} },
            {
              name: "exec",
              arguments: { command: "go test ./..." },
              error: "--- FAIL: TestSum (0.00s)\nFAIL",
            },
          ]),
        ],
      } as Partial<AgentSession>),
    );
    expect(failure).toEqual({ command: "go test ./...", tests: ["TestSum"], callId: "c2" });
    expect(verifyFailureLabel(failure!)).toBe("TestSum");
    expect(verifyRetryPrompt(failure!)).toBe(
      "The tests still fail: TestSum. Please fix and rerun `go test ./...`.",
    );
  });

  it("falls back to the command when no test name parses", () => {
    const failure = verifyFailure(
      session({
        messages: [
          user,
          turn([{ name: "exec", arguments: { command: "npx tsc" }, error: "exit 2" }]),
        ],
      } as Partial<AgentSession>),
    );
    expect(failure?.tests).toEqual([]);
    expect(verifyFailureLabel(failure!)).toBe("`npx tsc`");
    expect(verifyRetryPrompt(failure!)).toBe(
      "`npx tsc` still fails. Please fix and rerun `npx tsc`.",
    );
  });

  it("ignores other needs-you reasons and earlier turns", () => {
    const red = turn([{ name: "exec", arguments: { command: "npm test" }, error: "boom" }]);
    expect(
      verifyFailure(
        session({ needsHuman: "Approve git_push", messages: [user, red] } as Partial<AgentSession>),
      ),
    ).toBeUndefined();
    expect(
      verifyFailure(session({ messages: [red, user] } as Partial<AgentSession>)),
    ).toBeUndefined();
  });
});
