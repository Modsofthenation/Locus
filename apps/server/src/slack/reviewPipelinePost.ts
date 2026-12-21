/**
 * The last review stage: the outcome from the settled findings, the forge review (and closing the
 * threads of fixed findings), the reactions, the final Slack reply with its buttons, the triage
 * detail, and `finishReview`.
 */
import {
  formatSlackA11yLine,
  formatSlackCiFailureLines,
  formatSlackReviewFindings,
  formatSlackStackLine,
  formatSlackReleaseNoteForge,
  formatSlackReleaseNoteLine,
  reviewPlural,
  slackPriorFindings,
  slackResolvedThreadPicker,
  slackReviewAuthorMention,
  slackReviewOutcomeReaction,
  slackReviewSignals,
  type SlackReviewOutcome,
  type SlackReviewRun,
  type SlackReviewerStatusTemplates,
} from "@locus/shared";
import type { PostReviewInput } from "../git/forgeAdapter.js";
import {
  errorText,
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
  const reviewResult = {
    findings: settled.findings,
    summary,
  };

  const suggested = await suggesting;
  if (suggested.note) run.trace?.note(suggested.note);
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
      ...(count ? ['Reply "won\'t fix #n" in the Slack thread to dismiss a finding'] : []),
    ];
    try {
      await postReviewWithFallback(ctx.forge, account, pr, {
        event,
        // Part summaries are one per line: keep them apart in Markdown too.
        summary: parts.length ? summary.replace(/\n/g, "\n\n") : summary,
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
      });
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
      });
    }
  } else if (outcome === "changesRequested") {
    outcome = "commented";
  }

  await unreactWorking(ctx, job);
  const done = slackReviewOutcomeReaction(outcome, reviewer.reactionMap, round);
  if (done) await reactToReview(ctx, job, done);
  const resultTs = await ctx.say(
    job,
    outcome as keyof SlackReviewerStatusTemplates,
    {
      comments: reviewPlural(count, "comment"),
      // Part summaries go one per line under the headline.
      summary: withCiLines(
        parts.length && summary.includes("\n") ? `\n${summary}` : summary,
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
      ...withCoverageVar(
        finalReplyVars(run, reviewTriageVars(reviewer, triage, suggested.reviewers)),
        run,
      ),
      overlaps: run.overlap.line,
    },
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
      findings: slackPriorFindings(settled.findings, anchorOf),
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

/** The `ciFailures` lines ("🔴 CI: `unit` failed — …") on their own lines after the summary. */
function withCiLines(summary: string, lines: string): string {
  return lines ? `${summary.trimEnd()}\n${lines}` : summary;
}
