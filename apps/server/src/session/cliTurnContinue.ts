import type { AgentSession, ChatMessage } from "@locus/shared";
import {
  MAX_CANVAS_NUDGES,
  canvasHtmlIncomplete,
  canvasHtmlUnchanged,
  canvasLooksWiped,
  gameFollowUpMissingFromCanvas,
  isAssetSession,
  isCodingLoopSession,
  isDesignSession,
  isGameSession,
  isOpsProgressTool,
  isWorkspaceSearchTool,
  lastUserMessage,
  looksGenericDesign,
  looksHostFallbackCanvas,
  pickFixableFailure,
  looksLikeOpsPrompt,
  looksLikeUnusedLinkedAssets,
  looksPlayableGame,
  looksDryGame,
  looksPlaceholderAsset,
  looksUnwiredAsset,
  parseReviewSessionVerdict,
  shouldApplyReviewVerdict,
  turnUserPrompt,
  wroteAgentCanvas,
  codingTurnVerifyFlags,
  foldCodingVerifyFlags,
  forgeToolNameFromCall,
  isReviewProgressTool,
  sawNoRepoAttached,
} from "@locus/shared";
import {
  assetPlaywrightFailed,
  bumpCliCounters,
  calledFakeAssetPlaytest,
  calledFakeGamePlaytest,
  calledHudOnlyGamePlaytest,
  calledPlaywright,
  decideAfterCliRound,
  wroteLiveCanvas,
  type CliRoundCounters,
} from "./agentTurn.js";
import type { SessionTraceLog } from "./traces.js";
import {
  applyHiddenNudge,
  cliNudgeFromDecision,
  turnNudgeKindOff,
  turnNudgePrompt,
} from "./turnNudge.js";

export type CliTurnContinueInput = CliRoundCounters & {
  sessionId: string;
  replyId: string;
  abort: AbortController;
  turnId: string;
  round: number;
  planTurn: boolean;
  designing: boolean;
  reviewing: boolean;
  messages: ChatMessage[];
  traceNudges?: boolean;
  mutatedThisTurn: boolean;
  verifiedThisTurn: boolean;
  wroteCanvasThisTurn: boolean;
  calledPlaywrightThisTurn: boolean;
};

export type CliTurnContinueResult =
  | { stop: true }
  | ({ stop: false; prompt: string; wroteCanvasThisTurn: boolean } & CliRoundCounters);

export type CliTurnContinuePorts = {
  require: (sessionId: string) => Promise<AgentSession>;
  /** The repo's own verify commands, so `make check` counts as verifying like in model turns. */
  codingVerifyOptions?: (session: AgentSession) => Promise<{ verifyCommands: string[] }>;
  hasSteerAfter: (sessionId: string, replyId: string) => Promise<boolean>;
  flushStreaming: (sessionId: string) => Promise<void>;
  readCanvas: (sessionId: string) => Promise<{ html: string | null }>;
  recoverCanvas: (sessionId: string) => Promise<boolean>;
  restoreWipedCanvas: (sessionId: string) => Promise<unknown>;
  rememberGoodStudioCanvas: (sessionId: string, html: string) => void;
  leftoverAdherenceNudge: (
    session: AgentSession,
    html: string | null,
  ) => Promise<string | undefined>;
  /** index.html plus the local scripts it boots (game.js). Defaults to the canvas alone. */
  gameSource?: (sessionId: string, html: string | null) => Promise<string | null>;
  /** Game review of the live canvas and this turn's latest playtest. */
  studioGameReview?: (
    session: AgentSession,
    html: string | null,
  ) => Promise<{ detail: string; review: { blocking: string[] } } | undefined>;
  studioIterateUnchanged: (input: {
    isGame: boolean;
    isAsset: boolean;
    isDesign: boolean;
    userText: string | undefined;
    html: string | null | undefined;
    sessionId: string;
  }) => boolean;
  prefixPrompt: (
    sessionId: string,
    prompt: string,
    planTurn: boolean,
    turnId: string,
  ) => Promise<string>;
  appendMessage: (sessionId: string, message: ChatMessage) => Promise<unknown>;
  gameCanvasBaseline: (sessionId: string) => string | undefined;
  traces: Pick<SessionTraceLog, "write">;
  now: () => string;
};

function keepGoing(
  counters: CliRoundCounters,
  prompt: string,
  wroteCanvasThisTurn: boolean,
): Exclude<CliTurnContinueResult, { stop: true }> {
  return { stop: false, prompt, ...counters, wroteCanvasThisTurn };
}

/** Shared CLI Turn continue: steer, canvas recover, studio nudges. */
export async function continueAfterCliRound(
  ports: CliTurnContinuePorts,
  input: CliTurnContinueInput,
): Promise<CliTurnContinueResult> {
  if (input.abort.signal.aborted) return { stop: true };
  const continuePrompt = (prompt: string) =>
    ports.prefixPrompt(input.sessionId, prompt, input.planTurn, input.turnId);
  const counters: CliRoundCounters = {
    canvasNudges: input.canvasNudges,
    canvasIncompleteNudges: input.canvasIncompleteNudges,
    reviewVerdictNudges: input.reviewVerdictNudges,
    gameWipeNudges: input.gameWipeNudges,
    gameUnplayableNudges: input.gameUnplayableNudges,
    gamePlaywrightNudges: input.gamePlaywrightNudges,
    designMutateNudges: input.designMutateNudges,
    unusedLinkedAssetNudges: input.unusedLinkedAssetNudges,
    searchWanderNudges: input.searchWanderNudges,
    verifyNudges: input.verifyNudges,
    redVerifyNudges: input.redVerifyNudges,
    opsRoutingNudges: input.opsRoutingNudges,
    reviewRoutingNudges: input.reviewRoutingNudges,
    selfCorrects: input.selfCorrects,
    designQualityNudges: input.designQualityNudges,
    gameJuiceNudges: input.gameJuiceNudges,
    assetSculptNudges: input.assetSculptNudges,
    adherenceNudges: input.adherenceNudges,
    gameReviewNudges: input.gameReviewNudges ?? 0,
  };
  if (await ports.hasSteerAfter(input.sessionId, input.replyId)) {
    const index = input.messages.findIndex((message) => message.id === input.replyId);
    const steers = input.messages
      .slice(index + 1)
      .filter((message) => message.role === "user" && message.content.trim());
    const next = steers[steers.length - 1]?.content.trim();
    if (!next) return { stop: true };
    return keepGoing(counters, await continuePrompt(next), input.wroteCanvasThisTurn);
  }
  await ports.flushStreaming(input.sessionId);
  const live = await ports.require(input.sessionId);
  const isGame = isGameSession(live);
  const isAsset = isAssetSession(live);
  let canvasHtml =
    input.designing && !input.planTurn
      ? (await ports.readCanvas(input.sessionId).catch(() => ({ html: null }))).html
      : null;
  let canvasEmpty = input.designing && !input.planTurn && !canvasHtml?.trim();
  const recoveredCanvas = canvasEmpty ? await ports.recoverCanvas(input.sessionId) : false;
  if (recoveredCanvas) {
    canvasHtml = (await ports.readCanvas(input.sessionId).catch(() => ({ html: null }))).html;
    canvasEmpty = input.designing && !input.planTurn && !canvasHtml?.trim();
  }
  const canvasIncomplete = input.designing && !input.planTurn && canvasHtmlIncomplete(canvasHtml);
  const gameHtml =
    isGame && ports.gameSource
      ? await ports.gameSource(input.sessionId, canvasHtml).catch(() => canvasHtml)
      : canvasHtml;
  const gameReview =
    isGame && !input.planTurn && ports.studioGameReview
      ? await ports.studioGameReview(live, canvasHtml).catch(() => undefined)
      : undefined;
  const reply = input.messages.find((message) => message.id === input.replyId);
  const toolCalls = reply?.toolCalls ?? [];
  const wroteCanvas = wroteLiveCanvas(toolCalls) || recoveredCanvas;
  const wroteThisTurn = input.wroteCanvasThisTurn || wroteCanvas;
  const calledLivePlaywright =
    calledPlaywright(toolCalls) &&
    !(isAsset && calledFakeAssetPlaytest(toolCalls)) &&
    !(isGame && calledHudOnlyGamePlaytest(toolCalls));
  const user = lastUserMessage(live.messages);
  const failed = pickFixableFailure(toolCalls);
  const adherenceDetail =
    input.designing && !isGame && !isAsset
      ? await ports.leftoverAdherenceNudge(live, canvasHtml)
      : undefined;
  const codingFlags = foldCodingVerifyFlags(
    toolCalls,
    { mutated: input.mutatedThisTurn, verified: input.verifiedThisTurn },
    isCodingLoopSession(live)
      ? await ports.codingVerifyOptions?.(live).catch(() => undefined)
      : undefined,
  );
  const decision = decideAfterCliRound({
    aborted: false,
    isDesign: input.designing,
    planTurn: input.planTurn,
    canvasEmpty,
    canvasIncomplete,
    recoveredCanvas: recoveredCanvas && canvasEmpty,
    canvasNudges: input.canvasNudges,
    canvasIncompleteNudges: input.canvasIncompleteNudges,
    isReview: input.reviewing,
    hasVerdict: Boolean(parseReviewSessionVerdict(input.messages)),
    applyThisTurn: shouldApplyReviewVerdict(input.messages),
    reviewVerdictNudges: input.reviewVerdictNudges,
    isGame,
    isAsset,
    wroteCanvas: input.wroteCanvasThisTurn || wroteCanvas,
    gameUnplayable: isGame && !looksPlayableGame(gameHtml),
    assetUnwired: isAsset && looksUnwiredAsset(canvasHtml),
    calledPlaywright: input.calledPlaywrightThisTurn || calledLivePlaywright,
    playwrightFailed: isAsset && assetPlaywrightFailed(toolCalls),
    fakePlaytest:
      calledFakeGamePlaytest(toolCalls) ||
      (isAsset && calledFakeAssetPlaytest(toolCalls)) ||
      (isGame && calledHudOnlyGamePlaytest(toolCalls)),
    canvasWiped:
      (isGame || isAsset) &&
      canvasLooksWiped(ports.gameCanvasBaseline(input.sessionId), canvasHtml),
    canvasUnchanged:
      (isGame || isAsset) &&
      canvasHtmlUnchanged(ports.gameCanvasBaseline(input.sessionId), canvasHtml),
    followUpMissing: isGame && gameFollowUpMissingFromCanvas(user?.content, canvasHtml),
    iterateUnchanged: ports.studioIterateUnchanged({
      isGame,
      isAsset,
      isDesign: isDesignSession(live) && !isGame && !isAsset,
      userText: turnUserPrompt(live.messages) ?? user?.content,
      html: canvasHtml,
      sessionId: input.sessionId,
    }),
    gameWipeNudges: input.gameWipeNudges,
    gameUnplayableNudges: input.gameUnplayableNudges,
    gamePlaywrightNudges: input.gamePlaywrightNudges,
    designMutateNudges: input.designMutateNudges,
    unusedLinkedAssets: looksLikeUnusedLinkedAssets(
      isGame ? gameHtml : canvasHtml,
      (live.assetRefs ?? []).map((row) => row.slug),
    ),
    unusedLinkedAssetNudges: input.unusedLinkedAssetNudges,
    isCoding: isCodingLoopSession(live),
    namedOps: looksLikeOpsPrompt(user?.content ?? ""),
    calledOps: toolCalls.some((call) => isOpsProgressTool(call.name)),
    calledReview: toolCalls.some(
      (call) =>
        isReviewProgressTool(call.name) || isReviewProgressTool(forgeToolNameFromCall(call)),
    ),
    forgeUnavailable: sawNoRepoAttached(toolCalls),
    // A CLI round is a whole agent run with many tool calls, so count its search calls rather
    // than search-only rounds as the model loop does.
    searchPrompt: turnUserPrompt(live.messages) ?? user?.content ?? "",
    searchRounds: wroteAgentCanvas(toolCalls)
      ? 0
      : toolCalls.filter((call) => isWorkspaceSearchTool(call.name, call.arguments)).length,
    mutatedThisTurn: codingFlags.mutated,
    verifiedThisTurn: codingFlags.verified,
    // Red/green follows the whole turn: a CLI reply can carry many tool calls across rounds.
    verifyFailedThisTurn:
      codingFlags.verified && codingTurnVerifyFlags(input.messages).verifyFailed,
    searchWanderNudges: input.searchWanderNudges,
    verifyNudges: input.verifyNudges,
    redVerifyNudges: input.redVerifyNudges,
    opsRoutingNudges: input.opsRoutingNudges,
    reviewRoutingNudges: input.reviewRoutingNudges,
    selfCorrects: input.selfCorrects,
    fixableFailure: failed?.error
      ? { name: failed.name, id: failed.id, error: failed.error }
      : undefined,
    genericDesign: input.designing && !isGame && !isAsset && looksGenericDesign(canvasHtml),
    hostFallback: input.designing && looksHostFallbackCanvas(canvasHtml),
    designQualityNudges: input.designQualityNudges,
    dryGame: isGame && looksDryGame(gameHtml),
    gameJuiceNudges: input.gameJuiceNudges,
    gameReviewIssues: Boolean(gameReview),
    gameReviewBlocking: Boolean(gameReview?.review.blocking.length),
    gameReviewNudges: input.gameReviewNudges ?? 0,
    placeholderAsset: isAsset && looksPlaceholderAsset(canvasHtml),
    assetSculptNudges: input.assetSculptNudges,
    adherenceIssues: Boolean(adherenceDetail),
    adherenceNudges: input.adherenceNudges,
  });
  if (
    (isGame || isAsset) &&
    canvasHtml &&
    !canvasLooksWiped(ports.gameCanvasBaseline(input.sessionId), canvasHtml)
  ) {
    ports.rememberGoodStudioCanvas(input.sessionId, canvasHtml);
  }
  const nudgeCtx = {
    isAsset,
    isDesign: isDesignSession(live) && !isGame && !isAsset,
    hostFallback: looksHostFallbackCanvas(canvasHtml),
    unusedSlugs: (live.assetRefs ?? []).map((row) => row.slug),
    adherenceDetail,
    gameReviewDetail: gameReview?.detail,
  };
  if (decision.kind === "gameWipeRestore" && !turnNudgeKindOff(decision.kind, nudgeCtx)) {
    await ports.restoreWipedCanvas(input.sessionId);
    const next = bumpCliCounters(counters, decision.kind);
    const mapped = turnNudgePrompt("gameWipeRestore", nudgeCtx);
    if (input.traceNudges && mapped) {
      await applyHiddenNudge(ports, {
        sessionId: input.sessionId,
        turnId: input.turnId,
        round: input.round,
        name: mapped.name,
        prompt: mapped.prompt,
      });
    }
    if (next.gameWipeNudges >= MAX_CANVAS_NUDGES) return { stop: true };
    return keepGoing(next, await continuePrompt(mapped?.prompt ?? ""), wroteThisTurn);
  }
  if (decision.kind === "canvasRecovered" || decision.kind === "stop") return { stop: true };
  const cliNudge = cliNudgeFromDecision(decision, nudgeCtx);
  if (cliNudge) {
    if (input.traceNudges) {
      if (decision.kind === "reviewVerdictNudge") {
        await ports.traces.write({
          t: ports.now(),
          kind: "selfCorrect",
          sessionId: input.sessionId,
          turnId: input.turnId,
          round: input.round,
          name: cliNudge.name,
          detail: cliNudge.prompt,
        });
      } else {
        await applyHiddenNudge(ports, {
          sessionId: input.sessionId,
          turnId: input.turnId,
          round: input.round,
          name: cliNudge.name,
          prompt: cliNudge.prompt,
          nudge: cliNudge.nudge,
        });
      }
    }
    return keepGoing(
      bumpCliCounters(counters, decision.kind),
      await continuePrompt(cliNudge.prompt),
      wroteThisTurn,
    );
  }
  return { stop: true };
}
