# Troubleshooting

## Control plane is not running

The desktop, CLI, and phone shell all talk to `http://127.0.0.1:7420`.

```bash
npm run locus -- status
```

If that fails with “Cannot reach Locus”:

```bash
npm run locus -- serve
# or
npm run dev:server
```

Point the CLI at a non-default bind with `--api` or `LOCUS_URL` (not `--url` — that flag is for repo/worker URLs).

## A run failed and it might be Locus

Select **Fix in Locus** beside the failed agent's error, or type `/fix-locus` (optionally followed by what you saw or expected) in its composer. Locus starts a new Host agent, **Fix Locus: …**, on its own git worktree of the Locus source with the failure's error, failed tool calls, last messages, and trace. It decides first whether the cause is a Locus bug. If it is, it adds a failing test, fixes it, and runs the tests; review and merge the branch like any worktree agent, or open a PR. If it is not (a missing key, Docker not running, a provider outage, your repository), it stops and tells you what to change.

Source used, in order: `LOCUS_SOURCE_DIR`, the checkout Locus runs from (`npm run dev`), else a clone of the GitHub repository in `~/.locus/locus-source` that is fetched to the default branch each time. The installed app clones as the GitHub account in **Settings → Git**, so connect one that can read the Locus repository first if it is private; without one, Fix in Locus says so. The worktree installs dependencies with `npm ci`, which needs Node.js 22+ and npm on this machine. Without them the fixer still makes the fix but cannot run the tests, and says so. "Docker is not running" errors do not offer the button; they already have their own callout.

## Chat replies with “I heard: …”

No usable provider key is configured. Local servers (Ollama, loopback OpenCode) do not need a key but must be **enabled** in Settings → Providers. See [quickstart-ollama.md](quickstart-ollama.md).

## Brain / knowledge graph fails with `no such module: fts5`

Brain uses Node’s `node:sqlite` FTS5 module. Use **Node.js 22.22 or newer** (CI uses 22). Check `node -v`.

## Git tests hang or time out locally

Those tests isolate git from your global config (`commit.gpgsign`, aliases). If a test still times out, run it with `GIT_CONFIG_GLOBAL=/dev/null`.

## Guest did not become ready

Docker agents start with the turn. VM agents now auto-start too; if QEMU/media is missing, the chat note includes the underlying error. Start from the toolbar and send again, or switch the agent to Host.

## Queue is full

The composer queue holds 32 prompts (configurable in Settings → Advanced). Send, stop, or remove queued items.

## Image tag `locus/agent:0.1`

The runtime tag stays `locus/agent:0.1` so existing guests keep working. `npm run images` also tags `locus/agent:0.35.0`. Rebuild after Dockerfile changes.

## Worker VNC is blank

Worker QEMU VNC listens on the worker loopback only. The laptop pane uses WSS `/v1/guests/:id/display`. If the pane fails, Test connection the worker (TLS pin), confirm the guest has a display, and check that the control plane can reach the worker over HTTPS. Phone VNC is view-only.

## Slack Approve does nothing for git_push

That is intentional. Slack buttons may approve `slack_post` / `slack_upload` only. Open Locus for forge writes.

## Shell `git pull` says "could not read Username"

The agent's shell never gets the forge token. Agents use `git_fetch` with `ref=<branch>` to pull: it fetches with the saved token and fast-forwards the local branch, or reports `LOCUS_DIVERGED` if the local branch has its own commits. `git_fetch` and `git_push` call the HTTPS URL directly for that one command. They never rewrite `origin`, so an SSH origin you set stays as it is. They only use `--depth` in a checkout that is already shallow.

In a host folder that already holds a clone but has no attached repo, Locus picks the forge account from that clone's `origin`. Only a token for the same forge is sent. If push or PR still fails with an auth error, check Settings → Git:

- **Bitbucket repository/workspace access tokens and OAuth** use git username `x-token-auth` and Bearer auth on the API.
- **Atlassian API tokens** (`ATATT…`) use git username `x-bitbucket-api-token-auth`. The API needs the account's **email** in the username field.
- **App passwords** (`ATBB…`) use your Bitbucket username for both git and the API.

Token-isolated git commands keep your proxy, CA, `safe.directory`, SSH command and LFS settings. They drop credential helpers, `url.*.insteadOf`, and `http.extraHeader`.

## Windows opens a stack of terminal windows on each prompt

On Windows 11 the default terminal is Windows Terminal. Any host child process spawned without `CREATE_NO_WINDOW` (Node's `windowsHide: true`) becomes a real console window — `docker.exe`, `git.exe`, `ssh.exe`, `rg.exe`, MCP stdio servers, repo hooks. They cascade, steal focus, and with acrylic/Mica they can look like extra copies of the Locus window.

Locus hides those consoles. If windows still appear while a **Cursor CLI / Claude Code / Codex CLI / Kiro CLI** turn is running, they come from that CLI's own Shell/grep children, which Locus cannot mark hidden. Update that CLI, or use a native provider for that chat.

Host Chrome and QEMU display windows are headed on purpose.
