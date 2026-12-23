# Codebase

Codebase is a local catalog of git remotes. Locus does not host repositories. GitHub, GitLab, Bitbucket, Gitea, Forgejo, or Azure DevOps stays the remote; agents still run on this machine.

Put forge tokens in Settings → Git, or **Sign in with GitHub / GitLab / Bitbucket** so SSO-protected orgs work. You can keep several GitHub, GitLab, and Bitbucket accounts at once. Tokens stay in `~/.locus/secrets.enc`, not in chat. A signed-in session or a pasted token is enough to clone a repo, fetch a branch or pull request, and push over HTTPS — you do not need an SSH key path. GitHub uses device flow; GitLab and Bitbucket open a browser and return to `http://127.0.0.1:<port>/api/oauth/callback`. Each Sign in row needs an OAuth client ID (GitLab and Bitbucket also need the application secret), or set `LOCUS_GITHUB_OAUTH_CLIENT_ID` / `LOCUS_GITLAB_OAUTH_CLIENT_ID` / `LOCUS_BITBUCKET_OAUTH_CLIENT_ID`.

## Link a repository

Open **Codebase** on the left icon rail.

- **Link repo** — paste a GitHub, GitLab, Bitbucket, Gitea, Forgejo, or Azure DevOps URL. If more than one token of that forge is configured, pick the account.
- **Import from Git** — lists remotes those tokens can see. Search or filter, check the ones you want, then **Link selected**. Already-linked remotes stay marked and skipped.

The empty state says this explicitly: tokens stay in Settings → Git; Locus stays the local catalog.

## All repos

With more than one repo linked, **All repos** at the top of the sidebar lists open pull requests from every repo in the order you would want them: **Needs your review**, **Ready to merge**, **Needs work** (failing checks or requested changes), then everything still waiting. Below it is every repo with its open pull request, issue, and agent counts.

Repos without a token are not read until you open them, because anonymous requests come out of a small hourly allowance.

## Unlink

Unlink from the repo header, the sidebar ⋯ menu, or Settings. Existing agents keep their checkout.

A `Locus.md` at the repository root is guiding context for Locus agents. After clone, it is loaded into the system prompt ahead of `AGENTS.md`, `CLAUDE.md`, and `.locus/rules` (same character budget). Put conventions, domain terms, and how-to-work notes there.

## Repo home

Select a linked repo. The header holds the tabs, a link to the forge, **Open in IDE**, and **Continue** (when a live coding agent exists) or **Start agent**. The ⋯ menu has **New agent**, **Open product**, **Setup environment**, **Garden**, **New job**, **Fetch**, and **Unlink**. Each repo opens on the tab you left it on.

| Tab | What you get |
| --- | --- |
| Overview | Counts, the review inbox, the README, latest commits, what Brain knows, and the remote |
| Code | Every file on any branch, without cloning. See [Code](#code) |
| Pull requests | Open, draft, or all PRs, with search and filters. See [Pull requests](#pull-requests) |
| Issues | Open, closed, or all issues (not pull requests), with search and labels. See [Issues](#issues) |
| Agents | Agents and jobs attached to this repo, including review sessions |
| Architecture | Repo, Feature, and Code sections. **Analyse** a Host or Docker checkout, **Suggest improvements**, or **Improve with agent** |
| Settings | Display name, default branch, account, Docker image, **Auto-review new pull requests**, review prompt, Unlink |

**Continue** reopens the live coding agent bound to that repo (most recently updated). **Open product** is the same reuse (start the guest if it is stopped) even when no agent exists yet — it starts a coding chat from the repo's named environment when **Save as environment…** has bound one after setup. **New agent** / **Start agent** always starts a **new** coding chat and Docker container from that row (URL, ref, image, playbook). **Setup environment** starts a Docker agent that installs dependencies, starts the app, verifies a real product action, and writes `.locus/environment.json` so later agents run `install` then `start` after clone. When that setup session looks good, **Save as environment…** (agent menu, or `locus agent save-environment`) captures a golden workspace, stores a named environment without the setup recipe, and binds it to the repo so **Open product** / later **Start agent** boot from that image. **New automation** pre-fills a job from the same row. **Garden** (repo actions menu) starts a Docker **Gardener** agent; see [Gardener](#gardener). `Ctrl/Cmd+N` on Codebase opens Link repo or the New agent form. The command palette has a Codebase group (jump to a repo, open `#123`). CLI: `locus repo agent <id> --reuse` vs `--new`; `locus repo setup <id>` for environment setup.

## Code

Pick a branch, then a file. **Go to file** filters the whole tree, and Enter opens the first match. The README opens when nothing is picked.

- Click a line number to pick a line and Shift+click another to pick the lines between. **Ask an agent about lines 10-24** opens a new agent with the file and lines filled in. **Copy link** and **Open on GitHub** point at the same lines.
- **Preview** renders Markdown, **Source** shows the text, and **History** lists the commits that touched the file.
- **Open in IDE** opens the file in the repo's IDE workspace.

Files over 256 KB and files that are not text link to the forge instead. A very large repo may list only part of its files; the count under the tree says so.

## Architecture

The Architecture tab is three sections on the linked repo: **Repo** (the whole checkout), **Feature** (a directory such as `packages/shared` or `src`), and **Code** (one source file).

**Analyse** reads a Host or Docker checkout already on this machine — an IDE folder, a host agent, or a Docker workspace. It does not call a model. The pass looks for shallow modules, pass-throughs, load/validate/save splits, two exports of the same operation, copied string lists, and imports of `internal` / `private` paths. Each code section names who imports the file. A test that imports it is the check to run; the importer list is not proof a change is safe.

**Suggest improvements** reorders that pass around behaviour-preserving moves: delete a pass-through, keep one way, derive a list, seal an internal, group a temporal split. **Improve with agent** starts a session on that checkout (or a fresh Docker clone when the checkout is not a host folder) with those findings in the prompt. The agent verifies each finding before editing. The tab is on the desktop repo home.

## Pull requests

The Pull requests tab is a split inbox: the list stays on the left and the selected PR opens on the right. Each row says what the PR is waiting for. Search by title, author, branch, or number, and filter by **Needs your review**, **Yours**, **Checks failing**, or **Ready to merge**. Your name comes from the account in Settings → Git. Lists and opened PR details are cached for two minutes (on disk under `~/.locus/repos/` and in the UI) so switching sections or reloading does not hit the forge again. The open PR refreshes itself while checks run.

- **Overview** — a merge box, the description, an agent summary from the latest review session, the changed files, a **Change stack** list of independent cohorts, and architecture-aware traces (tests, APIs, UI, jobs, permissions) with operator notes that supplement the next AI review.
- **Stack** — a layer-by-layer walkthrough of the diff. Cohorts group unrelated work; layers follow load-path reading order (contracts before consumers, then tests) and show only the hunk ranges that belong to that layer. Opening Stack fills range summaries from a host completion when a provider is configured; GET stays heuristic so the tab never waits on a model. Layers that are a new call flow, lifecycle, or data model can show a Mermaid diagram. `J` / `K` move layers, `Z` focuses the diff. The snapshot dropdown keeps prior head SHAs (read-only). Comment posts to the forge on the current head. Files stays the full explorer. **Update** rebuilds when the head moves. Agent chat turn diffs reuse the same walkthrough.
- **Files** — a filterable tree of changed files plus numbered diffs, unified or split. Review threads sit under the hunk they are about, and you can reply there. Click a line to comment on it: **Add to review** keeps the comment until you send the review, **Comment now** posts it straight away. Mark files **Viewed** to track what is left.
- **Conversation** — comments, threads, and reviews in order, with a comment box and **Submit review** (Comment / Approve / Request changes). An approval needs no text. The review goes out with every line comment waiting in it. An unsent review is kept, even after a restart, until you send it.
- **Checks** — every check, failed ones first with the part of the log that says why, and **Fix with agent**.
- **Review with agent** — always starts a **new** Docker review session (own chat + container) at the PR head. It does not reuse the repo coding agent or a live preview session. The guest fetches that branch (or the forge PR/MR ref) from the remote into `/workspace`; you do not need a local checkout. The prompt includes the load path brief, the change stack walkthrough, existing PR comments, and any operator notes, and tells the agent not to clone again. The agent can read the tree and call host-side PR tools (`git_pr_get` includes clipped unified diffs plus optional `include`/`paths`, plus `git_pr_loadpath`, `git_pr_comment`, `git_pr_review`, `git_pr_checks`, and `git_pr_comments`, which returns every comment in full where `git_pr_get` clips each to its first line). Coding and review sessions also get `git_issue_list` / `git_issue_get` / `git_issue_comment` for GitHub, GitLab, and Bitbucket issues (not PRs). On Cursor CLI those same tools are on the session-scoped locus MCP server, not a third-party forge MCP. Coding sessions there get the PR tools too, so a CLI agent can read and answer review feedback (`git_pr_comments`, `git_pr_comment`); only review sessions get `git_pr_review`. Push stays off unless you start a normal agent on the branch. Clicking **Review with agent** again starts another isolated reviewer; open an existing review from the repo Agents tab to continue that thread.
- **Fix with agent** — resumes the coding agent bound to that PR, or starts one on the head branch, with the reviewer JSON verdict and load path. When CI is red, the prompt leads with the failing check names, condensed job logs, and the head SHA, and asks the agent to reproduce the failure in the guest before fixing it. Stay on the PR branch. CLI: `locus repo fix-session <id> <number>`.
- **Merge** — the merge box on Overview shows reviews, checks, conflicts, and load-path risk. Pick **Merge commit**, **Squash**, or **Rebase** (where the forge has it), confirm, and it merges on the forge. Disabled for drafts and PRs with conflicts. **Ready for review**, **Convert to draft**, **Close**, and **Reopen** are here and in the ⋯ menu. Protected default branches (`main` / `master`) stay gated. When the latest review verdict is at or above `review.requireApprovalAtRisk` (default `high`: a FAIL or `risk: high`), Merge shows the reviewer's reasons and needs **Approve and merge**. The verdict and its risk show next to **Agent summary**.

GitHub is the full thread model. GitLab notes and Bitbucket comments use the same page with fewer thread features. GitLab and Bitbucket take line comments one at a time, so if the review itself is refused after some were posted, the error says how many went out and only the rest stay in your draft.

PR links in the artifact drawer open this page when the repo is linked; otherwise they open the forge.

A coding chat can `subscribe` to a GitHub, GitLab, or Bitbucket pull request, or to that PR's **CI checks**. Locus polls `git_pr_get` and wakes that same thread; `kind: checks` also starts **Fix with agent** when a new check fails. This is not an automation run.

## Gardener

A codebase gardener. It notices weeds — dead code, a second way to do something the repo already does one way, swallowed errors, drift from `Locus.md` / `AGENTS.md` / `.locus/rules.md`, stale comments, missing tests — and turns every weed it pulls into a rule so it can't grow back.

- **Garden** (repo actions menu) — a Docker agent on the default ref. **Garden on Host** runs the same agent on this machine (see [Host](#gardener-on-host)). It runs the existing tests and linters first, pulls at most five well-evidenced weeds with behaviour-preserving changes, adds a rule for each, and opens one pull request from `locus/garden-<date>` listing every weed and its rule.
- **Garden with agent** (PR actions menu, open PRs) — a Docker agent at the PR head. **Garden on Host** is the same on this machine. Only lines the PR adds or changes count. It comments on each weed's hunk with the fix and the rule, does **not** push to the PR branch, commits only the new rules on `locus/garden-pr-<n>-<date>` from the base, opens a small rules PR that links the original, and ends with a COMMENT review.

A rule is enforceable when it can be: a lint rule or config entry, a test, a type, or a CI check, run once against the weed to prove it catches it. Otherwise it is one line under `## Garden` in `.locus/rules.md` with the reason and the file it came from. Rules files share a 4,000 character budget in the agent prompt, so the gardener merges near-duplicates instead of adding them, and never weakens or deletes an existing test or rule. Push and PR wait for Approve like any other agent.

### Gardener on Host

A Host gardener's shell commands run on this machine as you, so it never edits a checkout in place:

1. With a folder (`hostDir`), it works in a new git worktree of that folder on its own branch. The folder's own branch and files are untouched.
2. Without one, it branches a worktree from the repo's existing Host checkout (an IDE folder or Host agent, the same one **Analyse** reads).
3. With neither, it works in a fresh clone in a Locus-managed folder (at the PR head for a PR).

Host gardeners get the gardener's tools minus Docker-only ones such as `start_process`. **Garden on Host** is hidden, and the API refuses Host, when managed policy keeps agents off Host. When Docker is down, **Garden** offers **Start on Host instead**.

API: `POST /api/repos/:id/garden` with an optional `{ "number": 12, "focus": "error handling", "runtime": "host", "hostDir": "/path/to/checkout" }`. `runtime` is `docker` (default) or `host`; `hostDir` needs `host`.

CLI:

```bash
locus repo garden <id>                          # whole repo, Docker
locus repo garden <id> --host --focus "error handling"
locus repo garden <id> --pr 12 --host-dir ~/src/app   # Host worktree of that folder
```

`--host-dir` implies `--host`. `--runtime docker|host` is the long form.

The **Gardener** recipe is the same playbook for an agent you start yourself.

## CI checks

GitHub checks include Actions / app check runs as well as commit statuses. GitLab checks are the merge request's pipelines and their jobs. Bitbucket and Azure DevOps list check names and status only.

- **`git_ci_logs`** — a read-only agent tool (`pr?`, `check?`, `maxChars?`) that lists the failing checks on the PR head and a condensed log per check: ANSI codes and timestamps stripped, error regions (test failures, compiler errors, `Error:`, `FAILED`, exit codes) kept with a few lines of context, plus the head and tail, inside a character budget. Failing test ids (vitest, jest, pytest, go test, cargo test) are listed above the log. GitHub Actions jobs read the job log; other GitHub check runs fall back to their output text and annotations; GitLab reads the job trace. It is allowed in review, `/plan`, and explore sub-agents.
- **CI fix loop** — when a checks subscription sees a new failure, Locus starts one fix for that head SHA and failing set. The same head and set never start a second fix. After `review.ciFixMaxAttempts` (default 2) consecutive fixes on the same check, it stops and sets Needs you with a summary. A check that passes resets its count. See [ci-fix-loop.md](ci-fix-loop.md).
- **Risk-gated merge** — `review.requireApprovalAtRisk` in `config.json` is `high` (default), `low` (every reviewed merge), or `never`. At or above it, Merge, **Pick this one** / **Merge this attempt into the original chat**, and `git_pr_merge` need an explicit human approval. Autonomous mode, Always allow, and automations do not skip it: the tool waits in Needs you, and `locus repo merge` / `locus agent workers merge` queue a Needs-you approval unless you pass `--approve-risk`.

## Issues

The Issues tab is the same split inbox as Pull requests, with search and a label filter. The selected issue shows its description, comments, and a comment box. GitHub hides pull requests from this list (those stay on Pull requests). GitLab issues and Bitbucket issue-tracker rows use the same page. Azure DevOps work items are not listed. Lists and opened issue details share the two-minute cache.

- **New issue** files one on the forge with a title, a Markdown description, and labels the repo already uses.
- **Fix with agent** starts a coding agent on a new branch with the issue and its comments. It opens a pull request that links the issue. CLI: `locus repo fix-issue <id> <number>`.
- **Close** and **Reopen** are in the ⋯ menu.

Agents call `git_issue_list`, `git_issue_get`, and `git_issue_comment` on the host (Approve / Deny for comment). This is a Forge extension, not a Settings → Integrations product.

## Security

- Keep the control plane on loopback. Forge HTTP runs on the host with vaulted tokens. Do not paste `GIT_TOKEN` into chat.
- Agent-posted reviews and comments wait for Approve / Deny in chat. PR and issue bodies and comments are wrapped as untrusted data for the model.
- Restricted guest jail already allowlists forge hosts. Codebase polling uses the host, so jail policy is unchanged.

See [SECURITY.md](../SECURITY.md).
