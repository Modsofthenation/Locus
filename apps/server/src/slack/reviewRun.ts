/**
 * The state one review carries from stage to stage (`reviewPipeline.ts`), what the stages reach of
 * `SlackReviewerService`, and the bookkeeping every way out of a review goes through: `finishReview`
 * (reviewed SHA, findings, fixes, feedback slot, thread watch, failure reaction) and `skipReview`.
 */
import type { OverlapRead } from "./reviewerOverlap.js";
import type { ModelFreeChecks } from "./reviewDeps.js";
import type { ReviewProductionRead } from "./reviewerProduction.js";
import type { ReviewFlagsRead } from "./reviewerFlags.js";
import type { ReviewCoverageRead } from "./reviewCoverage.js";
import {
  formatSlackPartFindings,
  mergeSlackRepoFixes,
  noteSlackShadowOutcome,
  reviewPlural,
  slackRepoFixesFrom,
  slackRepoNotesKey,
  slackReviewFindingStats,
  slackReviewPartSummary,
  slackReviewPullKey,
  slackReviewerWatchesThreads,
  type CompactDiff,
  type GitForgeAccount,
  type LocusConfig,
  type ParsedPullUrl,
  type SlackAnalyzerHit,
  type SlackFindingAnchor,
  type SlackPriorFinding,
  type SlackReviewComment,
  type SlackReviewPullInfo,
  type SlackReviewResult,
  type SlackReviewRun,
  type SlackReviewProveRecord,
  type SlackReviewVisualRecord,
  type SlackReviewStack,
  type SlackReviewStackMemo,
  type SlackReviewVerification,
  type SlackReviewer,
  type TokenUsage,
  resolveEffectiveSlackReviewer,
  settleSlackReview,
  slackReviewDiffBudget,
  slackSpecialistGate,
  summarizeSlackReviewChecks,
} from "@locus/shared";
import type { ReviewQuotaReader } from "./reviewQuota.js";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import type { ReviewCheckout } from "./reviewCheckout.js";
import type { ReviewDocsDriftRead } from "./reviewDocsDrift.js";
import type { SlackReviewerContext, SlackReviewerForge } from "./reviewerDeps.js";
import { clearReviewCheckpoint } from "./reviewCheckpoint.js";
import type { CiFailuresRead } from "./reviewCiFailures.js";
import {
  MAX_FEEDBACK_PER_REVIEWER,
  MAX_REVIEWED_PER_REVIEWER,
  legacyReviewedSha,
  recordReviewerStats,
  reviewerStateFor,
  slackReviewRounds,
  type ReviewJob,
  type ReviewedEntry,
  type ReviewerState,
} from "./reviewerState.js";
import { noteResolvedRuleEvidence } from "./reviewerRules.js";
import type { SpecialistRun } from "./reviewSpecialists.js";
import type { VisualCapture } from "./reviewerVisual.js";
import type { suggestReviewersFor } from "./reviewerSuggest.js";
import { errorText, type pickReviewProvider } from "./reviewerHelpers.js";
import { linkedRepoReviewPrompt, type RepoConfigRead } from "./reviewerRepoContext.js";
import { watchSkippedThread, watchThread } from "./reviewerThreads.js";

/** What the review stages reach of `SlackReviewerService`, beyond the shared context. */
export interface ReviewPipelineContext extends SlackReviewerContext {
  readonly quota: Pick<ReviewQuotaReader, "line">;
  /** Review clones live here, not in the OS temp folder, so a sweep only ever sees its own. */
  checkoutsDir(): string;
}

/** A stage either hands the review on or ends it with a run. */
export type ReviewStage<T> = { run: T } | { done: SlackReviewRun };

export type ReviewPull = Awaited<ReturnType<SlackReviewerForge["getPull"]>>;
export type ReviewPick = NonNullable<ReturnType<typeof pickReviewProvider>>;
/** The fields `finishReview` stamps on every run. */
export type ReviewRunBase = Pick<SlackReviewRun, "reviewerId" | "pr" | "url" | "dryRun">;
/** What a stage passes to `finishReview`: the run without the stamped fields. */
export type ReviewRunFields = Omit<SlackReviewRun, keyof ReviewRunBase | "at">;

/** Set when the job is picked up. */
export interface ReviewStart {
  startedAt?: number;
  dashboard?: ReviewedEntry["dashboard"];
  intelligence?: import("./reviewIntelligence.js").ReviewIntelligence;
  readonly job: ReviewJob;
  readonly pr: ParsedPullUrl;
  readonly label: string;
  readonly base: ReviewRunBase;
  readonly trace: SlackReviewTraceRecorder | undefined;
  /** The saved reviewer until the PR is read, then the settings this review resolves to. */
  reviewer: SlackReviewer;
  /** Request options and why the settings differ, once resolved. */
  resolvedRun: Pick<SlackReviewRun, "options" | "effective">;
  /** The open PRs under this one (`stackedPrs`), once the PR is read. */
  stack?: SlackReviewStack;
  /** `slackStackLayerFingerprint` of a stacked layer, remembered when the review finishes. */
  stackFingerprint?: string;
  /** Dismissals made on the lower PRs of the stack, held for this PR too. */
  stackDismissed?: SlackPriorFinding[];
}

/** After the gates: the PR, and what earlier reviews of it left. */
export interface ReviewGated extends ReviewStart {
  readonly config: LocusConfig;
  readonly firstPick: ReviewPick;
  readonly account: GitForgeAccount;
  readonly pull: ReviewPull;
  readonly reviewerState: ReviewerState;
  readonly prior: ReviewedEntry | undefined;
  readonly lastReviewed: string | undefined;
  readonly dismissed: SlackPriorFinding[];
  readonly round: number;
  readonly priorFindings: SlackPriorFinding[];
}

/** After resolving the settings this review runs with. */
export interface ReviewConfigured extends ReviewGated {
  readonly changedPaths: string[];
  repoFile: RepoConfigRead | undefined;
  readonly linkedPrompt: string | undefined;
  effective: ReturnType<typeof resolveEffectiveSlackReviewer>;
  readonly pick: ReviewPick;
  readonly checkoutMode: "cli" | "tools" | undefined;
  system: string;
}

/** After gathering the context the diff alone doesn't carry. */
export interface ReviewWithContext extends ReviewConfigured {
  readonly ci: ReturnType<typeof summarizeSlackReviewChecks> | undefined;
  readonly issues: string;
  /** Jira / Linear tickets the PR names (`ticketContext`), fenced. */
  readonly tickets: string;
  /** Sentry issues and incidents for the changed files (`productionContext`); `strict`: strict-on-hot applied. */
  readonly production: ReviewProductionRead & { readonly strict: boolean };
  /** Flag checks in the diff and their rollout (`flagContext`); `section` is fenced. */
  readonly flags: ReviewFlagsRead;
  readonly ciLogs: string;
  /** Failing checks' trimmed logs with flaky marks (`ciFailures`), fenced, and the run record. */
  readonly ciFailures: CiFailuresRead;
  readonly discussion: string;
  readonly repoNotes: string;
  readonly guidelineOpts: { budget: number; maxFiles: number };
  readonly repoFixes: string;
  /** People's comments on earlier PRs near these files that reviews missed (`learnFromMisses`). */
  readonly repoMisses: string;
  guidelineFiles: Array<{ path: string; text: string }>;
  pathPrompts: string;
  /** Secret scan and dependency check, run without a model over every PR file. */
  readonly checks: ModelFreeChecks;
  /** Uses of changed contracts in the other linked repos (`crossRepoImpact`), fenced. */
  readonly crossRepo: string;
  /** For the usage line: `checked 3 other repos (6 uses)`. Empty when nothing was searched. */
  readonly crossRepoUsage: string;
  /** Clashes with the repo's other open PRs (`overlapCheck`): prompt section, reply line, forge section. */
  readonly overlap: OverlapRead;
}

/** After planning the diff (incremental, parts, fitted to a CLI's command line). */
export interface ReviewPlanned extends ReviewWithContext {
  readonly cliLimit: number;
  budget: ReturnType<typeof slackReviewDiffBudget>;
  /** `missed`: files a partial last review didn't get to, sent whole with the new changes. */
  readonly incremental:
    { since: string; files: ReviewPull["files"]; missed?: string[] } | undefined;
  diff: CompactDiff;
  parts: CompactDiff[];
  readonly anchorOf: SlackFindingAnchor;
  readonly pullInfo: SlackReviewPullInfo;
  /** Operator Semgrep / ast-grep hits on the changed files, fenced; set once the clone is in. */
  analyzersSection: string;
  /** Doc lines that still name what the PR removes or renames (`docsDrift`); set once the clone is in. */
  docsDrift?: ReviewDocsDriftRead;
  /** Changed lines the CI coverage report says no test runs (`coverage`); set once the clone is in. */
  coverage?: ReviewCoverageRead;
  user: string;
}

/** After the "started" line. */
export interface ReviewAnnounced extends ReviewPlanned {
  readonly modelLabel: string;
}

/** After the clone, analyzers, and the side tasks that run alongside the model. */
export interface ReviewPrepared extends ReviewAnnounced {
  readonly checkout: ReviewCheckout | undefined;
  readonly checkoutNote: string;
  readonly analyzerHits: SlackAnalyzerHit[];
  readonly analyzerNote: string;
  readonly suggesting: ReturnType<typeof suggestReviewersFor>;
  readonly specialistGate: ReturnType<typeof slackSpecialistGate>;
  readonly specialistNote: string;
  /** `visualCheck` screenshots, taken while the model runs. Undefined when off or no UI changed. */
  readonly visual?: Promise<VisualCapture | undefined>;
}

/** After the model calls (main pass or parts, then specialist passes). */
export interface ReviewModelRan extends ReviewPrepared {
  readonly capReviewer: SlackReviewer;
  readonly minSeverityFor: (
    path: string,
  ) => ReturnType<ReviewConfigured["effective"]["minSeverityFor"]>;
  readonly specialists: SpecialistRun | undefined;
  readonly texts: string[];
  /** `partialReviews`: the parts that failed and were left out, when any did. */
  readonly partial: SlackReviewRun["partial"];
  /** Why each of those parts failed, in the same order. */
  readonly partialReasons: string[];
  readonly usage: TokenUsage & { cacheWriteTokens?: number };
  usd: number | undefined;
  readonly notes: string[];
  readonly providerUsage: string;
  readonly usageLineNow: () => string;
  usageLine: string;
  readonly releaseCheckout: () => Promise<void>;
}

/** After settling and verifying the findings. */
export interface ReviewSettled extends ReviewModelRan {
  settled: ReturnType<typeof settleSlackReview>;
  readonly triage: SlackReviewResult["triage"];
  /** `releaseNotes`: the model's changelog line, when it wrote one. */
  readonly releaseNote?: string;
  readonly progress: string;
  readonly resolvedPrior: SlackPriorFinding[];
  readonly specialistRecord: SlackReviewRun["specialists"];
  readonly verification: SlackReviewVerification | undefined;
  /** What `proveFindings` did, when it is on. */
  readonly proveRecord?: SlackReviewProveRecord;
  /** What `visualCheck` did, when it ran. */
  readonly visualRecord?: SlackReviewVisualRecord;
}

/**
 * Record how a review ended: the reviewed SHA and findings, fixes the author made, the final
 * message's feedback slot, and the thread watch. A failure gets its reaction.
 */
export async function finishReview(
  ctx: ReviewPipelineContext,
  run: ReviewStart,
  fields: ReviewRunFields,
  sha?: string,
  /** `resolved`: earlier findings this follow-up found fixed. */
  result?: { findings: SlackPriorFinding[]; summary: string; resolved?: SlackPriorFinding[] },
  /** A skip replied in the thread: keep listening there, and whether asking again overrides it. */
  skipReply?: { overridable: boolean },
): Promise<SlackReviewRun> {
  const { job, pr, label, base } = run;
  const reviewer = run.reviewer;
  const full: SlackReviewRun = {
    ...base,
    ...run.resolvedRun,
    ...(run.startedAt !== undefined ? { elapsedMs: Math.max(0, ctx.now() - run.startedAt) } : {}),
    ...(result || fields.partial || fields.findings
      ? { completeness: fields.partial ? ("partial" as const) : ("complete" as const) }
      : {}),
    ...(run.intelligence
      ? { riskScore: run.intelligence.score, riskSummary: run.intelligence.summary }
      : {}),
    ...fields,
    at: new Date(ctx.now()).toISOString(),
  };
  if (job.dryRun) return full;
  const state = await ctx.loadState();
  const rs = reviewerStateFor(state, reviewer);
  let dirty = false;
  const key = slackReviewPullKey(pr);
  if (sha && fields.outcome !== "failed") {
    const before = rs.reviewed[key];
    // A skip keeps the last findings; a finished review replaces them (none left = clean).
    const kept = result
      ? result.findings.length
        ? { findings: result.findings, findingsSha: sha, summary: result.summary }
        : {}
      : before?.findings?.length
        ? {
            findings: before.findings,
            findingsSha: before.findingsSha ?? before.sha,
            ...(before.summary ? { summary: before.summary } : {}),
          }
        : {};
    const reviewedSha = result ? sha : (before?.reviewedSha ?? legacyReviewedSha(before));
    const pull = (run as Partial<Pick<ReviewGated, "pull">>).pull;
    const author = pull?.author ?? before?.author;
    const title = pull?.title ?? before?.title;
    rs.reviewed[key] = {
      sha,
      at: full.at,
      outcome: fields.outcome,
      ...(run.dashboard || before?.dashboard
        ? { dashboard: run.dashboard ?? before?.dashboard }
        : {}),
      ...(result && run.intelligence
        ? {
            riskSummary: run.intelligence.summary,
            contracts: run.intelligence.keys,
            impact: run.intelligence.impact,
          }
        : !result && before?.riskSummary
          ? {
              riskSummary: before.riskSummary,
              contracts: before.contracts ?? [],
              impact: before.impact ?? [],
            }
          : {}),
      url: job.url,
      ...(author ? { author } : {}),
      ...(title ? { title: title.slice(0, 200) } : {}),
      ...kept,
      ...(reviewedSha ? { reviewedSha } : {}),
      ...(before?.dismissed?.length ? { dismissed: before.dismissed } : {}),
      ...partialMemo(fields, before, sha, Boolean(result)),
      ...stackMemo(run, before, Boolean(result)),
    };
    const rounds = result ? slackReviewRounds(before) + 1 : before?.rounds;
    if (rounds) rs.reviewed[key]!.rounds = rounds;
    const keys = Object.keys(rs.reviewed);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_REVIEWED_PER_REVIEWER))) {
      delete rs.reviewed[stale];
    }
    dirty = true;
  }
  // Finished one way or another: an earlier failed run's saved replies are no longer needed.
  if (fields.outcome !== "failed" && clearReviewCheckpoint(rs, pr)) dirty = true;
  if (result?.resolved?.length) {
    // Fixed by the author: count it by category and confidence, and remember it for the repo.
    recordReviewerStats(rs, slackReviewFindingStats(result.resolved, "resolved"), ctx.now());
    for (const row of result.resolved)
      noteSlackShadowOutcome(rs.shadowRecords, key, row, "resolved", full.at);
    if (reviewer.learnFromFixes) {
      const repoKey = slackRepoNotesKey(pr);
      const repoFixes = (rs.repoFixes ??= {});
      repoFixes[repoKey] = mergeSlackRepoFixes(
        repoFixes[repoKey],
        slackRepoFixesFrom(result.resolved, label, full.at),
      );
    }
    noteResolvedRuleEvidence(rs, reviewer, pr, result.resolved, full.at, ctx.now());
    dirty = true;
  }
  if (full.resultTs) {
    const feedback = (rs.feedback ??= {});
    feedback[full.resultTs] = { pr: label, at: full.at, up: 0, down: 0 };
    const stale = Object.keys(feedback).slice(
      0,
      Math.max(0, Object.keys(feedback).length - MAX_FEEDBACK_PER_REVIEWER),
    );
    for (const row of stale) delete feedback[row];
    dirty = true;
  }
  // Any reply in the thread (even a failure or skip) means the author may answer there.
  if (job.messageTs && slackReviewerWatchesThreads(reviewer)) {
    if (full.outcome !== "skipped") {
      watchThread(rs, job, full.at, full.resultTs);
      dirty = true;
    } else if (skipReply) {
      watchSkippedThread(rs, job, full.at, skipReply.overridable);
      dirty = true;
    }
  }
  if (dirty) await ctx.saveState().catch(() => undefined);
  if (fields.outcome === "failed" && reviewer.reactionMap.failed) {
    await reactToReview(ctx, job, reviewer.reactionMap.failed);
  }
  return full;
}

/**
 * A partial review remembers the files it missed at its head; a full one forgets them; a skip
 * keeps what the last finished review missed.
 */
function partialMemo(
  fields: ReviewRunFields,
  before: ReviewedEntry | undefined,
  sha: string,
  finished: boolean,
): { partial?: { sha: string; files: string[] } } {
  if (!finished) return before?.partial ? { partial: before.partial } : {};
  return fields.partial?.files.length ? { partial: { sha, files: fields.partial.files } } : {};
}

/**
 * What a reviewed entry remembers of the stack: a finished review of a stacked layer records it
 * (one of an unstacked PR forgets it); a skip keeps what the last finished review saw.
 */
function stackMemo(
  run: ReviewStart,
  before: ReviewedEntry | undefined,
  finished: boolean,
): { stack?: SlackReviewStackMemo } {
  if (!finished) return before?.stack ? { stack: before.stack } : {};
  const parent = run.stack?.layers[0];
  if (!parent || !run.stackFingerprint) return {};
  return {
    stack: { base: parent.headRef, parent: parent.number, fingerprint: run.stackFingerprint },
  };
}

/** Say why the review is skipped and record it. `overridable`: "@Locus review again" in the thread reviews anyway (`force`). */
export async function skipReview(
  ctx: ReviewPipelineContext,
  run: ReviewStart,
  reason: string,
  sha?: string,
  overridable = false,
): Promise<SlackReviewRun> {
  await ctx.say(run.job, "skipped", { reason, sha: sha?.slice(0, 7) });
  return finishReview(ctx, run, { outcome: "skipped", reason }, sha, undefined, { overridable });
}

/** React on the job's post (when the reviewer reacts at all). */
export async function reactToReview(
  ctx: Pick<SlackReviewerContext, "deps">,
  job: ReviewJob,
  name: string,
  remove = false,
): Promise<void> {
  if (!job.reviewer.reactions || !job.messageTs || job.dryRun) return;
  try {
    await ctx.deps.slack.react(job.channelId, job.messageTs, name, { remove });
  } catch {
    /* already reacted / missing scope */
  }
}

/** Take the "reviewing now" reaction (👀 in the classic set) off the post. */
export async function unreactWorking(
  ctx: Pick<SlackReviewerContext, "deps">,
  job: ReviewJob,
): Promise<void> {
  const name = job.reviewer.reactionMap.working;
  if (name) await reactToReview(ctx, job, name, true);
}

/**
 * A large PR reviewed in parts: post what one part found as soon as it finishes, so the thread
 * shows every part, not only the merged result at the end. With `postPartFindings` the part's
 * comments are listed too (`{findings}`). A reply that doesn't parse is left to the merged result
 * to report.
 */
export async function sayPartDone(
  ctx: Pick<SlackReviewerContext, "say">,
  job: ReviewJob,
  index: number,
  parts: CompactDiff[],
  text: string,
  settle: (text: string, shown: CompactDiff) => { findings: SlackReviewComment[]; summary: string },
  /** `postPartFindings`: list the part's comments under its line. */
  postFindings = false,
): Promise<void> {
  let settled: { findings: SlackReviewComment[]; summary: string };
  try {
    settled = settle(text, parts[index]!);
  } catch (err) {
    // Say so now rather than going quiet: the review carries on with the other parts.
    settled = {
      findings: [],
      summary: `Couldn't read this part's reply (${errorText(err)}), so its files are left out; the other parts carry on.`,
    };
  }
  const shown = parts[index]!;
  await ctx.say(job, "partDone", {
    part: `${index + 1} of ${parts.length}`,
    files:
      reviewPlural(shown.reviewed.length, "file") +
      (shown.truncated.length ? ` (${shown.truncated.length} truncated)` : ""),
    comments: reviewPlural(settled.findings.length, "comment"),
    summary: slackReviewPartSummary(settled.summary),
    findings: postFindings ? formatSlackPartFindings(settled.findings) : "",
  });
}

/** The review prompt of the linked repo (Settings → Repos) for this PR's repo, if any. */
export async function linkedRepoPrompt(
  ctx: Pick<SlackReviewerContext, "deps" | "store">,
  pr: ParsedPullUrl,
): Promise<string | undefined> {
  try {
    const repos = ctx.deps.linkedRepos ? await ctx.deps.linkedRepos() : await ctx.store.loadRepos();
    return linkedRepoReviewPrompt(repos, pr);
  } catch {
    return undefined;
  }
}

/**
 * Resolve the effective settings from the saved reviewer, the repo file, the linked repo prompt and
 * the request, and keep them on the run (`reviewer`, and the run's options and notes). Called
 * again when the repo file is read from the clone instead.
 */
export function resolveRunSettings(
  run: ReviewGated & Pick<ReviewConfigured, "repoFile" | "linkedPrompt">,
): ReturnType<typeof resolveEffectiveSlackReviewer> {
  const { job, pr, pull, repoFile, linkedPrompt } = run;
  const resolved = resolveEffectiveSlackReviewer(job.reviewer, {
    repo: pr,
    files: pull.files,
    baseRef: pull.baseRef,
    ...(repoFile?.config ? { repoConfig: repoFile.config } : {}),
    ...(repoFile?.error ? { repoConfigError: repoFile.error } : {}),
    ...(linkedPrompt ? { linkedRepoPrompt: linkedPrompt } : {}),
    ...(job.options ? { request: job.options } : {}),
  });
  run.reviewer = resolved.reviewer;
  run.resolvedRun = {
    ...(resolved.options.length ? { options: resolved.options } : {}),
    ...(resolved.notes.length ? { effective: resolved.notes } : {}),
  };
  return resolved;
}
