import { describe, expect, it, vi } from "vitest";
import type { AgentSession, ChatMessage } from "@locus/shared";
import { EMPTY_CANVAS_NUDGE, RED_VERIFY_NUDGE, VERIFY_NUDGE } from "@locus/shared";
import { continueAfterCliRound, type CliTurnContinuePorts } from "./cliTurnContinue.js";

function session(partial: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s1",
    title: "Design",
    kind: "design",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    status: "running",
    os: "ubuntu",
    templateId: "docker",
    runtime: "docker",
    messages: [],
    ...partial,
  } as AgentSession;
}

function msg(partial: Partial<ChatMessage>): ChatMessage {
  return {
    id: partial.id ?? "m1",
    role: partial.role ?? "assistant",
    content: partial.content ?? "",
    createdAt: "2026-01-01",
    ...partial,
  };
}

function ports(overrides: Partial<CliTurnContinuePorts> = {}): CliTurnContinuePorts {
  return {
    require: async () => session(),
    hasSteerAfter: async () => false,
    flushStreaming: async () => undefined,
    readCanvas: async () => ({ html: null }),
    recoverCanvas: async () => false,
    restoreWipedCanvas: async () => undefined,
    rememberGoodStudioCanvas: () => undefined,
    leftoverAdherenceNudge: async () => undefined,
    studioIterateUnchanged: () => false,
    prefixPrompt: async (_id, prompt) => prompt,
    appendMessage: async () => undefined,
    gameCanvasBaseline: () => undefined,
    traces: { write: async () => undefined },
    now: () => "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const zeros = {
  canvasNudges: 0,
  canvasIncompleteNudges: 0,
  reviewVerdictNudges: 0,
  gameWipeNudges: 0,
  gameUnplayableNudges: 0,
  gamePlaywrightNudges: 0,
  designMutateNudges: 0,
  unusedLinkedAssetNudges: 0,
  searchWanderNudges: 0,
  verifyNudges: 0,
  redVerifyNudges: 0,
  opsRoutingNudges: 0,
  reviewRoutingNudges: 0,
  selfCorrects: 0,
  designQualityNudges: 0,
  gameJuiceNudges: 0,
  assetSculptNudges: 0,
  adherenceNudges: 0,
  mutatedThisTurn: false,
  verifiedThisTurn: false,
  wroteCanvasThisTurn: false,
  calledPlaywrightThisTurn: false,
};

const base = {
  sessionId: "s1",
  replyId: "r1",
  abort: new AbortController(),
  turnId: "t1",
  round: 0,
  planTurn: false,
  designing: true,
  reviewing: false,
  messages: [msg({ id: "r1", role: "assistant" })],
  ...zeros,
};

describe("continueAfterCliRound", () => {
  it.each([
    ["What are the next set of powerful dev features we can add to the app?", true],
    ["Can you suggest improvements?", true],
    ["Explain how this works. Don't edit any files.", true],
    ["Can you go ahead and implement the above?", false],
  ] as const)(
    "respects the operator's intent after several searches: %s",
    async (content, stop) => {
      const messages = [
        msg({ id: "u", role: "user", content }),
        msg({
          id: "r1",
          role: "assistant",
          content: "Here are my findings.",
          toolCalls: [1, 2, 3, 4].map((i) => ({
            id: String(i),
            name: "file_read",
            arguments: { path: "app.ts" },
            startedAt: "2026-01-01",
            finishedAt: "2026-01-01",
            result: "ok",
          })),
        }),
      ];
      const result = await continueAfterCliRound(
        ports({ require: async () => session({ kind: "agent", messages }) }),
        { ...base, designing: false, messages },
      );
      expect(result.stop).toBe(stop);
      if (!result.stop) expect(result.searchWanderNudges).toBe(1);
    },
  );
  it("returns the latest steer", async () => {
    const result = await continueAfterCliRound(ports({ hasSteerAfter: async () => true }), {
      ...base,
      messages: [
        msg({ id: "r1", role: "assistant" }),
        msg({ id: "u2", role: "user", content: "try again" }),
      ],
    });
    expect(result).toMatchObject({ stop: false, prompt: "try again" });
  });

  it("nudges an empty Design canvas", async () => {
    const result = await continueAfterCliRound(ports(), { ...base, traceNudges: true });
    expect(result.stop).toBe(false);
    if (result.stop) return;
    expect(result.canvasNudges).toBe(1);
    expect(result.prompt).toBe(EMPTY_CANVAS_NUDGE);
  });

  it("stops when the canvas already has HTML and this turn wrote and looked", async () => {
    const result = await continueAfterCliRound(
      ports({ readCanvas: async () => ({ html: "<html><body><h1>Hi</h1></body></html>" }) }),
      { ...base, wroteCanvasThisTurn: true, calledPlaywrightThisTurn: true },
    );
    expect(result).toEqual({ stop: true });
  });

  it("restores a wiped Game canvas after nudge budget", async () => {
    const restore = vi.fn();
    const baseline = `<html><body>${"x".repeat(900)}</body></html>`;
    const result = await continueAfterCliRound(
      ports({
        require: async () => session({ kind: "game" }),
        readCanvas: async () => ({ html: "<html><body></body></html>" }),
        gameCanvasBaseline: () => baseline,
        restoreWipedCanvas: restore,
      }),
      { ...base, designing: true, gameWipeNudges: 2 },
    );
    expect(restore).toHaveBeenCalledWith("s1");
    expect(result).toEqual({ stop: true });
  });

  it("sends a CLI coding agent back when the turn ends on red tests", async () => {
    const messages = [
      msg({ id: "u1", role: "user", content: "fix add" }),
      msg({
        id: "r0",
        role: "assistant",
        toolCalls: [
          { id: "c1", name: "apply_patch", arguments: { patch: "diff" }, startedAt: "2026-01-01" },
        ],
      }),
      msg({
        id: "r1",
        role: "assistant",
        toolCalls: [
          {
            id: "c2",
            startedAt: "2026-01-01",
            name: "exec",
            arguments: { command: "npm test" },
            error: "1 failed (exit 1)",
          },
        ],
      }),
    ];
    const coding = ports({ require: async () => session({ kind: "agent" }) });
    const input = {
      ...base,
      designing: false,
      messages,
      mutatedThisTurn: true,
      verifiedThisTurn: false,
      selfCorrects: 2,
    };
    const result = await continueAfterCliRound(coding, input);
    expect(result.stop).toBe(false);
    if (result.stop) return;
    expect(result.prompt).toBe(RED_VERIFY_NUDGE);
    expect(result.redVerifyNudges).toBe(1);
    expect(await continueAfterCliRound(coding, { ...input, redVerifyNudges: 2 })).toEqual({
      stop: true,
    });
  });

  it("counts the repo's own verify command as verifying, like model turns", async () => {
    const messages = [
      msg({
        id: "r1",
        role: "assistant",
        toolCalls: [
          { id: "c1", name: "apply_patch", arguments: { patch: "diff" }, startedAt: "2026-01-01" },
          { id: "c2", name: "exec", arguments: { command: "make check" }, startedAt: "2026-01-01" },
        ],
      }),
    ];
    const input = { ...base, designing: false, messages };
    const without = await continueAfterCliRound(
      ports({ require: async () => session({ kind: "agent" }) }),
      input,
    );
    expect(without.stop ? undefined : without.prompt).toBe(VERIFY_NUDGE);
    const withRepoCommand = await continueAfterCliRound(
      ports({
        require: async () => session({ kind: "agent" }),
        codingVerifyOptions: async () => ({ verifyCommands: ["make check"] }),
      }),
      input,
    );
    expect(withRepoCommand).toEqual({ stop: true });
  });
});
