/**
 * Findings as SARIF (`packages/shared/src/models/slackReviewSarif.ts`):
 *
 * - `codeScanning` uploads each finished review's open findings to GitHub code scanning. The
 *   upload goes on `refs/pull/<n>/head`, so it replaces the PR's last one: fixed and dismissed
 *   findings close as alerts, and a clean review closes them all.
 * - `slackReviewerSarif` builds the download for `GET /api/slack/reviewers/:id/sarif`.
 *
 * Never throws; a refused upload is kept for the health check.
 */
import {
  buildSlackReviewSarif,
  matchesDismissedFinding,
  parsePullUrl,
  slackReviewPullKey,
  slackReviewPullLabel,
  SLACK_SARIF_TOOL,
  type GitForgeAccount,
  type SlackReviewer,
  type SlackReviewRun,
  type SlackSarifFinding,
} from "@locus/shared";
import type { SlackReviewerContext } from "./reviewerDeps.js";
import { FINISHED, latestFindings } from "./reviewerGate.js";
import type { ReviewedEntry, ReviewerState, ReviewJob } from "./reviewerState.js";
import { reviewerStateFor } from "./reviewerState.js";
import { errorText } from "./reviewerHelpers.js";

/** Reviews older than this are left out of the all-PRs download. */
export const SLACK_SARIF_DOWNLOAD_DAYS = 30;

/** The open findings of one PR's last finished review: not dismissed, not since fixed. */
export function openSarifFindings(
  key: string,
  entry: ReviewedEntry | undefined,
): SlackSarifFinding[] {
  if (!entry) return [];
  const pull = entry.url ? parsePullUrl(entry.url) : undefined;
  const pr = pull ? slackReviewPullLabel(pull) : key;
  const prUrl = entry.url ?? "";
  return latestFindings(entry).flatMap((finding, index) =>
    matchesDismissedFinding(finding, entry.dismissed)
      ? []
      : [{ pr, prUrl, id: index + 1, finding }],
  );
}

/** The SARIF download: one PR (by URL) or every PR reviewed in the last 30 days. */
export function slackReviewerSarif(
  rs: ReviewerState,
  input: { pr?: string; now: number; version?: string },
): Record<string, unknown> | undefined {
  if (input.pr) {
    const pull = parsePullUrl(input.pr);
    if (!pull) return undefined;
    const key = slackReviewPullKey(pull);
    const entry = rs.reviewed[key];
    if (!entry) return undefined;
    return buildSlackReviewSarif({
      findings: openSarifFindings(key, entry),
      category: slackReviewPullLabel(pull),
      ...(input.version ? { version: input.version } : {}),
    });
  }
  const since = input.now - SLACK_SARIF_DOWNLOAD_DAYS * 86_400_000;
  const findings = Object.entries(rs.reviewed).flatMap(([key, entry]) => {
    const at = Date.parse(entry.at ?? "");
    return Number.isFinite(at) && at < since ? [] : openSarifFindings(key, entry);
  });
  return buildSlackReviewSarif({
    findings,
    ...(input.version ? { version: input.version } : {}),
  });
}

/**
 * After a review: upload its open findings to GitHub code scanning. Skipped when `codeScanning`
 * is off, for dry runs and pinned reviews, off GitHub, and when the review didn't finish.
 * Returns whether it uploaded.
 */
export async function uploadReviewSarif(
  ctx: SlackReviewerContext,
  input: {
    reviewer: SlackReviewer;
    job: ReviewJob;
    sha: string;
    account: GitForgeAccount;
    run: SlackReviewRun | undefined;
    trace?: { note(text: string): void };
  },
): Promise<boolean> {
  const { reviewer, job, sha, account, run, trace } = input;
  if (!reviewer.codeScanning || job.dryRun || job.pin || !sha) return false;
  if (account.kind !== "github" || !ctx.forge.uploadSarif) return false;
  if (!run || !FINISHED.has(run.outcome)) return false;
  const rs = reviewerStateFor(await ctx.loadState(), reviewer);
  const key = slackReviewPullKey(job.pr);
  const label = slackReviewPullLabel(job.pr);
  const findings = openSarifFindings(key, rs.reviewed[key]);
  try {
    await ctx.forge.uploadSarif(account, job.pr.owner, job.pr.repo, {
      commitSha: sha,
      ref: `refs/pull/${job.pr.number}/head`,
      sarif: buildSlackReviewSarif({ findings }),
      toolName: SLACK_SARIF_TOOL,
    });
    trace?.note(
      `Code scanning: uploaded ${findings.length} open finding${findings.length === 1 ? "" : "s"} on ${sha.slice(0, 7)}`,
    );
    if (rs.codeScanningError) {
      delete rs.codeScanningError;
      await ctx.saveState().catch(() => undefined);
    }
    return true;
  } catch (err) {
    const message = errorText(err);
    trace?.note(`Code scanning: GitHub refused the upload: ${message}`);
    rs.codeScanningError = {
      at: new Date(ctx.now()).toISOString(),
      pr: label,
      message: message.slice(0, 300),
    };
    await ctx.saveState().catch(() => undefined);
    return false;
  }
}
