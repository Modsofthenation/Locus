/**
 * One review, as named stages: gates and settings (here), context and the diff plan
 * (`reviewPipelinePlan.ts`), the clone, model passes, settling and verification
 * (`reviewPipelineModel.ts`), and posting (`reviewPipelinePost.ts`). Each stage takes the run
 * state from the one before (`reviewRun.ts`) and either hands it on or ends the review with a run.
 */
import { validatedRoute } from "./reviewRouting.js";
import {
  buildSlackReviewSystem,
  slackReviewPullKey,
  slackReviewPullLabel,
  slackLocalBranchDismissed,
  type GitForgeAccount,
  type SlackReviewRun,
} from "@locus/shared";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import {
  finishReview,
  linkedRepoPrompt,
  resolveRunSettings,
  skipReview,
  unreactWorking,
  type ReviewConfigured,
  type ReviewGated,
  type ReviewPipelineContext,
  type ReviewPull,
  type ReviewRunFields,
  type ReviewStage,
  type ReviewStart,
} from "./reviewRun.js";
import {
  legacyReviewedSha,
  reviewerStateFor,
  slackReviewRounds,
  SKIP_THREAD_KEY,
  type ReviewJob,
} from "./reviewerState.js";
import { gateReviewJob } from "./reviewJobGates.js";
import { errorText, isFinishedPullState, pickReviewProvider } from "./reviewerHelpers.js";
import { dismissFromForge } from "./reviewerThreads.js";
import { repoConfigFromForge } from "./reviewerRepoContext.js";
import { announceReview, gatherReviewContext, planReviewDiff } from "./reviewPipelinePlan.js";
import {
  prepareReviewCheckout,
  runReviewPasses,
  settleReviewFindings,
} from "./reviewPipelineModel.js";
import { postReviewResult } from "./reviewPipelinePost.js";
import { fixLoopPriorFindings } from "./reviewerFixLoop.js";
import { openReviewGate } from "./reviewerGate.js";
import { uploadReviewSarif } from "./reviewerCodeScanning.js";
import { readReviewStack } from "./reviewStack.js";
import { readLocalReviewPull } from "./reviewLocal.js";

/** Review one PR: each stage in turn, until one ends the review. */
export async function runReview(
  ctx: ReviewPipelineContext,
  job: ReviewJob,
  trace?: SlackReviewTraceRecorder,
): Promise<SlackReviewRun> {
  const { pr } = job;
  const label = slackReviewPullLabel(pr);
  const start: ReviewStart = {
    startedAt: ctx.now(),
    job,
    pr,
    label,
    base: {
      reviewerId: job.reviewer.id,
      pr: label,
      url: job.url,
      ...(job.dryRun ? { dryRun: true } : {}),
    },
    trace,
    reviewer: job.reviewer,
    resolvedRun: {},
  };
  try {
    return await runReviewStages(ctx, start);
  } catch (err) {
    return failUnexpectedly(ctx, start, err);
  }
}

/**
 * A stage threw instead of ending the review with a run: say so in the thread, take the
 * "reviewing now" reaction off, and record the failure, so nothing is left looking busy and the
 * queue entry is dropped like any other finished review. Never throws.
 */
async function failUnexpectedly(
  ctx: ReviewPipelineContext,
  run: ReviewStart,
  err: unknown,
): Promise<SlackReviewRun> {
  const reason = `something went wrong while reviewing (${errorText(err)})`;
  run.trace?.note(`Failed unexpectedly: ${errorText(err)}`);
  const { job } = run;
  await unreactWorking(ctx, job).catch(() => undefined);
  await ctx.say(job, "failed", { reason }).catch(() => undefined);
  const sha = (run as Partial<Pick<ReviewGated, "pull">>).pull?.headSha;
  try {
    return await finishReview(ctx, run, { outcome: "failed", reason }, sha);
  } catch {
    return {
      ...run.base,
      ...run.resolvedRun,
      outcome: "failed",
      reason,
      at: new Date(ctx.now()).toISOString(),
    };
  }
}

/** Every stage of one review, from the gates to the post. */
async function runReviewStages(
  ctx: ReviewPipelineContext,
  start: ReviewStart,
): Promise<SlackReviewRun> {
  const { job, trace } = start;
  const gated = await gateReview(ctx, start);
  if ("done" in gated) return gated.done;
  // Merge gate: pending now, the result (or why there is none) once the review ends.
  const closeGate = await openReviewGate(ctx, {
    reviewer: job.reviewer,
    job,
    sha: gated.run.pull.headSha,
    account: gated.run.account,
    ...(trace ? { trace } : {}),
  }).catch(() => undefined);
  let done: SlackReviewRun | undefined;
  try {
    done = await reviewGated(ctx, gated.run);
    return done;
  } finally {
    await closeGate?.(done).catch(() => undefined);
    // Code scanning: the PR's open findings replace its last upload (never throws).
    await uploadReviewSarif(ctx, {
      reviewer: job.reviewer,
      job,
      sha: gated.run.pull.headSha,
      account: gated.run.account,
      run: done,
      ...(trace ? { trace } : {}),
    });
  }
}

/** Every stage after the gates. */
async function reviewGated(ctx: ReviewPipelineContext, run: ReviewGated): Promise<SlackReviewRun> {
  const configured = await resolveReviewSettings(ctx, run);
  const withContext = await gatherReviewContext(ctx, configured);
  const planned = await planReviewDiff(ctx, withContext);
  if ("done" in planned) return planned.done;
  const announced = await announceReview(ctx, planned.run);
  const prepared = await prepareReviewCheckout(ctx, announced);
  const ran = await runReviewPasses(ctx, prepared);
  if ("done" in ran) return ran.done;
  const settled = await settleReviewFindings(ctx, ran.run);
  if ("done" in settled) return settled.done;
  return postReviewResult(ctx, settled.run);
}

/**
 * Gates before any model call: a provider, the PR read (or a benchmark's pinned diff), draft,
 * labels, opt-out and already-reviewed commits. Also takes dismissals from the PR's comments and
 * the earlier findings a follow-up hands the model.
 */
async function gateReview(
  ctx: ReviewPipelineContext,
  run: ReviewStart,
): Promise<ReviewStage<ReviewGated>> {
  const { job, pr, trace } = run;
  const reviewer = run.reviewer;
  const finish = (fields: ReviewRunFields, sha?: string) => finishReview(ctx, run, fields, sha);
  const skip = (reason: string, sha?: string, overridable = false) =>
    skipReview(ctx, run, reason, sha, overridable);

  const earlyGate = gateReviewJob({ reviewer, pr, job });
  if (earlyGate.action === "silent-skip") {
    return { done: await finish({ outcome: "skipped", reason: earlyGate.reason }) };
  }

  const config = await ctx.store.loadConfig();
  const firstPick = pickReviewProvider(config, reviewer);
  if (!firstPick) {
    await ctx.say(job, "failed", {
      reason:
        "no provider can run it. Enable an API provider with a key, or pick a CLI agent for this reviewer",
    });
    return { done: await finish({ outcome: "failed", reason: "no provider" }) };
  }

  let account: GitForgeAccount;
  let pull: ReviewPull;
  try {
    account = await ctx.forgeAccount(config, pr);
    if (job.local) {
      // Review before the PR: the sent diff or the forge's compare, as a PR with no number.
      const read = await readLocalReviewPull(ctx.forge, account, pr, job.local, ctx.now(), trace);
      if ("reason" in read)
        return { done: await finish({ outcome: "failed", reason: read.reason }) };
      pull = read.pull;
      // Settings resolve from the job's reviewer, so the clone is turned off there.
      if (read.noClone) job.reviewer = run.reviewer = { ...job.reviewer, cloneRepo: false };
    } else pull = await ctx.forge.getPull(account, pr.owner, pr.repo, pr.number);
  } catch (err) {
    const reason = `couldn't read the PR (${errorText(err)})`;
    await ctx.say(job, "failed", { reason });
    return { done: await finish({ outcome: "failed", reason }) };
  }

  if (job.pin) {
    // Benchmark: the diff humans reviewed, not today's. The PR's comments are the expected
    // answers and its CI is for another commit, so neither goes to the model.
    const files = await ctx.forge
      .compareCommits?.(account, pr.owner, pr.repo, job.pin.baseSha, job.pin.headSha)
      .catch(() => undefined);
    if (!files?.length) {
      return {
        done: await finish({
          outcome: "failed",
          reason: `couldn't read the diff from ${job.pin.baseSha.slice(0, 7)} to ${job.pin.headSha.slice(0, 7)}`,
        }),
      };
    }
    pull = { ...pull, headSha: job.pin.headSha, files, comments: [], checks: [] };
  }

  if (isFinishedPullState(pull.state) && !job.dryRun) {
    // Merged or closed: stop watching its thread now rather than at the next state check.
    const rs = reviewerStateFor(await ctx.loadState(), reviewer);
    const prKey = slackReviewPullKey(pr);
    for (const key of Object.keys(rs.threads ?? {})) {
      if (key === prKey || key.startsWith(`${prKey}${SKIP_THREAD_KEY}`)) delete rs.threads![key];
    }
  }
  const pullGate = gateReviewJob({ reviewer, pr, job, pull });
  if (pullGate.action === "silent-skip") {
    return { done: await finish({ outcome: "skipped", reason: pullGate.reason }) };
  }
  if (pullGate.action === "skip" && pullGate.overridable) {
    return { done: await skip(pullGate.reason, pullGate.sha, true) };
  }
  if (pullGate.action === "skip") {
    await ctx.say(job, "skipped", {
      reason: pullGate.reason,
      sha: pullGate.sha?.slice(0, 7),
    });
    return { done: await finish({ outcome: "skipped", reason: pullGate.reason }, pullGate.sha) };
  }
  const state = await ctx.loadState();
  const reviewerState = reviewerStateFor(state, reviewer);
  if (!job.dryRun && (await dismissFromForge(ctx, reviewerState, job, pull.comments))) {
    await ctx.saveState().catch(() => undefined);
  }
  const prior = reviewerState.reviewed[slackReviewPullKey(pr)];
  // Only a review that ran to the end counts: a draft or opt-out skip at this commit doesn't.
  const lastReviewed = prior?.reviewedSha ?? legacyReviewedSha(prior);
  const shaGate = gateReviewJob({ reviewer, pr, job, pull, lastReviewed });
  if (shaGate.action === "skip") {
    return { done: await skip(shaGate.reason, shaGate.sha, Boolean(shaGate.overridable)) };
  }
  // Stacked PRs: the open PRs under this one, their dismissals, and a retargeted, unchanged layer.
  if (reviewer.stackedPrs && !job.pin) {
    const stacked = await readReviewStack(
      ctx.forge,
      account,
      pr,
      pull,
      reviewerState,
      prior,
      lastReviewed,
    );
    if (stacked.note) run.trace?.note(stacked.note);
    if (stacked.retargetSkip && !job.dryRun && !job.force && !job.retry && !job.fullRereview) {
      return { done: await skip(stacked.retargetSkip, pull.headSha, true) };
    }
    if (stacked.stack) {
      Object.assign(run, {
        stack: stacked.stack,
        stackFingerprint: stacked.fingerprint,
        stackDismissed: stacked.lowerDismissed,
      });
    }
  }
  // A benchmark replay starts fresh: no earlier findings or dismissals of this PR.
  // Findings dismissed in local reviews of the head branch count as dismissed here too.
  const carried = job.pin
    ? []
    : slackLocalBranchDismissed(reviewerState.localBranches, pr, pull.headRef, ctx.now());
  if (carried.length) {
    trace?.note(`${carried.length} finding(s) dismissed in local reviews of ${pull.headRef}`);
    if (job.local) job.local.carried = carried.length;
  }
  const dismissed = job.pin ? [] : [...(prior?.dismissed ?? []), ...carried];
  /** Earlier reviews of this PR that ran to the end: picks 💬 / 💬+1 / 💬+2 in round-based maps. */
  const round = slackReviewRounds(prior);
  // Follow-up: hand the model the earlier findings so it can say which were fixed. Dismissed
  // ones are settled already, so they neither go back to the model nor count as open.
  const lastFindings =
    !job.pin && prior?.findings?.length && (prior.findingsSha ?? prior.sha) !== pull.headSha
      ? prior.findings.filter(
          (row) =>
            !dismissed.some(
              (old) => old.path === row.path && old.line === row.line && old.body === row.body,
            ),
        )
      : [];
  // A fix loop's findings are checked too, even when the last review didn't repeat them.
  const priorFindings = prior
    ? fixLoopPriorFindings(reviewerState, job, pull.headSha, lastFindings)
    : lastFindings;
  return {
    run: Object.assign(run, {
      config,
      firstPick,
      account,
      pull,
      reviewerState,
      prior,
      lastReviewed,
      dismissed,
      round,
      priorFindings,
    }),
  };
}

/**
 * The settings this review runs with: a repo override, the repo's .locus/review.yml (from the
 * base branch), the linked repo's review prompt, path rules, model routes, request options.
 */
async function resolveReviewSettings(
  ctx: ReviewPipelineContext,
  run: ReviewGated,
): Promise<ReviewConfigured> {
  const { job, pr, pull, account, config, firstPick, trace } = run;
  const changedPaths = pull.files.map((row) => row.path);
  const repoFile = job.reviewer.repoConfig
    ? await repoConfigFromForge(ctx.forge, account, pr, pull.baseRef)
    : undefined;
  const linkedPrompt = job.reviewer.linkedRepoPrompt ? await linkedRepoPrompt(ctx, pr) : undefined;
  const withFile = Object.assign(run, { changedPaths, repoFile, linkedPrompt });
  const effective = resolveRunSettings(withFile);
  for (const note of effective.notes) trace?.note(note);
  if (run.reviewer.shadowRouting && !job.options && !job.dryRun && !job.pin) {
    const route = validatedRoute(job.reviewer, run.reviewerState.shadowRecords, pr, ctx.now());
    if (route) {
      const candidate = { ...run.reviewer, model: route.model };
      const selected = pickReviewProvider(config, candidate);
      if (
        selected &&
        selected.provider.id === candidate.providerId &&
        selected.model === route.model &&
        selected.provider.models.includes(route.model)
      ) {
        run.reviewer = candidate;
        const note =
          "Shadow route " +
          route.model +
          " · " +
          route.sample +
          " paired PRs · " +
          Math.round(route.saving * 100) +
          "% lower estimated cost";
        trace?.note(note);
        run.resolvedRun.effective = [...(run.resolvedRun.effective ?? []), note];
      }
    }
  }
  const pick = pickReviewProvider(config, run.reviewer) ?? firstPick;

  const checkoutMode: ReviewConfigured["checkoutMode"] = run.reviewer.cloneRepo
    ? pick.cli
      ? "cli"
      : "tools"
    : undefined;
  const system = buildSlackReviewSystem(run.reviewer, config.skills, { checkout: checkoutMode });
  return Object.assign(withFile, { effective, pick, checkoutMode, system });
}
