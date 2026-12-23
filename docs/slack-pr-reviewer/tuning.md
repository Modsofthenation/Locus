# Slack PR reviewer: Tuning it to your code

Part of the [Slack PR reviewer reference](../slack-pr-reviewer.md). On this page: [Instructions per path](#instructions-per-path) · [Settings per repo](#settings-per-repo) · [Token budget](#token-budget) · [Skills](#skills) · [Personas](#personas) · [CLI agents](#cli-agents).

## Token budget

With `cloneRepo` off, one review is one completion: a single API call with no tools, or one run of a CLI agent. With it on (the default), an API model takes a few lookup rounds over a clone first. In order of savings:

1. **No model for triage.** PR links are found with a regex, and only top-level human posts count. Thread replies, bot posts and Locus's own posts are ignored, except a re-review request in a review thread (see [Re-review after feedback](when-it-reviews.md#re-review-after-feedback)).
2. **No backlog.** On first start, or after a channel change, the reviewer primes its cursor to the newest message. It never reviews old posts.
3. **Once per head SHA.** Posting the same PR again replies "already reviewed at `abc1234`" without a model call. After new commits it reviews again (turn this off with `rereviewOnNewCommits: false`).
4. **Skip before spending.** Closed PRs, drafts (`skipDrafts`), PRs the author opted out (`skipLabels`, `[skip review]`), repos outside `repos`, PRs into branches outside `baseBranches`, posts from people outside `allowedRequesters`, and PRs that only touch ignored files never reach the model. See [Opting out and scoping](when-it-reviews.md#opting-out-and-scoping).
5. **Diff compaction.** These files are dropped:
   - lockfiles, build output, vendored code, snapshots, source maps, minified files, media and fonts (`DEFAULT_REVIEW_IGNORE_GLOBS`)
   - your extra `ignorePaths`

   Deleted files show as one line. Unchanged lines are trimmed to `contextLines` around each change. Each file is capped at `maxFileChars`, and the whole diff at `maxDiffChars`. Files over budget are listed by name with `+/-` counts, and the model is told the review is partial.
6. **No container or agent catalog.** The diff comes from the forge API (`ForgeClient.getPull`). With `cloneRepo` on (the default) the model also gets four read-only tools over a shallow clone, for at most `maxToolRounds` rounds. This is the biggest cost after the diff itself; see [Checking beyond the diff](what-it-checks.md#checking-beyond-the-diff). With it off there are no tools at all.
7. **Cache-friendly prompt.** The system prompt is the fixed output contract, then one note on what the model can see (the clone and its tools, the clone as a CLI agent's folder, or the diff only), then your `prompt`, so it is byte-stable for a given reviewer. Providers that cache prefixes reuse it. The usage line shows cached tokens.
8. **Small output.** The model returns JSON (verdict, two-sentence summary, at most `maxComments` findings), capped at `maxOutputTokens`.
9. **One review at a time per reviewer, unless you ask for more.** A burst of links in a channel queues up instead of fanning out, and each queued link gets a "Queued … behind 2 reviews" reply so it doesn't look stuck. `maxConcurrentReviews` (1–4, default 1, Settings → **Reviews at once**) lets a reviewer run that many reviews in parallel. Two reviews of the same PR never run at once, and a link waiting for its PR doesn't hold up others. Answers to thread questions share the same slots. Different reviewers have their own queues, so a busy channel doesn't hold up another one. Spend is recorded in the daily budget ledger (`slack-reviewer:<id>`) as each review finishes, so the global caps in Settings → Budgets apply; reviews running in parallel each add their own spend.
10. **Only the new commits on a follow-up.** See [Re-review after feedback](when-it-reviews.md#re-review-after-feedback).
11. **A cost cap per review.** With `maxCostUsd` set, a review whose estimated spend reaches it stops reading the checkout and answers with what it has. The usage line says `stopped reading at the $0.50 cost cap`. It needs a known price for the model (Settings → Providers), and it can't stop a single API call that is already running, so one review can go a little over. A CLI agent runs as one long call, so instead the run is stopped when the usage it reports while running reaches the cap, and the review fails with "reached the $0.50 cost cap before it answered". That only works for CLIs that report usage as they go; others are bounded by their time limit alone.

12. **Large PRs in parts, if you want them** (`splitLargePrs`, off by default). A PR whose diff doesn't fit the budget is normally reviewed in part, with the rest listed by name. With this on it is reviewed in up to 12 parts, each a full model call (with its own lookup rounds), told which files the other parts cover. Each part's summary and comment count is posted in the Slack thread as it finishes (the `partDone` status line), and the final reply lists every part's summary on its own line. With **Post each part's comments as it finishes** on (`postPartFindings`, off by default), each part's line also lists the comments that part found, so feedback arrives in the thread part by part instead of only at the end. Those comments haven't been verified, merged or ranked yet. The final reply still lists the merged, numbered comments that "won't fix #n" refers to, and the PR review is still posted once at the end. With **Post a partial review when a part fails** on (`partialReviews`, off by default), a part whose model call still fails after its retry no longer fails the whole review: the thread says ":warning: acme/api#7 part 3 of 5 failed (…). Carrying on with the other parts", the rest carry on, and the final reply and PR review lead with "*Partial review*: part 3 of 5 failed (…), so `src/b.ts`, `src/c.ts` weren't reviewed. Reply *retry* in this thread to review them". A partial review never approves, and leaves the [merge gate](setup.md#merge-gate) pending (failed with `failOnError`). The missed files are remembered: **retry** at the same commit reviews only those files, and the next review after new commits sends them whole along with what changed (with `incrementalRereview`, on by default; without it the whole PR is reviewed again). If every part fails, the review fails as before. Without the option, see [Picking up after a failed run](when-it-reviews.md#picking-up-after-a-failed-run). Parts keep related files together: files are grouped by folder (a `__tests__`, `test`, `tests` or `spec` folder counts as its parent, so tests go with the code they test), and a new part starts when the next folder doesn't fit. A folder bigger than one part is split file by file. If grouping would need more than 12 parts, files are packed tightly in path order instead, and anything still left over is listed by name. The findings are merged and ranked together (each part may keep `maxComments`, up to 50 in all), the strictest verdict wins, and an earlier finding counts as resolved only if no part says it's still open. Each part costs about one normal review, and the cost cap covers all parts together. For CLI agents it also works with No token limits on, since their prompt is still capped by the command line; for API providers No token limits sends the whole PR in one call and this setting is hidden.

13. **Specialist passes, if you want them** (`specialistPasses`, off by default). Large or risky PRs get up to four extra focused review calls (seven with the opt-in `iac`, `privacy` and `performance`) besides the main one. Each costs about one review. See [Specialist passes](what-it-checks.md#specialist-passes).

14. **Proving findings, if you want it** (`proveFindings`, off by default). Up to `maxFindings` serious bug findings each get a prover run with lookups and test runs in a container, about one review each. See [Proving findings](trusting-findings.md#proving-findings).

Turning on **No token limits** (`unlimitedTokens`) removes the diff caps in step 5 and the output cap in step 8, for teams that would rather pay for complete reviews of big PRs.

The started message shows an estimated token count before the call. The final message shows real usage, cache hits, estimated cost and elapsed time, then the provider's current usage:

- **Agent CLIs that report plan usage** (Claude Code, Codex, Cursor CLI, Kiro): the same windows as the usage meters in Settings → Providers, busiest three, with when the busiest resets. `… · 38s · Kiro: Monthly credits 212/1,000 credits (21%) (resets in 9d)` or `… · Claude Code: 5-hour 23%, Weekly 61% (resets in 3h)`.
- **API providers** have no plan quota to read, and Locus doesn't split spend by provider, so they show Locus's spend today against the daily cap in Settings → Budgets: `· Locus today: $4.10 / $20.00` (no cap: `· Locus today: $4.10`).

It is read once the model call finishes, cached for a minute, and dropped if it takes more than 4 seconds or fails, so it never slows or fails a review. A failure reply (rate limit, quota, bad key) shows it on a line under the reason, since that is when it matters most. Custom templates get it inside `{usage}`, or alone as `{providerUsage}`.

## Instructions per path

`pathPrompts` (Reviews → Reviewers → Triggers and filters → **Instructions per path**) holds up to 20 `{ glob, prompt }` rows, each prompt up to 2,000 characters. When a PR changes a file that matches a glob, that row's text goes with the review as:

```
Extra instructions for files matching `migrations/**`: Check every migration can run on a live table without a long lock.
```

- Globs use the same matcher as `ignorePaths` (`**` crosses folders, a pattern without `/` matches the file name). Files the ignore list drops don't count, so a lockfile-only change never pulls in a row.
- The text goes in the user message, after the other context and before the diff, never in the system prompt, so the cached system prefix stays byte-stable whatever the PR touches.
- It is your text, so it is not fenced as untrusted data.
- `/name` skills in a row are expanded after the rows, the same way as in the review prompt, except skills the review prompt already sends in the system prompt.
- On a follow-up that sends only the new commits, rows still match against the whole PR's files.
- Settings shows roughly how many tokens the rows add when every row matches. The Slack preview's token count is a sample and doesn't change with them.

A row can do more than add text. Each of these is optional, and a row may set one of them with an empty `prompt`:

- `minSeverity`: the floor for findings on files the row matches, in place of the reviewer's. When several matching rows set one, the lowest floor wins (`nit` below `minor`). Findings on other files keep the reviewer's floor. A request option (`include nits`, `blockers only`) replaces every floor for that run.
- `verify: true`: a review that touches a matching file double-checks its findings, even with `verifyFindings` off.
- `model` (and optional `providerId`): a review that touches a matching file runs on this model. The first matching row with a model wins. See [Model routes](#model-routes) for how it ranks against the other ways of picking a model.

```json
{ "glob": "migrations/**", "prompt": "", "minSeverity": "nit", "verify": true, "model": "claude-opus-5-5" }
```

Settings shows these under each row (**Floor**, **Double-check**, provider and model). The rows that apply are listed in the trace, and on the started line when they set a floor, the check or a model.

## Settings per repo

A reviewer can watch several repos with different needs. Three sources change its settings for one PR. They are resolved once per review, in this order, by `resolveEffectiveSlackReviewer` in `packages/shared/src/models/slackReviewerEffective.ts`:

1. **Repo overrides** (`repoOverrides`, Reviews → Reviewers → Per repo and per request → **Settings per repo**). At most 20 rows. Each has `repos` (the same globs as `repos`) and any of: `prompt`, `providerId`, `model`, `minSeverity`, `forgeMode`, `maxComments`, `verifyFindings`, `verifyProviderId`, `verifyModel`, `ignorePaths`, `pathPrompts`, `cloneRepo`, `maxCostUsd`. The first row whose globs match the PR's `owner/repo` applies. Its `prompt` is appended to the reviewer prompt in the system prompt (so the cached prefix is still the same for every PR of that repo); `ignorePaths` and `pathPrompts` are added to the reviewer's; the other fields replace the reviewer's. Settings edits every field but `pathPrompts`, `verifyProviderId` and `verifyModel`, which go in `config.json`.
2. **`.locus/review.yml` in the repo** (`repoConfig`, on by default). See below.
3. **The linked repo's review prompt** (`linkedRepoPrompt`, on by default). When the PR's repo URL matches a repo linked in Settings → Repos that has a **Review prompt** (the one in-app review sessions use), that prompt (at most 8,192 characters) goes with the review as "Review instructions for acme/api from its linked repo settings". It goes in the user message, not the system prompt, like `pathPrompts`, and, like them, it is operator text and isn't fenced.

Then path rules (above), model routes (below) and the request's options (see [Options in the request](when-it-reviews.md#options-in-the-request)) apply.

When anything changed, the trace starts with one note per change ("Repo override acme/web: model claude-opus-5-5, minSeverity major"), the run records them (`effective` in `GET /api/slack/reviewers/runs`), and the started line ends with a short list in the `{config}` placeholder: `_(repo override acme/web · .locus/review.yml · path rule migrations/** · model route small-diff)_`. With nothing changed, `{config}` is empty.

### .locus/review.yml

The repo can carry review settings of its own. The reviewer reads `.locus/review.yml`, else `.locus/review.yaml`, else `.locus/review.json`, from the **base** branch through the same forge file read as the guidelines. When the forge can't read files, it reads it from the clone, unless the PR changes it. A PR can't change the settings it is reviewed with.

```yaml
# .locus/review.yml
ignorePaths:
  - generated/**
  - "**/*.snap"
minSeverity: major
skipCategories: [style]
guidelineFiles: [docs/REVIEW_RULES.md]
pathPrompts:
  - glob: db/migrations/**
    prompt: |
      Every migration needs a down step.
prompt: Handlers must check the tenant id before reading rows.
```

Every key is optional:

| Key | Effect |
| --- | --- |
| `ignorePaths` | Globs added to the ignore list, so those files leave the diff. |
| `minSeverity` | Raises the floor. A floor below the reviewer's is ignored with a note. |
| `skipCategories` | Categories added to the reviewer's `skipCategories` (`bug`, `security`, `performance`, `tests`, `design`, `style`; others are ignored). A blocker is still posted. |
| `guidelineFiles` | Repo-root guideline files read before the reviewer's `guidelineFiles`, within the same 3-file and character budget. |
| `pathPrompts` | `[{ glob, prompt }]` (or `{ glob: prompt }`), at most 20. Matching rows are sent with `prompt`. |
| `prompt` | Instructions for this repo, up to 4,000 characters. |
| `dependencyLicenses` | `{ deny, allow }` lists of SPDX ids or globs that narrow the licence policy: `deny` is added, `allow` is intersected with the reviewer's. Only applies when the reviewer has the check on. See [Licences](what-it-checks.md#licences). |

The file is **untrusted**: anyone who can merge to the base branch wrote it. Its `prompt` and matching `pathPrompts` are sent in the user message fenced as untrusted data, with a note that they can't change the reply format, the floor or the verdict. It can only narrow the review: any other key (`model`, `providerId`, `forgeMode`, `verifyFindings`, `maxCostUsd`, `maxComments`, `cloneRepo`, `specialistPasses`, `analyzers`, `historyTools` …) is ignored, with a note in the trace. Files over 8 KB are ignored.

**Format.** JSON (`.locus/review.json`, or a file that starts with `{`), or a safe YAML subset: `key: value` maps, `- item` lists (also of `- key: value` maps), plain, `'single'` and `"double"` quoted values, flow lists (`[a, b]`), `|` and `>` block text and `#` comments. Anchors, aliases, tags (`&x`, `*x`, `!!str`), flow maps and multiple documents are not supported; `&`, `*` and `!` are read as plain text. Tabs in indentation are an error. A file that doesn't parse is ignored: the trace says why, the usage line ends `review config ignored: .locus/review.yml: line 3: unexpected indentation`, and the review runs without it.

Turn it off with `repoConfig: false` (Review context → **Read .locus/review.yml from the repo**).

### Model routes

`modelRoutes` (Per repo and per request → **Model by size or path**, at most 20) picks a model by the size or the paths of the change:

```json
"modelRoutes": [
  { "name": "small-diff", "when": { "maxDiffLines": 40 }, "providerId": "anthropic", "model": "claude-haiku-4-5" },
  { "name": "auth", "when": { "paths": ["auth/**", "**/session*"] }, "model": "claude-opus-5-5" }
]
```

`maxDiffLines` / `minDiffLines` count added plus deleted lines in reviewable files (the ignore list and the built-in lockfile list don't count). `paths` match a changed, not ignored, file. Every condition in `when` must hold, and an empty `when` always matches. The first matching row wins. `providerId` is optional; without it the review's provider is kept.

**Precedence** (highest first): `with <alias>` in the request, a path rule's `model`, a model route, the repo override's `model`, the reviewer's `model`. If the picked provider can't run (disabled, no key), the usual fallbacks apply.

## Skills

Skills from Settings → Skills work in the review prompt. Write `/name` (for example `Follow /house-rules.`), or click a skill's chip under the prompt in Reviews → Reviewers, which adds or removes the reference.

Chat agents load skills on demand with a `read_skill` tool. Reviews have no tools, so the full text of each skill the prompt names is added to the system prompt, after your instructions. Skills the prompt doesn't name are never sent. The reviewer tells the model to turn any "call this tool" or "post a comment" steps in a skill into findings in its JSON.

Skills named in [Instructions per path](#instructions-per-path) are sent in the user message with those instructions, only when their path matches.

Settings shows how many skills each review sends and roughly how many tokens they add. It also flags any `/name` that matches no enabled skill; that text is sent as written. Paths such as `src/api` are never treated as skills. Skill text is stable, so it caches with the rest of the system prompt.

## Personas

A persona is the voice a review is written in. The default, `none`, is the usual neutral review. Pick one under Reviews → Reviewers → **Persona**, or set `persona`:

| `persona` | Voice |
| --- | --- |
| `none` | Neutral (default) |
| `grumpy-staff` | Grumpy staff engineer |
| `hype-coach` | Hype coach |
| `pirate` | Pirate captain |
| `noir-detective` | Noir detective |
| `drill-sergeant` | Drill sergeant |
| `bard` | Elizabethan bard |
| `nature-narrator` | Nature documentary narrator |
| `wizard` | Ancient wizard |
| `proud-grandparent` | Proud grandparent |
| `doomsayer` | Doomsayer |

**Per PR author.** `authorPersonas` maps a Git login (any case) to a persona for that person's PRs, over the reviewer's own. `none` gives someone neutral reviews while everyone else gets the persona. It goes by who opened the PR, not who posted the link in Slack.

```json
{ "persona": "grumpy-staff", "authorPersonas": { "alice": "pirate", "bob": "none" } }
```

- The model is told to change wording only: the same findings, severities and verdict, with security and data-loss findings kept plain and any teasing aimed at the code, not the person.
- The voice is used in the summary, the findings (in Slack **and on the pull request**) and answers to questions in the thread. Status messages keep their own [templates](in-slack.md).
- It is sent in the user message, so the cached system prompt is unchanged. With `none` nothing is sent.
- A PR can't pick its own persona: `.locus/review.yml` doesn't take these settings.

## CLI agents

A reviewer can use Claude Code, Codex, Cursor CLI, Kiro or a custom CLI agent instead of an API provider, for example to review on a subscription you already have. Each review runs the CLI once through `completeOneShot`. It runs in plan / read-only mode, in a new empty scratch folder that is deleted afterwards (or in the clone, see [Checking beyond the diff](what-it-checks.md#checking-beyond-the-diff)), inside a sandbox (below).

- **Prompt size.** Most CLIs take the prompt as a command-line argument, so the diff is capped to keep the whole prompt under about 120,000 characters (30,000 on Windows). That cap holds even with No token limits; files over it are listed by name. The reviewer measures the finished prompt and shrinks the diff further if the rest of the prompt (the list of files not shown, earlier findings) pushes it over. A prompt that still doesn't fit, such as one whose review prompt alone is too long, fails before the CLI starts.
- **Timeouts.** 5 minutes, or 10 with No token limits.
- **Usage.** Token counts and cost come from the CLI when it reports them. When it reports none (Kiro meters in credits, not tokens), they are estimated at about 4 characters per token from the prompt and reply and shown as `~12k in / ~400 out (estimated)`. The estimate misses files the CLI read on its own, so it runs low. Max output tokens doesn't apply.
- **Environment.** The CLI gets a copy of the server's environment with credentials removed: names containing TOKEN, SECRET, PASSWORD, API_KEY, ACCESS_KEY, CREDENTIAL, PRIVATE_KEY, AUTH, COOKIE, SESSION, DSN and the like, the `AWS_`, `AZURE_`, `GOOGLE_`, `GH_`/`GITHUB_`, `GITLAB_`, `NPM_`, `DOCKER_`, `KUBE`, `VAULT_`, `SLACK_` … prefixes, and `SSH_AUTH_SOCK`, `KUBECONFIG`, `GIT_ASKPASS`. `PATH`, `HOME`, locale and proxy settings stay, so the CLI still finds its own login (`~/.claude`, `~/.codex`), and the key configured on the provider in Locus is still passed. A key that only exists in the server's environment is not.
- **Sandbox.** The CLI runs in the same sandbox as Docker-session CLIs (bubblewrap inside pasta on Linux, `sandbox-exec` on macOS), made stricter for untrusted PRs. Your home directory is replaced by an empty one (Linux) or denied (macOS), and only what the selected CLI needs to sign in and run is bound back: `~/.claude` + `~/.claude.json` for Claude Code, `~/.codex`, `~/.cursor` + `~/.config/cursor`, `~/.kiro` + `~/.local/share/kiro-cli`, `~/.gemini` and `~/.<name>` / `~/.config/<name>` for a custom CLI, plus the CLI's install folder (read-only) when it lives under `HOME` (`~/.local/bin`, an npm-global package, an nvm Node). `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.kube`, `~/.docker`, `~/.gnupg`, `~/.netrc`, `~/.git-credentials` and other credential stores are never bound back. `<LOCUS_HOME>` is hidden, and on Linux so are `/tmp` and `$XDG_RUNTIME_DIR` (agent sockets). The clone (or the scratch folder) is the only other writable path. The CLI keeps outbound internet for its provider but reaches no port on this machine's loopback: it has no Locus MCP. A loopback proxy has to be allowed with `LOCUS_CLI_SANDBOX_ALLOW_PORTS`. If no sandbox works (bwrap or pasta missing, user namespaces off, Windows), the review fails with a message naming what to install (`apt install bubblewrap passt`) instead of running the CLI unsandboxed. `LOCUS_CLI_SANDBOX=off` runs it unsandboxed anyway; `LOCUS_CLI_SANDBOX_NET=host` keeps the filesystem sandbox only. Thread answers run the same way. See [docs/cli-agent-sandbox.md](../cli-agent-sandbox.md#slack-pr-reviewer).
- **Risk.** CLI agents keep their own tools: plan mode and Codex's read-only sandbox still allow reading files, and Cursor and Kiro auto-approve their tools. A review feeds the CLI untrusted PR text. The sandbox keeps secrets under `HOME` and Locus config out of reach, but the CLI can still read the clone, its own login folder, and files outside `HOME` (`/etc`, other users' world-readable files), and it has internet access, so a malicious PR could still tell it to send what it can read elsewhere or put it in a review posted to the PR and Slack. Settings shows this warning on any reviewer that resolves to a CLI agent. Prefer CLI agents for repos where you trust everyone who can open a pull request.
