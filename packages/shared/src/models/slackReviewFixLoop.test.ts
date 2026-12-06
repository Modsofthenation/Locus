import { describe, expect, it } from "vitest";
import {
  dropSlackFixLoopFindings,
  formatSlackFixLoopReport,
  formatSlackFixLoopStarted,
  formatSlackFixLoopTimeout,
  formatSlackFixLoopWait,
  sameSlackSha,
  slackFixLoopCheck,
  slackFixLoopNext,
  slackFixLoopNextFindings,
  slackFixLoopRunRecord,
  slackFixLoopTimedOut,
  slackFixLoopVerdicts,
  startSlackFixLoop,
  type SlackFixLoopState,
} from "./slackReviewFixLoop.js";
import { formatSlackFixFindings, type SlackFixFinding } from "./slackReviewerActions.js";

const T0 = Date.parse("2026-12-06T10:00:00Z");
const MIN = 60_000;

const TWO: SlackFixFinding = {
  id: 2,
  path: "src/a.ts",
  line: 10,
  severity: "major",
  body: "Token is never refreshed.",
  failingTest: {
    path: "src/a.repro.test.ts",
    command: "npx vitest run src/a.repro.test.ts",
    content: "test",
  },
};
const THREE: SlackFixFinding = {
  id: 3,
  path: "src/b.ts",
  line: 4,
  severity: "minor",
  body: "Off by one in the page count.",
};

function loop(extra: Partial<SlackFixLoopState> = {}): SlackFixLoopState {
  return { ...startSlackFixLoop({ findings: [TWO, THREE], headSha: "aaa111", now: T0 }), ...extra };
}

describe("startSlackFixLoop", () => {
  it("starts at round 1 with the head and time", () => {
    expect(
      startSlackFixLoop({
        findings: [TWO],
        headSha: "aaa",
        now: T0,
        sessionId: "s1",
        requestedBy: { userId: "U1" },
      }),
    ).toEqual({
      findings: [TWO],
      round: 1,
      startSha: "aaa",
      startedAt: "2026-12-06T10:00:00.000Z",
      sessionId: "s1",
      requestedBy: { userId: "U1" },
    });
    expect(
      startSlackFixLoop({ findings: [], headSha: "a", now: T0, requestedBy: {} }),
    ).not.toHaveProperty("requestedBy");
  });
});

describe("slackFixLoopCheck", () => {
  it("waits while the head hasn't moved", () => {
    const l = loop();
    expect(slackFixLoopCheck(l, "aaa111", T0 + 5 * MIN, 240)).toEqual({ action: "wait", loop: l });
    // A short SHA from the forge is the same commit.
    expect(slackFixLoopCheck(l, "aaa1", T0 + 5 * MIN, 240).action).toBe("wait");
  });

  it("acts on a moved head only once a later check sees the same head", () => {
    const first = slackFixLoopCheck(loop(), "bbb222", T0 + 5 * MIN, 240);
    expect(first).toEqual({ action: "wait", loop: loop({ seenSha: "bbb222" }) });
    // Another push in between: wait again for that one.
    const second = slackFixLoopCheck(loop({ seenSha: "bbb222" }), "ccc333", T0 + 7 * MIN, 240);
    expect(second).toEqual({ action: "wait", loop: loop({ seenSha: "ccc333" }) });
    const third = slackFixLoopCheck(loop({ seenSha: "ccc333" }), "ccc333", T0 + 9 * MIN, 240);
    expect(third).toEqual({
      action: "verify",
      loop: loop({ seenSha: "ccc333", queuedSha: "ccc333" }),
    });
    // Queued already: not again.
    const fourth = slackFixLoopCheck(
      third.action === "verify" ? third.loop : loop(),
      "ccc333",
      T0 + 11 * MIN,
      240,
    );
    expect(fourth.action).toBe("wait");
  });

  it("times out with no push, or with a push whose re-review never finished", () => {
    expect(slackFixLoopCheck(loop(), "aaa111", T0 + 240 * MIN, 240)).toEqual({
      action: "timeout",
      pushed: false,
    });
    expect(slackFixLoopCheck(loop(), undefined, T0 + 241 * MIN, 240)).toEqual({
      action: "timeout",
      pushed: false,
    });
    expect(slackFixLoopCheck(loop({ queuedSha: "bbb" }), "bbb", T0 + 300 * MIN, 240)).toEqual({
      action: "timeout",
      pushed: true,
    });
    // A push not yet acted on is never cut off.
    expect(slackFixLoopCheck(loop(), "bbb", T0 + 300 * MIN, 240).action).toBe("wait");
  });

  it("helpers", () => {
    expect(slackFixLoopTimedOut(loop(), T0 + 239 * MIN, 240)).toBe(false);
    expect(slackFixLoopTimedOut({ startedAt: "nope" }, T0, 1)).toBe(false);
    expect(sameSlackSha("ABC123", "abc")).toBe(true);
    expect(sameSlackSha(undefined, "abc")).toBe(false);
    expect(formatSlackFixLoopWait(240)).toBe("4h");
    expect(formatSlackFixLoopWait(90)).toBe("1h 30m");
    expect(formatSlackFixLoopWait(45)).toBe("45m");
  });
});

describe("slackFixLoopVerdicts", () => {
  const resolvedBoth = {
    previous: [
      { path: TWO.path, line: TWO.line, body: TWO.body, resolved: true },
      { path: THREE.path, line: THREE.line, body: THREE.body, resolved: true },
    ],
  };

  it("fixed and verified when the test passes; fixed on the re-review's word without a test", () => {
    expect(slackFixLoopVerdicts(loop(), resolvedBoth, { 2: { status: "passed" } }, true)).toEqual([
      { id: 2, status: "fixed", proved: true },
      { id: 3, status: "fixed" },
    ]);
  });

  it("still open when the test still fails, unverified when it couldn't run", () => {
    expect(
      slackFixLoopVerdicts(loop(), resolvedBoth, { 2: { status: "failed", output: "x" } }, true)[0],
    ).toEqual({ id: 2, status: "open", reason: "its failing test still fails" });
    expect(
      slackFixLoopVerdicts(
        loop(),
        resolvedBoth,
        { 2: { status: "error", reason: "no Docker" } },
        true,
      )[0],
    ).toEqual({ id: 2, status: "unverified", reason: "no Docker" });
    expect(slackFixLoopVerdicts(loop(), resolvedBoth, {}, true)[0]!.status).toBe("unverified");
    // Without requireProof the re-review is enough.
    expect(
      slackFixLoopVerdicts(loop(), resolvedBoth, { 2: { status: "failed" } }, false)[0],
    ).toEqual({ id: 2, status: "fixed" });
  });

  it("open when the re-review says so, with the nearest new finding as the reason", () => {
    const verdicts = slackFixLoopVerdicts(
      loop(),
      {
        previous: [
          { path: TWO.path, line: 12, body: TWO.body, resolved: true },
          { path: THREE.path, line: THREE.line, body: THREE.body, resolved: false },
        ],
        findings: [
          {
            path: "src/b.ts",
            line: 6,
            body: "The last page is still dropped when total % size is 0. Use ceil.",
          },
          { path: "src/b.ts", line: 90, body: "Far away." },
        ],
      },
      { 2: { status: "passed" } },
      true,
    );
    expect(verdicts).toEqual([
      { id: 2, status: "fixed", proved: true },
      { id: 3, status: "open", reason: "The last page is still dropped when total % size is 0" },
    ]);
    // Not in the re-review at all, or open with nothing nearby.
    expect(slackFixLoopVerdicts(loop(), { previous: [] }, {}, true)[1]).toEqual({
      id: 3,
      status: "open",
      reason: "the re-review didn't check it",
    });
    expect(
      slackFixLoopVerdicts(
        loop(),
        { previous: [{ path: THREE.path, line: 4, body: THREE.body, resolved: false }] },
        {},
        true,
      )[1]!.reason,
    ).toBe("the re-review says it still applies");
  });
});

describe("slackFixLoopNext and the report", () => {
  const fixed = { id: 2, status: "fixed" as const, proved: true };
  const open = { id: 3, status: "open" as const, reason: "the page count is still off" };

  it("done, next round, or stop", () => {
    expect(slackFixLoopNext({ round: 1 }, [fixed], { maxRounds: 2 })).toEqual({
      action: "done",
      openIds: [],
    });
    expect(slackFixLoopNext({ round: 1 }, [fixed, open], { maxRounds: 2 })).toEqual({
      action: "next-round",
      openIds: [3],
    });
    expect(slackFixLoopNext({ round: 2 }, [fixed, open], { maxRounds: 2 })).toEqual({
      action: "stop",
      openIds: [3],
    });
    expect(slackFixLoopNext({ round: 1 }, [open], { maxRounds: 1 }).action).toBe("stop");
  });

  it("sends only the open findings back, with why", () => {
    const next = slackFixLoopNextFindings(loop(), [fixed, open]);
    expect(next).toEqual([{ ...THREE, note: "the page count is still off" }]);
    expect(formatSlackFixFindings(next)).toContain(
      "Still open after the last fix attempt: the page count is still off",
    );
  });

  it("formats each outcome", () => {
    const label = "<https://x/pull/482|acme/api#482>";
    expect(
      formatSlackFixLoopReport({
        label,
        round: 1,
        maxRounds: 2,
        verdicts: [fixed, open],
        next: { action: "next-round", openIds: [3] },
      }),
    ).toBe(
      ":repeat: Fix round 1 for <https://x/pull/482|acme/api#482>: #2 fixed and verified (its failing test now passes). #3 still open: the page count is still off. Sent #3 back to the fix agent (round 2 of 2).",
    );
    expect(
      formatSlackFixLoopReport({
        label,
        round: 2,
        maxRounds: 2,
        verdicts: [open],
        next: { action: "stop", openIds: [3] },
      }),
    ).toBe(
      ":warning: Fix round 2 for <https://x/pull/482|acme/api#482>: #3 still open: the page count is still off. Stopping after 2 rounds: #3 needs a person.",
    );
    expect(
      formatSlackFixLoopReport({
        label,
        round: 1,
        maxRounds: 2,
        verdicts: [fixed, { id: 3, status: "fixed" }],
        next: { action: "done", openIds: [] },
      }),
    ).toBe(
      ":white_check_mark: Fix round 1 for <https://x/pull/482|acme/api#482>: #2 fixed and verified (its failing test now passes). #3 fixed (the re-review says it's resolved). All picked findings are fixed. :tada:",
    );
    expect(
      formatSlackFixLoopReport({
        label,
        round: 1,
        maxRounds: 2,
        verdicts: [{ id: 2, status: "unverified", reason: "no Docker" }],
        next: { action: "done", openIds: [] },
      }),
    ).toContain("#2 looks fixed but isn't verified: no Docker. Nothing left open");
    expect(
      formatSlackFixLoopReport({
        label,
        round: 1,
        maxRounds: 2,
        verdicts: [open],
        next: { action: "next-round", openIds: [3] },
        startError: "the repo isn't linked",
      }),
    ).toContain(
      "Couldn't send #3 back to the fix agent: the repo isn't linked. Say `fix #3` to try again.",
    );
  });

  it("formats the timeout and the start line, and records the run", () => {
    expect(
      formatSlackFixLoopTimeout({
        label: "acme/api#482",
        ids: [2],
        waitMinutes: 240,
        pushed: false,
      }),
    ).toBe(
      ":hourglass: No push from the fix agent for #2 on acme/api#482 in 4h; stopped waiting. Say `fix #2` to try again.",
    );
    expect(
      formatSlackFixLoopTimeout({
        label: "acme/api#482",
        ids: [2, 3],
        waitMinutes: 60,
        pushed: true,
      }),
    ).toContain("re-review didn't finish in 1h");
    expect(formatSlackFixLoopStarted({ maxRounds: 2 })).toContain("up to 2 rounds");
    expect(formatSlackFixLoopStarted({ maxRounds: 1 })).not.toContain("rounds");
    expect(slackFixLoopRunRecord(1, [fixed, open], { action: "next-round", openIds: [3] })).toEqual(
      {
        round: 1,
        fixed: 1,
        unverified: 0,
        open: 1,
        next: "next-round",
      },
    );
  });
});

describe("dropSlackFixLoopFindings", () => {
  it("drops by path and body, and ends the loop when none are left", () => {
    const l = loop();
    expect(dropSlackFixLoopFindings(l, [{ path: "src/x.ts", body: "x" }])).toBe(l);
    expect(dropSlackFixLoopFindings(l, [{ path: THREE.path, body: THREE.body }])!.findings).toEqual(
      [TWO],
    );
    expect(
      dropSlackFixLoopFindings(l, [
        { path: THREE.path, body: THREE.body },
        { path: TWO.path, body: TWO.body },
      ]),
    ).toBeUndefined();
  });
});
