/**
 * "Fix until clean" (`fixLoop`): after "fix #2" starts a fix agent, watch the PR for its push,
 * re-review the new commits, check each picked finding (rerunning its proving test), report in the
 * thread, and send what is still open back to the agent, up to `maxRounds`.
 *
 * - `beginFixLoop`: a fix started (`startReviewFix`); records the loop on the thread entry.
 * - `checkFixLoop`: the thread watcher read the PR (every `fixLoopPollMs` while a loop waits);
 *   queues the verifying re-review once the head has moved and held still, or gives up after
 *   `waitMinutes`.
 * - `fixLoopPriorFindings`: the loop's findings go to the follow-up review with the earlier ones,
 *   so it says whether each is resolved even when the last review didn't repeat it.
 * - `verifyFixLoop`: after a review posted (the queued one, or a person's "re-review"), the verdicts,
 *   the report and the next round.
 *
 * The loop lives on the thread entry (`ThreadEntry.fixLoop`): it reports in that thread, it is
 * polled by the thread watcher, and it ends with the watch (merged, closed, "stop watching").
 * Pure parts: `packages/shared/src/models/slackReviewFixLoop.ts`.
 */
import {
  dropSlackFixLoopFindings,
  formatSlackFixLoopReport,
  formatSlackFixLoopStarted,
  formatSlackFixLoopTimeout,
  matchLinkedRepo,
  sameSlackSha,
  SLACK_FIX_LOOP_POLL_MS,
  slackFixLoopCheck,
  slackFixLoopNext,
  slackFixLoopNextFindings,
  slackFixLoopRunRecord,
  slackFixLoopVerdicts,
  slackReviewPullKey,
  slackReviewPullLabel,
  startSlackFixLoop,
  type LinkedRepo,
  type SlackFixFinding,
  type SlackFixLoopProof,
  type SlackPriorFinding,
  type SlackReviewer,
  type SlackReviewRun,
  type SlackReviewSeverity,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import type { ReviewJob, ReviewerState, StateFile, ThreadEntry } from "./reviewerState.js";
import type { ReviewPipelineContext, ReviewPull, ReviewSettled } from "./reviewRun.js";
import { cloneReviewCheckout } from "./reviewCheckout.js";
import { rerunFailingTests } from "./reviewProve.js";
import { errorText } from "./reviewerHelpers.js";

/** The loop is on for this reviewer (it needs fixes from the thread). */
export function fixLoopOn(reviewer: SlackReviewer): boolean {
  return reviewer.fixLoop.enabled && reviewer.fixInThread;
}

/** How often the PR of a thread with a loop is read. */
export function fixLoopPollMs(ctx: Pick<SlackReviewerContext, "deps">): number {
  return ctx.deps.fixLoopPollMs ?? SLACK_FIX_LOOP_POLL_MS;
}

function threadOf(rs: ReviewerState, job: ReviewJob): ThreadEntry | undefined {
  const thread = rs.threads?.[slackReviewPullKey(job.pr)];
  return thread && (!job.messageTs || thread.ts === job.messageTs) ? thread : undefined;
}

function slackText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * A fix just started: record the loop on the thread (replacing any earlier one) with the PR head
 * now, and return the line to add to "Started a fix …". Undefined when the loop is off or there is
 * no watched thread.
 */
export async function beginFixLoop(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
  findings: SlackFixFinding[],
  session: { id: string },
  who: { userId?: string; userName?: string },
): Promise<string | undefined> {
  const thread = threadOf(rs, job);
  if (!thread) return undefined;
  if (!fixLoopOn(job.reviewer)) {
    delete thread.fixLoop;
    return undefined;
  }
  const entry = rs.reviewed[slackReviewPullKey(job.pr)];
  const pull = await ctx.readPull(job.pr);
  const headSha = pull?.headSha ?? entry?.sha;
  if (!headSha) return undefined;
  thread.fixLoop = startSlackFixLoop({
    findings,
    headSha,
    now: ctx.now(),
    sessionId: session.id,
    requestedBy: {
      ...(who.userId ? { userId: who.userId } : {}),
      ...(who.userName ? { userName: who.userName } : {}),
    },
  });
  return formatSlackFixLoopStarted(job.reviewer.fixLoop);
}

/**
 * The thread watcher read the open PR: queue the verifying re-review once the agent's push has
 * held still for one check, or stop waiting after `waitMinutes`. Returns whether state changed.
 */
export async function checkFixLoop(
  ctx: SlackReviewerContext,
  rs: ReviewerState,
  job: ReviewJob,
  thread: ThreadEntry,
  pull: Pick<ReviewPull, "headSha">,
): Promise<boolean> {
  const loop = thread.fixLoop;
  if (!loop) return false;
  if (!fixLoopOn(job.reviewer)) {
    delete thread.fixLoop;
    return true;
  }
  const check = slackFixLoopCheck(loop, pull.headSha, ctx.now(), job.reviewer.fixLoop.waitMinutes);
  if (check.action === "timeout") {
    delete thread.fixLoop;
    await ctx.postText(
      job,
      formatSlackFixLoopTimeout({
        label: `<${job.url}|${slackReviewPullLabel(job.pr)}>`,
        ids: loop.findings.map((row) => row.id),
        waitMinutes: job.reviewer.fixLoop.waitMinutes,
        pushed: check.pushed,
      }),
    );
    return true;
  }
  const changed = JSON.stringify(check.loop) !== JSON.stringify(loop);
  thread.fixLoop = check.loop;
  if (check.action === "verify") {
    // A review already ran at this head (new commits re-reviewed on their own): it verified.
    const reviewed = rs.reviewed[slackReviewPullKey(job.pr)]?.reviewedSha;
    if (!sameSlackSha(reviewed, pull.headSha)) {
      void ctx.enqueue({
        ...job,
        rereview: true,
        fixLoop: { round: loop.round },
        ...(thread.skipped ? { force: true } : {}),
      });
    }
  }
  return changed;
}

/** Threads with a waiting loop, as `channel:ts`, for the service to poll on the loop's clock. */
export function fixLoopThreads(state: StateFile, reviewers: SlackReviewer[]): Set<string> {
  const out = new Set<string>();
  for (const reviewer of reviewers) {
    const rs = state.reviewers[reviewer.id];
    if (!rs || rs.channelId !== reviewer.channelId || !fixLoopOn(reviewer)) continue;
    for (const thread of Object.values(rs.threads ?? {})) {
      if (thread.fixLoop) out.add(`${reviewer.channelId}:${thread.ts}`);
    }
  }
  return out;
}

/** Dismissed findings leave the loop; with none left it ends. */
export function dropFixLoopFindings(
  rs: ReviewerState,
  job: ReviewJob,
  dismissed: Array<{ path: string; body: string }>,
): void {
  const thread = rs.threads?.[slackReviewPullKey(job.pr)];
  if (!thread?.fixLoop) return;
  const next = dropSlackFixLoopFindings(thread.fixLoop, dismissed);
  if (next) thread.fixLoop = next;
  else delete thread.fixLoop;
}

/**
 * The earlier findings a follow-up review checks, plus the loop's findings the last review didn't
 * carry (a round-1 re-review may say "open" without repeating one), once the head has moved past
 * the loop's start. They are checked like any earlier finding: resolved or open.
 */
export function fixLoopPriorFindings(
  rs: ReviewerState,
  job: ReviewJob,
  headSha: string,
  prior: SlackPriorFinding[],
): SlackPriorFinding[] {
  if (job.pin || job.dryRun) return prior;
  const loop = threadOf(rs, job)?.fixLoop;
  if (!loop || sameSlackSha(headSha, loop.startSha)) return prior;
  const extra = loop.findings
    .filter((row) => !prior.some((old) => old.path === row.path && old.body === row.body))
    .map((row): SlackPriorFinding => ({
      path: row.path,
      line: row.line,
      severity: row.severity as SlackReviewSeverity,
      body: row.body,
      ...(row.startLine ? { startLine: row.startLine } : {}),
      ...(row.suggestion ? { suggestion: row.suggestion } : {}),
      ...(row.failingTest ? { failingTest: row.failingTest } : {}),
    }));
  return extra.length ? [...prior, ...extra] : prior;
}

async function linkedRepos(ctx: SlackReviewerContext): Promise<LinkedRepo[]> {
  try {
    return ctx.deps.linkedRepos ? await ctx.deps.linkedRepos() : await ctx.store.loadRepos();
  } catch {
    return [];
  }
}

/** Rerun the proving tests of findings the re-review called resolved, at the new head. */
async function proofsFor(
  ctx: ReviewPipelineContext,
  run: ReviewSettled,
  findings: SlackFixFinding[],
): Promise<Partial<Record<number, SlackFixLoopProof>>> {
  const out: Partial<Record<number, SlackFixLoopProof>> = {};
  const tests = findings.flatMap((row) =>
    row.failingTest ? [{ id: row.id, test: row.failingTest }] : [],
  );
  if (!tests.length) return out;
  const fail = (reason: string) => {
    for (const row of tests) out[row.id] = { status: "error", reason };
    return out;
  };
  const settings = run.reviewer.proveFindings;
  if (!settings.enabled) return fail("proving is off, so its failing test wasn't run");
  let checkout;
  try {
    checkout = await (ctx.deps.checkout ?? cloneReviewCheckout)({
      parentDir: ctx.checkoutsDir(),
      account: run.account,
      pr: run.pr,
      headSha: run.pull.headSha,
      headRef: run.pull.headRef,
    });
  } catch (err) {
    return fail(`couldn't clone the fix to run its test (${errorText(err).slice(0, 80)})`);
  }
  try {
    const reruns = await rerunFailingTests({
      checkoutDir: checkout.dir,
      parentDir: ctx.checkoutsDir(),
      tests,
      settings,
      ...(ctx.deps.prove ? { sandbox: ctx.deps.prove } : {}),
      ...(run.trace ? { trace: run.trace } : {}),
    });
    for (const [id, rerun] of reruns) {
      out[id] =
        rerun.status === "error"
          ? { status: "error", reason: `its failing test couldn't run (${rerun.reason})` }
          : rerun.status === "failed"
            ? { status: "failed", output: rerun.output }
            : { status: "passed" };
    }
  } finally {
    await checkout.dispose().catch(() => undefined);
  }
  return out;
}

/**
 * After a review of a PR with a loop posted its reply: if the head moved past the loop's start
 * (the agent pushed), decide each loop finding, post one report, and start the next round for what
 * is still open or end the loop. Adds the round to the run for Recent reviews. Never throws.
 */
export async function verifyFixLoop(
  ctx: ReviewPipelineContext,
  run: ReviewSettled,
  finished: SlackReviewRun,
): Promise<void> {
  const { job, pr, pull } = run;
  if (job.dryRun || job.pin || !job.messageTs) return;
  const state = await ctx.loadState();
  const rs = state.reviewers[job.reviewer.id];
  const thread = rs ? threadOf(rs, job) : undefined;
  const loop = thread?.fixLoop;
  if (!rs || !thread || !loop || sameSlackSha(pull.headSha, loop.startSha)) return;
  const cfg = run.reviewer.fixLoop;
  const review = {
    previous: run.priorFindings.map((row) => ({
      path: row.path,
      line: row.line,
      body: row.body,
      resolved: run.resolvedPrior.includes(row),
    })),
    findings: run.settled.findings,
  };
  // Resolved findings with a proving test are the ones whose test decides.
  const unproved = slackFixLoopVerdicts(loop, review, {}, true);
  const toProve = cfg.requireProof
    ? loop.findings.filter(
        (row) => unproved.find((verdict) => verdict.id === row.id)?.status === "unverified",
      )
    : [];
  const proofs = await proofsFor(ctx, run, toProve);
  const verdicts = slackFixLoopVerdicts(loop, review, proofs, cfg.requireProof);
  const next = slackFixLoopNext(loop, verdicts, cfg);
  run.trace?.note(
    `Fix loop round ${loop.round}: ${verdicts.map((row) => `#${row.id} ${row.status}`).join(", ")}; ${next.action}`,
  );
  let startError: string | undefined;
  delete thread.fixLoop;
  if (next.action === "next-round") {
    const findings = slackFixLoopNextFindings(loop, verdicts);
    const repo = matchLinkedRepo(await linkedRepos(ctx), pr.repoUrl);
    if (!repo) startError = `${pr.owner}/${pr.repo} isn't linked in Locus any more`;
    else if (!ctx.deps.startFix) startError = "starting fixes isn't available in this Locus";
    else {
      try {
        const { session } = await ctx.deps.startFix(repo.id, pr.number, { findings });
        thread.fixLoop = startSlackFixLoop({
          findings,
          headSha: pull.headSha,
          now: ctx.now(),
          round: loop.round + 1,
          sessionId: session.id,
          ...(loop.requestedBy ? { requestedBy: loop.requestedBy } : {}),
        });
      } catch (err) {
        startError = slackText(errorText(err).slice(0, 160));
      }
    }
  }
  await ctx.saveState().catch(() => undefined);
  await ctx.postText(
    job,
    formatSlackFixLoopReport({
      label: `<${job.url}|${slackReviewPullLabel(pr)}>`,
      round: loop.round,
      maxRounds: cfg.maxRounds,
      verdicts,
      next,
      ...(startError ? { startError } : {}),
    }),
  );
  finished.fixLoop = slackFixLoopRunRecord(loop.round, verdicts, next);
}
