# Slack PR reviewer: Trusting findings

Part of the [Slack PR reviewer reference](../slack-pr-reviewer.md). On this page: [What a finding carries](#what-a-finding-carries) · [Double-checking serious findings](#double-checking-serious-findings) · [Proving findings](#proving-findings) · [Accuracy](#accuracy) · [Rule suggestions](#rule-suggestions) · [Benchmark](#benchmark) · [Outcome watch](#outcome-watch) · [Shadow mode](#shadow-mode).

## What a finding carries

The output contract asks for each finding:

```json
{"path": "src/http/retry.ts", "start_line": 18, "line": 20, "severity": "minor", "confidence": "high", "category": "performance", "body": "Retries 401s with no backoff. Stop on 401.", "suggestion": "…"}
```

- **`confidence`**: `high` when the model can point at the code that proves the problem, `medium` when it is likely but rests on code the model hasn't read, `low` for a suspicion. A missing or unknown value reads as `medium`. With the diff only, the model is told a finding that depends on code outside the diff is `low` at most.
- **`category`**: `bug` (wrong behaviour, data loss, races, error handling), `security`, `performance`, `tests` (missing or wrong tests), `design` (contracts, API shape, maintainability) or `style`. A missing or unknown value is left out.
- **`start_line`** (optional): the first line of a problem that spans several, with `line` its last. Both must be lines the diff shows, with none missing between them. One that isn't a whole number below `line`, or whose range the diff doesn't show in full, is dropped and the finding is anchored on `line` alone; a finding outside the diff never keeps one. GitHub posts it as a multi-line comment (`start_line` / `line`), and a suggestion replaces the whole range. Azure DevOps anchors the thread on the range (`rightFileStart` / `rightFileEnd`). Gitea, Forgejo and the body-only forges comment on `line`. Dismissals, resolved threads and "follows the code" all key on `line`, so they work the same for a range.

- **`source`** (set by Locus, never by the model): `secret-scan` or `dependency-check` on findings from the [model-free checks](what-it-checks.md#secret-scan), `coverage` on [coverage findings](what-it-checks.md#coverage-of-changed-lines). Neither goes to the [double-check](#double-checking-serious-findings).

**Ranking and filters.** After `minSeverity`, findings in `skipCategories` and findings less sure than `minConfidence` are dropped (a blocker never is: it goes to the double-check instead), then dismissed ones. What's left is sorted by severity, then by confidence (high, medium, low), and cut to `maxComments`, so a sure major beats an unsure one for the last slot.

**Where they show.** The Slack list and the forge review tag each finding with its category, and with "low confidence" when it is: ``2. *minor* _performance_ `src/http/retry.ts:18-20` …``, `**#2 · minor · performance**: …`. Runs and the state file keep both fields, and the trace lists the settled findings as `#1 major/high bug src/a.ts:42`.

## Double-checking serious findings

One review pass makes false positives, and in verdict mode a false `major` becomes REQUEST_CHANGES. So before posting, a reviewer double-checks the findings that matter most or that it is least sure of (`verifyFindings`, on by default; Reviews → Reviewers → Execution and verification → **Double-check findings before posting**):

1. After the findings are parsed and filtered (`minSeverity`, `skipCategories`, `minConfidence`, `maxComments`, dismissals), `verifyScope` picks the ones to check:
   - `serious`: blocker and major.
   - `uncertain` (the default): blocker and major, plus minor findings marked `low` confidence.
   - `all`: every blocker, major and minor finding.

   Nits are never checked. At most 15 go to the check, blocker and major first, then the least sure.
2. They go to one more completion, with a small output cap (300 tokens plus 150 per finding, at most 2,000). Each finding comes with its claim, its severity and confidence, its `path:line`, and the code around it: ±40 lines of the file at the PR head, read from the clone, or the diff hunk when there is no clone (or the file is over 512 KB). Claims and code are fenced as untrusted data, and the model is told to only judge them.
3. **With a clone and an API model**, the check also gets the review's read-only tools (`read_file`, `list_dir`, `find_files`, `grep`, `find_definition`, `find_references`, and `git_log` / `git_blame` with `historyTools`) and the same lookup loop, for up to `verifyToolRounds` rounds (default 3, Settings → **Check lookup rounds**), to read a caller, a definition or a guard the ±40 lines don't show. `0` keeps it to the code shown. The clone is kept until the check finishes and deleted after it. A CLI agent's check stays tool-less.
4. The model answers per finding `confirmed`, `downgrade` (with a lower severity), `reject` or `unsure`, with a short quote of the line(s) that prove it, or that it checked. It is told that rejecting needs evidence in the code, and that a claim it couldn't check is `unsure`, not `confirmed`.
   With [trusted analyzers](what-it-checks.md#trusted-analyzers) configured, each finding also comes with the analyzer hits within 5 lines of it, fenced, as evidence (not proof).
5. Rejected findings are dropped and downgrades applied (one that falls below `minSeverity` is dropped too). An `unsure` finding marked `low` confidence drops one severity (major to minor, minor to nit); any other `unsure` finding is posted as it is, so a blocker or major is only removed on evidence. Then the findings are renumbered and the verdict is derived again from what is left, as it always is, so a review whose only major was rejected approves (verdict mode) or comments instead of requesting changes.

The usage line says what happened: `· verified 3, dropped 1` (or `downgraded 1`; unsure low-confidence findings count as downgraded). If the check fails or its reply can't be read, the findings are posted as they were and the usage line says `couldn't verify findings, posted unchecked`. Verification never fails a review. Its tokens and cost are added to the review's usage and cost and to the budget ledger, and the trace shows the check's prompt, lookups, reply and decisions. The run records the model that checked (`verification.model`). When the review has already reached its `maxCostUsd` cap, the check is skipped (`not verified: at the cost cap`); the check's lookups stop at whatever is left of the cap.

**A second opinion.** By default the check runs on the review's own provider and model, and Settings says that a different model makes a more independent check. Set `verifyProviderId` / `verifyModel` (Settings → **Use a different model for the check**) to have another model judge the findings; the usage line then names it (`verified 2 (o4)`). With a CLI agent as the reviewer, the check runs the same CLI once more, read-only in an empty scratch folder (the code it needs is in the prompt), unless `verifyProviderId` names an API provider, which is cheaper and faster.

**With specialist passes**, the check runs once on the merged findings, after the passes, the same way.

**Why on by default.** It costs one small call (a few more with lookups), and only on reviews that have a finding to check, while a false major costs a REQUEST_CHANGES in verdict mode and a misleading "major" in comment mode. Turn it off with `verifyFindings: false`, or narrow it with `verifyScope: "serious"`. Reviews with nothing in scope never make the extra call.

## Proving findings

A quoted line is good evidence, but a failing test is better. With `proveFindings` on, the reviewer tries to prove serious bugs by running a test against the PR head. It is off by default. Turn it on under Reviews → Reviewers → Execution and verification → **Prove findings with a test**. It runs after the [double-check](#double-checking-serious-findings) and before posting:

```
  └ Locus  📝 Left 2 comments on acme/api#482. Token refresh can race with logout.
           🟠 #1 major · bug · ✅ reproduced · `src/auth/refresh.ts:42`
           Refresh runs after logout clears the session…
           2. minor _performance_ `src/http/retry.ts:18-20` Retries 401s with no backoff.
           claude-opus-5-5 · … · verified 1 · reproduced 1 of 1 finding · existing tests pass
```

```json
"proveFindings": {
  "enabled": true,
  "maxFindings": 3,
  "runExistingTests": true,
  "timeoutSec": 300,
  "image": "",
  "installDependencies": false
}
```

1. **Which findings.** Blocker and major findings in the `bug` category, or with no category, most serious first, at most `maxFindings` (1–5, default 3). Security, performance and other categories are left alone.
2. **The sandbox.** The clone is copied to `review-prove-*` next to it, so the same [clean-up](what-it-checks.md#clean-up) sweeps it after a crash. The copy is mounted into a Docker container started with no network and no credentials (see [Security](operations.md#security)). The image is `image`, by default the Locus agent image (`locus/agent`, with Node and Python). It must already be on the machine: the prover doesn't pull it, and without it the review notes `not proved: the image … isn't on this machine`. Without Docker the note is `not proved: no Docker`. Either way the review posts as usual.
3. **Dependencies.** The container has no network, so it has only what the image has. With `installDependencies`, the lockfile at the repo root is installed first in a separate container that has network but runs no package scripts: `npm ci --ignore-scripts` (or pnpm or yarn), `go mod download`, `cargo fetch`. Packages that need their install scripts to work won't. Python dependencies aren't installed, because installing them can run the package's own setup code.
4. **The prover.** The same provider and model as the review, through the same lookup loop. Each finding gets the review's read-only tools plus two more:
   - `write_test` creates a new file in the copy. Paths must look like a test (`*.test.ts`, `*_test.go`, `test_*.py`, or under `tests/`, `spec/` or `__tests__/`), at most 3 per finding. It can't edit existing files.
   - `run_test` runs one command line that starts with a test runner or build tool (`npx`, `npm`, `vitest`, `jest`, `pytest`, `python3`, `go`, `cargo`, `mvn`, `gradle`, `dotnet`, `bundle`, `make` and similar), from an optional folder inside the repo. Each run is limited to 3 minutes and to what is left of `timeoutSec`.
   The prover has 12 rounds and `timeoutSec` seconds (60–900, default 300) per finding. It answers `reproduced`, `not_reproduced` or `inconclusive`.
5. **Checked against what ran.** The server keeps every run's exit code. "Reproduced" counts only when the server saw that command fail (not time out) and the prover wrote the test it names. "Not reproduced" counts only when the server saw that command pass. Any other answer counts as `inconclusive`, and the trace says why ("claimed reproduced, but the test run passed").
6. **What changes.**
   - **Reproduced.** The finding becomes `high` confidence and is tagged **✅ reproduced** in Slack and on the PR. On GitHub and GitLab, its inline comment gets the test and the command in a collapsed "Failing test" block. In the review body, and on other forges, the test goes in a plain code block.
   - **Not reproduced.** The finding drops one confidence level. The prover alone never drops a finding, since a test that passes can still miss the problem.
   - **Inconclusive.** Nothing changes.
   The findings are then ranked and numbered again.
7. **Existing tests** (`runExistingTests`, on by default with `proveFindings`). One more task, with `run_test` but no `write_test`, runs the existing tests for the changed files and reports which fail. A failure becomes a finding only when two things hold: the server saw the run fail, and the prover tied the failure to a line in a file this PR changes. That finding is a major `bug` at `high` confidence, tagged ✅ reproduced, with the failing run's output. Failures that look environmental or unrelated are only noted on the usage line ("existing tests: 2 failing, none tied to this change").
8. **Fix.** When **fix #n** (or the Fix button) picks a reproduced finding, the fix agent's prompt includes that test, its path and its command. The agent is told to add the test, make it pass and keep it.

**Cost and limits.** Each finding costs about one review with lookups. The tokens go to the review's usage, cost and budget ledger, and `maxCostUsd` covers the review, the double-check and the prover together. Once the cap is reached, the remaining findings are skipped ("1 finding skipped at the cost cap"). A CLI agent reviewer doesn't prove findings (`not proved: needs an API model`), and neither does a review without a clone. The prover never fails a review.

**Runs and trace.** The run records `prove`: `{ tried, reproduced, notReproduced, inconclusive, skipped?, existingTests?, model }`. Each finding keeps its `proof`, and a reproduced test is kept with the PR's findings for **fix**. The trace shows each attempt's prompt, every write and run with its exit code, and the outcome. A [benchmark](#benchmark) or shadow can turn it on for one run with `override: { "proveFindings": { "enabled": true } }`. `.locus/review.yml` can't turn it on.

## Accuracy

Each reviewer keeps a compact ledger in the state file: one bucket per UTC day for the last 90 days, holding counts only. Reviews, failures and answers; findings posted by severity; dismissals by reason (false positive, by design, won't fix) and severity; earlier findings a follow-up found resolved; findings the double-check rejected or downgraded; 👍 / 👎 changes on final replies; tokens and estimated cost. The same events for single findings are also counted by category (`byCategory`, with `none` for findings without one) and by confidence (`byConfidence`, a finding without one counts as `medium`): posted, dismissed by reason, resolved, and per-finding 👍 / 👎, which are also kept by severity (`findingVotes`). Dry runs aren't counted. Dismissals, resolutions and votes count on the day they happen. State files from before these counts read as having none, and the counts start with the first review after the upgrade.

Reviews → Reviewers shows an **Accuracy** section on each reviewer card for the last 30 days:

- findings posted, and how many were double-checked and dropped or downgraded
- **precision per severity**: 1 − false-positive dismissals ÷ findings posted. It's an upper bound: a wrong finding nobody dismissed still counts as right. "By design" and "won't fix" don't count against it.
- dismissals by reason
- **resolve rate**: earlier findings a follow-up found fixed ÷ findings posted
- **missed**: people's inline comments on reviewed PRs that no finding matched (with `learnFromMisses`), shown when there are any
- **by category** and **by confidence**: a table each with findings posted, false positives, precision (the same upper bound as per severity), fixed (and the fix rate, fixed ÷ posted) and per-finding 👍 / 👎, plus the per-finding vote totals by severity. A category whose precision is under 70% over at least 10 findings posted gets a one-line hint to add it to `skipCategories`; likewise `medium` (suggesting `minConfidence: high`) or else `low` (suggesting `minConfidence: medium`). Neither setting drops a blocker.
- **spend per week**: estimated cost over the days the reviewer has data in the window. Less than a week of data shows the actual spend so far rather than stretching it to a week. Runs on a model with no known price add tokens but no cost.

The derivation is `summarizeSlackReviewStats` in `packages/shared/src/models/slackReviewStats.ts`; the summary has `byCategory` and `byConfidence` (each `{ posted, dismissed, resolved, up, down, precision?, fixRate? }`) and `findingVotes` (`{ up, down, bySeverity }`), and the hints come from `slackReviewAccuracyHints`. `GET /api/slack/reviewers/:id/stats?days=30` returns it for 1–90 days, and `GET /api/slack/reviewers/runs` includes the 30-day summary per reviewer as `stats`.

### Precision range and unacknowledged findings

The precision above is an upper bound: a finding nobody dismissed counts as right. To bracket it, the ledger also counts **unacknowledged** findings. When a reviewed PR merges or closes, each of its last review's findings that nobody rated (👍 / 👎 at that head), dismissed or fixed counts as unacknowledged, by severity, category and confidence.

The **floor** treats every unacknowledged finding as wrong: 1 − (false positives + unacknowledged) ÷ findings posted. Settings → Accuracy shows **Precision** as a range, floor to upper bound. A wide range means most findings go unrated, so neither number is worth much yet. The stats have `unacknowledged`, `unacknowledgedTotal` and `precisionFloor`, and each `byCategory` / `byConfidence` row has `unacknowledged` and `precisionFloor`.

### Spot checks

Ratings come from findings people felt strongly about. Spot checks add a random sample. With the [daily digest](in-slack.md#digest-and-nudges) on, each digest ends with up to `digest.spotChecks` findings (default 2, 0 turns it off, at most 5), picked at random from reviews of the last 7 days that nobody has rated yet. There is at most one finding per PR, and never one already asked about:

```
*Spot check.* Was this finding right? Reply `#N 👍` or `#N 👎` in its review thread. …
• acme/api#12 #2 (major) `src/auth/refresh.ts:42`: Refresh runs after logout clears the session
```

The pick is seeded by the reviewer and the day, so a restart doesn't re-roll it. A 👍 / 👎 on a spot-checked finding counts as a normal vote and also in `spotChecks` (`asked`, `up`, `down`). Settings → Accuracy shows a **Spot checks** tile once any were asked, with their own precision: up ÷ (up + down), the least biased number here.

### Suggestions

Some checks are off by default because they cost more or need setup. Once a reviewer has 10 reviews in the window, Settings → Accuracy suggests one when what the reviews saw calls for it. Each suggestion needs its signal in at least 20% of reviews, and at least 3 times:

| Signal | Suggests |
| --- | --- |
| CI was failing on the PR head | [Why CI failed](what-it-checks.md#why-ci-failed) (`ciContext`, `ciFailures`) |
| The diff went over the token budget | Review large PRs in parts (`splitLargePrs`) |
| UI files changed (`.tsx`, `.vue`, `.css`, …) | [Visual check](what-it-checks.md#visual-check) |
| The diff changed an exported function, class or type (outside tests) | [Docs drift](what-it-checks.md#docs-drift) |

**Turn on** saves the change, which the settings change log records like any other. **Hide** adds the suggestion's id to the reviewer's `hiddenTips` (at most 20), so it isn't suggested again. The digest mentions one suggestion at most, and the same one at most once a week. The suggestions come with `GET /api/slack/reviewers/:id/stats` as `recommendations`.

### Applying hints and auto-tune

Each hint is also structured: `{ kind: "skipCategory" | "minConfidence", value, reason, evidence: { days, posted, falsePositives, precision } }`, where `reason` is the same text as before (`slackReviewAccuracyHintList`). Hints the reviewer already follows aren't shown. Each has an **Apply** button: Locus saves the reviewer, adds the category to `skipCategories` or raises `minConfidence` in the saved config (the same file `PUT /api/config` writes), and logs the change.

**Auto-tune** (`autoTune`) sets what happens without you:

- `off` (default): hints only.
- `suggest`: Settings also shows the change auto-tune would make next, and why it is held back if it is.
- `apply`: after a live review, Locus applies at most one hint per reviewer per 7 days.

Auto-tune is deliberately narrower than the hints. It acts only on a hint under 60% precision (the hint shows under 70%, so a reviewer hovering near the line doesn't flip back and forth), over at least 10 findings posted in the last 30 days, and picks the worst one. It never skips `bug` or `security` findings, never drops a blocker (neither setting does), and only ever tightens: it never removes a category or lowers `minConfidence`. A change you revert is left alone for 30 days.

Every change, by hand or by auto-tune, is logged in the reviewer's state (`tuneLog`, newest first, at most 20) with who (`settings` or `auto-tune`), when, what (`kind`, `value`, and the previous `minConfidence` as `from`), and the evidence it was based on. Settings → Accuracy lists the log with **Revert**, which undoes that one change in the saved config when the setting still holds it (409 otherwise) and marks the entry reverted. `GET /api/slack/reviewers/:id/stats` returns the log, open hints, mode and plan as `tuning`. A desktop draft opened before an automatic change can still overwrite it when saved, like any concurrent edit of the config. Auto-tune applies to the reviewer's own settings only, not to `repoOverrides`. The rules are `planSlackReviewAutoTune` in `packages/shared/src/models/slackReviewTune.ts`; the server side is `apps/server/src/slack/reviewerAutoTune.ts`.

## Rule suggestions

Accuracy hints tune the reviewer; rule suggestions tune the codebase. When reviews keep confirming the same problem on different PRs of a repo, the cheapest review comment is one nobody has to make again, so with `ruleSuggestions` on (off by default; Reviews → Reviewers → Accuracy → **Suggest rules for recurring findings**) the reviewer drafts a rule that would catch it without a review.

1. **What counts as confirmed.** A finding a follow-up review found fixed (noted when it happens), a finding people voted 👍 on in the thread with no 👎 and no dismissal, and the remembered fixes of [learning from fixes](in-slack.md#in-the-thread). Dismissed and 👎 findings never count. Kept per reviewer (at most 400, 180 days).
2. **Recurring.** Once a day per reviewer, after a live review (like auto-tune), or with **Check now**, confirmed findings from the last `windowDays` (default 60) are grouped per repo, without a model: same category, and similar wording (at least two shared content words, 30% overlap) or the same code line. A group seen on at least `minOccurrences` different PRs (default 3) is a recurring finding. A group whose findings were mostly proposed before is left alone, so each problem is proposed once even as more examples come in.
3. **Drafted.** One small model call per recurring finding (at most 2 a run, 800 output tokens, the reviewer's model, counted in its budget) with up to 5 examples. It answers in JSON with the first kind from `kinds` that can express the rule: `semgrep` (languages, a pattern or patterns, message, severity), `eslint` (an AST selector and message for `no-restricted-syntax`, config only, no plugin code) or `review-md` (one imperative sentence). Locus checks the fields and writes the file itself: every YAML scalar is quoted, so the Semgrep file always parses. A Semgrep or ESLint draft that doesn't hold falls back to a REVIEW.md bullet when `review-md` is allowed, else it is dropped.
4. **Proposed.** With `postInChannel` (default on) the draft is posted in the reviewer's channel as **Rule suggestion r3**, with the examples and the rule. Anyone who may ask for reviews (anyone with `slackCommands: "everyone"`) can say `@Locus add rule r3` in the channel or `@Locus add it` in that post's thread, or `@Locus dismiss rule r3` / `dismiss it`. Settings lists every suggestion with **Add (open PR)** and **Dismiss**.
5. **Added.** Through the same forge path as [Promote dismissals into REVIEW.md](in-slack.md#promote-dismissals-into-reviewmd): a branch `locus/review-rule-<slug>`, one file committed, a PR opened. A `review-md` rule becomes a bullet in REVIEW.md's `## Rules learned from recurring review findings` section (sorted, once each), which the reviewer then reads as a repo guideline. A `semgrep` rule becomes `.semgrep/locus-<slug>.yml`; wire it into CI to enforce it. An `eslint` rule becomes a REVIEW.md bullet with the config entry, and the PR body shows it to paste into your ESLint config: Locus never edits lint configs. Adding from Settings also says so in the suggestion's thread.

Nothing is committed without someone adding it, and a dismissed suggestion isn't drafted again. Rules are drafted per repo, and only for repos on GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps can they be added. The [Gardener](../codebase.md#gardener) does the same job by hand inside a repo, as an agent; rule suggestions work from the reviewer's own record. Pure parts are `packages/shared/src/models/slackReviewRules.ts`; the server side is `apps/server/src/slack/reviewerRules.ts`. `GET /api/slack/reviewers/:id/rules` lists suggestions; `POST …/rules/run` checks now; `POST …/rules/:rule/add` and `…/rules/:rule/dismiss` decide one.

## Benchmark

Accuracy only bounds precision from above and says nothing about what the reviewer missed. A benchmark replays a fixed set of past PRs through the reviewer as dry runs and scores what it finds against what people found, so a prompt, model or severity change can be measured before it is saved.

Reviews → Reviewers → **Benchmark** on each reviewer card:

1. **Build a set.** Name a repo (`acme/api`, or its URL) and how many merged PRs to add (1–20), or paste PR links. Locus reads each PR and keeps it when it has human inline review comments or a later bug (below). Pick a set to add more cases to it. **Only PRs that later broke** (`bugsOnly`) keeps only PRs with a later bug. At most 50 cases per set and 10 sets per reviewer.
2. **Run it.** **Run benchmark** reviews every case on the reviewer's saved settings. **Try different settings** runs with an edited prompt or model without saving them. **Max $** stops starting cases once the run's estimated spend reaches it. A run in progress shows how many cases are done, and **Cancel** stops it.
3. **Read and compare.** Each run shows recall, the precision proxy, findings, cost and time. Click a run for its cases (what each found and missed, and matches by severity, and by category when findings carry one). Pick runs as A and B and **Compare A → B** for each metric's change and the expected findings each case newly found or newly missed.

**Cases.** A case is a PR pinned to a base and head commit, with its expected findings. Each expected finding has a path, an optional line or line range, a note, and a source:

- `human-comment`: an inline review comment by a person. Comments by bots (`name[bot]`, `name-bot`, `github-actions`, `dependabot`, `renovate` and similar), the PR author, the forge account Locus posts as, and Locus findings don't count. Replies on the same line are folded into the first comment's note. Comments on removed lines (the left side) are left out.
- `later-fix`: a change pushed after the review. See below.
- `later-bug`: a revert of the PR, or a bug fix on the base branch that changed lines the PR added, after it merged. See below.
- `manual`: added by hand through the API.

Settings labels them Human comment, Later fix, Later bug and Manual.

The head is the commit of the earliest human inline comment (the forge's commit id for the comment, or else the last commit dated at or before it); only comments made on that commit become expected findings. The base is the parent of the PR's first commit. Both are stored with the case, so every run reviews the same diff even after the PR merges or its branch moves on. Remove a case or an expected finding from the set's case list, or edit them through the API.

**Later fixes.** For up to 10 commits pushed after the reviewed head (merge commits skipped), Locus reads what each commit changed in its parent. A changed range within 5 lines of a human comment on the same file marks that comment as fixed by the commit (`fixedBy`) instead of adding a finding. A changed range elsewhere adds a `later-fix` finding only when the commit message looks like a fix (`fix`, `fixes`, `fixed`, `address review` / `address comments`, `review feedback`, `per review`, `nit`) and the file is one the reviewed diff changed, at most 10 per case. Line numbers come from the fix commit's parent, so they drift if other commits landed between the reviewed head and the fix. This is a signal, not ground truth; remove the ones that aren't real.

**Later bugs.** Review comments say what people noticed; reverts and hotfixes say what got through. For each merged PR, Locus lists the commits on its base branch in the 30 days after the merge (at most 100, GitHub's commit list, one call) and keeps:

- a **revert**: a commit whose subject is `Revert "<PR title>"` (a trailing ` (#n)` ignored) or quotes a subject naming `#<PR number>`, or whose message says `This reverts commit <sha>` for the PR's merge commit or one of its commits. A revert says the PR was wrong, not where: it adds one line-less `later-bug` finding per file of the reviewed diff (most added lines first, at most 3), noted `Reverted later by <sha7>: "<subject>"`.
- a **bug fix**: a non-merge, non-revert commit whose message says `fix` / `fixes` / `fixed` / `fixing`, `hotfix`, `regression`, `bug` / `bugs` / `bugfix`, and whose diff removes or changes a line the PR added (compared with the PR's final diff, file by file): the same text (whitespace collapsed, 8+ characters with a letter or digit), or a changed range within 1 line of an added one. The PR's own commits (rebase merges put them on the branch) and its merge commit are skipped. Each PR line a fix touched is looked up by text in the reviewed diff, lines within 5 of each other are grouped, and each group adds a `later-bug` finding noted `Fixed later on the base branch by <sha7>: "<subject>"`, with `fixedBy`. Line numbers drift when other commits changed the file before the fix, so the text match is the stronger signal.

Only the first 5 matching commits per PR are diffed, and at most 40 commit diffs per build, so a build of 20 PRs costs at most about 20 + 40 extra calls. At most 10 later bugs per case. A PR with no human comments but with a later bug becomes a case reviewed at its merged head (base = the parent of its first commit), so the reviewer sees the code that shipped. Without human comments, a later bug on a line the reviewed head didn't have is dropped. This is a heuristic: a "fix" that touched a PR's line may fix something else. Remove the ones that aren't real. The heuristics are `isSlackBenchmarkRevertOf`, `isSlackBenchmarkBugFixCommit`, `slackLaterBugHits` and `slackBenchmarkExpectedFromBugs` in `packages/shared/src/models/slackReviewBenchmarkBugs.ts`; the forge side is `apps/server/src/slack/reviewBenchmarkBugs.ts`.

**What a run does.** Each case is a dry run of the reviewer at the case's commits: the diff from base to head, the PR's title and description, the reviewer's prompt, path instructions, skills, repo guidelines and remembered dismissals, and the clone at the head when `cloneRepo` is on. The PR's comments and CI aren't sent (the comments are the answers, and CI ran on another commit), nor are earlier findings or dismissals of that PR. Nothing is posted to Slack or the PR, and runs don't appear in Recent reviews or the Accuracy ledger. Each case has a trace like any review. Cases run one at a time, or up to the reviewer's `maxConcurrentReviews`, in the same slots as its live reviews. Tokens go to the daily spend ledger under the reviewer, like any review. Before each case starts, Locus checks the global daily spend and token caps (Settings → Advanced → Budgets) and the run's `maxUsd`; when one is reached the run stops with the remaining cases skipped. A case already running when a cap is reached, or when the run is cancelled, finishes and is kept. Only one run per set at a time.

**Scoring.** A finding matches an expected finding on the same path when their lines are within 5 of each other. Ranges (an expected `startLine`, or a finding's `startLine` where the output contract has one) are measured between their nearest ends, so overlapping ranges always match. An expected finding without a line matches any finding in its file. Matching is many-to-many.

- **Recall**: expected findings some finding matched ÷ expected findings, also per source (`bySource`). Recall on `later-bug` findings is reported on its own as `bugRecall` ("missed bugs found"), and is a compare metric.
- **Precision (proxy)**: findings that matched an expected finding ÷ findings, overall, per severity, and per `category` when findings carry one. It is a proxy, not precision: people don't comment on everything, so an unmatched finding may still be right. Compare it between runs of the same set rather than reading it as a rate of wrong findings.
- Only cases that ran to the end count. Failed cases (an unreadable diff, a model error, a skip) are reported apart, so a failure doesn't read as a miss.

Each run keeps the expected findings it was scored against, so editing a case later doesn't change old scores. The derivation is `scoreSlackBenchmarkRun` and `compareSlackBenchmarkRuns` in `packages/shared/src/models/slackReviewBenchmark.ts`.

**Limits.** Building from history needs a forge that reports which commit each inline comment was made on and can diff two commits. Each forge supplies a PR's review history through its own adapter (`reviewHistory` in `apps/server/src/git/forgeAdapter.ts`):

| Forge | Build from history | What is read |
| --- | --- | --- |
| GitHub | Yes | The first 100 review comments and 50 commits of the PR. The base is the first commit's parent. |
| GitLab | Yes | The first 100 discussions and 100 commits of the merge request. A diff note's `head_sha` is the commit it was made on, replies take the first note's position, and a note on a removed line counts as the left side. The base is the first commit's parent, or the merge request's `diff_refs.base_sha` when it has 100 commits or more. |
| Bitbucket Cloud | Yes | The first 100 comments and 100 commits of the PR. Bitbucket doesn't say which commit a comment was made on, so the head is the last commit dated at or before the earliest human comment. Replies take their parent's file and line; a comment with only `inline.from` is on a removed line. The base is the first commit's parent. |
| Gitea, Forgejo | Yes | The comments of the PR's first 20 reviews that have any, and 50 commits. A comment's `commit_id` is the commit it was made on, `position` its line (`original_position` alone: a removed line). The base is the first commit's parent. Diffs come from the compare API, whose commits list their files; each file is read at both commits and diffed (first 50 files). Servers whose compare API doesn't list files can't build cases. |
| Azure DevOps | Yes | The PR's threads, iterations and first 100 commits. A file thread's iteration (`secondComparingIteration`) gives the commit it was made on (that iteration's head) and its `threadContext` the line. The base is the first iteration's merge base. Diffs come from `diffs/commits`, each file read at both commits and diffed (first 50 files). |

A repo build looks only at the PRs the forge lists at once (the latest 30 on GitHub and GitLab, 50 on Azure DevOps), merged ones newest first.

Later bugs also need the forge to list a branch's commits (`listCommits`, GitHub today; another forge adds it in its adapter); elsewhere a `bugsOnly` build skips every PR with "this forge can't list the base branch's commits".

### Accuracy watch

A benchmark only helps when someone runs it. The accuracy watch (`accuracyWatch`) runs it for you and says when the reviewer gets worse. It is set at the top of Reviews → Reviewers → **Benchmark**:

- **Schedule** (`cadence`: `off` by default, `daily` or `weekly`). The first run starts on the next poll after the watch is turned on, then once a day or week. The time of the last scheduled run is saved with the reviewer's state, so a restart doesn't start another.
- **Also run after prompt or model changes** (`onChange`, on by default). The watch notes the reviewer's prompt, model and check model (with their providers) on each poll. About 10 minutes after one last changed, it runs once, so a few edits in a row cost one run. Changes are noticed by polling, not on save, and only while the reviewer is enabled with a channel.
- **Warn on a drop of** (`dropPoints`, default 10, 1–50). Percentage points.

Each watch run is an ordinary benchmark run of the reviewer's saved settings on its most recently changed set with cases, labelled "Accuracy watch" (or "Accuracy watch (after a change)"), so it shows in the set's runs and can be compared like any other. When it finishes, its recall and precision proxy are compared with the previous finished watch run of the same set. A drop of at least `dropPoints` in either is posted to the reviewer's channel once, as the reviewer's `postAs` identity, and added at the end of the next [digest](in-slack.md#digest-and-nudges) (posted even when no PR is open). Settings lists the last 5 watch runs, with their scores, drops, and why one was skipped or failed.

A run is skipped, and recorded with the reason, when the global daily spend or token cap is reached, when the reviewer has no benchmark cases, or when the set is already running. A run that a budget cap stopped part-way, or that no case finished, is recorded but not compared. With the watch on and no cases, the [health check](setup.md#health-check) warns. The watch runs no more than one run per reviewer at a time; each run costs what a benchmark run of that set costs. The timing and comparison are in `packages/shared/src/models/slackReviewAccuracyWatch.ts`, and the glue in `apps/server/src/slack/reviewAccuracyWatch.ts`.

### Built-in reviewer eval

The benchmark and the accuracy watch measure one installation's reviewer on its own PRs. The built-in eval measures the reviewer as shipped, so a change to the review prompt, the defaults or the settling rules shows up in CI before it reaches anyone.

It is a fixed set of small made-up PRs in `apps/server/src/evals/reviewerEvalCases.ts`: some carry one planted bug each (a missing auth check, SQL injection, a missing `await`, an inverted comparison, a leaked response body, …) and some carry none, including the corrected version of a bug case, so every finding on them counts against the precision proxy. Each is reviewed as a dry run on the default reviewer settings, diff only (no clone), and scored like a benchmark run (`apps/server/src/evals/reviewerEval.ts`).

- **Every CI run:** `reviewerEval.test.ts` runs the eval with a scripted model. It checks that each planted bug sits on one added line the reviewer can comment on, that the pipeline accepts every case, and that the scoring adds up.
- **Weekly, with a model:** `benchmark.yml` runs `apps/server/bench/reviewerEvalCi.ts` on the benchmark's provider and model, uploads `reviewer-eval-run.json`, and fails when recall or the precision proxy drops more than `maxDrop` below `apps/server/bench/reviewer-eval-baseline.json`. Run it locally with `LOCUS_BENCH_API_KEY=… npx tsx apps/server/bench/reviewerEvalCi.ts --provider anthropic --model <id>`, and `--case <id,…>` for a few cases.

Add a case when the reviewer misses a kind of bug it should catch. Name the planted line by its text (`contains`), not its number; the test fails unless exactly one added line matches.

## Outcome watch

Review comments and votes say what people thought of a review. What happened after the merge says whether it was right. With **Watch what happens after merge** on (`outcomeWatch.enabled`, off by default; Settings → In the thread), a PR the reviewer reviewed to the end is watched for `days` days (default 14, 1–60) once its thread watch sees it merged (so the PR must merge while its review thread is still [watched](when-it-reviews.md#re-review-after-feedback): within 7 days of its last review, with a thread reply option such as re-review on):

- **Reverts and bug fixes** (`commits`, on by default). The base branch's commits since the merge are read with the same heuristics as the benchmark's [later bugs](#benchmark): a revert of the PR, or a commit whose message says `fix`, `hotfix`, `regression` or `bug` and whose diff removes, changes or writes next to a line the PR added. Needs a forge that lists commits (GitHub).
- **New Sentry issues** (`sentry`, on by default). Unresolved issues first seen after the merge with a stack frame in a file the PR changed (`firstSeen:>` added to the [production context](what-it-checks.md#production-context) search, the same projects per repo), read with the Sentry account in Settings → Integrations. At most 3 per check.

**Caught or missed.** Each outcome is matched against the review's findings the way benchmark scoring matches: the same file and lines within 5 of each other, or the same file alone when the outcome has no line (a revert, which points at the files the PR added most lines to, or a Sentry issue). A match with a numbered finding is *caught* as that finding, a match with a dismissed finding is *caught* but dismissed, and anything else is *missed*.

**What it does with them.**

- **In the thread** (`postInThread`, on by default), one line per outcome, once:

  ```
  └ Locus  ↩️ acme/api#482 was reverted 3 days after merge (`e1f2a3b` "Revert "Refresh tokens""). The review flagged this as #1 (caught).
  └ Locus  🩹 A fix landed on the base branch 2 days after merge in `src/http/retry.ts:18` (`9c8d7e6` "Fix retry storm"). The review didn't flag it (missed).
  ```

- **In Accuracy**, an **After merge** tile counts caught and missed over the window (`escaped` in the ledger and in `GET …/stats`).
- **In the benchmark** (`addToBenchmark`, on by default), each miss is added to a set named **Escaped bugs** (made on first use) as a case on that PR, from the parent of its first commit to its merged head, expecting the bug's lines (or the file, for a Sentry issue). Later misses on the same PR are merged into its case. Benchmark runs and the [accuracy watch](#accuracy-watch) then score the reviewer against bugs that really shipped.

**Cost and limits.** No model call. Each watched PR is checked at most every 6 hours, at most 3 PRs per reviewer per poll: one PR read, one commit listing, at most 5 fix-commit diffs and up to 3 Sentry searches. At most 100 merged PRs are watched per reviewer (the oldest are dropped), each outcome is reported once, and the last 200 outcomes are kept in the reviewer's state. With the watch on and neither a commit listing nor a Sentry account, the [health check](setup.md#health-check) notes it. The pure parts are in `packages/shared/src/models/slackReviewOutcomes.ts`, and the glue in `apps/server/src/slack/reviewerOutcomes.ts`.

## Shadow mode

A benchmark measures a change on old PRs. Shadow mode measures it on the PRs the reviewer is reviewing now, without posting anything: each reviewer can have up to two **shadows**, alternative settings (another model, an edited prompt, a different floor or double-check, any key a benchmark override takes) that review the same PR after each live review.

Reviews → Reviewers → **Shadow** on each reviewer card: add a shadow, name it, choose a different model or prompt, the share of live reviews to shadow (`sampleRate`), and a daily limit in dollars (`maxUsdPerDay`). Changes save with the reviewer.

**When a shadow runs.** After a live review that ran to the end (approved, commented, changes requested or clean; not dry runs, benchmark cases, skips or failures), each shadow sampled for it reviews the same PR at the same head as a pinned dry run of the whole PR (base to head): nothing is posted to Slack or the PR, and nothing goes to Recent reviews or the Accuracy ledger. Each run has a trace. Shadow runs wait in a small queue per reviewer (at most 10, in memory, so a restart drops it) and start one at a time in their own lane, only while the reviewer has no live review or answer queued or running, so a live review never waits for one. A shadow run is skipped, and recorded as skipped with the reason, when it isn't sampled, the queue is full, it waited more than 6 hours, the shadow's spend today (UTC, from its recorded runs) has reached `maxUsdPerDay`, the global daily spend or token cap is reached, or the PR's base commit can't be read. Tokens go to the daily spend ledger under the reviewer.

**Scoring.** Each live review with shadows gets a record: both sides' findings (path, line, severity, category, confidence, a short excerpt), tokens and cost. Later, the record collects what happened to the live findings: false-positive, by-design and won't-fix dismissals, findings a follow-up found resolved, and per-finding 👍 / 👎. While the reviewer is idle, Locus also re-reads the PR's inline comments (at most 2 PRs every 10 minutes, each at most once a day, for 14 days after the review) and keeps the ones by people (not bots, the PR author, the forge account Locus posts as, or Locus findings) made after that review and before the next review of the same PR.

For each window (7 and 30 days), each side gets:

- **findings**
- **matched comments**: human inline comments with a finding on the same path within 5 lines, ÷ human comments. A recall proxy: it counts what people noticed that the review also noticed.
- **false positives** and **fixed**: findings at the place of a false-positive dismissal or of a finding later found fixed. Outcomes are recorded against the live findings, so a shadow finding gets credit for one only when it is at the same place (within 5 lines).
- 👍 / 👎, the same way.
- **cost**.

A shadow is compared only on the records where it ran to the end, with the live side counted over the same records; "Live (all)" covers every record in the window. **Promote** applies a shadow's settings to the reviewer through the normal settings save and removes that shadow. The derivation is `summarizeSlackShadows` in `packages/shared/src/models/slackReviewShadow.ts`; the server side is `apps/server/src/slack/reviewShadows.ts`. `GET /api/slack/reviewers/:id/shadows` returns the summary.
