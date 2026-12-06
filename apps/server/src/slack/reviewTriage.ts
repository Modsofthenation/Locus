/**
 * Where a review's triage (`triage`: risk, walkthrough, test plan) and suggested reviewers
 * (`suggestReviewers`) show: the `{risk}`, `{walkthrough}`, `{testPlan}` and `{reviewers}`
 * placeholders of the final Slack reply, the `triageDetail` follow-up reply, and a section of the
 * forge review body (collapsed `<details>` on GitHub and GitLab, plain Markdown elsewhere).
 */
import {
  formatSlackRiskVar,
  formatSlackSuggestedReviewers,
  formatSlackTestPlanVar,
  formatSlackTriageDetail,
  formatSlackTriageForge,
  formatSlackWalkthroughVar,
  type GitForgeAccount,
  type SlackReviewer,
  type SlackReviewTriage,
  type SlackSuggestedReviewer,
} from "@locus/shared";

/** Template variables for the final reply. Empty strings when off or missing. */
export function reviewTriageVars(
  reviewer: Pick<SlackReviewer, "triage" | "suggestReviewers">,
  triage: SlackReviewTriage | undefined,
  suggested: SlackSuggestedReviewer[],
): { risk: string; walkthrough: string; testPlan: string; reviewers: string } {
  const shown = reviewer.triage ? triage : undefined;
  return {
    risk: formatSlackRiskVar(shown),
    walkthrough: formatSlackWalkthroughVar(shown),
    testPlan: formatSlackTestPlanVar(shown),
    reviewers: formatSlackSuggestedReviewers(suggested, reviewer.suggestReviewers),
  };
}

/** The `triageDetail` follow-up reply, or "" when it is off or there is nothing to say. */
export function reviewTriageDetail(
  reviewer: Pick<SlackReviewer, "triage" | "triageDetail">,
  triage: SlackReviewTriage | undefined,
): string {
  return reviewer.triage && reviewer.triageDetail ? formatSlackTriageDetail(triage) : "";
}

/** Sections for the forge review body: `<details>` where the forge renders HTML. */
export function reviewTriageForgeSections(
  reviewer: Pick<SlackReviewer, "triage">,
  triage: SlackReviewTriage | undefined,
  account: Pick<GitForgeAccount, "kind">,
): string[] {
  if (!reviewer.triage) return [];
  const style = account.kind === "github" || account.kind === "gitlab" ? "details" : "plain";
  const text = formatSlackTriageForge(triage, style);
  return text ? [text] : [];
}
