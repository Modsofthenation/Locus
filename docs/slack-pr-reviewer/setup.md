# Slack PR reviewer: Setting up

Part of the [Slack PR reviewer reference](../slack-pr-reviewer.md). On this page: [The Reviewers tab](#the-reviewers-tab) · [Presets](#presets) · [Preview on recent PRs](#preview-on-recent-prs) · [Configure](#configure) · [Health check](#health-check) · [Merge gate](#merge-gate) · [Code scanning](#code-scanning) · [Azure DevOps](#azure-devops).

## The Reviewers tab

Reviews → Reviewers lists one card per reviewer. A set-up card shows, without being opened:

- **What it is doing.** The PR it is reviewing or answering now (with its trace), how many are queued, or else its last result with the PR, comment count and **Open in Slack**. On the right: **Live events** when Socket Mode delivers events, otherwise how often it polls, and "quiet hours" in smart polling's off hours.
- **Stat tiles** over the last 30 days: reviews (and failures), precision, fixed (resolve rate), estimated spend per week, and 👍 / 👎.
- **Severity bar.** Findings posted, split into blocker, major, minor and nit.
- **Spend today.** This reviewer's estimated spend today (UTC), shown as its share of everything Locus spent today against the daily cap in Settings → Advanced → Budgets. The bar turns amber from 80% of the cap and red at the cap. Without a cap it is a single line.

A card with no channel or no usable model shows **Needs a channel** or **Needs a model** instead. Clicking it opens the card on Setup and focuses that field.

With two or more reviewers, a summary above the cards shows how many are watching, total reviews and failures, spend per week and today, and a **Needs attention** chip for each reviewer that is missing setup, whose last review failed, or where a quarter or more of reviews failed (with at least 4). A chip opens that reviewer.

With no reviewers, besides **Add reviewer** you can start from a [preset](#presets) (low noise, strict security, budget, thorough).

An opened card has four tabs. It starts on Overview once it can run, and on Setup until then:

| Tab | Sections |
| --- | --- |
| Overview | Recent reviews (this reviewer's last 5), Health, Accuracy (with auto-tune) |
| Setup | Name and channel, Model, Review prompt and skills, Try it, [Preview on recent PRs](#preview-on-recent-prs) (first, until the reviewer has reviewed something), Presets |
| Behaviour | Posting and severity, Triggers and filters, Per repo and per request, Review context, In the thread, message preview, status messages, Digest and nudges |
| Advanced | Execution and verification, Token budget, Shadow, Benchmark, Remove reviewer |

Paths such as "Reviews → Reviewers → Triggers and filters" in this page are sections inside these tabs. The tile, gauge and summary come from `GET /api/slack/reviewers/runs` (`stats`, `today`, `active`, `polling`) and `GET /api/budgets`. Source: `apps/desktop/src/components/settings/SlackReviewerInsights.tsx`.

## Merge gate

The reviewer's findings are advice until something enforces them. With **Merge gate** on (`mergeGate.enabled`, off by default; Settings → Posting and severity → **Merge gate: set a status check on the PR**) the reviewer keeps a commit status on the PR head that branch protection can require, so a PR with an open blocker can't merge until it is fixed or dismissed:

```
locus/review   ✗ 1 blocker and 1 major findings open: fix or dismiss to unblock   Details
```

1. **Pending** (`pendingWhileReviewing`, default on) as soon as a review passes its gates and the model is about to run: "Locus is reviewing abc1234". A draft, an opt-out label or a commit already reviewed never touches the status.
2. **Failing** when the review ends with open findings at or above **Block on** (`blockOn`: `blocker`, `major` (default) or `minor`; nits never block): "2 major findings open: fix or dismiss to unblock".
3. **Passing** otherwise: "Review passed: no open findings", or "No blocking findings (3 below major open)".
4. **Dismissals turn it green.** `won't fix #n` in the thread, the **Won't fix** button, or a dismissal on the PR re-evaluates the last review's findings and updates the status on its commit, without a model call.
5. **New commits go back to pending.** When the thread watcher sees a head no finished review has seen, it sets "New commits (def5678) wait for a review" on it, so an old pass never vouches for new code. The next review (on its own with `rereviewOnNewCommits`, or when asked) sets the result. A fix loop's re-review sets it like any review.
6. **A review that doesn't finish** (the model failed, posting failed, it was skipped for size or budget after the gates, or it was a [partial review](tuning.md#token-budget)) leaves the status pending with the reason ("Review didn't finish: the diff is over budget"). With **Fail when a review doesn't finish** (`failOnError`) it fails instead.

**Details** links to the Slack thread (`https://slack.com/archives/<channel>/p<ts>`, which opens in your workspace), or to the PR when there is no thread. Dry runs, previews, benchmark replays and shadow runs never set a status. An unchanged status isn't sent again.

**Forges.** GitHub and Gitea / Forgejo get a commit status (`POST /repos/{owner}/{repo}/statuses/{sha}`, `context` = **Status name**, default `locus/review`); GitLab a commit status (`running`, `success`, `failed`; `name` = the status name), shown in the MR's pipeline widget; Bitbucket Cloud a build status (`INPROGRESS`, `SUCCESSFUL`, `FAILED`, `key` = the status name); Azure DevOps a PR status (`POST …/pullRequests/{id}/statuses`, `pending`, `succeeded`, `failed`), where the name splits at its last `/` into genre and name (`locus/review` is genre `locus`, name `review`) and the status is pinned to the PR iteration whose head is the reviewed commit, so a push needs a new one. The forge token needs permission to set statuses: GitHub classic `repo:status` (or `repo`), fine-grained or GitHub App **Commit statuses: write**; GitLab `api` with at least the Developer role; Bitbucket `repository:write`; Azure DevOps a PAT with **Code (status)**. A refusal is noted in the review's trace and shown by the [health check](#health-check) (`merge-gate`) until a status goes through.

**Requiring it.** A status only blocks merges once the repo requires it:

- **GitHub**: Settings → Branches (or Rules → Rulesets) → the protected branch → **Require status checks to pass** → search for `locus/review`. GitHub only lists a name it has seen, so let the reviewer review one PR first.
- **GitLab**: Settings → Merge requests → **Pipelines must succeed** (the status shows as an external job in the MR's pipeline).
- **Bitbucket**: Repository settings → Branch restrictions → **Minimum number of successful builds**.
- **Gitea / Forgejo**: Branch protection → **Enable status check** → add the name.
- **Azure DevOps**: Project settings → Repositories → the repo → Policies → the branch → **Status checks** → add `locus/review` (Azure lists it once the reviewer has posted one), and make it **Required**.

**Per repo.** A `repoOverrides` row can carry its own `mergeGate`, which replaces the reviewer's for those repos, so the check can be required on some repos only:

```json
"repoOverrides": [{ "repos": ["acme/payments"], "mergeGate": { "enabled": true, "blockOn": "blocker" } }]
```

Nothing here approves, merges or bypasses a human review: the status is one input to the branch protection you set. Pure parts are `packages/shared/src/models/slackReviewGate.ts`; the server side is `apps/server/src/slack/reviewerGate.ts`, `apps/server/src/git/forgeCommitStatus.ts` and, for Azure DevOps, `setAzureStatus` in `apps/server/src/git/azureDevopsReview.ts`.

## Code scanning

With `codeScanning` on (off by default; Posting and severity → **Code scanning: upload findings to GitHub**), each finished review uploads the PR's open findings to GitHub code scanning as SARIF 2.1.0, on `refs/pull/<n>/head` at the reviewed commit. They show as alerts on the PR's **Files changed** tab and under **Security → Code scanning**, long after the Slack thread scrolls away.

- **What goes up.** The last review's findings, less the dismissed ones and any a follow-up found fixed. Each upload replaces the PR's last one (same tool, same ref), so fixed and dismissed findings close as alerts, and a clean review closes them all. Rules are `locus/<category>`. Levels: blocker and major are `error`, minor is `warning`, nit is `note`, with a matching `security-severity`. A fingerprint from the path, the anchored code line and the body keeps an alert stable across re-reviews.
- **When it doesn't.** Dry runs, benchmark replays, reviews that didn't finish, and non-GitHub forges. Gitea, GitLab, Bitbucket and Azure DevOps have no SARIF upload.
- **Token.** Classic `security_events`, or fine-grained **Code scanning alerts: write**. Private repos need GitHub Advanced Security. A refusal is noted in the trace and shown by the [health check](#health-check) (`code-scanning`) until an upload goes through. The check also warns when no GitHub account is set up.

**Download.** `GET /api/slack/reviewers/:id/sarif?pr=<PR url>` returns the same SARIF for one PR (404 if the reviewer hasn't reviewed it). Without `pr`, it returns every PR reviewed in the last 30 days, for a SARIF viewer or a CI step (`github/codeql-action/upload-sarif` takes it as is).

## Azure DevOps

The reviewer works on Azure DevOps Repos with a personal access token account (Settings → Integrations). What differs from GitHub:

- **Links.** `https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<n>` and the legacy `https://<org>.visualstudio.com/<project>/_git/<repo>/pullrequest/<n>` are both recognised, and both name the same PR (`<org>/<project>/<repo>#<n>`, host `dev.azure.com`). In `repos` and `repoOverrides`, write `<org>/<project>/<repo>`. Auto-review lists active PRs, and a repo benchmark build lists every state.
- **Reading the PR.** Title, description, labels, head and target commits, threads and commits come from the pull request APIs. Azure has no diff endpoint: the changed files come from `diffs/commits` (target tip to head, from their merge base), and each file is read at both commits (`items`) and diffed by Locus, for the first 50 files; later files are listed without a diff. Repo guidelines, `.locus/review.yml` and other base-branch files are read with `items`.
- **Posting.** Each inline finding is its own active PR thread, anchored with `threadContext` (`filePath`, `rightFileStart` / `rightFileEnd`, or the left side for a removed line). The summary is one general thread, posted closed so it doesn't hold up a "resolve all comments" policy. A finding Azure refuses to anchor is added to the summary under its path and line; if the first one is refused, the whole review goes in the summary.
- **Merge gate.** A PR status that a branch policy's status check can require. See [Merge gate](#merge-gate).
- **Proposals.** Propose as REVIEW.md and rule suggestions push a branch and open a PR. See [Promote dismissals into REVIEW.md](in-slack.md#promote-dismissals-into-reviewmd).
- **Benchmark.** Cases can be built from history. See [Benchmark](trusting-findings.md#benchmark).

**Not supported on Azure DevOps:** a vote (`forgeMode` `verdict` posts its comments without approving or waiting for the author, since a vote needs the reviewer identity's id), resolving fixed findings' threads, 👍 / 👎 on inline comments, CI logs (the reviewer sees no build results), and later-bug benchmark findings (no branch commit listing). The calls are in `apps/server/src/git/azureDevopsReview.ts`.

## Presets

Reviews → Reviewers → **Presets** applies a set of settings in one go. Pick one and the card lists each setting it would change, with its value now and after, before **Apply**. Applying edits the card like any other change; settings the preset doesn't list are left alone. `applySlackReviewerPreset(reviewer, preset)` in `packages/shared/src/models/slackReviewerPresets.ts` is the same pure function, and `slackReviewerPresetDiff` lists the changes.

| Preset | Sets |
| --- | --- |
| `low-noise` | `minSeverity: major`, `minConfidence: medium`, adds `style` to `skipCategories`, `maxComments: 5`, `verifyFindings` on with `verifyScope: serious`. |
| `strict-security` | Appends a security checklist to the prompt (once; applying again doesn't repeat it), `minSeverity: minor`, `minConfidence: low`, removes `security` from `skipCategories`, `cloneRepo` on, `verifyFindings` on with `verifyScope: all`, `specialistPasses` on with the `security` pass added to the passes already chosen (only `security` when passes were off). |
| `budget` | `cloneRepo` off, `verifyScope: serious` with `verifyToolRounds: 0`, `maxCostUsd` $0.25 (or the current cap if lower), `maxDiffChars` at most 24,000, `maxOutputTokens` at most 1,536, `maxComments` at most 6, `unlimitedTokens`, `splitLargePrs`, `ciLogs`, `specialistPasses`, `crossRepoImpact` and `overlapCheck` off, `answerToolRounds: 0`. Never raises a limit already lower. |
| `thorough` | `cloneRepo` on, `maxToolRounds` at least 24, `verifyFindings` on with `verifyScope: uncertain` and `verifyToolRounds` at least 6, `maxDiffChars` at least 96,000, `maxOutputTokens` at least 4,096, `maxComments` at least 12, `splitLargePrs`, `specialistPasses`, `crossRepoImpact` and `overlapCheck` on. Never lowers a limit already higher. |

**New reviewers start on `low-noise`.** **Add reviewer** creates the reviewer with the `low-noise` values above, so its first week stays quiet; loosen them on the card once you trust it. Starting from another preset applies that one instead (to the plain defaults, not on top of `low-noise`). Reviewers already saved keep their settings: the defaults for a missing setting when a saved reviewer is read (`minSeverity: minor` and so on) haven't changed. Source: `newSlackReviewer` in `packages/shared/src/models/slackReviewerConfig.ts`.

## Preview on recent PRs

Before turning a reviewer on, see what it would have said on your own code. Reviews → Reviewers → Setup → **Preview on recent PRs** (shown first on a reviewer that hasn't reviewed anything yet):

1. **Pick repos.** The reviewer's exact `repos` (patterns with `*` left out) are offered and picked; type another `owner/repo` or repo URL. At most 3.
2. **How many.** The newest merged PRs across those repos (default 5, 1–10), as the forge lists them.
3. **Cost.** Before you start, the card shows an estimate: the average cost of this reviewer's recent reviews once it has 3 with a cost, otherwise the model's price over the diff limit (at most 40,000 characters), the prompt and the reply limit, doubled with a checkout and +25% when findings are double-checked, and never above the reviewer's `maxCostUsd`. It's rough. **Stop at $** (prefilled at about twice the estimate) stops starting reviews once the preview's spend reaches it. A preview won't start when the daily spend or token cap (Settings → Advanced → Budgets) is already reached, and stops when one is reached part-way.
4. **Run.** The card shows progress (PRs read, then reviews done) and **Cancel** stops it; a review already running finishes.

Each PR is reviewed as a pinned dry run on the reviewer's saved settings, exactly like a [benchmark](trusting-findings.md#benchmark) case: at the commit people first left inline comments on, or at the merged head when nobody did, with the same context and without the PR's comments or CI. Nothing is posted to Slack or the PR, and nothing goes to Recent reviews, stats or the Accuracy ledger; tokens go to the daily spend ledger under the reviewer. PRs that can't be read or diffed (or a forge without review history, see the benchmark's limits) are listed as left out.

The report lists each PR's findings and a line such as "Would have flagged 7 issues on 5 PRs; 3 match things people later commented on or fixed". A finding matches when it is within 5 lines of a human inline comment, a later fix or a later bug, as benchmark scoring counts them. Then **Turn it on** enables the reviewer (or takes you to the channel or model it still needs).

Only the latest preview is kept (`<dataDir>/slack-reviewers/benchmarks/<reviewer>/preview.json`); it doesn't appear in Benchmark. `GET /api/slack/reviewers/:id/preview` returns `{ preview, estimate }`; `POST` the same path with `{ repos, count?, maxUsd? }` starts one (409 while one runs or at the daily cap) and `POST …/preview/cancel` stops it. Source: `startPreview` in `apps/server/src/slack/reviewBenchmark.ts`, `summarizeSlackReviewPreview` and `estimateSlackReviewPreviewUsd` in `packages/shared/src/models/slackReviewPreview.ts`, and `SlackReviewerRecentPreview.tsx` in the desktop settings.

## Health check

Reviews → Reviewers → **Health** → **Run check** (`GET /api/slack/reviewers/:id/health`) runs cheap checks of a reviewer's setup, enabled or not, and lists each as `ok`, `warn` or `fail` with a fix for each problem. No model call; at most one Slack probe (`auth.test` and `conversations.info` for the user token and, when one is stored, the bot token) and one forge read per exact repo in `repos` (at most 10).

| Check | Fails or warns when |
| --- | --- |
| `state-save` | The last save of the reviewers' state failed and none has worked since (fail, with the error): reviewed commits, dismissals and queued reviews are kept only in memory until one does. Only shown while saves fail. |
| `slack-signed-in` | Slack isn't signed in (fail). The Slack checks stop there. |
| `channel` | No channel is picked, or the channel isn't on the Slack allowlist (fail). |
| `bot-token` | Posting as the bot with no bot token stored (fail). |
| `channel-member` | The posting identity isn't in the channel or can't see it (fail), or Slack couldn't be asked (warn). |
| `scope:<scope>` | The posting token lacks `chat:write` (fail); the user token lacks `reactions:write` with `reactions` on, `users:read` when `authorSlackIds`, `allowedRequesters` or `excludedUsers` is set, or the posting token lacks `files:write` with `visualCheck` on (warn). Scopes come from the `x-oauth-scopes` header of `auth.test`. |
| `socket-mode` | Socket Mode is off, or connected with no message events in the last 15 minutes (warn): the channel is then polled and thread tags aren't seen. |
| `forge-account` | No Git account (fail), or the first one has no token (warn). |
| `auto-review-repos` | `autoReview` is on with no exact repo to poll (fail). |
| `forge-repo:<owner/repo>` | The account can't list that repo's PRs (fail, with the forge's error). |
| `provider` | No provider can run reviews (fail), or the chosen one can't and reviews fall back to another (warn). |
| `cli-sandbox` | A CLI agent can't run sandboxed on this machine (fail). |
| `price` | `maxCostUsd` is set but the model has no known price, so the cap never triggers (warn). |
| `analyzers-cli`, `analyzers-clone` | [Trusted analyzers](what-it-checks.md#trusted-analyzers) are set, but the reviewer uses a CLI agent or has `cloneRepo` off, so they never run (warn). |
| `analyzer-semgrep`, `analyzer-ast-grep` | A configured analyzer isn't on the server's `PATH`, or the ast-grep rules folder doesn't exist (warn). Only shown when `analyzers` is set. |
| `forge-mode` | `forgeMode` is `verdict`, so the reviewer approves PRs (warn). |
| `merge-gate` | The [merge gate](#merge-gate) is on and the forge refused its last status, most often a token without status permission (warn, with the error); otherwise a note (`ok`) on requiring the check in branch protection. Only shown with a gate on. |
| `budgets` | No daily spend cap and no per-review cost cap (warn). |
| `paused` | The reviewer is [paused from Slack](in-slack.md#change-settings-from-slack) until a time still ahead (warn), with how to resume. Only shown while paused. |
| `hosted-elsewhere` | The reviewer was exported to another machine with `locus reviewers export` (warn), so this copy stays quiet even if it is turned on again; worded more strongly when it is. Import it back to move it. See [slack-reviewer-hosting.md](../slack-reviewer-hosting.md). |
| `production-context` | A note (`ok`, never a warning) when [production context](what-it-checks.md#production-context) is on but there is no Sentry or incident.io account to read. |
| `visual-check` | With [visual check](what-it-checks.md#visual-check) on: a warning when no Chrome or Chromium is found on this machine, or when the reviewer runs a CLI agent with inspect on (screenshots are posted but not inspected); otherwise what it screenshots. |
| `flag-context` | A note (`ok`, never a warning) when [feature flags](what-it-checks.md#feature-flags) read rollout from LaunchDarkly or Unleash but there is no account of that kind. |
| `accuracy-watch` | The [accuracy watch](trusting-findings.md#accuracy-watch) is on but the reviewer has no benchmark cases, so every run is skipped (warn). Only shown with the watch on. |
| `fix-loop` | [Fix until clean](in-slack.md#fix-until-clean) is on but `fixInThread` is off, so no loop starts (warn); or `requireProof` is on but `proveFindings` is off or the reviewer uses a CLI agent, so no finding has a test and the re-review decides alone (warn). Only shown with the loop on. |

The report is `{ reviewerId, at, status, checks: [{ id, status, title, detail, fix? }] }`, where `status` is the worst check's. The checks are `runSlackReviewerHealth` in `apps/server/src/slack/reviewerHealth.ts`.

## Configure

Choose **Run now** on an enabled reviewer card to check its Slack channel, watched threads, and any repositories configured for automatic review immediately. The first poll establishes where to start watching. Subsequent checks use the usual filters and queue eligible reviews under **Reviews → Activity**.

**Reviews → Reviewers** is where you configure and test Slack reviewers. Name, channel, model, prompt, and Try it are available when you expand a reviewer. Open a disclosure for presets, posting and severity, triggers and filters, execution and verification, review context, thread behaviour, token budget, the Slack preview, status messages, digest and nudges, health, or accuracy. **Add reviewer** creates a draft. Pick a channel and it starts watching. Each card has the channel picker, model (Slack default, or pin one), review prompt, how to post and what to do on the PR, repo filter, toggles, a **Token budget** section, a **Slack preview**: a mock thread showing the request, the "started" reply and the final reply exactly as this reviewer will post them (identity, templates, reactions, Slack formatting), with a chip per outcome it can produce; **Status messages** with a rendered preview under each and per-message Reset, and **Try it**: paste a PR URL and **Review now** runs the reviewer once on its saved settings. With **Dry run** on (the default) nothing is posted or recorded, even an already-reviewed commit is reviewed, and the findings (with any suggested fixes) are listed under the button. With it off, the reviewer can post to the PR according to its configured mode. In **Reviews → Activity**, **In progress** lists reviews and answers queued or running now (refreshing every few seconds while any are), **Watched Slack threads** lists the threads the reviewer still watches for re-review, dismissals and questions (a week after the last review, or until the PR merges or closes), and **Recent Slack reviews** lists the last 50 runs with outcome, tokens and cost. Every row with a Slack thread has **Open chat**, which opens that thread in the Slack pane. Every run that reached the model has **Trace**: the prompt, the model's reasoning (when the provider streams it; Anthropic API models don't), each tool call with its arguments and output, refused calls, retries, and the reply. A running review's trace refreshes every 2 seconds. Traces are stored one JSON file per run in `<dataDir>/slack-reviewers/traces` (newest 200 kept; 400 steps, 40,000 characters per text step and 6,000 per tool output at most) and served by `GET /api/slack/reviewers/traces/:id`. **Export Markdown** and **Export JSON** under an open trace save it as a file (`slack-review-acme-api-7-20261121-1000.md`): the Markdown has a header (PR, model, timing, step and tool counts) and every step fenced, tool arguments pretty-printed, so it can go in an issue or a chat as is; the JSON is the trace exactly as stored. A running review exports the steps so far. `GET /api/slack/reviewers/traces/:id/export?format=markdown|json` serves the same file as a download. Reviewer changes autosave.

You can also add `slackReviewers` to `~/.locus/config.json` or send it with `PUT /api/config`. Slack must be signed in (Settings → Integrations). The channel must be in the Slack allowlist when one is set. A forge account must be able to read the repo.

```json
{
  "slackReviewers": [
    {
      "id": "api-reviews",
      "name": "API reviews",
      "channelId": "C0123456789",
      "prompt": "This is a Go HTTP service. Focus on auth checks, SQL built from strings, missing context timeouts, and goroutine leaks. Ignore formatting.",
      "persona": "none",
      "authorPersonas": {},
      "providerId": "anthropic",
      "model": "claude-opus-5-5",
      "postAs": "bot",
      "forgeMode": "comment",
      "minSeverity": "minor",
      "minConfidence": "low",
      "skipCategories": [],
      "repos": ["acme/api", "acme/api-*"],
      "ignorePaths": ["**/testdata/**", "docs/**"],
      "skipLabels": ["no-review", "skip-review"],
      "baseBranches": [],
      "allowedRequesters": [],
      "excludedUsers": [],
      "pathPrompts": [
        {
          "glob": "migrations/**",
          "prompt": "Check every migration can run on a live table without a long lock, and has a down step."
        }
      ],
      "maxDiffChars": 48000,
      "maxFileChars": 8000,
      "contextLines": 2,
      "maxComments": 8,
      "maxOutputTokens": 2048,
      "unlimitedTokens": false,
      "skipDrafts": true,
      "rereviewOnNewCommits": true,
      "rereviewOnThreadReply": true,
      "reactions": false,
      "cloneRepo": true,
      "maxToolRounds": 12,
      "historyTools": true,
      "languageServers": false,
      "historyDepth": 200,
      "analyzers": {},
      "repoGuidelines": true,
      "incrementalRereview": true,
      "ciContext": true,
      "holdApprovalOnFailingCi": true,
      "linkedIssues": true,
      "productionContext": {
        "enabled": true,
        "sentry": true,
        "incidents": true,
        "lookbackDays": 14,
        "maxItems": 5,
        "sentryProjects": { "acme/api": ["api"] },
        "hotEvents": 100,
        "strictOnHot": false,
        "datadog": true,
        "datadogServices": { "acme/mono:services/billing/**": ["billing-api"] },
        "datadogEnv": "prod",
        "pagerduty": true,
        "pagerdutyServices": { "acme/api": ["PABC123"] }
      },
      "crossRepoImpact": { "enabled": true, "repos": ["acme/*"], "maxRepos": 8, "maxContracts": 15, "maxHits": 30 },
      "overlapCheck": { "enabled": true, "maxPrs": 20, "sameLines": true, "nearLines": 3, "contracts": true, "maxHits": 8 },
      "docsDrift": { "enabled": true, "paths": ["**/*.md", "docs/**"], "ignore": ["**/CHANGELOG*"], "severity": "minor", "maxNames": 10, "maxMentions": 20, "linkedRepos": false },
      "coverage": { "enabled": true, "artifact": "coverage", "path": "", "findings": false, "minLines": 5, "maxFindings": 3, "minPercent": 80 },
      "suggestions": true,
      "dismissInThread": true,
      "answerQuestions": false,
      "interactiveButtons": true,
      "fixInThread": true,
      "fixLoop": { "enabled": false, "maxRounds": 2, "requireProof": true, "waitMinutes": 240 },
      "answerToolRounds": 4,
      "mentionAuthor": true,
      "authorSlackIds": { "alice": "U0123ABCD" },
      "maxCostUsd": 0,
      "maxWatchedThreads": 25,
      "prDiscussion": true,
      "ciLogs": true,
      "resolveFixedThreads": true,
      "dismissOnPr": true,
      "learnFromDismissals": true,
      "learnFromFixes": true,
      "autoTune": "off",
      "shadows": [
        {
          "id": "haiku",
          "name": "Cheaper model",
          "override": { "providerId": "anthropic", "model": "claude-haiku" },
          "sampleRate": 0.5,
          "maxUsdPerDay": 1
        }
      ],
      "splitLargePrs": false,
      "postPartFindings": false,
      "partialReviews": false,
      "autoReview": false,
      "reviewOnPrComment": false,
      "reviewOnMention": true,
      "maxConcurrentReviews": 1,
      "verifyFindings": true,
      "verifyProviderId": "",
      "verifyModel": "",
      "verifyScope": "uncertain",
      "verifyToolRounds": 3,
      "repoOverrides": [
        {
          "repos": ["acme/api-legacy"],
          "prompt": "Legacy service: report bugs only, not style.",
          "minSeverity": "major",
          "ignorePaths": ["vendor-old/**"]
        }
      ],
      "linkedRepoPrompt": true,
      "repoConfig": true,
      "guidelineFiles": [
        "AGENTS.md",
        "CLAUDE.md",
        "REVIEW.md",
        ".github/copilot-instructions.md",
        "CONTRIBUTING.md",
        ".github/CONTRIBUTING.md"
      ],
      "guidelineBudgetChars": 12000,
      "modelRoutes": [],
      "requestModels": {},
      "specialistPasses": false,
      "specialistPassesList": ["security", "concurrency", "contracts", "tests"],
      "specialistWhen": { "minDiffLines": 200 },
      "triage": true,
      "triageDetail": false,
      "suggestReviewers": "names",
      "digest": { "enabled": false, "time": "09:00", "weekdaysOnly": true },
      "staleNudge": { "enabled": false, "afterHours": 48, "maxPerPr": 2 },
      "impactReport": { "enabled": false, "weekday": 5, "time": "16:00" },
      "slackCommands": "requesters",
      "status": {
        "started": ":eyes: On it: {pr} by {author}. `{model}`, {files}, ~{tokens} tokens."
      }
    }
  ]
}
```

A reviewer with an empty `channelId` is kept as a draft and never polled. Everything else has the defaults shown, apart from `providerId` / `model`, `prompt`, `pathPrompts`, `repoOverrides`, `productionContext.sentryProjects`, `datadogServices`, `pagerdutyServices` and `datadogEnv` (empty by default).

| Field | Meaning |
| --- | --- |
| `prompt` | Your review instructions, appended to the fixed contract. Use it for house rules, stack-specific risks, and what to ignore. Name a skill as `/name` to send it with every review (see [Skills](tuning.md#skills)). |
| `persona`, `authorPersonas` | The voice reviews are written in (default `none`), and one per PR author as `{ "<git login>": "<persona>" }`. Wording only. See [Personas](tuning.md#personas). |
| `providerId`, `model` | Empty means the Slack account's default provider/model, then the first enabled API provider with a key. A CLI agent runs only when it is the reviewer's provider or the Slack default, never as that last fallback. A CLI agent with no model runs on its own default. Cursor Cloud can't run reviews. |
| `postAs` | `bot` (Locus app, needs bot `chat:write`) or `user` (posts as you). |
| `includeLocusVersion` | Adds a footer such as `Locus v0.50.0` to Slack messages from this reviewer. Off by default. In the reviewer’s **Posting and severity** section, turn on **Include Locus version in Slack messages**. |
| `forgeMode` | `comment`: always a COMMENT review. `verdict`: APPROVE when there is no blocker or major finding, REQUEST_CHANGES when there is. `none`: Slack only. |
| `minSeverity` | `blocker`, `major`, `minor` or `nit`. Findings below this level are dropped before posting. |
| `minConfidence` | `low` (keep all), `medium` or `high`. Findings the model is less sure of are dropped before posting; a blocker never is. Settings → Posting and severity → **Model confidence**. See [What a finding carries](trusting-findings.md#what-a-finding-carries). |
| `skipCategories` | Finding categories never posted, from `bug`, `security`, `performance`, `tests`, `design` and `style` (e.g. `["style"]`). A blocker is posted whatever its category. Settings → Posting and severity → **Leave out**. Default `[]`. |
| `repos` | `owner/repo` patterns with `*`. Links to other repos are ignored silently. |
| `skipLabels` | PR labels (any case) that opt a PR out with a skipped reply. `[skip review]` / `[no review]` in the title always does. Default `["no-review", "skip-review"]`; `[]` turns labels off. See [Opting out and scoping](when-it-reviews.md#opting-out-and-scoping). |
| `baseBranches` | Base-branch globs (`main`, `release/*`). PRs into other branches are ignored silently. Empty = any. |
| `allowedRequesters` | Slack member IDs who may post a link, ask for a re-review or retry, or ask a question. Others are ignored silently; dismissals stay open. Empty = anyone. |
| `excludedUsers` | Slack member IDs whose posts, @-mentions and thread requests are never reviewed, even if they are in `allowedRequesters`. With `autoReview`, PRs by authors mapped to them in `authorSlackIds` are skipped too. Empty = none. |
| `pathPrompts` | `[{ "glob", "prompt", "minSeverity"?, "verify"?, "providerId"?, "model"? }]`, at most 20, 2,000 characters each. The prompt is sent in the user message when the PR changes a matching file; the other fields set a floor for findings on matching files, force the double-check, or pick a model. See [Instructions per path](tuning.md#instructions-per-path). |
| `repoOverrides` | `[{ "repos", … }]`, at most 20: settings for the repos matching `repos`, first match wins. See [Settings per repo](tuning.md#settings-per-repo). |
| `autoTune` | `off` (default), `suggest` or `apply`: whether Accuracy hints are applied automatically (at most one a week, never `bug` / `security`, revertible). See [Applying hints and auto-tune](trusting-findings.md#applying-hints-and-auto-tune). |
| `shadows` | Up to 2 `{ "id", "name", "override", "sampleRate", "maxUsdPerDay" }`: alternative settings that re-review live-reviewed PRs as dry runs. `override` takes the same keys as a benchmark run's override; `sampleRate` 0–1 (default 1), `maxUsdPerDay` 0.05–100 (default 1). Default `[]`. See [Shadow mode](trusting-findings.md#shadow-mode). |
| `linkedRepoPrompt` | Send the matching linked repo's review prompt (Settings → Repos) with each review. Default true. |
| `repoConfig` | Read `.locus/review.yml` from the base branch. It can only narrow the review. Default true. See [.locus/review.yml](tuning.md#locusreviewyml). |
| `guidelineFiles` | Repo-root guideline files, in the order they are read (up to 3 are sent). Default the six listed above. |
| `guidelineBudgetChars` | Characters of guideline files per review, root and nested. 2,000–60,000, default 12,000. |
| `modelRoutes` | `[{ "name"?, "when": { "maxDiffLines"?, "minDiffLines"?, "paths"? }, "providerId"?, "model" }]`, at most 20. See [Model routes](tuning.md#model-routes). |
| `requestModels` | `{ "alias": { "providerId"?, "model" } }`: models `with <alias>` in a request may pick. Default `{}`. See [Options in the request](when-it-reviews.md#options-in-the-request). |
| `specialistPasses` | Extra focused review passes besides the main one on PRs `specialistWhen` picks, merged with it. Default false. See [Specialist passes](what-it-checks.md#specialist-passes). |
| `specialistPassesList` | Which passes run: `security`, `concurrency`, `contracts`, `tests`, `iac`, `privacy`, `performance`. Default the first four; `[]` runs none. |
| `specialistWhen` | `{ "minDiffLines"?, "maxDiffLines"?, "paths"?, "relevantOnly"?, "passPaths"? }`: when specialist passes run. Every condition set must hold; `{}` is every PR. `relevantOnly` (default true) leaves out a pass whose relevance globs (by default only `iac` has some) match no changed file; `passPaths` replaces a pass's globs. Default `{ "minDiffLines": 200 }`. |
| `triage` | Ask for the change's risk, a walkthrough and a test plan; show the risk in the final reply and all three on the PR. Default true. See [Risk, walkthrough and test plan](what-it-checks.md#risk-walkthrough-and-test-plan). |
| `triageDetail` | With `triage`, post the walkthrough and test plan as a second reply after the final one. Default false. |
| `suggestReviewers` | `off`, `names` (default) or `mention`: up to 3 suggested human reviewers in the final reply, from CODEOWNERS and recent authors. See [Suggested reviewers](what-it-checks.md#suggested-reviewers). |
| `unlimitedTokens` | No token limits. The whole diff is sent with no per-file or total cap, the reply cap goes to the 32,000 maximum, and the call streams with a 10-minute timeout. Context trimming and the ignore list still apply. A PR larger than the model's context window fails instead of being reviewed in part, and daily budget caps still apply. Reviews → Reviewers → Token budget → **No token limits**. |
| `rereviewOnThreadReply` | Watch review threads for a "re-review" / "review again" / "PTAL" reply and review again in that thread with the earlier findings. See [Re-review after feedback](when-it-reviews.md#re-review-after-feedback). |
| `cloneRepo` | Shallow-clone the PR head and check the change against the code around it before answering. See [Checking beyond the diff](what-it-checks.md#checking-beyond-the-diff). |
| `maxToolRounds` | Lookup rounds (1–40) an API model may take in the clone before it must answer. CLI agents explore on their own and ignore it. |
| `historyTools`, `historyDepth` | Give an API model `git_log` and `git_blame`, fetching up to `historyDepth` commits (10–1,000, default 200) on first use. Default on. See [History](what-it-checks.md#history). |
| `languageServers` | Answer `find_definition` / `find_references` with a language server where one runs (TypeScript/JavaScript bundled; `pylsp`, `gopls`, `rust-analyzer` when installed), and add the `diagnostics` tool. Sandboxed; skipped without a sandbox. Default off. See [Language servers](what-it-checks.md#language-servers). |
| `analyzers` | `{ "semgrep"?: { "configs": [absolute path or registry id, …] }, "astGrep"?: { "rulesDir": absolute path } }`. Semgrep / ast-grep with your rules over the changed files, sandboxed. Default `{}` (off). Not settable from `.locus/review.yml`. See [Trusted analyzers](what-it-checks.md#trusted-analyzers). |
| `repoGuidelines`, `ciContext`, `ciLogs`, `prDiscussion`, `holdApprovalOnFailingCi`, `linkedIssues`, `suggestions` | See [Review context](what-it-checks.md#review-context). |
| `ciFailures` | `{ "enabled", "maxJobs", "maxLogChars", "flaky" }`: explain why CI failed from the failing checks' job logs, with flaky / pre-existing failures marked and a 🔴 CI line per check in the reply. `enabled` default false (needs `ciContext`); `maxJobs` 1–5 (default 2); `maxLogChars` 800–12,000 per check (default 4,000); `flaky` default true. `true` turns it on with the defaults. Replaces `ciLogs` when on. See [Why CI failed](what-it-checks.md#why-ci-failed). |
| `productionContext` | `{ "enabled", "sentry", "incidents", "lookbackDays", "maxItems", "sentryProjects", "hotEvents", "strictOnHot" }`: Sentry issues and incident.io incidents for the changed files. Default on, both sources, 14 days (1–90), 5 items (1–10), no project map, hot at 100 events (1–1,000,000), `strictOnHot` false. `false` turns it off. See [Production context](what-it-checks.md#production-context). |
| `flagContext` | `{ "enabled", "provider", "environment", "project", "helpers", "warnUnflagged" }`: flag checks in the diff and their rollout. Default on, `provider` `none` (`launchdarkly`, `unleash`), `environment` `production`, `project` `default`, no extra helpers (at most 20), `warnUnflagged` true. `false` turns it off. See [Feature flags](what-it-checks.md#feature-flags). |
| `productionContext` | `{ "enabled", "sentry", "incidents", "lookbackDays", "maxItems", "sentryProjects", "hotEvents", "strictOnHot", "datadog", "datadogServices", "datadogEnv", "datadogQueries", "pagerduty", "pagerdutyServices" }`: Sentry issues and incident.io incidents for the changed files, Datadog and PagerDuty for their services. Default on, every source, 14 days (1–90), 5 items (1–10), no project or service maps (Datadog and PagerDuty do nothing without one), hot at 100 events (1–1,000,000), `strictOnHot` false. `false` turns it off. See [Production context](what-it-checks.md#production-context). |
| `productionContext.datadogServices`, `.pagerdutyServices` | `{ "owner/repo[:path/glob]": ["service"] }`: the Datadog service names, or PagerDuty service ids, the changed files map to. Default empty. See [Datadog and PagerDuty](what-it-checks.md#datadog-and-pagerduty). |
| `productionContext.datadogEnv`, `.datadogQueries` | Datadog `env` tag (default empty: every env) and `{ "hits", "errors", "p95" }` metric queries with `$filter` (default: `trace.http.request` hits, errors and p95). |
| `crossRepoImpact` | `{ "enabled", "repos", "maxRepos", "maxContracts", "maxHits" }`: search the other linked repos for uses of exports, routes, events, schema fields and env keys the PR changes. `enabled` default false; `repos`: `owner/repo` patterns with `*`, empty = every linked repo but the PR's; `maxRepos` 1–20 (default 8); `maxContracts` 1–40 (default 15); `maxHits` 1–100 (default 30). `true` turns it on with the defaults. See [Cross-repo impact](what-it-checks.md#cross-repo-impact). |
| `overlapCheck` | `{ "enabled", "maxPrs", "sameLines", "nearLines", "contracts", "maxHits" }`: compare the PR with the repo's other open PRs into the same branch and flag same-line edits and names one removes or renames while the other uses them. `enabled` default false; `maxPrs` 1–50 (default 20); `sameLines` and `contracts` default true; `nearLines` 0–20 (default 3); `maxHits` 1–20 (default 8). `true` turns it on with the defaults. Allowed in `repoOverrides`. See [Open-PR overlap](what-it-checks.md#open-pr-overlap). |
| `dependencyLicenses` | `{ "enabled", "deny", "allow", "severity", "unknown", "maxLookups" }`: check the licence of each added or upgraded package (needs `dependencyCheck`). `enabled` default false; `deny`: SPDX ids or globs, default `["AGPL-*", "GPL-*", "SSPL-*", "BUSL-*", "CC-BY-NC-*"]`; `allow`: when non-empty, anything it does not match is flagged (default empty); `severity` of a licence not accepted (default `major`); `unknown`: severity of a licence that can't be read, or `off` (default `minor`); `maxLookups` registry reads per review 1–100 (default 30). `true` turns it on with the defaults. See [Licences](what-it-checks.md#licences). |
| `docsDrift` | `{ "enabled", "paths", "ignore", "severity", "maxNames", "maxMentions", "linkedRepos" }`: report doc lines that still mention an export, CLI flag, config key, env var, route or event the PR removes or renames. `enabled` default false; `paths`: doc globs (default `**/*.md`, `**/*.mdx`, `docs/**`, `**/*.rst`, `**/README*`; empty = the defaults); `ignore`: globs left out (default changelogs, `node_modules`, `vendor`); `severity` default `minor`; `maxNames` 1–40 (default 10); `maxMentions` 1–100 (default 20); `linkedRepos` default false. `true` turns it on with the defaults. Needs `cloneRepo` for the repo's own docs. See [Docs drift](what-it-checks.md#docs-drift). |
| `coverage` | `{ "enabled", "artifact", "path", "findings", "minLines", "maxFindings", "minPercent" }`: which changed lines the CI coverage report says no test runs. `enabled` default false; `artifact` default `coverage` (GitHub Actions artifact name, or GitLab job name; empty skips artifacts); `path`: a report file or folder in the repo, default empty; `findings` default false; `minLines` 1–200 (default 5); `maxFindings` 1–10 (default 3); `minPercent` 0–100 (default 0, no target). `true` turns it on with the defaults. See [Coverage of changed lines](what-it-checks.md#coverage-of-changed-lines). |
| `resolveFixedThreads` | Resolve the PR threads of findings a follow-up finds fixed. See [Re-review after feedback](when-it-reviews.md#re-review-after-feedback). |
| `dismissOnPr`, `learnFromDismissals`, `learnFromFixes` | See [In the thread](in-slack.md#in-the-thread). |
| `splitLargePrs` | Review a PR over budget in up to 12 parts, posting each part as it finishes. See [Token budget](tuning.md#token-budget). |
| `partialReviews` | With `splitLargePrs`, post what the other parts found when one part fails, as a partial review that names the missed files (never an approval); a retry or the next review covers them. Default false. See [Token budget](tuning.md#token-budget). |
| `postPartFindings` | With `splitLargePrs`, list each part's comments in its Slack line as it finishes, not only in the final reply. Default false. See [Token budget](tuning.md#token-budget). |
| `autoReview` | Every 5 minutes, review PRs opened or marked ready in the repos in `repos`, posting each to the channel first. Needs a non-empty `repos`. See [Reviews without a Slack post](when-it-reviews.md#reviews-without-a-slack-post). |
| `reviewOnPrComment` | An `@locus review` comment on the PR asks for a review. See [Review on request from the PR](when-it-reviews.md#review-on-request-from-the-pr). |
| `reviewOnMention` | Tagging the reviewer with a review request or a PR link in a thread of its channel that it isn't watching reviews the PR there; a question there is answered (with `answerQuestions`), and any other tag, in a thread or a top-level post, gets a short reply saying what it can do. Thread replies need Socket Mode message events. Every tag is logged under **Mentions**. See [Review when tagged in a thread](when-it-reviews.md#review-when-tagged-in-a-thread). |
| `maxConcurrentReviews` | Reviews this reviewer runs at once, 1–4. Never two of the same PR. See [Token budget](tuning.md#token-budget). |
| `verifyFindings` | Double-check findings against the code around them before posting, and drop or downgrade the ones it doesn't back up. See [Double-checking serious findings](trusting-findings.md#double-checking-serious-findings). |
| `verifyScope` | Which findings that check looks at: `serious` (blocker and major), `uncertain` (also `low`-confidence minor findings; the default) or `all` (every finding but nits). |
| `verifyToolRounds` | Lookup rounds (0–10, default 3) the check may take in the clone with an API model. `0`: the code around each line only. |
| `verifyProviderId`, `verifyModel` | Model for that check (a second opinion). Empty uses the review's own provider and model. |
| `incrementalRereview` | Follow-up reviews send only the commits since the last review. See [Re-review after feedback](when-it-reviews.md#re-review-after-feedback). |
| `releaseNotes` | The model also writes one user-facing changelog line (or `none`), shown under the risk line in Slack and in the PR review. Default false. Overridable per repo. See [Release notes](what-it-checks.md#release-notes). |
| `stackedPrs` | When the PR's base branch is another open PR's head: say so, review only this layer, carry dismissals from the PRs below, and skip an unchanged layer after its base is retargeted. Default true. Overridable per repo. See [Stacked PRs](when-it-reviews.md#stacked-prs). |
| `answerToolRounds` | Lookup rounds (0–10, default 4) a thread answer may take in a fresh clone with an API model and `cloneRepo`. `0`: one tool-less completion. See [In the thread](in-slack.md#in-the-thread). |
| `dismissInThread`, `answerQuestions`, `mentionAuthor`, `authorSlackIds` | See [In the thread](in-slack.md#in-the-thread). `authorSlackIds` maps a Git login (any case) to a Slack member ID (`U…` or `W…`). |
| `interactiveButtons` | Buttons on the final reply (👍 / 👎, Dismiss, Fix, Explain per finding; Re-review, Full re-review, Stop watching). Bot posts only. Default true. Settings → In the thread → **Buttons on the final reply**. See [Buttons](in-slack.md#buttons). |
| `fixInThread` | "fix #2" / "fix all" in the thread, the Fix button, and `@locus fix #2` on the PR (with `reviewOnPrComment`) start a Locus agent on the PR head branch for a linked repo. Default true. Settings → In the thread → **Fix findings from the thread**. See [In the thread](in-slack.md#in-the-thread). |
| `visualCheck` | `{ "enabled", "uiPaths", "previewUrl", "baseUrl", "routes", "maxRoutes", "widths", "inspect" }`: screenshot the routes a UI change touches on its preview deployment (and `baseUrl`), post them in the thread and let the model look for layout breaks. Off by default. `uiPaths` globs (default `**/*.{tsx,jsx,vue,svelte,css,scss,html}`); `previewUrl` `deployments` (default) or a template with `{number}`, `{branch}`, `{branchSlug}`, `{sha}`, `{shortSha}`; `baseUrl` an http(s) URL or empty; `routes` glob → route paths; `maxRoutes` 1–8 (default 3); `widths` up to 3 of 320–2560 (default `[1280, 390]`); `inspect` (default true); `accessibility` (below). `true` turns it on with the defaults. Can be set per repo. See [Visual check](what-it-checks.md#visual-check). |
| `visualCheck.accessibility` | `{ "enabled", "minImpact", "rules": { "disable" }, "maxFindings" }`: run axe-core on each page the visual check loads and report the violations this PR adds. Off by default. `minImpact` `minor`, `moderate`, `serious` (default) or `critical`; `rules.disable` axe rule ids to skip; `maxFindings` 1–20 (default 5). `true` turns it on with the defaults. See [Accessibility scan](what-it-checks.md#accessibility-scan). |
| `fixLoop` | `{ "enabled", "maxRounds", "requireProof", "waitMinutes" }`: after a fix starts, re-review the agent's push, check each picked finding and send what is still open back. `maxRounds` 1–5 (default 2, the first fix included), `requireProof` (default true: a proved finding must pass its failing test), `waitMinutes` 15–2,880 (default 240). Off by default; needs `fixInThread`. Settings → In the thread → **Fix until clean**. See [Fix until clean](in-slack.md#fix-until-clean). |
| `outcomeWatch` | `{ "enabled", "days", "commits", "sentry", "postInThread", "addToBenchmark" }`: after a reviewed PR merges, watch it for reverts, bug fixes of its lines and new Sentry issues in its files, say in the thread whether the review caught each, count them in Accuracy and add misses to the `Escaped bugs` benchmark set. `days` 1–60 (default 14); the rest default true. Off by default. Settings → In the thread → **Watch what happens after merge**. See [Outcome watch](trusting-findings.md#outcome-watch). |
| `mergeGate` | `{ "enabled", "context", "blockOn", "pendingWhileReviewing", "failOnError" }`: a commit status on the PR head for branch protection. `context` 1–80 characters (default `locus/review`); `blockOn` `blocker`, `major` (default) or `minor`; `pendingWhileReviewing` default true; `failOnError` default false. Off by default; `true` turns it on with the defaults. A `repoOverrides` row can carry its own. Settings → Posting and severity → **Merge gate**. See [Merge gate](#merge-gate). |
| `ruleSuggestions` | `{ "enabled", "minOccurrences", "windowDays", "kinds", "postInChannel" }`: draft a rule (REVIEW.md bullet, Semgrep file or ESLint snippet) when the same confirmed finding recurs on different PRs of a repo. Off by default; `minOccurrences` 2–20 PRs (default 3), `windowDays` 7–180 (default 60), `kinds` any of `review-md`, `semgrep`, `eslint` in order of preference (default all three), `postInChannel` default true. `true` turns it on with the defaults. Settings → Accuracy → **Rule suggestions**. See [Rule suggestions](trusting-findings.md#rule-suggestions). |
| `digest` | `{ "enabled", "time", "weekdaysOnly", "spotChecks" }`: a daily list of open PRs in the channel at `time` (`"HH:MM"`, this computer's time zone; default `09:00`), weekdays only by default. `spotChecks` (0–5, default 2) random unrated findings to ask about; see [Spot checks](trusting-findings.md#spot-checks). Off by default. See [Digest and nudges](in-slack.md#digest-and-nudges). |
| `codeScanning` | Upload each finished review's open findings to GitHub code scanning as SARIF. Default false. See [Code scanning](#code-scanning). |
| `hiddenTips` | Suggestion ids hidden from Settings → Accuracy and the digest (at most 20). See [Suggestions](trusting-findings.md#suggestions). |
| `staleNudge` | `{ "enabled", "afterHours", "maxPerPr" }`: one reply in a review thread idle for `afterHours` (4–720, default 48), at most `maxPerPr` per PR (1–10, default 2). Off by default. See [Digest and nudges](in-slack.md#digest-and-nudges). |
| `impactReport` | `{ "enabled", "weekday", "time", "trends" }`: a weekly post of what the reviewer did in the last 7 days, due from `weekday` (0–6, 0 is Sunday, default 5) at `time` (`"HH:MM"` local, default `16:00`). Off for saved reviewers, on for new ones. `trends` adds the busiest finding categories against last week and where they cluster; off for saved reviewers, on for new ones. See [Digest and nudges](in-slack.md#digest-and-nudges). |
| `slackCommands` | Who may change settings by tagging the reviewer: `requesters` (people `allowedRequesters` and `excludedUsers` let ask), `everyone` or `off`. Off for saved reviewers, `requesters` for new ones. See [Change settings from Slack](in-slack.md#change-settings-from-slack). |
| `pausedUntil` | ISO time. Until then no new review starts from a channel post, an unwatched-thread tag or `autoReview`. Set by `@Locus pause`, cleared by `@Locus resume` or **Resume** on the card. Absent = not paused. |
| `maxCostUsd` | Estimated USD at which a review stops reading the checkout and answers. `0` is no cap. Up to 100. |
| `maxWatchedThreads` | Review threads watched per reviewer, newest first. 5–200. |
| `reactions` | React on the original post as the review moves on. Uses the Slack user token (`reactions:write`). Which emoji is set by `reactionMap`; see [Reaction legend](in-slack.md#reaction-legend). |
| `reactionMap` | `working`, `pickup`, `commented[]`, `changesRequested[]`, `approved`, `clean`, `failed`, `addressed[]`, `stop[]`, `rereviewOnAddressed`. Defaults to the classic set. |
| `status.*` | Message templates for `started`, `commented`, `approved`, `changesRequested`, `clean`, `failed`, `skipped`, `queued`, `dismissed` and `partDone`. Placeholders: `{pr}` (a Slack link), `{url}`, `{title}`, `{author}`, `{sha}`, `{model}`, `{provider}`, `{files}`, `{tokens}`, `{checkout}` (on the started line: ", with the repo checked out to check callers and tests" or empty), `{options}` (on the started line: " Options: include nits, with opus." or empty, see [Options in the request](when-it-reviews.md#options-in-the-request)), `{config}` (on the started line: " _(repo override acme/web · path rule migrations/**)_" or empty, see [Settings per repo](tuning.md#settings-per-repo)), `{comments}`, `{summary}`, `{progress}` (on a follow-up review, "Resolved 2 of 3 earlier findings. ", otherwise empty), `{risk}` (with a leading line break: "🔴 *Risk: high*: …", or empty with `triage` off or no risk given), `{reviewers}` (with a leading line break: "👥 Suggested reviewers: …", or empty), `{overlaps}` (with a leading line break: "⚠️ Overlaps with open PRs: …", or empty; see [Open-PR overlap](what-it-checks.md#open-pr-overlap)), `{walkthrough}` and `{testPlan}` (each with a leading line break and a heading, or empty; not in the default templates, see [Risk, walkthrough and test plan](what-it-checks.md#risk-walkthrough-and-test-plan)), `{findings}` (the numbered list, with a leading line break, or empty), `{usage}` (ends with the provider's current usage, see [Token budget](tuning.md#token-budget)), `{providerUsage}` (that usage alone, or empty), `{reason}`, `{ahead}` (on `queued`: "2 reviews") `{dismissed}` (on `dismissed`: "#2 (`src/a.ts:12`)") `{part}` (on `partDone`: "2 of 5") and, on `partDone`, `{findings}` (that part's comments as a bulleted list with `postPartFindings` on, otherwise empty). |

The verdict is derived from the findings that survive `minSeverity`, `skipCategories`, `minConfidence` and `maxComments`, not taken from the model. So "request changes" over nits never happens. A finding on a line the diff does not show goes in the review body instead of inline. If the forge rejects an inline anchor, every finding is folded into the body and the post is retried.
