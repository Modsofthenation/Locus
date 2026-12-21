# Slack PR reviewer: What it checks

Part of the [Slack PR reviewer reference](../slack-pr-reviewer.md). On this page: [Checking beyond the diff](#checking-beyond-the-diff) · [Cross-repo impact](#cross-repo-impact) · [Open-PR overlap](#open-pr-overlap) · [Docs drift](#docs-drift) · [Review context](#review-context) · [Why CI failed](#why-ci-failed) · [Production context](#production-context) · [Feature flags](#feature-flags) · [Coverage of changed lines](#coverage-of-changed-lines) · [Secret scan](#secret-scan) · [Dependency check](#dependency-check) · [Risk, walkthrough and test plan](#risk-walkthrough-and-test-plan) · [Release notes](#release-notes) · [Suggested reviewers](#suggested-reviewers) · [Specialist passes](#specialist-passes) · [Visual check](#visual-check).

## Checking beyond the diff

By default (`cloneRepo: true`) a reviewer doesn't judge the change from the diff alone. After the skip checks it makes a shallow clone of the PR's head commit, and the model checks the change against the rest of the code before it answers. It opens the full files the diff touches, finds the callers of every changed or removed function, type, export, route or config key, reads the helpers and types the change relies on, and looks for tests of the changed behaviour.

- **API models** get read-only tools over the clone: `read_file` (paged, with line numbers), `list_dir`, `find_files` (glob), `grep` (`git grep -E`), `find_definition` and `find_references` (see [Symbols](#symbols)), and, with `historyTools`, `git_log` and `git_blame` (see [History](#history)), and, with `languageServers`, `diagnostics` (see [Language servers](#language-servers)). The model can take up to `maxToolRounds` rounds of lookups (default 12, Settings → **Lookup rounds**). After that it is told to answer, and gets one grace round to do so. Each tool result is capped at 16,000 characters.
- **CLI agents** run inside the clone instead of an empty scratch folder, still in plan / read-only mode, and explore it with their own tools.
- **Findings outside the diff** are allowed. They go in the review body with their real `path:line`, because a forge only anchors inline comments on lines the diff shows.
- **Nothing from the PR runs** on this machine. No install, build, tests or hooks. (With [Proving findings](trusting-findings.md#proving-findings) on, the PR's tests run, but only inside a Docker container with no network and no credentials.) Symlinks are checked out as plain files, hooks point at nothing, LFS and submodules are skipped, and every tool path is checked to stay inside the clone and out of `.git`.
- **The token never touches argv or disk.** It goes to git as an `http.extraHeader` through `GIT_CONFIG_*` environment variables. The operator's global and system git config are ignored.
- **If the clone fails** (no Contents permission, an unusual forge URL, a timeout after 3 minutes), the review falls back to the diff and the usage line says `diff only, clone failed: …`. A failed clone never fails the review.
- **Cost.** Every lookup round sends the conversation so far again, so a checkout review costs several times a diff-only one. The usage line counts lookups (`· 14 lookups in the repo`), the started line ends `, with the repo checked out to check callers and tests` (the `{checkout}` placeholder), and the forge review footer says so too. A review with the checkout gets 10 minutes.

Turn it off with `cloneRepo: false` (Reviews → Reviewers → **Clone the repo and check around the diff**). The reviewer then makes the single tool-less completion described under [Token budget](tuning.md#token-budget).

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

Nothing from the PR runs on the server, and that includes the repo's own linters: ESLint, tsc, Prettier and most tools like them read their config from the repo, and that config can load plugins or scripts the PR author wrote. So the reviewer never runs those outside a container ([Proving findings](trusting-findings.md#proving-findings) runs tests only inside one with no network). It can run two analyzers whose rules **you** control (`analyzers`, off by default; Execution and verification → **Trusted analyzers**):

- **Semgrep** (`analyzers.semgrep.configs`): absolute paths to rule files or folders, or registry ids such as `p/default` (at most 10). Runs `semgrep scan --json --quiet --metrics=off --disable-version-check --config <each> ./<changed files>`. `auto` and relative paths are refused: a relative path would point into the PR's files. Registry rules are downloaded over the sandbox's outbound network.
- **ast-grep** (`analyzers.astGrep.rulesDir`): an absolute folder of rules. Runs `ast-grep scan --config <generated sgconfig.yml> --json=compact ./<changed files>`, with a config Locus writes, so the repo's own `sgconfig.yml` is never read. `sg` is used only when `ast-grep` isn't on PATH and `sg --version` says it is ast-grep (on Linux `sg` is usually a setgroups tool).

How they run:

- Only with an API model and a clone, only when the binary is on the server's PATH, and only on the PR's changed files that still exist (at most 200; deleted and ignored files are skipped).
- Your rules are copied (at most 5 MB, 2,000 files) into the clone's `.git` folder, which the PR can't write and the model's tools can't read, and removed after the run.
- Each runs in the same sandbox as [CLI agents](tuning.md#cli-agents) (bubblewrap inside pasta on Linux, `sandbox-exec` on macOS): no home folder, no `<LOCUS_HOME>`, no `/tmp`, no host loopback, outbound internet only, and credentials removed from its environment (also when unsandboxed). `LOCUS_CLI_SANDBOX_NET=host` keeps the filesystem sandbox only, as for CLI agents. A binary installed under your home folder (pipx, cargo) may not start there; install it system-wide. With no working sandbox they are skipped, the trace says why, and the usage line ends `analyzers skipped: no sandbox on this machine`. `LOCUS_CLI_SANDBOX=off` runs them unsandboxed, as it does CLI agents, and the trace says so.
- 2 minutes per analyzer and 8 MB of output. Exit codes 0 and 1 count as success; anything else, a timeout or output that isn't their JSON is a trace note, never a failed review.

The hits (at most 40 and 4,000 characters, those on lines the diff shows first) go in the review message after the diff context, fenced as untrusted data (they quote the PR's code), with the note that they are leads, not findings: the model has to confirm each in the code. The [double-check](trusting-findings.md#double-checking-serious-findings) gets the hits within 5 lines of each finding it checks, fenced, as evidence to weigh. The trace has one note per analyzer: hits, files and time. `.locus/review.yml` can't set `analyzers`.

### Clean-up

Clones go in `<dataDir>/slack-reviewers/checkouts/review-*`, not the OS temp folder, so nothing else is ever deleted. Each review deletes its clone when it finishes (after the [double-check](trusting-findings.md#double-checking-serious-findings), which may read it too), whether it succeeded, failed or ran out of rounds. A clone left behind by a crash, a kill or a power cut is removed in one of two ways:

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

## Review context

Besides the diff (and the clone), each review gets context that is cheap to fetch and saves the model guessing. Each piece can be turned off under Reviews → Reviewers → **Review context**.

- **Repo guidelines** (`repoGuidelines`). Up to three of the files in `guidelineFiles` (default, in this order: `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.github/copilot-instructions.md`, `CONTRIBUTING.md` and `.github/CONTRIBUTING.md`; at most 12 paths), read from the **base** branch through the forge API. A `.locus/review.yml` can list its own files ahead of these (see [Settings per repo](tuning.md#settings-per-repo)). A PR that edits these files can't change the rules it is held to. When the forge can't read files, they come from the clone instead, skipping any file the PR changes. They are fenced as data: they can shape the findings, not the output format or the verdict.
- **Nested guidelines** (with `repoGuidelines`). For each folder that holds a changed file, the nearest `AGENTS.md` or `REVIEW.md` above it, below the repo root (`src/api/AGENTS.md`, then `src/api/REVIEW.md`, then `src/AGENTS.md`, …), from the base branch. At most 6 forge reads per review and 6 files; folders are taken in the order of the PR's files, and a file found for one folder is sent once. From the clone (same fallback as above) reads are local, so only the 6-file cap applies, and files the PR changes are skipped. Each is labelled with its path, and the model is told a file in a subfolder applies to the files under that folder. They go after the root files.
- **Guideline budget** (`guidelineBudgetChars`, default 12,000, 2,000–60,000). Characters for all guideline files together, root and nested; each file gets at most half (6,000 at the default). Reviews → Reviewers → Review context → **Guideline characters**.
- **CI status** (`ciContext`). One line: how many checks ran at the head commit, which are failing and which are still running. The model is told not to repeat a failure CI already shows, but to point at the change that likely causes it. In verdict mode, `holdApprovalOnFailingCi` (on by default) stops a clean review from approving while a check is failing: it posts a COMMENT review instead and the reply starts "Not approving while CI is failing (unit)."
- **Failing CI logs** (`ciLogs`, with `ciContext`). When a check is failing, the condensed log of up to two failing jobs (about 5,000 characters in all, error lines with context, failing test names) goes with the review, fenced as untrusted data. The model is asked to point at the change that most likely breaks it. Needs a forge that serves job logs (GitHub Actions, GitLab CI); others send the one-line status only.
- **Why CI failed** (`ciFailures`, with `ciContext`, off by default). A fuller take on failing CI logs, and used instead of them when on. See [Why CI failed](#why-ci-failed).
- **Comments already on the PR** (`prDiscussion`). The newest 20 comments from people and other bots (about 6,000 characters at most), with their file and line, fenced as untrusted data. This reviewer's own comments are left out. The model is told not to repeat a point one of them already makes.
- **Linked issues** (`linkedIssues`). "Fixes #12", "closes acme/api#12", "resolves https://github.com/acme/api/issues/12" and similar in the PR description: up to two issues in the same repo, title and description (1,500 characters), so the model can check the change does what the issue asked.
- **Linked tickets** (`ticketContext`). Jira or Linear keys the PR names: `PAY-123` in the title, the head branch (any case: `feature/pay-123-refunds`) or the description, at most 2, title first. Keys that name a standard or an encoding (`CVE-2024-1234`, `UTF-8`, `ISO-8601`, `SHA-256`, `RFC-7231` and similar) and keys inside paths are left out. Each is read with the Jira, then the Linear, account in Settings → Integrations (the same accounts agents use; see [integrations.md](../integrations.md)), 8 seconds at most per read, and goes with the review as a "Linked tickets" section: key, summary, type, status and description (Jira's rich text as plain text), with an "Acceptance criteria" section moved first and the whole cut at 1,500 characters, fenced as untrusted data. The model is told to check the change against the acceptance criteria and not to raise work the ticket leaves for later. The trace says which tickets were read and which couldn't be (`Linked tickets: read PAY-123 (jira); couldn't read OPS-4`), or that the PR names tickets but no account is set up. A missing account, a timeout or an unknown key never fails a review.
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

With **Production context (Sentry, incident.io)** on (`productionContext.enabled`, the default), each review reads what the changed code does in production before the model runs, with the Sentry and incident.io accounts in Settings → Integrations (see [sentry.md](../sentry.md) and [incidentio.md](../incidentio.md)). Without either account it does nothing. It only reads.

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
- **Stricter on hot code** (`strictOnHot`, off by default). When a changed file is hot or an incident names it (by file or folder; naming only the repo doesn't count), that review runs with the severity floor down to `minor` (unless the request set a floor, or it is already `nit`; path rule floors come down too), every finding but nits double-checked (`verifyFindings` on, `verifyScope` `all`) and, when [proving](trusting-findings.md#proving-findings) is on, up to 5 findings proved. Proving is never turned on by this. Only that run changes, never the saved reviewer; nothing already stricter is loosened.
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

A PR reviewed [in parts](tuning.md#token-budget) shows the highest risk any part gave, and every part's walkthrough rows and test plan items, up to the same caps. [Specialist passes](#specialist-passes) are told to leave these out; the main pass's are used. Model text in Slack has `<`, `>` and `&` escaped, and on the forge HTML tags and code fences are neutralised, so it can't form links, mentions or markup.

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

- **When.** `specialistWhen` works like a [model route](tuning.md#model-routes)'s `when`: `minDiffLines` / `maxDiffLines` count added plus deleted lines in reviewable files (the ignore lists don't count), `paths` match a changed, not ignored, file, every condition set must hold, and `{}` matches every PR. The default is `{ "minDiffLines": 200 }`. On a follow-up that sends only the new commits, they are measured on those. Settings edits `minDiffLines` and `paths`. When the condition doesn't hold, the trace says why ("Specialist passes not run: 40 changed lines, under 200").
- **Relevant files.** A pass can have globs that make it relevant. Only `iac` has them by default: `**/*.tf`, `**/*.tfvars`, `**/*.hcl`, `**/k8s/**`, `**/kubernetes/**`, `**/helm/**`, `**/charts/**`, `**/Chart.yaml`, `**/values*.yaml`, `**/templates/**/*.yaml`, `**/kustomization.yaml`, `**/cloudformation/**`, `**/*.template.json`, `**/*.template.yaml`, `**/cdk.json`, `**/cdk*/**`, `**/Dockerfile*`, `**/*.dockerfile`, `**/docker-compose*.yml`, `**/docker-compose*.yaml`, `**/compose.yaml`, `.github/workflows/**` and `.github/actions/**`. A listed pass whose globs match no changed, not ignored, file is left out, with a trace note ("Specialist passes left out, no relevant file changed: iac"); when that leaves none, no pass runs ("Specialist passes not run: no changed file is relevant to iac"). `specialistWhen.passPaths` replaces a pass's globs (`{ "iac": ["deploy/**"] }`; `[]` makes it relevant to every PR), and `"relevantOnly": false` runs every listed pass regardless (Settings: **Only run a pass when relevant files changed**). This applies on top of `minDiffLines`, `maxDiffLines` and `paths`.
- **How.** After the main pass, each pass in `specialistPassesList` (default `security`, `concurrency`, `contracts` and `tests`; `iac`, `privacy` and `performance` run only when you add them) is a full review call with the same clone, tools, lookup rounds and context, up to 2 at a time. The system prompt is the review's own, byte for byte, so a provider that caches prefixes reuses it; the focus goes at the end of the user message, with a note to report only findings in that focus and to leave out risk, walkthrough and test plan. CLI agents run the same way, each pass as one more CLI run in the clone.
- **Merging.** Every finding is tagged with the passes that raised it (`passes` on the finding: `main`, `security`, …). Two findings are one when they are on the same file and on overlapping lines with similar wording or the same category, or within 3 lines (or both without a line) with closer wording. A group keeps the text and range of its most severe, then most sure, finding, at the highest severity and confidence in the group. When two or more passes raised it, its confidence goes up one level (`low` to `medium`, `medium` to `high`). The main pass's summary, earlier-finding status and triage are kept. Then the usual flow runs unchanged: floors, `skipCategories`, `minConfidence`, dismissals, the comment cap, the [double-check](trusting-findings.md#double-checking-serious-findings) and posting.
- **Failures.** A pass whose call fails, or whose reply isn't JSON, is left out with a trace note. It never fails the review.
- **Cost.** Each pass costs about one review, and with a clone each does its own lookups. Their tokens are added to the review's usage, cost and lookup count, and to the budget ledger. `maxCostUsd` covers the main pass and every pass together: a pass only starts while the review's spend is under the cap, and gets what is left of it. The usage line says what ran: `· 3 specialist passes`, or `· 1 specialist pass (tests failed; contracts skipped at the cost cap)`.
- **Not with parts.** A PR reviewed [in parts](tuning.md#token-budget) (`splitLargePrs`) doesn't get specialist passes; the usage line says `specialist passes skipped: reviewed in parts`.
- **Trace and runs.** The trace notes when each pass starts, then each pass's prompt, lookups and reply as one block when it ends (so passes running at once don't interleave), then how many findings each pass had, how many were merged and how many two or more passes agreed on. The run records `specialists`: `{ passes, failed?, skipped?, agreed, merged }`.
- **Measuring it.** Dry runs (Settings → Try it) and [benchmark](trusting-findings.md#benchmark) runs honour it. A benchmark run can turn it on for one run with `override: { "specialistPasses": true, "specialistWhen": {} }` and be compared against a run without. To measure an opt-in pass alone: `override: { "specialistPasses": true, "specialistPassesList": ["performance"], "specialistWhen": {} }`.
- `.locus/review.yml` can't turn it on: it only narrows a review, and this adds cost.
