<img src="apps/desktop/public/logo.svg" width="72" height="72" alt="Locus">

# Locus

**Local coding agents on your machine.**

Give the same task to several agents, compare their diffs and test results, and merge the attempt you want to keep. Locus is a desktop app for Linux, macOS, and Windows. Agents can work in a local folder, a Docker container, or a QEMU virtual machine. Use a model API, a local model server such as Ollama, or a CLI agent you already have installed.

<p align="center">
  <img src="docs/screenshots/swarm_race.gif" width="640" alt="Three agents working on the sample task in the Home view">
</p>

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/race_compare.png" alt="Three parallel attempts in Compare"><br>Compare three attempts side by side.</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/sample_receipt.png" alt="The sample receipt before and after the fix"><br>Watch the sample receipt total change after the merge.</td>
</tr>
</table>

[Watch the full swarm demo](docs/screenshots/live-swarm-demo.mp4).

## Install

Download the installer for your OS from [GitHub Releases](https://github.com/Modsofthenation/Locus/releases). The latest tagged version is **v0.50.0**. This README also covers changes on `main` that are listed under [Unreleased](CHANGELOG.md#unreleased).

- **Linux** offers AppImage, deb, and rpm. Check the download with `sha256sum -c SHA256SUMS-linux --ignore-missing` from the directory containing the installer and checksum file.
- **macOS** uses a dmg. For an unsigned build, right-click the app and choose **Open** on first launch. Compare its hash against `SHA256SUMS-macos`.
- **Windows** uses an NSIS installer. Unsigned builds can trigger SmartScreen. Compare the output of `Get-FileHash` with the entry in `SHA256SUMS-windows`.

The releases page keeps the three most recent published releases. Docker, QEMU, firmware, and guest OS images are installed or downloaded separately when you need them.

## Getting started

1. In **Set up Locus**, pick a model provider and save its key if it needs one. A local model server or signed-in CLI agent can use its existing setup. The [Ollama guide](docs/quickstart-ollama.md) walks through the local option.
2. Select **Race three agents** to fix a café receipt that leaves its last item out of the total. Each agent gets its own Git worktree. The receipt opens in **Files → Browser**, and the sample runs on Host with just Git and Node. If you only have one provider, Locus tries its other models and can repeat a model to fill the race. The Agents empty state also offers **Run one agent instead**.
3. The race opens on attempt #1, and **Home** shows all attempts in the live swarm. In the sample, attempts read files and run tests without asking. **⋯ → Record 15s clip** saves a WebM of the swarm to your downloads; select **Stop** to end early.
4. **Compare** opens after the last sample attempt stops. Look through the diffs and test results, then select **Pick this one** to merge the fix. Locus asks whether to discard the other attempts. If no attempt fixes it, Compare shows **No attempt fixed it** with **Try** another model or **Race again**.

Before your first run, you can find the sample under **Start your first swarm** on Home. The command palette also offers the sample and **Finish setup**. After a sample pick, Compare shows how long it took from first launch to the merged fix. Locus tracks that locally against a three-minute target. [First-run timing](docs/product-focus.md#targets-measured-not-felt).

## How it works

The desktop and CLI talk to the same local [control plane](docs/architecture.md). It starts workspaces, streams agent output, and handles approvals. Session data and the encrypted credential vault live in `~/.locus` by default. Model requests go to the provider you select.

| Runtime | Where the agent works |
| --- | --- |
| **Host** | A folder on the machine, with shell commands running as your user. Choose an existing checkout or let Locus make a workspace. |
| **Docker** | A Linux container. The default `locus/agent` image includes Git, Node, Chromium, and code-server. [Image setup](images/agent/README.md) |
| **Virtual machine** | A QEMU guest with its own desktop. Use Ubuntu, Debian, Omarchy, or Windows for work such as installer testing. [Host requirements](#host-requirements) |

The runtime is set when you create the agent. **New agent → Where** chooses the machine. To add a LAN worker, run `npm run dev:worker` on it and paste the printed `locus-worker:add` line into **Settings → Workers**. Workers are registered individually and can run Host, Docker, or QEMU, depending on their setup. **Where → Set up cloud** connects an E2B project. For AWS workers, deploy the [Fargate stack](images/worker/README.md#deploy-the-fargate-stack) and import its output in **Settings → Workers**. Azure and GCP VM workers are also supported. [Worker setup and cloud options](docs/agent-backends.md).

## Tour

**Lite UI** starts with Home, Agents, Codebase, and Reviews. **Full UI** adds **More**, where you can find and pin other sections. Drag a pin to reorder it, or use **Move up** and **Move down**. Press `Alt+1` through `Alt+9` to open Home or a pinned section. Locus remembers the layout on this device.

### Home

![Home with three agents racing in the live swarm](docs/screenshots/home.png)

Home collects approvals, questions, and failing jobs, and keeps the **Live swarm** in view. Each running agent flies as a flock around the hive, with a roster of runs beside it. **Full screen** gives the hive the whole screen.

A strip above the swarm shows spend in flight, tool calls per minute, the mix of work, time spent waiting on you, and today's finished runs. Each roster row shows the run's spend, context use, tool calls, and edited files, and a waiting run has **Approve** and **Deny** in its row. Select a flock or **ⓘ** to pin a run's detail card, where you can steer or stop it. **Alerts** sets spend and stall limits, and **Wall display** cycles through live runs full screen. A timeline under the swarm shows the last hour.

Use **Race** to compare attempts, **Network** and **Workspace** to inspect relationships, **Timeline** to replay events, or **Team** to queue dependent tasks. [Live swarm guide](docs/live-swarm.md).

On desktop, the tray menu has **Start quick chat**, and `Ctrl+Alt+Space` (`⌘⌥Space` on macOS) opens it from anywhere. A quick chat is a Host agent in its own private folder, with no repo or worktree.

### Setup

The wizard defaults to Developer mode. **Scan to pair a phone** is optional and shows the pairing QR code in the wizard. The phone remote starts listening on your LAN over HTTPS after Locus restarts. Docker and QEMU setup are under **Optional runtime setup**. [Phone setup](docs/phone.md).

### Agents

In a coding session, ask “Can you link this repo https://github.com/owner/repo to this session?” The agent uses `git_clone` to attach it. The first repo becomes primary. Additional repos get separate folders and leave the primary in place. Look for **Repo bound** in chat to confirm. This does not add a repo to Settings → Repos.

Start with a prompt, a model, and optionally a repository or attachments. **More options** has the runtime and workspace folder in Lite UI. Named environments, images, network settings, and spending limits are under **Advanced**. Linked repositories can be cloned side by side under `/workspace/<name>`. A strip above the chat lists the repos bound to the agent. Recipes include PR reviewer, Repo fixer, Gardener, Installer QA, and Web QA. An agent can also start another kind of agent, such as a design, review, or coding agent, as a linked chat with its own brief.

On Host, **Work in a new git worktree** gives an agent its own branch under `~/.locus/worktrees`. **Run in parallel** starts two to eight Host attempts on the same task, one worktree per attempt. Mix API models and CLI agents in the same run. Docker can run up to four attempts in separate containers.

**Compare & pick** shows each attempt’s model, status, changed files, diff, test result, and cost. Use **Verify all attempts** to run the checkout’s verification plan in each local Host worktree (sample races verify on their own). **Pick this one** merges into the base checkout and offers to discard the other branches and worktrees. Each card also has **Diff** and **Open**, with **Open PR** and **Discard** under ⋯. Attempts that changed nothing can't be picked, and when none has a passing change Compare offers another model or a new race. [Verification and recovery](docs/operator-tools.md).

Compare shows each attempt's elapsed time and ranks the attempts once they've all stopped. It uses evidence from tests, lint, typechecking, and the scope of the change. A configured API model can break ties and explain the order. Compare shows a model’s win record once it has raced on that checkout, and **Run in parallel → Race these** brings back previous winners. After a pick, **Open pull request** asks the parent agent to publish the merged result with the comparison table in the PR description. Normal push and PR approvals still apply.

Locus writes each pick to `worker-picks.json` in its data directory. First-run milestones are stored beside it in `first-run.json` and available at `GET /api/first-run`.

New worktrees copy ignored `.env*`, `.envrc`, and `.npmrc` files. To copy other local files or run a setup command in each worktree, add a `.locus/worktree.json` such as `{"copy": ["config/local.json"], "setup": "npm ci"}`. [Worktree options](docs/agent-backends.md#git-worktrees-host).

![Compare parallel attempts](docs/screenshots/workers_compare.png)

The **Files** pane includes an editor, browser preview for HTML and running web apps, and previews for Markdown, SVG, and PDF. An agent can also write a standalone HTML report to **Canvas**. **Open terminal** runs an interactive CLI or shell in a PTY inside a Host or local Docker workspace. Terminals keep running through a UI reload. The turn summary shows changes, tests, usage, and time, with shortcuts to review the diff, open a PR, or undo the turn.

### Jobs

**Jobs** runs prompts on an interval, a daily or weekly schedule, cron, an adaptive schedule, or a Git push, pull request, or webhook. Pick a named environment to reuse a workspace. For overlapping runs, choose **Skip if busy**, **Run latest when free**, or **Queue one**. Jobs also support time zones, blackout dates, a lifetime spending limit, and optional memory across runs. [Job triggers and webhooks](docs/webhook-automations.md).

### Projects

A project gives a coordinator and its members shared context and a view of who is working, waiting for review, or ready to merge. Members can be coding, review, or design sessions. **Keep running** leaves the control plane running when you quit the desktop, so subscriptions and project follow-ups can continue. A new failure or comment on a member PR can wake a fix agent. Merging stays behind approval.

### Codebase

**All repos** shows the pull requests that need you across every linked repository. In a repo, read any file on any branch without cloning it, review pull requests with comments on lines, see why a check failed, merge, and file or fix issues. A PR’s **Stack** opens on failing checks, comments, and conflicts before walking through the changes. **Review with agent** opens a review chat, and **Fix with agent** can address findings or failed checks on the PR branch. **Architecture** inspects a Host or Docker checkout and suggests improvements you can hand to an agent. **Garden** starts Gardener, which fixes up to five recurring problems in one PR and adds a rule for each, such as a lint setting, a test, or a line in `.locus/rules.md`, so they don't come back. On a PR, **Garden with agent** comments on the problems and opens a separate rules PR. [Codebase guide](docs/codebase.md).

![Codebase](docs/screenshots/codebase_empty.png)

### Brain

Brain is what every agent knows about your repos: their packages and API routes, plus rules and decisions you save. **Knowledge** lists it all by repo and shows the exact text agents get. **Review** holds what Brain learned from sessions, and from the attempt you pick in Compare, until you keep it. It also shows memories that disagree and ones whose files changed. **Map** shows how packages depend on each other. Agents can search Brain, save to it, or draft Jira and Linear comments for approval. `locus brain setup` adds personal editor hooks for Cursor, Claude Code, and Codex that send a redacted transcript tail to the local control plane. Slack and Jira ingestion are opt-in.

### Slack

Connect an account under **Settings → Integrations** to read Slack, open threads, and send messages. Filter conversations, browse activity by day, and search messages. **Ask Locus** starts an agent with the thread attached. **Catch me up** summarises a channel, and **Listen** subscribes an agent to a channel or thread. Drafts from `slack_post` can be edited in the thread before sending. [Slack guide](docs/slack.md).

In **Reviews → Reviewers**, point a PR reviewer at a channel. It can review GitHub, GitLab, or Bitbucket links and post findings to the Slack thread and the PR. It reads the repo’s review instructions, checks callers and tests, and can use CI logs, dependency advisories, and secret scanning. With the relevant options enabled, it can also check Sentry and incident.io, find affected callers in other linked repos, or re-check fixes until they pass. **Reviews → Activity** shows active reviews, watched threads, and traces. [Reviewer reference](docs/slack-pr-reviewer.md).

New reviewers start with the **low-noise** preset. Use **Preview on recent PRs** to see what the reviewer would have flagged on merged work before enabling posting. In Slack, `@Locus help` lists the commands available to your team, including re-review and finding actions. Authorised users can tune severity, pause, skip paths, undo a change, or toggle the weekly impact report with `@Locus impact on` and `@Locus impact off`. New reviewers start with the report enabled. It summarises review volume, findings fixed before merge, feedback, and spend. Teams can run the reviewer headless on a server with the Docker deployment in `deploy/`. Use `locus reviewers export` and `locus reviewers import` to move a reviewer from the desktop to the server. Released reviewers can also check a PR's preview deployment, hold a merge gate status, review stacked PRs as single layers, flag clashes with other open PRs, read feature-flag rollout, and watch what happens after merge.

The reviewer also works on Azure DevOps pull requests, and can opt in to coverage of changed lines, Datadog and PagerDuty context, docs drift, licence checks for new packages, explanations of failed CI, an accessibility scan, and iac, privacy, and performance passes. `locus review` runs a reviewer on the current branch before its PR exists and posts nothing. A signed forge webhook at `/api/hooks/slack-reviewers` wakes reviewers when a PR is opened, pushed to or commented on. `/review` in Slack and the bot's App Home request a review from anywhere. With `codeScanning` on, open findings upload to GitHub code scanning as SARIF. Reviews can adapt to risk, keep a live Slack summary, post a partial review when one part of a large PR fails, and pick up a failed run from saved replies. A forge that refuses a post shows its answer in the thread. Reviews can use a persona, split a long review across several PR comments, keep finished parts on retry, and open each review as a chat under **Reviews → Chats**. [Reviewer quick start](docs/slack-reviewer-quickstart.md) · [Hosting guide](docs/slack-reviewer-hosting.md).

### Command palette

Use `Ctrl/Cmd+K` to open the command palette. Type `?` there for shortcuts. In the files editor, `Ctrl/Cmd+Shift+K` opens inline AI.

### Settings

- **Models** has Providers, MCP, Skills, and Benchmark. The model picker shows plan usage for supported CLI agents. Benchmark runs the same small coding tasks across the models you select and compares pass rate, cost, and time. [Benchmarks](docs/benchmarks.md)
- **Workspace** has Machines, Workers, Environments, Git, Integrations, and Reviewers. Save an environment to reuse its runtime and setup when starting an agent or Job.
- **System** has Appearance, Notifications, Labs, Phone, Chrome, Advanced, and About. **About** checks GitHub Releases and verifies installer downloads. **Advanced → Back up and restore** exports a passphrase-encrypted `.locusbak` and restores it on the next start. The CLI also has `locus backup` and `locus restore`. [CLI guide](docs/cli.md)

Version 0.33.0 adds 16 remixable themes to **Settings → Appearance → Crafted**, bringing the Crafted collection to 32 and the built-in total to 254. Snow, Christmas, New Year and occasion themes, with drawn backdrops that show in the app, ship in this version. Build a theme from a seed colour or a prompt in **Generated**, check it for contrast and colour-blind readability, or share it as a theme pack. Appearance also lets you set workspace accents and day and night themes. [Themes guide](docs/themes.md).

### Labs

**Settings → Labs → Show Labs areas in More** brings Design, Games, Assets, Android, IDE, Board, Grafana, and Docker into **More** and adds **Swarm** to **Appearance → Product mode**. New installs start with the switch off. Locus enables it automatically for existing installs that already use Labs unless they’ve saved a preference. Pinned sections and existing chats still work with the switch off. Docker agents and phone pairing are available either way. Design canvases keep history, inspect, checks and tokens, a **None** palette option, and **Open design studio** from Canvas actions. Board has a new canvas with docks, tables and exports. Grafana draws real charts and searches Loki. The IDE is a CodeMirror editor with agent review. Games, Assets and Blender get play, fix, 3D studio and script approval. [Labs guide](docs/labs.md).

## While you work

Queue a follow-up while an agent runs, use **Send now** to interrupt, or use **Steer** to give the next model round a new instruction. Type `/` in chat for commands such as `/plan`, `/roles`, and `/clear`. Chat groups routine tool calls, and leaves edits, questions, and approvals visible on their own. If an agent tries to finish after its last test, lint, or typecheck failed, the agent loop can send it back to fix the failure or establish that it was already present. [Agent harness](docs/harness.md).

Press Esc twice to stop a turn and Alt+Enter to queue instead of steering. Approval cards take **A** to approve, **D** to deny, and **N** to deny with a note the agent receives. **Edit** puts your last message back in the composer and rewinds only when you send it. The last reply has **Regenerate**. A failed turn shows what went wrong with **Retry**, **Switch model**, and a link to the relevant settings. When an agent needs an integration that isn't connected, it asks in the chat with a **Connect** card. Several read-only helper agents can run at the same time. Kiro CLI delegations appear as cards you can open for assignment, context files, linked commands and reported output, including after a reload. The inspector groups outline, changes, context and agents; returning to an unread chat shows catch-up. The context meter uses the window the provider reports. New chats start in Conversation mode. Plans sit in a collapsible card that ticks off as Cursor works. **Dismiss all** on Needs you hides current items on this device; **Restore dismissed** brings them back. Runs that need you can also be dismissed from the live swarm roster. [Chat walkthrough](docs/screenshots/chat/README.md).

Use **Review changes** or Change Stack to walk through edits. **Replay** opens the screenshot timeline, and **Compare models** replays a prompt against a second model from a fork. The artifacts drawer holds screenshots, recordings, patches, and PR links. For web work you can capture a baseline and compare later previews at desktop and phone sizes. [Operator tools](docs/operator-tools.md).

Agents can subscribe to Slack threads, pull requests, issue trackers, Grafana alerts, or timers. You can also run Agent Loop Builder workflows inside a chat or from `locus workflow`. Review subscriptions in **Agent settings**. [CLI workflows](docs/cli.md#workflows).

**Settings → MCP** supports stdio and HTTP/SSE servers, per-server tool allowlists, and deferred schemas. Host stdio runs on your machine. Guest stdio runs inside Docker. Agents can propose MCP servers and skills from chat for approval. Connected accounts also expose tools for Slack, Grafana, Jira, Confluence, Linear, Miro, Figma, incident.io, AWS IAM, Portainer, Kubernetes, Sentry, Gmail, Google Calendar, Google Drive, and [HTTP plugins](docs/integration-plugins.md). Tokens stay in the vault. [Integration guides](docs/README.md#operator-guides).

## Security model

- The API binds to loopback by default. The desktop and CLI authenticate with a local operator token. The optional phone remote uses LAN pairing over HTTPS. Tailscale Funnel exposes only the webhook routes under `/api/hooks`, and play links under `/play` if you open them.
- The vault stores credentials in encrypted `secrets.enc`, with OS keychain wrapping where available. Guest file tools block access to common credential files.
- Pushes, PRs, integration writes, package installs, and MCP tool calls follow the configured approval rules. Protected branches retain mandatory approvals. **Supervised** asks for approval on every mutating command.
- Docker and QEMU support restricted, open, and disabled networking. Host shell commands run with your user’s permissions. Managed policy can enforce sandboxing and restrict providers or tools.
- CLI agents in Docker and on workers use a session-scoped MCP gateway and filesystem sandbox. [CLI agent sandbox](docs/cli-agent-sandbox.md)

[Security model and vulnerability reporting](SECURITY.md) · [Managed policy](docs/managed-policy.md).

## Quick start

To run from source, install [Node.js](https://nodejs.org/) 22.22 or later and npm 10 or later.

```bash
git clone https://github.com/Modsofthenation/Locus.git
cd Locus
npm install
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The dev UI proxies to the control plane on port 7420. Use `npm run dev:app` for Electron or `npm run dist` to build an installer for your OS.

To start the control plane without the desktop, run `npm run locus -- serve` in a separate terminal. Then use the CLI from the checkout.

```bash
npm run locus -- agent list
npm run locus -- agent new "Fix the failing tests" --runtime host
npm run locus -- help
```

Set `LOCUS_HOME` to store app data somewhere other than `~/.locus`. **Settings → Advanced → Reset all data** deletes that data directory after confirmation. [CLI commands](docs/cli.md) · [Troubleshooting](docs/troubleshooting.md).

## Docker runtime

Locus builds `locus/agent` from [images/agent/Dockerfile](images/agent/Dockerfile) on first use. Run `npm run images` to build it ahead of time. Locus also recognises Podman or nerdctl through `LOCUS_CONTAINER_ENGINE`. The working directory is `/workspace`. Bind a development server to `0.0.0.0` inside the container so the Files pane can proxy it. Use `.locus/environment.json` to store install and start commands, packages, ports, and environment variables. [Docker image and workspace setup](images/agent/README.md).

## VM and host tools

A **VM** agent can use the guest desktop, take screenshots, and run keyboard, mouse, shell, file, and Git tools. Take over the desktop when you need to interact with it yourself, then hand it back. A golden image saves a guest disk for later sessions.

A **Host** agent uses an isolated Chromium profile by default. **Use my Chrome** allows it to interact with the tabs in your own Chrome session after you pair the extension under Settings → Chrome. [Chrome extension](docs/chrome-extension.md) · [Computer use](docs/computer-use.md).

## Git

Locus can clone from GitHub, GitLab, Bitbucket, Gitea, Forgejo, Azure DevOps, or a generic Git remote. **Settings → Git** supports browser sign-in for GitHub, GitLab, and Bitbucket, and token entry. Linked repos are available in the new-agent form. Agents can work with branches, commits, issues, and PRs, with approval for publishes and protected-branch operations. [Git and Codebase](docs/codebase.md).

## Host requirements

Host agents only need the app and the tools for the task. Install a container engine for Docker agents or QEMU and `qemu-img` for virtual machines. Setup and **Settings → Advanced** can offer **Install QEMU** on supported hosts.

| OS | QEMU accelerator |
| --- | --- |
| Linux | KVM, with TCG fallback |
| macOS | HVF, with TCG fallback |
| Windows | WHPX, with TCG fallback |

Configure install media under **Settings → Machines**. Locus can fetch Ubuntu or Debian cloud images and the Omarchy ISO there. Windows guests use your Windows ISO. Windows 11 also needs UEFI firmware and TPM support. [VM templates and provisioning](docs/architecture.md#control-plane-appsserversrc).

## Providers

**Settings → Providers** lists API providers including OpenCode Zen, OpenAI, Anthropic, OpenRouter, and Bedrock. You can point Locus at an OpenAI-compatible server such as Ollama or LM Studio, or use Cursor CLI, Claude Code, Codex CLI, Kiro CLI, or a custom CLI agent. Install and sign in to the CLI on the machine where the agent will run, including inside the guest for VM sessions. Cursor Cloud uses the linked GitHub repository and runs on Cursor’s infrastructure. [Provider and runtime options](docs/agent-backends.md) · [Local models](docs/quickstart-ollama.md).

## Automations

Use [Jobs](#jobs) to configure recurring runs. Git push, pull request, and generic webhook jobs accept requests at `/api/hooks/automations/:id`. Use **Preview trigger** to check a sample payload and see which workspace, model, and tools it would use. Codebase also lets you turn on **Auto-review new pull requests** for individual repositories. [Webhook setup and authentication](docs/webhook-automations.md).

## Guest network

Select the guest network in **New agent** or change it in agent settings for the next start. **Restricted** uses an allowlist for forge and provider hosts. **Open** gives the guest normal network access. **None** disables guest networking. Organisation policy can lock the choice. [Network isolation](SECURITY.md).

## Architecture

The Electron app and CLI share a Hono API and WebSocket server. The server coordinates session state, approvals, providers, and the Host, Docker, and QEMU runtimes. `SessionService` owns the session lifecycle, with the turn loop, tool execution, provisioning, and other method bodies split into modules under [apps/server/src/session](apps/server/src/session). [Source map](docs/architecture.md) · [Domain terms](CONTEXT.md).

## Docs

The [docs index](docs/README.md) lists the operator guides, and the [screenshot gallery](docs/screenshots/) shows more of the desktop. Use the [changelog](CHANGELOG.md) for release history and the full list of unreleased changes.

| If you’re working on | Start here |
| --- | --- |
| A first local agent | [Ollama quick start](docs/quickstart-ollama.md), [Troubleshooting](docs/troubleshooting.md) |
| Reviewing agent work | [Operator tools](docs/operator-tools.md), [Verification plans](docs/verify.md), [Codebase](docs/codebase.md) |
| A team PR reviewer | [Slack reviewer quick start](docs/slack-reviewer-quickstart.md), [Hosting](docs/slack-reviewer-hosting.md) |
| Remote machines or CI | [Agent backends](docs/agent-backends.md), [CI](docs/ci.md), [CI fix loop](docs/ci-fix-loop.md) |
| The desktop and its tools | [Themes](docs/themes.md), [Labs](docs/labs.md), [Phone](docs/phone.md), [Built-in browser](docs/builtin-browser.md) |

## Development

```bash
npm test
npm run typecheck
npm run lint
npm run format:check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the visual tests, screenshot capture, and release packaging.

## License

[MIT](LICENSE) © 2026 Locus contributors.
