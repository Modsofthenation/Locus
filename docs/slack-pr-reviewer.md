# Slack PR reviewer (reference)

> **New here?** Start with [Set up a Slack reviewer in 5 minutes](slack-reviewer-quickstart.md). To run your team's reviewer on an always-on server instead of a laptop, see [slack-reviewer-hosting.md](slack-reviewer-hosting.md). This page is the full reference.

Point a reviewer at a Slack channel. When someone posts a pull request link there, Locus reviews it and reports in that message's thread (it can also find new PRs on its own, see [Reviews without a Slack post](slack-pr-reviewer/when-it-reviews.md#reviews-without-a-slack-post)):

```
alice   can someone look at https://github.com/acme/api/pull/482
  └ Locus  👀 Looking at acme/api#482 now. Model: `claude-opus-5-5` (Anthropic).
           Reviewing 6 files (2 generated/lockfile skipped) at ~9,840 tokens of diff.
  └ Locus  📝 Left 3 comments on acme/api#482. Token refresh can race with logout.
           🟡 Risk: medium: touches token refresh and HTTP retries.
           👥 Suggested reviewers: bob (owns `src/auth/**`), carol (last changed `retry.ts`)

           Findings (1 major, 1 minor, 1 nit)

           🟠 #1 major · bug · `src/auth/refresh.ts:42`
           Refresh runs after logout clears the session…

           🟡 #2 minor · performance · `src/http/retry.ts:18-20`
           Retries 401s with no backoff.

           ⚪ #3 nit · style · `src/http/retry.ts:31`
           Name the retry limit.

           claude-opus-5-5 · 10.2k in (3.1k cached) / 640 out · ~$0.05 · 21s
bob     won't fix #3
  └ Locus  👌 Dismissed #3 (`src/http/retry.ts:31`) on acme/api#482. Later reviews won't raise it again.
```

The review also lands on the PR as a forge review with inline comments, numbered the same way (`#1 · major`). Small fixes come as one-click suggestions.

Where the code lives: [architecture.md → Slack PR reviewer](architecture.md#slack-pr-reviewer).

## Contents

The reference is split into topic pages:

| If you want to… | Read |
| --- | --- |
| Set it up | **[Setting up](slack-pr-reviewer/setup.md)**: [The Reviewers tab](slack-pr-reviewer/setup.md#the-reviewers-tab) · [Presets](slack-pr-reviewer/setup.md#presets) · [Preview on recent PRs](slack-pr-reviewer/setup.md#preview-on-recent-prs) · [Configure](slack-pr-reviewer/setup.md#configure) · [Health check](slack-pr-reviewer/setup.md#health-check) · [Merge gate](slack-pr-reviewer/setup.md#merge-gate) · [Azure DevOps](slack-pr-reviewer/setup.md#azure-devops) |
| Adapt review depth, add business rules or keep a live summary | **[Adaptive reviews and shadow routing](slack-pr-reviewer/adaptive.md)** |
| Choose when it reviews | **[When it reviews](slack-pr-reviewer/when-it-reviews.md)**: [Reviews without a Slack post](slack-pr-reviewer/when-it-reviews.md#reviews-without-a-slack-post) · [Review before the PR](slack-pr-reviewer/when-it-reviews.md#review-before-the-pr) · [Review on request from the PR](slack-pr-reviewer/when-it-reviews.md#review-on-request-from-the-pr) · [Review when tagged in a thread](slack-pr-reviewer/when-it-reviews.md#review-when-tagged-in-a-thread) · [Options in the request](slack-pr-reviewer/when-it-reviews.md#options-in-the-request) · [Re-review after feedback](slack-pr-reviewer/when-it-reviews.md#re-review-after-feedback) · [Opting out and scoping](slack-pr-reviewer/when-it-reviews.md#opting-out-and-scoping) · [Polling intervals](slack-pr-reviewer/when-it-reviews.md#polling-intervals) · [Stacked PRs](slack-pr-reviewer/when-it-reviews.md#stacked-prs) |
| Choose what it checks | **[What it checks](slack-pr-reviewer/what-it-checks.md)**: [Checking beyond the diff](slack-pr-reviewer/what-it-checks.md#checking-beyond-the-diff) · [Cross-repo impact](slack-pr-reviewer/what-it-checks.md#cross-repo-impact) · [Open-PR overlap](slack-pr-reviewer/what-it-checks.md#open-pr-overlap) · [Docs drift](slack-pr-reviewer/what-it-checks.md#docs-drift) · [Review context](slack-pr-reviewer/what-it-checks.md#review-context) · [Why CI failed](slack-pr-reviewer/what-it-checks.md#why-ci-failed) · [Production context](slack-pr-reviewer/what-it-checks.md#production-context) · [Feature flags](slack-pr-reviewer/what-it-checks.md#feature-flags) · [Coverage of changed lines](slack-pr-reviewer/what-it-checks.md#coverage-of-changed-lines) · [Secret scan](slack-pr-reviewer/what-it-checks.md#secret-scan) · [Dependency check](slack-pr-reviewer/what-it-checks.md#dependency-check) · [Risk, walkthrough and test plan](slack-pr-reviewer/what-it-checks.md#risk-walkthrough-and-test-plan) · [Release notes](slack-pr-reviewer/what-it-checks.md#release-notes) · [Suggested reviewers](slack-pr-reviewer/what-it-checks.md#suggested-reviewers) · [Specialist passes](slack-pr-reviewer/what-it-checks.md#specialist-passes) · [Visual check](slack-pr-reviewer/what-it-checks.md#visual-check) |
| Make findings trustworthy | **[Trusting findings](slack-pr-reviewer/trusting-findings.md)**: [What a finding carries](slack-pr-reviewer/trusting-findings.md#what-a-finding-carries) · [Double-checking serious findings](slack-pr-reviewer/trusting-findings.md#double-checking-serious-findings) · [Proving findings](slack-pr-reviewer/trusting-findings.md#proving-findings) · [Accuracy](slack-pr-reviewer/trusting-findings.md#accuracy) · [Rule suggestions](slack-pr-reviewer/trusting-findings.md#rule-suggestions) · [Benchmark](slack-pr-reviewer/trusting-findings.md#benchmark) · [Outcome watch](slack-pr-reviewer/trusting-findings.md#outcome-watch) · [Shadow mode](slack-pr-reviewer/trusting-findings.md#shadow-mode) |
| Tune it to your code | **[Tuning it to your code](slack-pr-reviewer/tuning.md)**: [Instructions per path](slack-pr-reviewer/tuning.md#instructions-per-path) · [Settings per repo](slack-pr-reviewer/tuning.md#settings-per-repo) · [Token budget](slack-pr-reviewer/tuning.md#token-budget) · [Skills](slack-pr-reviewer/tuning.md#skills) · [Personas](slack-pr-reviewer/tuning.md#personas) · [CLI agents](slack-pr-reviewer/tuning.md#cli-agents) |
| Work with it in Slack | **[Working with it in Slack](slack-pr-reviewer/in-slack.md)**: [In the thread](slack-pr-reviewer/in-slack.md#in-the-thread) · [Change settings from Slack](slack-pr-reviewer/in-slack.md#change-settings-from-slack) · [Digest and nudges](slack-pr-reviewer/in-slack.md#digest-and-nudges) · [Reaction legend](slack-pr-reviewer/in-slack.md#reaction-legend) |
| Run and audit it | **[Running and auditing it](slack-pr-reviewer/operations.md)**: [Live logs](slack-pr-reviewer/operations.md#live-logs) · [HTTP](slack-pr-reviewer/operations.md#http) · [State](slack-pr-reviewer/operations.md#state) · [Security](slack-pr-reviewer/operations.md#security) · [How it differs from Ask Locus and subscriptions](slack-pr-reviewer/operations.md#how-it-differs-from-ask-locus-and-subscriptions) |

## Moved sections

Every section that used to be on this page, by its old link, so older deep links still lead somewhere.

- <a id="accessibility-scan"></a>[`#accessibility-scan`](slack-pr-reviewer/what-it-checks.md#accessibility-scan) → What it checks
- <a id="accuracy"></a>[`#accuracy`](slack-pr-reviewer/trusting-findings.md#accuracy) → Trusting findings
- <a id="accuracy-watch"></a>[`#accuracy-watch`](slack-pr-reviewer/trusting-findings.md#accuracy-watch) → Trusting findings
- <a id="applying-hints-and-auto-tune"></a>[`#applying-hints-and-auto-tune`](slack-pr-reviewer/trusting-findings.md#applying-hints-and-auto-tune) → Trusting findings
- <a id="azure-devops"></a>[`#azure-devops`](slack-pr-reviewer/setup.md#azure-devops) → Setting up
- <a id="benchmark"></a>[`#benchmark`](slack-pr-reviewer/trusting-findings.md#benchmark) → Trusting findings
- <a id="built-in-reviewer-eval"></a>[`#built-in-reviewer-eval`](slack-pr-reviewer/trusting-findings.md#built-in-reviewer-eval) → Trusting findings
- <a id="buttons"></a>[`#buttons`](slack-pr-reviewer/in-slack.md#buttons) → Working with it in Slack
- <a id="change-settings-from-slack"></a>[`#change-settings-from-slack`](slack-pr-reviewer/in-slack.md#change-settings-from-slack) → Working with it in Slack
- <a id="checking-beyond-the-diff"></a>[`#checking-beyond-the-diff`](slack-pr-reviewer/what-it-checks.md#checking-beyond-the-diff) → What it checks
- <a id="clean-up"></a>[`#clean-up`](slack-pr-reviewer/what-it-checks.md#clean-up) → What it checks
- <a id="cli-agents"></a>[`#cli-agents`](slack-pr-reviewer/tuning.md#cli-agents) → Tuning it to your code
- <a id="configure"></a>[`#configure`](slack-pr-reviewer/setup.md#configure) → Setting up
- <a id="coverage-of-changed-lines"></a>[`#coverage-of-changed-lines`](slack-pr-reviewer/what-it-checks.md#coverage-of-changed-lines) → What it checks
- <a id="cross-repo-impact"></a>[`#cross-repo-impact`](slack-pr-reviewer/what-it-checks.md#cross-repo-impact) → What it checks
- <a id="datadog-and-pagerduty"></a>[`#datadog-and-pagerduty`](slack-pr-reviewer/what-it-checks.md#datadog-and-pagerduty) → What it checks
- <a id="dependency-check"></a>[`#dependency-check`](slack-pr-reviewer/what-it-checks.md#dependency-check) → What it checks
- <a id="digest-and-nudges"></a>[`#digest-and-nudges`](slack-pr-reviewer/in-slack.md#digest-and-nudges) → Working with it in Slack
- <a id="docs-drift"></a>[`#docs-drift`](slack-pr-reviewer/what-it-checks.md#docs-drift) → What it checks
- <a id="double-checking-serious-findings"></a>[`#double-checking-serious-findings`](slack-pr-reviewer/trusting-findings.md#double-checking-serious-findings) → Trusting findings
- <a id="feature-flags"></a>[`#feature-flags`](slack-pr-reviewer/what-it-checks.md#feature-flags) → What it checks
- <a id="fix-until-clean"></a>[`#fix-until-clean`](slack-pr-reviewer/in-slack.md#fix-until-clean) → Working with it in Slack
- <a id="health-check"></a>[`#health-check`](slack-pr-reviewer/setup.md#health-check) → Setting up
- <a id="history"></a>[`#history`](slack-pr-reviewer/what-it-checks.md#history) → What it checks
- <a id="how-it-differs-from-ask-locus-and-subscriptions"></a>[`#how-it-differs-from-ask-locus-and-subscriptions`](slack-pr-reviewer/operations.md#how-it-differs-from-ask-locus-and-subscriptions) → Running and auditing it
- <a id="http"></a>[`#http`](slack-pr-reviewer/operations.md#http) → Running and auditing it
- <a id="in-the-thread"></a>[`#in-the-thread`](slack-pr-reviewer/in-slack.md#in-the-thread) → Working with it in Slack
- <a id="instructions-per-path"></a>[`#instructions-per-path`](slack-pr-reviewer/tuning.md#instructions-per-path) → Tuning it to your code
- <a id="known-vulnerabilities"></a>[`#known-vulnerabilities`](slack-pr-reviewer/what-it-checks.md#known-vulnerabilities) → What it checks
- <a id="language-servers"></a>[`#language-servers`](slack-pr-reviewer/what-it-checks.md#language-servers) → What it checks
- <a id="licences"></a>[`#licences`](slack-pr-reviewer/what-it-checks.md#licences) → What it checks
- <a id="live-logs"></a>[`#live-logs`](slack-pr-reviewer/operations.md#live-logs) → Running and auditing it
- <a id="locusreviewyml"></a>[`#locusreviewyml`](slack-pr-reviewer/tuning.md#locusreviewyml) → Tuning it to your code
- <a id="merge-gate"></a>[`#merge-gate`](slack-pr-reviewer/setup.md#merge-gate) → Setting up
- <a id="model-routes"></a>[`#model-routes`](slack-pr-reviewer/tuning.md#model-routes) → Tuning it to your code
- <a id="open-pr-overlap"></a>[`#open-pr-overlap`](slack-pr-reviewer/what-it-checks.md#open-pr-overlap) → What it checks
- <a id="opting-out-and-scoping"></a>[`#opting-out-and-scoping`](slack-pr-reviewer/when-it-reviews.md#opting-out-and-scoping) → When it reviews
- <a id="options-in-the-request"></a>[`#options-in-the-request`](slack-pr-reviewer/when-it-reviews.md#options-in-the-request) → When it reviews
- <a id="outcome-watch"></a>[`#outcome-watch`](slack-pr-reviewer/trusting-findings.md#outcome-watch) → Trusting findings
- <a id="polling-intervals"></a>[`#polling-intervals`](slack-pr-reviewer/when-it-reviews.md#polling-intervals) → When it reviews
- <a id="presets"></a>[`#presets`](slack-pr-reviewer/setup.md#presets) → Setting up
- <a id="preview-on-recent-prs"></a>[`#preview-on-recent-prs`](slack-pr-reviewer/setup.md#preview-on-recent-prs) → Setting up
- <a id="production-context"></a>[`#production-context`](slack-pr-reviewer/what-it-checks.md#production-context) → What it checks
- <a id="promote-dismissals-into-reviewmd"></a>[`#promote-dismissals-into-reviewmd`](slack-pr-reviewer/in-slack.md#promote-dismissals-into-reviewmd) → Working with it in Slack
- <a id="proving-findings"></a>[`#proving-findings`](slack-pr-reviewer/trusting-findings.md#proving-findings) → Trusting findings
- <a id="re-review-after-feedback"></a>[`#re-review-after-feedback`](slack-pr-reviewer/when-it-reviews.md#re-review-after-feedback) → When it reviews
- <a id="reaction-legend"></a>[`#reaction-legend`](slack-pr-reviewer/in-slack.md#reaction-legend) → Working with it in Slack
- <a id="release-notes"></a>[`#release-notes`](slack-pr-reviewer/what-it-checks.md#release-notes) → What it checks
- <a id="review-before-the-pr"></a>[`#review-before-the-pr`](slack-pr-reviewer/when-it-reviews.md#review-before-the-pr) → When it reviews
- <a id="review-context"></a>[`#review-context`](slack-pr-reviewer/what-it-checks.md#review-context) → What it checks
- <a id="review-on-request-from-the-pr"></a>[`#review-on-request-from-the-pr`](slack-pr-reviewer/when-it-reviews.md#review-on-request-from-the-pr) → When it reviews
- <a id="review-when-tagged-in-a-thread"></a>[`#review-when-tagged-in-a-thread`](slack-pr-reviewer/when-it-reviews.md#review-when-tagged-in-a-thread) → When it reviews
- <a id="reviews-without-a-slack-post"></a>[`#reviews-without-a-slack-post`](slack-pr-reviewer/when-it-reviews.md#reviews-without-a-slack-post) → When it reviews
- <a id="risk-walkthrough-and-test-plan"></a>[`#risk-walkthrough-and-test-plan`](slack-pr-reviewer/what-it-checks.md#risk-walkthrough-and-test-plan) → What it checks
- <a id="rule-suggestions"></a>[`#rule-suggestions`](slack-pr-reviewer/trusting-findings.md#rule-suggestions) → Trusting findings
- <a id="secret-scan"></a>[`#secret-scan`](slack-pr-reviewer/what-it-checks.md#secret-scan) → What it checks
- <a id="security"></a>[`#security`](slack-pr-reviewer/operations.md#security) → Running and auditing it
- <a id="settings-per-repo"></a>[`#settings-per-repo`](slack-pr-reviewer/tuning.md#settings-per-repo) → Tuning it to your code
- <a id="shadow-mode"></a>[`#shadow-mode`](slack-pr-reviewer/trusting-findings.md#shadow-mode) → Trusting findings
- <a id="skills"></a>[`#skills`](slack-pr-reviewer/tuning.md#skills) → Tuning it to your code
- <a id="specialist-passes"></a>[`#specialist-passes`](slack-pr-reviewer/what-it-checks.md#specialist-passes) → What it checks
- <a id="stacked-prs"></a>[`#stacked-prs`](slack-pr-reviewer/when-it-reviews.md#stacked-prs) → When it reviews
- <a id="state"></a>[`#state`](slack-pr-reviewer/operations.md#state) → Running and auditing it
- <a id="suggested-reviewers"></a>[`#suggested-reviewers`](slack-pr-reviewer/what-it-checks.md#suggested-reviewers) → What it checks
- <a id="symbols"></a>[`#symbols`](slack-pr-reviewer/what-it-checks.md#symbols) → What it checks
- <a id="the-reviewers-tab"></a>[`#the-reviewers-tab`](slack-pr-reviewer/setup.md#the-reviewers-tab) → Setting up
- <a id="token-budget"></a>[`#token-budget`](slack-pr-reviewer/tuning.md#token-budget) → Tuning it to your code
- <a id="trusted-analyzers"></a>[`#trusted-analyzers`](slack-pr-reviewer/what-it-checks.md#trusted-analyzers) → What it checks
- <a id="visual-check"></a>[`#visual-check`](slack-pr-reviewer/what-it-checks.md#visual-check) → What it checks
- <a id="what-a-finding-carries"></a>[`#what-a-finding-carries`](slack-pr-reviewer/trusting-findings.md#what-a-finding-carries) → Trusting findings
- <a id="why-ci-failed"></a>[`#why-ci-failed`](slack-pr-reviewer/what-it-checks.md#why-ci-failed) → What it checks
