import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_CANVAS_NUDGE,
  GAME_CANVAS_RESTORE_NOTE,
  RED_VERIFY_NUDGE,
  REVIEW_VERDICT_NUDGE,
  parseNudgesOff,
  VERIFY_NUDGE,
} from "@locus/shared";
import {
  applyPlannedNudge,
  cliNudgeFromDecision,
  emptyTurnNudgeCounts,
  planModelNudge,
  planToolNudge,
  turnNudgeKindOff,
  turnNudgePrompt,
} from "./turnNudge.js";

const ctx = { isAsset: false, isDesign: true };

describe("turnNudgePrompt", () => {
  it("maps canvas, restore, and review kinds", () => {
    expect(turnNudgePrompt("canvasNudge", ctx)).toEqual({
      prompt: EMPTY_CANVAS_NUDGE,
      name: "empty_canvas",
    });
    expect(turnNudgePrompt("gameWipeRestore", ctx)?.prompt).toBe(GAME_CANVAS_RESTORE_NOTE);
    expect(turnNudgePrompt("reviewVerdictNudge", ctx)?.prompt).toBe(REVIEW_VERDICT_NUDGE);
    expect(turnNudgePrompt("verifyNudge", ctx)?.prompt).toBe(VERIFY_NUDGE);
  });
});

describe("planModelNudge", () => {
  it("retries an empty reply without a hidden prompt", () => {
    expect(planModelNudge({ kind: "retryEmpty" }, ctx)).toMatchObject({
      loop: "continue",
      bump: "emptyRetries",
      dropBlank: true,
      waitGuest: true,
      refund: "decrement",
    });
  });

  it("skips the empty-canvas trace", () => {
    const planned = planModelNudge({ kind: "canvasNudge", dropBlank: true }, ctx);
    expect(planned).toMatchObject({
      loop: "continue",
      bump: "canvasNudges",
      prompt: EMPTY_CANVAS_NUDGE,
      trace: false,
    });
  });

  it("lets runTools fall through", () => {
    expect(planModelNudge({ kind: "runTools" }, ctx)).toBeNull();
  });
});

describe("planToolNudge", () => {
  it("breaks after a finished canvas write", () => {
    expect(planToolNudge({ kind: "canvasDone" }, ctx)).toEqual({
      loop: "break",
      canvasMutated: true,
    });
  });

  it("maps a continue-round self-correct onto the shared prompt", () => {
    const planned = planToolNudge(
      {
        kind: "continue",
        selfCorrect: { name: "shell", id: "c1", error: "exit 1" },
        usedAllRounds: false,
      },
      ctx,
    );
    expect(planned).toMatchObject({
      loop: "continue",
      bump: "selfCorrects",
      name: "shell",
      refund: "slot",
    });
    expect(planned?.prompt?.length).toBeGreaterThan(0);
  });

  it("keeps usedAllRounds on a plain continue", () => {
    expect(planToolNudge({ kind: "continue", usedAllRounds: true }, ctx)).toEqual({
      loop: "fallthrough",
      usedAllRounds: true,
    });
  });
});

describe("applyPlannedNudge", () => {
  it("bumps the counter, drops a blank reply, and writes the hidden prompt", async () => {
    const counts = emptyTurnNudgeCounts();
    const dropAssistantMessage = vi.fn();
    const appendMessage = vi.fn();
    const write = vi.fn();
    const planned = planModelNudge({ kind: "verifyNudge" }, ctx);
    expect(planned).toBeTruthy();
    await applyPlannedNudge(
      { traces: { write }, appendMessage, now: () => "t0", dropAssistantMessage },
      planned!,
      {
        sessionId: "s1",
        turnId: "t1",
        round: 0,
        replyId: "r1",
        replyHasThinking: false,
        counts,
      },
    );
    expect(counts.verifyNudges).toBe(1);
    expect(dropAssistantMessage).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ name: "verify" }));
    expect(appendMessage).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        role: "system",
        hidden: true,
        content: VERIFY_NUDGE,
        nudge: "verify",
      }),
    );
  });
});

describe("cliNudgeFromDecision", () => {
  it("passes the self-correct error through", () => {
    const mapped = cliNudgeFromDecision({ kind: "selfCorrect", error: "boom" }, ctx);
    expect(mapped?.name).toBe("self_correct");
    expect(mapped?.prompt?.length).toBeGreaterThan(0);
  });
});

describe("nudge ablation", () => {
  const off = (names: string) => ({ ...ctx, nudgesOff: parseNudgesOff(names) });

  it("maps red tests to its own nudge", () => {
    expect(planModelNudge({ kind: "redVerifyNudge" }, ctx)).toMatchObject({
      loop: "continue",
      bump: "redVerifyNudges",
      prompt: RED_VERIFY_NUDGE,
      nudge: "red_verify",
    });
  });

  it("ends a model round as if the nudge did not exist", () => {
    expect(planModelNudge({ kind: "verifyNudge" }, off("verify"))).toEqual({
      loop: "break",
      steerThenContinue: true,
    });
    expect(planModelNudge({ kind: "canvasNudge", dropBlank: true }, off("all"))).toEqual({
      loop: "break",
      fillEmpty: true,
    });
    // Other nudges stay on.
    expect(planModelNudge({ kind: "verifyNudge" }, off("search_wander"))?.loop).toBe("continue");
    // A plain stop or retry is not a nudge.
    expect(planModelNudge({ kind: "stop" }, off("all"))).toEqual({
      loop: "break",
      steerThenContinue: true,
    });
    expect(planModelNudge({ kind: "retryEmpty" }, off("all"))?.loop).toBe("continue");
  });

  it("falls through a tool round, keeping the round-limit flag", () => {
    expect(planToolNudge({ kind: "verifyNudge" }, off("verify"))).toEqual({ loop: "fallthrough" });
    expect(
      planToolNudge(
        {
          kind: "continue",
          selfCorrect: { name: "exec", id: "c1", error: "boom" },
          usedAllRounds: true,
        },
        off("self_correct"),
      ),
    ).toEqual({ loop: "fallthrough", usedAllRounds: true });
    expect(
      planToolNudge(
        {
          kind: "continue",
          selfCorrect: { name: "exec", id: "c1", error: "boom" },
          usedAllRounds: false,
        },
        ctx,
      ),
    ).toMatchObject({ loop: "continue", nudge: "self_correct", name: "exec" });
  });

  it("drops CLI nudges that are switched off", () => {
    expect(cliNudgeFromDecision({ kind: "verifyNudge" }, off("verify"))).toBeUndefined();
    expect(
      cliNudgeFromDecision({ kind: "selfCorrect", error: "x" }, off("self_correct")),
    ).toBeUndefined();
    expect(cliNudgeFromDecision({ kind: "verifyNudge" }, off("red_verify"))?.nudge).toBe("verify");
    expect(turnNudgeKindOff("gameWipeRestore", off("game_restore"))).toBe(true);
  });

  it("parses the switch", () => {
    expect([...parseNudgesOff(" Verify, search_wander  red_verify ")]).toEqual([
      "verify",
      "search_wander",
      "red_verify",
    ]);
    expect(parseNudgesOff("").size).toBe(0);
    expect(parseNudgesOff(undefined).size).toBe(0);
  });
});
