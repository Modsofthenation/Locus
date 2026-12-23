/**
 * The last review stage: the outcome from the settled findings, the forge review (and closing the
 * threads of fixed findings), the reactions, the final Slack reply with its buttons, the triage
 * detail, and `finishReview`.
 */
import { formatRiskScoreLine, refreshDashboard } from "./reviewIntelligence.js";
import {
  formatSlackA11yLine,
  formatSlackCiFailureLines,
  formatSlackPartSummaries,
  formatSlackReviewFindings,
  formatSlackStackLine,
  formatSlackReleaseNoteForge,
  formatSlackReleaseNoteLine,
  reviewPlural,
  slackPriorFindings,
  slackReviewPathPrompts,
  slackResolvedThreadPicker,
  slackReviewAuthorMention,
  slackMissedFilesList,
  slackReviewOutcomeReaction,
  slackReviewSignals,
  type SlackReviewOutcome,
  type SlackReviewRun,
  type SlackReviewerStatusTemplates,
} from "@locus/shared";
import type { PostReviewInput } from "../git/forgeAdapter.js";
import {
  errorText,
  ForgePostError,
  forgePostsInlineComments,
  postReviewWithFallback,
  suggestionStyle,
} from "./reviewerHelpers.js";
import { dependencyForgeSection } from "./reviewDeps.js";
import { withCoverageVar } from "./reviewCoverage.js";
import { reviewTriageDetail, reviewTriageForgeSections, reviewTriageVars } from "./reviewTriage.js";
import { finalReplyBlocks } from "./reviewerActions.js";
import { verifyFixLoop } from "./reviewerFixLoop.js";
import {
  finishReview,
  reactToReview,
  unreactWorking,
  type ReviewPipelineContext,
  type ReviewSettled,
} from "./reviewRun.js";

/** Post the review to the PR and Slack, and record how it ended. A dry run posts nothing. */
export async function postReviewResult(
  ctx: ReviewPipelineContext,
  run: ReviewSettled,
): Promise<SlackReviewRun> {
  const { job, pr, label, pull, account, pick, ci, checkout, incremental, parts, round } = run;
  const { modelLabel, usage, usd, settled, triage, progress, resolvedPrior, verification } = run;
  const { specialistRecord, suggesting, usageLine, providerUsage, anchorOf, proveRecord } = run;
  const reviewer = run.reviewer;
  const count = settled.findings.length;
  let outcome: SlackReviewOutcome =
    settled.verdict === "request_changes"
      ? reviewer.forgeMode === "verdict"
        ? "changesRequested"
        : "commented"
      : count
        ? "commented"
        : reviewer.forgeMode === "verdict"
          ? "approved"
          : "clean";
  let summary = settled.summary;
  if (outcome === "approved" && reviewer.holdApprovalOnFailingCi && ci?.failing.length) {
    // No findings, but CI is red: say so instead of approving over it.
    outcome = "clean";
    summary =
      `Not approving while CI is failing (${ci.failing.slice(0, 3).join(", ")}${ci.failing.length > 3 ? ", …" : ""}). ${summary}`.trim();
  }
  // A partial review (`partialReviews`) never approves: the parts that failed vouch for nothing.
  if (run.partial && outcome === "approved") outcome = "clean";
  if (reviewer.adaptiveReview && (run.intelligence?.score ?? 0) >= 65 && outcome === "approved") {
    outcome = "clean";
    summary = "Critical risk. Human sign-off required. " + summary;
  }
  const partialNote = partialReviewNote(run);
  const reviewResult = {
    findings: reviewer.adaptiveReview
      ? settled.findings.map((f) => {
          const repo = pr.host + "/" + pr.owner + "/" + pr.repo;
          const labels = f.source
            ? ["check " + f.source]
            : [
                "model " + modelLabel,
                ...(f.passes ?? []).map((p) => "pass " + p),
                ...slackReviewPathPrompts(reviewer, [f.path])
                  .slice(0, 4)
                  .map((p) => "path " + p.glob),
              ];
          return {
            ...f,
            attribution: [...new Set(labels.map((l) => repo + " · " + l.slice(0, 100)))],
          };
        })
      : settled.findings,
    summary,
  };

  const suggested = await suggesting;
  if (suggested.note) run.trace?.note(suggested.note);
  // New commits while the review ran: its comments stay on the commit it read, and it says so.
  const movedTo = await headMovedTo(ctx, run);
  const movedNote = movedTo ? headMovedNote(pull.headSha, movedTo) : undefined;
  if (movedTo) run.trace?.note(`The PR moved to ${movedTo.slice(0, 7)} while the review ran`);
  // Cheap signals from what the review already read, for feature tips. Follow-ups see only the
  // new commits, so they don't count toward "large PR".
  const signals = slackReviewSignals({
    checks: pull.checks,
    omitted: incremental ? 0 : run.diff.omitted.length,
    files: pull.files,
  });
  const checkedRun = {
    ...(Object.keys(signals).length ? { signals } : {}),
    ...(verification ? { verification } : {}),
    ...(resolvedPrior.length ? { resolved: resolvedPrior.length } : {}),
    ...(triage && reviewer.triage ? { triage } : {}),
    ...(run.releaseNote && reviewer.releaseNotes ? { releaseNote: run.releaseNote } : {}),
    ...(suggested.reviewers.length && reviewer.suggestReviewers !== "off"
      ? { suggestedReviewers: suggested.reviewers }
      : {}),
    ...(specialistRecord ? { specialists: specialistRecord } : {}),
    ...(run.checks.dependencySummary ? { dependencies: run.checks.dependencySummary } : {}),
    ...(run.checks.secretHits.length ? { secrets: run.checks.secretHits.length } : {}),
    ...(proveRecord ? { prove: proveRecord } : {}),
    ...(run.visualRecord ? { visual: run.visualRecord } : {}),
    ...(run.ciFailures.record ? { ciFailures: run.ciFailures.record } : {}),
    ...(run.docsDrift?.record ? { docsDrift: run.docsDrift.record } : {}),
    ...(run.coverage?.summary ? { coverage: run.coverage.summary } : {}),
    ...(run.partial ? { partial: run.partial } : {}),
  };
  if (job.dryRun) {
    return finishReview(ctx, run, {
      outcome,
      model: modelLabel,
      usage,
      usd,
      comments: count,
      ...reviewResult,
      ...checkedRun,
    });
  }

  if (reviewer.forgeMode !== "none") {
    const event: PostReviewInput["event"] =
      reviewer.forgeMode === "verdict"
        ? outcome === "approved"
          ? "APPROVE"
          : outcome === "changesRequested"
            ? "REQUEST_CHANGES"
            : "COMMENT"
        : "COMMENT";
    const footer = [
      `Automated review by Locus (${modelLabel}) of ${label} at ${pull.headSha.slice(0, 7)}${incremental ? `, changes since ${incremental.since.slice(0, 7)}` : ""}${checkout ? ", with the repo checked out" : ""}`,
      ...(movedNote ? [movedNote.forge] : []),
      ...(count ? ['Reply "won\'t fix #n" in the Slack thread to dismiss a finding'] : []),
    ];
    try {
      const posted = await postReviewWithFallback(ctx.forge, account, pr, {
        event,
        // Part summaries are one per line: keep them apart in Markdown too.
        summary:
          (partialNote ? `${partialNote.forge}\n\n` : "") +
          (parts.length ? summary.replace(/\n/g, "\n\n") : summary),
        inline: settled.inline,
        general: settled.general,
        footer,
        progress: progress.trim(),
        suggestionStyle: suggestionStyle(account),
        inlineComments: forgePostsInlineComments(account),
        sections: [
          ...reviewTriageForgeSections(reviewer, triage, account),
          ...(reviewer.releaseNotes && run.releaseNote
            ? [formatSlackReleaseNoteForge(run.releaseNote)]
            : []),
          ...dependencyForgeSection(run, account),
          ...(run.overlap.forge ? [run.overlap.forge] : []),
        ],
        commitId: pull.headSha,
        ...(job.postKey ? { postKey: job.postKey, checkPosted: Boolean(job.retry) } : {}),
      });
      if (posted.alreadyPosted)
        run.trace?.note(
          "The review from the attempt before is already on the PR; not posting it again",
        );
      if (posted.foldedInline)
        run.trace?.note(
          "The forge wouldn't anchor a line, so every finding went in the review body",
        );
      if (reviewer.resolveFixedThreads && resolvedPrior.length && ctx.forge.resolveReviewThreads) {
        // Fixed since the last review: close those comment threads so the PR shows what's left.
        await ctx.forge
          .resolveReviewThreads(
            account,
            pr.owner,
            pr.repo,
            pr.number,
            slackResolvedThreadPicker(resolvedPrior),
          )
          .catch(() => 0);
      }
    } catch (err) {
      await unreactWorking(ctx, job);
      // A busy or unreachable forge is worth the one retry; the model replies are checkpointed,
      // so it costs a forge call, not a review. A refusal (bad token, no access) isn't.
      const transient = err instanceof ForgePostError && err.transient;
      const reason = `the review was written but posting it to the PR failed (${errorText(err)})`;
      await ctx.say(job, "failed", {
        reason,
        model: modelLabel,
        usage: usageLine,
        providerUsage,
      });
      return finishReview(ctx, run, {
        outcome: "failed",
        reason,
        model: modelLabel,
        usage,
        usd,
        comments: count,
        ...(transient && !job.retry ? { retryable: true } : {}),
      });
    }
  } else if (outcome === "changesRequested") {
    outcome = "commented";
  }

  await unreactWorking(ctx, job);
  await refreshDashboard(ctx, run, !!movedTo).catch(() => run.trace?.note("Summary unavailable"));
  const done = run.partial
    ? "warning"
    : slackReviewOutcomeReaction(outcome, reviewer.reactionMap, round);
  if (done) await reactToReview(ctx, job, done);
  // A clean result that vouches for less than the whole PR doesn't say "looks good".
  const neutral =
    outcome === "clean" &&
    (run.partial || (reviewer.adaptiveReview && (run.intelligence?.score ?? 0) >= 65));
  const scoreLine =
    reviewer.adaptiveReview && run.intelligence
      ? formatRiskScoreLine(run.intelligence.summary)
      : "";
  // The score goes with the risk line; a custom template without `{risk}` leads with it.
  const scoreInRisk =
    neutral || reviewer.status[outcome as keyof SlackReviewerStatusTemplates].includes("{risk}");
  const vars = withCoverageVar(
    finalReplyVars(run, reviewTriageVars(reviewer, triage, suggested.reviewers)),
    run,
  );
  const resultTs = await ctx.say(
    neutral
      ? {
          ...job,
          reviewer: {
            ...job.reviewer,
            status: {
              ...job.reviewer.status,
              clean: "Review of {pr} · {progress}{summary}{risk}{reviewers}{overlaps}\n_{usage}_",
            },
          },
        }
      : job,
    outcome as keyof SlackReviewerStatusTemplates,
    {
      comments: reviewPlural(count, "comment"),
      // Part summaries are a list of their own under the headline.
      summary: withCiLines(
        (movedNote ? `\n${movedNote.slack}` : "") +
          (parts.length && summary.includes("\n")
            ? `\n\n${formatSlackPartSummaries(summary)}\n`
            : summary),
        formatSlackCiFailureLines(run.ciFailures.record, settled.findings),
      ),
      findings: formatSlackReviewFindings(settled.findings),
      progress,
      usage: usageLine,
      providerUsage,
      model: modelLabel,
      provider: pick.provider.name,
      title: pull.title,
      author: pull.author,
      sha: pull.headSha.slice(0, 7),
      ...vars,
      ...(scoreLine && scoreInRisk ? { risk: `\n${scoreLine}${vars.risk}` } : {}),
      overlaps: run.overlap.line,
    },
    (partialNote ? partialNote.slack + "\n" : "") +
      (scoreLine && !scoreInRisk ? scoreLine + "\n" : "") +
      slackReviewAuthorMention(reviewer, pull.author),
    finalReplyBlocks(reviewer, job, pull.headSha, settled.findings),
  );
  const triageDetail = reviewTriageDetail(reviewer, triage);
  if (triageDetail) await ctx.postText(job, triageDetail);
  const finished = await finishReview(
    ctx,
    run,
    {
      outcome,
      model: modelLabel,
      usage,
      usd,
      comments: count,
      ...reviewResult,
      ...checkedRun,
      ...(resultTs ? { resultTs } : {}),
    },
    pull.headSha,
    {
      findings: slackPriorFindings(reviewResult.findings, anchorOf),
      summary,
      ...(resolvedPrior.length ? { resolved: resolvedPrior } : {}),
    },
  );
  // A fix loop waiting on this PR: was the agent's push a fix? Reported after the review.
  await verifyFixLoop(ctx, run, finished).catch((err: unknown) =>
    run.trace?.note(`Fix loop check failed: ${errorText(err)}`),
  );
  return finished;
}

/**
 * The triage variables with the lines that ride under the risk line: the stack line
 * (`stackedPrs`), the release note (`releaseNotes`) and the accessibility line
 * (`visualCheck.accessibility`), so `{risk}` in a custom template carries them too.
 */
function finalReplyVars(
  run: Pick<ReviewSettled, "reviewer" | "stack" | "releaseNote" | "visualRecord">,
  vars: ReturnType<typeof reviewTriageVars>,
): ReturnType<typeof reviewTriageVars> {
  const stack = run.reviewer.stackedPrs ? formatSlackStackLine(run.stack) : "";
  const note = run.reviewer.releaseNotes ? formatSlackReleaseNoteLine(run.releaseNote) : "";
  const a11y = formatSlackA11yLine(run.visualRecord?.accessibility);
  return stack || note || a11y ? { ...vars, risk: `${vars.risk}${stack}${note}${a11y}` } : vars;
}

/**
 * The line a partial review (`partialReviews`) leads with: which parts failed and why, the files
 * they held, and how to get those reviewed. Undefined for a full review.
 */
export function partialReviewNote(
  run: Pick<ReviewSettled, "partial" | "partialReasons">,
): { slack: string; forge: string } | undefined {
  const partial = run.partial;
  if (!partial) return undefined;
  const which =
    partial.missed.length === 1
      ? `part ${partial.missed[0]} of ${partial.parts} failed`
      : `parts ${partial.missed.join(", ")} of ${partial.parts} failed`;
  const reason = run.partialReasons[0] ? ` (${run.partialReasons[0]})` : "";
  const files = partial.files.length
    ? `, so ${slackMissedFilesList(partial.files)} ${partial.files.length === 1 ? "wasn't" : "weren't"} reviewed`
    : "";
  return {
    slack: `:warning: *Partial review*: ${which}${reason}${files}. Reply *retry* in this thread to review ${partial.files.length === 1 ? "it" : "them"}; the next review after new commits covers ${partial.files.length === 1 ? "it" : "them"} too.`,
    forge: `**Partial review**: ${which}${reason}${files}. The next review covers ${partial.files.length === 1 ? "it" : "them"}.`,
  };
}

/**
 * The PR's head now, when it is no longer the commit the review read. Undefined when it hasn't
 * moved, can't be read, or the run has no live PR (dry run, benchmark, local branch).
 */
async function headMovedTo(
  ctx: ReviewPipelineContext,
  run: Pick<ReviewSettled, "job" | "pr" | "pull" | "account">,
): Promise<string | undefined> {
  const { job, pr, pull, account } = run;
  if (job.dryRun || job.pin || job.local) return undefined;
  const now = await ctx.forge.getPull(account, pr.owner, pr.repo, pr.number).catch(() => undefined);
  return now?.headSha && now.headSha !== pull.headSha ? now.headSha : undefined;
}

/** What the thread and the PR are told when commits landed while the review ran. */
export function headMovedNote(reviewed: string, now: string): { slack: string; forge: string } {
  const at = reviewed.slice(0, 7);
  const head = now.slice(0, 7);
  return {
    slack: `:arrows_counterclockwise: New commits landed while this ran: it reviewed \`${at}\`, and the PR is now at \`${head}\`. Its comments stay on \`${at}\`; reply *re-review* in this thread to review the new commits.`,
    forge: `New commits landed while this ran: it reviewed ${at}, and the PR is now at ${head}`,
  };
}

/** The `ciFailures` lines ("🔴 CI: `unit` failed — …") on their own lines after the summary. */
function withCiLines(summary: string, lines: string): string {
  return lines ? `${summary.trimEnd()}\n${lines}` : summary;
}
