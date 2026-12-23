/**
 * Review stages around the model: the clone (and what is read from it when the forge couldn't
 * say), trusted analyzers, suggested reviewers and the specialist gate, the model passes (main
 * pass or parts, then specialist passes), and settling and verifying the findings.
 */
import { adapt } from "./reviewIntelligence.js";
import {
  buildSlackReviewAnalyzers,
  buildSlackReviewSystem,
  estimateUsd,
  formatSlackAnalyzerHits,
  formatSlackDependencyNote,
  formatSlackRereviewProgress,
  formatSlackReviewUsage,
  formatSlackProveNote,
  formatSlackVerifyNote,
  formatSlackVisualNote,
  formatSlackA11yNote,
  isTransientReviewError,
  mergeSlackForcedFindings,
  mergeSlackReviewResults,
  redactSlackSecrets,
  slackDependencyFindings,
  slackSecretFindings,
  parseSlackReviewResult,
  resolveUsageRates,
  settleSlackReview,
  slackFindingsToVerify,
  slackFindingWhere,
  slackAddedLines,
  slackDiagnosticsAsHits,
  slackReviewAnalyzersOn,
  slackReviewCommentCap,
  slackReviewJsonRetry,
  slackSpecialistGate,
  type CompactDiff,
  type SlackAnalyzerHit,
  type SlackPriorFinding,
  mergeSlackStackDismissals,
  type SlackReviewProveRecord,
  type SlackReviewResult,
  type SlackReviewRun,
  type SlackReviewVerification,
  type SlackReviewVisualRecord,
  type TokenUsage,
} from "@locus/shared";
import { cliSandboxEnv } from "@locus/shared/cliSandbox";
import { runReviewAnalyzers } from "./reviewAnalyzers.js";
import {
  cliBudgetSource,
  loadReviewCheckpoint,
  reviewCheckpointKey,
  saveReviewCheckpointReply,
} from "./reviewCheckpoint.js";
import { cloneReviewCheckout, type ReviewCheckout } from "./reviewCheckout.js";
import { ReviewSandboxError } from "./reviewSandbox.js";
import { runReviewModel, verifyReviewFindings } from "./reviewModel.js";
import { proveReviewFindings } from "./reviewProve.js";
import {
  mergeSpecialistResults,
  runSpecialistPasses,
  type SpecialistRun,
} from "./reviewSpecialists.js";
import { suggestReviewersFor } from "./reviewerSuggest.js";
import { inspectVisualShots, startVisualCheck, type VisualCapture } from "./reviewerVisual.js";
import {
  addUsage,
  errorText,
  guidelinesFromCheckout,
  modelCallFailure,
  retryAfterHintMs,
  verifySourcesFromCheckout,
} from "./reviewerHelpers.js";
import { nestedGuidelinesFromCheckout, repoConfigFromCheckout } from "./reviewerRepoContext.js";
import { applyProductionStrictness, productionUsageBit } from "./reviewerProduction.js";
import { readDocsDrift } from "./reviewDocsDrift.js";
import { withFreshForgeToken } from "../git/forgeOauth.js";
import {
  finishReviewCoverage,
  startReviewCoverage,
  withCoverageFindings,
} from "./reviewCoverage.js";
import {
  finishReview,
  resolveRunSettings,
  sayPartDone,
  unreactWorking,
  type ReviewAnnounced,
  type ReviewModelRan,
  type ReviewPipelineContext,
  type ReviewPrepared,
  type ReviewSettled,
  type ReviewStage,
} from "./reviewRun.js";
import {
  buildPathPrompts,
  buildReviewUser,
  firstReviewUser,
  planDiff,
} from "./reviewPipelinePlan.js";

/**
 * Clone the PR head so the model can check the change against the code around it, read the repo
 * file and guidelines from it when the forge couldn't, and run the operator's analyzers over it.
 * Then start what runs alongside the model: suggested reviewers, and the specialist gate.
 */
export async function prepareReviewCheckout(
  ctx: ReviewPipelineContext,
  run: ReviewAnnounced,
): Promise<ReviewPrepared> {
  const { job, pr, pull, account, config, pick, checkoutMode, changedPaths, trace } = run;
  // Clone the PR head so the model can check the change against the code around it. A failed
  // clone is not a failed review: it falls back to the diff and says so in the usage line.
  // The coverage artifact (`coverage`) is looked up meanwhile.
  const coverageStarted = startReviewCoverage(ctx, run);
  let checkout: ReviewCheckout | undefined;
  let checkoutNote = "";
  if (checkoutMode) {
    try {
      checkout = await (ctx.deps.checkout ?? cloneReviewCheckout)({
        parentDir: ctx.checkoutsDir(),
        account,
        pr,
        headSha: pull.headSha,
        headRef: pull.headRef,
        historyDepth: run.reviewer.historyDepth,
        // Language servers back the symbol tools and `diagnostics` for an API model only.
        ...(run.reviewer.languageServers && !pick.cli
          ? {
              languageServers: {
                changed: slackAddedLines(pull.files),
                locusHome: ctx.store.dataDir,
                env: ctx.deps.cliSandbox?.env ?? cliSandboxEnv(config.advanced?.cliSandbox),
                ...(ctx.deps.cliSandbox?.detect ? { detect: ctx.deps.cliSandbox.detect } : {}),
              },
            }
          : {}),
      });
      // Bitbucket Cloud reports a short hash: a checkout that starts with it is the same commit.
      if (checkout.sha && pull.headSha && !checkout.sha.startsWith(pull.headSha)) {
        checkoutNote = `checked out ${checkout.sha.slice(0, 7)}, not ${pull.headSha.slice(0, 7)}`;
      }
    } catch (err) {
      checkoutNote = `diff only, clone failed: ${errorText(err).slice(0, 120)}`;
      run.system = buildSlackReviewSystem(run.reviewer, config.skills);
    }
  }
  if (job.reviewer.repoConfig && !run.repoFile && checkout && !pick.cli) {
    // Same rule as the guidelines below: the forge couldn't read it, so take the clone's copy
    // unless the PR changes it. It can only narrow the review, so the diff is planned again.
    run.repoFile = await repoConfigFromCheckout(checkout.dir, new Set(changedPaths));
    if (run.repoFile) {
      const before = run.effective.notes;
      run.effective = resolveRunSettings(run);
      for (const note of run.effective.notes) if (!before.includes(note)) trace?.note(note);
      // Strict-on-hot holds for the run whatever the repo file says.
      applyProductionStrictness(run, run.production, {
        requestFloor: Boolean(job.options?.minSeverity),
      });
      adapt(run);
      run.pathPrompts = buildPathPrompts(run);
      const replanned = planDiff(run, { ...run.budget, ignorePaths: run.reviewer.ignorePaths });
      if (replanned.diff.reviewed.length) ({ diff: run.diff, parts: run.parts } = replanned);
      run.user = firstReviewUser(run);
    }
  }
  if (run.reviewer.repoGuidelines && !run.guidelineFiles.length && checkout && !pick.cli) {
    // The forge couldn't read them: take the ones this PR doesn't touch from the clone, which
    // match the base branch. A CLI agent reads the clone itself, and its prompt is already
    // sized to fit its command line.
    const changed = new Set(pull.files.map((row) => row.path));
    run.guidelineFiles = [
      ...(await guidelinesFromCheckout(checkout.dir, changed, run.reviewer.guidelineFiles)),
      ...(await nestedGuidelinesFromCheckout(checkout.dir, changed, changedPaths)),
    ];
    if (run.guidelineFiles.length) run.user = firstReviewUser(run);
  }

  // Trusted analyzers (operator rules only) over the changed files in the clone, sandboxed. An
  // API model only: a CLI agent's prompt is already sized to fit its command line.
  let analyzerHits: SlackAnalyzerHit[] = [];
  let analyzerNote = "";
  if (checkout && !pick.cli && slackReviewAnalyzersOn(run.reviewer.analyzers)) {
    const removed = new Set(run.diff.ignored);
    const ran = await (ctx.deps.analyzers ?? runReviewAnalyzers)({
      analyzers: run.reviewer.analyzers,
      dir: checkout.dir,
      files: pull.files
        .filter((row) => row.status !== "removed" && !removed.has(row.path))
        .map((row) => row.path),
      locusHome: ctx.store.dataDir,
      env: ctx.deps.cliSandbox?.env ?? cliSandboxEnv(config.advanced?.cliSandbox),
      ...(ctx.deps.cliSandbox?.detect ? { detect: ctx.deps.cliSandbox.detect } : {}),
    }).catch((err: unknown) => ({
      hits: [] as SlackAnalyzerHit[],
      notes: [`Analyzers failed: ${errorText(err)}`],
      skipped: undefined,
    }));
    for (const note of ran.notes) trace?.note(note);
    analyzerHits = ran.hits;
    analyzerNote = ran.skipped ?? "";
    run.analyzersSection = buildSlackReviewAnalyzers(
      formatSlackAnalyzerHits(ran.hits, { commentable: run.diff.commentable }),
    );
    if (run.analyzersSection) run.user = firstReviewUser(run);
  }
  // --- Docs drift (docsDrift): doc lines that still name what the PR removes or renames. Findings
  // for every model; the section only for an API model (a CLI prompt is already sized).
  if (run.reviewer.docsDrift.enabled) {
    const drift = await readDocsDrift({
      settings: run.reviewer.docsDrift,
      files: pull.files,
      ...(checkout ? { dir: checkout.dir } : {}),
      ...(ctx.deps.docsDriftGrep ? { grep: ctx.deps.docsDriftGrep } : {}),
      // A pinned replay (benchmark) would search today's linked repos: their own docs only.
      ...(job.pin
        ? {}
        : {
            linked: {
              pr,
              repos: () => (ctx.deps.linkedRepos ? ctx.deps.linkedRepos() : ctx.store.loadRepos()),
              patterns: run.reviewer.crossRepoImpact.repos,
              max: run.reviewer.crossRepoImpact.maxRepos,
              forges: config.forges,
              freshToken: (row) =>
                ctx.deps.freshForgeToken
                  ? ctx.deps.freshForgeToken(row)
                  : withFreshForgeToken(ctx.store, row, ctx.deps.fetch ?? fetch),
              parentDir: ctx.checkoutsDir(),
              ...(ctx.deps.crossRepoGrep ? { grep: ctx.deps.crossRepoGrep } : {}),
            },
          }),
    }).catch((err: unknown) => ({
      section: "",
      findings: [],
      names: [],
      note: `Docs drift: failed (${errorText(err).slice(0, 120)})`,
      usage: "",
    }));
    if (drift.note) trace?.note(drift.note);
    run.docsDrift = drift;
    if (drift.section && !pick.cli) run.user = firstReviewUser(run);
  }
  // --- end docs drift
  // Coverage of changed lines: the artifact, else `coverage.path` in the clone. Never throws.
  await finishReviewCoverage(ctx, run, checkout, coverageStarted);
  if (run.coverage?.section) run.user = firstReviewUser(run);
  const reviewer = run.reviewer;
  // --- Suggested reviewers (suggestReviewers): CODEOWNERS and recent authors, read while the
  // model runs. Never fails the review.
  const suggesting = suggestReviewersFor({
    reviewer,
    forge: ctx.forge,
    account,
    pr,
    baseRef: pull.baseRef,
    changedPaths,
    ...(pull.author ? { author: pull.author } : {}),
    ...(checkout ? { checkout } : {}),
  }).catch(() => ({ reviewers: [], note: "" }));
  // --- Specialist passes (specialistPasses) on large or risky PRs; never with split parts.
  const specialistGate = slackSpecialistGate(reviewer, run.incremental?.files ?? pull.files);
  let specialistNote = "";
  if (specialistGate.run && run.parts.length) {
    specialistNote = "specialist passes skipped: reviewed in parts";
    trace?.note("Specialist passes skipped: the PR is reviewed in parts");
  } else if (reviewer.specialistPasses && !specialistGate.run) {
    trace?.note(`Specialist passes not run: ${specialistGate.reason}`);
  } else if (specialistGate.run && specialistGate.irrelevant?.length) {
    trace?.note(
      `Specialist passes left out, no relevant file changed: ${specialistGate.irrelevant.join(", ")}`,
    );
  }
  // --- end specialist gate
  // --- Visual check (visualCheck): screenshots of the preview while the model runs. Not on
  // benchmark replays, whose head has no preview. Never fails the review.
  const visual =
    reviewer.visualCheck.enabled && !job.pin
      ? startVisualCheck(ctx.deps, {
          reviewer,
          account,
          pr,
          pull,
          ...(trace ? { trace } : {}),
          ...(job.messageTs && !job.dryRun
            ? { post: { channelId: job.channelId, threadTs: job.messageTs } }
            : {}),
        }).catch((err: unknown): VisualCapture => ({
          record: {
            shots: [],
            posted: 0,
            findings: 0,
            skipped: `it failed (${errorText(err).slice(0, 80)})`,
          },
          images: [],
        }))
      : undefined;
  return Object.assign(run, {
    ...(visual ? { visual } : {}),
    checkout,
    checkoutNote,
    analyzerHits,
    analyzerNote,
    suggesting,
    specialistGate,
    specialistNote,
  });
}

/**
 * The model passes: the whole diff or each part (posting what each part found), then the
 * specialist passes. Usage counts against the daily budget whatever happens; a failed call ends
 * the review (retryable when the error usually passes). Ends with the usage line.
 */
export async function runReviewPasses(
  ctx: ReviewPipelineContext,
  run: ReviewPrepared,
): Promise<ReviewStage<ReviewModelRan>> {
  const { job, config, pick, checkout, checkoutNote, trace, parts, modelLabel } = run;
  const { analyzerNote, specialistGate, specialistNote, repoFile, dismissed, anchorOf } = run;
  const reviewer = run.reviewer;
  const system = run.system;
  const user = run.user;
  // A split PR is several reviews in one: each part may keep the reviewer's comment cap.
  const capReviewer = {
    ...reviewer,
    maxComments: slackReviewCommentCap(reviewer.maxComments, parts.length),
  };
  // Path rules with their own floor apply it to findings on their files.
  const minSeverityFor = (path: string) => run.effective.minSeverityFor(path);
  const partSettle = (text: string, shown: CompactDiff) =>
    settleSlackReview(parseSlackReviewResult(text), shown, run.reviewer, {
      dismissed: withStackDismissals(run, dismissed),
      anchorOf,
      minSeverityFor,
    });
  const started = ctx.now();
  const texts: string[] = [];
  /** `partialReviews`: parts whose model call failed, left out of the review. */
  const failedParts: Array<{ index: number; reason: string; error: unknown }> = [];
  let lookups = 0;
  let capped = false;
  let specialists: SpecialistRun | undefined;
  /**
   * The clone stays until `verifyFindings` and `proveFindings` are done with it, and goes on
   * every path after.
   */
  let keepCheckout = false;
  let released = false;
  const releaseCheckout = async () => {
    if (released) return;
    released = true;
    await checkout?.dispose().catch(() => undefined);
  };
  const usage: TokenUsage & { cacheWriteTokens?: number } = { inputTokens: 0, outputTokens: 0 };
  try {
    const users = parts.length ? parts.map((_part, i) => buildReviewUser(run, i)) : [user];
    if (checkoutNote) trace?.note(checkoutNote);
    // Replies an earlier run of this PR at this head got before it failed: reused, not paid for again.
    // Matched without the live context: CI finishing or a new comment doesn't undo the work.
    const keys = users.map((_partUser, i) =>
      reviewCheckpointKey({
        system,
        user: buildReviewUser(run, parts.length ? i : undefined, { live: false }),
        providerId: pick.provider.id,
        model: pick.model,
        checkout: Boolean(checkout),
      }),
    );
    const saved = job.dryRun
      ? {}
      : await loadReviewCheckpoint(ctx, job.reviewer, run.pr, run.pull.headSha);
    const reused = keys.filter((key) => saved[key]).length;
    if (reused) {
      const what =
        users.length > 1
          ? `${reused} of ${users.length} parts`
          : "the review the model already wrote";
      trace?.note(`Checkpoint: reusing ${what} from an earlier run that didn't finish`);
      await ctx.postText(
        job,
        `:recycle: Picking up where the last run stopped: reusing ${what}${users.length > 1 && reused < users.length ? `, reviewing the other ${users.length - reused}` : ""}.`,
      );
    }
    const partialOk = reviewer.partialReviews && users.length > 1;
    for (const [index, partUser] of users.entries()) {
      const label = users.length > 1 ? `Part ${index + 1} of ${users.length}` : "Reply";
      if (users.length > 1) trace?.note(label);
      const hit = saved[keys[index]!];
      if (hit) {
        // Already posted in the thread by the run that saved it.
        trace?.note(`${label}: reused from the checkpoint`);
        texts.push(hit.text);
        lookups += hit.lookups;
        continue;
      }
      trace?.prompt(partUser);
      let out: Awaited<ReturnType<typeof runReviewModelForJson>>;
      try {
        out = await runReviewModelForJson(ctx.complete, {
          reviewer,
          pick,
          system,
          user: partUser,
          checkout,
          usage,
          trace,
          // With parts, one bad part must not end the run: the parts already done are kept.
          keepOnRetryError: users.length > 1,
          label,
        });
      } catch (err) {
        // `partialReviews`: a failed part is left out and the rest carry on; with every part
        // failed (or the option off) the review fails as before.
        if (!partialOk) throw err;
        const reason = modelCallFailure(err);
        failedParts.push({ index, reason, error: err });
        texts.push("");
        trace?.note(`${label} failed, left out of a partial review: ${reason}`);
        await ctx.postText(
          job,
          `:warning: ${run.label} part ${index + 1} of ${users.length} failed (${reason}). Carrying on with the other parts; its files will be listed as not reviewed.`,
        );
        continue;
      }
      texts.push(out.text);
      lookups += out.lookups;
      capped = capped || out.capped;
      // Only a reply that parses is worth reusing; one cut short at the cost cap is not complete.
      if (!job.dryRun && !out.capped && !unusableReply(out.text)) {
        await saveReviewCheckpointReply(
          ctx,
          job.reviewer,
          run.pr,
          run.pull.headSha,
          keys[index]!,
          { text: out.text, lookups: out.lookups },
          pick.cli
            ? {
                from: cliBudgetSource(reviewer, run.cliLimit),
                maxDiffChars: run.budget.maxDiffChars,
                maxFileChars: run.budget.maxFileChars,
              }
            : undefined,
        );
      }
      if (users.length > 1) {
        await sayPartDone(ctx, job, index, parts, out.text, partSettle, reviewer.postPartFindings);
      }
    }
    if (failedParts.length && failedParts.length === users.length) throw failedParts[0]!.error;
    if (specialistGate.run && !parts.length) {
      specialists = await runSpecialistPasses(ctx.complete, {
        reviewer,
        pick,
        passes: specialistGate.passes,
        system,
        user,
        checkout,
        usage,
        trace,
        now: () => ctx.now(),
      });
      lookups += specialists.lookups;
      capped = capped || specialists.readCapped;
    }
    keepCheckout = (reviewer.verifyFindings || reviewer.proveFindings.enabled) && Boolean(checkout);
  } catch (err) {
    await unreactWorking(ctx, job);
    const message = errorText(err);
    // No CLI sandbox won't pass on a retry, whatever words its reason uses ("network").
    const noSandbox = err instanceof ReviewSandboxError;
    const reason = modelCallFailure(err);
    trace?.note(`Failed: ${reason}`);
    // A rate limit or quota error is when the provider's usage matters most.
    const providerUsage = (await ctx.quota.line(pick.provider, config)) ?? "";
    await ctx.say(job, "failed", { reason, model: modelLabel, providerUsage });
    return {
      done: await finishReview(ctx, run, {
        outcome: "failed",
        reason,
        model: modelLabel,
        usage,
        ...(isTransientReviewError(message) && !job.retry && !noSandbox
          ? { retryable: true, ...retryAfter(message) }
          : {}),
      }),
    };
  } finally {
    if (!keepCheckout) await releaseCheckout();
    await ctx.deps.budgets
      ?.record(
        { id: `slack-reviewer:${reviewer.id}`, providerId: pick.provider.id, model: pick.model },
        usage,
        config,
      )
      .catch(() => undefined);
  }
  const usd = estimateUsd(usage, resolveUsageRates(pick.provider, pick.model));
  const notes = [
    checkoutNote,
    analyzerNote,
    run.crossRepoUsage,
    run.overlap.usage,
    run.docsDrift?.usage ?? "",
    checkout?.languageServerNote?.() ?? "",
    capped ? `stopped reading at the $${reviewer.maxCostUsd.toFixed(2)} cost cap` : "",
    job.reviewer.repoConfig && repoFile?.error ? `review config ignored: ${repoFile.error}` : "",
    specialists?.note ?? specialistNote,
    productionUsageBit(run.production, run.production.strict),
    run.flags.usage,
    failedParts.length
      ? `part${failedParts.length === 1 ? "" : "s"} ${failedParts.map((row) => row.index + 1).join(", ")} of ${parts.length} not reviewed: ${failedParts[0]!.reason}`
      : "",
  ].filter(Boolean);
  const partial: SlackReviewRun["partial"] = failedParts.length
    ? {
        parts: parts.length,
        missed: failedParts.map((row) => row.index + 1),
        files: [...new Set(failedParts.flatMap((row) => parts[row.index]!.reviewed))],
      }
    : undefined;
  // Read after the model call, so it includes this review's spend where the vendor is quick.
  const providerUsage = (await ctx.quota.line(pick.provider, config)) ?? "";
  const ran = Object.assign(run, {
    partial,
    partialReasons: failedParts.map((row) => row.reason),
    capReviewer,
    minSeverityFor,
    specialists,
    texts,
    usage,
    usd,
    notes,
    providerUsage,
    usageLine: "",
    releaseCheckout,
  });
  const usageLineNow = () =>
    formatSlackReviewUsage({
      model: modelLabel,
      ...usage,
      usd: ran.usd,
      elapsedMs: ctx.now() - started,
      ...(checkout && !pick.cli ? { lookups } : {}),
      ...(notes.length ? { note: notes.join(" · ") } : {}),
      providerUsage,
    });
  const withUsage = Object.assign(ran, { usageLineNow });
  withUsage.usageLine = usageLineNow();
  return { run: withUsage };
}

/**
 * Merge the passes, settle the findings (floor, confidence, cap, inline vs general), note which
 * earlier findings were fixed, and give serious and uncertain findings a second look before they
 * are posted. A reply that doesn't parse ends the review. The clone goes at the end.
 */
export async function settleReviewFindings(
  ctx: ReviewPipelineContext,
  run: ReviewModelRan,
): Promise<ReviewStage<ReviewSettled>> {
  const { job, pr, pull, config, pick, checkout, trace, modelLabel, texts, specialists } = run;
  const { diff, capReviewer, dismissed, anchorOf, minSeverityFor, priorFindings } = run;
  const { usage, notes, providerUsage, releaseCheckout, analyzerHits } = run;
  const reviewer = run.reviewer;
  let settled: ReturnType<typeof settleSlackReview>;
  let triage: SlackReviewResult["triage"];
  let releaseNote: string | undefined;
  let progress = "";
  let resolvedPrior: SlackPriorFinding[] = [];
  let specialistRecord: SlackReviewRun["specialists"];
  const notesBefore = notes.length;
  try {
    const mergedPasses = mergeSpecialistResults(
      mergeSlackReviewResults(
        readPartResults(texts, notes, trace, new Set(run.partial?.missed.map((n) => n - 1))),
      ),
      specialists,
      trace,
    );
    const parsed = withCoverageFindings(withModelFreeFindings(mergedPasses.result, run), run);
    specialistRecord = mergedPasses.record;
    triage = parsed.triage;
    releaseNote = parsed.releaseNote;
    settled = settleSlackReview(parsed, diff, capReviewer, {
      dismissed: withStackDismissals(run, dismissed),
      anchorOf,
      minSeverityFor,
    });
    resolvedPrior = (parsed.previous ?? [])
      .filter((row) => row.resolved)
      .flatMap((row) => (priorFindings[row.id - 1] ? [priorFindings[row.id - 1]!] : []));
    progress = formatSlackRereviewProgress(priorFindings.length, parsed.previous);
  } catch (err) {
    await releaseCheckout();
    await unreactWorking(ctx, job);
    const reason = errorText(err);
    await ctx.say(job, "failed", {
      reason,
      model: modelLabel,
      usage: run.usageLine,
      providerUsage,
    });
    return {
      done: await finishReview(ctx, run, {
        outcome: "failed",
        reason,
        model: modelLabel,
        usage,
        usd: run.usd,
      }),
    };
  }
  const forcedNote = formatSlackDependencyNote(run.checks.dependencySummary);
  if (forcedNote) notes.push(forcedNote);
  // A part left out (readPartResults) added its note after the usage line was made.
  if (notes.length !== notesBefore) run.usageLine = run.usageLineNow();
  if (run.checks.secretHits.length) {
    notes.push(
      `secret scan: ${run.checks.secretHits.length} credential${run.checks.secretHits.length === 1 ? "" : "s"}`,
    );
  }
  if (forcedNote || run.checks.secretHits.length) run.usageLine = run.usageLineNow();
  if (settled.findings.length) {
    trace?.note(
      `Findings: ${settled.findings
        .map(
          (row) =>
            `#${row.id} ${row.severity}/${row.confidence ?? "medium"}${row.category ? ` ${row.category}` : ""} ${slackFindingWhere(row)}`,
        )
        .join("; ")}`,
    );
  }

  // Second look at serious and uncertain findings before they are posted. Never fails the review.
  let verification: SlackReviewVerification | undefined;
  const toVerify = reviewer.verifyFindings
    ? slackFindingsToVerify(settled.findings, reviewer.verifyScope)
    : [];
  if (toVerify.length) {
    const usd = run.usd;
    if (reviewer.maxCostUsd > 0 && usd !== undefined && usd >= reviewer.maxCostUsd) {
      notes.push("not verified: at the cost cap");
    } else {
      const sources = checkout
        ? await verifySourcesFromCheckout(checkout.dir, toVerify).catch(
            () => new Map<string, string>(),
          )
        : new Map<string, string>();
      // Language-server diagnostics on the changed lines: evidence beside the analyzer hits.
      const diagnosticHits =
        checkout?.diagnostics && reviewer.languageServers
          ? slackDiagnosticsAsHits(await checkout.diagnostics().catch(() => []))
          : [];
      if (diagnosticHits.length) {
        trace?.note(`Diagnostics on changed lines for the check: ${diagnosticHits.length}`);
      }
      const evidence = [...analyzerHits, ...diagnosticHits];
      const checked = await verifyReviewFindings(
        { complete: ctx.complete, budgets: ctx.deps.budgets },
        {
          reviewer,
          config,
          pick,
          findings: settled.findings,
          files: pull.files,
          sources,
          pull: { owner: pr.owner, repo: pr.repo, number: pr.number, title: pull.title },
          trace,
          checkout,
          ...(usd !== undefined ? { spentUsd: usd } : {}),
          ...(evidence.length ? { analyzerHits: evidence } : {}),
        },
      );
      verification = checked.verification;
      addUsage(usage, checked.usage);
      if (checked.usd !== undefined) run.usd = (usd ?? 0) + checked.usd;
      notes.push(
        formatSlackVerifyNote(verification) +
          (checked.model !== pick.model && checked.model ? ` (${checked.model})` : ""),
      );
      if (!verification.failed) {
        // Numbers, inline/body split and the verdict all follow from what is left.
        settled = settleSlackReview(
          { verdict: settled.verdict, summary: settled.summary, comments: checked.comments },
          diff,
          capReviewer,
          { anchorOf, minSeverityFor },
        );
      }
    }
    run.usageLine = run.usageLineNow();
  }

  // Try to reproduce serious bug findings with a test in a no-network container. Never fails
  // the review; the clone is still on disk for it.
  let proveRecord: SlackReviewProveRecord | undefined;
  if (reviewer.proveFindings.enabled) {
    const proved = await proveReviewFindings(
      { complete: ctx.complete, budgets: ctx.deps.budgets },
      {
        reviewer,
        config,
        pick,
        findings: settled.findings,
        changedPaths: (run.incremental?.files ?? pull.files)
          .filter((row) => row.status !== "removed" && !diff.ignored.includes(row.path))
          .map((row) => row.path),
        pull: { owner: pr.owner, repo: pr.repo, number: pr.number, title: pull.title },
        trace,
        ...(checkout ? { checkout } : {}),
        parentDir: ctx.checkoutsDir(),
        ...(run.usd !== undefined ? { spentUsd: run.usd } : {}),
        ...(ctx.deps.prove ? { sandbox: ctx.deps.prove } : {}),
      },
    ).catch((err: unknown) => ({
      comments: settled.findings,
      record: {
        tried: 0,
        reproduced: 0,
        notReproduced: 0,
        inconclusive: 0,
        skipped: `the prover failed (${errorText(err).slice(0, 120)})`,
      } as SlackReviewProveRecord,
      usage: { inputTokens: 0, outputTokens: 0 },
      usd: undefined,
    }));
    proveRecord = proved.record;
    addUsage(usage, proved.usage);
    if (proved.usd !== undefined) run.usd = (run.usd ?? 0) + proved.usd;
    const note = formatSlackProveNote(proveRecord);
    if (note) notes.push(note);
    if (proveRecord?.tried || proveRecord?.existingTests) {
      // Confidence changed and existing-test findings may have joined: rank and number again.
      settled = settleSlackReview(
        { verdict: settled.verdict, summary: settled.summary, comments: proved.comments },
        diff,
        { ...capReviewer, maxComments: Math.max(capReviewer.maxComments, proved.comments.length) },
        { anchorOf, minSeverityFor },
      );
    }
    run.usageLine = run.usageLineNow();
  }

  // Visual check: the screenshots taken beside the model, and what a vision model sees in them.
  let visualRecord: SlackReviewVisualRecord | undefined;
  const capture = await run.visual;
  if (capture) {
    visualRecord = { ...capture.record };
    const inspected = await inspectVisualShots(
      { complete: ctx.complete, budgets: ctx.deps.budgets },
      {
        reviewer,
        config,
        pick,
        capture,
        pull: { owner: pr.owner, repo: pr.repo, number: pr.number, title: pull.title },
        ...(trace ? { trace } : {}),
        ...(run.usd !== undefined ? { spentUsd: run.usd } : {}),
      },
    ).catch((err: unknown) => ({
      comments: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      usd: undefined,
      note: `inspect failed (${errorText(err).slice(0, 80)})`,
    }));
    addUsage(usage, inspected.usage);
    if (inspected.usd !== undefined) run.usd = (run.usd ?? 0) + inspected.usd;
    if (inspected.note) visualRecord.inspectNote = inspected.note;
    // Accessibility (visualCheck.accessibility): axe's new violations join the findings too.
    const a11yComments = capture.a11y?.comments ?? [];
    if (capture.a11y) visualRecord.accessibility = capture.a11y.record;
    if (inspected.comments.length) visualRecord.findings = inspected.comments.length;
    if (inspected.comments.length || a11yComments.length) {
      const comments = [...settled.findings, ...inspected.comments, ...a11yComments];
      settled = settleSlackReview(
        { verdict: settled.verdict, summary: settled.summary, comments },
        diff,
        capReviewer,
        { anchorOf, minSeverityFor },
      );
    }
    const note = formatSlackVisualNote(visualRecord);
    if (note) notes.push(note);
    const a11yNote = formatSlackA11yNote(visualRecord.accessibility);
    if (a11yNote) notes.push(a11yNote);
    run.usageLine = run.usageLineNow();
  }
  await releaseCheckout();
  return {
    run: Object.assign(run, {
      settled,
      triage,
      releaseNote,
      progress,
      resolvedPrior,
      specialistRecord,
      verification,
      proveRecord,
      ...(visualRecord ? { visualRecord } : {}),
    }),
  };
}

/** This PR's dismissals, plus those of the lower PRs of its stack (`stackedPrs`). */
export function withStackDismissals(
  run: Pick<ReviewModelRan, "reviewer" | "stackDismissed">,
  dismissed: SlackPriorFinding[],
): SlackPriorFinding[] {
  return run.reviewer.stackedPrs && run.stackDismissed?.length
    ? mergeSlackStackDismissals(dismissed, [run.stackDismissed])
    : dismissed;
}

/**
 * Add the secret scan's blockers and the dependency check's advisories to the model's findings,
 * and mask any secret the model quoted (it can read one from the clone).
 */
export function withModelFreeFindings(
  result: SlackReviewResult,
  run: Pick<ReviewModelRan, "checks" | "docsDrift">,
): SlackReviewResult {
  const { secretHits, advisories } = run.checks;
  const licenseFindings = run.checks.licenseFindings ?? [];
  const drift = run.docsDrift?.findings ?? [];
  if (!secretHits.length && !advisories.length && !licenseFindings.length && !drift.length) {
    return result;
  }
  const redact = (text: string) => redactSlackSecrets(text, secretHits);
  const comments = result.comments.map((row) => ({
    ...row,
    body: redact(row.body),
    ...(row.suggestion !== undefined ? { suggestion: redact(row.suggestion) } : {}),
  }));
  return {
    ...result,
    summary: redact(result.summary),
    comments: mergeSlackForcedFindings(comments, [
      ...slackSecretFindings(secretHits),
      ...slackDependencyFindings(advisories),
      ...licenseFindings,
      ...drift,
    ]),
  };
}

/**
 * Each part's parsed reply. With parts, one that still doesn't parse (after the retry in
 * `runReviewModelForJson`) is left out, with a note and a line in the summary, so the parts that
 * did answer are not thrown away. Throws when no reply parses, or for a single-pass review.
 */
export function readPartResults(
  texts: string[],
  notes: string[],
  trace?: { note(text: string): void },
  /** Parts (0-based) whose model call failed in a partial review: left out, noted elsewhere. */
  failed: ReadonlySet<number> = new Set(),
): Array<SlackReviewResult | undefined> {
  if (texts.length <= 1) return texts.map((text) => parseSlackReviewResult(text));
  let firstError: unknown;
  const unread: number[] = [];
  const results = texts.map((text, i) => {
    if (failed.has(i)) return undefined;
    try {
      return parseSlackReviewResult(text);
    } catch (err) {
      firstError ??= err;
      unread.push(i + 1);
      trace?.note(`Part ${i + 1} of ${texts.length} left out: ${errorText(err)}`);
      return undefined;
    }
  });
  if (unread.length + failed.size >= texts.length) {
    throw firstError ?? new Error("every part failed");
  }
  if (unread.length) {
    notes.push(
      `part${unread.length === 1 ? "" : "s"} ${unread.join(", ")} of ${texts.length} not reviewed: reply couldn't be read`,
    );
  }
  return results;
}

/** Why `text` is not a usable review reply, or undefined when it parses. */
function unusableReply(text: string): string | undefined {
  try {
    parseSlackReviewResult(text);
    return undefined;
  } catch (err) {
    return errorText(err);
  }
}

/**
 * `runReviewModel`, run once more when its reply has no usable JSON object: the prompt again,
 * with the earlier reply quoted and a reminder to answer with the object only, so a model that
 * answered in prose (or was cut off) mostly restates what it found. Skipped at the cost cap. With
 * `keepOnRetryError`, a retry that fails returns the first reply rather than throwing, so the
 * caller can keep the other parts.
 */
export async function runReviewModelForJson(
  complete: Parameters<typeof runReviewModel>[0],
  input: Parameters<typeof runReviewModel>[1] & { keepOnRetryError?: boolean; label?: string },
): Promise<Awaited<ReturnType<typeof runReviewModel>>> {
  const { keepOnRetryError, label = "Reply", ...rest } = input;
  const first = await runReviewModel(complete, rest);
  const reason = unusableReply(first.text);
  if (!reason) return first;
  const { reviewer, pick, usage, trace } = rest;
  const usd = estimateUsd(usage, resolveUsageRates(pick.provider, pick.model));
  if (reviewer.maxCostUsd > 0 && usd !== undefined && usd >= reviewer.maxCostUsd) {
    trace?.note(`${label}: ${reason}; not retried, at the cost cap`);
    return first;
  }
  trace?.note(`${label}: ${reason}; asking once more for the JSON object`);
  const user = `${rest.user}\n\n${slackReviewJsonRetry(first.text, reason)}`;
  trace?.prompt(user);
  try {
    const again = await runReviewModel(complete, { ...rest, user });
    const merged = {
      lookups: first.lookups + again.lookups,
      capped: first.capped || again.capped,
    };
    const still = unusableReply(again.text);
    if (still) trace?.note(`${label}: retry did not help either (${still})`);
    // A retry that still fails keeps the longer reply: it is the likelier to be worth reading.
    return {
      ...merged,
      text: still && first.text.length > again.text.length ? first.text : again.text,
    };
  } catch (err) {
    if (!keepOnRetryError) throw err;
    trace?.note(`${label}: retry failed (${errorText(err)})`);
    return first;
  }
}

/** The wait the provider named in its error, for the service's retry. */
function retryAfter(message: string): { retryAfterMs?: number } {
  const ms = retryAfterHintMs(message);
  return ms ? { retryAfterMs: ms } : {};
}
