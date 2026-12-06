/**
 * The model side of a Slack review: `runReviewModel` (one completion, or an API tool loop over the
 * checkout, with the cost cap) and `verifyReviewFindings` (the second look at the findings
 * `verifyScope` picks, with a few lookup rounds of its own over the clone). Both take what they
 * need explicitly instead of the service.
 */
import { randomUUID } from "node:crypto";
import {
  estimateUsd,
  resolveUsageRates,
  reviewPlural,
  slackReviewOutputTokens,
  SLACK_REVIEW_CHECKOUT_TOOLS,
  SLACK_REVIEW_TOOL_BUDGET_SPENT,
  slackAnalyzerEvidence,
  slackReviewExtraTools,
  type ExtraToolDef,
  type SlackAnalyzerHit,
  type AiProvider,
  type ChatMessage,
  type LocusConfig,
  type SlackReviewer,
  type TokenUsage,
  applySlackVerification,
  buildSlackVerifyMessage,
  parseSlackVerifyResult,
  slackFindingsToVerify,
  slackReviewVerifyOutputTokens,
  slackVerifyHunk,
  slackVerifyWindow,
  SLACK_REVIEW_VERIFY_SYSTEM,
  SLACK_REVIEW_VERIFY_TOOLS_NOTE,
  type PullFile,
  type SlackReviewComment,
  type SlackReviewVerification,
  type SlackVerifyItem,
} from "@locus/shared";
import type { OneShotTraceEvent } from "@locus/providers";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import { REVIEW_TOOL_OUTPUT_MAX, type ReviewCheckout } from "./reviewCheckout.js";
import type { SlackReviewerComplete, SlackReviewerDeps } from "./reviewerDeps.js";
import { addUsage, pickVerifyProvider, errorText } from "./reviewerHelpers.js";

export const REVIEW_TIMEOUT_MS = 180_000;
/** No token limits: a whole large diff and a long reply take longer. */
export const UNLIMITED_REVIEW_TIMEOUT_MS = 600_000;
/** CLI agents start a process, load their config, and sign in before answering. */
export const CLI_REVIEW_TIMEOUT_MS = 300_000;
/** Reading around a checkout takes several rounds (or a CLI exploring on its own). */
export const CHECKOUT_REVIEW_TIMEOUT_MS = 600_000;

/** What `verifyReviewFindings` needs from the service. */
export interface ReviewModelContext {
  complete: SlackReviewerComplete;
  /** Daily spend ledger; verification spend is recorded here. */
  budgets?: SlackReviewerDeps["budgets"];
}

/**
 * `verifyFindings`: one small completion that confirms, downgrades, rejects or is unsure about
 * each finding `verifyScope` picks, given the code around its line (from the clone when it was
 * read, otherwise the diff hunk). With a clone and an API model it gets the review's read-only
 * tools for up to `verifyToolRounds` rounds, through the same loop the review uses. Runs on
 * `verifyProviderId` / `verifyModel` when set, else on the review's own provider and model,
 * through the same completion path (a CLI agent runs once, tool-less, in an empty scratch
 * folder). `spentUsd` is what the review already cost, so `maxCostUsd` covers both. Spend goes to
 * the budget ledger here; the caller adds it to the review's usage. Any failure returns the
 * findings unchanged with `verification.failed`.
 */
export async function verifyReviewFindings(
  ctx: ReviewModelContext,
  input: {
    reviewer: SlackReviewer;
    config: LocusConfig;
    pick: { provider: AiProvider; model: string; cli: boolean };
    findings: SlackReviewComment[];
    files: PullFile[];
    sources: Map<string, string>;
    pull: { owner: string; repo: string; number: number; title?: string };
    trace?: SlackReviewTraceRecorder;
    /** The PR head clone, still on disk: the check may read it with tools. */
    checkout?: ReviewCheckout;
    /** Estimated USD the review spent already. */
    spentUsd?: number;
    /** Operator analyzer hits from the review: those near a finding go with it as evidence. */
    analyzerHits?: SlackAnalyzerHit[];
  },
): Promise<{
  comments: SlackReviewComment[];
  verification: SlackReviewVerification;
  usage: TokenUsage & { cacheWriteTokens?: number };
  usd?: number;
  model: string;
}> {
  const { reviewer, findings, trace } = input;
  const pick = pickVerifyProvider(input.config, reviewer, input.pick);
  const modelLabel = pick.model || `${pick.provider.name} default`;
  const toCheck = slackFindingsToVerify(findings, reviewer.verifyScope);
  const tools = Boolean(input.checkout) && !pick.cli && reviewer.verifyToolRounds > 0;
  const patches = new Map(input.files.map((row) => [row.path, row.patch]));
  const items: SlackVerifyItem[] = toCheck.map((finding): SlackVerifyItem => {
    const evidence = slackAnalyzerEvidence(input.analyzerHits, finding.path, finding.line);
    const hits = evidence ? { analyzerHits: evidence } : {};
    const source = input.sources.get(finding.path);
    const window = source !== undefined ? slackVerifyWindow(source, finding.line) : undefined;
    if (window) return { finding, code: window.text, source: "checkout", ...hits };
    const hunk = finding.line ? slackVerifyHunk(patches.get(finding.path), finding.line) : "";
    return hunk
      ? { finding, code: hunk, source: "diff", ...hits }
      : { finding, code: "", source: "none", ...hits };
  });
  const user = buildSlackVerifyMessage(items, input.pull);
  const usage: TokenUsage & { cacheWriteTokens?: number } = { inputTokens: 0, outputTokens: 0 };
  const unchanged = (reason: string) => {
    trace?.note(`Verification failed, posting the findings unchecked: ${reason}`);
    return {
      comments: findings,
      verification: {
        checked: toCheck.length,
        rejected: {},
        downgraded: 0,
        failed: true,
        model: modelLabel,
      },
      usage,
      model: modelLabel,
    };
  };
  trace?.note(
    `Verifying ${reviewPlural(toCheck.length, "finding")} (${toCheck.map((row) => `#${row.id} ${row.severity}/${row.confidence ?? "medium"}`).join(", ")}) with ${modelLabel}${tools ? `, up to ${reviewPlural(reviewer.verifyToolRounds, "lookup round")} in the clone` : ""}`,
  );
  trace?.prompt(user);
  let text = "";
  let failure: string | undefined;
  const maxTokens = slackReviewVerifyOutputTokens(toCheck.length);
  try {
    if (tools) {
      // The review's own loop and tools, on a small budget. The cost cap covers review and check.
      const left =
        reviewer.maxCostUsd > 0
          ? Math.max(reviewer.maxCostUsd - (input.spentUsd ?? 0), Number.EPSILON)
          : 0;
      const out = await runReviewModel(ctx.complete, {
        reviewer: {
          ...reviewer,
          maxToolRounds: reviewer.verifyToolRounds,
          unlimitedTokens: false,
          maxCostUsd: left,
        },
        pick,
        system: SLACK_REVIEW_VERIFY_SYSTEM + SLACK_REVIEW_VERIFY_TOOLS_NOTE,
        user,
        checkout: input.checkout,
        usage,
        trace,
        maxTokens,
        timeoutMs: REVIEW_TIMEOUT_MS,
      });
      text = out.text;
      if (out.lookups)
        trace?.note(`Verification read the clone ${reviewPlural(out.lookups, "time")}`);
    } else {
      for await (const event of ctx.complete(
        {
          provider: pick.provider,
          model: pick.model,
          system: SLACK_REVIEW_VERIFY_SYSTEM,
          messages: [
            {
              id: `slack-review-${randomUUID()}`,
              role: "user",
              content: user,
              createdAt: new Date().toISOString(),
            },
          ],
          allowedTools: [],
          maxTokens,
          signal: AbortSignal.timeout(pick.cli ? CLI_REVIEW_TIMEOUT_MS : REVIEW_TIMEOUT_MS),
        },
        trace && pick.cli ? { onTrace: (event) => trace.cli(event) } : undefined,
      )) {
        trace?.event(event);
        if (event.type === "text") text += event.text;
        else if (event.type === "usage") addUsage(usage, event);
      }
    }
  } catch (err) {
    failure = `the model call failed (${errorText(err)})`;
  }
  const usd = estimateUsd(usage, resolveUsageRates(pick.provider, pick.model));
  await ctx.budgets
    ?.record(
      { id: `slack-reviewer:${reviewer.id}`, providerId: pick.provider.id, model: pick.model },
      usage,
      input.config,
    )
    .catch(() => undefined);
  if (failure) return { ...unchanged(failure), usd };
  let decisions: ReturnType<typeof parseSlackVerifyResult>;
  try {
    decisions = parseSlackVerifyResult(text);
  } catch (err) {
    return { ...unchanged(errorText(err)), usd };
  }
  const applied = applySlackVerification(
    findings,
    toCheck.map((row) => row.id!),
    decisions,
  );
  trace?.note(
    `Verification: ${
      decisions
        .map(
          (row) =>
            `#${row.id} ${row.status === "downgrade" ? `downgraded to ${row.severity}` : row.status}${row.quote ? ` (${JSON.stringify(row.quote.slice(0, 120))})` : ""}`,
        )
        .join("; ") || "no answers, findings kept"
    }`,
  );
  return {
    ...applied,
    verification: { ...applied.verification, model: modelLabel },
    usage,
    usd,
    model: modelLabel,
  };
}

/**
 * The read-only tools an API model gets over a clone: the base four, the symbol index, the
 * history tools when `historyTools` is on, and `diagnostics` with `languageServers`.
 */
export function reviewCheckoutTools(
  reviewer: Pick<SlackReviewer, "historyTools"> & Partial<Pick<SlackReviewer, "languageServers">>,
): ExtraToolDef[] {
  return [
    ...SLACK_REVIEW_CHECKOUT_TOOLS,
    ...slackReviewExtraTools({
      history: reviewer.historyTools,
      lsp: reviewer.languageServers === true,
    }),
  ];
}

/**
 * The model side of one review. Without a checkout (or for a CLI agent, which explores the
 * checkout itself) it is one completion. An API model with a checkout gets read-only tools over
 * it for up to `maxToolRounds` rounds, then one more round to answer; the reply is the text of
 * the last round. Usage accumulates into `usage` so a failure still reports what was spent. With
 * `maxCostUsd` set, reaching it ends the lookups early the same way the round budget does.
 */
export async function runReviewModel(
  complete: SlackReviewerComplete,
  input: {
    reviewer: SlackReviewer;
    pick: { provider: AiProvider; model: string; cli: boolean };
    system: string;
    user: string;
    checkout?: ReviewCheckout;
    usage: TokenUsage & { cacheWriteTokens?: number };
    trace?: SlackReviewTraceRecorder;
    /** Output cap per round. Default the reviewer's (`slackReviewOutputTokens`). */
    maxTokens?: number;
    /** Overall time limit. Default by the kind of review. */
    timeoutMs?: number;
    /** Tools over the checkout. Default `reviewCheckoutTools(reviewer)`. */
    tools?: ExtraToolDef[];
    /** Told to the model when the tool budget is spent. Default: reply with the JSON object. */
    budgetSpentText?: string;
  },
): Promise<{ text: string; lookups: number; capped: boolean }> {
  const { reviewer, pick, system, user, checkout, usage, trace } = input;
  const timeoutMs = input.timeoutMs
    ? input.timeoutMs
    : checkout
      ? CHECKOUT_REVIEW_TIMEOUT_MS
      : reviewer.unlimitedTokens
        ? UNLIMITED_REVIEW_TIMEOUT_MS
        : pick.cli
          ? CLI_REVIEW_TIMEOUT_MS
          : REVIEW_TIMEOUT_MS;
  const tools = checkout && !pick.cli;
  const toolDefs = input.tools ?? reviewCheckoutTools(reviewer);
  const toolNames = new Set(toolDefs.map((tool) => tool.name));
  const budgetSpent = input.budgetSpentText ?? SLACK_REVIEW_TOOL_BUDGET_SPENT;
  const rates = resolveUsageRates(pick.provider, pick.model);
  const overCap = (extra?: TokenUsage) => {
    if (!(reviewer.maxCostUsd > 0)) return false;
    const usd = estimateUsd(
      extra
        ? {
            ...usage,
            inputTokens: usage.inputTokens + extra.inputTokens,
            outputTokens: usage.outputTokens + extra.outputTokens,
            cachedInputTokens: (usage.cachedInputTokens ?? 0) + (extra.cachedInputTokens ?? 0),
          }
        : usage,
      rates,
    );
    return usd !== undefined && usd >= reviewer.maxCostUsd;
  };
  // A CLI agent explores on its own in one run, so the only way to hold it to the cost cap is to
  // stop the run when its running usage reaches it. That works only for CLIs that report usage
  // while they run; others are bounded by the timeout alone.
  const costStop = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), costStop.signal]);
  const onUsage =
    pick.cli && reviewer.maxCostUsd > 0
      ? (running: TokenUsage) => {
          if (overCap(running)) costStop.abort(new Error("cost cap"));
        }
      : undefined;
  const messages: ChatMessage[] = [
    {
      id: `slack-review-${randomUUID()}`,
      role: "user",
      content: user,
      createdAt: new Date().toISOString(),
    },
  ];
  let lookups = 0;
  let capped = false;
  // Tool rounds, one answer round, and one grace round for a model that keeps calling tools.
  const maxRounds = tools ? reviewer.maxToolRounds + 2 : 1;
  // The round after which tool calls are refused: the round budget, or earlier at the cost cap.
  let lastToolRound = reviewer.maxToolRounds;
  for (let round = 0; round < maxRounds; round++) {
    let text = "";
    const calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
    try {
      for await (const event of complete(
        {
          provider: pick.provider,
          model: pick.model,
          system,
          messages,
          allowedTools: [],
          ...(tools ? { extraTools: toolDefs } : {}),
          // Streaming keeps a long, uncapped reply from hitting an HTTP timeout.
          stream: reviewer.unlimitedTokens,
          maxTokens: input.maxTokens ?? slackReviewOutputTokens(reviewer),
          signal,
        },
        pick.cli && (checkout || onUsage || trace)
          ? {
              ...(checkout ? { workspace: checkout.dir } : {}),
              ...(onUsage ? { onUsage } : {}),
              ...(trace ? { onTrace: (event: OneShotTraceEvent) => trace.cli(event) } : {}),
            }
          : undefined,
      )) {
        if (costStop.signal.aborted) break;
        trace?.event(event);
        if (event.type === "text") text += event.text;
        else if (event.type === "tool_call") {
          calls.push(event);
          trace?.toolCall(event);
        } else if (event.type === "usage") addUsage(usage, event);
      }
    } catch (err) {
      // The cost cap aborted the CLI: say that, not "aborted", which would look temporary.
      if (!costStop.signal.aborted) throw err;
    }
    if (costStop.signal.aborted) {
      throw new Error(
        `the CLI agent reached the $${reviewer.maxCostUsd.toFixed(2)} cost cap before it answered`,
      );
    }
    if (!tools || !calls.length) return { text, lookups, capped };
    if (round + 1 < lastToolRound && overCap()) {
      // Spent the cap: this round's calls are the last ones run.
      capped = true;
      lastToolRound = round + 1;
    }
    const stamp = new Date().toISOString();
    messages.push({
      id: `slack-review-${randomUUID()}`,
      role: "assistant",
      content: text,
      toolCalls: calls.map((call) => ({ ...call, startedAt: stamp })),
      createdAt: stamp,
    });
    // Past the budget, tool calls are answered with "answer now" instead of being run.
    const refuse = round >= lastToolRound;
    const spent = round + 1 >= lastToolRound;
    for (const call of calls) {
      let output: string;
      let refused = false;
      if (refuse) {
        output = budgetSpent;
        refused = true;
      } else if (!toolNames.has(call.name)) {
        output = `Tool ${call.name} is not available in this review. Use ${[...toolNames].join(", ")}.`;
        refused = true;
      } else {
        lookups++;
        const result = await checkout!.run(call.name, call.arguments ?? {});
        // History fetched or the symbol index built for this call: say so before its result.
        if (result.note) trace?.note(result.note);
        output = (result.output || "(empty)").slice(0, REVIEW_TOOL_OUTPUT_MAX + 200);
      }
      trace?.toolResult({
        id: call.id,
        tool: call.name,
        output,
        ...(refused ? { refused } : {}),
      });
      messages.push({
        id: `slack-review-${randomUUID()}`,
        role: "tool",
        toolCallId: call.id,
        content: output,
        createdAt: new Date().toISOString(),
      });
    }
    if (spent) {
      // Tell the model on the last tool result so the conversation still alternates correctly.
      const last = messages.at(-1)!;
      if (!last.content.includes(budgetSpent)) {
        last.content = `${last.content}\n\n${budgetSpent}`;
      }
    }
  }
  throw new Error(`no answer after ${reviewer.maxToolRounds} rounds of reading the checkout`);
}
