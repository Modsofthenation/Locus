import { randomUUID } from "node:crypto";
import type { ChatMessage } from "@locus/shared";
import {
  ASSET_SCULPT_NUDGE,
  EMPTY_CANVAS_NUDGE,
  GAME_CANVAS_RESTORE_NOTE,
  GAME_JUICE_NUDGE,
  INCOMPLETE_CANVAS_NUDGE,
  MAX_CANVAS_NUDGES,
  OPS_ROUTING_NUDGE,
  RED_VERIFY_NUDGE,
  REVIEW_ROUTING_NUDGE,
  REVIEW_VERDICT_NUDGE,
  SEARCH_WANDER_NUDGE,
  VERIFY_NUDGE,
  canvasQualityNudge,
  formatAdherenceNudge,
  nudgeEnabled,
  nudgesOffFromEnv,
  selfCorrectNudge,
  unusedLinkedAssetsNudge,
} from "@locus/shared";
import type { AfterCliDecision, AfterModelDecision, AfterToolDecision } from "./agentTurn.js";
import { studioLoopNudge } from "./sessionBootNotes.js";
import type { SessionTraceLog } from "./traces.js";

export type TurnNudgePromptCtx = {
  isAsset: boolean;
  isDesign: boolean;
  hostFallback?: boolean;
  unusedSlugs?: string[];
  selfCorrectError?: string;
  selfCorrectName?: string;
  adherenceDetail?: string;
  /** Formatted game review (runtime, balance, genre, art, GDD) for `gameReviewNudge`. */
  gameReviewDetail?: string;
  /** Nudges switched off for an ablation run. Default: `LOCUS_NUDGES_OFF`. */
  nudgesOff?: ReadonlySet<string>;
};

export type TurnNudgePrompt = { prompt: string; name: string };

/**
 * Stable nudge id for ablation and counts. Self-correct traces carry the failing tool's
 * name, so its id is fixed here instead.
 */
export function turnNudgeId(kind: string, mapped: TurnNudgePrompt | undefined): string | undefined {
  if (kind === "selfCorrect") return "self_correct";
  return mapped?.name;
}

function nudgeOff(nudge: string | undefined, ctx: TurnNudgePromptCtx): boolean {
  return !nudgeEnabled(nudge, ctx.nudgesOff ?? nudgesOffFromEnv());
}

/** Kind → hidden system prompt. Native and CLI Turns share this map. */
export function turnNudgePrompt(
  kind: string,
  ctx: TurnNudgePromptCtx,
): TurnNudgePrompt | undefined {
  if (kind === "canvasNudge") return { prompt: EMPTY_CANVAS_NUDGE, name: "empty_canvas" };
  if (kind === "canvasIncompleteNudge") {
    return { prompt: INCOMPLETE_CANVAS_NUDGE, name: "incomplete_canvas" };
  }
  if (
    kind === "gameUnplayableNudge" ||
    kind === "gamePlaywrightNudge" ||
    kind === "designLookNudge" ||
    kind === "gameWipeNudge" ||
    kind === "designMutateNudge"
  ) {
    const studioKind = kind === "designLookNudge" ? "gamePlaywrightNudge" : kind;
    return studioLoopNudge(
      studioKind as
        "gameUnplayableNudge" | "gamePlaywrightNudge" | "gameWipeNudge" | "designMutateNudge",
      ctx.isAsset,
      ctx.isDesign,
    );
  }
  if (kind === "gameWipeRestore") {
    return { prompt: GAME_CANVAS_RESTORE_NOTE, name: "game_restore" };
  }
  if (kind === "searchWander") return { prompt: SEARCH_WANDER_NUDGE, name: "search_wander" };
  if (kind === "verifyNudge") return { prompt: VERIFY_NUDGE, name: "verify" };
  if (kind === "redVerifyNudge") return { prompt: RED_VERIFY_NUDGE, name: "red_verify" };
  if (kind === "opsRouting") return { prompt: OPS_ROUTING_NUDGE, name: "ops_routing" };
  if (kind === "reviewRouting") return { prompt: REVIEW_ROUTING_NUDGE, name: "review_routing" };
  if (kind === "reviewVerdictNudge") {
    return { prompt: REVIEW_VERDICT_NUDGE, name: "review_verdict" };
  }
  if (kind === "selfCorrect") {
    return {
      prompt: selfCorrectNudge(ctx.selfCorrectError ?? ""),
      name: ctx.selfCorrectName ?? "self_correct",
    };
  }
  if (kind === "designQualityNudge") {
    return { prompt: canvasQualityNudge(Boolean(ctx.hostFallback)), name: "design_quality" };
  }
  if (kind === "gameJuiceNudge") return { prompt: GAME_JUICE_NUDGE, name: "game_juice" };
  if (kind === "gameReviewNudge") {
    if (!ctx.gameReviewDetail) return undefined;
    return { prompt: ctx.gameReviewDetail, name: "game_review" };
  }
  if (kind === "assetSculptNudge") return { prompt: ASSET_SCULPT_NUDGE, name: "asset_sculpt" };
  if (kind === "adherenceNudge") {
    return {
      prompt: ctx.adherenceDetail ?? formatAdherenceNudge([]),
      name: "design_adherence",
    };
  }
  if (kind === "unusedLinkedAssetsNudge") {
    return {
      prompt: unusedLinkedAssetsNudge(ctx.unusedSlugs ?? []),
      name: "unused_linked_assets",
    };
  }
  return undefined;
}

export type PlannedTurnNudge = {
  loop: "continue" | "break" | "fallthrough";
  bump?: keyof TurnNudgeCounts;
  dropBlank?: boolean;
  waitGuest?: boolean;
  prompt?: string;
  name?: string;
  /** Stable nudge id (see `turnNudgeId`). */
  nudge?: string;
  /** Default true when prompt is set. Model empty-canvas skips the trace. */
  trace?: boolean;
  fillEmpty?: boolean;
  steerThenContinue?: boolean;
  restoreWiped?: boolean;
  breakIfWipeMax?: boolean;
  canvasMutated?: boolean;
  budgetMessage?: string;
  refund?: "decrement" | "slot";
  usedAllRounds?: boolean;
};

export type TurnNudgeCounts = {
  emptyRetries: number;
  canvasNudges: number;
  canvasIncompleteNudges: number;
  designMutateNudges: number;
  gamePlaywrightNudges: number;
  gameUnplayableNudges: number;
  designQualityNudges: number;
  unusedLinkedAssetNudges: number;
  gameJuiceNudges: number;
  gameReviewNudges: number;
  assetSculptNudges: number;
  adherenceNudges: number;
  searchWanderNudges: number;
  verifyNudges: number;
  redVerifyNudges: number;
  reviewRoutingNudges: number;
  reviewVerdictNudges: number;
  gameWipeNudges: number;
  opsRoutingNudges: number;
  selfCorrects: number;
};

export function emptyTurnNudgeCounts(): TurnNudgeCounts {
  return {
    emptyRetries: 0,
    canvasNudges: 0,
    canvasIncompleteNudges: 0,
    designMutateNudges: 0,
    gamePlaywrightNudges: 0,
    gameUnplayableNudges: 0,
    designQualityNudges: 0,
    unusedLinkedAssetNudges: 0,
    gameJuiceNudges: 0,
    gameReviewNudges: 0,
    assetSculptNudges: 0,
    adherenceNudges: 0,
    searchWanderNudges: 0,
    verifyNudges: 0,
    redVerifyNudges: 0,
    reviewRoutingNudges: 0,
    reviewVerdictNudges: 0,
    gameWipeNudges: 0,
    opsRoutingNudges: 0,
    selfCorrects: 0,
  };
}

function withPrompt(
  kind: string,
  ctx: TurnNudgePromptCtx,
  rest: Omit<PlannedTurnNudge, "prompt" | "name">,
): PlannedTurnNudge {
  const mapped = turnNudgePrompt(kind, ctx);
  return { ...rest, prompt: mapped?.prompt, name: mapped?.name, nudge: turnNudgeId(kind, mapped) };
}

/**
 * Native model-round continue: kind → bump, prompt, loop. runTools returns null. A nudge
 * switched off by `LOCUS_NUDGES_OFF` ends the turn the way it would have without it.
 */
export function planModelNudge(
  decision: AfterModelDecision,
  ctx: TurnNudgePromptCtx,
): PlannedTurnNudge | null {
  const planned = planModelNudgeRaw(decision, ctx);
  if (!planned?.nudge || !nudgeOff(planned.nudge, ctx)) return planned;
  return planned.dropBlank
    ? { loop: "break", fillEmpty: true }
    : { loop: "break", steerThenContinue: true };
}

function planModelNudgeRaw(
  decision: AfterModelDecision,
  ctx: TurnNudgePromptCtx,
): PlannedTurnNudge | null {
  const drop = "dropBlank" in decision ? Boolean(decision.dropBlank) : false;
  switch (decision.kind) {
    case "retryEmpty":
      return {
        loop: "continue",
        bump: "emptyRetries",
        dropBlank: true,
        waitGuest: true,
        refund: "decrement",
      };
    case "canvasNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "canvasNudges",
        dropBlank: drop,
        refund: "decrement",
        trace: false,
      });
    case "canvasIncompleteNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "canvasIncompleteNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "designMutateNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "designMutateNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "designLookNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gamePlaywrightNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "gameUnplayableNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameUnplayableNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "designQualityNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "designQualityNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "unusedLinkedAssetsNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "unusedLinkedAssetNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "gameJuiceNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameJuiceNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "gameReviewNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameReviewNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "assetSculptNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "assetSculptNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "adherenceNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "adherenceNudges",
        dropBlank: drop,
        refund: "decrement",
      });
    case "searchWander":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "searchWanderNudges",
        refund: "decrement",
      });
    case "verifyNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "verifyNudges",
        refund: "decrement",
      });
    case "redVerifyNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "redVerifyNudges",
        refund: "decrement",
      });
    case "reviewRouting":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "reviewRoutingNudges",
        refund: "decrement",
      });
    case "reviewVerdictNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "reviewVerdictNudges",
        refund: "decrement",
      });
    case "fillEmpty":
      return { loop: "break", fillEmpty: true };
    case "stop":
      return { loop: "break", steerThenContinue: true };
    default:
      return null;
  }
}

/**
 * Native tool-round continue. Plain continue with usedAllRounds falls through. A nudge
 * switched off by `LOCUS_NUDGES_OFF` falls through to the next model round instead.
 */
export function planToolNudge(
  decision: AfterToolDecision,
  ctx: TurnNudgePromptCtx,
): PlannedTurnNudge | null {
  const planned = planToolNudgeRaw(decision, ctx);
  if (!planned?.nudge || !nudgeOff(planned.nudge, ctx)) return planned;
  const usedAllRounds = decision.kind === "continue" && decision.usedAllRounds;
  return { loop: "fallthrough", ...(usedAllRounds ? { usedAllRounds: true } : {}) };
}

function planToolNudgeRaw(
  decision: AfterToolDecision,
  ctx: TurnNudgePromptCtx,
): PlannedTurnNudge | null {
  switch (decision.kind) {
    case "canvasDone":
      return { loop: "break", canvasMutated: true };
    case "canvasIncompleteNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "canvasIncompleteNudges",
        refund: "slot",
      });
    case "gameUnplayableNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameUnplayableNudges",
        refund: "slot",
      });
    case "unusedLinkedAssetsNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "unusedLinkedAssetNudges",
        refund: "slot",
      });
    case "designQualityNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "designQualityNudges",
        refund: "slot",
      });
    case "gameJuiceNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameJuiceNudges",
        refund: "slot",
      });
    case "gameReviewNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameReviewNudges",
        refund: "slot",
      });
    case "assetSculptNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "assetSculptNudges",
        refund: "slot",
      });
    case "gamePlaywrightNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gamePlaywrightNudges",
        refund: "slot",
      });
    case "gameWipeNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameWipeNudges",
        refund: "slot",
      });
    case "gameWipeRestore":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "gameWipeNudges",
        restoreWiped: true,
        breakIfWipeMax: true,
        refund: "slot",
      });
    case "designMutateNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "designMutateNudges",
        refund: "slot",
      });
    case "adherenceNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "adherenceNudges",
        refund: "slot",
      });
    case "verifyNudge":
      return withPrompt(decision.kind, ctx, {
        loop: "continue",
        bump: "verifyNudges",
        refund: "slot",
      });
    case "budgetStop":
      return { loop: "break", budgetMessage: decision.message };
    case "continue":
      if (decision.reviewRouting) {
        return withPrompt("reviewRouting", ctx, {
          loop: "continue",
          bump: "reviewRoutingNudges",
          refund: "slot",
        });
      }
      if (decision.opsRouting) {
        return withPrompt("opsRouting", ctx, {
          loop: "continue",
          bump: "opsRoutingNudges",
          refund: "slot",
        });
      }
      if (decision.searchWander) {
        return withPrompt("searchWander", ctx, {
          loop: "continue",
          bump: "searchWanderNudges",
          refund: "slot",
        });
      }
      if (decision.selfCorrect) {
        return withPrompt(
          "selfCorrect",
          {
            ...ctx,
            selfCorrectError: decision.selfCorrect.error,
            selfCorrectName: decision.selfCorrect.name,
          },
          {
            loop: "continue",
            bump: "selfCorrects",
            refund: "slot",
          },
        );
      }
      return {
        loop: "fallthrough",
        ...(decision.usedAllRounds ? { usedAllRounds: true } : {}),
      };
    default:
      return null;
  }
}

export type HiddenNudgePorts = {
  traces: Pick<SessionTraceLog, "write">;
  appendMessage: (sessionId: string, message: ChatMessage) => Promise<unknown>;
  now: () => string;
  dropAssistantMessage?: (sessionId: string, replyId: string) => Promise<void>;
};

/** Bump counters, drop a blank reply, write the hidden nudge. */
export async function applyPlannedNudge(
  ports: HiddenNudgePorts,
  planned: PlannedTurnNudge,
  state: {
    sessionId: string;
    turnId: string;
    round: number;
    replyId: string;
    replyHasThinking: boolean;
    counts: TurnNudgeCounts;
  },
): Promise<void> {
  if (planned.bump) state.counts[planned.bump] += 1;
  if (planned.dropBlank && !state.replyHasThinking) {
    await ports.dropAssistantMessage?.(state.sessionId, state.replyId);
  }
  if (planned.prompt && planned.name) {
    await applyHiddenNudge(ports, {
      sessionId: state.sessionId,
      turnId: state.turnId,
      round: state.round,
      name: planned.name,
      prompt: planned.prompt,
      trace: planned.trace,
      nudge: planned.nudge,
    });
  }
}

/** Trace + hidden system message for a Turn nudge. */
export async function applyHiddenNudge(
  ports: HiddenNudgePorts,
  input: {
    sessionId: string;
    turnId: string;
    round: number;
    name: string;
    prompt: string;
    trace?: boolean;
    /** Stable nudge id; defaults to `name`. */
    nudge?: string;
  },
): Promise<void> {
  if (input.trace !== false) {
    await ports.traces.write({
      t: ports.now(),
      kind: "selfCorrect",
      sessionId: input.sessionId,
      turnId: input.turnId,
      round: input.round,
      name: input.name,
      detail: input.prompt,
    });
  }
  await ports.appendMessage(input.sessionId, {
    id: randomUUID(),
    role: "system",
    content: input.prompt,
    hidden: true,
    nudge: input.nudge ?? input.name,
    createdAt: ports.now(),
  });
}

/** CLI continue nudge, or undefined when there is none or it is switched off. */
export function cliNudgeFromDecision(
  decision: AfterCliDecision,
  ctx: TurnNudgePromptCtx,
): (TurnNudgePrompt & { nudge?: string }) | undefined {
  const mapped =
    decision.kind === "selfCorrect"
      ? turnNudgePrompt("selfCorrect", { ...ctx, selfCorrectError: decision.error })
      : turnNudgePrompt(decision.kind, ctx);
  const nudge = turnNudgeId(decision.kind, mapped);
  if (!mapped || nudgeOff(nudge, ctx)) return undefined;
  return { ...mapped, nudge };
}

/** True when `LOCUS_NUDGES_OFF` (or `ctx.nudgesOff`) switches this nudge kind off. */
export function turnNudgeKindOff(kind: string, ctx: TurnNudgePromptCtx): boolean {
  return nudgeOff(turnNudgeId(kind, turnNudgePrompt(kind, ctx)), ctx);
}

export { MAX_CANVAS_NUDGES };
