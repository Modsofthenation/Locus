import { describe, expect, it } from "vitest";
import { clearThinking, providerRetryNote, showTurnStatus } from "./turnUsage.js";
import type { SessionInternals } from "./sessionInternals.js";

describe("providerRetryNote", () => {
  it("tells the operator why the turn is waiting and for how long", () => {
    expect(providerRetryNote({ attempt: 1, delayMs: 20_000, reason: "rate_limit" })).toBe(
      "Rate limited or overloaded at the provider. Retrying in 20s (attempt 2).",
    );
    expect(providerRetryNote({ attempt: 2, delayMs: 400, reason: "transient" })).toBe(
      "The provider request failed. Retrying in 1s (attempt 3).",
    );
    expect(providerRetryNote({ attempt: 1, delayMs: 0, reason: "idle" })).toBe(
      "The provider went quiet. Retrying now (attempt 2).",
    );
  });
});

describe("showTurnStatus", () => {
  it("broadcasts the status, then clears it once with the thinking snippet", () => {
    const sent: unknown[] = [];
    const svc = {
      hub: { broadcast: (event: unknown) => sent.push(event) },
      thinkingBuf: new Map<string, string>(),
      thinkingTimers: new Map<string, ReturnType<typeof setTimeout>>(),
    } as unknown as SessionInternals;
    showTurnStatus(svc, "s1", "Retrying in 4s (attempt 2).");
    clearThinking(svc, "s1");
    clearThinking(svc, "s1");
    expect(sent).toEqual([
      { type: "chat.status", sessionId: "s1", status: "Retrying in 4s (attempt 2)." },
      { type: "chat.status", sessionId: "s1", status: "" },
    ]);
  });
});
