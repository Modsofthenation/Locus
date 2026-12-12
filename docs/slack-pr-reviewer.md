# Slack PR reviewer (reference)

> **New here?** Start with [Set up a Slack reviewer in 5 minutes](slack-reviewer-quickstart.md). To run your team's reviewer on an always-on server instead of a laptop, see [slack-reviewer-hosting.md](slack-reviewer-hosting.md). This page is the full reference.

Point a reviewer at a Slack channel. When someone posts a pull request link there, Locus reviews it and reports in that message's thread (it can also find new PRs on its own, see [Reviews without a Slack post](#reviews-without-a-slack-post)):

```
alice   can someone look at https://github.com/acme/api/pull/482
  └ Locus  👀 Looking at acme/api#482 now. Model: `claude-opus-5-5` (Anthropic).
           Reviewing 6 files (2 generated/lockfile skipped) at ~9,840 tokens of diff.
  └ Locus  📝 Left 3 comments on acme/api#482. Token refresh can race with logout.
           🟡 Risk: medium: touches token refresh and HTTP retries.
           👥 Suggested reviewers: bob (owns `src/auth/**`), carol (last changed `retry.ts`)
           1. major _bug_ `src/auth/refresh.ts:42` Refresh runs after logout clears the session…
           2. minor _performance_ `src/http/retry.ts:18-20` Retries 401s with no backoff.
           3. nit _style_ `src/http/retry.ts:31` Name the retry limit.
           claude-opus-5-5 · 10.2k in (3.1k cached) / 640 out · ~$0.05 · 21s
bob     won't fix #3
  └ Locus  👌 Dismissed #3 (`src/http/retry.ts:31`) on acme/api#482. Later reviews won't raise it again.
```

The review also lands on the PR as a forge review with inline comments, numbered the same way (`#1 · major`). Small fixes come as one-click suggestions.

Where the code lives: [architecture.md → Slack PR reviewer](architecture.md#slack-pr-reviewer).

## Contents

| If you want to… | Read |
| --- | --- |
| Set it up | [The Reviewers tab](#the-reviewers-tab) · [Presets](#presets) · [Preview on recent PRs](#preview-on-recent-prs) · [Configure](#configure) · [Health check](#health-check) · [Merge gate](#merge-gate) · [Azure DevOps](#azure-devops) |
| Choose when it reviews | [Reviews without a Slack post](#reviews-without-a-slack-post) · [Review before the PR](#review-before-the-pr) · [Review on request from the PR](#review-on-request-from-the-pr) · [Review when tagged in a thread](#review-when-tagged-in-a-thread) · [Options in the request](#options-in-the-request) · [Re-review after feedback](#re-review-after-feedback) · [Opting out and scoping](#opting-out-and-scoping) · [Polling intervals](#polling-intervals) · [Stacked PRs](#stacked-prs) |
| Choose what it checks | [Checking beyond the diff](#checking-beyond-the-diff) · [Cross-repo impact](#cross-repo-impact) · [Docs drift](#docs-drift) · [Review context](#review-context) · [Why CI failed](#why-ci-failed) · [Production context](#production-context) · [Coverage of changed lines](#coverage-of-changed-lines) · [Datadog and PagerDuty](#datadog-and-pagerduty) · [Secret scan](#secret-scan) · [Dependency check](#dependency-check) · [Licences](#licences) · [Risk, walkthrough and test plan](#risk-walkthrough-and-test-plan) · [Suggested reviewers](#suggested-reviewers) · [Specialist passes](#specialist-passes) · [Visual check](#visual-check) · [Accessibility scan](#accessibility-scan) · [Feature flags](#feature-flags) · [Open-PR overlap](#open-pr-overlap) · [Release notes](#release-notes) |
| Make findings trustworthy | [What a finding carries](#what-a-finding-carries) · [Double-checking serious findings](#double-checking-serious-findings) · [Proving findings](#proving-findings) · [Accuracy](#accuracy) · [Benchmark](#benchmark) · [Built-in reviewer eval](#built-in-reviewer-eval) · [Outcome watch](#outcome-watch) · [Shadow mode](#shadow-mode) · [Rule suggestions](#rule-suggestions) |
| Tune it to your code | [Instructions per path](#instructions-per-path) · [Settings per repo](#settings-per-repo) · [Token budget](#token-budget) · [Skills](#skills) · [CLI agents](#cli-agents) |
| Work with it in Slack | [In the thread](#in-the-thread) · [Change settings from Slack](#change-settings-from-slack) · [Digest and nudges](#digest-and-nudges) · [Reaction legend](#reaction-legend) |
| Run and audit it | [Live logs](#live-logs) · [HTTP](#http) · [State](#state) · [Security](#security) · [How it differs from Ask Locus and subscriptions](#how-it-differs-from-ask-locus-and-subscriptions) |

## The Reviewers tab

Reviews → Reviewers lists one card per reviewer. A set-up card shows, without being opened:

- **What it is doing.** The PR it is reviewing or answering now (with its trace), how many are queued, or else its last result with the PR, comment count and **Open chat**. On the right: **Live events** when Socket Mode delivers events, otherwise how often it polls, and "quiet hours" in smart polling's off hours.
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

## Checking beyond the diff

By default (`cloneRepo: true`) a reviewer doesn't judge the change from the diff alone. After the skip checks it makes a shallow clone of the PR's head commit, and the model checks the change against the rest of the code before it answers. It opens the full files the diff touches, finds the callers of every changed or removed function, type, export, route or config key, reads the helpers and types the change relies on, and looks for tests of the changed behaviour.

- **API models** get read-only tools over the clone: `read_file` (paged, with line numbers), `list_dir`, `find_files` (glob), `grep` (`git grep -E`), `find_definition` and `find_references` (see [Symbols](#symbols)), and, with `historyTools`, `git_log` and `git_blame` (see [History](#history)), and, with `languageServers`, `diagnostics` (see [Language servers](#language-servers)). The model can take up to `maxToolRounds` rounds of lookups (default 12, Settings → **Lookup rounds**). After that it is told to answer, and gets one grace round to do so. Each tool result is capped at 16,000 characters.
- **CLI agents** run inside the clone instead of an empty scratch folder, still in plan / read-only mode, and explore it with their own tools.
- **Findings outside the diff** are allowed. They go in the review body with their real `path:line`, because a forge only anchors inline comments on lines the diff shows.
- **Nothing from the PR runs** on this machine. No install, build, tests or hooks. (With [Proving findings](#proving-findings) on, the PR's tests run, but only inside a Docker container with no network and no credentials.) Symlinks are checked out as plain files, hooks point at nothing, LFS and submodules are skipped, and every tool path is checked to stay inside the clone and out of `.git`.
- **The token never touches argv or disk.** It goes to git as an `http.extraHeader` through `GIT_CONFIG_*` environment variables. The operator's global and system git config are ignored.
- **If the clone fails** (no Contents permission, an unusual forge URL, a timeout after 3 minutes), the review falls back to the diff and the usage line says `diff only, clone failed: …`. A failed clone never fails the review.
- **Cost.** Every lookup round sends the conversation so far again, so a checkout review costs several times a diff-only one. The usage line counts lookups (`· 14 lookups in the repo`), the started line ends `, with the repo checked out to check callers and tests` (the `{checkout}` placeholder), and the forge review footer says so too. A review with the checkout gets 10 minutes.

Turn it off with `cloneRepo: false` (Reviews → Reviewers → **Clone the repo and check around the diff**). The reviewer then makes the single tool-less completion described under [Token budget](#token-budget).

### History

The clone has one commit, so on its own the model can't see why code is there. With `historyTools` (on by default; Execution and verification → **Read git history**) an API model also gets:

- `git_log`: the commits that touched a file, newest first (`abc1234 2026-11-02 Ann: Fix crash on empty token`), 15 by default and at most 50. With `start_line` and `end_line` it follows those lines (`git log -L`) and shows each commit's change to them.
- `git_blame`: which commit last changed each line of a range (at most 200 lines), with each commit's date, author and subject listed once.

The first history call fetches more of it: `git fetch --deepen` of the same ref the clone came from, up to `historyDepth` commits behind the head (default 200, 10–1,000, Settings → **History depth**), with a 60-second limit. The token goes through the same environment-variable header as the clone, never on the command line or into `.git/config`. The trace says how many commits came and how long it took. If the fetch fails, every history call returns a tool error ("History isn't available in this review …"), the trace says why, and the review goes on without it. Results say when the history is cut off at the depth, and blame marks lines from the oldest fetched commit with `^`. Paths follow the same rules as the other tools.

The system prompt tells the model to check the history before judging a change that removes or alters a guard, a check, error handling, a retry, a lock, a timeout or a default, or that edits code a recent commit fixed, because reverting an earlier fix is a common serious bug, and to name that commit in the finding.

### Symbols

Finding callers with `grep` takes several rounds. `find_definition` and `find_references` take one:

- `find_definition(symbol)`: where a function, method, class, type, interface, enum or constant is declared, from an index of the clone.
- `find_references(symbol, path?)`: every use of the name as a whole word (`git grep -w -F`) in tracked files, grouped by file, with the declarations from the index and comment-only lines left out, test files listed last, at most 150 lines in 40 files.

The index is built on first use, without dependencies: line regexes for TypeScript and JavaScript, Python, Go, Rust, Java, Kotlin, C# and Ruby, over tracked files up to 512 KB, skipping `node_modules`, `vendor`, `dist`, `build`, `target` and similar folders. It is **heuristic**: it reads common declaration forms, not a parse tree, so it misses some (multi-line signatures, declarations made by macros or decorators, Go `type ( … )` blocks) and can take an unusual statement for a method. The model is told to fall back to `grep` when it finds nothing, and to prefer these two over `grep` for callers. The index is cached per repo and commit as `<dataDir>/slack-reviewers/checkouts/symbols-<hash>.json`, so the double-check, a follow-up on the same commit and thread answers reuse it; the trace says whether it was built or read from the cache. With [language servers](#language-servers) on, a real parse answers both where it can.

### Language servers

The index reads names, not code: `find_references` on `refresh` also lists every other `refresh`, and a type error is invisible to it. With `languageServers` (off by default; Execution and verification → **Use language servers**) an API model with a clone gets answers from a language server instead:

| Language | Server | Needs |
| --- | --- | --- |
| TypeScript, JavaScript | The TypeScript language service bundled with Locus (`reviewTsServer.mjs`) | Nothing |
| Python | `pylsp`, with pyflakes only (style plugins off) | `pylsp` on PATH, or `LOCUS_PYLSP` |
| Go | `gopls` | `gopls` on PATH, or `LOCUS_GOPLS` |
| Rust | `rust-analyzer`, with build scripts, proc macros and check-on-save off | `rust-analyzer` on PATH, or `LOCUS_RUST_ANALYZER` |

Java isn't started: jdtls imports the project by running its Gradle or Maven build.

- **`find_definition(symbol)`** asks each server for the changed files' languages (`workspace/symbol`) and lists exact-name declarations in the clone, marked "(from the language server)". pylsp has no workspace symbols, so Python goes to the index.
- **`find_references(symbol, path?)`** takes up to 3 declarations (the server's, else the index's) and asks for their references: real uses, not same-named words or comments, grouped and capped like the index's output and marked "real references".
- **`diagnostics(path?, all_lines?)`**, a new tool: compiler and type errors and warnings for one file, or for every changed file (at most 24). Only lines the PR added, unless `all_lines`. The clone has no dependencies installed, so diagnostics that only say a module or its types can't be found (TypeScript 2307, 7016, 2580 and similar; "unresolved import", "could not import", "No module named" from the others), style checkers and hints are left out, and the output says how many. TypeScript uses the nearest `tsconfig.json` / `jsconfig.json` for the file's `compilerOptions` (and `extends` inside the clone); `plugins`, `types`, `typeRoots` and emit settings are dropped.
- **Fallback.** A language with no server, a server that isn't installed, fails to start or times out, or a call it can't answer goes to the index or `grep` as before, with a trace note saying why. A server that times out or exits isn't asked again in that review.
- **The double-check** gets the diagnostics on the added lines (read once per review, at most 200) within 5 lines of each finding it checks, fenced, beside any [analyzer](#trusted-analyzers) hits: `src/a.ts:42 [diagnostics TS2532, error] Object is possibly 'undefined'.`
- **Sandboxed, nothing built.** Each server runs as its own process in the same sandbox as the analyzers (no home folder, no `<LOCUS_HOME>`, own network namespace, credentials scrubbed), with its home and caches under the clone's `.git`, which the model's tools can't read. Go runs with `GOPROXY=off`, `GOTOOLCHAIN=local` and `GOFLAGS=-mod=mod`, Rust with `CARGO_NET_OFFLINE`. Nothing is installed and no build runs. The TypeScript server also reads files only inside the clone and TypeScript's own lib folder, and the language service API never loads tsconfig plugins. With no working sandbox none starts, the trace says why and the usage line ends `language servers skipped: no sandbox on this machine`; `LOCUS_CLI_SANDBOX=off` runs them unsandboxed, as it does the analyzers, and the trace says so.
- **Lifecycle.** A server starts the first time the model asks it something, one per language per review (the trace notes the start and how long it took), and is shut down when the clone is deleted. Startup has 30 seconds and each request 20. Thread answers get the same tools.
- **Cost.** One more tool in the list and the note in the system prompt, which stays the same for a given reviewer, so it still caches. The servers themselves cost CPU and memory on the server while a review runs (the TypeScript server is capped at 2 GB and reads at most 4,000 files).

### Trusted analyzers

Nothing from the PR runs on the server, and that includes the repo's own linters: ESLint, tsc, Prettier and most tools like them read their config from the repo, and that config can load plugins or scripts the PR author wrote. So the reviewer never runs those outside a container ([Proving findings](#proving-findings) runs tests only inside one with no network). It can run two analyzers whose rules **you** control (`analyzers`, off by default; Execution and verification → **Trusted analyzers**):

- **Semgrep** (`analyzers.semgrep.configs`): absolute paths to rule files or folders, or registry ids such as `p/default` (at most 10). Runs `semgrep scan --json --quiet --metrics=off --disable-version-check --config <each> ./<changed files>`. `auto` and relative paths are refused: a relative path would point into the PR's files. Registry rules are downloaded over the sandbox's outbound network.
- **ast-grep** (`analyzers.astGrep.rulesDir`): an absolute folder of rules. Runs `ast-grep scan --config <generated sgconfig.yml> --json=compact ./<changed files>`, with a config Locus writes, so the repo's own `sgconfig.yml` is never read. `sg` is used only when `ast-grep` isn't on PATH and `sg --version` says it is ast-grep (on Linux `sg` is usually a setgroups tool).

How they run:

- Only with an API model and a clone, only when the binary is on the server's PATH, and only on the PR's changed files that still exist (at most 200; deleted and ignored files are skipped).
- Your rules are copied (at most 5 MB, 2,000 files) into the clone's `.git` folder, which the PR can't write and the model's tools can't read, and removed after the run.
- Each runs in the same sandbox as [CLI agents](#cli-agents) (bubblewrap inside pasta on Linux, `sandbox-exec` on macOS): no home folder, no `<LOCUS_HOME>`, no `/tmp`, no host loopback, outbound internet only, and credentials removed from its environment (also when unsandboxed). `LOCUS_CLI_SANDBOX_NET=host` keeps the filesystem sandbox only, as for CLI agents. A binary installed under your home folder (pipx, cargo) may not start there; install it system-wide. With no working sandbox they are skipped, the trace says why, and the usage line ends `analyzers skipped: no sandbox on this machine`. `LOCUS_CLI_SANDBOX=off` runs them unsandboxed, as it does CLI agents, and the trace says so.
- 2 minutes per analyzer and 8 MB of output. Exit codes 0 and 1 count as success; anything else, a timeout or output that isn't their JSON is a trace note, never a failed review.

The hits (at most 40 and 4,000 characters, those on lines the diff shows first) go in the review message after the diff context, fenced as untrusted data (they quote the PR's code), with the note that they are leads, not findings: the model has to confirm each in the code. The [double-check](#double-checking-serious-findings) gets the hits within 5 lines of each finding it checks, fenced, as evidence to weigh. The trace has one note per analyzer: hits, files and time. `.locus/review.yml` can't set `analyzers`.

### Clean-up

Clones go in `<dataDir>/slack-reviewers/checkouts/review-*`, not the OS temp folder, so nothing else is ever deleted. Each review deletes its clone when it finishes (after the [double-check](#double-checking-serious-findings), which may read it too), whether it succeeded, failed or ran out of rounds. A clone left behind by a crash, a kill or a power cut is removed in one of two ways:

- When the server starts, every `review-*` folder is deleted, because no review can be running yet.
- Before each new clone, any `review-*` folder older than 30 minutes is deleted. The longest review (3-minute clone plus 10-minute model budget) ends well inside that.

Cached symbol indexes (`symbols-*.json`, see [Symbols](#symbols)) go the same way: all of them when the server starts, and any not used for 30 minutes before each new clone (reading one counts as a use).

So the folder holds at most `maxConcurrentReviews` clones per reviewer (one by default). The 30-minute sweep can't catch a running review's clone, however many run at once, because none runs that long.

## Cross-repo impact

A PR can pass its own tests and still break another service: it removes an export a frontend imports, renames a route a worker calls, or stops reading an env key a deploy repo sets. With `crossRepoImpact` on (off by default; Review context → **Check other linked repos for uses of changed APIs**) the reviewer searches the other repos linked in Settings → Repos for uses of what the PR changes.

1. **What counts as a contract.** Read from the diff with line regexes, no model: exports that are removed, renamed or get a new signature (TypeScript and JavaScript `export function|const|class|type|interface|enum`, `export { a as b }`, `module.exports.x`; Python top-level `def` and `class` without a leading `_`; Go capitalized `func`, methods and `type`; Java `public` methods and types; Kotlin functions and types not marked `private`, `internal` or `protected`), route strings (`app.get("/x")`, `router.post`, gin's `r.GET`, `@app.route`, `@GetMapping("/x")`, Django `path("x/")`, Go `HandleFunc("/x")`, OpenAPI `paths` keys), event, queue and topic names (string literals in `emit(`, `publish(`, `subscribe(`, `dispatch(`, `topic:`, `queue:`, `routingKey:` and similar), schema fields (`.proto` fields, paired by field number so a rename is a rename; GraphQL fields and types; `properties` keys in JSON Schema and OpenAPI files) and environment keys the code stops reading (`process.env.X`, `os.environ["X"]`, `os.Getenv("X")`, `System.getenv("X")`). A removed name and a new one of the same kind in the same hunk, with at least 3 characters in common at the ends, are a rename. Left out: names that aren't exported or public, new names, a name the PR still declares or reads in another file (moved, not removed), a function kept as an alias (`export const getUser = fetchUser`), a plain value change (`MAX = 3` → `MAX = 5`), generic or short names (`get`, `id`, `data`, `index`, `config`, single lower-case words under 8 letters, routes like `/` and `/api`), and tests, fixtures, generated and vendored files. At most `maxContracts` (default 15): removed first, then renamed, then new signatures; symbols and routes before events and fields, env keys last.
2. **No contract, no fetch.** A PR that changes none of these fetches nothing, and the trace says `Cross-repo impact: no changed exports, routes, events, schema fields or env keys`.
3. **Which repos.** Every linked repo but the PR's own (any account), one per remote, filtered by `repos` (`owner/repo` patterns with `*`; empty = all), most recently updated first, at most `maxRepos` (default 8).
4. **Fetch and search.** Each repo's default branch (the linked repo's ref, else the remote's `HEAD`) is fetched at depth 1 into `<dataDir>/slack-reviewers/checkouts/review-xrepo-*` with the forge account for that repo's URL, then searched with one `git grep -n -I -E --max-count=3`, one `-e` per contract, over the fetched tree (nothing is checked out). `node_modules`, `vendor`, `dist`, `build`, `out`, `target`, `coverage`, `.next`, generated and `third_party` folders, minified files, source maps and lockfiles are left out. Names match as whole words; a route matches with any value in its parameters (`:id`, `{id}`, `<int:id>`), behind any mount prefix. Three repos at a time, 90 seconds in all, while the rest of the context is read. Each folder is deleted as soon as its search ends.
5. **What the model gets.** A "Uses in other repos" section just before the diff, fenced as untrusted data, grouped by contract and then repo: `` `refreshSession` (removed in src/auth/refresh.ts:12) `` then `` - acme/web:src/api/client.ts:42 `await refreshSession(token)` ``. At most 5 uses per contract per repo, `maxHits` in all (default 30) and 4,000 characters. The model is told that a use the change breaks is a finding, usually major, and that a use that still works, an unrelated thing with the same name, or a contract kept compatible (a deprecated alias, a re-export, an optional parameter) is not.
6. **Where findings go.** A forge can only anchor inline comments on this PR's diff, so a finding about another repo goes in the review body as `owner/repo:path:line`, like any [finding outside the diff](#checking-beyond-the-diff).
7. **Trace and usage line.** The trace says what was searched (`Cross-repo impact: 4 contracts, searched 3 repos, 6 uses in acme/web, acme/worker`), with any repo that couldn't be fetched and why. The usage line ends `· checked 3 other repos (6 uses)`.
8. **Never fails a review.** A missing account, a fetch that fails or the 90-second limit leaves those repos out with a trace note (`couldn't search acme/web (Repository not found)`, `stopped after 90s, not searched: acme/billing`).

Benchmark runs replay old commits while the other repos' default branches have moved on, so cross-repo impact is off in them unless the run's override sets `crossRepoImpact`. Shadow runs keep the reviewer's setting. The `thorough` preset turns it on and `budget` turns it off.

## Open-PR overlap

Two PRs can each pass CI and still break `main` when the second one merges: one renames `fetchUser` while the other adds three new calls to it, or both rewrite the same function. With `overlapCheck` on (off by default; Review context → **Check for clashes with other open PRs**) each review compares the PR with the repo's other open PRs into the same base branch.

1. **Which PRs.** One `listPulls` call, then the open PRs (drafts included, marked "(draft)") with the same base branch, most recently updated first, at most `maxPrs` (default 20). The PR itself and its stack are left out: the PRs it is stacked on (its base branch is their head, and so on down) and the PRs stacked on it, since they are meant to overlap.
2. **Their diffs.** Each PR's diff from the merge base to its head is read with one compare call (GitHub, GitLab and Bitbucket), else with the whole PR, 4 at a time and 30 seconds in all. Diffs are cached in memory by head SHA (the last 300), so a PR that hasn't moved since the last review costs nothing. A PR that can't be read is counted in the trace and skipped.
3. **Same lines** (`sameLines`, default on). Both PRs change the same base-side lines of a file, within `nearLines` (default 3), or the other PR removes or renames a file this PR edits: a likely merge conflict. Lockfiles and generated files (the default ignore globs) are left out.
4. **Contracts** (`contracts`, default on). The names a PR removes or renames are read as in [Cross-repo impact](#cross-repo-impact) (exports, routes, events, schema fields, env keys; new signatures left out). A clash is the other PR adding lines that use a name this PR removes or renames, or this PR adding lines that use a name the other PR removes or renames.
5. **What is sent.** At most `maxHits` (default 8): contract clashes first, then removed or renamed files, then same lines. The model gets an "Other open PRs" section, fenced as untrusted data (it quotes the other PRs' titles and lines), asking it to raise a contract clash as a finding in the summary body (`#n`) and to mention same-line edits only when the two changes disagree.
6. **Where it shows.** The final reply's `{overlaps}` placeholder (in the default templates, under the suggested reviewers): `:warning: Overlaps with open PRs: #493 adds 2 uses of `fetchUser`, which this PR renames to `fetchUserById`; #490 edits `src/auth/refresh.ts:40-48` too.` The forge review gets an **Overlaps with other open PRs** section, and the usage line ends `compared with 12 open PRs (2 overlaps)`. A saved copy of an older default template is upgraded to the one with `{overlaps}`; a custom template shows it only where you add the placeholder.

Never in the way: a listing that fails or the time limit leaves the section out with a trace note (`Open-PR overlap: compared with 12 open PRs (1 stacked left out), 2 overlaps: #490, #493`). Benchmark and shadow replays of a pinned commit skip it, since today's open PRs aren't the ones that were open then. The `thorough` preset turns it on and `budget` turns it off. Pure parts are `packages/shared/src/models/slackReviewOverlap.ts`; the forge reads are `apps/server/src/slack/reviewerOverlap.ts`.
## Docs drift

A PR renames `--retries` to `--max-retries` and leaves `docs/cli.md` telling people to pass `--retries`. With `docsDrift` on (off by default; Review context → **Flag docs that still mention removed or renamed names**) the reviewer searches the repo's docs for names the PR removes or renames and reports each mention the PR doesn't update.

1. **What counts as a changed name.** No model. Exports, routes, events, schema fields and env keys the PR removes or renames, read exactly as [Cross-repo impact](#cross-repo-impact) reads them (a new signature keeps the name, so it isn't drift). Also, from removed lines: CLI flags on a line that defines or reads one (`.option("--retries <n>")`, `add_argument("--retries")`, `new Option(…)`, `click.option`, `argv.includes("--retries")`, `case "--retries":`; not a flag passed to another tool), config keys in config and sample config files (`config.*`, `settings.*`, `default(s).*`, `application.*`, `values.yaml`, `*.example.*`, anything under `config/`; JSON, YAML, TOML, INI, properties; not `package.json`, `tsconfig`, lint or CI files) and keys in `.env.example` / `.env.sample` / `.env.template`. A removed name and a new one of the same kind in the same hunk, with at least 3 characters in common at the ends, are a rename. Left out as noise: common flags (`--help`, `--verbose`, `--force`, `--json`, `--config`, `--port` and the like), config keys under 6 characters or a single plain word (`timeout`, `enabled`), generic names (the cross-repo list), a name the PR still writes on any added line (moved, not removed), and changes in docs, tests, fixtures, generated and vendored files. At most `maxNames` (default 10), removed first.
2. **Which docs.** Files matching `paths` (default `**/*.md`, `**/*.mdx`, `docs/**`, `**/*.rst`, `**/README*`; a glob without `/` matches the file name anywhere) and not `ignore` (default `**/CHANGELOG*`, `**/HISTORY*`, `**/RELEASE*NOTES*`, `**/node_modules/**`, `**/vendor/**`: changelogs name old things on purpose).
3. **Search.** One `git grep -n -I -E` at the clone's HEAD over those paths, one `-e` per name, 10 lines per file. Names match as whole words; a flag or a name with a `-` also needs no `-` on either side (`--retries` doesn't match `--retries-max`); a route matches with any value in its parameters, behind any mount prefix. It needs the clone (`cloneRepo`): without one the repo's docs are skipped and the trace says `this repo's docs skipped: no clone`. 60 seconds in all.
4. **Already updated is fine.** A mention in a doc the PR changes is left out when the PR adds or changes a line within 2 lines of it, or when the forge didn't send that doc's patch (it can't tell). A mention elsewhere in the same doc still counts. A line that also names the new name, or reads as a note on purpose (`deprecated`, `renamed`, `formerly`, `previously`, `no longer`, `migrate`), is left out too.
5. **Findings.** One per mention, at most 3 per name per file and `maxMentions` in all (default 20), on the doc line, for example "`docs/cli.md:42` still documents flag `--retries`, which this PR renamed to `--max-retries` (src/cli.ts:11). Update the doc to `--max-retries`." Severity `severity` (default `minor`), category `style`, high confidence, tagged `docs-drift`, so the double-check skips them; the severity floor, `skipCategories` and the comment cap apply as to any finding. A doc line outside the diff goes in the review body, like any [finding outside the diff](#checking-beyond-the-diff).
6. **What the model gets.** With an API model, a "Docs that mention changed names" section just before the diff, fenced as untrusted data (each name, then its doc lines; 3,000 characters at most). The model is told they are already reported. A CLI agent's prompt is already sized to its command line, so it gets the findings without the section.
7. **Linked repos.** With `linkedRepos` on, the other linked repos picked by `crossRepoImpact.repos` and `crossRepoImpact.maxRepos` (Settings → Repos) are fetched and searched the way [Cross-repo impact](#cross-repo-impact) does it, one at a time, and only their doc files count. Their mentions are findings with the path `owner/repo:path`, in the review body. Not in benchmark replays.
8. **Trace, usage line and run record.** The trace says what was searched (``Docs drift: 1 changed name (`--retries`), 2 stale mentions in docs/cli.md, README.md``). The usage line ends `· docs drift: 2 stale mentions`, and the run record keeps `docsDrift: { names, mentions, linkedRepos? }`. A failed search is a trace note; it never fails a review.

## How it differs from Ask Locus and subscriptions

[slack.md](slack.md) keeps agents quiet in Slack: no status lines, every `slack_post` behind Approve / Deny. A reviewer is an explicit, operator-configured exception. It posts progress lines without approval, in the thread of the post that asked for review, with the identity you choose (`postAs`, bot by default). It never posts anywhere else and never touches a guest. With an API provider it runs no tools at all. A CLI agent you pick keeps its own tools (see [CLI agents](#cli-agents)).

A `slack_channel` subscription wakes a full agent turn on every new message. That works for conversations, but it costs a lot when you only want to react to PR links. A reviewer detects links with a regex and runs no model until it finds one.

## Token budget

With `cloneRepo` off, one review is one completion: a single API call with no tools, or one run of a CLI agent. With it on (the default), an API model takes a few lookup rounds over a clone first. In order of savings:

1. **No model for triage.** PR links are found with a regex, and only top-level human posts count. Thread replies, bot posts and Locus's own posts are ignored, except a re-review request in a review thread (see [Re-review after feedback](#re-review-after-feedback)).
2. **No backlog.** On first start, or after a channel change, the reviewer primes its cursor to the newest message. It never reviews old posts.
3. **Once per head SHA.** Posting the same PR again replies "already reviewed at `abc1234`" without a model call. After new commits it reviews again (turn this off with `rereviewOnNewCommits: false`).
4. **Skip before spending.** Closed PRs, drafts (`skipDrafts`), PRs the author opted out (`skipLabels`, `[skip review]`), repos outside `repos`, PRs into branches outside `baseBranches`, posts from people outside `allowedRequesters`, and PRs that only touch ignored files never reach the model. See [Opting out and scoping](#opting-out-and-scoping).
5. **Diff compaction.** These files are dropped:
   - lockfiles, build output, vendored code, snapshots, source maps, minified files, media and fonts (`DEFAULT_REVIEW_IGNORE_GLOBS`)
   - your extra `ignorePaths`

   Deleted files show as one line. Unchanged lines are trimmed to `contextLines` around each change. Each file is capped at `maxFileChars`, and the whole diff at `maxDiffChars`. Files over budget are listed by name with `+/-` counts, and the model is told the review is partial.
6. **No container or agent catalog.** The diff comes from the forge API (`ForgeClient.getPull`). With `cloneRepo` on (the default) the model also gets four read-only tools over a shallow clone, for at most `maxToolRounds` rounds. This is the biggest cost after the diff itself; see [Checking beyond the diff](#checking-beyond-the-diff). With it off there are no tools at all.
7. **Cache-friendly prompt.** The system prompt is the fixed output contract, then one note on what the model can see (the clone and its tools, the clone as a CLI agent's folder, or the diff only), then your `prompt`, so it is byte-stable for a given reviewer. Providers that cache prefixes reuse it. The usage line shows cached tokens.
8. **Small output.** The model returns JSON (verdict, two-sentence summary, at most `maxComments` findings), capped at `maxOutputTokens`.
9. **One review at a time per reviewer, unless you ask for more.** A burst of links in a channel queues up instead of fanning out, and each queued link gets a "Queued … behind 2 reviews" reply so it doesn't look stuck. `maxConcurrentReviews` (1–4, default 1, Settings → **Reviews at once**) lets a reviewer run that many reviews in parallel. Two reviews of the same PR never run at once, and a link waiting for its PR doesn't hold up others. Answers to thread questions share the same slots. Different reviewers have their own queues, so a busy channel doesn't hold up another one. Spend is recorded in the daily budget ledger (`slack-reviewer:<id>`) as each review finishes, so the global caps in Settings → Budgets apply; reviews running in parallel each add their own spend.
10. **Only the new commits on a follow-up.** See [Re-review after feedback](#re-review-after-feedback).
11. **A cost cap per review.** With `maxCostUsd` set, a review whose estimated spend reaches it stops reading the checkout and answers with what it has. The usage line says `stopped reading at the $0.50 cost cap`. It needs a known price for the model (Settings → Providers), and it can't stop a single API call that is already running, so one review can go a little over. A CLI agent runs as one long call, so instead the run is stopped when the usage it reports while running reaches the cap, and the review fails with "reached the $0.50 cost cap before it answered". That only works for CLIs that report usage as they go; others are bounded by their time limit alone.

12. **Large PRs in parts, if you want them** (`splitLargePrs`, off by default). A PR whose diff doesn't fit the budget is normally reviewed in part, with the rest listed by name. With this on it is reviewed in up to 12 parts, each a full model call (with its own lookup rounds), told which files the other parts cover. Each part's summary and comment count is posted in the Slack thread as it finishes (the `partDone` status line), and the final reply lists every part's summary on its own line. Parts keep related files together: files are grouped by folder (a `__tests__`, `test`, `tests` or `spec` folder counts as its parent, so tests go with the code they test), and a new part starts when the next folder doesn't fit. A folder bigger than one part is split file by file. If grouping would need more than 12 parts, files are packed tightly in path order instead, and anything still left over is listed by name. The findings are merged and ranked together (each part may keep `maxComments`, up to 50 in all), the strictest verdict wins, and an earlier finding counts as resolved only if no part says it's still open. Each part costs about one normal review, and the cost cap covers all parts together. For CLI agents it also works with No token limits on, since their prompt is still capped by the command line; for API providers No token limits sends the whole PR in one call and this setting is hidden.

13. **Specialist passes, if you want them** (`specialistPasses`, off by default). Large or risky PRs get up to four extra focused review calls (seven with the opt-in `iac`, `privacy` and `performance`) besides the main one. Each costs about one review. See [Specialist passes](#specialist-passes).

14. **Proving findings, if you want it** (`proveFindings`, off by default). Up to `maxFindings` serious bug findings each get a prover run with lookups and test runs in a container, about one review each. See [Proving findings](#proving-findings).

Turning on **No token limits** (`unlimitedTokens`) removes the diff caps in step 5 and the output cap in step 8, for teams that would rather pay for complete reviews of big PRs.

The started message shows an estimated token count before the call. The final message shows real usage, cache hits, estimated cost and elapsed time, then the provider's current usage:

- **Agent CLIs that report plan usage** (Claude Code, Codex, Cursor CLI, Kiro): the same windows as the usage meters in Settings → Providers, busiest three, with when the busiest resets. `… · 38s · Kiro: Monthly credits 212/1,000 credits (21%) (resets in 9d)` or `… · Claude Code: 5-hour 23%, Weekly 61% (resets in 3h)`.
- **API providers** have no plan quota to read, and Locus doesn't split spend by provider, so they show Locus's spend today against the daily cap in Settings → Budgets: `· Locus today: $4.10 / $20.00` (no cap: `· Locus today: $4.10`).

It is read once the model call finishes, cached for a minute, and dropped if it takes more than 4 seconds or fails, so it never slows or fails a review. A failure reply (rate limit, quota, bad key) shows it on a line under the reason, since that is when it matters most. Custom templates get it inside `{usage}`, or alone as `{providerUsage}`.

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

## Review before the PR

Review a branch on your machine before it has a PR, with a reviewer's saved settings, the repo's [settings per repo](#settings-per-repo), `REVIEW.md`, path rules and remembered dismissals. It is a dry run: nothing is posted to Slack or the forge, and it doesn't count in Accuracy.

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

- **What is reviewed.** `locus review` maps the remote (the branch's, else `origin`) to `host/owner/repo` and compares with the merge-base of the default branch's remote ref (`origin/HEAD`, else `origin/main` or `origin/master`), or `--base <ref>`. A head the remote already has is read from the forge, like a [benchmark](#benchmark) case. An unpushed head, `--staged` (the index) or `--uncommitted` (the work tree; untracked files are left out) is sent as a unified diff.
- **A sent diff** has no commit on the forge that matches it, so the clone and the tools that read it (code search, analyzers, language servers, proving) are off for that review, and the trace says so. When the request also names a pushed `head` whose diff from `base` is the same, the clone is used.
- **Findings** print like the Slack list: number, severity, category, `file:line`, body. The command exits 1 when a finding is at `--fail-on` or worse (default `major`, so blocker and major; `none` never fails) and 2 when the review failed or was skipped. `--json` prints the endpoint's answer.
- **Dismissals carry over.** `locus review dismiss <n…|all> [reason]` dismisses findings of the branch's last local review. They are kept per repo and branch name; when the PR for that branch (same base repo, same head branch name) is reviewed, they are added to the PR's own dismissals and matched the same way (path with line, the code line, or similar text), so they aren't raised again. Later local reviews of the branch skip them too. With `learnFromDismissals` they also join the repo's notes. The reason is read like a Slack dismissal ("false positive", "by design", else won't fix).
- **How long they're kept.** A branch's record (last findings and dismissals) is kept 90 days after its last local review or dismissal, at most 200 branches per reviewer (oldest dropped first), in the reviewer's state (`localBranches`).
- **Which reviewer.** `--reviewer <name|id>`, else the only reviewer, else the only enabled one whose `repos` allow the repo.
- **Over HTTP.** `POST /api/slack/reviewers/:id/local-review` (see [HTTP](#http)) takes `repo`, `base`, and `head` or `diff`, with optional `branch` (needed for dismissals), `baseBranch` (base-branch filters and the repo file; default `base`), `title` and `description`. The Settings UI has no form for it: the review needs your checkout's git state, which the CLI reads.

## Review on request from the PR

With `reviewOnPrComment` on (off by default, Reviews → Reviewers → **Review when asked on the PR**), a PR comment that starts with `@locus review`, `locus review`, `@locus re-review` or `@locus rereview` (any case) asks for a review. Only these forms count, so other bots' `/review` commands don't trigger it.

- **A PR with a watched thread** gets "💬 bob asked for a review on the PR." in that thread and a follow-up review, as if someone had replied **re-review** there: earlier findings, only the new commits, and "no new commits since `abc1234`" with no model call if nothing was pushed. Its comments are read when the thread's PR state is checked (every 10 minutes), and on every auto-review poll.
- **`@locus fix #2`** (or `locus fix #1 and #3`, `@locus fix all`) on a PR with a watched thread starts a fix, like **fix #2** in the thread (see **Fix a finding** in [In the thread](#in-the-thread)), when `fixInThread` is on too. The thread gets "🔧 bob asked on the PR. Started a fix for #2 …". With `allowedRequesters` or `excludedUsers` set, the commenter's login must map through `authorSlackIds` to a Slack id those lists allow.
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
- **Mentions log.** Every message that tags the reviewer in its channel (top-level, unwatched thread or watched thread) is recorded with who sent it, the text, the PR and what the reviewer did: `review`, `rereview`, `answer`, `dismiss`, `stop`, `no-pr`, `help`, `limit` (past the answer limit), `not-allowed` (outside `allowedRequesters` or in `excludedUsers`; no reply), `stopped` (the post is marked merged or declined), `paused` (a review request while the reviewer is [paused](#change-settings-from-slack)) or `settings` (a [settings command](#change-settings-from-slack)). Reviews → Reviewers → **Mentions** lists the newest 100; `GET /api/slack/reviewers/:id/mentions` returns them.
- Repo, base-branch, draft, opt-out and `allowedRequesters` filters apply as for a posted link. Only the reviewer's own channel counts.
- **Needs Socket Mode message events** (`message.channels` / `message.groups`, or `app_mention`). Slack's channel history doesn't list thread replies, so without events a tagged reply in an unwatched thread isn't seen. Each event's text is checked for the mention first, so only tagged replies cost a `conversations.replies` call.

## Review context

Besides the diff (and the clone), each review gets context that is cheap to fetch and saves the model guessing. Each piece can be turned off under Reviews → Reviewers → **Review context**.

- **Repo guidelines** (`repoGuidelines`). Up to three of the files in `guidelineFiles` (default, in this order: `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.github/copilot-instructions.md`, `CONTRIBUTING.md` and `.github/CONTRIBUTING.md`; at most 12 paths), read from the **base** branch through the forge API. A `.locus/review.yml` can list its own files ahead of these (see [Settings per repo](#settings-per-repo)). A PR that edits these files can't change the rules it is held to. When the forge can't read files, they come from the clone instead, skipping any file the PR changes. They are fenced as data: they can shape the findings, not the output format or the verdict.
- **Nested guidelines** (with `repoGuidelines`). For each folder that holds a changed file, the nearest `AGENTS.md` or `REVIEW.md` above it, below the repo root (`src/api/AGENTS.md`, then `src/api/REVIEW.md`, then `src/AGENTS.md`, …), from the base branch. At most 6 forge reads per review and 6 files; folders are taken in the order of the PR's files, and a file found for one folder is sent once. From the clone (same fallback as above) reads are local, so only the 6-file cap applies, and files the PR changes are skipped. Each is labelled with its path, and the model is told a file in a subfolder applies to the files under that folder. They go after the root files.
- **Guideline budget** (`guidelineBudgetChars`, default 12,000, 2,000–60,000). Characters for all guideline files together, root and nested; each file gets at most half (6,000 at the default). Reviews → Reviewers → Review context → **Guideline characters**.
- **CI status** (`ciContext`). One line: how many checks ran at the head commit, which are failing and which are still running. The model is told not to repeat a failure CI already shows, but to point at the change that likely causes it. In verdict mode, `holdApprovalOnFailingCi` (on by default) stops a clean review from approving while a check is failing: it posts a COMMENT review instead and the reply starts "Not approving while CI is failing (unit)."
- **Failing CI logs** (`ciLogs`, with `ciContext`). When a check is failing, the condensed log of up to two failing jobs (about 5,000 characters in all, error lines with context, failing test names) goes with the review, fenced as untrusted data. The model is asked to point at the change that most likely breaks it. Needs a forge that serves job logs (GitHub Actions, GitLab CI); others send the one-line status only.
- **Why CI failed** (`ciFailures`, with `ciContext`, off by default). A fuller take on failing CI logs, and used instead of them when on. See [Why CI failed](#why-ci-failed).
- **Comments already on the PR** (`prDiscussion`). The newest 20 comments from people and other bots (about 6,000 characters at most), with their file and line, fenced as untrusted data. This reviewer's own comments are left out. The model is told not to repeat a point one of them already makes.
- **Linked issues** (`linkedIssues`). "Fixes #12", "closes acme/api#12", "resolves https://github.com/acme/api/issues/12" and similar in the PR description: up to two issues in the same repo, title and description (1,500 characters), so the model can check the change does what the issue asked.
- **Linked tickets** (`ticketContext`). Jira or Linear keys the PR names: `PAY-123` in the title, the head branch (any case: `feature/pay-123-refunds`) or the description, at most 2, title first. Keys that name a standard or an encoding (`CVE-2024-1234`, `UTF-8`, `ISO-8601`, `SHA-256`, `RFC-7231` and similar) and keys inside paths are left out. Each is read with the Jira, then the Linear, account in Settings → Integrations (the same accounts agents use; see [integrations.md](integrations.md)), 8 seconds at most per read, and goes with the review as a "Linked tickets" section: key, summary, type, status and description (Jira's rich text as plain text), with an "Acceptance criteria" section moved first and the whole cut at 1,500 characters, fenced as untrusted data. The model is told to check the change against the acceptance criteria and not to raise work the ticket leaves for later. The trace says which tickets were read and which couldn't be (`Linked tickets: read PAY-123 (jira); couldn't read OPS-4`), or that the PR names tickets but no account is set up. A missing account, a timeout or an unknown key never fails a review.
- **Production context** (`productionContext`). Unresolved Sentry issues with a stack frame in a changed file and recent incident.io incidents that name one, read with the accounts in Settings → Integrations. See [Production context](#production-context).
- **Feature flags** (`flagContext`). Flag checks the PR adds, removes or changes code inside, risky code with no flag, and (with a LaunchDarkly or Unleash account) each flag's rollout, fenced as untrusted data. See [Feature flags](#feature-flags).
- **Production context** (`productionContext`). Unresolved Sentry issues with a stack frame in a changed file, recent incident.io incidents that name one, and Datadog and PagerDuty for the services the changed files map to, read with the accounts in Settings → Integrations. See [Production context](#production-context).
- **Coverage of changed lines** (`coverage`, off by default). Which added lines the coverage report CI already made for the head commit says no test runs, fenced as untrusted data. See [Coverage of changed lines](#coverage-of-changed-lines).
- **Uses in other repos** (`crossRepoImpact`, off by default). Uses, in the other linked repos, of exports, routes, events, schema fields and env keys the PR removes, renames or changes, fenced as untrusted data. See [Cross-repo impact](#cross-repo-impact).
- **Other open PRs** (`overlapCheck`, off by default). Open PRs into the same branch that edit the same lines or use a name this PR removes or renames, fenced as untrusted data. See [Open-PR overlap](#open-pr-overlap).
- **Docs that mention changed names** (`docsDrift`, off by default). Doc lines that still name an export, flag, config key, env var, route or event the PR removes or renames, fenced as untrusted data; each is also a finding. See [Docs drift](#docs-drift).
- **Analyzer hits** (`analyzers`). Semgrep and ast-grep hits on the changed files, from rules you configure, fenced as untrusted data. See [Trusted analyzers](#trusted-analyzers).
- **Dependency changes** (`dependencyCheck`). What the PR changes in manifests and lockfiles, which the diff leaves out, fenced as untrusted data. See [Dependency check](#dependency-check).
- **Suggested fixes** (`suggestions`). An inline finding may carry a replacement for its line, or for its whole range when it has one (see below). GitHub shows it as a ```` ```suggestion ```` block the author can apply in one click, GitLab as ```` ```suggestion:-0+0 ```` (`-2+0` for a three-line range), other forges as a plain code block. Findings outside the diff never carry one.

## Why CI failed

With **Explain why CI failed** on (`ciFailures.enabled`, off by default; needs `ciContext`), a review of a PR with a failing check reads why it failed before the model runs, and the reply says so.

- **Which checks.** The failing checks at the head commit, most relevant first: failures before cancelled runs, tests, builds, type checks and lint before deploys, previews and coverage, likely flaky ones last, then the forge's order. At most `maxJobs` (default 2, 1–5) are read; the reply counts the rest.
- **The log.** GitHub Actions: the job log of the check run (the check-run id is the job id); a check from another app gets its output text and annotations. GitLab: the job trace. Each is cut down to its error section the same way as `ciLogs` (error lines with context, the head and tail, failing test names, the exit code), at most `maxLogChars` characters per check (default 4,000, 800–12,000). Other forges are skipped with a trace note (`CI failures: skipped, job logs aren't available on Bitbucket`); `ciLogs` still applies there.
- **What the model gets.** A "CI failures" section after the CI status line, fenced as untrusted data: per check its status, summary, failing tests and trimmed log. The model is told to work out the cause, raise a finding on the changed line that causes it (category `bug`, or `tests` for a test the change broke or left outdated) naming the check, or say in the summary that it looks unrelated to the diff.
- **Flaky or pre-existing** (`flaky`, default on). A check counts as likely flaky / pre-existing when the same check both failed and passed at the head commit (a re-run: GitHub check runs with `filter=all`, GitLab retried jobs), or its newest run on the base branch's latest commit failed. The section marks it and the model is told not to blame the PR for it. GitHub and GitLab only; elsewhere nothing is marked.
- **In Slack.** One line per check read, after the summary:

  ```
  🔴 CI: `unit` failed — failing test: src/cart.test.ts > cart > applies discount (see #2)
  🔴 CI: `e2e` failed — likely flaky / pre-existing (passed on a re-run) — Timed out waiting for http://localhost:3000
  ```

  The cause is the failing tests, else the first error line that says more than "exit code 1", else the check's summary. `(see #2)` points at the finding that names the check. The run records the checks, causes and flaky marks (`ciFailures` on the run), and the trace says what was read (`CI failures: read unit, e2e (likely flaky)`).
- **Never in the way.** A log that can't be read leaves a note in its place; any other error leaves the section out with a trace note. It never fails a review. When it sent a section, `ciLogs` is not sent as well.

Settings: Reviews → Reviewers → **Review context** → **Explain why CI failed** (under **Tell the model about CI**), with **Spot flaky and pre-existing failures**, **Failing checks read** and **Log characters per check**.

## Production context

With **Production context (Sentry, incident.io)** on (`productionContext.enabled`, the default), each review reads what the changed code does in production before the model runs, with the Sentry and incident.io accounts in Settings → Integrations (see [sentry.md](sentry.md) and [incidentio.md](incidentio.md)). Without either account it does nothing. It only reads.

- **Which files.** Up to 10 changed source files, most-changed first. Deleted and new files (no production history), lockfiles, generated and vendored files, tests, docs, config and `ignorePaths` are left out.
- **Sentry** (`sentry`). Unresolved issues with a stack frame in one of those files, most frequent first, over the last `lookbackDays` (default 14): `is:unresolved stack.filename:["*auth/refresh.*", …]`. A file is matched by its folder and name with any extension, so built `.js` frames match a `.ts` source. Files are batched, so a review makes at most 3 searches. `sentryProjects` picks the projects per repo (`{ "acme/api": ["api", "api-worker"], "acme/*": ["web"] }`, first match wins, any case; `org/project` names a second Sentry org); a repo with no row searches every project the token can see, one search per project, at most 3 projects. Each issue is tied to the changed file it most likely came from (its top frame's file, then its culprit).
- **incident.io** (`incidents`). Recent incidents (the newest 100) created within the lookback window whose name or summary names a changed file (`refresh.ts` or `refresh`), its folder (`auth`) or the repo. Names too common to mean anything (`index`, `src`, `utils`, `api`, `main` and the like) don't count.
- **What the model gets.** A "Production context" section after the linked tickets, fenced as untrusted data, at most 3,000 characters: the busiest `maxItems` issues (default 5) and up to `maxItems` incidents, one line each:

  ```
  API-1A2 (api) 3,104 events / 212 users in 14d, last seen 2h ago — TypeError: Cannot read 'id' of null in refreshSession — src/auth/refresh.ts (hot)
  INC-42 (Resolved, Major) 3d ago — Login outage: token refresh failed — names src/auth/refresh.ts
  ```

  The model is told to check whether the change fixes, worsens or touches a failing path listed there, to name the issue or incident in a finding when it is relevant, and not to raise a finding only because an error exists.
- **Hot files.** A changed file is hot when its Sentry issues had at least `hotEvents` events (default 100) in the window. The section lists hot files and asks for extra care there.
- **Stricter on hot code** (`strictOnHot`, off by default). When a changed file is hot or an incident names it (by file or folder; naming only the repo doesn't count), that review runs with the severity floor down to `minor` (unless the request set a floor, or it is already `nit`; path rule floors come down too), every finding but nits double-checked (`verifyFindings` on, `verifyScope` `all`) and, when [proving](#proving-findings) is on, up to 5 findings proved. Proving is never turned on by this. Only that run changes, never the saved reviewer; nothing already stricter is loosened.
- **Never in the way.** The Sentry and incident.io lookups run side by side, 10 seconds at most in all. An error, a timeout or a missing account leaves that part out. The trace says what was found (`Production context: 3 Sentry issues (2 hot files), 1 incident`, plus `couldn't read Sentry: …` on an error) and what strict mode raised (`Strict on hot code: floor major → minor, double-check every finding`). The usage line ends with `prod: 3 issues, 1 incident`, and `🔥 hot` when strict mode applied.
- **Datadog** (`datadog`, needs `datadogServices`) and **PagerDuty** (`pagerduty`, needs `pagerdutyServices`). See [Datadog and PagerDuty](#datadog-and-pagerduty).
- **Benchmark and shadow runs** never read production context: they replay a pinned commit, and today's errors aren't what that commit's reviewers saw.

Settings: Reviews → Reviewers → **Review context** → **Production context (Sentry, incident.io, Datadog, PagerDuty)**, with the lookback, items, hot threshold, **Stricter on hot code**, a **Sentry projects per repo** box (`owner/repo = project, project`, one repo per line), and the Datadog and PagerDuty boxes below. The health check notes when it is on with no Sentry or incident.io account (`production-context`), or with a Datadog or PagerDuty service map and no account for it (`production-services`), never as a warning.

### Datadog and PagerDuty

These two read per service, not per file, so they need a service map: without one they do nothing.

- **Accounts.** Settings → Integrations → **Datadog**: pick the site (US1 `datadoghq.com`, US3, US5, EU1 `datadoghq.eu`, AP1, AP2 or US1-FED `ddog-gov.com`; the API is `https://api.<site>`), paste an API key and an application key with `metrics_read`, `logs_read_data` and `monitors_read`. **PagerDuty**: a read-only REST API key; Base URL `https://api.pagerduty.com` (`https://api.eu.pagerduty.com` for EU accounts). Keys are kept in the encrypted vault like every integration token, never in the reviewer config.
- **Service maps** (`datadogServices`, `pagerdutyServices`). One rule per line in Settings, `owner/repo = service` or `owner/repo:path/glob = service, service` (`acme/mono:services/billing/** = billing-api`). `*` is allowed in the repo, any case. Each changed file (removed ones aside; new files count) takes the services of the first rule that matches it, and the services with the most files come first, at most 3 per source. For PagerDuty the values are service ids (`PABC123`, from the service's URL).
- **What Datadog gives**, per service, side by side: the error rate (`errors` ÷ `hits`) and the p95 over the last 24 hours against the 7 days before (`GET /api/v1/query` over 8 days, split at 24 hours; p95 is the mean of its points), the 3 commonest error-log messages in the last day (`POST /api/v2/logs/analytics/aggregate`, `service:<name> status:error`, grouped by `@error.message`), and the monitors in Alert or Warn now tagged `service:<name>`, by monitor tag and by scope (`GET /api/v1/monitor` with `monitor_tags` and with `tags`, `group_states=alert,warn`). The metric queries are configurable (`datadogQueries`): by default `sum:trace.http.request.hits{$filter}.as_count()`, `sum:trace.http.request.errors{$filter}.as_count()` and `p95:trace.http.request{$filter}` (seconds), where `$filter` is `service:<name>`, plus `,env:<datadogEnv>` when one is set; `$service` and `$env` work too. Use your framework's operation (`express.request`, `rack.request`, …) when it isn't `http.request`.
- **What PagerDuty gives**: one `GET /incidents` for the mapped services over `lookbackDays` (newest 100): per service the count, how many are triggered or acknowledged now, and up to `maxItems` incidents (open first, then newest) with number, status, urgency, age and title.
- **What the model gets.** The service lines go first in the same fenced "Production context" section, under the same 3,000-character cap:

  ```
  billing-api: error rate 2.4% in 24h vs 0.30% over the 7d before (10,000 requests); p95 820ms vs 310ms; error logs in 24h: "Timeout calling ledger" ×802; ALERTING NOW: Billing 5xx (Alert, P1) — covers services/billing/charge.ts
  Billing (PABC123) 3 incidents in 14d, 1 OPEN NOW — #1234 (triggered, high urgency, 2h ago) Billing 5xx spike; … — covers services/billing/charge.ts
  ```

  The model is told that a service with an open incident or an alerting monitor is unstable now, so a change to it is riskier: it should rate the [risk](#risk-walkthrough-and-test-plan) higher and review those changes with extra care. The services in trouble are named.
- **Stricter on hot code** also applies when a changed file belongs to a service with an alerting monitor or an open PagerDuty incident.
- **Never in the way.** Both run beside the Sentry and incident.io lookups under the same 10-second limit, with no caching (each review reads fresh). A failed or slow call leaves that part out (`couldn't read Datadog logs: HTTP 403 …`). The trace adds `1 Datadog service (2 alerting monitors), 3 PagerDuty incidents (1 open)`, and the usage line `2 alerting monitors, 3 PagerDuty incidents (1 open)`.

## Feature flags

The same diff can be a careful 5% experiment or a change everyone gets at once. With **Feature flags** on (`flagContext.enabled`, the default) the reviewer finds the flag checks a PR touches and tells the model, so the [risk line](#risk-walkthrough-and-test-plan) can say how much traffic the change really reaches: `` 🔴 Risk: high: Behind `new_refresh` (100% in production), so effectively live; changes token refresh. ``

1. **Flag checks, from the diff.** No model and no network. A check is a call to a known helper with the flag key first: LaunchDarkly (`variation`, `boolVariation`), Unleash (`isEnabled`), PostHog (`isFeatureEnabled`, `useFeatureFlagEnabled`), Statsig (`useGate`, `checkGate`), GrowthBook (`isOn`, `useFeatureIsOn`), OpenFeature (`getBooleanValue`, `useBooleanFlagValue`), `useFlag`, `useFeatureFlag`, `featureFlag`, `featureEnabled` and the snake-case forms Python SDKs use (`is_enabled`, `is_feature_enabled`, …), plus your own names in `helpers` (`features.isOn`). The key is a string literal or a `Flags.NEW_UI`-style constant. Property reads of a `flags` / `featureFlags` object (`flags.newCheckout`, `featureFlags["dark-mode"]`) count too. A call with no key (`logger.isEnabled(level)`) and commented-out lines don't. Tests and `ignorePaths` are skipped.
2. **What the PR does with them.** A check on an added line is *added*; on a removed line, *removed*, which means the code it guarded now runs for everyone. The same key removed and added again in one file is a move and counts as neither. A changed line indented under an existing `if (flag…)` (or `{flag && (`, `? (`, `when`) in the same hunk is *inside a check*.
3. **Risky code with no flag** (`warnUnflagged`, on by default). A changed file with no flag check anywhere in its hunks, whose path is about auth (`auth`, `login`, `session`, `token`, `permissions`, …), payments (`billing`, `checkout`, `invoice`, `stripe`, …) or migrations (`migrations/`, `*.sql`), or whose added lines delete data (`DELETE FROM`, `DROP TABLE`, `TRUNCATE`, `.deleteMany(`, …). The model is told to mention it in the risk reason when a defect there would reach everyone at once, not to raise a finding for it. A migration can't sit behind a flag; the model is asked to check that it is reversible instead.
4. **Rollout** (`provider`: `launchdarkly` or `unleash`, default `none`). With an account of that kind in Settings → Integrations, up to 8 flags found in the diff (string keys first; `Flags.X` constants are skipped, since they aren't the key the service knows) are read side by side, 10 seconds at most in all, from `environment` (default `production`) and `project` (default `default`):
   - **LaunchDarkly**, `GET /api/v2/flags/{project}/{key}?env={environment}` with a Reader-role access token: off, on for everyone, a percentage rollout (the weight of the variations that are `true`, or not the off variation for non-boolean flags) or default-off with targeting rules or individual targets.
   - **Unleash**, `GET /api/admin/projects/{project}/features/{key}` with an admin or personal access token: whether the environment is enabled, and its strategies (`default` or an unconstrained rollout at 100 is on for everyone, a lower `rollout` is partial, constraints or user, IP and host lists are targeted).

   A flag the service doesn't know is noted as not found. An error or a timeout leaves that flag's rollout out.

The model gets a fenced "Feature flags" section, one line per check: `` Adds a check of `new_refresh` (useFlag) at src/auth/refresh.ts:42 (on for everyone in production), so the gated code is effectively live for everyone. ``, `` Removes the check of `legacy` at src/a.ts:10 (20% rollout in production): the code it guarded now runs for everyone. Exposure goes from 20% to 100%. ``, `Changes payments code with no flag check in the file: src/billing/charge.ts.` At most 2,500 characters.

- **Trace and usage line.** The trace says what was found (`Feature flags: 1 check added, 1 change inside a check, 1 risky file without a flag; rollout of 2 (LaunchDarkly)`, plus `couldn't read new_refresh: HTTP 401` on an error). The usage line ends with `flags: new_refresh 100%, legacy off`, or `flags: 2 checks` without a rollout source.
- **Benchmark and shadow runs** still scan the diff but never read rollout: today's rollout isn't what that commit's reviewers saw.
- **Read-only.** The reviewer only reads flags; it never changes a rollout.

Settings: Reviews → Reviewers → **Review context** → **Feature flags**, with **Rollout from** (None, LaunchDarkly, Unleash), **Environment**, **Project**, **Point out risky code with no flag** and **Your own flag helpers**. Add the account under Settings → Integrations → LaunchDarkly or Unleash. The health check notes when a rollout source is set with no account of that kind (`flag-context`, never a warning). It can be set per repo (`repoOverrides`, `.locus/review.yml`).

## Coverage of changed lines

With **Coverage of changed lines** on (`coverage.enabled`, off by default), each review reads the coverage report CI already produced for the PR's head commit and works out which lines the PR adds that no test runs. Nothing runs on this machine: it only reads a report that exists.

- **Where the report comes from**, tried in order:
  1. **A CI artifact** (`artifact`, default `coverage`). On GitHub, the newest unexpired Actions artifact with that name from a workflow run at the head commit (the token needs Actions read access). On GitLab, the artifacts archive of the newest job with that name in a pipeline for the head commit. The zip is downloaded (50 MB at most; the redirect to storage is fetched without the token) and the report is found inside it. Other forges skip this step, and an empty `artifact` skips it.
  2. **A path in the repo** (`path`, empty by default): a report file, or a folder holding one (searched two levels down), in the clone of the head commit, for teams that commit the report. Without a clone (`cloneRepo` off, or the clone failed) the path is read through the forge at the head commit instead, trying `lcov.info`, `coverage-final.json`, `cobertura-coverage.xml`, `coverage.xml` and `coverage-summary.json` under a folder.
  3. **Codecov is not read.** Locus has no stored Codecov credential to call its API with, so a team on Codecov also uploads the report as a CI artifact.
- **Formats.** lcov (`lcov.info`, `*.lcov`), Cobertura XML (`coverage.xml`, `cobertura-coverage.xml`) and Istanbul `coverage-final.json`, which have line and branch data, and Istanbul `coverage-summary.json`, which only has totals per file (the review then says "Changed files covered" and gives whole-file percentages). When an artifact or folder holds several reports, the most detailed format wins and up to 10 files of it (shards, packages) are merged.
- **Paths.** Report paths are matched to repo paths whatever CI prefix they carry: an absolute path (`/home/runner/work/api/api/src/a.ts`, `C:\build\src\a.ts`, `file://…`) matches the repo path it ends with, Cobertura `<source>` roots are tried, and a path relative to a package (`src/a.ts` in a report made in `packages/web`) matches the one changed file that ends with it (a bare `index.ts` that could be several files matches none).
- **What counts.** Lines the PR adds in changed source files; removed files, tests, generated and vendored files and `ignorePaths` are left out. Of those, the lines the report instruments (blank lines, comments and types aren't), how many ran, and the branches on them. A run of added lines with no covered line in it is an uncovered range. A changed source file the report doesn't name is listed as not in the report and not counted.
- **What the model gets** (API models). A "Coverage of changed lines" section, fenced as untrusted data, at most 2,500 characters: the summary, then per file the covered count, up to 8 uncovered ranges and the lines where not every branch was taken, most uncovered file first; files missing from the report; and the fully covered files on one line. The model (and the `tests` [specialist pass](#specialist-passes), which gets the same message) is told to base `tests` findings on it, not to raise a missing-test finding for covered lines, and that a covered line can still lack a real assertion. A CLI agent's prompt is already sized to its command line, so it gets no section; the summary and findings below still apply.
- **Findings** (`findings`, off by default). Minor `tests` findings with `high` confidence and `source: "coverage"` for the largest uncovered ranges of at least `minLines` changed lines (default 5) in non-test files, at most `maxFindings` (default 3), on the range's lines: "Lines 12-18 (7 changed lines) aren't run by any test in CI…". One that overlaps a `tests` finding the model raised on the same file is left out. They go through the floor, filters and comment cap like the model's, but not to the double-check.
- **Where it shows.** The final Slack reply gets a line under the risk line (in the `{risk}` placeholder, so custom templates that place `{risk}` show it too): `🧪 Changed lines covered: 72% (36/50), branches 3/6`. With `minPercent` set (1–100) and the changed lines below it, the line adds "Below the team's 80% target". The run records `coverage` (source, format, covered, instrumented, percent, branches, files, missing files, uncovered ranges, target). The trace says which report was read and what it showed (`Coverage: artifact coverage (lcov): Changed lines covered: 72% (36/50); 3 uncovered ranges`).
- **Never in the way.** All lookups share a 45-second budget, and the artifact is fetched while the repo is cloned. No report, an expired artifact, a token without Actions access or an unreadable file is a trace note (`Coverage: no report found (no artifact `coverage` from a workflow run at abc1234; …)`), and the review goes on without coverage.
- **Benchmark and shadow runs** don't read coverage: a pinned replay's artifacts have usually expired.

Settings: Reviews → Reviewers → **Review context** → **Coverage of changed lines**, with **CI artifact**, **Path in the repo**, **Target (%)**, **Flag large uncovered ranges**, and with findings on, **Smallest range (lines)** and **Findings per review**. `repoOverrides` can set `coverage` per repo (another artifact name or path).

## What a finding carries

The output contract asks for each finding:

```json
{"path": "src/http/retry.ts", "start_line": 18, "line": 20, "severity": "minor", "confidence": "high", "category": "performance", "body": "Retries 401s with no backoff. Stop on 401.", "suggestion": "…"}
```

- **`confidence`**: `high` when the model can point at the code that proves the problem, `medium` when it is likely but rests on code the model hasn't read, `low` for a suspicion. A missing or unknown value reads as `medium`. With the diff only, the model is told a finding that depends on code outside the diff is `low` at most.
- **`category`**: `bug` (wrong behaviour, data loss, races, error handling), `security`, `performance`, `tests` (missing or wrong tests), `design` (contracts, API shape, maintainability) or `style`. A missing or unknown value is left out.
- **`start_line`** (optional): the first line of a problem that spans several, with `line` its last. Both must be lines the diff shows, with none missing between them. One that isn't a whole number below `line`, or whose range the diff doesn't show in full, is dropped and the finding is anchored on `line` alone; a finding outside the diff never keeps one. GitHub posts it as a multi-line comment (`start_line` / `line`), and a suggestion replaces the whole range. Azure DevOps anchors the thread on the range (`rightFileStart` / `rightFileEnd`). Gitea, Forgejo and the body-only forges comment on `line`. Dismissals, resolved threads and "follows the code" all key on `line`, so they work the same for a range.

- **`source`** (set by Locus, never by the model): `secret-scan` or `dependency-check` on findings from the [model-free checks](#secret-scan), `coverage` on [coverage findings](#coverage-of-changed-lines). Neither goes to the [double-check](#double-checking-serious-findings).

**Ranking and filters.** After `minSeverity`, findings in `skipCategories` and findings less sure than `minConfidence` are dropped (a blocker never is: it goes to the double-check instead), then dismissed ones. What's left is sorted by severity, then by confidence (high, medium, low), and cut to `maxComments`, so a sure major beats an unsure one for the last slot.

**Where they show.** The Slack list and the forge review tag each finding with its category, and with "low confidence" when it is: ``2. *minor* _performance_ `src/http/retry.ts:18-20` …``, `**#2 · minor · performance**: …`. Runs and the state file keep both fields, and the trace lists the settled findings as `#1 major/high bug src/a.ts:42`.

## Secret scan

With `secretScan` on (the default, Reviews → Reviewers → Review context → **Scan added lines for secrets**), every line the PR adds is checked for credentials before the model runs, with regexes and no model call. That covers every file in the PR's patches, including the lockfiles and generated files the diff leaves out, but not binaries or removed files.

- **What counts.** AWS access key ids and secret keys, GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), GitLab tokens (`glpat-`), Slack tokens (`xoxb-`, …) and webhooks, Stripe live keys, Anthropic and OpenAI API keys, Google API keys, npm tokens, private key blocks, and a value of 16 or more characters assigned to a name like `secret`, `token`, `password`, `api_key` or `credential`.
- **What doesn't.** Values that look like placeholders (`example`, `your-…`, `changeme`, `xxxx`, `${…}`, `process.env`, …), and values with too little entropy to be a real key (`ghp_aaaa…`). In test and fixture paths (`test/`, `fixtures/`, `*.test.ts`, `*.example`, …) only the provider-specific shapes count: the generic name rule and private key blocks are skipped there, since test keys are common. At most 20 hits per review, one per line.
- **A hit is a blocker.** Each becomes a `blocker` `security` finding with `high` confidence and `source: "secret-scan"`, on the line it was found. No severity floor, `skipCategories`, `minConfidence` or comment cap drops it (it takes one of the `maxComments` slots), and it never goes to the double-check, so the model can't argue it away. A human dismissal ("won't fix #1", a false positive) still drops it. The verdict counts it like any blocker. The model's own security finding within a line of a hit is left out, so the problem is posted once.
- **The secret is never posted.** The finding, the Slack reply and the PR review show only its first 4 characters and its length (`ghp_… (40 chars)`). The user message the model gets has every hit replaced with `[redacted GitHub token: ghp_… (40 chars)]`, and anything the model quotes back (it can still read the file from the clone) is masked the same way before posting.
- **Where it shows.** The usage line says `secret scan: 1 credential`, the trace lists each hit (masked) with its place, and the run records `secrets`.

The finding says to revoke and rotate the credential: removing it from the branch isn't enough, since it stays in git history.

## Dependency check

The diff leaves lockfiles out, so on its own the model never sees a new package or a version change. With `dependencyCheck` on (the default, Review context → **Check dependency changes**), the reviewer reads the PR's manifest and lockfile patches, with no model call:

| Ecosystem | Files |
| --- | --- |
| npm | `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` (classic and Berry), `pnpm-lock.yaml` |
| PyPI | `requirements*.txt` / `.in`, `pyproject.toml` (PEP 621 lists and Poetry tables), `poetry.lock` |
| Go | `go.mod`, `go.sum` |
| crates.io | `Cargo.toml`, `Cargo.lock` |
| RubyGems | `Gemfile.lock` |

- **What it finds.** Packages added, removed, upgraded or downgraded; upgrades and downgrades across a major version (a minor one under 1.0); new lifecycle scripts in `package.json` (`preinstall`, `install`, `postinstall`, `prepare`); packages the lockfile says run an install script (`hasInstallScript`) on a line the PR adds; and new npm or PyPI names one edit (two for longer names) away from a popular package (`lodahs` → `lodash`), from a short built-in list. A package's versions come from its lockfile when the PR changes one, so they are resolved versions, and its place is the manifest line when the manifest changes too (that line is in the diff, so a finding on it can be inline).
- **It reads patches, not files.** It works from the lines the forge shows, so it is heuristic: a version change outside the patch context, or an unusual file layout, can be missed. A forge that leaves out the patch of a very large lockfile gives nothing to read.
- **To the model.** The changes, scripts and near-names go with the review as a fenced "Dependency changes" section (at most 60 changes, 5,000 characters), with the instruction to check that new and upgraded packages are used correctly, that a major upgrade's breaking changes are handled and that new install scripts are needed.
- **On the PR.** The forge review gets a "Dependency changes (2 added, 1 upgraded (1 major))" section after the findings, collapsed on GitHub and GitLab.
- **In Slack.** The usage line says `deps: 2 added, 1 upgraded (1 major), 1 known vulnerability`. The trace lists the files read, and the run records the counts as `dependencies`.
- **Lockfile-only PRs.** A PR that changes only lockfiles and generated files is normally skipped ("no reviewable changes"). When the dependency check or the secret scan has something to say, it is reviewed instead: the model gets the dependency section and no diff. A follow-up that only changes lockfiles since the last review is still skipped.

### Known vulnerabilities

With `dependencyAdvisories` on too (the default, **Look up known vulnerabilities**), the added and changed versions that are resolved (from a lockfile, or pinned: `"1.2.3"`, `==1.2.3`, Cargo's `=1.2.3`; ranges like `^1.2.0` are not looked up) are sent to the [OSV](https://osv.dev) database: one `POST https://api.osv.dev/v1/querybatch` with at most 50 package names and versions, then `GET /v1/vulns/<id>` for at most 10 of the advisories it returns, for their severity, summary and fixed version. Nothing else from the PR is sent. The lookup has 8 seconds in all and runs while the rest of the context is read.

- Each advisory becomes a `security` finding with `high` confidence and `source: "dependency-check"`, on the package's line: "lodash 4.17.20 has a known vulnerability, GHSA-…: Prototype pollution. Upgrade to 4.17.21 or later." Its severity comes from the advisory: GitHub's `CRITICAL` is a blocker, `HIGH` major, `MODERATE` minor and `LOW` a nit, else the CVSS score (9+, 7+, 4+), else major. Unlike a secret, it goes through the usual floor and filters, but it isn't double-checked.
- A failed or slow lookup is a trace note ("OSV lookup failed: …"), and the model is told vulnerabilities weren't checked. It never fails a review.
- Turn it off when the server can't reach `api.osv.dev`, or when package names shouldn't leave your network.

### Licences

With `dependencyLicenses.enabled` (off by default, **Check licences of new packages** under **Check dependency changes**), each package the PR adds, upgrades or downgrades has its licence held against a policy.

- **Where the licence comes from.** The lockfile first: npm v7+ `package-lock.json` carries `"license"` for each package, so those need no request. Otherwise the package's registry, with its name and version only: `GET https://registry.npmjs.org/<name>/<version>`, `https://pypi.org/pypi/<name>/<version>/json` (`license_expression`, else the `License ::` classifiers, else a short `license` text), `https://crates.io/api/v1/crates/<name>/<version>`, `https://rubygems.org/api/v2/rubygems/<name>/versions/<version>.json`. A range (`^1.2.0` with no lockfile change) is read at the registry's latest version. Go modules have no licence in a registry and aren't checked.
- **Limits.** At most `maxLookups` registry reads per review (default 30), 6 at a time, 8 seconds in all, alongside the OSV lookup. Answers are cached in memory for a day. Packages over the cap, failed reads (a 404, an HTTP error, a timeout) are a trace note ("Licence check: 2 packages not checked: …") and a line for the model, never a finding, and never fail the review.
- **The policy.** `deny`: SPDX ids or globs (`*` any run, `?` one character, any case, whole id) that are never accepted. The default is `AGPL-*`, `GPL-*`, `SSPL-*`, `BUSL-*`, `CC-BY-NC-*`: strong copyleft and source-available licences. `GPL-*` doesn't match `LGPL-*`; LGPL, MPL and EPL are allowed unless you add them. `allow` (empty by default): when set, any licence it doesn't match is flagged too. Deny is checked first, so a denied licence is flagged even when allowed. A glob can match an exception too: `GPL-2.0-only WITH Classpath-exception-2.0`.
- **SPDX expressions.** `MIT OR GPL-3.0-only` passes when any alternative is accepted; `MIT AND GPL-3.0-only` only when every part is. Parentheses, `WITH`, operators in any case, the old `/` (`MIT/Apache-2.0`) and `+` (`GPL-2.0+` = `GPL-2.0-or-later`) spellings, and a few common names (`MIT License`, `Apache 2.0`, `GPLv3`) are read. A registry listing several licences side by side counts as a choice (`OR`).
- **Unknown.** No licence, `UNKNOWN`, `SEE LICENSE IN …`, or text that isn't an SPDX expression is "licence unknown", reported at `unknown` severity (default `minor`, or `off`).
- **Findings.** Each issue is a `security` finding with `high` confidence and `source: "dependency-check"`, on the manifest line that adds or upgrades the package (else the lockfile's): "left-pad 1.3.0 is licensed GPL-3.0-only, which the licence policy doesn't accept: GPL-3.0-only (denied: GPL-*). …". A violation has `severity` (default `major`). Like advisories, they go through the usual floor and filters, but aren't double-checked.
- **Where it shows.** The "Dependency changes" section for the model gets a line per issue (`- licence: left-pad 1.3.0 is GPL-3.0-only: …`, `- licence unknown: foo 2.0.0`), the usage line adds `1 licence issue, 1 licence unknown`, the trace lists each issue, and the run records `dependencies.licenses` (`checked`, `violations`, `unknown`, and up to 20 `issues`).
- **In `.locus/review.yml`.** `dependencyLicenses: { deny: [...], allow: [...] }` narrows the policy for that repo: its `deny` is added to the reviewer's; its `allow` becomes the allow list when the reviewer has none, else only entries both lists accept are kept (an empty result flags everything). It can't turn the check on, change severities or the lookup cap; those keys are ignored with a note.

## Risk, walkthrough and test plan

With `triage` on (the default, Reviews → Reviewers → Posting and severity → **Risk, walkthrough and test plan**), the output contract also asks for three things about the change as a whole:

```json
{"risk": {"level": "medium", "reason": "Touches token refresh and HTTP retries."},
 "walkthrough": [{"path": "src/auth/refresh.ts", "note": "Refreshes the access token on a 401."}],
 "test_plan": ["Log out while a refresh is in flight; no new token is issued."]}
```

- **`risk`**: `low`, `medium` or `high`, with a one-line reason: how likely the change is to break something or need a careful human look.
- **`walkthrough`**: one line per file or area that matters, at most 8.
- **`test_plan`**: at most 5 concrete manual or automated checks.

All three are optional. A reply without them, or with a value that isn't one of these, parses as before; a bare `"risk": "high"` (with `risk_reason`) and walkthrough rows written as `"path: note"` are accepted too. Each line is cut at 200 characters. The request is one fixed paragraph appended to the system prompt, so the prompt is still byte-stable per reviewer and caches; it costs a little more output per review.

**Where it shows.**

- **Slack.** The default `commented`, `approved`, `changesRequested` and `clean` templates put the risk on its own line under the summary (`{risk}`): `🔴 *Risk: high*: Changes how tokens are refreshed and revoked.` The walkthrough and test plan stay out of the reply, so it stays short. With `triageDetail` on (**Post the walkthrough and test plan in Slack**, off by default) they follow the final reply as a second reply in the thread. A custom template can place them itself with `{walkthrough}` and `{testPlan}`.
- **The PR.** The forge review body gets the risk line after the findings, then the walkthrough and the test plan (as `- [ ]` items). On GitHub and GitLab they sit in a collapsed `<details>` block, "Walkthrough and test plan"; Bitbucket, Azure DevOps, Gitea and Forgejo get the same as plain Markdown sections, since some of them print HTML as text.
- **Runs.** The run keeps them as `triage` (`GET /api/slack/reviewers/runs`, and the dry-run result).

A PR reviewed [in parts](#token-budget) shows the highest risk any part gave, and every part's walkthrough rows and test plan items, up to the same caps. [Specialist passes](#specialist-passes) are told to leave these out; the main pass's are used. Model text in Slack has `<`, `>` and `&` escaped, and on the forge HTML tags and code fences are neutralised, so it can't form links, mentions or markup.

## Release notes

With `releaseNotes` on (off by default; Posting → **Draft a release note**) the model also writes one line for a user-facing changelog, in the same reply as its findings: a few output tokens, no extra call. It is asked for plain words a user of the product would understand (what they can now do, or what was fixed), with no PR number or file names, and for `none` when users won't notice the change (refactors, tests, CI, internal tooling).

```
  └ Locus  📝 Left 2 comments on acme/api#482. Token refresh can race with logout.
           🟡 Risk: medium: touches token refresh and HTTP retries.
           📣 Release note: Sessions now refresh on their own instead of logging you out.
```

- **Slack.** Under the risk line of the final reply, so a custom template's `{risk}` carries it (it shows even with `triage` off).
- **The PR.** A `**Release note**: …` line in the forge review body, after the risk, walkthrough and test plan.
- **Nothing for `none`.** `none`, `n/a`, `internal only` and an empty or missing line show nothing.
- **Split PRs.** The longest part's line.
- **Kept.** The run in Settings keeps it (`releaseNote` on the run), so you can collect them for a release.

Overridable per repo (`repoOverrides`). Pure parts are `packages/shared/src/models/slackReviewReleaseNote.ts`.

## Suggested reviewers

`suggestReviewers` (Reviews → Reviewers → In the thread → **Suggest human reviewers**) names up to 3 people to ask for a human review, under the risk line of the final reply (`{reviewers}`):

```
👥 Suggested reviewers: bob (owns `src/auth/**`), carol (last changed `retry.ts`)
```

- `names` (the default): names only. Nobody is notified.
- `mention`: people mapped in `authorSlackIds` (**PR authors in Slack**) are @-mentioned; others still show by name.
- `off`: nothing is read or shown.

Where they come from, with no model call:

1. **CODEOWNERS.** The first of `.github/CODEOWNERS`, `CODEOWNERS` and `docs/CODEOWNERS` on the **base** branch, through the same forge file read as the guidelines (from the clone when the forge can't read files, unless the PR changes it). Each changed file gets the owners of the last rule that matches it, as on GitHub: a leading `/` or a `/` inside anchors a pattern to the root, otherwise it matches at any depth; `docs/*` matches only files directly in `docs`; a rule with no owners leaves its files unowned. Owners of the most changed files come first. Teams (`@acme/core`) show by name and are never mentioned. Files over 256 KB are ignored.
2. **Recent authors**, when there is a clone. The clone is a shallow copy of the PR head, so the reviewer fetches the base branch's last 100 commits into it (30-second limit) and reads `git log` over the changed files (at most 200 commits and 100 paths). People who changed more of these files come first, then the most recent. The reason says `last changed retry.ts`, or `changed 3 of these files recently`. A GitHub no-reply email gives the login, so it can map to a Slack member; other authors show by their commit name. If the fetch fails, the clone's own history is used, which is usually just the head commit.

The PR author, the forge account Locus posts as, and bots (`name[bot]`, `-bot`, dependabot, renovate, github-actions and similar) are never suggested. The trace says what was read and who was picked, and the run keeps the list as `suggestedReviewers`. Reading CODEOWNERS or the history never fails a review: whatever can't be read is left out.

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
   With [trusted analyzers](#trusted-analyzers) configured, each finding also comes with the analyzer hits within 5 lines of it, fenced, as evidence (not proof).
5. Rejected findings are dropped and downgrades applied (one that falls below `minSeverity` is dropped too). An `unsure` finding marked `low` confidence drops one severity (major to minor, minor to nit); any other `unsure` finding is posted as it is, so a blocker or major is only removed on evidence. Then the findings are renumbered and the verdict is derived again from what is left, as it always is, so a review whose only major was rejected approves (verdict mode) or comments instead of requesting changes.

The usage line says what happened: `· verified 3, dropped 1` (or `downgraded 1`; unsure low-confidence findings count as downgraded). If the check fails or its reply can't be read, the findings are posted as they were and the usage line says `couldn't verify findings, posted unchecked`. Verification never fails a review. Its tokens and cost are added to the review's usage and cost and to the budget ledger, and the trace shows the check's prompt, lookups, reply and decisions. The run records the model that checked (`verification.model`). When the review has already reached its `maxCostUsd` cap, the check is skipped (`not verified: at the cost cap`); the check's lookups stop at whatever is left of the cap.

**A second opinion.** By default the check runs on the review's own provider and model, and Settings says that a different model makes a more independent check. Set `verifyProviderId` / `verifyModel` (Settings → **Use a different model for the check**) to have another model judge the findings; the usage line then names it (`verified 2 (o4)`). With a CLI agent as the reviewer, the check runs the same CLI once more, read-only in an empty scratch folder (the code it needs is in the prompt), unless `verifyProviderId` names an API provider, which is cheaper and faster.

**With specialist passes**, the check runs once on the merged findings, after the passes, the same way.

**Why on by default.** It costs one small call (a few more with lookups), and only on reviews that have a finding to check, while a false major costs a REQUEST_CHANGES in verdict mode and a misleading "major" in comment mode. Turn it off with `verifyFindings: false`, or narrow it with `verifyScope: "serious"`. Reviews with nothing in scope never make the extra call.

## Proving findings

A quoted line is good evidence, but a failing test is better. With `proveFindings` on, the reviewer tries to prove serious bugs by running a test against the PR head. It is off by default. Turn it on under Reviews → Reviewers → Execution and verification → **Prove findings with a test**. It runs after the [double-check](#double-checking-serious-findings) and before posting:

```
  └ Locus  📝 Left 2 comments on acme/api#482. Token refresh can race with logout.
           1. major _bug, ✅ reproduced_ `src/auth/refresh.ts:42` Refresh runs after logout clears the session…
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
2. **The sandbox.** The clone is copied to `review-prove-*` next to it, so the same [clean-up](#clean-up) sweeps it after a crash. The copy is mounted into a Docker container started with no network and no credentials (see [Security](#security)). The image is `image`, by default the Locus agent image (`locus/agent`, with Node and Python). It must already be on the machine: the prover doesn't pull it, and without it the review notes `not proved: the image … isn't on this machine`. Without Docker the note is `not proved: no Docker`. Either way the review posts as usual.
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

## Visual check

Some breaks only show on the page: a button pushed under the footer, a label cut off at phone width, a page that renders blank. With `visualCheck` on (off by default; Execution and verification → **Visual check**) a PR that changes UI files gets screenshots of the routes it touches, posted in the review thread, and with **Inspect screenshots** a vision model looks at them.

```
  └ Locus  🖼 Visual check of https://web-git-feat.vercel.app (left: base, right: this PR): `/settings` at 1280px
           [visual-settings-1280.png]
  └ Locus  `/settings` at 390px (left: base, right: this PR)
           [visual-settings-390.png]
  └ Locus  📝 Left 2 comments on acme/web#88. …
           2. minor _bug_ `src/pages/Settings.tsx` Visual (/settings at 390px): the Save button overlaps the footer.
           … · visual check: 1 route, 1 finding
```

1. **UI files.** A changed (not removed) file matching `uiPaths` (default `**/*.{tsx,jsx,vue,svelte,css,scss,html}`, `{a,b}` allowed) counts as UI. A PR with none is not checked.
2. **Preview.** `previewUrl` is `deployments` (the default) or a URL template. With `deployments` the reviewer reads the forge's deployments of the PR head and takes the newest successful status with a URL, preferring environments named like a preview (`preview`, `pr-`, `review`, `staging`) and skipping `production`: GitHub `GET /repos/{owner}/{repo}/deployments?sha=<head>` and each deployment's statuses (Vercel, Netlify and Render set these), GitLab the project's last 50 successful deployments, matched by SHA (`environment.external_url`). Other forges need a template. A template fills `{number}`, `{branch}` (URL-encoded), `{branchSlug}` (lower case, other characters as `-`), `{sha}` and `{shortSha}`: `https://pr-{number}.preview.acme.dev`. With no preview the review notes `visual check skipped: no preview deployment found` and goes on.
3. **Routes.** `routes` maps file globs to route paths (Settings: one `src/pages/settings/** = /settings, /settings/billing` per line). Each changed UI file adds the routes of every line it matches, or `/` when it matches none, at most `maxRoutes` (1–8, default 3). Each route is screenshotted at every width in `widths` (up to 3, 320–2560 px, default 1280 and 390; narrower than 768 px is shot as a phone: 844 px tall, touch, mobile viewport; wider ones 900 px tall).
4. **Base.** With `baseUrl` set (your staging or production site), the same routes are screenshotted there and each image shows base on the left and the PR on the right. Empty: the preview alone.
5. **Posted.** Up to 8 images go in the review thread as the reviewer's `postAs` identity (`files.getUploadURLExternal` and `files.completeUploadExternal`, which need the `files:write` scope on that token; the health check lists it). Nothing is posted on a dry run, and benchmark replays don't run the check (a pinned head has no preview).
6. **Inspected.** With `inspect` (default on) the images go to the review's provider and model in one more call (1,500 output tokens at most) that asks only for visible problems the change introduced on the after side: overlaps, cut-off or overflowing text, missing content, collapsed layout, horizontal scrolling at a narrow width, a blank or error page. Each becomes a finding on the first changed file behind the route, with no line (so it is in the review body), category `bug`, and source `visual-check`; the floor, the comment cap and dismissals apply as usual, and the double-check skips them (it can't see the images). Its spend counts toward the cost cap, the daily budget and the usage line. A CLI agent can't be sent images: the screenshots are posted and the usage line says `not inspected: CLI agent`. The model must take image input; one that refuses leaves `inspect failed` on the usage line.

**Safety.** The browser is Chrome or Chromium from this machine, launched by playwright-core with Chromium's sandbox. It only opens public `http(s)` URLs: the preview and base themselves, and every request and WebSocket the pages make, are refused when they point at `localhost`, a loopback, private (RFC 1918, CGNAT), link-local or IPv6 unique-local address, a `.local` / `.internal` name, or carry a user name or password. Service workers and downloads are off. A page gets 20 seconds to load and 3 more to settle; the whole check 90 seconds. DNS is not pinned, so a public name that resolves to a private address is not caught: point `previewUrl` only at hosts you trust.

**Never in the way.** The screenshots are taken while the model reviews, and the check is awaited only when the findings settle. No browser, a failed page, a forge error or an inspect failure is a trace note and a word on the usage line (`visual check: 2 routes, 1 screenshot failed`), never a failed review. The run keeps what happened (`visual`: preview and base URL, each shot, images posted, findings, why it skipped).

Settings: Reviews → Reviewers → **Execution and verification** → **Visual check**. The health check warns when no Chrome or Chromium is found, or when the reviewer runs a CLI agent with inspect on. Pure parts are `packages/shared/src/models/slackReviewVisual.ts`; the browser, forge reads and model call are `apps/server/src/slack/reviewerVisual.ts`.

### Accessibility scan

With `visualCheck.accessibility` on (off by default; Visual check → **Accessibility scan**), axe-core runs on every page the visual check loads, preview and base, right after its screenshot. No extra page loads and no model call.

```
  └ Locus  📝 Left 3 comments on acme/web#88. …
           ♿ Accessibility: 2 new serious issues
           2. major _bug_ `src/components/SaveButton.tsx` Accessibility (/settings at 390px, serious): Elements must meet minimum color contrast ratio thresholds on `.save-button__label`. Fix: Element has insufficient color contrast of 2.1 (WCAG 2 AA 1.4.3, https://dequeuniversity.com/rules/axe/4.14/color-contrast)
           … · visual check: 1 route · accessibility: 2 new issues
```

```json
"visualCheck": { "enabled": true, "baseUrl": "https://staging.acme.dev",
  "accessibility": { "enabled": true, "minImpact": "serious", "rules": { "disable": ["region"] }, "maxFindings": 5 } }
```

1. **Scan.** axe's source (the `axe-core` package the server ships) is evaluated in the page through the browser's debugger protocol, so the page's Content-Security-Policy can't block it, then `axe.run` reports violations. Rules in `rules.disable` are off (unknown ids are ignored). A page gets 10 seconds; one axe can't scan is a trace note and counted (`accessibility: no new issues, 1 page not scanned`).
2. **Only new ones.** A route with a base scan reports the violations the base hasn't got, matched by rule id and axe's selector on the same route, at any width, at `minImpact` (`minor`, `moderate`, `serious`, `critical`; default `serious`) or above. Pre-existing ones don't nag.
3. **No base.** Without `baseUrl` (or when the base page failed), only `serious` and `critical` count. Those on an element whose id, class, `data-*` value or selector names a changed file (`SaveButton.tsx` ↔ `.save-button__label`; generic names like `index` or `Button` never match) are reported; when none map, all of them are.
4. **Findings.** At most `maxFindings` (1–20, default 5), the highest impact first. Each is category `bug`, source `visual-check`, confidence high, with no line, so it goes in the review body: `critical` and `serious` are major, `moderate` minor, `minor` a nit. It names the route and width, axe's help text, the selector, the first fix axe suggests, the WCAG level and criterion and axe's help URL. It goes on the changed file the element maps to, or the route's file when only one file led to the route, else on the PR. The floor, comment cap and dismissals apply; the double-check skips them.
5. **Reply.** The final Slack reply gets a line under the risk line (inside `{risk}`): `♿ Accessibility: 2 new serious issues`, `3 new issues (1 critical, 2 serious)`, `… in changed components` or `…, 5 shown`. None when nothing new was found. The usage line says `accessibility: 2 new issues`.
6. **Run and trace.** The run keeps `visual.accessibility`: `{ pages, failed, compared, scope, issues, existing, reported, byImpact }`. The trace notes each page axe couldn't scan, the totals (with how many the base already had) and each reported issue.

Pure parts (impact floor, base vs head diff, file mapping, findings and the line) are `packages/shared/src/models/slackReviewAccessibility.ts`; running axe is `apps/server/src/slack/reviewerAccessibility.ts`.

## Specialist passes

One review pass looks at everything at once and misses things. With `specialistPasses` on (off by default, Reviews → Reviewers → Execution and verification → **Specialist passes on large or risky PRs**), a PR that `specialistWhen` picks also gets extra focused passes besides the main review:

| Pass | Looks for |
| --- | --- |
| `security` | Auth and authorization checks, injection (SQL, shell, path, template), secrets in code or logs, unsafe deserialization, SSRF, missing input validation, data one tenant or user could reach for another. |
| `concurrency` | Races, check-then-act, async ordering and missing awaits, shared mutable state, retries and timeouts, idempotency, cancellation, locks, state left inconsistent after a failure. |
| `contracts` | Callers of changed or removed functions, types, exports, routes, events, schemas, migrations and config keys; API, wire and storage compatibility; silent changes to defaults and error shapes. |
| `tests` | Changed behaviour with no test, tests that don't test what they claim, assertions that can't fail, missing edge and error cases. |
| `iac` | Opt-in. Terraform/OpenTofu, Kubernetes manifests and Helm, CloudFormation/CDK, Dockerfiles, GitHub Actions workflows: over-broad IAM or RBAC, public exposure (`0.0.0.0/0`, public buckets), changes that force replacement or lose data (renamed resources, changed immutable fields, `force_destroy`), missing resource limits, unpinned images and actions, secrets in plain env, state and backends. Runs only when an infra file changed. |
| `privacy` | Opt-in. Personal data (emails, names, addresses, phone numbers, IPs, tokens, health or payment data) written to logs, analytics or telemetry events, error reports, caches or new storage; retention and deletion paths; data sent to third parties; missing consent or redaction. |
| `performance` | Opt-in. N+1 queries, unbounded loops, queries and pagination, work in hot paths and render loops, new queries with no index, synchronous I/O on request paths, large allocations, missing caching or cache invalidation bugs. |

```json
"specialistPasses": true,
"specialistPassesList": ["security", "concurrency", "contracts", "tests"],
"specialistWhen": { "minDiffLines": 200, "paths": ["src/auth/**", "migrations/**"] }
```

- **When.** `specialistWhen` works like a [model route](#model-routes)'s `when`: `minDiffLines` / `maxDiffLines` count added plus deleted lines in reviewable files (the ignore lists don't count), `paths` match a changed, not ignored, file, every condition set must hold, and `{}` matches every PR. The default is `{ "minDiffLines": 200 }`. On a follow-up that sends only the new commits, they are measured on those. Settings edits `minDiffLines` and `paths`. When the condition doesn't hold, the trace says why ("Specialist passes not run: 40 changed lines, under 200").
- **Relevant files.** A pass can have globs that make it relevant. Only `iac` has them by default: `**/*.tf`, `**/*.tfvars`, `**/*.hcl`, `**/k8s/**`, `**/kubernetes/**`, `**/helm/**`, `**/charts/**`, `**/Chart.yaml`, `**/values*.yaml`, `**/templates/**/*.yaml`, `**/kustomization.yaml`, `**/cloudformation/**`, `**/*.template.json`, `**/*.template.yaml`, `**/cdk.json`, `**/cdk*/**`, `**/Dockerfile*`, `**/*.dockerfile`, `**/docker-compose*.yml`, `**/docker-compose*.yaml`, `**/compose.yaml`, `.github/workflows/**` and `.github/actions/**`. A listed pass whose globs match no changed, not ignored, file is left out, with a trace note ("Specialist passes left out, no relevant file changed: iac"); when that leaves none, no pass runs ("Specialist passes not run: no changed file is relevant to iac"). `specialistWhen.passPaths` replaces a pass's globs (`{ "iac": ["deploy/**"] }`; `[]` makes it relevant to every PR), and `"relevantOnly": false` runs every listed pass regardless (Settings: **Only run a pass when relevant files changed**). This applies on top of `minDiffLines`, `maxDiffLines` and `paths`.
- **How.** After the main pass, each pass in `specialistPassesList` (default `security`, `concurrency`, `contracts` and `tests`; `iac`, `privacy` and `performance` run only when you add them) is a full review call with the same clone, tools, lookup rounds and context, up to 2 at a time. The system prompt is the review's own, byte for byte, so a provider that caches prefixes reuses it; the focus goes at the end of the user message, with a note to report only findings in that focus and to leave out risk, walkthrough and test plan. CLI agents run the same way, each pass as one more CLI run in the clone.
- **Merging.** Every finding is tagged with the passes that raised it (`passes` on the finding: `main`, `security`, …). Two findings are one when they are on the same file and on overlapping lines with similar wording or the same category, or within 3 lines (or both without a line) with closer wording. A group keeps the text and range of its most severe, then most sure, finding, at the highest severity and confidence in the group. When two or more passes raised it, its confidence goes up one level (`low` to `medium`, `medium` to `high`). The main pass's summary, earlier-finding status and triage are kept. Then the usual flow runs unchanged: floors, `skipCategories`, `minConfidence`, dismissals, the comment cap, the [double-check](#double-checking-serious-findings) and posting.
- **Failures.** A pass whose call fails, or whose reply isn't JSON, is left out with a trace note. It never fails the review.
- **Cost.** Each pass costs about one review, and with a clone each does its own lookups. Their tokens are added to the review's usage, cost and lookup count, and to the budget ledger. `maxCostUsd` covers the main pass and every pass together: a pass only starts while the review's spend is under the cap, and gets what is left of it. The usage line says what ran: `· 3 specialist passes`, or `· 1 specialist pass (tests failed; contracts skipped at the cost cap)`.
- **Not with parts.** A PR reviewed [in parts](#token-budget) (`splitLargePrs`) doesn't get specialist passes; the usage line says `specialist passes skipped: reviewed in parts`.
- **Trace and runs.** The trace notes when each pass starts, then each pass's prompt, lookups and reply as one block when it ends (so passes running at once don't interleave), then how many findings each pass had, how many were merged and how many two or more passes agreed on. The run records `specialists`: `{ passes, failed?, skipped?, agreed, merged }`.
- **Measuring it.** Dry runs (Settings → Try it) and [benchmark](#benchmark) runs honour it. A benchmark run can turn it on for one run with `override: { "specialistPasses": true, "specialistWhen": {} }` and be compared against a run without. To measure an opt-in pass alone: `override: { "specialistPasses": true, "specialistPassesList": ["performance"], "specialistWhen": {} }`.
- `.locus/review.yml` can't turn it on: it only narrows a review, and this adds cost.

## Opting out and scoping

Reviews → Reviewers → Triggers and filters. All of these are checked before the model, so a skipped PR costs nothing.

- **Opt-out labels** (`skipLabels`, default `no-review` and `skip-review`). A PR carrying one of these labels (any case) gets the `skipped` reply ("Skipped acme/api#7: it has the `no-review` label") and no review. `[skip review]`, `[no review]`, `[skip-review]` or `[no-review]` anywhere in the PR title does the same, even with the list empty. Nothing is recorded for the commit, so once the label or marker is gone, posting the link again (or "re-review" in the thread) reviews it. Labels come from the forge's PR API: GitHub, Gitea, Forgejo, GitLab and Azure DevOps (active labels). Bitbucket Cloud PRs have no labels, so only the title marker works there. Settings → Try it (dry run) ignores opt-outs, like drafts.
- **Base branches** (`baseBranches`, globs, empty = any). A PR into any other branch is ignored silently, like a repo outside `repos`: no reply in Slack, only a skipped row in Recent reviews. `*` stays within one `/` segment (`release/*` matches `release/1.2`, not `release/1.2/hotfix`); `**` crosses segments. Matching ignores case.
- **Who can ask** (`allowedRequesters`, Slack member IDs like `U0123ABCD`, empty = anyone in the channel). A top-level post from anyone else is ignored silently, and so are their **re-review**, **retry** and @-mention questions in a review thread, since each of those spends tokens. Dismissals ("won't fix #2") stay open to anyone in the thread: they cost nothing, and PR-side dismissals can't be tied to a Slack member anyway. A re-review started by an `addressed` reaction (see [Reaction legend](#reaction-legend)) isn't filtered, and `POST /api/slack/reviewers/:id/review` is an operator action, so it isn't either. This is a cost control, not an access boundary: anyone in the channel still sees the replies.
- **Don't review for these people** (`excludedUsers`, Slack member IDs, empty = none). A searchable multi-select of the workspace's members, loaded from Slack (`users.list`, the `users:read` scope Locus already asks for) and cached for 15 minutes. Posts, @-mentions, and **re-review**, **retry** or question replies from these members are ignored silently, the same way as someone outside `allowedRequesters`, and the exclusion wins when a member is on both lists. Dismissals stay open to them. With `autoReview` on, PRs whose author maps to an excluded member through `authorSlackIds` are neither posted nor reviewed. A bot that posts PR links (a deploy or CI bot) can be excluded the same way. `GET /api/slack/users` (`?refresh=1` skips the cache) returns the list.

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

Then path rules (above), model routes (below) and the request's options (see [Options in the request](#options-in-the-request)) apply.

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
| `dependencyLicenses` | `{ deny, allow }` lists of SPDX ids or globs that narrow the licence policy: `deny` is added, `allow` is intersected with the reviewer's. Only applies when the reviewer has the check on. See [Licences](#licences). |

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

**Retry** (with `rereviewOnThreadReply`). A review whose model call fails on an error that usually passes (rate limit, overload, a 5xx, a timeout, a dropped connection) is retried once, 30 seconds later, and the thread says so. Errors that won't pass (bad key, unknown model, a prompt too large) aren't retried. After that, reply **retry**, **try again** or **run it again** in the thread: it reviews again even when the commit was already reviewed.

Threads are checked about once a minute, one `conversations.replies` call per watched thread. A reviewer watches its 25 most recent threads (`maxWatchedThreads`, 5–200, Settings → **Threads to watch**). Threads are watched when any of re-review requests, dismissals or questions is on. It stops watching a thread once the PR is merged or closed (checked every 10 minutes, and on any re-review request), or 7 days after its last review. Post the link again to start a new one. Only human replies posted after the last check count. Bot posts and the reviewer's own status lines never trigger a review. When Slack answers `ratelimited`, the reviewer stops reading Slack for a minute, doubling up to 10 minutes while it repeats.

**Socket Mode events (optional).** If the Slack app subscribes to the `message.channels` (and `message.groups` for private channels) bot events and the bot is in the channel, Locus hears about new posts and replies as they happen. The reviewer then reads that channel or thread straight away, and polling drops to a fallback sweep: channels every 5 minutes, threads every 10. Without those events nothing changes. See [slack.md](slack.md).

Turn this off with `rereviewOnThreadReply: false` (Reviews → Reviewers → **Re-review when asked in the thread**).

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

## In the thread

The final reply lists the findings by number, and the review on the PR uses the same numbers. People can answer in the thread:

- **Dismiss a finding** (`dismissInThread`, on by default). "won't fix #2", "#1 and #3 are false positives", "#2 is by design", "dismiss #2", "dismiss all". Past-tense "dismissed", links (`acme/api#12`), inline code and ranges like "#1–#3" don't count. Matched with a regex, no model call. The reviewer replies with the `dismissed` template, and later reviews of that PR never raise those findings again: they are left out of the follow-up's earlier findings, the model is told about them, and a new finding on the same line with the same severity, or with the same opening words, is dropped. At most 50 per PR. A number the last review didn't have gets a short reply saying how many findings there were.
- **Dismiss on the PR** (`dismissOnPr`, on by default). "won't fix #2" in a PR comment, or a reply with a dismiss word ("won't fix", "false positive", "by design") to one of the reviewer's inline comments, dismisses that finding the same way, and the Slack thread gets the `dismissed` reply with "(from the PR)". PR comments are read when a review starts and every 10 minutes while the thread is watched. Only comments posted after the last check count, and the reviewer's own never do.
- **Dismissals follow the code.** A dismissed finding remembers the code on its line. A later finding in the same file is dropped when it sits on the same code (even after edits above moved the line), on the same line with the same severity, starts with the same words, or says much the same thing within a few lines.
- **Learn from dismissals** (`learnFromDismissals`, on by default). Each dismissal is also kept for the whole repo with its reason (false positive, by design or won't fix; at most 40 per repo). The 15 most recent, those on files the PR touches first, go with every later review of a PR in that repo, fenced, as the team's conventions. Reviews → Reviewers → **Remembered dismissals** lists them per repo with **Forget** and **Forget all**, and **Propose as REVIEW.md** (see [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd)).
- **Learn from fixes** (`learnFromFixes`, on by default). When a follow-up review marks an earlier finding `resolved`, the author fixed it, and the finding is kept for the whole repo as an issue this team acts on: its path, severity, category, first sentence, PR and date (at most 20 per repo, newest kept). The 5 most relevant go with every later review of a PR in that repo, in the user message after the remembered dismissals, fenced as untrusted data (they quote model findings on PR code): fixes on files the PR touches first, then fixes in the same categories as those or as this PR's earlier findings, then the newest. The model is told they are examples of what the team acts on, not findings for this PR. Reviews → Reviewers → **Remembered fixes** lists them per repo with **Forget** and **Forget all**. They are not added to a REVIEW.md proposal.
- **Learn from misses** (`learnFromMisses`, on by default). What people catch that the review didn't. Each time a watched thread's PR is read (every 10 minutes, and once more when it merges or closes), the reviewer looks at the inline comments people left on the PR's new side since its last review that ran to the end, each comment once. A comment counts as a miss when no finding of that review (or a dismissed one) sits on the same file within 5 lines of it, the same matching as [shadow mode](#shadow-mode). Comments by bots, the PR author, the reviewer's own Git account and Locus review comments don't count, and nor do short ones (under 20 characters) or small talk ("LGTM", "thanks"); suggestion blocks are stripped. Each miss is kept for the whole repo with its path, line, author, PR, date and text (cut at 240 characters; at most 40 per repo, newest kept, near-duplicates on the same file replaced) and counted as `missed` in the [accuracy](#accuracy) ledger. The 5 most relevant go with later reviews of PRs that touch the same files (then the same folders; misses elsewhere in the repo are not sent), in the user message after the remembered fixes, fenced as untrusted data, as "Things reviewers caught that earlier reviews missed", with the note that they are examples, not findings for this PR. Reviews → Reviewers → **Missed by reviews** lists them per repo with **Forget**, **Forget all** and **Propose as REVIEW.md**, which adds them as rules (see [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd)). No model call is made.
- **Rate a finding.** "#2 👍", "#2 good catch", "#2 useful", "#3 👎", "#1 not useful", "#1 noise", or several in one reply ("#1 👍 #2 👎", "#1 and #3 good catch", "👍 #2"). Slack's `:+1:` / `:-1:` / `:thumbsup:` / `:thumbsdown:` shortcodes count, with or without a skin tone. Matched with a regex, no model call, and the ids are read like a dismissal's: links (`acme/api#12`), inline code and ranges like "#1–#3" don't count, and a number the last review didn't have is ignored without a reply. A 👎 is negative feedback only: the finding is not dismissed (that stays "won't fix" or "false positive"), and a reply that dismisses counts as a dismissal, not a rating. Each person has one vote per finding of the last review; a later vote replaces theirs, and a new review starts afresh. The vote goes into the [accuracy ledger](#accuracy) with the finding's severity, category and confidence. With `reactions` on the reviewer acknowledges with ✔️ (`heavy_check_mark`) on the reply; otherwise it says nothing. Like dismissals, ratings are open to anyone in the thread, including people outside `allowedRequesters` or in `excludedUsers`; bot posts and other reviewers' posts never count. 👍 / 👎 on the reviewer's inline comments on the PR count too, see **Reactions on the PR** below.
- **Reactions on the PR.** On GitHub (comment reactions) and GitLab (award emoji on diff notes), 👍 / 👎 on the reviewer's own numbered inline comments (`**#2 · major**: …`) of the last review are votes on that finding, read when the thread's PR state is checked (every 10 minutes). A comment counts when it was posted by the reviewer's forge account, its number names a finding of the last review on the same path, and (where the forge says) it was posted on the commit that review ran on. One vote per forge user per finding, kept with the Slack votes as `forge:<login>`; the reviewer's own account, bots (`[bot]`, `-bot` / `_bot` logins, GitLab project bots, GitHub `Bot` accounts) and anyone who left both 👍 and 👎 don't count. Removing a reaction doesn't take the vote back. At most 20 comments are read per check, and on GitHub only comments whose reaction count shows a thumb cost a call. Other forges don't expose comment reactions.
- **Fix a finding** (`fixInThread`, on by default). "fix #2", "fix #1 and #3", "fix all", "@Locus please fix #2" in the thread, the **Fix** button, or `@locus fix #2` on the PR (with `reviewOnPrComment`). The request must start the reply (after a mention, "please" or "can you") and hold only finding ids after "fix", so "won't fix #2", "I'll fix #2" and "fix #2 by renaming it" don't count; ids are read like a dismissal's. When the PR's repo is linked in Settings → Repos, the reviewer calls the same entry point as **Fix** on a linked repo's PR: it starts (or reuses) the agent bound to that PR on the PR head branch, with a prompt that lists the picked findings (path, lines, severity, category, text and any suggested replacement, fenced as untrusted data) and tells it to fix only those. Pushing waits for Approve like any agent. The thread gets ":wrench: Started a fix for #2 on acme/api#482 — *Fix #482 · api* in Locus." A repo that isn't linked gets a reply saying to add it under Settings → Repos; a number the last review didn't have gets the same reply as a dismissal. It starts an agent, so only people `allowedRequesters` and `excludedUsers` let ask; others are ignored. Every fix request is logged under **Mentions** as **Asked for a fix**. No model call by the reviewer. With `fixLoop` on, the reviewer then waits for the agent's push and checks it; see [Fix until clean](#fix-until-clean).
- **Ask a question** (`answerQuestions`, off by default). @-mention the identity the reviewer posts as (the Locus bot, or you with `postAs: "user"`) in the thread: "@Locus why is #1 a major?". It answers in the thread with one small completion (600 output tokens) over its last findings and the PR diff (at most 24,000 characters). With `cloneRepo` and an API model it first clones the PR head again and may read it with the review's tools (including [history](#history) and [symbols](#symbols)) for up to `answerToolRounds` rounds (default 4, 0–10; In the thread → **Answer lookup rounds**), so "is this still called anywhere?" gets checked instead of guessed. The clone is deleted when the answer is posted, and a clone that fails falls back to the diff (the trace says so). `answerToolRounds: 0` keeps the old one tool-less completion, and a CLI agent always answers tool-less. Every round's tokens count. The question is fenced as untrusted Slack text, and the model is told it can only explain: changing the verdict is done with "re-review" or "won't fix #n". At most 10 answers per thread. Answers count toward the daily budget and show in Recent reviews as **Answered a question**.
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
3. **Re-review.** The reviewer queues a follow-up review, the same as "re-review" in the thread: only the new commits with `incrementalRereview`, and the model marks each earlier finding `resolved` or `open` (see [Re-review after feedback](#re-review-after-feedback)). The loop's findings are always among those earlier findings, even when the last review didn't repeat them. The review posts its usual reply.
4. **Verify.** For each loop finding:
   - **fixed**: the re-review says resolved. With `requireProof` (on by default) and a failing test from [Proving findings](#proving-findings), that test must also pass at the new head. It runs in the same no-network container, against a fresh clone of the new head. When the fix added a file at the test's path (the fix prompt asks the agent to keep the test), that copy runs; otherwise the stored test is written there first.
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
           1. major _bug_ `src/auth/refresh.ts:42` Refresh runs after logout clears the session…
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
- **Needs** Socket Mode with interactivity on (the [manifest](slack-app-manifest.yaml) has it) and a reviewer that posts as `bot`. With `postAs: "user"` the reply is text only: Slack doesn't reliably send clicks on a user-token post to the app. If Slack refuses the blocks (`invalid_blocks`, a workspace policy), the reply is sent again as text only. Without interactivity, clicks show an error in Slack and do nothing; turn **Buttons on the final reply** off. The started, skipped, failed and other status lines never carry buttons. Text commands work the same with or without them.

### Promote dismissals into REVIEW.md

Remembered dismissals live only in Locus. **Propose as REVIEW.md** on a repo in Reviews → Reviewers → Remembered dismissals (`POST /api/slack/reviewers/:id/notes/propose`) writes them into the repo, where people and other tools see them too. With the forge account it:

1. reads `REVIEW.md` on the default branch, if there is one
2. appends a `## Conventions learned from review dismissals` section with one bullet per note, built from the note's path, reason and the first sentence of the finding, with no model call: ``- `src/http/retry.ts`: don't raise "Name the retry limit" again. The team accepted it (acme/api#482).`` If the file already has that section, new bullets are added to it, sorted and once each, so proposing again with the same notes changes nothing (and is refused as "already has these conventions").
3. creates the branch `locus/review-conventions-<date>` (`-2`, `-3`… when taken), commits the file, and opens a PR titled "Add review conventions learned from dismissals"

With remembered [misses](#in-the-thread) for the repo, the same PR also gets a `## Points reviewers raised that automated reviews missed` section, one bullet per miss: ``- `src/db.ts`: check for "This query runs once per row; batch it with an IN clause" (acme/api#7).``, added once each like the conventions. A repo with misses and no dismissals gets only that section. The button is on both lists, and the PR body says how many of each it adds.

Settings links the PR. The notes are not forgotten automatically. The reviewer reads `REVIEW.md` from the base branch as [repo guidelines](#review-context), so once the PR merges use **Forget all** for that repo, or the same notes go with each review twice. `REVIEW.md` comes third, after `AGENTS.md` and `CLAUDE.md`, so it is sent unless those two already use the 12,000-character guidelines budget. Supported on GitHub, GitLab, Bitbucket Cloud, Gitea, Forgejo and Azure DevOps. Each commits the file through the forge's own API on the new branch: GitHub's refs and contents APIs, GitLab's commits API, Bitbucket's `src` endpoint (a form post with the base branch's head commit as parent), the Gitea / Forgejo contents API (create, or update with the file's blob SHA), and on Azure DevOps a new ref (`POST …/refs`) then one push (`POST …/pushes`, `add` or `edit`). The forge token needs write access to the repo's contents and pull requests (Bitbucket: `repository:write` and `pullrequest:write`; Azure DevOps: a PAT with **Code (read & write)**).

Remembered notes for an Azure DevOps repo are keyed `dev.azure.com/<org>/<project>/<repo>`.

The final reply starts with an @-mention of the PR author (`mentionAuthor`, on by default) when `authorSlackIds` maps their Git login to a Slack member ID. Reviews → Reviewers → **PR authors in Slack** takes one `login = U0123ABCD` per line.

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
6. **A review that doesn't finish** (the model failed, posting failed, or it was skipped for size or budget after the gates) leaves the status pending with the reason ("Review didn't finish: the diff is over budget"). With **Fail when a review doesn't finish** (`failOnError`) it fails instead.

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

## Azure DevOps

The reviewer works on Azure DevOps Repos with a personal access token account (Settings → Integrations). What differs from GitHub:

- **Links.** `https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<n>` and the legacy `https://<org>.visualstudio.com/<project>/_git/<repo>/pullrequest/<n>` are both recognised, and both name the same PR (`<org>/<project>/<repo>#<n>`, host `dev.azure.com`). In `repos` and `repoOverrides`, write `<org>/<project>/<repo>`. Auto-review lists active PRs, and a repo benchmark build lists every state.
- **Reading the PR.** Title, description, labels, head and target commits, threads and commits come from the pull request APIs. Azure has no diff endpoint: the changed files come from `diffs/commits` (target tip to head, from their merge base), and each file is read at both commits (`items`) and diffed by Locus, for the first 50 files; later files are listed without a diff. Repo guidelines, `.locus/review.yml` and other base-branch files are read with `items`.
- **Posting.** Each inline finding is its own active PR thread, anchored with `threadContext` (`filePath`, `rightFileStart` / `rightFileEnd`, or the left side for a removed line). The summary is one general thread, posted closed so it doesn't hold up a "resolve all comments" policy. A finding Azure refuses to anchor is added to the summary under its path and line; if the first one is refused, the whole review goes in the summary.
- **Merge gate.** A PR status that a branch policy's status check can require. See [Merge gate](#merge-gate).
- **Proposals.** Propose as REVIEW.md and rule suggestions push a branch and open a PR. See [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd).
- **Benchmark.** Cases can be built from history. See [Benchmark](#benchmark).

**Not supported on Azure DevOps:** a vote (`forgeMode` `verdict` posts its comments without approving or waiting for the author, since a vote needs the reviewer identity's id), resolving fixed findings' threads, 👍 / 👎 on inline comments, CI logs (the reviewer sees no build results), and later-bug benchmark findings (no branch commit listing). The calls are in `apps/server/src/git/azureDevopsReview.ts`.

## Change settings from Slack

People in the channel can tune the reviewer by tagging it with a command, so changing it doesn't wait for whoever installed it. The command must be the first word after a mention that starts the message (`@Locus quieter`, `@Locus: pause for 2h`); any case, and a trailing "please", "thanks", `.` or `!` is fine. Commands work wherever a tag is read: a top-level post in the channel, a reply in a thread the reviewer watches, and a reply in a thread it doesn't watch (with Socket Mode message events, as for [tags in a thread](#review-when-tagged-in-a-thread)). The reply goes in that thread (a top-level post's own thread).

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
| `settings` (or `status`) | One short summary: severity and confidence floors, comments per review, repos, skipped paths, paused or not, the [preset](#presets) it matches (if any), and whether it reviews new PRs on its own, double-checks findings, answers questions and posts the weekly impact post. |
| `quieter` / `louder` | One step along `nit` → `minor` → `major` → `blocker` for `minSeverity`. Going quieter, `minConfidence` rises to at least the step's (`low`, `low`, `medium`, `high`) and `maxComments` drops to at most its (12, 8, 5, 3); going louder they never get stricter, and `maxComments` rises to at least the step's. At either end it says it can't go further. |
| `pause`, `pause for 2h`, `pause till Monday`, `pause until tomorrow 2pm`, `pause until 2026-12-24` / `resume` | Sets or clears `pausedUntil`. Durations take `m`, `h`, `d`, `w` (and the words), "an hour", "half an hour", "1h 30m". A day with no time means 09:00 that day in this computer's time zone ("till Monday" on a Monday is next Monday); a time with no day is the next such time; dates are `2026-12-24`, `2026-12-24 15:00`, `Dec 24` or `24 December`. `pause` alone, or "until resume", pauses until someone says `resume`, at most 14 days. Longer than 14 days, or a time already past, is refused with how to write it. |
| `skip <glob>` / `unskip <glob>` | Adds globs to, or removes them from, `ignorePaths` (up to 5 per command, separated by spaces, commas or "and"; `` `code` `` and Slack's auto-links are unwrapped). A glob is relative to the repo root, at most 200 characters of letters, digits and `_ - . / * ? @ + ~ =`, without `..` or a leading `/`, and must not match every file (`**` is refused with a hint to pause instead). `ignorePaths` holds at most 100. The built-in lockfile and generated-file globs are always skipped and can't be unskipped. |
| `impact on` / `impact off` | Turns the [weekly impact post](#digest-and-nudges) (`impactReport.enabled`) on or off, keeping its day and time. Also `impact post off`, `weekly impact on`. A bare `impact` gets a reply saying how to write it. |
| `undo` | Reverts the newest change made from Slack that isn't undone yet; saying it again walks further back (the last 20 are kept). If a setting it would restore was changed since (in Locus or by another command), it says so and changes nothing. |

- **Not a command.** Only these words count, and only when the rest of the message fits the command. "@Locus should we skip tests here?", "@Locus skip this PR", "@Locus pause the review", "@Locus status of this PR" and anything ending in `?` (except `help?` and `status?`) aren't commands: they go to the usual [tag](#review-when-tagged-in-a-thread) and [thread](#in-the-thread) handling, so a question is still answered and a review request still reviews. A command is never read as a re-review, dismissal, fix, vote or question. A command word with arguments it can't use (`skip **`, `pause for a bit`) gets a short reply saying how to write it.
- **Who may change settings** (`slackCommands`, Reviews → Reviewers → Triggers and filters → **Who can change settings from Slack**). `requesters` (the default for new reviewers): people `allowedRequesters` and `excludedUsers` let ask for a review, so everyone in the channel when `allowedRequesters` is empty. `everyone`: anyone in the channel. `off` (the default for reviewers saved before this existed): nobody, and a command word is an ordinary tag. `help` and `settings` only read, so anyone may use them unless this is `off`. Someone who may not change settings is ignored without a reply, like a review request from them, and logged as `not-allowed` under **Mentions**.
- **While paused.** A PR link posted in the channel (to a repo in `repos`), or a tag asking for a review in an unwatched thread, gets ":double_vertical_bar: Reviews are paused until …" in its thread and no review. `autoReview` neither posts nor reviews PRs opened or marked ready during the pause, and doesn't pick them up after it. Watched review threads keep working (re-review, retry, questions, fixes, dismissals, votes), as do `@locus review` comments on a PR, the digest and nudges: those are people already in a conversation. The pause ends at `pausedUntil` with no message, or at `resume`. The reviewer card shows **Paused until …** with **Resume** in place of **Watching**, and the [health check](#health-check) warns.
- **Saved like Settings.** A change is written through the Config save path (the same merge and checks as `PUT /api/config`), so a reviewer field that managed policy locks (`slackReviewers` or `slackReviewers.<field>` in the policy's locked list) is refused with a polite reply, and the card picks the change up at its next refresh (every 30 seconds while open) so a later save from the card doesn't put the old value back. A save that fails is reported in the thread.
- **Logged.** Each change is kept in the reviewer's state (`slackChanges`, newest first, at most 20) with who, when, the message, and every changed field before and after, and `undo` marks the change it reverts. Reviews → Reviewers → a reviewer → Overview → **Changed from Slack** lists them, and `GET /api/slack/reviewers/runs` returns them as `slackChanges` per reviewer. Every command is also in **Mentions** as **Settings command**.
- No model call. Parsing and planning are pure functions in `packages/shared/src/models/slackReviewerCommands.ts` (`parseSlackReviewerCommand`, `planSlackReviewerCommand`); the server side is `apps/server/src/slack/reviewerCommands.ts`.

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

1. **What counts as confirmed.** A finding a follow-up review found fixed (noted when it happens), a finding people voted 👍 on in the thread with no 👎 and no dismissal, and the remembered fixes of [learning from fixes](#in-the-thread). Dismissed and 👎 findings never count. Kept per reviewer (at most 400, 180 days).
2. **Recurring.** Once a day per reviewer, after a live review (like auto-tune), or with **Check now**, confirmed findings from the last `windowDays` (default 60) are grouped per repo, without a model: same category, and similar wording (at least two shared content words, 30% overlap) or the same code line. A group seen on at least `minOccurrences` different PRs (default 3) is a recurring finding. A group whose findings were mostly proposed before is left alone, so each problem is proposed once even as more examples come in.
3. **Drafted.** One small model call per recurring finding (at most 2 a run, 800 output tokens, the reviewer's model, counted in its budget) with up to 5 examples. It answers in JSON with the first kind from `kinds` that can express the rule: `semgrep` (languages, a pattern or patterns, message, severity), `eslint` (an AST selector and message for `no-restricted-syntax`, config only, no plugin code) or `review-md` (one imperative sentence). Locus checks the fields and writes the file itself: every YAML scalar is quoted, so the Semgrep file always parses. A Semgrep or ESLint draft that doesn't hold falls back to a REVIEW.md bullet when `review-md` is allowed, else it is dropped.
4. **Proposed.** With `postInChannel` (default on) the draft is posted in the reviewer's channel as **Rule suggestion r3**, with the examples and the rule. Anyone who may ask for reviews (anyone with `slackCommands: "everyone"`) can say `@Locus add rule r3` in the channel or `@Locus add it` in that post's thread, or `@Locus dismiss rule r3` / `dismiss it`. Settings lists every suggestion with **Add (open PR)** and **Dismiss**.
5. **Added.** Through the same forge path as [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd): a branch `locus/review-rule-<slug>`, one file committed, a PR opened. A `review-md` rule becomes a bullet in REVIEW.md's `## Rules learned from recurring review findings` section (sorted, once each), which the reviewer then reads as a repo guideline. A `semgrep` rule becomes `.semgrep/locus-<slug>.yml`; wire it into CI to enforce it. An `eslint` rule becomes a REVIEW.md bullet with the config entry, and the PR body shows it to paste into your ESLint config: Locus never edits lint configs. Adding from Settings also says so in the suggestion's thread.

Nothing is committed without someone adding it, and a dismissed suggestion isn't drafted again. Rules are drafted per repo, and only for repos on GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps can they be added. The [Gardener](codebase.md#gardener) does the same job by hand inside a repo, as an agent; rule suggestions work from the reviewer's own record. Pure parts are `packages/shared/src/models/slackReviewRules.ts`; the server side is `apps/server/src/slack/reviewerRules.ts`. `GET /api/slack/reviewers/:id/rules` lists suggestions; `POST …/rules/run` checks now; `POST …/rules/:rule/add` and `…/rules/:rule/dismiss` decide one.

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

Each watch run is an ordinary benchmark run of the reviewer's saved settings on its most recently changed set with cases, labelled "Accuracy watch" (or "Accuracy watch (after a change)"), so it shows in the set's runs and can be compared like any other. When it finishes, its recall and precision proxy are compared with the previous finished watch run of the same set. A drop of at least `dropPoints` in either is posted to the reviewer's channel once, as the reviewer's `postAs` identity, and added at the end of the next [digest](#digest-and-nudges) (posted even when no PR is open). Settings lists the last 5 watch runs, with their scores, drops, and why one was skipped or failed.

A run is skipped, and recorded with the reason, when the global daily spend or token cap is reached, when the reviewer has no benchmark cases, or when the set is already running. A run that a budget cap stopped part-way, or that no case finished, is recorded but not compared. With the watch on and no cases, the [health check](#health-check) warns. The watch runs no more than one run per reviewer at a time; each run costs what a benchmark run of that set costs. The timing and comparison are in `packages/shared/src/models/slackReviewAccuracyWatch.ts`, and the glue in `apps/server/src/slack/reviewAccuracyWatch.ts`.

### Built-in reviewer eval

The benchmark and the accuracy watch measure one installation's reviewer on its own PRs. The built-in eval measures the reviewer as shipped, so a change to the review prompt, the defaults or the settling rules shows up in CI before it reaches anyone.

It is a fixed set of small made-up PRs in `apps/server/src/evals/reviewerEvalCases.ts`: some carry one planted bug each (a missing auth check, SQL injection, a missing `await`, an inverted comparison, a leaked response body, …) and some carry none, including the corrected version of a bug case, so every finding on them counts against the precision proxy. Each is reviewed as a dry run on the default reviewer settings, diff only (no clone), and scored like a benchmark run (`apps/server/src/evals/reviewerEval.ts`).

- **Every CI run:** `reviewerEval.test.ts` runs the eval with a scripted model. It checks that each planted bug sits on one added line the reviewer can comment on, that the pipeline accepts every case, and that the scoring adds up.
- **Weekly, with a model:** `benchmark.yml` runs `apps/server/bench/reviewerEvalCi.ts` on the benchmark's provider and model, uploads `reviewer-eval-run.json`, and fails when recall or the precision proxy drops more than `maxDrop` below `apps/server/bench/reviewer-eval-baseline.json`. Run it locally with `LOCUS_BENCH_API_KEY=… npx tsx apps/server/bench/reviewerEvalCi.ts --provider anthropic --model <id>`, and `--case <id,…>` for a few cases.

Add a case when the reviewer misses a kind of bug it should catch. Name the planted line by its text (`contains`), not its number; the test fails unless exactly one added line matches.

## Outcome watch

Review comments and votes say what people thought of a review. What happened after the merge says whether it was right. With **Watch what happens after merge** on (`outcomeWatch.enabled`, off by default; Settings → In the thread), a PR the reviewer reviewed to the end is watched for `days` days (default 14, 1–60) once its thread watch sees it merged (so the PR must merge while its review thread is still [watched](#re-review-after-feedback): within 7 days of its last review, with a thread reply option such as re-review on):

- **Reverts and bug fixes** (`commits`, on by default). The base branch's commits since the merge are read with the same heuristics as the benchmark's [later bugs](#benchmark): a revert of the PR, or a commit whose message says `fix`, `hotfix`, `regression` or `bug` and whose diff removes, changes or writes next to a line the PR added. Needs a forge that lists commits (GitHub).
- **New Sentry issues** (`sentry`, on by default). Unresolved issues first seen after the merge with a stack frame in a file the PR changed (`firstSeen:>` added to the [production context](#production-context) search, the same projects per repo), read with the Sentry account in Settings → Integrations. At most 3 per check.

**Caught or missed.** Each outcome is matched against the review's findings the way benchmark scoring matches: the same file and lines within 5 of each other, or the same file alone when the outcome has no line (a revert, which points at the files the PR added most lines to, or a Sentry issue). A match with a numbered finding is *caught* as that finding, a match with a dismissed finding is *caught* but dismissed, and anything else is *missed*.

**What it does with them.**

- **In the thread** (`postInThread`, on by default), one line per outcome, once:

  ```
  └ Locus  ↩️ acme/api#482 was reverted 3 days after merge (`e1f2a3b` "Revert "Refresh tokens""). The review flagged this as #1 (caught).
  └ Locus  🩹 A fix landed on the base branch 2 days after merge in `src/http/retry.ts:18` (`9c8d7e6` "Fix retry storm"). The review didn't flag it (missed).
  ```

- **In Accuracy**, an **After merge** tile counts caught and missed over the window (`escaped` in the ledger and in `GET …/stats`).
- **In the benchmark** (`addToBenchmark`, on by default), each miss is added to a set named **Escaped bugs** (made on first use) as a case on that PR, from the parent of its first commit to its merged head, expecting the bug's lines (or the file, for a Sentry issue). Later misses on the same PR are merged into its case. Benchmark runs and the [accuracy watch](#accuracy-watch) then score the reviewer against bugs that really shipped.

**Cost and limits.** No model call. Each watched PR is checked at most every 6 hours, at most 3 PRs per reviewer per poll: one PR read, one commit listing, at most 5 fix-commit diffs and up to 3 Sentry searches. At most 100 merged PRs are watched per reviewer (the oldest are dropped), each outcome is reported once, and the last 200 outcomes are kept in the reviewer's state. With the watch on and neither a commit listing nor a Sentry account, the [health check](#health-check) notes it. The pure parts are in `packages/shared/src/models/slackReviewOutcomes.ts`, and the glue in `apps/server/src/slack/reviewerOutcomes.ts`.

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

## Live logs

Reviews → Diagnostics → **Live logs** lists every Slack and forge API call the reviewers make, newest first, while it is open: the channel poll (`conversations.history`), the thread poll (`conversations.replies`), the `autoReview` poll (open PRs per repo), the digest and nudges (`digest`), and the calls a running review or answer makes (PR and diff, CI, files, posts, reactions, the PR review). Each row shows the time, OK or error, which loop made it, the client method and the API it stands for, a one-line result ("12 items", the PR's state and title, or the error), the reviewer and how long it took. Open a row for the request arguments and the response as JSON. Filter by loop or errors only, pause, or clear the view.

The server keeps the last 300 calls in memory only; nothing is saved and a restart starts empty. Keys that look like credentials (`token`, `secret`, `password`, `authorization`, …) are shown as `[redacted]`, strings over 500 characters are trimmed, and each request or response is cut at 4,000 characters. The recorder is `ReviewerApiLog` in `apps/server/src/slack/reviewerApiLog.ts`.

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

- **Reviews, failed, findings by severity, fixed, false positives, precision, 👍 / 👎, spend**: the [accuracy ledger](#accuracy) over the last 7 UTC days (today included), summed the same way as the Reviewers tab's 30-day tiles. "Fixed before merge" is findings a follow-up review found fixed; precision is the same upper bound (1 − false-positive dismissals ÷ findings posted); 👍 / 👎 are the votes on final replies counted that week. The spend line appears only when a run had a known price.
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

Each PR is reviewed as a pinned dry run on the reviewer's saved settings, exactly like a [benchmark](#benchmark) case: at the commit people first left inline comments on, or at the merged head when nobody did, with the same context and without the PR's comments or CI. Nothing is posted to Slack or the PR, and nothing goes to Recent reviews, stats or the Accuracy ledger; tokens go to the daily spend ledger under the reviewer. PRs that can't be read or diffed (or a forge without review history, see the benchmark's limits) are listed as left out.

The report lists each PR's findings and a line such as "Would have flagged 7 issues on 5 PRs; 3 match things people later commented on or fixed". A finding matches when it is within 5 lines of a human inline comment, a later fix or a later bug, as benchmark scoring counts them. Then **Turn it on** enables the reviewer (or takes you to the channel or model it still needs).

Only the latest preview is kept (`<dataDir>/slack-reviewers/benchmarks/<reviewer>/preview.json`); it doesn't appear in Benchmark. `GET /api/slack/reviewers/:id/preview` returns `{ preview, estimate }`; `POST` the same path with `{ repos, count?, maxUsd? }` starts one (409 while one runs or at the daily cap) and `POST …/preview/cancel` stops it. Source: `startPreview` in `apps/server/src/slack/reviewBenchmark.ts`, `summarizeSlackReviewPreview` and `estimateSlackReviewPreviewUsd` in `packages/shared/src/models/slackReviewPreview.ts`, and `SlackReviewerRecentPreview.tsx` in the desktop settings.

## Health check

Reviews → Reviewers → **Health** → **Run check** (`GET /api/slack/reviewers/:id/health`) runs cheap checks of a reviewer's setup, enabled or not, and lists each as `ok`, `warn` or `fail` with a fix for each problem. No model call; at most one Slack probe (`auth.test` and `conversations.info` for the user token and, when one is stored, the bot token) and one forge read per exact repo in `repos` (at most 10).

| Check | Fails or warns when |
| --- | --- |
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
| `analyzers-cli`, `analyzers-clone` | [Trusted analyzers](#trusted-analyzers) are set, but the reviewer uses a CLI agent or has `cloneRepo` off, so they never run (warn). |
| `analyzer-semgrep`, `analyzer-ast-grep` | A configured analyzer isn't on the server's `PATH`, or the ast-grep rules folder doesn't exist (warn). Only shown when `analyzers` is set. |
| `forge-mode` | `forgeMode` is `verdict`, so the reviewer approves PRs (warn). |
| `merge-gate` | The [merge gate](#merge-gate) is on and the forge refused its last status, most often a token without status permission (warn, with the error); otherwise a note (`ok`) on requiring the check in branch protection. Only shown with a gate on. |
| `budgets` | No daily spend cap and no per-review cost cap (warn). |
| `paused` | The reviewer is [paused from Slack](#change-settings-from-slack) until a time still ahead (warn), with how to resume. Only shown while paused. |
| `hosted-elsewhere` | The reviewer was exported to another machine with `locus reviewers export` (warn), so this copy stays quiet even if it is turned on again; worded more strongly when it is. Import it back to move it. See [slack-reviewer-hosting.md](slack-reviewer-hosting.md). |
| `production-context` | A note (`ok`, never a warning) when [production context](#production-context) is on but there is no Sentry or incident.io account to read. |
| `visual-check` | With [visual check](#visual-check) on: a warning when no Chrome or Chromium is found on this machine, or when the reviewer runs a CLI agent with inspect on (screenshots are posted but not inspected); otherwise what it screenshots. |
| `flag-context` | A note (`ok`, never a warning) when [feature flags](#feature-flags) read rollout from LaunchDarkly or Unleash but there is no account of that kind. |
| `accuracy-watch` | The [accuracy watch](#accuracy-watch) is on but the reviewer has no benchmark cases, so every run is skipped (warn). Only shown with the watch on. |
| `fix-loop` | [Fix until clean](#fix-until-clean) is on but `fixInThread` is off, so no loop starts (warn); or `requireProof` is on but `proveFindings` is off or the reviewer uses a CLI agent, so no finding has a test and the re-review decides alone (warn). Only shown with the loop on. |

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
| `prompt` | Your review instructions, appended to the fixed contract. Use it for house rules, stack-specific risks, and what to ignore. Name a skill as `/name` to send it with every review (see [Skills](#skills)). |
| `providerId`, `model` | Empty means the Slack account's default provider/model, then the first enabled API provider with a key. A CLI agent runs only when it is the reviewer's provider or the Slack default, never as that last fallback. A CLI agent with no model runs on its own default. Cursor Cloud can't run reviews. |
| `postAs` | `bot` (Locus app, needs bot `chat:write`) or `user` (posts as you). |
| `includeLocusVersion` | Adds a footer such as `Locus v0.37.0` to Slack messages from this reviewer. Off by default. In the reviewer’s **Posting and severity** section, turn on **Include Locus version in Slack messages**. |
| `forgeMode` | `comment`: always a COMMENT review. `verdict`: APPROVE when there is no blocker or major finding, REQUEST_CHANGES when there is. `none`: Slack only. |
| `minSeverity` | `blocker`, `major`, `minor` or `nit`. Findings below this level are dropped before posting. |
| `minConfidence` | `low` (keep all), `medium` or `high`. Findings the model is less sure of are dropped before posting; a blocker never is. Settings → Posting and severity → **Model confidence**. See [What a finding carries](#what-a-finding-carries). |
| `skipCategories` | Finding categories never posted, from `bug`, `security`, `performance`, `tests`, `design` and `style` (e.g. `["style"]`). A blocker is posted whatever its category. Settings → Posting and severity → **Leave out**. Default `[]`. |
| `repos` | `owner/repo` patterns with `*`. Links to other repos are ignored silently. |
| `skipLabels` | PR labels (any case) that opt a PR out with a skipped reply. `[skip review]` / `[no review]` in the title always does. Default `["no-review", "skip-review"]`; `[]` turns labels off. See [Opting out and scoping](#opting-out-and-scoping). |
| `baseBranches` | Base-branch globs (`main`, `release/*`). PRs into other branches are ignored silently. Empty = any. |
| `allowedRequesters` | Slack member IDs who may post a link, ask for a re-review or retry, or ask a question. Others are ignored silently; dismissals stay open. Empty = anyone. |
| `excludedUsers` | Slack member IDs whose posts, @-mentions and thread requests are never reviewed, even if they are in `allowedRequesters`. With `autoReview`, PRs by authors mapped to them in `authorSlackIds` are skipped too. Empty = none. |
| `pathPrompts` | `[{ "glob", "prompt", "minSeverity"?, "verify"?, "providerId"?, "model"? }]`, at most 20, 2,000 characters each. The prompt is sent in the user message when the PR changes a matching file; the other fields set a floor for findings on matching files, force the double-check, or pick a model. See [Instructions per path](#instructions-per-path). |
| `repoOverrides` | `[{ "repos", … }]`, at most 20: settings for the repos matching `repos`, first match wins. See [Settings per repo](#settings-per-repo). |
| `autoTune` | `off` (default), `suggest` or `apply`: whether Accuracy hints are applied automatically (at most one a week, never `bug` / `security`, revertible). See [Applying hints and auto-tune](#applying-hints-and-auto-tune). |
| `shadows` | Up to 2 `{ "id", "name", "override", "sampleRate", "maxUsdPerDay" }`: alternative settings that re-review live-reviewed PRs as dry runs. `override` takes the same keys as a benchmark run's override; `sampleRate` 0–1 (default 1), `maxUsdPerDay` 0.05–100 (default 1). Default `[]`. See [Shadow mode](#shadow-mode). |
| `linkedRepoPrompt` | Send the matching linked repo's review prompt (Settings → Repos) with each review. Default true. |
| `repoConfig` | Read `.locus/review.yml` from the base branch. It can only narrow the review. Default true. See [.locus/review.yml](#locusreviewyml). |
| `guidelineFiles` | Repo-root guideline files, in the order they are read (up to 3 are sent). Default the six listed above. |
| `guidelineBudgetChars` | Characters of guideline files per review, root and nested. 2,000–60,000, default 12,000. |
| `modelRoutes` | `[{ "name"?, "when": { "maxDiffLines"?, "minDiffLines"?, "paths"? }, "providerId"?, "model" }]`, at most 20. See [Model routes](#model-routes). |
| `requestModels` | `{ "alias": { "providerId"?, "model" } }`: models `with <alias>` in a request may pick. Default `{}`. See [Options in the request](#options-in-the-request). |
| `specialistPasses` | Extra focused review passes besides the main one on PRs `specialistWhen` picks, merged with it. Default false. See [Specialist passes](#specialist-passes). |
| `specialistPassesList` | Which passes run: `security`, `concurrency`, `contracts`, `tests`, `iac`, `privacy`, `performance`. Default the first four; `[]` runs none. |
| `specialistWhen` | `{ "minDiffLines"?, "maxDiffLines"?, "paths"?, "relevantOnly"?, "passPaths"? }`: when specialist passes run. Every condition set must hold; `{}` is every PR. `relevantOnly` (default true) leaves out a pass whose relevance globs (by default only `iac` has some) match no changed file; `passPaths` replaces a pass's globs. Default `{ "minDiffLines": 200 }`. |
| `triage` | Ask for the change's risk, a walkthrough and a test plan; show the risk in the final reply and all three on the PR. Default true. See [Risk, walkthrough and test plan](#risk-walkthrough-and-test-plan). |
| `triageDetail` | With `triage`, post the walkthrough and test plan as a second reply after the final one. Default false. |
| `suggestReviewers` | `off`, `names` (default) or `mention`: up to 3 suggested human reviewers in the final reply, from CODEOWNERS and recent authors. See [Suggested reviewers](#suggested-reviewers). |
| `unlimitedTokens` | No token limits. The whole diff is sent with no per-file or total cap, the reply cap goes to the 32,000 maximum, and the call streams with a 10-minute timeout. Context trimming and the ignore list still apply. A PR larger than the model's context window fails instead of being reviewed in part, and daily budget caps still apply. Reviews → Reviewers → Token budget → **No token limits**. |
| `rereviewOnThreadReply` | Watch review threads for a "re-review" / "review again" / "PTAL" reply and review again in that thread with the earlier findings. See [Re-review after feedback](#re-review-after-feedback). |
| `cloneRepo` | Shallow-clone the PR head and check the change against the code around it before answering. See [Checking beyond the diff](#checking-beyond-the-diff). |
| `maxToolRounds` | Lookup rounds (1–40) an API model may take in the clone before it must answer. CLI agents explore on their own and ignore it. |
| `historyTools`, `historyDepth` | Give an API model `git_log` and `git_blame`, fetching up to `historyDepth` commits (10–1,000, default 200) on first use. Default on. See [History](#history). |
| `languageServers` | Answer `find_definition` / `find_references` with a language server where one runs (TypeScript/JavaScript bundled; `pylsp`, `gopls`, `rust-analyzer` when installed), and add the `diagnostics` tool. Sandboxed; skipped without a sandbox. Default off. See [Language servers](#language-servers). |
| `analyzers` | `{ "semgrep"?: { "configs": [absolute path or registry id, …] }, "astGrep"?: { "rulesDir": absolute path } }`. Semgrep / ast-grep with your rules over the changed files, sandboxed. Default `{}` (off). Not settable from `.locus/review.yml`. See [Trusted analyzers](#trusted-analyzers). |
| `repoGuidelines`, `ciContext`, `ciLogs`, `prDiscussion`, `holdApprovalOnFailingCi`, `linkedIssues`, `suggestions` | See [Review context](#review-context). |
| `ciFailures` | `{ "enabled", "maxJobs", "maxLogChars", "flaky" }`: explain why CI failed from the failing checks' job logs, with flaky / pre-existing failures marked and a 🔴 CI line per check in the reply. `enabled` default false (needs `ciContext`); `maxJobs` 1–5 (default 2); `maxLogChars` 800–12,000 per check (default 4,000); `flaky` default true. `true` turns it on with the defaults. Replaces `ciLogs` when on. See [Why CI failed](#why-ci-failed). |
| `productionContext` | `{ "enabled", "sentry", "incidents", "lookbackDays", "maxItems", "sentryProjects", "hotEvents", "strictOnHot" }`: Sentry issues and incident.io incidents for the changed files. Default on, both sources, 14 days (1–90), 5 items (1–10), no project map, hot at 100 events (1–1,000,000), `strictOnHot` false. `false` turns it off. See [Production context](#production-context). |
| `flagContext` | `{ "enabled", "provider", "environment", "project", "helpers", "warnUnflagged" }`: flag checks in the diff and their rollout. Default on, `provider` `none` (`launchdarkly`, `unleash`), `environment` `production`, `project` `default`, no extra helpers (at most 20), `warnUnflagged` true. `false` turns it off. See [Feature flags](#feature-flags). |
| `productionContext` | `{ "enabled", "sentry", "incidents", "lookbackDays", "maxItems", "sentryProjects", "hotEvents", "strictOnHot", "datadog", "datadogServices", "datadogEnv", "datadogQueries", "pagerduty", "pagerdutyServices" }`: Sentry issues and incident.io incidents for the changed files, Datadog and PagerDuty for their services. Default on, every source, 14 days (1–90), 5 items (1–10), no project or service maps (Datadog and PagerDuty do nothing without one), hot at 100 events (1–1,000,000), `strictOnHot` false. `false` turns it off. See [Production context](#production-context). |
| `productionContext.datadogServices`, `.pagerdutyServices` | `{ "owner/repo[:path/glob]": ["service"] }`: the Datadog service names, or PagerDuty service ids, the changed files map to. Default empty. See [Datadog and PagerDuty](#datadog-and-pagerduty). |
| `productionContext.datadogEnv`, `.datadogQueries` | Datadog `env` tag (default empty: every env) and `{ "hits", "errors", "p95" }` metric queries with `$filter` (default: `trace.http.request` hits, errors and p95). |
| `crossRepoImpact` | `{ "enabled", "repos", "maxRepos", "maxContracts", "maxHits" }`: search the other linked repos for uses of exports, routes, events, schema fields and env keys the PR changes. `enabled` default false; `repos`: `owner/repo` patterns with `*`, empty = every linked repo but the PR's; `maxRepos` 1–20 (default 8); `maxContracts` 1–40 (default 15); `maxHits` 1–100 (default 30). `true` turns it on with the defaults. See [Cross-repo impact](#cross-repo-impact). |
| `overlapCheck` | `{ "enabled", "maxPrs", "sameLines", "nearLines", "contracts", "maxHits" }`: compare the PR with the repo's other open PRs into the same branch and flag same-line edits and names one removes or renames while the other uses them. `enabled` default false; `maxPrs` 1–50 (default 20); `sameLines` and `contracts` default true; `nearLines` 0–20 (default 3); `maxHits` 1–20 (default 8). `true` turns it on with the defaults. Allowed in `repoOverrides`. See [Open-PR overlap](#open-pr-overlap). |
| `dependencyLicenses` | `{ "enabled", "deny", "allow", "severity", "unknown", "maxLookups" }`: check the licence of each added or upgraded package (needs `dependencyCheck`). `enabled` default false; `deny`: SPDX ids or globs, default `["AGPL-*", "GPL-*", "SSPL-*", "BUSL-*", "CC-BY-NC-*"]`; `allow`: when non-empty, anything it does not match is flagged (default empty); `severity` of a licence not accepted (default `major`); `unknown`: severity of a licence that can't be read, or `off` (default `minor`); `maxLookups` registry reads per review 1–100 (default 30). `true` turns it on with the defaults. See [Licences](#licences). |
| `docsDrift` | `{ "enabled", "paths", "ignore", "severity", "maxNames", "maxMentions", "linkedRepos" }`: report doc lines that still mention an export, CLI flag, config key, env var, route or event the PR removes or renames. `enabled` default false; `paths`: doc globs (default `**/*.md`, `**/*.mdx`, `docs/**`, `**/*.rst`, `**/README*`; empty = the defaults); `ignore`: globs left out (default changelogs, `node_modules`, `vendor`); `severity` default `minor`; `maxNames` 1–40 (default 10); `maxMentions` 1–100 (default 20); `linkedRepos` default false. `true` turns it on with the defaults. Needs `cloneRepo` for the repo's own docs. See [Docs drift](#docs-drift). |
| `coverage` | `{ "enabled", "artifact", "path", "findings", "minLines", "maxFindings", "minPercent" }`: which changed lines the CI coverage report says no test runs. `enabled` default false; `artifact` default `coverage` (GitHub Actions artifact name, or GitLab job name; empty skips artifacts); `path`: a report file or folder in the repo, default empty; `findings` default false; `minLines` 1–200 (default 5); `maxFindings` 1–10 (default 3); `minPercent` 0–100 (default 0, no target). `true` turns it on with the defaults. See [Coverage of changed lines](#coverage-of-changed-lines). |
| `resolveFixedThreads` | Resolve the PR threads of findings a follow-up finds fixed. See [Re-review after feedback](#re-review-after-feedback). |
| `dismissOnPr`, `learnFromDismissals`, `learnFromFixes` | See [In the thread](#in-the-thread). |
| `splitLargePrs` | Review a PR over budget in up to 12 parts, posting each part as it finishes. See [Token budget](#token-budget). |
| `autoReview` | Every 5 minutes, review PRs opened or marked ready in the repos in `repos`, posting each to the channel first. Needs a non-empty `repos`. See [Reviews without a Slack post](#reviews-without-a-slack-post). |
| `reviewOnPrComment` | An `@locus review` comment on the PR asks for a review. See [Review on request from the PR](#review-on-request-from-the-pr). |
| `reviewOnMention` | Tagging the reviewer with a review request or a PR link in a thread of its channel that it isn't watching reviews the PR there; a question there is answered (with `answerQuestions`), and any other tag, in a thread or a top-level post, gets a short reply saying what it can do. Thread replies need Socket Mode message events. Every tag is logged under **Mentions**. See [Review when tagged in a thread](#review-when-tagged-in-a-thread). |
| `maxConcurrentReviews` | Reviews this reviewer runs at once, 1–4. Never two of the same PR. See [Token budget](#token-budget). |
| `verifyFindings` | Double-check findings against the code around them before posting, and drop or downgrade the ones it doesn't back up. See [Double-checking serious findings](#double-checking-serious-findings). |
| `verifyScope` | Which findings that check looks at: `serious` (blocker and major), `uncertain` (also `low`-confidence minor findings; the default) or `all` (every finding but nits). |
| `verifyToolRounds` | Lookup rounds (0–10, default 3) the check may take in the clone with an API model. `0`: the code around each line only. |
| `verifyProviderId`, `verifyModel` | Model for that check (a second opinion). Empty uses the review's own provider and model. |
| `incrementalRereview` | Follow-up reviews send only the commits since the last review. See [Re-review after feedback](#re-review-after-feedback). |
| `releaseNotes` | The model also writes one user-facing changelog line (or `none`), shown under the risk line in Slack and in the PR review. Default false. Overridable per repo. See [Release notes](#release-notes). |
| `stackedPrs` | When the PR's base branch is another open PR's head: say so, review only this layer, carry dismissals from the PRs below, and skip an unchanged layer after its base is retargeted. Default true. Overridable per repo. See [Stacked PRs](#stacked-prs). |
| `answerToolRounds` | Lookup rounds (0–10, default 4) a thread answer may take in a fresh clone with an API model and `cloneRepo`. `0`: one tool-less completion. See [In the thread](#in-the-thread). |
| `dismissInThread`, `answerQuestions`, `mentionAuthor`, `authorSlackIds` | See [In the thread](#in-the-thread). `authorSlackIds` maps a Git login (any case) to a Slack member ID (`U…` or `W…`). |
| `interactiveButtons` | Buttons on the final reply (👍 / 👎, Dismiss, Fix, Explain per finding; Re-review, Full re-review, Stop watching). Bot posts only. Default true. Settings → In the thread → **Buttons on the final reply**. See [Buttons](#buttons). |
| `fixInThread` | "fix #2" / "fix all" in the thread, the Fix button, and `@locus fix #2` on the PR (with `reviewOnPrComment`) start a Locus agent on the PR head branch for a linked repo. Default true. Settings → In the thread → **Fix findings from the thread**. See [In the thread](#in-the-thread). |
| `visualCheck` | `{ "enabled", "uiPaths", "previewUrl", "baseUrl", "routes", "maxRoutes", "widths", "inspect" }`: screenshot the routes a UI change touches on its preview deployment (and `baseUrl`), post them in the thread and let the model look for layout breaks. Off by default. `uiPaths` globs (default `**/*.{tsx,jsx,vue,svelte,css,scss,html}`); `previewUrl` `deployments` (default) or a template with `{number}`, `{branch}`, `{branchSlug}`, `{sha}`, `{shortSha}`; `baseUrl` an http(s) URL or empty; `routes` glob → route paths; `maxRoutes` 1–8 (default 3); `widths` up to 3 of 320–2560 (default `[1280, 390]`); `inspect` (default true); `accessibility` (below). `true` turns it on with the defaults. Can be set per repo. See [Visual check](#visual-check). |
| `visualCheck.accessibility` | `{ "enabled", "minImpact", "rules": { "disable" }, "maxFindings" }`: run axe-core on each page the visual check loads and report the violations this PR adds. Off by default. `minImpact` `minor`, `moderate`, `serious` (default) or `critical`; `rules.disable` axe rule ids to skip; `maxFindings` 1–20 (default 5). `true` turns it on with the defaults. See [Accessibility scan](#accessibility-scan). |
| `fixLoop` | `{ "enabled", "maxRounds", "requireProof", "waitMinutes" }`: after a fix starts, re-review the agent's push, check each picked finding and send what is still open back. `maxRounds` 1–5 (default 2, the first fix included), `requireProof` (default true: a proved finding must pass its failing test), `waitMinutes` 15–2,880 (default 240). Off by default; needs `fixInThread`. Settings → In the thread → **Fix until clean**. See [Fix until clean](#fix-until-clean). |
| `outcomeWatch` | `{ "enabled", "days", "commits", "sentry", "postInThread", "addToBenchmark" }`: after a reviewed PR merges, watch it for reverts, bug fixes of its lines and new Sentry issues in its files, say in the thread whether the review caught each, count them in Accuracy and add misses to the `Escaped bugs` benchmark set. `days` 1–60 (default 14); the rest default true. Off by default. Settings → In the thread → **Watch what happens after merge**. See [Outcome watch](#outcome-watch). |
| `mergeGate` | `{ "enabled", "context", "blockOn", "pendingWhileReviewing", "failOnError" }`: a commit status on the PR head for branch protection. `context` 1–80 characters (default `locus/review`); `blockOn` `blocker`, `major` (default) or `minor`; `pendingWhileReviewing` default true; `failOnError` default false. Off by default; `true` turns it on with the defaults. A `repoOverrides` row can carry its own. Settings → Posting and severity → **Merge gate**. See [Merge gate](#merge-gate). |
| `ruleSuggestions` | `{ "enabled", "minOccurrences", "windowDays", "kinds", "postInChannel" }`: draft a rule (REVIEW.md bullet, Semgrep file or ESLint snippet) when the same confirmed finding recurs on different PRs of a repo. Off by default; `minOccurrences` 2–20 PRs (default 3), `windowDays` 7–180 (default 60), `kinds` any of `review-md`, `semgrep`, `eslint` in order of preference (default all three), `postInChannel` default true. `true` turns it on with the defaults. Settings → Accuracy → **Rule suggestions**. See [Rule suggestions](#rule-suggestions). |
| `digest` | `{ "enabled", "time", "weekdaysOnly" }`: a daily list of open PRs in the channel at `time` (`"HH:MM"`, this computer's time zone; default `09:00`), weekdays only by default. Off by default. See [Digest and nudges](#digest-and-nudges). |
| `staleNudge` | `{ "enabled", "afterHours", "maxPerPr" }`: one reply in a review thread idle for `afterHours` (4–720, default 48), at most `maxPerPr` per PR (1–10, default 2). Off by default. See [Digest and nudges](#digest-and-nudges). |
| `impactReport` | `{ "enabled", "weekday", "time", "trends" }`: a weekly post of what the reviewer did in the last 7 days, due from `weekday` (0–6, 0 is Sunday, default 5) at `time` (`"HH:MM"` local, default `16:00`). Off for saved reviewers, on for new ones. `trends` adds the busiest finding categories against last week and where they cluster; off for saved reviewers, on for new ones. See [Digest and nudges](#digest-and-nudges). |
| `slackCommands` | Who may change settings by tagging the reviewer: `requesters` (people `allowedRequesters` and `excludedUsers` let ask), `everyone` or `off`. Off for saved reviewers, `requesters` for new ones. See [Change settings from Slack](#change-settings-from-slack). |
| `pausedUntil` | ISO time. Until then no new review starts from a channel post, an unwatched-thread tag or `autoReview`. Set by `@Locus pause`, cleared by `@Locus resume` or **Resume** on the card. Absent = not paused. |
| `maxCostUsd` | Estimated USD at which a review stops reading the checkout and answers. `0` is no cap. Up to 100. |
| `maxWatchedThreads` | Review threads watched per reviewer, newest first. 5–200. |
| `reactions` | React on the original post as the review moves on. Uses the Slack user token (`reactions:write`). Which emoji is set by `reactionMap`; see [Reaction legend](#reaction-legend). |
| `reactionMap` | `working`, `pickup`, `commented[]`, `changesRequested[]`, `approved`, `clean`, `failed`, `addressed[]`, `stop[]`, `rereviewOnAddressed`. Defaults to the classic set. |
| `status.*` | Message templates for `started`, `commented`, `approved`, `changesRequested`, `clean`, `failed`, `skipped`, `queued`, `dismissed` and `partDone`. Placeholders: `{pr}` (a Slack link), `{url}`, `{title}`, `{author}`, `{sha}`, `{model}`, `{provider}`, `{files}`, `{tokens}`, `{checkout}` (on the started line: ", with the repo checked out to check callers and tests" or empty), `{options}` (on the started line: " Options: include nits, with opus." or empty, see [Options in the request](#options-in-the-request)), `{config}` (on the started line: " _(repo override acme/web · path rule migrations/**)_" or empty, see [Settings per repo](#settings-per-repo)), `{comments}`, `{summary}`, `{progress}` (on a follow-up review, "Resolved 2 of 3 earlier findings. ", otherwise empty), `{risk}` (with a leading line break: "🔴 *Risk: high*: …", or empty with `triage` off or no risk given), `{reviewers}` (with a leading line break: "👥 Suggested reviewers: …", or empty), `{overlaps}` (with a leading line break: "⚠️ Overlaps with open PRs: …", or empty; see [Open-PR overlap](#open-pr-overlap)), `{walkthrough}` and `{testPlan}` (each with a leading line break and a heading, or empty; not in the default templates, see [Risk, walkthrough and test plan](#risk-walkthrough-and-test-plan)), `{findings}` (the numbered list, with a leading line break, or empty), `{usage}` (ends with the provider's current usage, see [Token budget](#token-budget)), `{providerUsage}` (that usage alone, or empty), `{reason}`, `{ahead}` (on `queued`: "2 reviews") `{dismissed}` (on `dismissed`: "#2 (`src/a.ts:12`)") and `{part}` (on `partDone`: "2 of 5"). |

The verdict is derived from the findings that survive `minSeverity`, `skipCategories`, `minConfidence` and `maxComments`, not taken from the model. So "request changes" over nits never happens. A finding on a line the diff does not show goes in the review body instead of inline. If the forge rejects an inline anchor, every finding is folded into the body and the post is retried.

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

## HTTP

| Method | Path | Role |
| --- | --- | --- |
| GET | `/api/slack/reviewers/runs` | `{ runs, feedback, active, threads, stats, today, polling }`. The last 50 runs (kept across restarts): outcome, model, tokens, estimated cost, 👍 / 👎 on the final reply, what the double-check did (`verification`), how many earlier findings it found resolved (`resolved`), the request's options (`options`), why its settings differed from the reviewer's (`effective`), the risk, walkthrough and test plan (`triage`), suggested reviewers (`suggestedReviewers`) and the specialist passes that ran (`specialists`); per-reviewer vote totals; each reviewer's 30-day accuracy summary; and each reviewer's reviews, failures and estimated spend today (UTC, `today`). |
| GET | `/api/slack/reviewers/logs?after=<seq>` | `{ entries, lastSeq }`: the reviewers' Slack and forge calls with `seq` above `after` (default 0), oldest first, at most the last 300. Each has `at`, `durationMs`, `service`, `method`, `endpoint`, `phase` (`channel`, `threads`, `autoReview`, `digest` or `review`), `reviewerId`, `ok`, `summary`, and redacted `request` / `response` JSON. See [Live logs](#live-logs). |
| GET | `/api/slack/reviewers/:id/stats?days=30` | Accuracy over the last `days` (1–90, default 30): reviews, findings posted by severity, dismissals by reason, precision per severity, resolve rate, double-check results, votes, tokens, cost and spend per week, and `byCategory`, `byConfidence` (precision, fix rate, per-finding votes) and `findingVotes`; plus `tuning`: `{ mode, hints, log, plan }` (30-day hints, newest-first change log, what auto-tune would do next). See [Accuracy](#accuracy). |
| POST | `/api/slack/reviewers/:id/tune/apply` | `{ "kind": "skipCategory" \| "minConfidence", "value" }`: apply one of the reviewer's current hints to the saved config and log it. Returns `{ entry, patch }`. 404 when no such hint is open, 409 when the reviewer already follows it. |
| POST | `/api/slack/reviewers/:id/tune/revert` | `{ "entryId" }`: undo a logged change. Returns `{ entry, patch }`. 404 for an unknown entry, 409 when it was reverted already or the setting has changed since. |
| GET | `/api/slack/reviewers/:id/rules` | `{ enabled, lastRun?, evidence, suggestions }`: [rule suggestions](#rule-suggestions), newest first, and how many confirmed findings are kept. |
| POST | `/api/slack/reviewers/:id/rules/run` | Look for recurring findings now, whatever the daily limit. Returns `{ added }`. 409 when rule suggestions are off. |
| POST | `/api/slack/reviewers/:id/rules/:rule/add` | Open a PR adding suggestion `:rule` (`r3`). Returns the suggestion with its `pull`. 404 for an unknown one, 409 when it was already added. |
| POST | `/api/slack/reviewers/:id/rules/:rule/dismiss` | Dismiss a pending suggestion; it isn't drafted again. 404 for an unknown one, 409 when it was already decided. |
| GET | `/api/slack/reviewers/:id/shadows` | `{ shadows, windows, recent, pending }`: the reviewer's shadows; for 7 and 30 days, the live reviews and each shadow against the live reviews it shadowed (`ran`, `failed`, `skipped`, and per side `findings`, `humanComments`, `matchedHuman`, `recall`, `falsePositives`, `fixed`, `up`, `down`, `usd`); the newest 20 records; and shadow runs waiting to start. 404 for an unknown reviewer. See [Shadow mode](#shadow-mode). |
| GET | `/api/slack/reviewers/:id/notes` | Remembered dismissals by repo (`host/owner/repo` → notes), and, when there are any, `fixes`: remembered fixes by repo (`host/owner/repo` → `{ path, severity, category?, body, pr, at }`), and `misses`: people's comments the reviews missed, by repo (`{ path, line?, body, author?, pr, at }`). Repo keys always contain a `/`, so `fixes` and `misses` can't be one. |
| POST | `/api/slack/reviewers/:id/notes/forget` | `{ "repo"?, "index"?, "fixes"?, "misses"? }`: forget one note, a repo's, or (empty body) all. With `"fixes": true` or `"misses": true` the same for remembered fixes or misses. Returns `{ removed }`. |
| POST | `/api/slack/reviewers/:id/notes/propose` | `{ "repo": "host/owner/repo" }`: open a PR adding that repo's notes and misses to its `REVIEW.md`. Returns `{ url, number, branch, notes, misses }`. GitHub, GitLab, Bitbucket, Gitea, Forgejo and Azure DevOps; 400 with the reason otherwise. See [Promote dismissals into REVIEW.md](#promote-dismissals-into-reviewmd). |
| POST | `/api/slack/reviewers/:id/digest` | Post the reviewer's digest now. Returns `{ posted, ts?, pulls, text?, reason? }`; `posted: false` with a `reason` when no PR is open. 400 when the reviewer isn't enabled with a channel or Slack is rate-limiting. See [Digest and nudges](#digest-and-nudges). |
| POST | `/api/slack/reviewers/:id/impact` | Post the reviewer's weekly impact post now; it doesn't count as the week's post. Returns `{ posted, ts?, reviews, text?, reason? }`; `posted: false` with a `reason` when no review ran to the end in the last 7 days. 400 when the reviewer isn't enabled with a channel or Slack is rate-limiting. See [Digest and nudges](#digest-and-nudges). |
| GET | `/api/slack/reviewers/:id/health` | `{ reviewerId, at, status, checks }`: the setup health check, no model call. 404 for an unknown reviewer. See [Health check](#health-check). |
| GET | `/api/slack/reviewers/:id/accuracy-watch` | `{ settings, results, running?, changedAt?, scheduledAt? }`: the accuracy watch settings, its last 20 runs newest first (`at`, `reason` `schedule` or `change`, `status` `done`, `skipped` or `failed`, `note`, `setId`, `setName`, `runId`, `recall`, `precision`, `usd`, `drops`), the run in progress, a change waiting for its run, and when the last scheduled run started. 404 for an unknown reviewer. See [Accuracy watch](#accuracy-watch). |
| POST | `/api/slack/reviewers/:id/review` | `{ "url": "<PR url>", "threadTs"?: "<Slack ts>", "dryRun"?: true, "fullRereview"?: true }`. Reviews now under the same rules as a channel post. `fullRereview` uses the full PR diff and bypasses the already-reviewed and new-commit checks for a live run. Progress goes to `threadTs` when given, otherwise nothing is posted to Slack. `dryRun` uses the full PR diff, posts and records nothing, ignores the head-SHA skip, drafts and opt-out labels, and returns `findings` and `summary`. |
| POST | `/api/slack/reviewers/:id/local-review` | `{ "repo": "host/owner/repo", "base": "<ref or SHA>", "head"?: "<pushed SHA>", "diff"?: "<unified diff>", "branch"?, "baseBranch"?, "title"?, "description"? }` (`head` or `diff` required): review a local branch as a dry run; nothing is posted. Returns `{ outcome, reason?, findings, summary?, risk?, model?, usage?, usd?, traceId?, dismissed }` (`dismissed`: earlier local dismissals of the branch applied). 404 for an unknown reviewer. See [Review before the PR](#review-before-the-pr). |
| POST | `/api/slack/reviewers/:id/local-review/dismiss` | `{ "repo", "branch", "ids": [1, 2] \| "all", "reason"? }`: dismiss findings of the branch's last local review; its PR treats them as dismissed. Returns `{ dismissed, total }`. 404 when the branch has no local review with findings. |
| GET | `/api/slack/reviewers/:id/preview` | `{ preview, estimate }`: the latest [preview on recent PRs](#preview-on-recent-prs) (or null) and the estimated cost per PR. |
| POST | `/api/slack/reviewers/:id/preview` | `{ "repos": ["owner/repo"], "count"?: 5, "maxUsd"? }`: review the newest merged PRs (1–10) of up to 3 repos as dry runs. Returns the preview at once; 409 while one runs or at the daily cap. `POST …/preview/cancel` stops it. |
| GET | `/api/slack/reviewers/:id/benchmarks` | `{ sets }`: each set's id, name, repo, case and expected-finding counts, and its newest run (`lastRun`) with its score. See [Benchmark](#benchmark). |
| POST | `/api/slack/reviewers/:id/benchmarks` | `{ "name", "repo"?, "cases"? }`: a new set, empty or with cases (`{ url, baseSha, headSha, title?, expected? }`). At most 10 sets per reviewer (409 past it). |
| POST | `/api/slack/reviewers/:id/benchmarks/build` | `{ "repo"?: "owner/repo" or URL, "count"?: 10, "urls"?: [...], "setId"?, "name"?, "tolerance"?: 5, "bugsOnly"?: false }`: add cases from merged PRs (`repo`, newest first, 1–20) or the given PR links (at most 20), into `setId` or a new set, with human comments, later fixes and later bugs as expected findings (`bugsOnly`: only PRs with later bugs). Returns `{ set, added, skipped: [{ url, reason }] }`. |
| GET | `/api/slack/reviewers/:id/benchmarks/:setId` | `{ set, runs }`: the set with its cases and expected findings, and its runs newest first (header, progress and score without per-case rows). |
| PATCH | `/api/slack/reviewers/:id/benchmarks/:setId` | `{ "name" }`: rename. |
| DELETE | `/api/slack/reviewers/:id/benchmarks/:setId` | Delete the set and its runs, cancelling a run in progress. |
| POST | `/api/slack/reviewers/:id/benchmarks/:setId/cases` | `{ "url", "baseSha", "headSha", "title"?, "expected"?: [{ "path", "line"?, "startLine"?, "note"?, "source"? }] }`: add a case. Returns the set. |
| PUT | `/api/slack/reviewers/:id/benchmarks/:setId/cases/:caseId` | Any of `expected` (replaces the list; give an item's `id` to keep it), `baseSha`, `headSha`, `title`. Returns the set. `DELETE` on the same path removes the case. |
| POST | `/api/slack/reviewers/:id/benchmarks/:setId/runs` | `{ "override"?: { "prompt"?, "providerId"?, "model"?, "minSeverity"?, "maxComments"?, "verifyFindings"?, … }, "maxUsd"?, "label"?, "tolerance"? }`: start a run and return it at once with every case `queued`. `override` changes reviewer settings for this run only and is parsed like saved settings; other keys are ignored. 409 while the set is already running. |
| GET | `/api/slack/reviewers/:id/benchmarks/:setId/runs/:runId` | The run: `status` (`running`, `done`, `cancelled`, `stopped` at a budget cap, `failed`), `reason`, `override`, and per case `status`, `findings`, `usage`, `usd`, `elapsedMs`, `traceId` and the `expected` findings it is scored against; plus `score` (recall, `precisionProxy`, per severity, category and source, tokens, cost, time, and per case found / missed ids). |
| POST | `/api/slack/reviewers/:id/benchmarks/:setId/runs/:runId/cancel` | Stop starting cases; running cases finish. Returns the run. |
| GET | `/api/slack/reviewers/:id/benchmarks/:setId/compare?a=<runId>&b=<runId>` | Run B against run A: `metrics` (each with `a`, `b` and `delta` = b − a), `bySeverity`, and per case `newlyFound` / `newlyMissed` expected findings (only where the case ran in both). |

## Skills

Skills from Settings → Skills work in the review prompt. Write `/name` (for example `Follow /house-rules.`), or click a skill's chip under the prompt in Reviews → Reviewers, which adds or removes the reference.

Chat agents load skills on demand with a `read_skill` tool. Reviews have no tools, so the full text of each skill the prompt names is added to the system prompt, after your instructions. Skills the prompt doesn't name are never sent. The reviewer tells the model to turn any "call this tool" or "post a comment" steps in a skill into findings in its JSON.

Skills named in [Instructions per path](#instructions-per-path) are sent in the user message with those instructions, only when their path matches.

Settings shows how many skills each review sends and roughly how many tokens they add. It also flags any `/name` that matches no enabled skill; that text is sent as written. Paths such as `src/api` are never treated as skills. Skill text is stable, so it caches with the rest of the system prompt.

## CLI agents

A reviewer can use Claude Code, Codex, Cursor CLI, Kiro or a custom CLI agent instead of an API provider, for example to review on a subscription you already have. Each review runs the CLI once through `completeOneShot`. It runs in plan / read-only mode, in a new empty scratch folder that is deleted afterwards (or in the clone, see [Checking beyond the diff](#checking-beyond-the-diff)), inside a sandbox (below).

- **Prompt size.** Most CLIs take the prompt as a command-line argument, so the diff is capped to keep the whole prompt under about 120,000 characters (30,000 on Windows). That cap holds even with No token limits; files over it are listed by name. The reviewer measures the finished prompt and shrinks the diff further if the rest of the prompt (the list of files not shown, earlier findings) pushes it over. A prompt that still doesn't fit, such as one whose review prompt alone is too long, fails before the CLI starts.
- **Timeouts.** 5 minutes, or 10 with No token limits.
- **Usage.** Token counts and cost come from the CLI when it reports them. When it reports none (Kiro meters in credits, not tokens), they are estimated at about 4 characters per token from the prompt and reply and shown as `~12k in / ~400 out (estimated)`. The estimate misses files the CLI read on its own, so it runs low. Max output tokens doesn't apply.
- **Environment.** The CLI gets a copy of the server's environment with credentials removed: names containing TOKEN, SECRET, PASSWORD, API_KEY, ACCESS_KEY, CREDENTIAL, PRIVATE_KEY, AUTH, COOKIE, SESSION, DSN and the like, the `AWS_`, `AZURE_`, `GOOGLE_`, `GH_`/`GITHUB_`, `GITLAB_`, `NPM_`, `DOCKER_`, `KUBE`, `VAULT_`, `SLACK_` … prefixes, and `SSH_AUTH_SOCK`, `KUBECONFIG`, `GIT_ASKPASS`. `PATH`, `HOME`, locale and proxy settings stay, so the CLI still finds its own login (`~/.claude`, `~/.codex`), and the key configured on the provider in Locus is still passed. A key that only exists in the server's environment is not.
- **Sandbox.** The CLI runs in the same sandbox as Docker-session CLIs (bubblewrap inside pasta on Linux, `sandbox-exec` on macOS), made stricter for untrusted PRs. Your home directory is replaced by an empty one (Linux) or denied (macOS), and only what the selected CLI needs to sign in and run is bound back: `~/.claude` + `~/.claude.json` for Claude Code, `~/.codex`, `~/.cursor` + `~/.config/cursor`, `~/.kiro` + `~/.local/share/kiro-cli`, `~/.gemini` and `~/.<name>` / `~/.config/<name>` for a custom CLI, plus the CLI's install folder (read-only) when it lives under `HOME` (`~/.local/bin`, an npm-global package, an nvm Node). `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.kube`, `~/.docker`, `~/.gnupg`, `~/.netrc`, `~/.git-credentials` and other credential stores are never bound back. `<LOCUS_HOME>` is hidden, and on Linux so are `/tmp` and `$XDG_RUNTIME_DIR` (agent sockets). The clone (or the scratch folder) is the only other writable path. The CLI keeps outbound internet for its provider but reaches no port on this machine's loopback: it has no Locus MCP. A loopback proxy has to be allowed with `LOCUS_CLI_SANDBOX_ALLOW_PORTS`. If no sandbox works (bwrap or pasta missing, user namespaces off, Windows), the review fails with a message naming what to install (`apt install bubblewrap passt`) instead of running the CLI unsandboxed. `LOCUS_CLI_SANDBOX=off` runs it unsandboxed anyway; `LOCUS_CLI_SANDBOX_NET=host` keeps the filesystem sandbox only. Thread answers run the same way. See [docs/cli-agent-sandbox.md](cli-agent-sandbox.md#slack-pr-reviewer).
- **Risk.** CLI agents keep their own tools: plan mode and Codex's read-only sandbox still allow reading files, and Cursor and Kiro auto-approve their tools. A review feeds the CLI untrusted PR text. The sandbox keeps secrets under `HOME` and Locus config out of reach, but the CLI can still read the clone, its own login folder, and files outside `HOME` (`/etc`, other users' world-readable files), and it has internet access, so a malicious PR could still tell it to send what it can read elsewhere or put it in a review posted to the PR and Slack. Settings shows this warning on any reviewer that resolves to a CLI agent. Prefer CLI agents for repos where you trust everyone who can open a pull request.

## State

`<dataDir>/slack-reviewers/state.sqlite` stores the Slack cursor per reviewer; the head SHA, outcome, last reviewed SHA, findings and dismissed findings for each reviewed PR (the last 500); the watched threads (each with its [fix loop](#fix-until-clean), if any); the votes on final replies; the per-finding votes on each PR's last review (at most 200 per PR); the remembered dismissals and fixes per repo; the newest PR comment checked for `@locus fix` per PR; the daily accuracy ledger (last 90 days); the last 50 runs; the reviews queued or running; and, for `autoReview` and `reviewOnPrComment`, the repos already primed, the open PRs seen (the last 1,000) and the newest PR comment checked per PR; for `digest`, the local date of the last scheduled digest and the Slack ts of the last digest post (`digest: { lastDate, lastTs }`); and for `staleNudge`, the nudges sent and when, per PR (`nudges`, the newest 200); and for `impactReport`, the ISO week of the last scheduled impact post and the Slack ts of the last one (`impactReport: { lastWeek, lastTs }`). State without these reads as no digest or impact post yet and no nudges. It also keeps, per reviewer, the shadow records (`shadowRecords`: at most 150, 31 days; each with up to 20 short findings per side, 40 human comments and 40 outcomes), the tuning log (`tuneLog`, at most 20), the settings changed from Slack (`slackChanges`, at most 20), the remembered misses per repo (`repoMisses`, at most 40 per repo), and the accuracy watch (`accuracyWatch`: the settings it last saw, the last scheduled run, the run in progress, the last 20 results and a drop waiting for the digest). Older state reads as having none. When Locus starts, reviews that were queued or running when it stopped (less than a day ago) are queued again, so a restart doesn't lose a link whose post the cursor had already passed. Delete `state.sqlite` (and its `-wal` / `-shm` files) to re-prime.

The state is kept in memory and saved after each change. A save writes only what changed since the last one, in one transaction: one row per reviewer (everything but its reviewed PRs), one row per reviewed PR, and one each for the queue and the recent runs. A save asked for while another is waiting to start joins it. A `state.json` from an earlier version is imported on the first start and renamed to `state.json.migrated`. If the SQLite file can't be opened, the reviewer falls back to reading and writing `state.json` as before. The store is `ReviewerStateStore` in `apps/server/src/slack/reviewerStateStore.ts`. Benchmark sets are kept one JSON file per set in `<dataDir>/slack-reviewers/benchmarks/<reviewer>/sets/`, and their runs (newest 20 per set) in `…/<reviewer>/runs/<setId>/`; a run that was in progress when Locus stopped reads as failed.

## Security

- PR titles, descriptions and diffs are written by the PR author. Description and diff are wrapped in `<untrusted-data kind="pr-text">` fences, and the contract tells the model they are data.
- With an API provider the model's only tools read the clone of the PR head (or there are none, with `cloneRepo` off). Its only effects are the forge review and the thread replies, and both are built from parsed JSON, not free text. File contents it reads come from the PR author and are described to it as data. The clone is confined: paths can't leave it or enter `.git`, and symlinks are plain files. `git_log`, `git_blame` and `find_references` take the same checked paths, as literal pathspecs or after `--`.
- The history fetch sends the forge token the way the clone does: as an `http.extraHeader` in `GIT_CONFIG_*` environment variables, never on argv or on disk. It fetches more commits of the same ref only.
- Nothing from the PR is executed on the server, and no tool that reads its config from the repo is run there (ESLint, tsc, Prettier, test runners: their config can load the PR's code). The one exception is [Proving findings](#proving-findings) (`proveFindings`, off by default), and it runs the PR's code only inside a Docker container: `--network none`, a read-only root filesystem with a `/tmp` tmpfs, `--cap-drop ALL`, `no-new-privileges`, 2 GB of memory, 2 CPUs and 512 processes, running as the server's user. The only mount is a throwaway copy of the clone at `/work`. The clone has no token in it, because git gets the token through environment variables during the clone. Nothing from the server's environment, home folder or `<LOCUS_HOME>` goes in: the container gets only `HOME=/tmp`, `CI=1` and toolchain cache paths. It stops itself after its lifetime, so a crash can't leave it running. The model can create new test files in the copy, and only at test-looking paths. It can't edit existing files. It can start only test runners and build tools, and each command runs under `timeout`. The optional dependency install (`installDependencies`) has network but runs package managers with scripts off (`npm ci --ignore-scripts`, `go mod download`, `cargo fetch`). It runs in a separate container with the same limits and no credentials, before the no-network one starts. The model's claims are checked against the runs the server saw, and a "reproduced" claim with no failing run is never shown as reproduced. The only analyzers are Semgrep and ast-grep with rules from paths you configured in Locus settings, copied into `.git`, never the repo's own `.semgrep.yml` or `sgconfig.yml`. They run sandboxed (or not at all, unless `LOCUS_CLI_SANDBOX=off`), with a timeout and an output cap, and their hits are fenced as untrusted data. `.locus/review.yml` and request options can't configure them.
- A CLI agent keeps its own tools. It runs sandboxed: no home directory beyond its own login, no `<LOCUS_HOME>`, no host loopback, and the review fails rather than run it unsandboxed (unless `LOCUS_CLI_SANDBOX=off`). It can still read the clone and files outside `HOME`, and it has internet access, so a malicious PR could still use it to leak what it can read. A CLI is used only when you choose it, never as the silent fallback (see [CLI agents](#cli-agents)).
- [Cross-repo impact](#cross-repo-impact) fetches other linked repos with the same rules as the PR clone: the token for each repo's URL goes through `GIT_CONFIG_*` environment variables, never argv or disk; the operator's git config is ignored; hooks point at nothing; tags, submodules and LFS are skipped. Only the default branch is fetched, at depth 1, and only `git grep` reads it: nothing is checked out or run, and the model gets no tools over it. Each fetch is deleted when its search ends (and, after a crash, by the startup and 30-minute sweeps, as `review-xrepo-*`). The matching lines are fenced as untrusted data. Only repos linked in Settings → Repos are searched.
- Repo guidelines, nested `AGENTS.md` / `REVIEW.md` files and `.locus/review.yml` come from the base branch, so a PR can't rewrite the rules it is reviewed against. From a clone (forges that can't read files), files the PR changes are skipped.
- CI check names and logs, linked issues, existing PR comments, remembered dismissals and fixes, and thread questions are fenced as untrusted data. Linked issues are only read from the PR's own repo.
- A suggested fix can't contain a code fence, so it can't break out of its suggestion block. Finding text in the Slack list has `<`, `>` and `&` escaped, so model output can't form Slack links or mentions.
- An answer to a thread question is posted as plain text and can't change the verdict, post to the PR, or dismiss findings.
- Button clicks arrive over Socket Mode, which Slack authenticates with the app token, so the clicker's Slack id is Slack's, not the message's. Clicks are only acted on for an enabled reviewer whose channel the button is in, and the same requester rules as the text commands apply. A click's `response_url` is used only when it is on `hooks.slack.com`.
- **Fix** starts a Locus agent with write access to its own clone of the linked repo. The findings in its prompt are model output on PR code, fenced as untrusted data, and the agent is told to check each before changing anything. It works on the PR head branch, and `git_push` and merges wait for Approve in Locus like any agent's: nothing in Slack can approve them. Only requesters can start one; on the PR, with requester lists set, only commenters mapped to an allowed Slack id.
- **Fix until clean** (`fixLoop`) only starts from a fix request, so only people `allowedRequesters` and `excludedUsers` let ask can start a loop; later rounds reuse that request. It never approves or merges: each round's push still waits for Approve in Locus, and a round is an ordinary review. A proving test is rerun only in the [proving](#proving-findings) container (no network, no credentials) against a throwaway clone of the new head. "Still open" reasons sent back to the agent are model text about PR code and go inside the fenced findings.
- `pathPrompts`, `repoOverrides` prompts and the linked repo's review prompt are operator text and go unfenced (an override's prompt in the system prompt, the others in the user message). Only people who can edit Locus settings or linked repos can change them.
- `.locus/review.yml` is repo text: it is read from the base branch (from the clone only when the PR doesn't change it), capped at 8 KB, parsed as JSON or a YAML subset with no anchors, aliases or tags, and its instructions are fenced as untrusted data. It can only narrow a review (ignore paths, raise the floor, skip categories, add guideline files and fenced instructions); it can't pick the model or provider, change `forgeMode`, turn off the double-check, or change budgets or caps. Keys it may not set are ignored with a note.
- Request options come from Slack text and PR comments, and only from people `allowedRequesters` and `excludedUsers` let ask. `focus on …` is capped at 200 characters and fenced as untrusted Slack text. `with <alias>` only picks a model the operator listed in `requestModels`. `include nits` and `blockers only` change the floor for that run only, and in verdict mode the verdict still follows the findings that survive.
- [Settings commands](#change-settings-from-slack) change only `minSeverity`, `minConfidence`, `maxComments`, `ignorePaths` and `pausedUntil`, are off for reviewers saved before they existed, and go through the Config save path, so managed policy still applies. Globs are checked before they are saved (no `..`, no leading `/`, nothing that skips every file), a pause is capped at 14 days, and every change is logged with who made it and can be undone.
- **Propose as REVIEW.md** writes to the repo with the forge token: one new branch, one file, one PR, never the default branch. The file text comes from remembered notes, which quote model findings on PR code; review the PR before merging.
- Risk, walkthrough and test plan are model text about PR code. In Slack `<`, `>` and `&` are escaped; on the forge HTML tags are escaped and code fences broken, so they can't add links, mentions or markup to either.
- `CODEOWNERS` is read from the base branch (from the clone only when the PR doesn't change it), so a PR can't name its own reviewers. Suggested reviewers are mentioned only with `suggestReviewers: "mention"` and only through `authorSlackIds`, which the operator sets; teams are never mentioned. Reading history fetches the base branch into the clone with the same token and environment-only header as the clone itself.
- Specialist passes run the same read-only tools over the same clone as the main pass. `.locus/review.yml` can't turn them on, and `maxCostUsd` covers them.
- `forgeMode: "verdict"` lets the reviewer approve PRs. Combine it with branch protection that still needs a human, or keep `comment`.
- Posting as `user` puts unattended messages under your name. Prefer `bot`.
