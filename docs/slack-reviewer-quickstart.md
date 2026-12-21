# Set up a Slack reviewer in 5 minutes

A reviewer watches one Slack channel. When someone posts a pull request link there, it reviews the PR and replies in that message's thread, with the same findings as inline comments on the PR.

This page gets one reviewer running. Everything else is in the reference: [slack-pr-reviewer.md](slack-pr-reviewer.md).

## Before you start

You need four things in Locus:

1. **Slack signed in.** Settings → Integrations → Slack. If your workspace has no Locus app yet, create one from [slack-app-manifest.yaml](slack-app-manifest.yaml) at api.slack.com first. Details: [slack.md](slack.md).
2. **A Git account that can read the repos.** Settings → Git. GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps work.
3. **A model.** Settings → Providers. Any API provider, or a CLI agent you already pay for (Claude Code, Codex, Cursor CLI, Kiro).
4. **The Locus app (or bot) in the channel.** Invite it with `/invite @Locus`.

## 1. Add the reviewer

Reviews → Reviewers → **Add reviewer**. Pick the channel. Then, in Behaviour → Triggers and filters → **Repositories**, list the repos it should review (`acme/api`, or `acme/*`). Left empty, it reviews any repo your Git account can read.

New reviewers start on the **low-noise** preset: only major and blocker findings, at least medium confidence, no style comments, at most 5 comments, and serious findings double-checked. A noisy first week is how reviewers get muted, so start quiet and turn it up later.

## 2. Preview it on PRs you already merged

Setup → **Preview on recent PRs**. Pick a repo and how many merged PRs (5 is a good start). The card shows the estimated cost before you run it.

Each PR is reviewed as a dry run: nothing is posted to Slack or the PR. The report lists what the reviewer would have said and how much of it matches what people later commented on or fixed, for example:

> Would have flagged 7 issues on 5 PRs; 3 match things people later commented on or fixed.

Show this to your team before you turn it on. If it's too noisy or too quiet, change the settings and run the preview again.

## 3. Turn it on

Choose **Turn it on**. Then post a PR link in the channel. Within a minute you should see:

```
alice   can someone look at https://github.com/acme/api/pull/482
  └ Locus  👀 Looking at acme/api#482 now.
  └ Locus  📝 Left 2 comments on acme/api#482. Token refresh can race with logout.
```

Nothing happens? Open the reviewer → Overview → **Health** → **Run check**. It lists what's missing and how to fix it.

## 4. Let the team tune it from Slack

People in the channel don't need Locus to change the reviewer. They tag it:

| Say | It does |
| --- | --- |
| `@Locus help` | Lists every command it understands: review requests, thread replies and settings |
| `@Locus settings` | Shows how the reviewer is set up |
| `@Locus quieter` / `@Locus louder` | Raises or lowers the severity floor one step |
| `@Locus pause for 2h` / `@Locus pause till Monday` / `@Locus resume` | Stops reviewing new PRs for a while |
| `@Locus skip docs/**` / `@Locus unskip docs/**` | Stops or restarts reviewing those paths |
| `@Locus impact off` / `@Locus impact on` | Turns the weekly impact post off or on |
| `@Locus undo` | Reverts the last change made from Slack |

Every change is answered in the thread with what changed, and shows in the desktop app under Overview → Changed from Slack. Who may change settings: Behaviour → Triggers and filters → **Who can change settings from Slack** (people allowed to request reviews, by default). Details: [Change settings from Slack](slack-pr-reviewer/in-slack.md#change-settings-from-slack).

## 5. Show the team what it caught

New reviewers post a **weekly impact post** to their channel every Friday at 16:00: reviews, findings by severity, how many were fixed before merge, false positives, 👍 / 👎 and spend. No model call, and nothing is posted in a week with no reviews. Turn it off or on in Behaviour → Digest and nudges (or with `@Locus impact off` in the channel), where you can also change the day or time, or send one now. Details: [Digest and nudges](slack-pr-reviewer/in-slack.md#digest-and-nudges).

## 6. Keep it running

The reviewer runs inside Locus. When the computer it runs on sleeps or Locus quits, reviews stop. For a team, run it on a machine that is always on: [slack-reviewer-hosting.md](slack-reviewer-hosting.md).

## Next

- Teach it your conventions: a `REVIEW.md` in the repo, or [Instructions per path](slack-pr-reviewer/tuning.md#instructions-per-path).
- Review PRs nobody posts: [Reviews without a Slack post](slack-pr-reviewer/when-it-reviews.md#reviews-without-a-slack-post).
- Check how accurate it is: [Accuracy](slack-pr-reviewer/trusting-findings.md#accuracy) and [Benchmark](slack-pr-reviewer/trusting-findings.md#benchmark).
- Other presets (strict security, budget, thorough): [Presets](slack-pr-reviewer/setup.md#presets).
