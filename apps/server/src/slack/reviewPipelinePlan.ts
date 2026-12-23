/**
 * Review stages before the model runs: the context the diff alone doesn't carry (CI, linked
 * issues, guidelines, repo notes and fixes, PR discussion, path prompts), the diff plan
 * (incremental, split into parts, shrunk to fit a CLI agent's command line), the user message,
 * and the "started" line.
 */
import { assess, adapt } from "./reviewIntelligence.js";
import {
  buildSlackReviewDiscussion,
  buildSlackReviewFollowUp,
  buildSlackReviewGuidelines,
  SLACK_REVIEW_PERSONA_INFO,
  buildSlackReviewPathPrompts,
  buildSlackReviewPersona,
  buildSlackReviewRepoFixes,
  buildSlackReviewRepoMisses,
  buildSlackReviewRepoNotes,
  buildSlackReviewUserMessage,
  cliPromptCharLimit,
  compactPullDiff,
  redactSlackSecrets,
  estimateTokens,
  formatSlackReviewConfigVar,
  formatSlackStackLine,
  slackReviewStackNote,
  formatSlackReviewOptionsVar,
  planSlackReviewParts,
  reviewPlural,
  slackDiffAnchors,
  slackRepoNotesKey,
  slackReviewDiffBudget,
  slackReviewPartNote,
  slackReviewPathPrompts,
  slackReviewPersonaFor,
  summarizeSlackReviewChecks,
  SLACK_REVIEW_CI_LOGS_MAX,
  SLACK_REVIEW_DESCRIPTION_MAX,
  SLACK_REVIEW_GUIDELINE_FILES_MAX,
  SLACK_REVIEW_NESTED_GUIDELINES_MAX,
  type SlackFindingAnchor,
  type SlackReviewExtraContext,
} from "@locus/shared";
import { cliBudgetSource, loadCheckpointCliBudget } from "./reviewCheckpoint.js";
import { oneShotCliPrompt } from "@locus/providers";
import {
  reactToReview,
  skipReview,
  type ReviewAnnounced,
  type ReviewConfigured,
  type ReviewPipelineContext,
  type ReviewPlanned,
  type ReviewStage,
  type ReviewWithContext,
} from "./reviewRun.js";
import { guidelinesFromForge, readCiLogs, readLinkedIssues } from "./reviewerHelpers.js";
import { nestedGuidelinesFromForge } from "./reviewerRepoContext.js";
import { runModelFreeChecks } from "./reviewDeps.js";
import { readLinkedTickets } from "./reviewerTickets.js";
import {
  applyProductionStrictness,
  NO_PRODUCTION,
  productionStrict,
  readProductionContext,
} from "./reviewerProduction.js";
import { readCrossRepoImpact } from "./reviewerCrossRepo.js";
import { NO_FLAGS, readFlagContext } from "./reviewerFlags.js";
import { NO_OVERLAP, readOpenPrOverlap } from "./reviewerOverlap.js";
import { NO_CI_FAILURES, readCiFailures } from "./reviewCiFailures.js";
import { withFreshForgeToken } from "../git/forgeOauth.js";

/** Context the diff alone doesn't carry: CI, the issues the PR closes, and the repo's rules. */
export async function gatherReviewContext(
  ctx: ReviewPipelineContext,
  run: ReviewConfigured,
): Promise<ReviewWithContext> {
  const { pr, pull, account, reviewerState, priorFindings, changedPaths } = run;
  const reviewer = run.reviewer;
  // Model-free checks over every PR file, lockfiles included; the OSV lookup runs meanwhile.
  const checking = runModelFreeChecks(reviewer, pull.files, {
    ...(ctx.deps.osv ? { osv: ctx.deps.osv } : {}),
    ...(ctx.deps.licenses ? { licenses: ctx.deps.licenses } : {}),
  });
  // Sentry / incident.io lookups (10 s at most) run while the rest is read; never throws.
  const producing = gatherProduction(ctx, run);
  // Flag checks in the diff, and their rollout (10 s at most); never throws.
  const flagging = readFlagContext({
    reviewer,
    files: pull.files,
    integrations: run.config.integrations,
    pinned: Boolean(run.job.pin),
    ...(ctx.deps.fetch ? { fetchFn: ctx.deps.fetch } : {}),
  }).catch(() => ({ ...NO_FLAGS, note: "Feature flags: lookup failed" }));
  // Uses of changed exports, routes, events, fields and keys in the other linked repos; runs
  // alongside the rest (it fetches those repos), and fetches nothing when no contract changed.
  const crossRepoReading = reviewer.crossRepoImpact.enabled
    ? readCrossRepoImpact({
        settings: reviewer.crossRepoImpact,
        pr,
        files: pull.files,
        linkedRepos: () => (ctx.deps.linkedRepos ? ctx.deps.linkedRepos() : ctx.store.loadRepos()),
        forges: run.config.forges,
        freshToken: (row) =>
          ctx.deps.freshForgeToken
            ? ctx.deps.freshForgeToken(row)
            : withFreshForgeToken(ctx.store, row, ctx.deps.fetch ?? fetch),
        parentDir: ctx.checkoutsDir(),
        ...(ctx.deps.crossRepoGrep ? { grep: ctx.deps.crossRepoGrep } : {}),
      }).catch(() => ({ section: "", usage: "", note: "Cross-repo impact: search failed" }))
    : undefined;
  // Clashes with the repo's other open PRs. Off for a pinned replay: today's open PRs aren't the
  // ones that were open then.
  const overlapReading =
    reviewer.overlapCheck.enabled && !run.job.pin
      ? readOpenPrOverlap({
          settings: reviewer.overlapCheck,
          forge: ctx.forge,
          account,
          pr,
          pull: {
            number: pr.number,
            headRef: pull.headRef,
            baseRef: pull.baseRef,
            files: pull.files,
          },
        })
      : Promise.resolve(NO_OVERLAP);
  const ci = reviewer.ciContext ? summarizeSlackReviewChecks(pull.checks) : undefined;
  const issues = reviewer.linkedIssues
    ? await readLinkedIssues(ctx.forge, account, pr, pull.body)
    : "";
  // Jira / Linear tickets the PR names, read with the accounts in Settings → Integrations.
  const ticketsRead = reviewer.ticketContext
    ? await readLinkedTickets({
        pull: { title: pull.title, headRef: pull.headRef, body: pull.body },
        integrations: run.config.integrations,
        ...(ctx.deps.fetch ? { fetchFn: ctx.deps.fetch } : {}),
      }).catch(() => ({ section: "", note: "Linked tickets: read failed" }))
    : { section: "", note: "" };
  if (ticketsRead.note) run.trace?.note(ticketsRead.note);
  const tickets = ticketsRead.section;
  const production = await producing;
  const flags = await flagging;
  if (flags.note) run.trace?.note(flags.note);
  // Why CI failed (`ciFailures`): trimmed logs, flaky marks; replaces `ciLogs` when it has any.
  const ciFailures =
    ci?.failing.length && reviewer.ciFailures.enabled
      ? await readCiFailures({ forge: ctx.forge, account, pr, pull, settings: reviewer.ciFailures })
      : NO_CI_FAILURES;
  if (ciFailures.note) run.trace?.note(ciFailures.note);
  const ciLogs =
    ci?.failing.length && reviewer.ciLogs && !ciFailures.section
      ? await readCiLogs(ctx.forge, account, pr, pull)
      : "";
  const discussion = reviewer.prDiscussion ? buildSlackReviewDiscussion(pull.comments) : "";
  const repoNotes = reviewer.learnFromDismissals
    ? buildSlackReviewRepoNotes(
        reviewerState.repoNotes?.[slackRepoNotesKey(pr)],
        pull.files.map((row) => row.path),
      )
    : "";
  // Root guideline files, then the nearest AGENTS.md / REVIEW.md above the changed files.
  const guidelineOpts = {
    budget: reviewer.guidelineBudgetChars,
    maxFiles: SLACK_REVIEW_GUIDELINE_FILES_MAX + SLACK_REVIEW_NESTED_GUIDELINES_MAX,
  };
  // Fixes the team made after earlier reviews in this repo: what it acts on.
  const repoFixes = reviewer.learnFromFixes
    ? buildSlackReviewRepoFixes(reviewerState.repoFixes?.[slackRepoNotesKey(pr)], {
        changedPaths: pull.files.map((row) => row.path),
        categories: priorFindings.map((row) => row.category),
      })
    : "";
  // What people caught on earlier PRs near these files that reviews missed.
  const repoMisses = reviewer.learnFromMisses
    ? buildSlackReviewRepoMisses(
        reviewerState.repoMisses?.[slackRepoNotesKey(pr)],
        pull.files.map((row) => row.path),
      )
    : "";
  const guidelineFiles = reviewer.repoGuidelines
    ? [
        ...(await guidelinesFromForge(
          ctx.forge,
          account,
          pr,
          pull.baseRef,
          reviewer.guidelineFiles,
        )),
        ...(await nestedGuidelinesFromForge(ctx.forge, account, pr, pull.baseRef, changedPaths)),
      ]
    : [];
  const checks = await checking;
  for (const note of checks.notes) run.trace?.note(note);
  const crossData = await crossRepoReading;
  const crossRepoRead = crossData ?? { section: "", usage: "", note: "" };
  if (crossRepoRead.note) run.trace?.note(crossRepoRead.note);
  const overlap = await overlapReading;
  if (overlap.note) run.trace?.note(overlap.note);
  const withContext = Object.assign(run, {
    checks,
    ci,
    issues,
    tickets,
    production,
    flags,
    ciLogs,
    ciFailures,
    discussion,
    repoNotes,
    guidelineOpts,
    repoFixes,
    repoMisses,
    guidelineFiles,
    crossRepo: crossRepoRead.section,
    crossRepoUsage: crossRepoRead.usage,
    overlap,
    pathPrompts: "",
  });
  if (reviewer.adaptiveReview || reviewer.livingSummary) {
    run.intelligence = assess(
      run.job.url,
      pull.files,
      run.job.pin ? { channelId: "", reviewed: {} } : reviewerState,
      !!reviewer.adaptiveReview && reviewer.outcomeWatch.enabled,
      crossData && "hits" in crossData ? crossData : undefined,
    );
    run.trace?.note(run.intelligence.summary);
    adapt(withContext);
  }
  withContext.pathPrompts = buildPathPrompts(withContext);
  const persona = slackReviewPersonaFor(run.reviewer, pull.author);
  if (persona !== "none") run.trace?.note(`Persona: ${SLACK_REVIEW_PERSONA_INFO[persona].label}`);
  return withContext;
}

/**
 * Sentry issues and incidents for the changed files (`productionContext`), and with `strictOnHot`
 * stricter settings for this run when the code is hot. Off for a pinned replay (benchmark,
 * shadow): today's production data isn't what the reviewers of that commit saw.
 */
async function gatherProduction(
  ctx: ReviewPipelineContext,
  run: ReviewConfigured,
): Promise<ReviewWithContext["production"]> {
  if (!run.reviewer.productionContext.enabled || run.job.pin) {
    return { ...NO_PRODUCTION, strict: false };
  }
  const read = await readProductionContext({
    reviewer: run.reviewer,
    pr: run.pr,
    files: run.pull.files,
    integrations: run.config.integrations,
    ...(ctx.deps.fetch ? { fetchFn: ctx.deps.fetch } : {}),
    now: ctx.now(),
  }).catch(() => ({ ...NO_PRODUCTION, note: "Production context: lookup failed" }));
  if (read.note) run.trace?.note(read.note);
  const strict = productionStrict(run.reviewer, read);
  const raised = applyProductionStrictness(run, read, {
    requestFloor: Boolean(run.job.options?.minSeverity),
  });
  if (raised.length) run.trace?.note(`Strict on hot code: ${raised.join(", ")}`);
  return { ...read, strict };
}

/**
 * Operator path instructions, the linked repo prompt, the repo file, the request focus, then the
 * persona for the PR author (here, not in the system prompt, so its cached prefix stays the same).
 */
export function buildPathPrompts(run: ReviewConfigured): string {
  const { pull, config } = run;
  const reviewer = run.reviewer;
  return [
    buildSlackReviewPathPrompts(
      slackReviewPathPrompts(
        reviewer,
        pull.files.map((row) => row.path),
      ),
      { skills: config.skills, reviewerPrompt: reviewer.prompt },
    ),
    run.effective.instructions,
    reviewer.adaptiveReview ? run.intelligence?.context : "",
    buildSlackReviewPersona(slackReviewPersonaFor(reviewer, pull.author)),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The diff for a budget: the whole PR, only what changed since the last review, or (over budget,
 * with `splitLargePrs`) parts of one model call each.
 */
export function planDiff(
  run: ReviewConfigured & Pick<ReviewPlanned, "incremental">,
  b: ReviewPlanned["budget"],
): Pick<ReviewPlanned, "diff" | "parts"> {
  const { pull, pick, incremental } = run;
  const reviewer = run.reviewer;
  let planned = compactPullDiff(pull.files, b);
  // A PR over budget may be split into parts, one model call each, instead of listing files.
  let plannedParts: ReturnType<typeof planSlackReviewParts> = [];
  if (incremental) {
    const step = compactPullDiff(incremental.files, b);
    // Inline comments can go on any line the whole PR diff shows, not just the new commits.
    const commentable = compactPullDiff(pull.files, {
      ...b,
      unlimitedTokens: true,
    }).commentable;
    planned = { ...step, commentable };
  } else if (
    reviewer.splitLargePrs &&
    planned.omitted.length &&
    // A CLI agent's prompt is capped by its command line even with No token limits.
    (!reviewer.unlimitedTokens || pick.cli)
  ) {
    plannedParts = planSlackReviewParts(pull.files, b);
    if (plannedParts.length > 1) {
      const commentable = new Map<string, Set<number>>();
      for (const part of plannedParts) {
        for (const [path, lines] of part.commentable) commentable.set(path, lines);
      }
      const last = plannedParts.at(-1)!;
      planned = {
        ...plannedParts[0]!,
        reviewed: plannedParts.flatMap((part) => part.reviewed),
        truncated: plannedParts.flatMap((part) => part.truncated),
        omitted: last.omitted,
        commentable,
      };
    } else {
      plannedParts = [];
    }
  }
  return { diff: planned, parts: plannedParts };
}

/** Context that changes on its own while a review runs, at the same head commit. */
const LIVE_CONTEXT = [
  "ci",
  "ciLogs",
  "ciFailures",
  "coverage",
  "discussion",
  "overlap",
  "production",
  "flags",
  "crossRepo",
  "repoNotes",
  "repoFixes",
  "repoMisses",
] as const;

/**
 * The user message for the whole diff, or for part `partIndex` of a split PR. `live: false`
 * leaves out `LIVE_CONTEXT`, for telling whether a saved reply still answers it: a CI job that
 * finished or a new PR comment is no reason to review the same diff again.
 */
export function buildReviewUser(
  run: ReviewPlanned,
  partIndex?: number,
  opts: { live?: boolean } = {},
): string {
  const { pull, incremental, ci, ciLogs, issues, tickets, guidelineOpts, repoNotes, repoFixes } =
    run;
  const { discussion, repoMisses } = run;
  const { pullInfo, priorFindings, dismissed, prior, diff, parts, guidelineFiles } = run;
  const { pathPrompts, analyzersSection, checks } = run;
  const shown = partIndex === undefined ? diff : parts[partIndex]!;
  const extra: SlackReviewExtraContext = {
    ...(incremental ? { incrementalSince: incremental.since } : {}),
    ...(incremental?.missed?.length ? { incrementalMissed: incremental.missed } : {}),
    ...(ci?.line ? { ci: ci.line } : {}),
    ...(ciLogs ? { ciLogs } : {}),
    ...(run.ciFailures.section ? { ciFailures: run.ciFailures.section } : {}),
    ...(issues ? { issues } : {}),
    ...(tickets ? { tickets } : {}),
    ...(run.production.section ? { production: run.production.section } : {}),
    ...(run.flags.section ? { flags: run.flags.section } : {}),
    ...(guidelineFiles.length
      ? { guidelines: buildSlackReviewGuidelines(guidelineFiles, pull.baseRef, guidelineOpts) }
      : {}),
    ...(repoNotes ? { repoNotes } : {}),
    ...(repoFixes ? { repoFixes } : {}),
    ...(repoMisses ? { repoMisses } : {}),
    ...(discussion ? { discussion } : {}),
    ...(partIndex !== undefined ? { part: slackReviewPartNote(partIndex, parts) } : {}),
    ...(pathPrompts ? { pathPrompts } : {}),
    ...(analyzersSection ? { analyzers: analyzersSection } : {}),
    ...(checks.dependencySection ? { dependencies: checks.dependencySection } : {}),
    ...(run.crossRepo ? { crossRepo: run.crossRepo } : {}),
    ...(run.overlap.section ? { overlap: run.overlap.section } : {}),
    ...(run.stack && run.reviewer.stackedPrs ? { stack: slackReviewStackNote(run.stack) } : {}),
    ...(run.docsDrift?.section && !run.pick.cli ? { docsDrift: run.docsDrift.section } : {}),
    ...(run.coverage?.section ? { coverage: run.coverage.section } : {}),
  };
  if (opts.live === false) for (const key of LIVE_CONTEXT) delete extra[key];
  const userBase = buildSlackReviewUserMessage(pullInfo, shown, extra);
  const followUp =
    priorFindings.length || dismissed.length
      ? buildSlackReviewFollowUp(
          {
            // Dismissals carried from local reviews of the branch can come with no prior review.
            sha: prior?.findingsSha ?? prior?.sha ?? pull.headSha,
            summary: prior?.summary,
            findings: priorFindings,
          },
          { incremental: Boolean(incremental), dismissed },
        )
      : "";
  // The model never needs the credential itself: it gets the masked form the finding shows.
  return redactSlackSecrets(followUp ? `${userBase}\n\n${followUp}` : userBase, checks.secretHits);
}

/** The first user message: part 1 of a split PR, else the whole diff. */
export function firstReviewUser(run: ReviewPlanned): string {
  return run.parts.length ? buildReviewUser(run, 0) : buildReviewUser(run);
}

/**
 * Size the diff budget (a CLI agent's command line leaves room for the system prompt and
 * context), pick the incremental diff on a follow-up, plan the diff, and skip when nothing
 * reviewable changed. For a CLI agent, shrink the diff until the prompt fits.
 */
export async function planReviewDiff(
  ctx: ReviewPipelineContext,
  run: ReviewWithContext,
): Promise<ReviewStage<ReviewPlanned>> {
  const { job, pr, pull, account, pick, lastReviewed, ci, issues, tickets, ciLogs, discussion } =
    run;
  const { repoNotes, repoFixes, repoMisses, guidelineFiles, guidelineOpts } = run;
  const reviewer = run.reviewer;
  const system = run.system;
  const contextChars =
    run.pathPrompts.length +
    (run.stack && reviewer.stackedPrs ? slackReviewStackNote(run.stack).length : 0) +
    (ci?.line.length ?? 0) +
    issues.length +
    tickets.length +
    run.production.section.length +
    run.flags.section.length +
    Math.min(ciLogs.length, SLACK_REVIEW_CI_LOGS_MAX + 400) +
    run.ciFailures.section.length +
    discussion.length +
    repoNotes.length +
    repoFixes.length +
    run.checks.dependencySection.length +
    run.crossRepo.length +
    run.overlap.section.length +
    repoMisses.length +
    (guidelineFiles.length
      ? buildSlackReviewGuidelines(guidelineFiles, pull.baseRef, guidelineOpts).length
      : 0);
  const cliLimit = ctx.deps.cliPromptLimit ?? cliPromptCharLimit(process.platform);
  const budget = slackReviewDiffBudget(
    reviewer,
    pick.cli
      ? {
          promptLimit: cliLimit,
          // System prompt, capped description, extra context, headers, fences, and the CLI's
          // own preamble.
          reservedChars: system.length + SLACK_REVIEW_DESCRIPTION_MAX + contextChars + 2_000,
        }
      : undefined,
  );
  if (pick.cli && !job.dryRun) {
    // Cut the diff as the run that didn't finish did, so its saved replies fit. The prompt is
    // still measured below, and the diff shrunk when the context has outgrown it.
    const saved = await loadCheckpointCliBudget(
      ctx,
      job.reviewer,
      pr,
      pull.headSha,
      cliBudgetSource(reviewer, cliLimit),
    );
    if (saved) Object.assign(budget, saved);
  }

  // Follow-up after new commits: send only what changed since the last finished review, when
  // the forge can say so and the head moved forward (no force-push).
  const sinceSha =
    reviewer.incrementalRereview && !job.dryRun && !job.fullRereview ? lastReviewed : undefined;
  let incremental: ReviewPlanned["incremental"];
  // A partial last review (`partialReviews`): the files its failed parts held go again, whole.
  const missedPaths = new Set(
    sinceSha && run.prior?.partial?.sha === sinceSha ? run.prior.partial.files : [],
  );
  const missed = pull.files.filter((file) => missedPaths.has(file.path));
  const missedField = missed.length ? { missed: missed.map((file) => file.path) } : {};
  if (sinceSha && sinceSha !== pull.headSha && ctx.forge.compareCommits) {
    const files = await ctx.forge
      .compareCommits(account, pr.owner, pr.repo, sinceSha, pull.headSha)
      .catch(() => undefined);
    if (files?.length) {
      incremental = {
        since: sinceSha,
        files: [...files.filter((file) => !missedPaths.has(file.path)), ...missed],
        ...missedField,
      };
    }
  } else if (sinceSha && sinceSha === pull.headSha && missed.length) {
    // Asked again at the same head ("retry"): only what the partial review didn't get to.
    incremental = { since: sinceSha, files: missed, ...missedField };
  }
  const withIncremental = Object.assign(run, { cliLimit, budget, incremental });
  const { diff, parts } = planDiff(withIncremental, budget);
  if (incremental && !diff.reviewed.length) {
    return {
      done: await skipReview(
        ctx,
        run,
        `only generated, lockfile, binary, or deleted files changed since \`${incremental.since.slice(0, 7)}\``,
        pull.headSha,
      ),
    };
  }
  const anchorOf: SlackFindingAnchor = slackDiffAnchors(pull.files);
  // A lockfile-only PR (a dependency bump) still gets reviewed when the dependency check or the
  // secret scan has something to say: the model reviews the dependency changes, not a diff.
  const checksHaveNews = Boolean(run.checks.dependencySection || run.checks.secretHits.length);
  if (!diff.reviewed.length && !checksHaveNews) {
    return {
      done: await skipReview(
        ctx,
        run,
        "no reviewable changes (only generated, lockfile, binary, or deleted files)",
        pull.headSha,
      ),
    };
  }

  const pullInfo = {
    owner: pr.owner,
    repo: pr.repo,
    number: pr.number,
    title: pull.title,
    author: pull.author,
    baseRef: pull.baseRef,
    headRef: pull.headRef,
    body: pull.body,
  };
  const planned = Object.assign(withIncremental, {
    diff,
    parts,
    anchorOf,
    pullInfo,
    analyzersSection: "",
    user: "",
  });
  if (pick.cli) {
    // The diff budget above is an estimate (the omitted-file list, earlier findings and the
    // CLI's preamble aren't in it). Measure the prompt the CLI will get, and shrink the diff
    // until it fits the command line instead of failing the review.
    const promptOver = () =>
      Math.max(
        ...(planned.parts.length
          ? planned.parts.map((_part, i) => buildReviewUser(planned, i))
          : [buildReviewUser(planned)]
        ).map((text) => slackReviewCliPromptChars(system, text)),
      ) - cliLimit;
    for (let attempt = 0, over = promptOver(); over > 0 && attempt < 5; attempt++) {
      const maxDiffChars = Math.max(1_000, planned.budget.maxDiffChars - over - 1_000);
      if (maxDiffChars === planned.budget.maxDiffChars) break;
      planned.budget = {
        ...planned.budget,
        maxDiffChars,
        maxFileChars: Math.min(planned.budget.maxFileChars, maxDiffChars),
      };
      ({ diff: planned.diff, parts: planned.parts } = planDiff(planned, planned.budget));
      over = promptOver();
    }
  }
  planned.user = firstReviewUser(planned);
  return { run: planned };
}

/** React on the post (pickup, working) and say the review started, with what it covers. */
export async function announceReview(
  ctx: ReviewPipelineContext,
  run: ReviewPlanned,
): Promise<ReviewAnnounced> {
  const { job, pick, trace, incremental, diff, parts, system, user, pull, checkoutMode } = run;
  const reviewer = run.reviewer;
  // CLI agents may run on their own default model; say so instead of printing nothing.
  const modelLabel = pick.model || `${pick.provider.name} default`;
  trace?.setModel(modelLabel);
  const filesLabel =
    reviewPlural(diff.reviewed.length, "file") +
    (incremental
      ? incremental.since === pull.headSha
        ? " the last review didn't get to"
        : ` changed since ${incremental.since.slice(0, 7)}${incremental.missed?.length ? `, with ${incremental.missed.length} the last review didn't get to` : ""}`
      : "") +
    (diff.ignored.length ? ` (${diff.ignored.length} generated/lockfile skipped)` : "") +
    (diff.omitted.length ? ` (${diff.omitted.length} over budget)` : "") +
    (parts.length ? ` in ${parts.length} parts` : "");
  const marks = reviewer.reactionMap;
  if (marks.pickup) await reactToReview(ctx, job, marks.pickup);
  if (marks.working) await reactToReview(ctx, job, marks.working);
  await ctx.say(job, "started", {
    model: modelLabel,
    provider: pick.provider.name,
    files: filesLabel,
    tokens: (parts.length
      ? parts.reduce((sum, _part, i) => sum + estimateTokens(system + buildReviewUser(run, i)), 0)
      : estimateTokens(system + user)
    ).toLocaleString("en-US"),
    checkout: checkoutMode ? ", with the repo checked out to check callers and tests" : "",
    options: formatSlackReviewOptionsVar(run.effective.options),
    config:
      formatSlackReviewConfigVar(run.effective.compact) +
      (reviewer.stackedPrs ? formatSlackStackLine(run.stack) : ""),
    title: pull.title,
    author: pull.author,
    sha: pull.headSha.slice(0, 7),
  });
  return Object.assign(run, { modelLabel });
}

/** Length of the single prompt a CLI agent gets for this review (see oneShotCliPrompt). */
function slackReviewCliPromptChars(system: string, user: string): number {
  return oneShotCliPrompt(
    {
      system,
      messages: [{ id: "measure", role: "user", content: user, createdAt: "" }],
    },
    // The longer preamble (a checkout to read), so either way the prompt fits.
    { readWorkspace: true },
  ).length;
}
