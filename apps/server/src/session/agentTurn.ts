import type { ExtraToolDef, ToolCall } from "@locus/shared";
import {
  parallelToolBatches,
  ASK_USER_TOOL,
  REQUEST_INTEGRATION_TOOL,
  DESIGN_CANVAS_PATH,
  DOCKER_SWARM_TOOL,
  HOST_SESSIONS_TOOL,
  MAX_SELF_CORRECTS_PER_TURN,
  READ_SKILL_TOOL,
  WORKFLOW_TOOLS,
  REMEMBER_TOOL,
  SUBSCRIBE_TOOL,
  UNSUBSCRIBE_TOOL,
  BRAIN_BRIEF_TOOL,
  BRAIN_READ_TOOLS,
  RUNTIME_TOOLS,
  CODE_INTEL_READ_TOOLS,
  CODE_RENAME_TOOL,
  WEBSEARCH_TOOL,
  canonicalToolName,
  htmlDocumentFromText,
  isDesignCanvasPath,
  looksLikeFakeGamePlaytest,
  looksLikeHudOnlyAssetPlaytest,
  looksLikeHudOnlyGamePlaytest,
  playwrightReportFailed,
  writeBodyFromToolArgs,
  stripHtmlDocumentFromChat,
  isMcpDiscoveryToolName,
  isPlanReadTool,
  isSpawnAgentToolName,
  isCreateAgentToolName,
  isRepoMapToolName,
  parseUnifiedDiff,
  planExecCommandsAreSafe,
  shouldNudgeMissingReviewVerdict,
  shouldNudgeOpsRouting,
  shouldNudgeReviewRouting,
  shouldNudgeSearchWander,
  shouldNudgeRedVerify,
  shouldNudgeVerify,
} from "@locus/shared";
import { extractEmbeddedToolCalls } from "@locus/providers";
import type { ToolResult } from "@locus/guest-agent";
import { pickStudioContinue, wantsCanvasQuality } from "./studioContinue.js";

export type AfterModelObservation = {
  toolCallCount: number;
  hasText: boolean;
  planTurn: boolean;
  stopped: boolean;
  emptyRetries: number;
  isDesign: boolean;
  guestReady: boolean;
  canvasEmpty: boolean;
  canvasIncomplete: boolean;
  canvasNudges: number;
  canvasIncompleteNudges: number;
  canvasMutatedThisTurn: boolean;
  designMutateNudges: number;
  isGame?: boolean;
  isAsset?: boolean;
  isReview?: boolean;
  hasReviewVerdict?: boolean;
  applyReviewVerdict?: boolean;
  reviewVerdictNudges?: number;
  calledReview?: boolean;
  forgeUnavailable?: boolean;
  reviewRoutingNudges?: number;
  isCoding?: boolean;
  mutatedThisTurn?: boolean;
  verifiedThisTurn?: boolean;
  verifyNudges?: number;
  /** The last test run this turn failed and nothing was edited after it. */
  verifyFailedThisTurn?: boolean;
  redVerifyNudges?: number;
  namedOps?: boolean;
  searchRounds?: number;
  searchPrompt?: string;
  searchWanderNudges?: number;
  calledPlaywrightThisTurn?: boolean;
  gamePlaywrightNudges?: number;
  genericDesign?: boolean;
  hostFallback?: boolean;
  designQualityNudges?: number;
  dryGame?: boolean;
  gameJuiceNudges?: number;
  gameReviewIssues?: boolean;
  gameReviewBlocking?: boolean;
  gameReviewNudges?: number;
  placeholderAsset?: boolean;
  assetSculptNudges?: number;
  adherenceIssues?: boolean;
  adherenceNudges?: number;
  unusedLinkedAssets?: boolean;
  unusedLinkedAssetNudges?: number;
  gameUnplayable?: boolean;
  assetUnwired?: boolean;
  gameUnplayableNudges?: number;
};

export type AfterModelDecision =
  | { kind: "retryEmpty" }
  | { kind: "canvasNudge"; dropBlank: boolean }
  | { kind: "canvasIncompleteNudge"; dropBlank: boolean }
  | { kind: "designMutateNudge"; dropBlank: boolean }
  | { kind: "reviewVerdictNudge" }
  | { kind: "reviewRouting" }
  | { kind: "designLookNudge"; dropBlank: boolean }
  | { kind: "designQualityNudge"; dropBlank: boolean }
  | { kind: "gameUnplayableNudge"; dropBlank: boolean }
  | { kind: "gameJuiceNudge"; dropBlank: boolean }
  | { kind: "gameReviewNudge"; dropBlank: boolean }
  | { kind: "assetSculptNudge"; dropBlank: boolean }
  | { kind: "unusedLinkedAssetsNudge"; dropBlank: boolean }
  | { kind: "adherenceNudge"; dropBlank: boolean }
  | { kind: "searchWander" }
  | { kind: "verifyNudge" }
  | { kind: "redVerifyNudge" }
  | { kind: "fillEmpty" }
  | { kind: "stop" }
  | { kind: "runTools" };

export type AfterToolObservation = {
  isDesign: boolean;
  isGame?: boolean;
  isAsset?: boolean;
  wroteCanvas: boolean;
  canvasIncomplete: boolean;
  canvasIncompleteNudges: number;
  gameUnplayable?: boolean;
  gameUnplayableNudges?: number;
  assetUnwired?: boolean;
  calledPlaywright?: boolean;
  fakePlaytest?: boolean;
  gamePlaywrightNudges?: number;
  canvasWiped?: boolean;
  gameWipeNudges?: number;
  hasToolError: boolean;
  planTurn: boolean;
  stopped: boolean;
  budgetOk: boolean;
  budgetMessage: string;
  selfCorrects: number;
  fixableFailure?: { name: string; id: string; error: string };
  lastRound: boolean;
  namedOps?: boolean;
  calledOps?: boolean;
  searchRounds?: number;
  searchPrompt?: string;
  opsRoutingNudges?: number;
  adherenceIssues?: boolean;
  adherenceNudges?: number;
  isReview?: boolean;
  calledReview?: boolean;
  forgeUnavailable?: boolean;
  applyThisTurn?: boolean;
  reviewRoutingNudges?: number;
  unusedLinkedAssets?: boolean;
  unusedLinkedAssetNudges?: number;
  canvasUnchanged?: boolean;
  followUpMissing?: boolean;
  iterateUnchanged?: boolean;
  designMutateNudges?: number;
  isCoding?: boolean;
  mutatedThisTurn?: boolean;
  verifiedThisTurn?: boolean;
  verifyNudges?: number;
  searchWanderNudges?: number;
  genericDesign?: boolean;
  hostFallback?: boolean;
  designQualityNudges?: number;
  dryGame?: boolean;
  gameJuiceNudges?: number;
  gameReviewIssues?: boolean;
  gameReviewBlocking?: boolean;
  gameReviewNudges?: number;
  placeholderAsset?: boolean;
  assetSculptNudges?: number;
};

export type AfterToolDecision =
  | { kind: "canvasDone" }
  | { kind: "canvasIncompleteNudge" }
  | { kind: "gameUnplayableNudge" }
  | { kind: "gamePlaywrightNudge" }
  | { kind: "gameWipeNudge" }
  | { kind: "gameWipeRestore" }
  | { kind: "designMutateNudge" }
  | { kind: "designQualityNudge" }
  | { kind: "gameJuiceNudge" }
  | { kind: "gameReviewNudge" }
  | { kind: "assetSculptNudge" }
  | { kind: "unusedLinkedAssetsNudge" }
  | { kind: "budgetStop"; message: string }
  | { kind: "adherenceNudge" }
  | { kind: "verifyNudge" }
  | {
      kind: "continue";
      selfCorrect?: { name: string; id: string; error: string };
      opsRouting?: boolean;
      reviewRouting?: boolean;
      searchWander?: boolean;
      usedAllRounds: boolean;
    };

/** Round-control policy after the model streams. Steer-after-reply stays on the adapter. */
export function decideAfterModelRound(obs: AfterModelObservation): AfterModelDecision {
  const blank = obs.toolCallCount === 0 && !obs.hasText;
  if (blank && !obs.planTurn && !obs.stopped && obs.emptyRetries < 2) {
    return { kind: "retryEmpty" };
  }
  const studio = pickStudioContinue({ source: "model", ...obs });
  if (studio) return { kind: studio, dropBlank: blank } as AfterModelDecision;
  if (
    obs.toolCallCount === 0 &&
    !obs.planTurn &&
    !obs.stopped &&
    shouldNudgeSearchWander({
      prompt: obs.searchPrompt,
      isCoding: Boolean(obs.isCoding),
      mutated: Boolean(obs.mutatedThisTurn),
      verified: Boolean(obs.verifiedThisTurn),
      namedOps: Boolean(obs.namedOps),
      isReview: Boolean(obs.isReview),
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.searchWanderNudges ?? 0,
    })
  ) {
    return { kind: "searchWander" };
  }
  if (
    obs.toolCallCount === 0 &&
    !obs.planTurn &&
    !obs.stopped &&
    shouldNudgeVerify({
      isCoding: Boolean(obs.isCoding),
      mutated: Boolean(obs.mutatedThisTurn),
      verified: Boolean(obs.verifiedThisTurn),
      nudges: obs.verifyNudges ?? 0,
    })
  ) {
    return { kind: "verifyNudge" };
  }
  if (
    obs.toolCallCount === 0 &&
    shouldNudgeRedVerify({
      isCoding: Boolean(obs.isCoding),
      verified: Boolean(obs.verifiedThisTurn),
      verifyFailed: Boolean(obs.verifyFailedThisTurn),
      nudges: obs.redVerifyNudges ?? 0,
      planTurn: obs.planTurn,
      stopped: obs.stopped,
    })
  ) {
    return { kind: "redVerifyNudge" };
  }
  if (
    obs.toolCallCount === 0 &&
    Boolean(obs.hasText) &&
    !obs.planTurn &&
    !obs.stopped &&
    shouldNudgeReviewRouting({
      isReview: Boolean(obs.isReview),
      calledReview: Boolean(obs.calledReview),
      forgeUnavailable: obs.forgeUnavailable,
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.reviewRoutingNudges ?? 0,
      applyThisTurn: obs.applyReviewVerdict,
      toolCallCount: obs.toolCallCount,
    })
  ) {
    return { kind: "reviewRouting" };
  }
  if (blank && !obs.planTurn && !obs.stopped) {
    if (missingReviewVerdict(obs)) return { kind: "reviewVerdictNudge" };
    return { kind: "fillEmpty" };
  }
  if (obs.stopped || obs.toolCallCount === 0) {
    if (missingReviewVerdict(obs)) return { kind: "reviewVerdictNudge" };
    return { kind: "stop" };
  }
  return { kind: "runTools" };
}

function missingReviewVerdict(obs: AfterModelObservation): boolean {
  return shouldNudgeMissingReviewVerdict({
    isReview: Boolean(obs.isReview),
    hasVerdict: Boolean(obs.hasReviewVerdict),
    applyThisTurn: obs.isReview ? obs.applyReviewVerdict !== false : false,
    nudges: obs.reviewVerdictNudges ?? 0,
    planTurn: obs.planTurn,
    stopped: obs.stopped,
  });
}

/** Round-control policy after tools finish. */
export function decideAfterToolRound(obs: AfterToolObservation): AfterToolDecision {
  const studio = pickStudioContinue({ source: "tool", ...obs });
  if (studio) return { kind: studio } as AfterToolDecision;
  if (!obs.budgetOk) return { kind: "budgetStop", message: obs.budgetMessage };
  if (
    shouldNudgeVerify({
      isCoding: Boolean(obs.isCoding),
      mutated: Boolean(obs.mutatedThisTurn),
      verified: Boolean(obs.verifiedThisTurn),
      nudges: obs.verifyNudges ?? 0,
      planTurn: obs.planTurn,
      stopped: obs.stopped,
    })
  ) {
    return { kind: "verifyNudge" };
  }
  const reviewRouting = shouldNudgeReviewRouting({
    isReview: Boolean(obs.isReview),
    calledReview: Boolean(obs.calledReview),
    forgeUnavailable: obs.forgeUnavailable,
    searchRounds: obs.searchRounds ?? 0,
    nudges: obs.reviewRoutingNudges ?? 0,
    planTurn: obs.planTurn,
    stopped: obs.stopped,
    applyThisTurn: obs.applyThisTurn,
  });
  const opsRouting =
    !reviewRouting &&
    shouldNudgeOpsRouting({
      named: Boolean(obs.namedOps),
      calledOps: Boolean(obs.calledOps),
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.opsRoutingNudges ?? 0,
      planTurn: obs.planTurn,
      stopped: obs.stopped,
    });
  const searchWander =
    !reviewRouting &&
    !opsRouting &&
    shouldNudgeSearchWander({
      prompt: obs.searchPrompt,
      isCoding: Boolean(obs.isCoding),
      mutated: Boolean(obs.mutatedThisTurn),
      verified: Boolean(obs.verifiedThisTurn),
      namedOps: Boolean(obs.namedOps),
      isReview: Boolean(obs.isReview),
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.searchWanderNudges ?? 0,
      planTurn: obs.planTurn,
      stopped: obs.stopped,
    });
  const selfCorrect =
    !reviewRouting &&
    !opsRouting &&
    !searchWander &&
    !obs.planTurn &&
    !obs.stopped &&
    obs.selfCorrects < MAX_SELF_CORRECTS_PER_TURN &&
    obs.fixableFailure
      ? obs.fixableFailure
      : undefined;
  return {
    kind: "continue",
    selfCorrect,
    ...(opsRouting ? { opsRouting: true } : {}),
    ...(reviewRouting ? { reviewRouting: true } : {}),
    ...(searchWander ? { searchWander: true } : {}),
    usedAllRounds: obs.lastRound,
  };
}

/** Last-round after-tool notes would inject then the for-loop would exit. Refund so the model sees them. */
export function refundLastRoundSlot(round: number, maxRounds: number | null | undefined): number {
  if (maxRounds != null && round === maxRounds - 1) return round - 1;
  return round;
}

export { canonicalToolName };

function canvasToolRejected(call: ToolCall): boolean {
  if (call.error) return true;
  const result = typeof call.result === "string" ? call.result : "";
  return /changed on disk/i.test(result);
}

export function wroteLiveCanvas(calls: ToolCall[]): boolean {
  return calls.some((call) => {
    if (canvasToolRejected(call)) return false;
    const name = canonicalToolName(call.name);
    const args = call.arguments ?? {};
    const path =
      (typeof args.path === "string" && args.path) ||
      (typeof args.target_file === "string" && args.target_file) ||
      "";
    if (name === "file_write") return isDesignCanvasPath(path);
    if (name !== "apply_patch") return false;
    const patch = typeof args.patch === "string" ? args.patch : "";
    if (parseUnifiedDiff(patch).some((file) => isDesignCanvasPath(file.path))) return true;
    const body = writeBodyFromToolArgs(args);
    return Boolean(isDesignCanvasPath(path) && body?.trim());
  });
}

export function calledPlaywright(calls: ToolCall[]): boolean {
  return calls.some((call) => {
    const name = canonicalToolName(call.name).replace(/^locus-/, "");
    if (name === "playwright" || /playwright/i.test(call.name)) return true;
    const nested = call.arguments?.name ?? call.arguments?.toolName ?? call.arguments?.tool;
    return typeof nested === "string" && /playwright/i.test(nested);
  });
}

export function assetPlaywrightFailed(calls: ToolCall[]): boolean {
  return calls.some((call) => {
    if (!calledPlaywright([call])) return false;
    if (call.error) return true;
    const result = typeof call.result === "string" ? call.result : "";
    return playwrightReportFailed(result);
  });
}

export function calledFakeGamePlaytest(calls: ToolCall[]): boolean {
  return calls.some((call) =>
    looksLikeFakeGamePlaytest({
      name: canonicalToolName(call.name),
      arguments: call.arguments,
      result: typeof call.result === "string" ? call.result : undefined,
    }),
  );
}

export function calledHudOnlyGamePlaytest(calls: ToolCall[]): boolean {
  const playwright = calls.filter((call) => calledPlaywright([call]));
  return (
    playwright.length > 0 &&
    playwright.every((call) =>
      looksLikeHudOnlyGamePlaytest({
        name: canonicalToolName(call.name),
        arguments: call.arguments,
      }),
    )
  );
}

export function calledFakeAssetPlaytest(calls: ToolCall[]): boolean {
  const playwright = calls.filter((call) => {
    const name = canonicalToolName(call.name).replace(/^locus-/, "");
    if (name === "playwright" || /playwright/i.test(call.name)) return true;
    const nested = call.arguments?.name ?? call.arguments?.toolName ?? call.arguments?.tool;
    return typeof nested === "string" && /playwright/i.test(nested);
  });
  return (
    playwright.length > 0 &&
    playwright.every((call) =>
      looksLikeHudOnlyAssetPlaytest({ name: call.name, arguments: call.arguments }),
    )
  );
}

export type ToolRoundPorts = {
  stop: () => boolean;
  stale: () => boolean;
  /**
   * `true` runs every call at once, `false` one by one. A function runs each consecutive group of
   * calls it accepts concurrently and the rest one by one, in order.
   */
  parallel: boolean | ((call: ToolCall) => boolean);
  now: () => string;
  priorResult: (callId: string) => Promise<string | undefined>;
  execute: (call: ToolCall) => Promise<ToolResult | undefined>;
  hooks: {
    start: (call: ToolCall) => Promise<void>;
    finish: (call: ToolCall, result: ToolResult) => Promise<void>;
  };
};

const UNFINISHED_TOOL = "Tool did not return a result";
const CANCELLED_TOOL = "Cancelled";

/** Fan-out one model round's tool calls. Plan/approval stay in the execute adapter. */
export async function runParentToolCalls(calls: ToolCall[], ports: ToolRoundPorts): Promise<void> {
  const settled = new Set<ToolCall>();
  let failure: unknown;
  const runCall = async (call: ToolCall): Promise<void> => {
    try {
      if (ports.stop() || ports.stale()) return;
      const prior = await ports.priorResult(call.id);
      if (prior != null) {
        call.result = prior;
        call.finishedAt = call.finishedAt ?? ports.now();
        settled.add(call);
        return;
      }
      await ports.hooks.start(call);
      const result = await ports.execute(call);
      if (ports.stale()) return;
      await ports.hooks.finish(call, result ?? unfinishedToolResult(ports.stop()));
      settled.add(call);
    } catch (err) {
      // One call's hook failing must not end the round while its siblings are still running.
      if (ports.stale() || settled.has(call)) return;
      const message = err instanceof Error ? err.message : String(err);
      try {
        await ports.hooks.finish(call, { ok: false, output: `Tool failed: ${message}` });
        settled.add(call);
      } catch {
        failure ??= err;
      }
    }
  };
  const batches =
    ports.parallel === true
      ? [calls]
      : ports.parallel === false
        ? calls.map((call) => [call])
        : parallelToolBatches(calls, ports.parallel);
  for (const batch of batches) {
    if (batch.length === 1) await runCall(batch[0]!);
    else await Promise.all(batch.map((call) => runCall(call)));
    if (ports.stop() || ports.stale()) break;
  }
  if (ports.stale()) return;
  for (const call of calls) {
    if (settled.has(call)) continue;
    try {
      await ports.hooks.finish(call, unfinishedToolResult(ports.stop()));
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

function unfinishedToolResult(cancelled: boolean): ToolResult {
  return { ok: false, output: cancelled ? CANCELLED_TOOL : UNFINISHED_TOOL };
}

export const PLAN_READONLY_REFUSAL =
  "Plan mode is read-only. Put this step on the checklist instead of mutating.";

export const PLAN_EXEC_REFUSAL =
  "Plan mode only allows tests and read-only exec (npm test, git diff, rg). Put mutating commands on the checklist.";

export function planToolRefusal(
  name: string,
  planTurn: boolean,
  args?: Record<string, unknown>,
): string | undefined {
  if (!planTurn) return undefined;
  if (name === "exec" || name === "powershell") {
    return planExecCommandsAreSafe(args) ? undefined : PLAN_EXEC_REFUSAL;
  }
  if (isPlanReadTool(name) || name === "repo_map") return undefined;
  return PLAN_READONLY_REFUSAL;
}

export type ParentToolKind = "planRefuse" | "approval" | "execute";

export function parentToolKind(
  name: string,
  opts: { planTurn: boolean; needsApproval: boolean; args?: Record<string, unknown> },
): ParentToolKind {
  if (planToolRefusal(name, opts.planTurn, opts.args)) return "planRefuse";
  if (opts.needsApproval) return "approval";
  return "execute";
}

export type ApprovalToolOutcome =
  | { kind: "refused"; approval: "denied"; result: ToolResult }
  | { kind: "answered"; approval: "approved"; result: ToolResult }
  | { kind: "run"; approval: "approved" };

export function approvalToolOutcome(input: {
  askUser: boolean;
  decision: string;
  answer?: string;
}): ApprovalToolOutcome {
  if (input.decision !== "approved") {
    // "Deny with note…" sends the operator's guidance; the model needs it to change course.
    const note = input.decision === "denied" ? input.answer?.trim() : undefined;
    const base = input.askUser
      ? "The operator declined to answer."
      : input.decision === "denied"
        ? "Denied by user"
        : "Cancelled";
    return {
      kind: "refused",
      approval: "denied",
      result: { ok: false, output: note ? `${base}. Operator's note: ${note}` : base },
    };
  }
  if (input.askUser) {
    return {
      kind: "answered",
      approval: "approved",
      result: { ok: true, output: input.answer?.trim() || "(no answer)" },
    };
  }
  return { kind: "run", approval: "approved" };
}

/** Extra tool calls implied by assistant text when the model skipped native tool_calls. */
export function impliedToolCallsFromReply(input: {
  planTurn: boolean;
  hasToolCalls: boolean;
  isDesign: boolean;
  guestReady: boolean;
  canvasEmpty?: boolean;
  content?: string;
}): Array<{ name: string; arguments: Record<string, unknown> }> {
  if (input.planTurn || input.hasToolCalls || !input.content) return [];
  const embedded = extractEmbeddedToolCalls(input.content);
  if (embedded.length) return embedded;
  if (input.isDesign && input.guestReady) {
    const html = htmlDocumentFromText(input.content);
    if (html)
      return [{ name: "file_write", arguments: { path: DESIGN_CANVAS_PATH, content: html } }];
  }
  return [];
}

/** Drop harvested page source from the assistant bubble once it is a canvas write. */
export function hideHarvestedCanvasChat(content: string, implied: Array<{ name: string }>): string {
  if (!implied.some((row) => row.name === "file_write")) return content;
  return stripHtmlDocumentFromChat(content);
}

export type ParentExtraToolsInput = {
  planTurn: boolean;
  isDesign: boolean;
  isProject?: boolean;
  isHost?: boolean;
  inSubagent: boolean;
  webSearch: boolean;
  hasSkills: boolean;
  allowAskUser: boolean;
  persistMemory?: boolean;
  offerBrain?: boolean;
  mcpTools: ExtraToolDef[];
  pluginTools?: ExtraToolDef[];
  /** Language-server lookups (code_definition / references / symbols / diagnostics). Default on. */
  codeIntel?: boolean;
  /** code_rename: only where edits are allowed and the host can write the workspace. Default on. */
  codeRename?: boolean;
};

/**
 * Advertise the non-MCP catalog once per turn so guest-ready / MCP connect
 * cannot bust the cached system prefix. MCP stays volatile.
 */
export function freezePromptTools<T extends { name: string }>(
  advertised: T[] | undefined,
  next: T[],
): { tools: T[]; advertised: T[] } {
  const catalog = next.filter((tool) => !tool.name.startsWith("mcp_"));
  const mcp = next.filter((tool) => tool.name.startsWith("mcp_"));
  const frozen = advertised ?? catalog;
  return { tools: [...frozen, ...mcp], advertised: frozen };
}

/**
 * Keep the tools JSON cache-stable for the turn. Guest-not-ready is enforced
 * at execute time; shrinking the advertised catalog busts Anthropic/OpenAI cache.
 */
export function cachedTurnAllowedTools(input: {
  planTurn: boolean;
  planToolNames: string[];
  sessionAllowedTools?: string[];
}): string[] | undefined {
  if (input.planTurn) return input.planToolNames;
  return input.sessionAllowedTools;
}

export function stablePromptExtraTools(input: ParentExtraToolsInput): ExtraToolDef[] {
  return parentExtraTools({
    ...input,
    planTurn: false,
    webSearch: false,
    mcpTools: [],
  }).filter((tool) => !tool.name.startsWith("mcp_"));
}

/** Extra tools offered to the parent model this round. MCP allowlisting stays on the adapter. */
export function parentExtraTools(input: ParentExtraToolsInput): ExtraToolDef[] {
  const extras: ExtraToolDef[] = [];
  if (input.planTurn) {
    extras.push(
      ...RUNTIME_TOOLS.filter((tool) => {
        if (isRepoMapToolName(tool.name) && input.isProject) return false;
        return tool.name === "repo_map" || tool.name === "task_list";
      }),
    );
    if (input.codeIntel !== false && !input.isProject) extras.push(...CODE_INTEL_READ_TOOLS);
    if (input.offerBrain !== false) extras.push(...BRAIN_READ_TOOLS);
  } else if (!input.isDesign) {
    extras.push(
      ...RUNTIME_TOOLS.filter((tool) => {
        if (
          (isSpawnAgentToolName(tool.name) || isCreateAgentToolName(tool.name)) &&
          (input.inSubagent || input.isProject)
        )
          return false;
        if (isRepoMapToolName(tool.name) && input.isProject) return false;
        return true;
      }),
    );
    if (input.codeIntel !== false && !input.isProject) {
      extras.push(...CODE_INTEL_READ_TOOLS);
      if (input.codeRename !== false) extras.push(CODE_RENAME_TOOL);
    }
    if (input.offerBrain !== false) extras.push(...BRAIN_READ_TOOLS, BRAIN_BRIEF_TOOL);
  }
  if (input.isHost && !input.isProject) extras.push(HOST_SESSIONS_TOOL);
  if (!input.planTurn && !input.isDesign) extras.push(DOCKER_SWARM_TOOL);
  if (input.webSearch && !input.planTurn) extras.push(WEBSEARCH_TOOL);
  if (input.hasSkills) extras.push(READ_SKILL_TOOL);
  if (!input.planTurn && !input.isDesign && !input.inSubagent) extras.push(...WORKFLOW_TOOLS);
  if (input.allowAskUser) extras.push(ASK_USER_TOOL, REQUEST_INTEGRATION_TOOL);
  if (input.persistMemory && !input.planTurn) extras.push(REMEMBER_TOOL);
  if (!input.planTurn && !input.isDesign && !input.inSubagent) {
    extras.push(SUBSCRIBE_TOOL, UNSUBSCRIBE_TOOL);
  }
  extras.push(
    ...(input.planTurn
      ? input.mcpTools.filter((tool) => isMcpDiscoveryToolName(tool.name))
      : input.mcpTools),
  );
  if (!input.planTurn && input.pluginTools?.length) extras.push(...input.pluginTools);
  return extras;
}

export type ParentToolChoiceInput = {
  canvasEmpty: boolean;
  canvasIncomplete: boolean;
  canvasNudges: number;
  canvasIncompleteNudges: number;
  designMutateNudges: number;
  isDesign: boolean;
  guestReady: boolean;
  planTurn: boolean;
  canvasMutatedThisTurn: boolean;
  calledPlaywrightThisTurn?: boolean;
  gamePlaywrightNudges?: number;
  isCoding?: boolean;
  mutatedThisTurn?: boolean;
  verifiedThisTurn?: boolean;
  verifyNudges?: number;
  searchWanderNudges?: number;
  genericDesign?: boolean;
  hostFallback?: boolean;
  designQualityNudges?: number;
  isGame?: boolean;
  isAsset?: boolean;
  dryGame?: boolean;
  gameJuiceNudges?: number;
  gameReviewIssues?: boolean;
  gameReviewBlocking?: boolean;
  gameReviewNudges?: number;
  placeholderAsset?: boolean;
  assetSculptNudges?: number;
  adherenceIssues?: boolean;
  adherenceNudges?: number;
  unusedLinkedAssets?: boolean;
  unusedLinkedAssetNudges?: number;
  gameUnplayable?: boolean;
  assetUnwired?: boolean;
  gameUnplayableNudges?: number;
  isReview?: boolean;
  calledReview?: boolean;
  forgeUnavailable?: boolean;
  reviewRoutingNudges?: number;
};

/** Force native tool use when the canvas or design mutate path still needs a write. */
export function parentModelToolChoice(input: ParentToolChoiceInput): "required" | undefined {
  const forceCanvasMutate =
    input.isDesign &&
    input.guestReady &&
    !input.planTurn &&
    (!input.canvasMutatedThisTurn || input.canvasIncomplete);
  const forceLook =
    input.isDesign &&
    input.guestReady &&
    !input.planTurn &&
    (input.gamePlaywrightNudges ?? 0) > 0 &&
    !input.calledPlaywrightThisTurn;
  const forceWander =
    Boolean(input.isCoding) &&
    !input.planTurn &&
    !input.mutatedThisTurn &&
    (input.searchWanderNudges ?? 0) > 0;
  const forceVerify =
    Boolean(input.isCoding) &&
    !input.planTurn &&
    Boolean(input.mutatedThisTurn) &&
    !input.verifiedThisTurn &&
    (input.verifyNudges ?? 0) > 0;
  const forceQuality =
    input.isDesign &&
    input.guestReady &&
    !input.planTurn &&
    wantsCanvasQuality(input) &&
    (input.designQualityNudges ?? 0) > 0;
  const forceJuice =
    Boolean(input.isGame) &&
    input.guestReady &&
    !input.planTurn &&
    Boolean(input.dryGame) &&
    (input.gameJuiceNudges ?? 0) > 0;
  const forceReview =
    Boolean(input.isGame) &&
    input.guestReady &&
    !input.planTurn &&
    Boolean(input.gameReviewIssues) &&
    (input.gameReviewNudges ?? 0) > 0;
  const forceSculpt =
    Boolean(input.isAsset) &&
    input.guestReady &&
    !input.planTurn &&
    Boolean(input.placeholderAsset) &&
    (input.assetSculptNudges ?? 0) > 0;
  const forceAdherence =
    input.isDesign &&
    input.guestReady &&
    !input.planTurn &&
    Boolean(input.adherenceIssues) &&
    (input.adherenceNudges ?? 0) > 0;
  const forceUnusedAssets =
    Boolean(input.isGame) &&
    input.guestReady &&
    !input.planTurn &&
    Boolean(input.unusedLinkedAssets) &&
    (input.unusedLinkedAssetNudges ?? 0) > 0;
  const forceUnplayable =
    input.guestReady &&
    !input.planTurn &&
    ((Boolean(input.isGame) && Boolean(input.gameUnplayable)) ||
      (Boolean(input.isAsset) && Boolean(input.assetUnwired))) &&
    (input.gameUnplayableNudges ?? 0) > 0;
  const forceReviewInspect =
    Boolean(input.isReview) &&
    !input.planTurn &&
    !input.calledReview &&
    !input.forgeUnavailable &&
    (input.reviewRoutingNudges ?? 0) > 0;
  if (
    input.canvasEmpty ||
    input.canvasIncomplete ||
    input.canvasNudges ||
    input.canvasIncompleteNudges ||
    input.designMutateNudges ||
    forceCanvasMutate ||
    forceLook ||
    forceWander ||
    forceVerify ||
    forceQuality ||
    forceJuice ||
    forceReview ||
    forceSculpt ||
    forceAdherence ||
    forceUnusedAssets ||
    forceUnplayable ||
    forceReviewInspect
  ) {
    return "required";
  }
  return undefined;
}

export type AfterCliObservation = {
  aborted: boolean;
  steeredPrompt?: string;
  isDesign: boolean;
  planTurn: boolean;
  canvasEmpty: boolean;
  canvasIncomplete: boolean;
  recoveredCanvas: boolean;
  canvasNudges: number;
  canvasIncompleteNudges: number;
  isReview: boolean;
  hasVerdict: boolean;
  applyThisTurn: boolean;
  reviewVerdictNudges: number;
  isGame?: boolean;
  isAsset?: boolean;
  wroteCanvas?: boolean;
  gameUnplayable?: boolean;
  assetUnwired?: boolean;
  calledPlaywright?: boolean;
  playwrightFailed?: boolean;
  fakePlaytest?: boolean;
  canvasWiped?: boolean;
  canvasUnchanged?: boolean;
  gameWipeNudges?: number;
  gameUnplayableNudges?: number;
  gamePlaywrightNudges?: number;
  designMutateNudges?: number;
  unusedLinkedAssets?: boolean;
  unusedLinkedAssetNudges?: number;
  followUpMissing?: boolean;
  iterateUnchanged?: boolean;
  isCoding?: boolean;
  namedOps?: boolean;
  calledOps?: boolean;
  calledReview?: boolean;
  forgeUnavailable?: boolean;
  searchRounds?: number;
  searchPrompt?: string;
  mutatedThisTurn?: boolean;
  verifiedThisTurn?: boolean;
  verifyFailedThisTurn?: boolean;
  searchWanderNudges?: number;
  verifyNudges?: number;
  redVerifyNudges?: number;
  opsRoutingNudges?: number;
  reviewRoutingNudges?: number;
  selfCorrects?: number;
  fixableFailure?: { name: string; id: string; error: string };
  genericDesign?: boolean;
  hostFallback?: boolean;
  designQualityNudges?: number;
  dryGame?: boolean;
  gameJuiceNudges?: number;
  gameReviewIssues?: boolean;
  gameReviewBlocking?: boolean;
  gameReviewNudges?: number;
  placeholderAsset?: boolean;
  assetSculptNudges?: number;
  adherenceIssues?: boolean;
  adherenceNudges?: number;
};

export type AfterCliDecision =
  | { kind: "stop" }
  | { kind: "steer"; prompt: string }
  | { kind: "canvasRecovered" }
  | { kind: "canvasNudge" }
  | { kind: "canvasIncompleteNudge" }
  | { kind: "gameUnplayableNudge" }
  | { kind: "gamePlaywrightNudge" }
  | { kind: "gameWipeNudge" }
  | { kind: "gameWipeRestore" }
  | { kind: "designMutateNudge" }
  | { kind: "unusedLinkedAssetsNudge" }
  | { kind: "reviewRouting" }
  | { kind: "reviewVerdictNudge" }
  | { kind: "opsRouting" }
  | { kind: "searchWander" }
  | { kind: "verifyNudge" }
  | { kind: "redVerifyNudge" }
  | { kind: "selfCorrect"; error: string }
  | { kind: "designQualityNudge" }
  | { kind: "gameJuiceNudge" }
  | { kind: "gameReviewNudge" }
  | { kind: "assetSculptNudge" }
  | { kind: "adherenceNudge" };

/** Shared continue seam for Cursor / Claude / Codex CLI Turns. */
export function decideAfterCliRound(obs: AfterCliObservation): AfterCliDecision {
  if (obs.aborted) return { kind: "stop" };
  if (obs.steeredPrompt) return { kind: "steer", prompt: obs.steeredPrompt };
  const studio = pickStudioContinue({ source: "cli", ...obs });
  if (studio) return { kind: studio } as AfterCliDecision;
  if (
    shouldNudgeReviewRouting({
      isReview: obs.isReview && !obs.planTurn,
      calledReview: Boolean(obs.calledReview),
      forgeUnavailable: obs.forgeUnavailable,
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.reviewRoutingNudges ?? 0,
      applyThisTurn: obs.applyThisTurn,
      toolCallCount: 0,
    })
  ) {
    return { kind: "reviewRouting" };
  }
  if (
    shouldNudgeMissingReviewVerdict({
      isReview: obs.isReview && !obs.planTurn,
      hasVerdict: obs.hasVerdict,
      applyThisTurn: obs.applyThisTurn,
      nudges: obs.reviewVerdictNudges,
    })
  ) {
    return { kind: "reviewVerdictNudge" };
  }
  if (
    shouldNudgeOpsRouting({
      named: Boolean(obs.namedOps),
      calledOps: Boolean(obs.calledOps),
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.opsRoutingNudges ?? 0,
      planTurn: obs.planTurn,
    })
  ) {
    return { kind: "opsRouting" };
  }
  if (
    shouldNudgeSearchWander({
      prompt: obs.searchPrompt,
      isCoding: Boolean(obs.isCoding),
      mutated: Boolean(obs.mutatedThisTurn),
      verified: Boolean(obs.verifiedThisTurn),
      namedOps: Boolean(obs.namedOps),
      isReview: obs.isReview,
      searchRounds: obs.searchRounds ?? 0,
      nudges: obs.searchWanderNudges ?? 0,
      planTurn: obs.planTurn,
    })
  ) {
    return { kind: "searchWander" };
  }
  if (!obs.planTurn && obs.fixableFailure && (obs.selfCorrects ?? 0) < MAX_SELF_CORRECTS_PER_TURN) {
    return { kind: "selfCorrect", error: obs.fixableFailure.error };
  }
  if (
    shouldNudgeVerify({
      isCoding: Boolean(obs.isCoding),
      mutated: Boolean(obs.mutatedThisTurn),
      verified: Boolean(obs.verifiedThisTurn),
      nudges: obs.verifyNudges ?? 0,
      planTurn: obs.planTurn,
    })
  ) {
    return { kind: "verifyNudge" };
  }
  if (
    shouldNudgeRedVerify({
      isCoding: Boolean(obs.isCoding),
      verified: Boolean(obs.verifiedThisTurn),
      verifyFailed: Boolean(obs.verifyFailedThisTurn),
      nudges: obs.redVerifyNudges ?? 0,
      planTurn: obs.planTurn,
    })
  ) {
    return { kind: "redVerifyNudge" };
  }
  return { kind: "stop" };
}

export type CliRoundCounters = {
  canvasNudges: number;
  canvasIncompleteNudges: number;
  reviewVerdictNudges: number;
  gameWipeNudges: number;
  gameUnplayableNudges: number;
  gamePlaywrightNudges: number;
  designMutateNudges: number;
  unusedLinkedAssetNudges: number;
  searchWanderNudges: number;
  verifyNudges: number;
  redVerifyNudges: number;
  opsRoutingNudges: number;
  reviewRoutingNudges: number;
  selfCorrects: number;
  designQualityNudges: number;
  gameJuiceNudges: number;
  gameReviewNudges?: number;
  assetSculptNudges: number;
  adherenceNudges: number;
};

/** Keep nudge counters next to the CLI continue decision, not in each runner. */
export function bumpCliCounters(
  counters: CliRoundCounters,
  kind: AfterCliDecision["kind"],
): CliRoundCounters {
  return {
    canvasNudges: kind === "canvasNudge" ? counters.canvasNudges + 1 : counters.canvasNudges,
    canvasIncompleteNudges:
      kind === "canvasIncompleteNudge"
        ? counters.canvasIncompleteNudges + 1
        : counters.canvasIncompleteNudges,
    reviewVerdictNudges:
      kind === "reviewVerdictNudge"
        ? counters.reviewVerdictNudges + 1
        : counters.reviewVerdictNudges,
    gameWipeNudges:
      kind === "gameWipeNudge" || kind === "gameWipeRestore"
        ? counters.gameWipeNudges + 1
        : counters.gameWipeNudges,
    gameUnplayableNudges:
      kind === "gameUnplayableNudge"
        ? counters.gameUnplayableNudges + 1
        : counters.gameUnplayableNudges,
    gamePlaywrightNudges:
      kind === "gamePlaywrightNudge"
        ? counters.gamePlaywrightNudges + 1
        : counters.gamePlaywrightNudges,
    designMutateNudges:
      kind === "designMutateNudge" ? counters.designMutateNudges + 1 : counters.designMutateNudges,
    unusedLinkedAssetNudges:
      kind === "unusedLinkedAssetsNudge"
        ? counters.unusedLinkedAssetNudges + 1
        : counters.unusedLinkedAssetNudges,
    searchWanderNudges:
      kind === "searchWander" ? counters.searchWanderNudges + 1 : counters.searchWanderNudges,
    verifyNudges: kind === "verifyNudge" ? counters.verifyNudges + 1 : counters.verifyNudges,
    redVerifyNudges:
      kind === "redVerifyNudge" ? counters.redVerifyNudges + 1 : counters.redVerifyNudges,
    opsRoutingNudges:
      kind === "opsRouting" ? counters.opsRoutingNudges + 1 : counters.opsRoutingNudges,
    reviewRoutingNudges:
      kind === "reviewRouting" ? counters.reviewRoutingNudges + 1 : counters.reviewRoutingNudges,
    selfCorrects: kind === "selfCorrect" ? counters.selfCorrects + 1 : counters.selfCorrects,
    designQualityNudges:
      kind === "designQualityNudge"
        ? counters.designQualityNudges + 1
        : counters.designQualityNudges,
    gameJuiceNudges:
      kind === "gameJuiceNudge" ? counters.gameJuiceNudges + 1 : counters.gameJuiceNudges,
    gameReviewNudges: (counters.gameReviewNudges ?? 0) + (kind === "gameReviewNudge" ? 1 : 0),
    assetSculptNudges:
      kind === "assetSculptNudge" ? counters.assetSculptNudges + 1 : counters.assetSculptNudges,
    adherenceNudges:
      kind === "adherenceNudge" ? counters.adherenceNudges + 1 : counters.adherenceNudges,
  };
}
