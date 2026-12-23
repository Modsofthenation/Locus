# Adaptive reviews and Slack summaries

In Settings → Reviews → Reviewers, the verification settings include three independent switches. All start off. Try one repository first and check the review trace and spend before widening coverage.

## Adapt reviews to risk

`adaptiveReview` scores the full PR before the main review call, even on incremental reviews. The trace, Slack result and desktop run show the score and contributing signals. In Slack it is a line under the summary (`🔴 High risk 50/100 · database +20, …`), in the `{risk}` placeholder; a custom template without `{risk}` starts with it. The score is a heuristic. A test file change says nothing about the quality of its tests.

Signal | Points
---|---:
Access control path | 25
Migration or SQL path | 20
Changed contract or API path | 20
Same-file post-merge history | 15
Consumer matches in linked repositories | 15
Source file without patch | 15
Source changes without test changes | 10
Over 20 files or 400 changed lines | 10

Scores stop at 100. Below 15 the reviewer skips optional specialists unless production strictness applies. At 15–34 it uses the configured passes. At 35 and above it requests all-finding verification and enables relevant specialist passes without the usual minimum size. The existing split-review, relevance, budget and provider constraints still apply. This can increase spend. At 65 and above it also withholds automatic forge approval and requests human sign-off. Configure branch protection if human approval must be enforced.

The reviewer considers mixed-version deployments, locks, configuration, feature flags, jobs, observability, ordering and rollback. The Accuracy table groups subsequent finding outcomes by repository and model, specialist, model-free check and applicable operator path. A finding can count in multiple groups. Path matches show association only.

- Enable outcome watch to include up to five prior post-merge events on the same repository and changed paths. The evidence includes the original PR or Sentry link. A later fix or incident can be unrelated. Pinned replays exclude this history.
- Enable cross-repo impact for linked repositories whose names and paths may be shared with this reviewer and its Slack channel. The existing contract search supplies consumer locations. The reviewer saves up to 160 hashed identifiers from changed lines and contracts per reviewed PR. Up to five locations show possible dependencies with links to up to two previously reviewed PRs per match. The index covers retained reviews and can miss consumers or match unrelated changes. Check linked PRs for current status.
- Enable Prove findings separately to generate and run regression tests in the existing isolated environment. Adaptive review never grants execution permissions.

## Keep a live summary in the Slack thread

`livingSummary` posts a separate summary on the first review and updates it on subsequent completed reviews in that thread. Findings remain on their original messages so reactions and stale button checks retain their meaning. The summary shows the reviewed SHA, completion, risk, findings, repeat matches, resolved counts and available CI, coverage and consumer evidence. CI is a snapshot at review time. A completed run can still omit ignored or truncated content. Check the diff plan.

With bot posting, interactive buttons and questions enabled, **QA plan** and **Deployment** queue read-only assessments. They share the existing requester permissions and question limit. In a watched thread, mention the reviewer with any of these requests.

- How should I test this? Explain this to QA.
- Draft a regression test for finding #2.
- What could break? Find similar bugs.
- What changed since yesterday? This uses up to 20 dated PR commits from the last 24 hours.
- Review as a DBA.
- Is this safe to deploy?
- Challenge finding #2. This uses the configured verification provider when available.

Answers are advisory. They never approve a PR, change the verdict, execute a deployment or run the drafted test.

## Use validated shadow models per repository

`shadowRouting` can select a cheaper model for a live review on the same configured provider. Configure a shadow that changes only the model. A candidate needs 10 distinct paired PRs in the same repository in 30 days under matching tracked settings, at least 10 human comments, no loss in comment recall or fixed findings, no increase in false-positive dismissals and at least 10% lower total estimated spend. Both sides must have prices. The first qualifying configured shadow wins. Requests with options, explicit routes or repo overrides, pinned runs and dry runs retain their normal model selection. The trace records a selected route. Turning this off restores normal selection without rewriting provider settings.

## Business rules

Enable repo configuration and put global or scoped rules in the base branch's `.locus/review.yml`.

```yaml
businessRules:
  - Every price change must have an audit record
  - glob: "src/stores/**"
    prompt: Archived stores cannot receive orders
```

These are fenced repository instructions. The reviewer checks behavior and tests against them. They cannot authorize tools or change policy.

## Monitoring

The digest and weekly impact report warn about unavailable post-merge reads. Failed reads retry after 15 minutes and back off up to six hours within the watch window. The weekly report compares ledger outcomes and separately labels the sample of retained runs used for completion, time and known cost. Missing prices are excluded.

Accuracy watch now tracks review settings including filters, verification and specialist configuration. Scores compare completed cases with matching IDs, URLs, base and head commits, expectations and line tolerance. The first run after this update establishes a baseline. The case count is shown alongside the scores.
