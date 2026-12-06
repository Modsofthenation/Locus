import {
  CODING_FAILED_VERIFY_NEEDS_HUMAN,
  clipFact,
  execArgCommands,
  isCodingVerifyCall,
  parseFailingTestIds,
  type AgentSession,
  type ToolCall,
} from "@locus/shared";

/** The failed tests/typecheck run behind a "Tests/typecheck failed … Needs a human." gate. */
export type VerifyFailure = {
  /** The command the agent ran (`npm test`), when the tool call names one. */
  command?: string;
  /** Test ids parsed from that run's output (vitest, jest, pytest, go, cargo). */
  tests: string[];
  callId: string;
};

const MAX_TESTS = 5;

/**
 * Names what failed when the server gated a coding turn on red tests. Reads the same tool calls
 * the gate did (the last verify call after the latest user message), so it only reports a
 * command or test name the session really has; undefined for any other `needsHuman` reason.
 */
export function verifyFailure(session: AgentSession | undefined): VerifyFailure | undefined {
  if (session?.needsHuman?.trim() !== CODING_FAILED_VERIFY_NEEDS_HUMAN) return undefined;
  let lastUser = -1;
  for (let index = session.messages.length - 1; index >= 0; index--) {
    if (session.messages[index]!.role === "user") {
      lastUser = index;
      break;
    }
  }
  let last: ToolCall | undefined;
  for (const message of session.messages.slice(lastUser + 1)) {
    for (const call of message.toolCalls ?? []) {
      if (isCodingVerifyCall(call.name, call.arguments)) last = call;
    }
  }
  if (!last?.error?.trim()) return undefined;
  const command = execArgCommands(last.arguments)[0]?.trim();
  const output = [last.error, last.result].filter(Boolean).join("\n");
  return {
    command: command ? clipFact(command, 160) : undefined,
    tests: parseFailingTestIds(output, MAX_TESTS),
    callId: last.id,
  };
}

/** One line naming the failure: the tests when known, else the command. */
export function verifyFailureLabel(failure: VerifyFailure): string | undefined {
  if (failure.tests.length) return failure.tests.join(", ");
  return failure.command ? `\`${failure.command}\`` : undefined;
}

/** Follow-up sent by "Retry with fix". */
export function verifyRetryPrompt(failure: VerifyFailure): string {
  const what = failure.tests.length
    ? `The tests still fail: ${failure.tests.join(", ")}.`
    : failure.command
      ? `\`${failure.command}\` still fails.`
      : "The tests still fail.";
  const rerun = failure.command ? `rerun \`${failure.command}\`` : "rerun them";
  return `${what} Please fix and ${rerun}.`;
}
