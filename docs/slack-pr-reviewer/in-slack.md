# Slack PR reviewer: Working with it in Slack

Part of the [Slack PR reviewer reference](../slack-pr-reviewer.md). On this page: [In the thread](#in-the-thread) · [Change settings from Slack](#change-settings-from-slack) · [Digest and nudges](#digest-and-nudges) · [Reaction legend](#reaction-legend) · [/review and the App Home](#review-and-the-app-home) · [Review chats](#review-chats).

## In the thread

The final reply lists the findings by number, and the review on the PR uses the same numbers. People can answer in the thread:

- **Dismiss a finding** (`dismissInThread`, on by default). "won't fix #2", "#1 and #3 are false positives", "#2 is by design", "dismiss #2", "dismiss all". Past-tense "dismissed", links (`acme/api#12`), inline code and ranges like "#1–#3" don't count. Matched with a regex, no model call. The reviewer replies with the `dismissed` template, and later reviews of that PR never raise those findings again: they are left out of the follow-up's earlier findings, the model is told about them, and a new finding on the same line with the same severity, or with the same opening words, is dropped. At most 50 per PR. A number the last review didn't have gets a short reply saying how many findings there were.
- **Dismiss on the PR** (`dismissOnPr`, on by default). "won't fix #2" in a PR comment, or a reply with a dismiss word ("won't fix", "false positive", "by design") to one of the reviewer's inline comments, dismisses that finding the same way, and the Slack thread gets the `dismissed` reply with "(from the PR)". PR comments are read when a review starts and every 10 minutes while the thread is watched. Only comments posted after the last check count, and the reviewer's own never do.
- **Dismissals follow the code.** A dismissed finding remembers the code on its line. A later finding in the same file is dropped when it sits on the same code (even after edits above moved the line), on the same line with the same severity, starts with the same words, or says much the same thing within a few lines.
- **Learn from dismissals** (`learnFromDismissals`, on by default). Each dismissal is also kept for the whole repo with its reason (false positive, by design or won't fix; at most 40 per repo). The 15 most recent, those on files the PR touches first, go with every later review of a PR in that repo, fenced, as the team's conventions. Reviews → Reviewers → **Remembered dismissals** lists them per repo with **Forget** and **Forget all**, and **Propose as REVIEW.md** (see [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd)).
- **Learn from fixes** (`learnFromFixes`, on by default). When a follow-up review marks an earlier finding `resolved`, the author fixed it, and the finding is kept for the whole repo as an issue this team acts on: its path, severity, category, first sentence, PR and date (at most 20 per repo, newest kept). The 5 most relevant go with every later review of a PR in that repo, in the user message after the remembered dismissals, fenced as untrusted data (they quote model findings on PR code): fixes on files the PR touches first, then fixes in the same categories as those or as this PR's earlier findings, then the newest. The model is told they are examples of what the team acts on, not findings for this PR. Reviews → Reviewers → **Remembered fixes** lists them per repo with **Forget** and **Forget all**. They are not added to a REVIEW.md proposal.
- **Learn from misses** (`learnFromMisses`, on by default). What people catch that the review didn't. Each time a watched thread's PR is read (every 10 minutes, and once more when it merges or closes), the reviewer looks at the inline comments people left on the PR's new side since its last review that ran to the end, each comment once. A comment counts as a miss when no finding of that review (or a dismissed one) sits on the same file within 5 lines of it, the same matching as [shadow mode](trusting-findings.md#shadow-mode). Comments by bots, the PR author, the reviewer's own Git account and Locus review comments don't count, and nor do short ones (under 20 characters) or small talk ("LGTM", "thanks"); suggestion blocks are stripped. Each miss is kept for the whole repo with its path, line, author, PR, date and text (cut at 240 characters; at most 40 per repo, newest kept, near-duplicates on the same file replaced) and counted as `missed` in the [accuracy](trusting-findings.md#accuracy) ledger. The 5 most relevant go with later reviews of PRs that touch the same files (then the same folders; misses elsewhere in the repo are not sent), in the user message after the remembered fixes, fenced as untrusted data, as "Things reviewers caught that earlier reviews missed", with the note that they are examples, not findings for this PR. Reviews → Reviewers → **Missed by reviews** lists them per repo with **Forget**, **Forget all** and **Propose as REVIEW.md**, which adds them as rules (see [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd)). No model call is made.
- **Rate a finding.** "#2 👍", "#2 good catch", "#2 useful", "#3 👎", "#1 not useful", "#1 noise", or several in one reply ("#1 👍 #2 👎", "#1 and #3 good catch", "👍 #2"). Slack's `:+1:` / `:-1:` / `:thumbsup:` / `:thumbsdown:` shortcodes count, with or without a skin tone. Matched with a regex, no model call, and the ids are read like a dismissal's: links (`acme/api#12`), inline code and ranges like "#1–#3" don't count, and a number the last review didn't have is ignored without a reply. A 👎 is negative feedback only: the finding is not dismissed (that stays "won't fix" or "false positive"), and a reply that dismisses counts as a dismissal, not a rating. Each person has one vote per finding of the last review; a later vote replaces theirs, and a new review starts afresh. The vote goes into the [accuracy ledger](trusting-findings.md#accuracy) with the finding's severity, category and confidence. With `reactions` on the reviewer acknowledges with ✔️ (`heavy_check_mark`) on the reply; otherwise it says nothing. Like dismissals, ratings are open to anyone in the thread, including people outside `allowedRequesters` or in `excludedUsers`; bot posts and other reviewers' posts never count. 👍 / 👎 on the reviewer's inline comments on the PR count too, see **Reactions on the PR** below.
- **Reactions on the PR.** On GitHub (comment reactions) and GitLab (award emoji on diff notes), 👍 / 👎 on the reviewer's own numbered inline comments (`**#2 · major**: …`) of the last review are votes on that finding, read when the thread's PR state is checked (every 10 minutes). A comment counts when it was posted by the reviewer's forge account, its number names a finding of the last review on the same path, and (where the forge says) it was posted on the commit that review ran on. One vote per forge user per finding, kept with the Slack votes as `forge:<login>`; the reviewer's own account, bots (`[bot]`, `-bot` / `_bot` logins, GitLab project bots, GitHub `Bot` accounts) and anyone who left both 👍 and 👎 don't count. Removing a reaction doesn't take the vote back. At most 20 comments are read per check, and on GitHub only comments whose reaction count shows a thumb cost a call. Other forges don't expose comment reactions.
- **Fix a finding** (`fixInThread`, on by default). "fix #2", "fix #1 and #3", "fix all", "@Locus please fix #2" in the thread, the **Fix** button, or `@locus fix #2` on the PR (with `reviewOnPrComment`). The request must start the reply (after a mention, "please" or "can you") and hold only finding ids after "fix", so "won't fix #2", "I'll fix #2" and "fix #2 by renaming it" don't count; ids are read like a dismissal's. When the PR's repo is linked in Settings → Repos, the reviewer calls the same entry point as **Fix** on a linked repo's PR: it starts (or reuses) the agent bound to that PR on the PR head branch, with a prompt that lists the picked findings (path, lines, severity, category, text and any suggested replacement, fenced as untrusted data) and tells it to fix only those. Pushing waits for Approve like any agent. The thread gets ":wrench: Started a fix for #2 on acme/api#482 — *Fix #482 · api* in Locus." A repo that isn't linked gets a reply saying to add it under Settings → Repos; a number the last review didn't have gets the same reply as a dismissal. It starts an agent, so only people `allowedRequesters` and `excludedUsers` let ask; others are ignored. Every fix request is logged under **Mentions** as **Asked for a fix**. No model call by the reviewer. With `fixLoop` on, the reviewer then waits for the agent's push and checks it; see [Fix until clean](#fix-until-clean).
- **Ask a question** (`answerQuestions`, off by default). @-mention the identity the reviewer posts as (the Locus bot, or you with `postAs: "user"`) in the thread: "@Locus why is #1 a major?". It answers in the thread with one small completion (600 output tokens) over its last findings and the PR diff (at most 24,000 characters). With `cloneRepo` and an API model it first clones the PR head again and may read it with the review's tools (including [history](what-it-checks.md#history) and [symbols](what-it-checks.md#symbols)) for up to `answerToolRounds` rounds (default 4, 0–10; In the thread → **Answer lookup rounds**), so "is this still called anywhere?" gets checked instead of guessed. The clone is deleted when the answer is posted, and a clone that fails falls back to the diff (the trace says so). `answerToolRounds: 0` keeps the old one tool-less completion, and a CLI agent always answers tool-less. Every round's tokens count. The question is fenced as untrusted Slack text, and the model is told it can only explain: changing the verdict is done with "re-review" or "won't fix #n". At most 10 answers per thread. Answers count toward the daily budget and show in Recent reviews as **Answered a question**.
- **Stop watching.** "stop watching this thread", "unwatch" or "stop reviewing this PR" (from someone allowed to ask) drops the thread at once: no more re-reviews, dismissals or answers there, and the reviewer says so. "@Locus stop watching" stops only the reviewer that identity belongs to; a reply that mentions someone else is ignored. Posting the PR again, or a mention asking for a review, starts watching again.
- **Several reviewers in one channel.** Every reviewer post carries Slack message metadata (`event_type: locus_reviewer_post`), and threads are read with that metadata. Replies with it, and replies from any Slack app or bot (`bot_id`), never count as dismissals, re-review requests or questions, so two people's reviewers in one channel don't act on each other's "Dismissed #1" lines. If Slack refuses the metadata on a post, the post goes out without it. Each reviewer only knows its own findings, so "won't fix #1" dismisses #1 of every reviewer watching that thread.
- **Buttons.** See [Buttons](#buttons) below.
- **Votes.** 👍 and 👎 on the final reply are counted each time the thread is checked (for single findings, see **Rate a finding** above). Recent reviews shows them per run, and each reviewer's card shows its totals, so you can tell whether a prompt or severity floor change helped. Votes are kept for the last 500 final replies per reviewer.

### Fix until clean

With `fixLoop` on (off by default; Reviews → Reviewers → In the thread → **Fix until clean**, under **Fix findings from the thread**), a fix doesn't end at "Started a fix". The reviewer waits for the agent's push, re-reviews it, says which picked findings are fixed, and sends what is still open back to the same agent:

```
bob     fix #2 #3
Locus   🔧 Started a fix for #2 and #3 on acme/api#482 — Fix #482 · api in Locus. Pushing waits for approval there. I'll re-review when it pushes and send back anything still open (up to 2 rounds).
          (you approve the push in Locus)
Locus   📝 Left 1 comment on acme/api#482. Resolved 1 of 2 earlier findings. …
Locus   🔁 Fix round 1 for acme/api#482: #2 fixed and verified (its failing test now passes). #3 still open: The last page is still dropped. Sent #3 back to the fix agent (round 2 of 2).
          (the agent pushes again)
Locus   ✅ Fix round 2 for acme/api#482: #3 fixed (the re-review says it's resolved). All picked findings are fixed. 🎉
```

1. **Start.** "fix #2", the Fix button or `@locus fix #2` on the PR records a loop on the review thread: the picked findings, round 1, the PR head at that moment, the time, the fix session and who asked. The "Started a fix" reply says the reviewer will check the push.
2. **Wait for the push.** While a loop waits, the thread's PR is read every 2 minutes instead of every 10. A head that moved is acted on only when the next read sees the same head, so an agent pushing several commits in a row gets one review, about 2–4 minutes after its last push.
3. **Re-review.** The reviewer queues a follow-up review, the same as "re-review" in the thread: only the new commits with `incrementalRereview`, and the model marks each earlier finding `resolved` or `open` (see [Re-review after feedback](when-it-reviews.md#re-review-after-feedback)). The loop's findings are always among those earlier findings, even when the last review didn't repeat them. The review posts its usual reply.
4. **Verify.** For each loop finding:
   - **fixed**: the re-review says resolved. With `requireProof` (on by default) and a failing test from [Proving findings](trusting-findings.md#proving-findings), that test must also pass at the new head. It runs in the same no-network container, against a fresh clone of the new head. When the fix added a file at the test's path (the fix prompt asks the agent to keep the test), that copy runs; otherwise the stored test is written there first.
   - **not verified**: resolved, but its test couldn't run (no Docker, `proveFindings` turned off, the clone failed). Reported as such and not sent back.
   - **still open**: the re-review says it still applies (or didn't say), or its test still fails. The reason is the first sentence of the re-review's finding nearest to it, else "the re-review says it still applies" or "its failing test still fails".
5. **Report and next round.** One reply in the thread. If something is still open and the round is below `maxRounds`, only those findings go back to the fix agent through the same entry point as "fix #n" (it reuses the agent bound to the PR and sends a new prompt), each with a "Still open after the last fix attempt: …" line. The round goes up and the wait starts again from the new head. At `maxRounds` it stops: ":warning: Stopping after 2 rounds: #3 needs a person." When nothing is open: "All picked findings are fixed. :tada:".
6. **Ends.** After `waitMinutes` (default 240) with no push, or with a push whose re-review never finished, it says once ":hourglass: No push from the fix agent for #2 on acme/api#482 in 4h; stopped waiting. Say `fix #2` to try again." and stops. It also ends silently when the PR is merged or closed, the thread stops being watched ("stop watching", the button), or a new "fix #n" starts a new loop in its place. Dismissing a loop finding ("won't fix #3", here or on the PR) drops just that one, matched by file and text since a later review may number it differently.
7. **A person's re-review counts.** "re-review" in the thread while a loop waits reviews as usual; if the head moved past the loop's start, that review is the check.

Recent reviews labels a review that checked a round **Verified a fix**, with "fix round 1: 1 fixed, 1 still open, sent back". The run records `fixLoop: { round, fixed, unverified, open, next }`. The trace notes each verdict and each test rerun.

Nothing here approves or merges: each push still waits for Approve in Locus, and each round is a normal review with its normal cost. Pure parts are `packages/shared/src/models/slackReviewFixLoop.ts`; the server side is `apps/server/src/slack/reviewerFixLoop.ts`.

### Buttons

With `interactiveButtons` (on by default), the final reply carries Block Kit buttons under its text. Slack receives the rendered template and any Locus version footer in both the message's `text` and its section blocks.

```
  └ Locus  📝 Left 3 comments on acme/api#482. Token refresh can race with logout.
           🟠 #1 major · bug · `src/auth/refresh.ts:42`
           Refresh runs after logout clears the session…
           …
           #1 · major · src/auth/refresh.ts:42
           [👍] [👎] [Dismiss… ▾] [🔧 Fix] [Explain]
           …
           [Re-review] [Full re-review] [Stop watching]
```

| Button | Does what this reply does | Who |
| --- | --- | --- |
| 👍 / 👎 | "#2 👍" / "#2 👎": a vote on that finding. The clicker gets "Recorded 👍 on #2." only they see. | Anyone |
| Dismiss… (false positive, by design, won't fix) | "#2 is a false positive": the same dismissal, with its reason, `learnFromDismissals` and the `dismissed` reply. Needs `dismissInThread`. | Anyone |
| 🔧 Fix | "fix #2". Needs `fixInThread`. | Requesters |
| Explain | A question about that finding, answered in the thread like a tagged question (counts toward the 10 answers per thread). Needs `answerQuestions`. | Requesters |
| Re-review / Full re-review | "re-review" / "full re-review". Needs `rereviewOnThreadReply`. | Requesters |
| Stop watching | "stop watching this thread". | Requesters |

"Requesters" means people `allowedRequesters` and `excludedUsers` let ask; anyone else gets a note only they see. Buttons are only shown when their setting is on.

- **Limits.** The first 10 findings get a row (fewer when a very long reply needs Slack's 50-block budget); a line under them says to reply `fix #11`, `won't fix #11` or `#11 👍` for the rest. Text over 3,000 characters is split over several sections.
- **Stale buttons.** Each row's `block_id` and each button's value carry the reviewer id, the PR key, the head SHA of the review and the finding number (`rv1|<reviewer>|<pr key>|<sha>|<n>|<reason>`). A click on an older final reply, after a newer review in the thread, gets "This review was superseded by a newer one." A click in a thread no longer watched (merged, closed, a week quiet, stopped) gets "I'm no longer watching this thread."
- **Replies only the clicker sees** go through the click's Slack `response_url` (only `https://hooks.slack.com/…` is used). Without one, refusals go to the thread and acknowledgements are skipped.
- **Needs** Socket Mode with interactivity on (the [manifest](../slack-app-manifest.yaml) has it) and a reviewer that posts as `bot`. With `postAs: "user"` the reply has no buttons (one over 3,800 characters is sent as plain section blocks, so Slack keeps it in one message): Slack doesn't reliably send clicks on a user-token post to the app. If Slack refuses the blocks (`invalid_blocks`, a workspace policy), the reply is sent again as text only. Without interactivity, clicks show an error in Slack and do nothing; turn **Buttons on the final reply** off. The started, skipped, failed and other status lines never carry buttons. Text commands work the same with or without them.

### Promote dismissals into REVIEW.md

Remembered dismissals live only in Locus. **Propose as REVIEW.md** on a repo in Reviews → Reviewers → Remembered dismissals (`POST /api/slack/reviewers/:id/notes/propose`) writes them into the repo, where people and other tools see them too. With the forge account it:

1. reads `REVIEW.md` on the default branch, if there is one
2. appends a `## Conventions learned from review dismissals` section with one bullet per note, built from the note's path, reason and the first sentence of the finding, with no model call: ``- `src/http/retry.ts`: don't raise "Name the retry limit" again. The team accepted it (acme/api#482).`` If the file already has that section, new bullets are added to it, sorted and once each, so proposing again with the same notes changes nothing (and is refused as "already has these conventions").
3. creates the branch `locus/review-conventions-<date>` (`-2`, `-3`… when taken), commits the file, and opens a PR titled "Add review conventions learned from dismissals"

With remembered [misses](#in-the-thread) for the repo, the same PR also gets a `## Points reviewers raised that automated reviews missed` section, one bullet per miss: ``- `src/db.ts`: check for "This query runs once per row; batch it with an IN clause" (acme/api#7).``, added once each like the conventions. A repo with misses and no dismissals gets only that section. The button is on both lists, and the PR body says how many of each it adds.

Settings links the PR. The notes are not forgotten automatically. The reviewer reads `REVIEW.md` from the base branch as [repo guidelines](what-it-checks.md#review-context), so once the PR merges use **Forget all** for that repo, or the same notes go with each review twice. `REVIEW.md` comes third, after `AGENTS.md` and `CLAUDE.md`, so it is sent unless those two already use the 12,000-character guidelines budget. Supported on GitHub, GitLab, Bitbucket Cloud, Gitea, Forgejo and Azure DevOps. Each commits the file through the forge's own API on the new branch: GitHub's refs and contents APIs, GitLab's commits API, Bitbucket's `src` endpoint (a form post with the base branch's head commit as parent), the Gitea / Forgejo contents API (create, or update with the file's blob SHA), and on Azure DevOps a new ref (`POST …/refs`) then one push (`POST …/pushes`, `add` or `edit`). The forge token needs write access to the repo's contents and pull requests (Bitbucket: `repository:write` and `pullrequest:write`; Azure DevOps: a PAT with **Code (read & write)**).

Remembered notes for an Azure DevOps repo are keyed `dev.azure.com/<org>/<project>/<repo>`.

The final reply starts with an @-mention of the PR author (`mentionAuthor`, on by default) when `authorSlackIds` maps their Git login to a Slack member ID. Reviews → Reviewers → **PR authors in Slack** takes one `login = U0123ABCD` per line.

## Change settings from Slack

People in the channel can tune the reviewer by tagging it with a command, so changing it doesn't wait for whoever installed it. The command must be the first word after a mention that starts the message (`@Locus quieter`, `@Locus: pause for 2h`); any case, and a trailing "please", "thanks", `.` or `!` is fine. Commands work wherever a tag is read: a top-level post in the channel, a reply in a thread the reviewer watches, and a reply in a thread it doesn't watch (with Socket Mode message events, as for [tags in a thread](when-it-reviews.md#review-when-tagged-in-a-thread)). The reply goes in that thread (a top-level post's own thread).

```
alice   @Locus quieter
  └ Locus  🔇 Quieter (by @alice):
           • Severity floor: minor and up → major and up
           • Confidence floor: any → medium and up
           • Comments per review: 8 → 5
           Say `@Locus undo` to revert.
```

| Command | Does |
| --- | --- |
| `help` | Lists everything the reviewer understands, given what is switched on for it: how to ask for a review (a posted link, `@Locus review <PR link>`, `@locus review` on the PR with `reviewOnPrComment`), the replies it reads in a thread it reviewed (`re-review`, `retry`, `won't fix #2` and the other dismissals, `#2 👍` / `#2 👎`, `fix #2`, questions with `answerQuestions`, `stop watching`), these settings commands and who may use them. It answers even with `slackCommands` off, and then says settings can only be changed in Locus. |
| `settings` (or `status`) | One short summary: severity and confidence floors, comments per review, repos, skipped paths, paused or not, the [preset](setup.md#presets) it matches (if any), and whether it reviews new PRs on its own, double-checks findings, answers questions and posts the weekly impact post. |
| `quieter` / `louder` | One step along `nit` → `minor` → `major` → `blocker` for `minSeverity`. Going quieter, `minConfidence` rises to at least the step's (`low`, `low`, `medium`, `high`) and `maxComments` drops to at most its (12, 8, 5, 3); going louder they never get stricter, and `maxComments` rises to at least the step's. At either end it says it can't go further. |
| `pause`, `pause for 2h`, `pause till Monday`, `pause until tomorrow 2pm`, `pause until 2026-12-24` / `resume` | Sets or clears `pausedUntil`. Durations take `m`, `h`, `d`, `w` (and the words), "an hour", "half an hour", "1h 30m". A day with no time means 09:00 that day in this computer's time zone ("till Monday" on a Monday is next Monday); a time with no day is the next such time; dates are `2026-12-24`, `2026-12-24 15:00`, `Dec 24` or `24 December`. `pause` alone, or "until resume", pauses until someone says `resume`, at most 14 days. Longer than 14 days, or a time already past, is refused with how to write it. |
| `skip <glob>` / `unskip <glob>` | Adds globs to, or removes them from, `ignorePaths` (up to 5 per command, separated by spaces, commas or "and"; `` `code` `` and Slack's auto-links are unwrapped). A glob is relative to the repo root, at most 200 characters of letters, digits and `_ - . / * ? @ + ~ =`, without `..` or a leading `/`, and must not match every file (`**` is refused with a hint to pause instead). `ignorePaths` holds at most 100. The built-in lockfile and generated-file globs are always skipped and can't be unskipped. |
| `impact on` / `impact off` | Turns the [weekly impact post](#digest-and-nudges) (`impactReport.enabled`) on or off, keeping its day and time. Also `impact post off`, `weekly impact on`. A bare `impact` gets a reply saying how to write it. |
| `undo` | Reverts the newest change made from Slack that isn't undone yet; saying it again walks further back (the last 20 are kept). If a setting it would restore was changed since (in Locus or by another command), it says so and changes nothing. |

- **Not a command.** Only these words count, and only when the rest of the message fits the command. "@Locus should we skip tests here?", "@Locus skip this PR", "@Locus pause the review", "@Locus status of this PR" and anything ending in `?` (except `help?` and `status?`) aren't commands: they go to the usual [tag](when-it-reviews.md#review-when-tagged-in-a-thread) and [thread](#in-the-thread) handling, so a question is still answered and a review request still reviews. A command is never read as a re-review, dismissal, fix, vote or question. A command word with arguments it can't use (`skip **`, `pause for a bit`) gets a short reply saying how to write it.
- **Who may change settings** (`slackCommands`, Reviews → Reviewers → Triggers and filters → **Who can change settings from Slack**). `requesters` (the default for new reviewers): people `allowedRequesters` and `excludedUsers` let ask for a review, so everyone in the channel when `allowedRequesters` is empty. `everyone`: anyone in the channel. `off` (the default for reviewers saved before this existed): nobody, and a command word is an ordinary tag. `help` and `settings` only read, so anyone may use them unless this is `off`. Someone who may not change settings is ignored without a reply, like a review request from them, and logged as `not-allowed` under **Mentions**.
- **While paused.** A PR link posted in the channel (to a repo in `repos`), or a tag asking for a review in an unwatched thread, gets ":double_vertical_bar: Reviews are paused until …" in its thread and no review. `autoReview` neither posts nor reviews PRs opened or marked ready during the pause, and doesn't pick them up after it. Watched review threads keep working (re-review, retry, questions, fixes, dismissals, votes), as do `@locus review` comments on a PR, the digest and nudges: those are people already in a conversation. The pause ends at `pausedUntil` with no message, or at `resume`. The reviewer card shows **Paused until …** with **Resume** in place of **Watching**, and the [health check](setup.md#health-check) warns.
- **Saved like Settings.** A change is written through the Config save path (the same merge and checks as `PUT /api/config`), so a reviewer field that managed policy locks (`slackReviewers` or `slackReviewers.<field>` in the policy's locked list) is refused with a polite reply, and the card picks the change up at its next refresh (every 30 seconds while open) so a later save from the card doesn't put the old value back. A save that fails is reported in the thread.
- **Logged.** Each change is kept in the reviewer's state (`slackChanges`, newest first, at most 20) with who, when, the message, and every changed field before and after, and `undo` marks the change it reverts. Reviews → Reviewers → a reviewer → Overview → **Changed from Slack** lists them, and `GET /api/slack/reviewers/runs` returns them as `slackChanges` per reviewer. Every command is also in **Mentions** as **Settings command**.
- No model call. Parsing and planning are pure functions in `packages/shared/src/models/slackReviewerCommands.ts` (`parseSlackReviewerCommand`, `planSlackReviewerCommand`); the server side is `apps/server/src/slack/reviewerCommands.ts`.

## Digest and nudges

Two optional reminders, both off by default, and a weekly impact post, all without a model call.

**Daily digest** (`digest`). Once a day, at `time` in this computer's time zone (`"HH:MM"`, default `09:00`), Monday to Friday unless `weekdaysOnly` is off, the reviewer posts one top-level message in its channel listing the open PRs it knows about. The first poll at or after that time posts it; if Locus was off then, it posts at the next poll that day. Each line has the PR link and title, the author, how long it has been open, the last review's outcome, the open findings of that review (dismissed ones left out) and who it is waiting on:

```
:newspaper: *Open PRs* · 3 (1 with blockers, 1 with failing CI), most urgent first
• acme/api#2 Add parser · by alice · 2d · changes requested · 1 blocker, 1 major, 1 minor/nit · waiting on CI + author
• acme/api#1 Retry uploads · by bob · 4d · clean · waiting on reviewers
+1 more
```

- **Waiting on**: `CI` when a check is failing, then `a review` (never reviewed, or the last review failed), `author` (findings open, no commit since), `re-review` (findings open and new commits since) or `reviewers` (reviewed with nothing open, not merged yet).
- **Order**: most urgent first, scored as 100 per blocker, 50 for failing CI, 20 per major, 10 when only human reviewers are left, and 1 per day open (at most 30).
- **Which PRs**: the reviewer's watched threads and the PRs it reviewed in the last 14 days, read one by one (at most 40 reads per digest, newest first), and, with `autoReview`, the open PRs of its repos from one listing per repo. Drafts, merged and closed PRs are left out. At most 15 lines, then "+N more".
- Nothing is posted when no PR is open. The day still counts as done.
- The channel scan never takes the digest's PR links for review requests: the post is remembered as the reviewer's own (`digest.lastTs` in the state file) and carries the reviewer's message metadata.

**Send digest now** in Reviews → Reviewers → Digest and nudges (`POST /api/slack/reviewers/:id/digest`) posts it at once, whatever the time. It doesn't count as the day's digest.

**Stale nudges** (`staleNudge`). When a watched review thread has had no review, no reply and no nudge for `afterHours` (default 48, 4–720), the reviewer reads the PR once. If it is still open and has no commit newer than that, it replies once in the thread:

```
:wave: @alice Gentle nudge: acme/api#7 has had no new commits or replies here for 2d. 2 findings from the last review are still open: push a fix, or say here which won't be fixed.
```

The author is mentioned only with `mentionAuthor` on and their Git login mapped in `authorSlackIds`; otherwise there is no mention. Each nudge resets the clock, and a PR gets at most `maxPerPr` (default 2, 1–10). Threads stop being watched a week after the last review, and then get no nudges either. Nudge checks run at most every 10 minutes per reviewer, read at most 5 PRs per check, and read the same PR at most once an hour.

**Weekly impact post** (`impactReport`: `enabled`, `weekday` 0–6 with 0 for Sunday, default 5 for Friday, and `time` `"HH:MM"`, default `16:00`). People in the channel can turn it off or on with `@Locus impact off` / `@Locus impact on` (see [Change settings from Slack](#change-settings-from-slack)). Once per ISO week (Monday to Sunday), at the first poll at or after `time` on `weekday` in this computer's time zone, the reviewer posts what it did for the team in the last 7 days. If Locus was off then, it posts at the next poll before the week ends. It is off for reviewers saved before it existed and on for reviewers made with **Add reviewer**. No model call and no forge read: every number comes from the reviewer's state, and a line whose numbers aren't known is left out.

```
:bar_chart: *Review impact this week* · acme/api, acme/web
• 12 reviews (↑3) · 9 PRs · 1 failed
• Caught 1 blocker, 4 majors, 6 minor/nit · 3 fixed before merge
• Precision 82% (↑5) · 2 dismissed as false positives · 👍 31 / 👎 4
• ~$3.10 spent
Top catch: acme/api#482 Token refresh can race with logout. (blocker, fixed)
```

- **Reviews, failed, findings by severity, fixed, false positives, precision, 👍 / 👎, spend**: the [accuracy ledger](trusting-findings.md#accuracy) over the last 7 UTC days (today included), summed the same way as the Reviewers tab's 30-day tiles. "Fixed before merge" is findings a follow-up review found fixed; precision is the same upper bound (1 − false-positive dismissals ÷ findings posted); 👍 / 👎 are the votes on final replies counted that week. The spend line appears only when a run had a known price.
- **Week over week**: the change in reviews and in precision (percentage points) against the 7 days before, shown only when that week had reviews or findings.
- **PRs and repos**: PRs whose last review ran to the end that week, from the reviewed PRs and the saved recent runs; a lower bound. The heading names up to 3 repos, most reviewed first, then "+N".
- **Top catch**: the most serious blocker or major from the week's saved recent runs, not dismissed since, one a follow-up found fixed first (with `learnFromFixes`, which remembers fixes), then the newest. "fixed" shows only when a remembered fix matches it.
- Nothing is posted when no review ran to the end in the last 7 days. The week still counts as done.
- **Trends** (`impactReport.trends`, Digest and nudges → **Add trends**; off for saved reviewers, on for new ones). A block under the numbers, from the accuracy ledger's per-category counts this week and the week before, and from the week's saved recent runs for where they came from:

  ```
  *Trends* (where findings cluster, to guide docs, tests or a REVIEW.md rule; not a scoreboard)
  • bug 5 (↑3), mostly in acme/api `src/auth` (2)
  • performance 3 (new)
  • Fewer security findings: 1, down from 5
  ```

  The 3 categories with the most findings posted this week (findings without a category are left out), each with the change from last week (`↑n`, `↓n`, `=`, or `new` when last week had none) and, when at least 2 of this week's findings of that category came from one place, the repo and folder (the first folder, or the first two under `src`, `lib`, `app`, `apps`, `packages`, `services`, `internal`, `pkg` or `cmd`). Then the category that dropped most, when it dropped by 2 or more. It counts by area and never names a person or an author: the point is where docs, tests or a [REVIEW.md rule](#promote-dismissals-into-reviewmd) would help, not who to blame. The saved recent runs are the last 50 across reviewers, so on a busy week the areas cover only part of it; the counts themselves come from the ledger.
- Like the digest, the post carries the reviewer's message metadata and is remembered as its own (`impactReport.lastWeek` and `impactReport.lastTs` in the state file), so the channel scan never takes its PR link for a request.

**Send impact post now** in Reviews → Reviewers → Digest and nudges (`POST /api/slack/reviewers/:id/impact`) posts it at once, whatever the day. It doesn't count as the week's post.

All three run after the channel, thread and `autoReview` polls, never during a manual **Run now**, and not while Slack is rate-limiting the reviewers (they wait for the backoff like every other poll).

## /review and the App Home

Two ways to ask without posting in the reviewer's channel. Both need the [manifest](../slack-app-manifest.yaml)'s `/review` command, App Home (`home_tab_enabled`) and the `app_home_opened` bot event. An app installed before them needs the updated manifest and a reinstall.

**`/review <PR link> [options]`**, typed anywhere. The reviewer is the one for the channel the command was typed in, else the first turned-on reviewer whose repos cover the PR. It posts ":mag: @you asked for a review of acme/api#12 with /review" in that reviewer's channel and reviews it in that thread, which then works like any other review thread. You get a reply only you can see: "Queued acme/api#12. The review will be in #reviews." [Options](when-it-reviews.md#options-in-the-request) go after the link, as in a channel post. A missing link, a link no reviewer covers, a paused reviewer, or a requester the reviewer's **Who can ask** (`allowedRequesters`, `excludedUsers`) leaves out gets the reason, also only to you. `/review` with no arguments shows the usage.

**App Home.** The bot's Home tab, published each time someone opens it. **Your PRs** lists, from the reviewers' state, the PRs you authored that were reviewed (your Slack member must map to a forge login in Settings → Reviews → Reviewers → In the thread → **PR authors in Slack**). Each row shows the last outcome, open findings and a link. **Latest reviews** shows the newest across reviewers, at most 10 rows each. It needs no model call.

## Reaction legend

Many channels read a PR post's reaction stack as its review status. With `reactions` on, the reviewer keeps that stack in step, and **Reaction legend** in Reviews → Reviewers says which emoji mean what. Pick a preset, then edit any name (without colons; custom workspace emoji work if the workspace has them, and a name Slack doesn't know is skipped silently).

| Step | `classic` (default) | `legend` |
| --- | --- | --- |
| Picked up (`pickup`, kept) | — | :robot_face: |
| While reviewing (`working`, removed after) | :eyes: | — |
| Left comments (`commented`, per round) | :memo: | :speech_balloon:, then :speech_balloon_plus1: on the first re-review that still has comments, :speech_balloon_plus2: on the next (the last name repeats) |
| Requested changes (`changesRequested`, verdict mode) | :x: | same as comments: :x: means *declined* in the legend, which is a human call |
| Approved / no issues | :white_check_mark: | nothing: the tick comes from a human, and a PR that needs two ticks still needs two humans |
| Comments addressed (`addressed`, read) | — | :lower_left_ballpoint_pen:, :lower_left_fountain_pen:, :ballpoint_pen_plus1:, :ballpoint_pen_plus2: |
| Merged or declined (`stop`, read) | — | :mergedparrot:, :x: |

A round is one review of the PR that ran to the end, so the second review of a PR with comments gets the `_plus1` balloon whichever way it was asked for (a pen, "re-review" in the thread, or the link posted again).

**Re-review when comments are marked addressed** (`rereviewOnAddressed`, on in `legend`): once the reviewer has replied in a post's thread, a new `addressed` reaction on that post reviews the new commits in the thread, like replying "re-review". A pen already there when the thread is first checked doesn't count, and removing and re-adding one counts as new. With no new commits it says so without a model call. Reactions don't arrive as Socket Mode message events, so the pen is noticed when the thread is next polled: every minute without Socket Mode, every 10 minutes with it.

A `stop` reaction on a post means it is left alone: a new post that already carries one isn't reviewed, and a watched thread whose post gets one stops being watched. Reactions that are only thanks or agreement (:thankyou:, :salute:, :fire:, :+1:) and the human :eyes: claim are ignored.

## Review chats

**Reviews → Chats** shows reviews the way agent chats look. The list on the left has one entry per reviewer, pull request and Slack thread; reviews with no thread (dry runs, local reviews) are grouped by pull request. **View chat** on a review in Activity or on a reviewer card opens the same chat.

- **What a chat shows.** Each review or question starts with the request, with the full prompt folded under it. Then come the model's reasoning, what it wrote, its tool calls with their output, and notes on what the service did. It ends with the result: verdict, summary, risk and numbered findings. A running review updates every 2 seconds. **Export** on a request saves its trace as Markdown.
- **Asking.** With **answer questions** on for the reviewer, type a question under the chat. It is answered like a question in the thread, and the answer is posted there with your question quoted above it. Questions asked here don't count toward the 10 answers per thread. Reviews with no Slack thread, and reviewers that are off, can't be asked.
- **What is kept.** The last 1,000 reviews and answers across all reviewers, in `slack-reviewers/history.sqlite`, and their traces in `slack-reviewers/traces`. The first start after the upgrade brings in the runs Recent reviews still had. Long runs are trimmed (400 steps, 6,000 characters per tool output) and say so. Skipped reviews have no steps, only the reason. Benchmark, preview and shadow replays aren't listed; their traces (the last 200) are in `slack-reviewers/replay-traces`.
