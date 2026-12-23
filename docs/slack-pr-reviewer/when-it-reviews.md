# Slack PR reviewer: When it reviews

Part of the [Slack PR reviewer reference](../slack-pr-reviewer.md). On this page: [Reviews without a Slack post](#reviews-without-a-slack-post) · [Review before the PR](#review-before-the-pr) · [Review on request from the PR](#review-on-request-from-the-pr) · [Review when tagged in a thread](#review-when-tagged-in-a-thread) · [Options in the request](#options-in-the-request) · [Re-review after feedback](#re-review-after-feedback) · [Opting out and scoping](#opting-out-and-scoping) · [Polling intervals](#polling-intervals) · [Stacked PRs](#stacked-prs) · [Forge webhooks](#forge-webhooks).

## Reviews without a Slack post

With `autoReview` on (off by default, Reviews → Reviewers → **Review new PRs nobody posted**), a reviewer doesn't wait for someone to post a link. Every 5 minutes it lists the open PRs of the repos in `repos` (`ForgeClient.listPulls`, one call per repo) and reviews each PR that was opened, or marked ready for review, since it started watching:

```
Locus   🔎 New PR acme/api#12 by alice: Add token refresh
  └ Locus  👀 Looking at acme/api#12 now. …
  └ Locus  📝 Left 2 comments on acme/api#12. …
```

- **It needs `repos`.** Only explicit entries are polled. An exact `owner/repo` is polled as written. A `*` in the repo name (`acme/api-*`) is matched against the repos the Git account can list (listed at most once an hour); on a forge that can't list them, only exact entries are polled. A `*` in the owner (`*/api`) is never polled. At most 20 repos per reviewer. With an empty `repos`, nothing is polled.
- **The account.** Repos are listed with the first signed-in Git account (Settings → Integrations), the same one a PR link resolves to when only one forge is set up.
- **No backlog.** The first poll of a repo only remembers which PRs are open, like the Slack cursor. Turning it on, adding a repo or changing the channel never reviews what was already there.
- **New or ready.** A PR qualifies when it first shows up open, or when it was a draft and is now ready. With `skipDrafts` off, a new draft qualifies too.
- **A normal review.** The reviewer posts the PR to its channel as its `postAs` identity, then reviews it in that post's thread, so re-review, dismissals, questions, votes and reactions work the same as for a posted link. The channel scan knows its own posts and never takes them for a request.
- **Once per head SHA.** A PR someone also posted by hand isn't reviewed twice: if it is already queued, or was already reviewed at that head, the poll leaves it alone. A manual post after an auto review gets the usual "already reviewed" reply.

## Forge webhooks

Polling finds a new PR within `autoReview`'s interval. A forge webhook makes that immediate, and polls less.

1. Settings → Advanced → **Reviewer webhook secret**: set a long random value. It is kept in the encrypted vault like every secret. Until it is set, the endpoint answers 503.
2. On the forge, add a webhook to `https://<your Locus host>/api/hooks/slack-reviewers` with that secret. `/api/hooks/*` needs no operator token, and the Tailscale funnel exposes only `/api/hooks`, so this is the one reviewer URL a forge can reach.
   - **GitHub, Gitea, Forgejo**: content type `application/json`; events **Pull requests**, **Issue comments** and **Pull request review comments**.
   - **GitLab**: **Merge request events** and **Comments**; the secret goes in **Secret token**.
   - **Bitbucket Cloud**: **Pull request** created, updated and comment created.
3. A ping (GitHub `ping`, Gitea's test delivery) answers `{ ok: true, ping: true }`.

**Signatures.** A delivery is accepted when it carries `X-Hub-Signature-256` or `X-Hub-Signature` (`sha256=<hex>` HMAC of the body), bare hex in `X-Gitea-Signature` / `X-Forgejo-Signature`, `X-Gitlab-Token` equal to the secret, or (for forges that can't sign) `?secret=` in the URL. Anything else answers 401. Bodies over 2 MB answer 413.

**What it does.** A relevant delivery (a PR opened, reopened, marked ready, pushed to, or commented on) wakes every turned-on reviewer whose `autoReview` repos include that repo, exact or by glob, case ignored. They read the repo at once instead of at the next poll, so everything `autoReview` does, re-reviews and `@locus review` comments included, starts in seconds. The answer lists the reviewers it woke (202), or none (200). Other events answer `{ ok: true, ignored: "<event>" }`.

**Polling slows.** For an hour after a webhook reached a reviewer, its `autoReview` poll waits at least 15 minutes, as a fallback for a missed delivery. Settings → Polling shows "(forge webhooks live)" while that holds, and the [metrics](operations.md#metrics) have `locus_reviewer_webhooks_live`. When deliveries stop, polling goes back to its interval within the hour.

## Review before the PR

Review a branch on your machine before it has a PR, with a reviewer's saved settings, the repo's [settings per repo](tuning.md#settings-per-repo), `REVIEW.md`, path rules and remembered dismissals. It is a dry run: nothing is posted to Slack or the forge, and it doesn't count in Accuracy.

```
$ locus review
Reviewing feat/refresh with API…
One bug.
Risk: medium (touches token refresh)
#1 major · bug  src/auth/refresh.ts:42
    Refresh runs after logout clears the session.
claude-opus-5-5 · $0.0412 · trace 7f3c…
Dismiss one with `locus review dismiss <n> [reason]`.
$ locus review dismiss 1 by design
Dismissed #1 src/auth/refresh.ts:42
The PR for feat/refresh treats 1 finding(s) as dismissed.
```

- **What is reviewed.** `locus review` maps the remote (the branch's, else `origin`) to `host/owner/repo` and compares with the merge-base of the default branch's remote ref (`origin/HEAD`, else `origin/main` or `origin/master`), or `--base <ref>`. A head the remote already has is read from the forge, like a [benchmark](trusting-findings.md#benchmark) case. An unpushed head, `--staged` (the index) or `--uncommitted` (the work tree; untracked files are left out) is sent as a unified diff.
- **A sent diff** has no commit on the forge that matches it, so the clone and the tools that read it (code search, analyzers, language servers, proving) are off for that review, and the trace says so. When the request also names a pushed `head` whose diff from `base` is the same, the clone is used.
- **Findings** print like the Slack list: number, severity, category, `file:line`, body. The command exits 1 when a finding is at `--fail-on` or worse (default `major`, so blocker and major; `none` never fails) and 2 when the review failed or was skipped. `--json` prints the endpoint's answer.
- **Dismissals carry over.** `locus review dismiss <n…|all> [reason]` dismisses findings of the branch's last local review. They are kept per repo and branch name; when the PR for that branch (same base repo, same head branch name) is reviewed, they are added to the PR's own dismissals and matched the same way (path with line, the code line, or similar text), so they aren't raised again. Later local reviews of the branch skip them too. With `learnFromDismissals` they also join the repo's notes. The reason is read like a Slack dismissal ("false positive", "by design", else won't fix).
- **How long they're kept.** A branch's record (last findings and dismissals) is kept 90 days after its last local review or dismissal, at most 200 branches per reviewer (oldest dropped first), in the reviewer's state (`localBranches`).
- **Which reviewer.** `--reviewer <name|id>`, else the only reviewer, else the only enabled one whose `repos` allow the repo.
- **Over HTTP.** `POST /api/slack/reviewers/:id/local-review` (see [HTTP](operations.md#http)) takes `repo`, `base`, and `head` or `diff`, with optional `branch` (needed for dismissals), `baseBranch` (base-branch filters and the repo file; default `base`), `title` and `description`. The Settings UI has no form for it: the review needs your checkout's git state, which the CLI reads.

## Review on request from the PR

With `reviewOnPrComment` on (off by default, Reviews → Reviewers → **Review when asked on the PR**), a PR comment that starts with `@locus review`, `locus review`, `@locus re-review` or `@locus rereview` (any case) asks for a review. Only these forms count, so other bots' `/review` commands don't trigger it.

- **A PR with a watched thread** gets "💬 bob asked for a review on the PR." in that thread and a follow-up review, as if someone had replied **re-review** there: earlier findings, only the new commits, and "no new commits since `abc1234`" with no model call if nothing was pushed. Its comments are read when the thread's PR state is checked (every 10 minutes), and on every auto-review poll.
- **`@locus fix #2`** (or `locus fix #1 and #3`, `@locus fix all`) on a PR with a watched thread starts a fix, like **fix #2** in the thread (see **Fix a finding** in [In the thread](in-slack.md#in-the-thread)), when `fixInThread` is on too. The thread gets "🔧 bob asked on the PR. Started a fix for #2 …". With `allowedRequesters` or `excludedUsers` set, the commenter's login must map through `authorSlackIds` to a Slack id those lists allow.
- **A PR without one** is only noticed while `autoReview` polls its repo: a PR whose `updatedAt` moved since the last poll has its comments read (at most 10 PRs per poll). The reviewer posts "🔎 bob asked for a review of acme/api#12 on the PR" to its channel and reviews in that thread. Without `autoReview`, only PRs with a watched thread are checked.
- Only comments posted after the last check count (and, the first time, after the last review or since the poller first saw the PR). Comments by the reviewer's own Git account and by bots (`…[bot]`, `…-bot`) never count.
- The comment isn't acknowledged on the PR; the reply shows up in Slack.

## Review when tagged in a thread

With `reviewOnMention` on (the default, Reviews → Reviewers → **Respond when tagged**), tagging the identity the reviewer posts as in a thread of its channel that it isn't watching reviews a PR there. It is for links that were never posted top-level: a PR shared as a thread reply, a thread from before the reviewer existed, or one whose watch ran out.

```
alice   release checklist for 2.4
  └ bob    the API side is https://github.com/acme/api/pull/482
  └ carol  @Locus review this please
  └ Locus  👀 Looking at acme/api#482 now. …
```

- **What counts.** A reply that @-mentions the reviewer and either asks for a review (the same phrases as [Re-review after feedback](#re-review-after-feedback): "@Locus review this", "@Locus can you take a look") or carries a PR link ("@Locus https://github.com/acme/api/pull/482").
- **Questions.** With `answerQuestions` on, a mention that asks something else ("@Locus does this touch the auth flow?") is answered in the thread about the PR found the same way (below), like a question in a review thread; the thread isn't watched afterwards. At most 10 answers per thread.
- **Anything else** (a question with answers off or no PR in the thread, or a bare "@Locus") gets a short reply in the thread saying what the reviewer can do, instead of silence.
- **Which PR.** The links in the tagging reply; if it has none, the links in the thread's first post; if that has none, the newest earlier reply with a link. With no link anywhere the reviewer replies ":mag: I couldn't find a pull request link in this thread" and stops. Several links in the chosen message are each reviewed, up to the per-message limit.
- **Afterwards** the thread is watched like any review thread: re-review, retry, dismissals, questions and votes work, and the tagging reply itself isn't read again as a re-review. A watched thread's mentions are handled there as before, except that a question asked there while `answerQuestions` is off now gets the same short "what I can do" reply.
- **Top-level posts.** A post in the channel that tags the reviewer with a PR link is reviewed like any posted link. One without a link gets an answer in its thread: ":mag: I couldn't find a pull request link…" for a review request, else the short "what I can do" reply. These come from the channel read, so they work without Socket Mode too.
- **Mentions log.** Every message that tags the reviewer in its channel (top-level, unwatched thread or watched thread) is recorded with who sent it, the text, the PR and what the reviewer did: `review`, `rereview`, `answer`, `dismiss`, `stop`, `no-pr`, `help`, `limit` (past the answer limit), `not-allowed` (outside `allowedRequesters` or in `excludedUsers`; no reply), `stopped` (the post is marked merged or declined), `paused` (a review request while the reviewer is [paused](in-slack.md#change-settings-from-slack)) or `settings` (a [settings command](in-slack.md#change-settings-from-slack)). Reviews → Reviewers → **Mentions** lists the newest 100; `GET /api/slack/reviewers/:id/mentions` returns them.
- Repo, base-branch, draft, opt-out and `allowedRequesters` filters apply as for a posted link. Only the reviewer's own channel counts.
- **Needs Socket Mode message events** (`message.channels` / `message.groups`, or `app_mention`). Slack's channel history doesn't list thread replies, so without events a tagged reply in an unwatched thread isn't seen. Each event's text is checked for the mention first, so only tagged replies cost a `conversations.replies` call.

## Opting out and scoping

Reviews → Reviewers → Triggers and filters. All of these are checked before the model, so a skipped PR costs nothing.

- **Opt-out labels** (`skipLabels`, default `no-review` and `skip-review`). A PR carrying one of these labels (any case) gets the `skipped` reply ("Skipped acme/api#7: it has the `no-review` label") and no review. `[skip review]`, `[no review]`, `[skip-review]` or `[no-review]` anywhere in the PR title does the same, even with the list empty. Nothing is recorded for the commit, so once the label or marker is gone, posting the link again (or "re-review" in the thread) reviews it. Labels come from the forge's PR API: GitHub, Gitea, Forgejo, GitLab and Azure DevOps (active labels). Bitbucket Cloud PRs have no labels, so only the title marker works there. Settings → Try it (dry run) ignores opt-outs, like drafts.
- **Base branches** (`baseBranches`, globs, empty = any). A PR into any other branch is ignored silently, like a repo outside `repos`: no reply in Slack, only a skipped row in Recent reviews. `*` stays within one `/` segment (`release/*` matches `release/1.2`, not `release/1.2/hotfix`); `**` crosses segments. Matching ignores case.
- **Who can ask** (`allowedRequesters`, Slack member IDs like `U0123ABCD`, empty = anyone in the channel). A top-level post from anyone else is ignored silently, and so are their **re-review**, **retry** and @-mention questions in a review thread, since each of those spends tokens. Dismissals ("won't fix #2") stay open to anyone in the thread: they cost nothing, and PR-side dismissals can't be tied to a Slack member anyway. A re-review started by an `addressed` reaction (see [Reaction legend](in-slack.md#reaction-legend)) isn't filtered, and `POST /api/slack/reviewers/:id/review` is an operator action, so it isn't either. This is a cost control, not an access boundary: anyone in the channel still sees the replies.
- **Don't review for these people** (`excludedUsers`, Slack member IDs, empty = none). A searchable multi-select of the workspace's members, loaded from Slack (`users.list`, the `users:read` scope Locus already asks for) and cached for 15 minutes. Posts, @-mentions, and **re-review**, **retry** or question replies from these members are ignored silently, the same way as someone outside `allowedRequesters`, and the exclusion wins when a member is on both lists. Dismissals stay open to them. With `autoReview` on, PRs whose author maps to an excluded member through `authorSlackIds` are neither posted nor reviewed. A bot that posts PR links (a deploy or CI bot) can be excluded the same way. `GET /api/slack/users` (`?refresh=1` skips the cache) returns the list.

## Options in the request

The text that asks for a review can tune that one review. The reviewer reads it with regexes, not a model, from a top-level post with a PR link, an "@Locus review …" tag, a **re-review** reply in a watched thread (the newest asking reply), and an `@locus review …` PR comment:

| Text | Effect |
| --- | --- |
| `security only` | Focus the review on security. |
| `focus on <x>` | Focus on `<x>` (up to the end of the sentence, at most 200 characters). |
| `nits`, `include nits` | Floor `nit` for this review (not after "no" or "without"). |
| `blockers only` | Floor `blocker` for this review. |
| `full review`, `full re-review`, `force re-review` | A full re-review: the whole PR diff, even at a reviewed commit (see [Re-review after feedback](#re-review-after-feedback)). |
| `with <alias>` | Run on the model `<alias>` names in `requestModels`. |

```
carol   https://github.com/acme/api/pull/482 include nits, with opus
  └ Locus  👀 Looking at acme/api#482 now. Model: `claude-opus-5-5` (Anthropic). Reviewing 6 files at ~9,840 tokens of diff. Options: include nits, with opus.
```

- **Models.** `requestModels` (default `{}`) maps aliases to models: `{ "opus": { "providerId": "anthropic", "model": "claude-opus-5-5" } }`. Aliases are lower case, at most 20. "with gpt-5" when `gpt-5` isn't an alias is ignored, with a note in the trace ("Ignored "with gpt-5": not in this reviewer's request models"). Words after "with" that don't look like a model name ("with care") are ignored silently.
- **Focus.** The focus text is sent in the user message fenced as untrusted Slack text, and the model is told to give it priority but still report blocker and major problems elsewhere.
- **Who.** Options come with the request, so `allowedRequesters` and `excludedUsers` apply as for any request: an ignored request has no options.
- **Echo.** The started line lists the applied options in the `{options}` placeholder (" Options: include nits, with opus."), empty when there are none. The run records them (`options`), and the trace lists them.
- Options apply to that review only. A queued review keeps its options across a restart.

## Re-review after feedback

Once the author has pushed fixes, they reply in the reviewer's thread with **re-review**, **rereview**, **review again**, **take another look** or **PTAL**, or @-mention the identity the reviewer posts as with a request: "@Locus can you review again", "@Locus review this please", "@Locus could you take another look". The phrase is matched with a regex, not a model; an @-mention that only asks a question ("@Locus why is #1 a major?") stays a question. The reviewer then:

- reviews the PR again and replies in that same thread, so the whole conversation stays in one place
- puts its earlier findings in the prompt and asks the model to mark each one `resolved` or `open`. The final message (and the review on the PR) starts with "Resolved 2 of 3 earlier findings." or "All 3 earlier findings are resolved." Findings the model does not mention count as open. Resolved findings are not raised again.
- replies "no new commits since `abc1234`" without a model call if nothing has been pushed. Asking once more after that reply reviews the commit anyway.

**Only the new commits** (`incrementalRereview`, on by default). On a follow-up, the reviewer asks the forge what changed between the last commit it reviewed and the new head, and sends only that diff with the earlier findings, instead of the whole PR again. Inline comments can still go on any line the PR's diff shows. After a force-push or rebase (the old commit is no longer an ancestor), and on forges that can't compare commits, it sends the whole PR as before. GitHub, GitLab and Bitbucket compare through their API; Gitea, Forgejo and Azure DevOps list the files that changed and Locus reads each at both commits and diffs them (the first 50 files; the rest come without a diff). If only generated or lockfile files changed since the last review, it skips with a reply saying so.

**Full re-review.** Reply **full re-review** or **force re-review** in a watched Slack review thread. This runs with or without new commits and uses the full PR diff within the reviewer's usual file filters and budgets. Slack requester rules and **Re-review when asked in the thread** still apply. In Reviews → Reviewers → **Try it**, turn off **Dry run** and enable **Force full re-review** to run the same mode and use the reviewer's configured PR posting behavior. A dry run already uses the full PR diff and shows the findings on the reviewer card.

**Fixed findings are resolved on the PR** (`resolveFixedThreads`, on by default). When a follow-up marks an earlier finding `resolved`, the reviewer resolves that finding's inline comment thread on the PR, so what's still open is easy to see. Only its own threads are touched. GitHub and GitLab; Bitbucket has no resolvable threads, and Gitea, Forgejo and Azure DevOps threads are left open.

**Asking again after a skip.** A skip reply in a thread ("Skipped acme/api#7: it is a draft", "it has the `no-review` label", "already reviewed at `abc1234`") keeps that thread watched. Asking again there ("@Locus can you review again", "re-review", "retry") reviews anyway: it overrides the draft check, the opt-out label or title marker, and the already-reviewed commit. Some skips still apply, each with its reply: a closed or merged PR (whose thread isn't watched), a PR with nothing reviewable (only lockfiles or generated files), and, silently, a repo outside `repos`, a base branch outside `baseBranches` and anyone not in `allowedRequesters`. When a link that was already reviewed is posted again, its skip gets a thread of its own, so the original review thread (findings, dismissals, votes) stays watched until a review runs under the new post. A skipped draft or opt-out never counts as reviewed, so once the PR is ready (or the label is gone), posting the link again reviews the same commit.

An explicit request works even with `rereviewOnNewCommits` off. In verdict mode a clean follow-up approves the PR, which replaces the earlier "changes requested".

**Retry** (with `rereviewOnThreadReply`). A review whose model call fails on an error that usually passes (rate limit, overload, a 5xx, a timeout, a dropped connection) is retried once, 30 seconds later, and the thread says so. When the provider's error names a wait ("try again in 45s", "Retry-After: 30", "resets in 20 minutes"), the retry follows it: up to 2 minutes, the review waits that long instead; up to an hour, the review's slot is freed for other PRs and it is queued again at that time ("Trying acme/api#7 again at 14:05 UTC"; a restart before then drops that retry); longer than an hour, nothing is retried and the thread says how long to wait. A review that was written but couldn't be posted to the PR because the forge was busy or unreachable (a 5xx, a 429, a dropped connection) is retried the same way; the model replies are [reused](#picking-up-after-a-failed-run), so the retry only posts. Errors that won't pass (bad key, unknown model, a prompt too large, a forge that refuses the token) aren't retried. After that, reply **retry**, **try again** or **run it again** in the thread: it reviews again even when the commit was already reviewed.

**Unexpected errors.** If something goes wrong inside a review that no step expected, the thread gets "Couldn't review …: something went wrong while reviewing (…)", the 👀 reaction comes off, and the run shows as failed in Recent reviews, instead of the review looking busy forever.

**Commits pushed during a review.** Inline comments are posted against the commit the review read (`commit_id` on GitHub, Gitea and Forgejo), so a push while the review runs can't move them onto other lines. Before posting, the reviewer reads the PR again; when its head has moved, the Slack reply and the PR review both say so ("New commits landed while this ran: it reviewed `abc1234`, and the PR is now at `def5678`"). Reply **re-review** to review the new commits.

Threads are checked about once a minute, one `conversations.replies` call per watched thread. A reviewer watches its 25 most recent threads (`maxWatchedThreads`, 5–200, Settings → **Threads to watch**). Threads are watched when any of re-review requests, dismissals or questions is on. It stops watching a thread once the PR is merged or closed (checked every 10 minutes, and on any re-review request), or 7 days after its last review. Post the link again to start a new one. Only human replies posted after the last check count. Bot posts and the reviewer's own status lines never trigger a review. When Slack answers `ratelimited`, the reviewer stops reading Slack for a minute, doubling up to 10 minutes while it repeats.

**Socket Mode events (optional).** If the Slack app subscribes to the `message.channels` (and `message.groups` for private channels) bot events and the bot is in the channel, Locus hears about new posts and replies as they happen. The reviewer then reads that channel or thread straight away, and polling drops to a fallback sweep: channels every 5 minutes, threads every 10. Without those events nothing changes. See [slack.md](../slack.md).

Turn this off with `rereviewOnThreadReply: false` (Reviews → Reviewers → **Re-review when asked in the thread**).

**Long reviews.** A PR comment holds at most 16,384 characters. A longer review body is split between findings into several comments: the first has the verdict and the inline comments, the others are headed "Locus review: continued (2 of 3)". On GitHub, Gitea and Forgejo, if one of them fails to post, the retry posts only the ones still missing.

## Picking up after a failed run

Each model reply of a review (the whole diff, or each part of a [large PR in parts](tuning.md#token-budget)) is saved in the reviewer's state as soon as it arrives and parses. If the review then fails, for example when a later part hits a rate limit or an expired key, posting to the PR fails, or Locus restarts mid-review, the next run of the same PR at the same head commit reuses those replies and only calls the model for the rest. This covers the automatic retry after a temporary error, a **retry** reply in the thread, a queued review replayed after a restart and any other request for that PR. The thread says so: ":recycle: Picking up where the last run stopped: reusing 3 of 5 parts, reviewing the other 2." Parts reused this way aren't posted in the thread again and cost nothing.

A reply is reused only when the prompt, provider, model and whether the repo was cloned all match, so changed settings, new commits, a different model or new earlier findings start that part fresh. Context that changes on its own while a review runs doesn't count: CI status and logs, coverage, PR comments, overlapping PRs, production data, feature flags, uses in other repos, and what the reviewer learned from other PRs. Replies cut short at the cost cap aren't saved, and nor are dry runs. The merged result is still verified, proved and posted as usual. Saved replies are dropped when a review of the PR finishes, when the PR's head moves, after a day, or when more than 10 PRs per reviewer have one (oldest first). They show in the trace as "reused from the checkpoint". To post what the other parts found instead of failing, turn on `partialReviews` (see [Token budget](tuning.md#token-budget)).

## Stacked PRs

A PR whose base branch is another open PR's head branch is one layer of a stack. Its diff is already only that layer, but without help the model doesn't know the code underneath belongs to another PR, a "won't fix" said on the lower PR doesn't reach the next one, and when the lower PR merges and the base is retargeted, the layer gets reviewed again. With `stackedPrs` on (the default; Review context → **Handle stacked PRs**):

```
  └ Locus  👀 Looking at acme/api#482 now. Model: `claude-opus-5-5` (Anthropic). Reviewing 3 files at ~4,100 tokens of diff.
           📚 Stacked on #480 (`feat/auth-base`); reviewing only this layer.
```

1. **Finding the stack.** One open-PR listing per review (the forge's `listPulls`, the same call `autoReview` uses). The PR under this one is the open PR whose head branch is this PR's base branch and whose own base is something else (so a fork's `main` into `main` never counts); then the one under that, at most 5 deep. A forge without a listing, an error or 8 seconds without an answer leaves the PR unstacked, and the trace says why (`Couldn't check for a PR stack: …`).
2. **Only this layer.** The review message says the PR is stacked, names the PRs under it (#480 (`feat/auth-base` → `main`)), and tells the model that changes belonging to the lower PRs are out of scope: it may read their code for context but shouldn't flag code this diff doesn't change. The started line and the final reply get `📚 Stacked on #480 (…); reviewing only this layer.` (`, 3 PRs deep` when there are more), the final reply under its risk line, so `{risk}` carries it in a custom template.
3. **Dismissals carry up.** Findings dismissed on any PR lower in the stack ("won't fix #2" on #480) are matched against this PR's findings the same way its own dismissals are (same file, by anchor, line or wording), so they aren't raised again. They aren't listed to the model as this PR's dismissals.
4. **Retargeting.** A finished review of a stacked layer remembers the base it saw and a fingerprint of the layer: each file's path, status and added and removed lines, without hunk positions or context, so a rebase that only moves the layer keeps it. When the base later differs (the PR under it merged and the base became `main`) and the fingerprint still matches, the review is skipped with "its base moved from `feat/auth-base` to `main` after #480, but this layer is unchanged since `abc1234`". A head that didn't move at all is already skipped as "already reviewed". Asking again in the thread, **retry** or **full re-review** reviews anyway; any change to the layer reviews as usual.

A reviewer's `baseBranches` still apply: a stacked PR into a feature branch is skipped silently when `baseBranches` lists only `main`. Off in benchmark replays. Pure parts are `packages/shared/src/models/slackReviewStack.ts`; the server side is `apps/server/src/slack/reviewStack.ts`.

## Polling intervals

Reviews → Diagnostics → **Polling** (config `slackReviewerPolling`) sets how often every reviewer reads Slack and the forge. It applies while Socket Mode isn't delivering message events; with events arriving, reads follow the events and the 5- and 10-minute fallback sweeps above stay as they are. `autoReview` always polls, so it follows these settings either way.

| Field | Default | Range | What |
| --- | --- | --- | --- |
| `mode` | `fixed` | `fixed`, `adaptive`, `smart` | See below. |
| `channelSec` | 20 | 5–600 | Channel history read, one call per reviewer. |
| `threadSec` | 60 | 15–1,800 | Watched-thread read, one call per thread. |
| `autoReviewSec` | 300 | 60–3,600 | `autoReview` open-PR listing, one call per repo (shown in minutes). |
| `maxBackoff` | 8 | 1–30 | Adaptive and smart: slowest interval, as a multiple of the base. |
| `activeHours` | 08:00–19:00, weekdays | hours 0–24 | Smart: when people are around, in this computer's local time. An end before the start wraps past midnight. |

- **Fixed**: every read runs at its interval.
- **Adaptive**: each reviewer keeps its own cadence per read. A poll that finds nothing new waits 1.5× longer next time, up to `maxBackoff` × the interval; one that finds something (a new post, a thread reply or reaction change, a new, ready or updated PR) goes back to the interval.
- **Smart**: adaptive, plus a reviewer with a review or answer queued, running, or finished in the last 10 minutes stays at the base interval so replies to its results are picked up quickly, and outside `activeHours` a quiet poll goes straight to the slowest interval. Any activity brings it back, and the base returns when active hours start.

Lowering a setting applies at once rather than after the current wait. The section lists what each enabled reviewer is polling at right now and why (Socket Mode, review in progress, outside active hours); `GET /api/slack/reviewers/runs` returns it as `polling`. The policy is `packages/shared/src/models/slackReviewerPolling.ts`.

Posting the link again as a new top-level message after new commits still works, and it also gets the earlier findings. Replies then go to the new post's thread, and that thread becomes the one being watched.

The earlier findings go in the user message, not the system prompt, so the cached prefix is unchanged. They are fenced as untrusted data because they quote PR code. At most 20 findings are kept per PR.
