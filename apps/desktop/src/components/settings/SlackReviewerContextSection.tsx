/** Reviews → Reviewers → a reviewer → Review context. */
import type { SlackReviewer } from "@locus/shared";
import { GuidelineFilesField } from "./SlackReviewerRepoSettings";
import { SettingsToggleRow } from "./SettingsBits";
import { SlackReviewerProductionFields } from "./SlackReviewerProductionFields";
import { SlackReviewerFlagFields } from "./SlackReviewerFlagFields";
import { SlackReviewerCrossRepoFields } from "./SlackReviewerCrossRepoFields";
import { SlackReviewerOverlapFields } from "./SlackReviewerOverlapFields";
import { SlackReviewerCiFailuresFields } from "./SlackReviewerCiFailuresFields";
import { SlackReviewerLicenseFields } from "./SlackReviewerLicenseFields";
import { SlackReviewerDocsDriftFields } from "./SlackReviewerDocsDriftFields";
import { SlackReviewerCoverageFields } from "./SlackReviewerCoverageFields";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** What goes with the diff: guidelines, the repo file, linked issues, CI, PR comments. */
export function SlackReviewerContextSection(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Patch) => void;
}) {
  const { reviewer, onPatch } = props;
  return (
    <details className="slack-reviewer-details">
      <summary>Review context</summary>
      <SettingsToggleRow
        label="Follow the repo's own guidelines"
        hint="Sends AGENTS.md, CLAUDE.md, REVIEW.md, CONTRIBUTING.md or .github/copilot-instructions.md from the base branch (up to 3 files, ~3,000 tokens), so the PR can't rewrite the rules it is held to."
        on={reviewer.repoGuidelines}
        testId={`slack-reviewer-guidelines-${reviewer.id}`}
        onChange={(repoGuidelines) => onPatch({ repoGuidelines })}
      />
      {reviewer.repoGuidelines ? (
        <GuidelineFilesField reviewer={reviewer} onCommit={(patch) => onPatch(patch)} />
      ) : null}
      <SettingsToggleRow
        label="Read .locus/review.yml from the repo"
        hint="The repo's own review settings, from the base branch: paths to ignore, a higher severity floor, categories to skip, guideline files and instructions. It can only narrow the review: it can't pick the model, approve, turn off the double-check or change budgets. Its text is sent as untrusted data."
        on={reviewer.repoConfig}
        testId={`slack-reviewer-repo-config-${reviewer.id}`}
        onChange={(repoConfig) => onPatch({ repoConfig })}
      />
      <SettingsToggleRow
        label="Send the linked repo's review prompt"
        hint="When the PR's repo is linked in Settings → Repos with a review prompt, that prompt goes with the review as repo instructions (in the review message, not the system prompt)."
        on={reviewer.linkedRepoPrompt}
        testId={`slack-reviewer-linked-prompt-${reviewer.id}`}
        onChange={(linkedRepoPrompt) => onPatch({ linkedRepoPrompt })}
      />
      <SettingsToggleRow
        label="Read the issues the PR closes"
        hint={
          '"Fixes #123" in the PR description: the issue\'s title and description go with the review, so the model can check the change does what it asked. Same repo only, at most 2.'
        }
        on={reviewer.linkedIssues}
        testId={`slack-reviewer-issues-${reviewer.id}`}
        onChange={(linkedIssues) => onPatch({ linkedIssues })}
      />
      <SettingsToggleRow
        label="Read the Jira or Linear tickets the PR names"
        hint="Keys like PAY-123 in the PR title, branch or description: the ticket's summary, status and description (acceptance criteria first) go with the review, read with the Jira or Linear account in Settings → Integrations. At most 2."
        on={reviewer.ticketContext}
        testId={`slack-reviewer-tickets-${reviewer.id}`}
        onChange={(ticketContext) => onPatch({ ticketContext })}
      />
      <SlackReviewerProductionFields reviewer={reviewer} onPatch={onPatch} />
      <SlackReviewerFlagFields reviewer={reviewer} onPatch={onPatch} />
      <SlackReviewerCrossRepoFields reviewer={reviewer} onPatch={onPatch} />
      <SlackReviewerOverlapFields reviewer={reviewer} onPatch={onPatch} />
      <SlackReviewerDocsDriftFields reviewer={reviewer} onPatch={onPatch} />
      <SlackReviewerCoverageFields reviewer={reviewer} onPatch={onPatch} />
      <SettingsToggleRow
        label="Learn from what reviewers catch that the review missed"
        hint="Human inline comments on a reviewed PR that no finding matched are remembered per repo and sent with later reviews of the same files. They show under the repo's notes and can be proposed as REVIEW.md rules."
        on={reviewer.learnFromMisses}
        testId={`slack-reviewer-misses-${reviewer.id}`}
        onChange={(learnFromMisses) => onPatch({ learnFromMisses })}
      />
      <SettingsToggleRow
        label="Tell the model about CI"
        hint="Which checks pass, fail or are still running at the head commit, so it doesn't repeat what CI already reports."
        on={reviewer.ciContext}
        testId={`slack-reviewer-ci-${reviewer.id}`}
        onChange={(ciContext) => onPatch({ ciContext })}
      />
      {reviewer.ciContext ? (
        <SettingsToggleRow
          label="Send failing CI logs"
          hint="When a check fails, the condensed log of up to 2 failing jobs (~1,250 tokens) goes with the review, so the model can point at the line that breaks it."
          on={reviewer.ciLogs}
          testId={`slack-reviewer-ci-logs-${reviewer.id}`}
          onChange={(ciLogs) => onPatch({ ciLogs })}
        />
      ) : null}
      {reviewer.ciContext ? (
        <SlackReviewerCiFailuresFields reviewer={reviewer} onPatch={onPatch} />
      ) : null}
      <SettingsToggleRow
        label="Read the comments already on the PR"
        hint="People's and other bots' comments (the newest 20, ~1,500 tokens at most) go with the review, so it doesn't repeat a point someone already made."
        on={reviewer.prDiscussion}
        testId={`slack-reviewer-discussion-${reviewer.id}`}
        onChange={(prDiscussion) => onPatch({ prDiscussion })}
      />
      {reviewer.forgeMode === "verdict" ? (
        <SettingsToggleRow
          label="Don't approve while CI is failing"
          hint="A clean review with a failing check leaves a comment instead of an approval."
          on={reviewer.holdApprovalOnFailingCi}
          testId={`slack-reviewer-ci-hold-${reviewer.id}`}
          onChange={(holdApprovalOnFailingCi) => onPatch({ holdApprovalOnFailingCi })}
        />
      ) : null}
      <SettingsToggleRow
        label="Scan added lines for secrets"
        hint="Before the model runs, every added line (lockfiles and generated files too) is checked for API keys, tokens and private keys. A hit is always a blocker; Slack and the PR only show its first 4 characters, and the model gets the masked form."
        on={reviewer.secretScan}
        testId={`slack-reviewer-secret-scan-${reviewer.id}`}
        onChange={(secretScan) => onPatch({ secretScan })}
      />
      <SettingsToggleRow
        label="Check dependency changes"
        hint="Reads manifests and lockfiles (which the diff leaves out) for packages added, removed, upgraded or downgraded, major bumps, new install scripts and names close to popular packages. No model call."
        on={reviewer.dependencyCheck}
        testId={`slack-reviewer-deps-${reviewer.id}`}
        onChange={(dependencyCheck) => onPatch({ dependencyCheck })}
      />
      {reviewer.dependencyCheck ? (
        <SettingsToggleRow
          label="Look up known vulnerabilities"
          hint="Sends the names and versions of added and upgraded packages (nothing else) to the OSV database (api.osv.dev). A known vulnerability becomes a security finding."
          on={reviewer.dependencyAdvisories}
          testId={`slack-reviewer-deps-osv-${reviewer.id}`}
          onChange={(dependencyAdvisories) => onPatch({ dependencyAdvisories })}
        />
      ) : null}
      {reviewer.dependencyCheck ? (
        <SlackReviewerLicenseFields reviewer={reviewer} onPatch={onPatch} />
      ) : null}
      <SettingsToggleRow
        label="Suggest fixes"
        hint="Small, certain fixes come as one-click suggestions on inline comments (GitHub and GitLab; other forges show a code block)."
        on={reviewer.suggestions}
        testId={`slack-reviewer-suggestions-${reviewer.id}`}
        onChange={(suggestions) => onPatch({ suggestions })}
      />
      <SettingsToggleRow
        label="Re-review only the new commits"
        hint="A follow-up review sends what changed since the last review plus the earlier findings, not the whole PR again. Falls back to the whole PR after a force-push, and on Gitea, Forgejo and Azure DevOps."
        on={reviewer.incrementalRereview}
        testId={`slack-reviewer-incremental-${reviewer.id}`}
        onChange={(incrementalRereview) => onPatch({ incrementalRereview })}
      />
      <SettingsToggleRow
        label="Handle stacked PRs"
        hint="When a PR's base branch is another open PR's branch, the reply says it is stacked, the model reviews only this layer, dismissals made on the PRs below hold here too, and a layer that didn't change isn't reviewed again when the PR below merges and the base moves. One open-PR listing per review."
        on={reviewer.stackedPrs}
        testId={`slack-reviewer-stacked-${reviewer.id}`}
        onChange={(stackedPrs) => onPatch({ stackedPrs })}
      />
      <SettingsToggleRow
        label="Resolve fixed findings on the PR"
        hint="When a follow-up review finds an earlier finding fixed, its comment thread on the PR is resolved (GitHub and GitLab)."
        on={reviewer.resolveFixedThreads}
        testId={`slack-reviewer-resolve-${reviewer.id}`}
        onChange={(resolveFixedThreads) => onPatch({ resolveFixedThreads })}
      />
    </details>
  );
}
