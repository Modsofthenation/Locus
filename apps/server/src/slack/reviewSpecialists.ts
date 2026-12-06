/**
 * Specialist passes (`specialistPasses`): after the main review call, a large or risky PR gets a
 * few extra focused calls (security, concurrency, contracts, tests), up to
 * `SLACK_SPECIALIST_CONCURRENCY` at once. Each is a full `runReviewModel` call with the same
 * system prompt (so the provider's cache is shared), clone and tools; the focus goes in the user
 * message. A pass that fails is left out with a trace note and never fails the review. Passes stop
 * being started once the review's spend reaches `maxCostUsd`. Their usage is added to the
 * review's, so the budget ledger and the usage line cover them. `mergeSpecialistResults` folds
 * their findings into the main pass's before settling.
 */
import {
  appendSlackReviewTraceStep,
  buildSlackSpecialistAddendum,
  estimateUsd,
  formatSlackSpecialistNote,
  mergeSlackSpecialistResults,
  parseSlackReviewResult,
  resolveUsageRates,
  reviewPlural,
  SLACK_SPECIALIST_CONCURRENCY,
  type AiProvider,
  type SlackReviewer,
  type SlackReviewResult,
  type SlackReviewRun,
  type SlackSpecialistPass,
  type TokenUsage,
} from "@locus/shared";
import { runReviewModel } from "./reviewModel.js";
import type { ReviewCheckout } from "./reviewCheckout.js";
import type { SlackReviewerComplete } from "./reviewerDeps.js";
import { addUsage, errorText } from "./reviewerHelpers.js";
import { SlackReviewTraceRecorder } from "./reviewTrace.js";

type Usage = TokenUsage & { cacheWriteTokens?: number };

export interface SpecialistRun {
  /** Raw reply per pass that answered. */
  texts: Array<{ pass: SlackSpecialistPass; text: string }>;
  ran: SlackSpecialistPass[];
  failed: SlackSpecialistPass[];
  skipped: SlackSpecialistPass[];
  /** Skipped at the cost cap. */
  capped: boolean;
  /** A pass stopped reading the checkout at the cost cap. */
  readCapped: boolean;
  lookups: number;
  /** For the usage line ("3 specialist passes"), or "". */
  note: string;
}

/**
 * Run `passes` after the main pass. `usage` is the review's usage so far; each pass's usage is
 * added to it when the pass ends, whether it answered or not.
 */
export async function runSpecialistPasses(
  complete: SlackReviewerComplete,
  input: {
    reviewer: SlackReviewer;
    pick: { provider: AiProvider; model: string; cli: boolean };
    passes: SlackSpecialistPass[];
    system: string;
    user: string;
    checkout?: ReviewCheckout;
    usage: Usage;
    trace?: SlackReviewTraceRecorder;
    now?: () => number;
  },
): Promise<SpecialistRun> {
  const { reviewer, pick, trace } = input;
  const rates = resolveUsageRates(pick.provider, pick.model);
  const running = new Set<Usage>();
  const spent = (): number | undefined => {
    const total: Usage = { ...input.usage };
    for (const row of running) addUsage(total, row);
    return estimateUsd(total, rates);
  };
  const out: SpecialistRun = {
    texts: [],
    ran: [],
    failed: [],
    skipped: [],
    capped: false,
    readCapped: false,
    lookups: 0,
    note: "",
  };
  const queue = [...input.passes];
  const runOne = async (pass: SlackSpecialistPass) => {
    const cap = reviewer.maxCostUsd;
    const already = cap > 0 ? spent() : undefined;
    if (cap > 0 && already !== undefined && already >= cap) {
      out.skipped.push(pass);
      out.capped = true;
      return;
    }
    out.ran.push(pass);
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    running.add(usage);
    // Each pass records into its own trace, appended whole when it ends, so passes running at
    // once don't interleave their steps.
    const sub = trace
      ? new SlackReviewTraceRecorder(
          { reviewerId: trace.trace.reviewerId, pr: trace.trace.pr, kind: trace.trace.kind },
          input.now,
        )
      : undefined;
    trace?.note(`Specialist pass ${pass} started`);
    const user = `${input.user}\n\n${buildSlackSpecialistAddendum(pass)}`;
    sub?.prompt(user);
    try {
      const result = await runReviewModel(complete, {
        reviewer: {
          ...reviewer,
          // The cap covers the main pass and every specialist pass together.
          maxCostUsd:
            cap > 0 && already !== undefined ? Math.max(cap - already, Number.EPSILON) : cap,
        },
        pick,
        system: input.system,
        user,
        checkout: input.checkout,
        usage,
        trace: sub,
      });
      out.texts.push({ pass, text: result.text });
      out.lookups += result.lookups;
      if (result.capped) out.readCapped = true;
      sub?.note(
        `Specialist pass ${pass} answered${result.lookups ? ` after ${reviewPlural(result.lookups, "lookup")}` : ""}`,
      );
    } catch (err) {
      out.failed.push(pass);
      sub?.note(`Specialist pass ${pass} failed, left out: ${errorText(err)}`);
    } finally {
      running.delete(usage);
      addUsage(input.usage, usage);
      if (trace && sub) {
        for (const step of sub.trace.steps) appendSlackReviewTraceStep(trace.trace, step);
      }
    }
  };
  const worker = async () => {
    for (let pass = queue.shift(); pass; pass = queue.shift()) await runOne(pass);
  };
  await Promise.all(
    Array.from({ length: Math.min(SLACK_SPECIALIST_CONCURRENCY, queue.length) }, worker),
  );
  // Report passes in the order they were asked for.
  const order = (list: SlackSpecialistPass[]) => input.passes.filter((pass) => list.includes(pass));
  out.ran = order(out.ran);
  out.failed = order(out.failed);
  out.skipped = order(out.skipped);
  out.note = out.ran.length || out.skipped.length ? formatSlackSpecialistNote(out) : "";
  return out;
}

/**
 * The main result with the specialist passes' findings merged in (see
 * `mergeSlackSpecialistResults`). A pass whose reply doesn't parse is left out with a trace note.
 */
export function mergeSpecialistResults(
  main: SlackReviewResult,
  run: SpecialistRun | undefined,
  trace?: SlackReviewTraceRecorder,
): { result: SlackReviewResult; record?: NonNullable<SlackReviewRun["specialists"]> } {
  if (!run) return { result: main };
  const parsed: Array<{ pass: SlackSpecialistPass; result: SlackReviewResult }> = [];
  const failed = [...run.failed];
  for (const row of run.texts) {
    try {
      parsed.push({ pass: row.pass, result: parseSlackReviewResult(row.text) });
    } catch (err) {
      failed.push(row.pass);
      trace?.note(`Specialist pass ${row.pass} reply left out: ${errorText(err)}`);
    }
  }
  const merged = mergeSlackSpecialistResults(main, parsed);
  trace?.note(
    `Specialist passes: ${parsed.map((row) => `${row.pass} ${reviewPlural(row.result.comments.length, "finding")}`).join(", ") || "none answered"}; ${merged.merged} duplicate(s) merged, ${merged.agreed} agreed by 2 or more passes`,
  );
  return {
    result: merged.result,
    record: {
      passes: run.ran,
      ...(failed.length ? { failed: run.ran.filter((pass) => failed.includes(pass)) } : {}),
      ...(run.skipped.length ? { skipped: run.skipped } : {}),
      agreed: merged.agreed,
      merged: merged.merged,
    },
  };
}
