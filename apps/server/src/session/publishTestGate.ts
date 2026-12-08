/**
 * The test gate before a push or pull request: cached runs, the run-now / defer / skip prompt, and deferred runs.
 */
import { randomUUID } from "node:crypto";
import type { AgentSession, LocusConfig, ToolCall } from "@locus/shared";
import {
  formatVerifyGateFailure,
  workspaceGitState,
  type WorkspaceScriptResult,
} from "../core/hooks.js";
import { loadWorkspaceVerifyPlan, runWorkspaceVerify } from "../core/verify.js";
import { testGateHistoryKey } from "../core/testGateHistory.js";
import {
  parseTestGateAnswer,
  shouldPromptTestGate,
  testGatePromptMs,
  testGateSkipRequest,
  testGateSlowMs,
  formatTestGateDuration,
  TEST_GATE_CHOICE_LABELS,
  TEST_GATE_PROMPT_TOOL,
  type TestGateChoice,
  type RepoCheckout,
} from "@locus/shared";
import { now, TEST_GATE_TIMEOUT_ANSWER, type SessionInternals } from "./sessionInternals.js";

export function testGateHistoryKeyFor(
  svc: SessionInternals,
  session: AgentSession,
  root: string,
  checkout?: RepoCheckout,
): string {
  return testGateHistoryKey(checkout?.url ?? session.repo?.url, checkout?.dest, root);
}

export async function publishTestCacheKey(
  svc: SessionInternals,
  root: string | undefined,
): Promise<string | undefined> {
  const state = await workspaceGitState(root);
  return state?.clean && root
    ? `${root}\u0000${state.head}\u0000${state.dependencyStamp}`
    : undefined;
}

export async function traceTestGate(
  svc: SessionInternals,
  sessionId: string,
  ok: boolean,
  detail: string,
  kind: "blocked" | "testGate" = "blocked",
  args?: Record<string, unknown>,
): Promise<void> {
  await svc.traces
    .write({
      t: now(),
      kind,
      level: kind === "blocked" ? "warn" : "info",
      sessionId,
      name: "test-gate",
      ok,
      detail,
      ...(args ? { args } : {}),
    })
    .catch(() => undefined);
}

export async function runPublishTestGate(
  svc: SessionInternals,
  session: AgentSession,
  checkout?: RepoCheckout,
  opts: { toolName?: string; onOutput?: (chunk: string) => void; deferred?: boolean } = {},
): Promise<WorkspaceScriptResult> {
  const root = svc.sessionCheckoutHostRoot(session, checkout);
  const key = await svc.publishTestCacheKey(root);
  if (key) {
    const cached = svc.publishTestCache.get(key);
    if (cached) return { ...cached, cached: true };
  }
  const historyKey = root ? svc.testGateHistoryKeyFor(session, root, checkout) : undefined;
  const expected = formatTestGateDuration(
    historyKey ? await svc.testGateHistory.lastDurationMs(historyKey) : undefined,
  );
  const label = opts.toolName ?? "publish";
  await svc.traceTestGate(
    session.id,
    true,
    `Test gate started for ${label}${opts.deferred ? " (deferred)" : ""}${expected ? `; last run took ${expected}` : ""}.`,
    "testGate",
    {
      phase: "start",
      tool: label,
      deferred: opts.deferred === true,
      ...(root ? { cwd: root } : {}),
    },
  );
  opts.onOutput?.(
    `Running the workspace tests before ${label}${expected ? ` (last run took ${expected})` : ""}…\n`,
  );
  const result = await runWorkspaceVerify(root, "test");
  const retryable =
    result.failureKind === "missing-dependencies" ||
    result.failureKind === "runner" ||
    result.failureKind === "missing-toolchain";
  const cacheable = result.ok || !retryable;
  const enriched = { ...result, retryable };
  if (key && cacheable) {
    svc.publishTestCache.set(key, enriched);
  }
  // Only runs that exercised the suite say how long it takes: a quick
  // "playwright: not found" must not make a slow suite look fast.
  const measured =
    result.ok || result.failureKind === "test-failure" || result.failureKind === "timeout";
  if (historyKey && result.ran && result.durationMs && measured) {
    await svc.testGateHistory.record(historyKey, result.durationMs);
  }
  await svc.traceTestGate(
    session.id,
    result.ok || !result.ran,
    `Test gate finished for ${label}: ${
      !result.ran ? "nothing to run" : result.ok ? "passed" : (result.failureKind ?? "failed")
    }${result.durationMs ? ` in ${formatTestGateDuration(result.durationMs)}` : ""}.`,
    "testGate",
    {
      phase: "finish",
      tool: label,
      deferred: opts.deferred === true,
      ran: result.ran,
      ok: result.ok,
      ...(result.command ? { command: result.command } : {}),
      ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
      ...(result.failureKind ? { failureKind: result.failureKind } : {}),
    },
  );
  return enriched;
}

/**
 * Before a slow test gate (or when the agent asked to skip tests), ask the operator
 * whether to run, skip, or defer the tests. No answer before the countdown ends
 * runs the tests, so an unattended publish still gets verified.
 */
export async function promptTestGateChoice(
  svc: SessionInternals,
  session: AgentSession,
  toolName: "git_push" | "git_pr",
  args: Record<string, unknown>,
  checkout: RepoCheckout | undefined,
  config: LocusConfig,
): Promise<TestGateChoice | "cancelled" | "denied"> {
  const root = svc.sessionCheckoutHostRoot(session, checkout);
  if (!root) return "run";
  const skip = testGateSkipRequest(args);
  const cacheKey = await svc.publishTestCacheKey(root);
  // A cached verdict for this exact commit returns instantly: nothing to skip.
  if (cacheKey && svc.publishTestCache.has(cacheKey)) return "run";
  const lastDurationMs = await svc.testGateHistory.lastDurationMs(
    svc.testGateHistoryKeyFor(session, root, checkout),
  );
  let configuredTimeoutMs: number | undefined;
  let command: string | undefined;
  try {
    const plan = await loadWorkspaceVerifyPlan(root);
    const tests = plan.targets.filter((target) => target.steps.test);
    if (!tests.length) return "run";
    command = tests[0]?.steps.test?.command;
    const secs = Math.max(0, ...tests.map((target) => target.timeoutSec ?? 0));
    if (secs) configuredTimeoutMs = secs * 1000;
  } catch {
    /* fall back to history alone */
  }
  const slowMs = testGateSlowMs(config.advanced.testGateSlowMs);
  if (
    !shouldPromptTestGate({
      lastDurationMs,
      configuredTimeoutMs,
      slowMs,
      skipRequested: skip.requested,
    })
  ) {
    return "run";
  }
  const timeoutMs = testGatePromptMs(config.advanced.testGatePromptMs);
  const call: ToolCall = {
    id: randomUUID(),
    name: TEST_GATE_PROMPT_TOOL,
    arguments: {
      tool: toolName,
      ...(command ? { command } : {}),
      ...(lastDurationMs ? { lastDurationMs } : {}),
      ...(skip.requested ? { skipRequested: true } : {}),
      ...(skip.reason ? { reason: skip.reason } : {}),
      timeoutMs,
      deadline: new Date(Date.now() + timeoutMs).toISOString(),
    },
    approval: "needed",
    startedAt: now(),
  };
  const pending = svc.awaitApproval(session.id, call.id, new AbortController().signal, {
    timeoutMs,
    timeoutAnswer: TEST_GATE_TIMEOUT_ANSWER,
  });
  await svc.appendMessage(session.id, {
    id: randomUUID(),
    role: "assistant",
    content: "",
    toolCalls: [call],
    createdAt: now(),
  });
  const { decision, answer } = await pending;
  const timedOut = answer === TEST_GATE_TIMEOUT_ANSWER;
  const choice: TestGateChoice | "cancelled" | "denied" =
    decision === "cancelled"
      ? "cancelled"
      : decision === "denied"
        ? "denied"
        : (parseTestGateAnswer(answer) ?? "run");
  const summary = timedOut
    ? `No answer in ${formatTestGateDuration(timeoutMs)}: running the tests.`
    : choice === "cancelled"
      ? "Cancelled."
      : choice === "denied"
        ? `Operator declined ${toolName}.`
        : `Operator chose: ${TEST_GATE_CHOICE_LABELS[choice]}.`;
  const updated = await svc.store.mutateSession(session.id, (current) => {
    const row = current.messages.flatMap((m) => m.toolCalls ?? []).find((t) => t.id === call.id);
    if (!row) return;
    row.finishedAt = now();
    row.result = summary;
    row.approval = choice === "denied" || choice === "cancelled" ? "denied" : "approved";
  });
  if (updated) svc.hub.broadcast({ type: "session.updated", session: updated });
  if (timedOut) {
    await svc.traceTestGate(
      session.id,
      true,
      `Test gate prompt for ${toolName}: ${summary}`,
      "testGate",
      {
        phase: "prompt",
        tool: toolName,
        choice,
        timedOut: true,
      },
    );
  }
  return choice;
}

/** Run the test gate after a deferred publish and post the verdict to the chat. */
export function startDeferredTestGate(
  svc: SessionInternals,
  session: AgentSession,
  toolName: "git_push" | "git_pr",
  checkout?: RepoCheckout,
): boolean {
  const root = svc.sessionCheckoutHostRoot(session, checkout) ?? session.id;
  if (svc.deferredTestGates.has(root)) return false;
  svc.deferredTestGates.add(root);
  void (async () => {
    let content: string;
    let failed = false;
    try {
      const tests = await svc.runPublishTestGate(session, checkout, {
        toolName,
        deferred: true,
      });
      const took = formatTestGateDuration(tests.durationMs);
      const cmd = tests.command ? ` (\`${tests.command}\`)` : "";
      if (!tests.ran) {
        content = `Deferred tests after ${toolName}: there was nothing to run.`;
      } else if (tests.ok) {
        content = `Deferred tests after ${toolName} passed${took ? ` in ${took}` : ""}${cmd}.`;
      } else if (tests.failureKind === "missing-toolchain") {
        content = `Deferred tests after ${toolName} could not run: \`${tests.command ?? "verify"}\` is not available on the host.`;
      } else {
        failed = true;
        const detail = formatVerifyGateFailure(toolName, tests)
          .replace(/^Harness blocked [^\n]*\n/, "")
          .slice(0, 6000);
        content = `Deferred tests after ${toolName} failed${took ? ` after ${took}` : ""}${cmd}. The branch was already published.\n\n${detail}`;
      }
    } catch (err) {
      failed = true;
      content = `Deferred tests after ${toolName} could not run: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      svc.deferredTestGates.delete(root);
    }
    try {
      await svc.appendMessage(session.id, {
        id: randomUUID(),
        role: "system",
        content,
        createdAt: now(),
      });
      svc.hub.broadcast({ type: "session.updated", session: await svc.require(session.id) });
      if (failed) {
        await svc.flagNeedsHuman(
          session.id,
          `Deferred tests failed after ${toolName}; the branch is already published.`,
        );
      }
    } catch {
      /* session may be gone */
    }
  })();
  return true;
}
