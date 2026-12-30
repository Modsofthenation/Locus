# Changelog

## Unreleased

**Agent settings.** Search tools or toggle all Git commands, Jira comments, or all Jira tools in one click. New Design and Game agents start with Git enabled. Existing sessions keep their saved permissions.

## 0.50.0 — 2026-12-23

Codebase, Board, Grafana, Brain, IDE, Games, Assets, Design studio, occasion themes, and Slack reviewer personas. Settings → About is **0.50.0**.

**Codebase.** All repos lists pull requests that need you across every linked repository. Read any file on any branch without cloning it. Review in the diff, merge with commit, squash or rebase, and file or fix issues. Failed checks show the failing part of the log.

**Board.** A new canvas with a tool dock, alignment, labelled connectors, tables, timelines, templates, a minimap and Present. Your edits and the agent's no longer overwrite each other. Export PNG, PDF, SVG or Markdown. Boards on the phone match the desktop.

**Grafana.** Dashboards draw real charts with axes, thresholds and zoom. Search Loki with LogQL as well as Elasticsearch. Firing alerts, traces as a timeline, and a sidebar of alerts, pins, searches and dashboards.

**Brain.** Agents get knowledge from the repo they are in, not every repo. Review what they learn before it is used. Knowledge lists memories by repo. Existing Brains are cleaned of git-config fragments that could include a token from a remote URL; replace any token that was in an earlier export or backup.

**IDE.** A new editor with folding, multiple carets, agent-change review and docked Problems, Search and Debug. Saving a file that changed on disk asks first.

**Games, Assets and Design.** Play, Fix this, Compare and share a play link without interrupting a run. Assets ships a 3D studio with measured meshes. Approve Blender scripts in the chat. Design studio shows the real page, tokens and checks.

**Appearance and Slack.** Snow, Christmas, New Year and occasion themes, with drawn backdrops that show in the app. Filter Slack conversations, search messages, and browse activity by day. Slack reviews can use a persona, split a long review across several comments, and keep finished parts on retry.

## 0.40.0 — 2026-12-22

Design studio and canvas tools, collapsible desktop plans, Slack reviewers that recover from failed posts and adapt to risk, review chats, and Dismiss all on Needs you. Settings → About is **0.40.0**.

**Design.** Open Studio from Canvas to edit an HTML draft, arrange locally saved artboards, test interactive drafts in a sandbox, preview responsive layouts and review scoped AI suggestions. Canvas history survives a reload, with inspect, checks, tokens, comments, zoom and a None palette that leaves the model's colours alone.

**Plans and Needs you.** Review and run steps in one collapsible card; Cursor CLI and Cloud todos tick off as they progress. Dismiss all hides current Needs you items on this device; Restore dismissed brings them back. Live swarm waiting runs can be dismissed from the roster without resolving them.

**Slack reviewers.** A review the forge refused now fails in the thread with the forge's answer. Failed posts retry, restarts replay waiting questions, and a failed run picks up where it stopped. Optional partial reviews, comments per part, adaptive risk scoring, a live thread summary, and cheaper validated shadow models. Reviews → Chats opens each reviewed PR as an agent chat.

**Chat.** New chats start in Conversation mode. Suggest checks from the request and changed files, flag unsupported test claims, and retry automatically once when a rate limit records a wait.

## 0.39.0 — 2026-12-21

A richer desktop chat, Slack reviewers woken by forge webhooks, races that start and compare without stalling, context windows that match the model, and games judged by playing them. Settings → About is **0.39.0**.

**Chat.** Open the inspector for outline, changes, context and agents. Filter conversations, recover drafts, and ask several models in a roundtable. Returning to an unread chat shows catch-up. Steer updates the running turn; queue, hold or pause follow-ups. Consecutive edits to the same file group into one row. The context meter uses the window the provider reports, and Compact at can fold earlier turns before the window fills. Explore a reply with another model, quote a selection, or branch from a message. Setup finds a local model server or signed-in CLI and preselects one that needs no key.

**Race and Home.** Race three agents opens the first attempt instead of an idle parent chat. Compare is one dialog with Pick, Diff and Open. Attempts sit under their race in the sidebar. Home's Today turns green only when something passed its checks. Hive and Race are tabs; other swarm views sit under More. Live swarm also has Race comparison, Network, Workspace, Timeline and Team.

**Slack reviewers.** Point a forge webhook at the reviewer so a PR opened, pushed to or commented on wakes it at once. `/review` in Slack and the bot's App Home request a review from anywhere. Precision is a range that counts unacknowledged findings, with optional spot checks. Reviews can upload findings to GitHub code scanning, and `/api/metrics` serves Prometheus stats. A review that cannot parse one part still posts what the other parts found.

**Also.** Link a repository from chat. Kiro subagent work shows as cards you can open. Settings → Providers → Run self-test sends a real turn to every enabled provider. Codex CLI models come from your login, and a silent Codex turn is stopped instead of hanging. Locus MCP needs the operator token. Games are judged by playing them: runtime errors, frozen loops, genre criteria and the GDD. IDE file search is faster, and workspace switches no longer hang the editor.

## 0.37.0 — 2026-12-12

Parallel read-only sub-agents, a smoother streaming chat, connect an integration from the conversation, a richer live swarm, and Slack reviewers with coverage, licences, CI, Azure DevOps and more. Settings → About is **0.37.0**.

**Chat.** Streamed replies stay put when you scroll up, and Edit and Retry confirm before they rewind the guest disk. Failed turns show a card with Retry, Switch model, and the relevant settings. Tool calls show kind icons, timings, service logos, and pictures when a CLI agent reads an image. Press Esc twice to stop, Alt+Enter to queue, and A/D/N on approval cards. When an agent needs an integration, it asks in the chat with a Connect card. Several read-only helper agents can run at the same time. A strip above the chat lists bound repos.

**Live swarm.** Act on waiting runs from the roster, pin a run's detail card, set spend and stall alerts, and put the swarm on a wall display. A strip above the hive shows spend, tool-call mix, and time waiting on you. Runs in the same folder sit together; a red arc marks two runs editing the same file.

**Slack reviewers.** Reviews Azure DevOps pull requests. Optional coverage of changed lines, Datadog and PagerDuty production context, docs drift, licence checks, CI failure explanations, an accessibility scan, and iac, privacy and performance specialist passes. `locus review` checks the current branch before a PR exists. A built-in eval scores the reviewer in CI.

**Also.** The per-turn spend cap counts only this turn. Provider overloads retry in one place and say so in the chat. Long writes are no longer cut off at 4096 tokens. CLI agents follow the same turn caps as native turns.

## 0.36.0 — 2026-12-09

Quick chat from the tray, a livelier live swarm, and full-screen swarm. Settings → About is **0.36.0**.

**Quick chat.** The tray menu has Start quick chat, and Ctrl+Alt+Space (⌘⌥Space on macOS) toggles a floating prompt from anywhere. Enter starts a Host agent in its own private folder — no repo, no worktree — and opens the chat. An empty prompt opens a blank quick chat.

**Live swarm.** Home's swarm has a lit sky with foraging orbits, a hive that breathes and lights a cell per run, comet foragers, and coloured name pills. Full screen fills the screen with the hive and a scrolling roster. Reduced motion keeps the panel still.

## 0.35.0 — 2026-12-09

Agents can start other kinds of agents, Gardener turns weeds into rules, indexing stays off the UI thread, and Slack reviewers check the preview, flags, overlap and merge. Settings → About is **0.35.0**.

**Agents.** Ask a chat to make a design, game, asset, review or coding agent and it starts a separate persistent chat of that type, linked to its parent. Coding children on Host get their own git worktree. At most four running children per chat and two levels deep.

**Gardener.** Codebase → Garden (or Garden with agent on a PR) pulls weeds and turns each into a rule so it cannot grow back: an enforceable lint, test or CI check when it can, otherwise a line under Garden in `.locus/rules.md`.

**Desktop.** Indexing (grep and repo symbols) runs on worker threads so a large checkout no longer stalls the UI. Home always shows the live swarm; when nothing is running the hive rests instead of hiding the panel.

**Slack reviewers.** Visual check screenshots preview deployments of UI PRs. Feature flags inform the risk line with production rollout. Open-PR overlap flags clashes with other open PRs. Stacked PRs review only this layer. Merge gate sets a commit status branch protection can require. Recurring confirmed findings become rule suggestions. After merge, outcome watch looks for reverts, later fixes and new Sentry issues. The weekly impact post includes category trends. Draft a release note on the review.

## 0.34.0 — 2026-12-07

Host Slack reviewers on a server, preview them on recent PRs, tune them from Slack, keep Labs off the rail until you want them, and Compare that remembers winners. Settings → About is **0.34.0**.

**Slack reviewers.** Run a reviewer on an always-on server with Docker Compose; export from the desktop so the same reviewer never runs twice. New reviewers start on the low-noise preset. Preview on recent PRs as dry runs, then turn it on. Change settings from Slack (`quieter`, `pause`, `skip`, `undo`). A weekly impact post reports what it caught. `@Locus help` lists what the reviewer understands.

**Desktop.** Settings → Labs keeps Design, Games, Assets, Android, IDE, Board, Grafana and Docker out of More until Labs is on; existing use keeps them. Compare shows how long each attempt has worked and its record on this checkout. Merging files the race; Run in parallel can Race these past winners. After Pick this one, Open pull request pushes the merged result. First-run timing is recorded against a three-minute target.

**Also.** A five-minute Slack reviewer quick start. The README leads with the core loop; Labs detail lives in its own guide.

## 0.33.0 — 2026-12-06

Race three agents on first run and pick the winner, a live swarm on Home, a café-receipt sample you can see, 16 more crafted themes, and Slack reviewers that scan for secrets, prove findings, and follow fixes through. Settings → About is **0.33.0**.

**First run and Home.** Try a sample task is now Race three agents: three Host agents take the same task at once, Compare opens when they finish, and you pick one. The sample is a café receipt page whose total is short, opened in the Files pane Browser view. Until anything has run, Home shows a quiet hive and Start your first swarm. Record 15s saves a clip of the live swarm. You can pair a phone during setup. A sample agent whose tests never passed no longer goes to Needs you; it offers another model or a three-attempt race.

Home opens with a living picture of everything in flight: agents, reviews and jobs forage around a honeycomb hive, and a roster beside it is the keyboard and screen-reader path. Until you start, the hive stays idle. Answer from Home puts choices and a reply on a Needs-you card. Failed tests name what failed, with Retry with fix. Count tiles are gone; empty sections stay hidden. Notifications fire whenever the window is not focused. New agent puts the task first, then runtime and model, with cloud setup from Where without leaving the dialog.

**Appearance.** Sixteen more Crafted themes (Monsoon, Sunprint, Foxtrot, Scriptorium, High Score, Poolside, Broadsheet, Safelight, Botanica, Midsummer, Drafting Table, Operator, Souk, Quartz, Smoulder, Polaroid) use mesh, grain, dashed borders, outline panes, extra fonts and colour expressions. Palettes grow in OKLCH, colours can mix and rotate, and components get hover, active, focus and disabled states. Accessibility covers contrast, colour-blind-safe status colours and APCA. Import VS Code, TextMate, iTerm2, Alacritty, Windows Terminal and base16 themes; export CSS, Tailwind, design tokens or a VS Code theme. Context overlays tint the chrome by workspace, branch or agent state. Settings → Appearance opens on recommended themes.

**Agents.** A coding agent that tries to stop while its last test, lint or typecheck failed is sent back up to twice. Naming a test runner no longer counts as running tests. Fix in Locus starts a Host agent on the Locus source when an agent fails, and only edits Locus when the cause is a Locus bug. Chats are quieter: speaker labels appear once, token counts sit on hover, Compare suggestions appear after a failed turn, Send uses the accent when there is something to send, and the context chip warns from 80% full.

**Slack reviewers.** Before the model runs, added lines are scanned for credentials and dependency changes are checked, including known vulnerabilities. Reviewers can use language servers, prove findings with a failing test in a no-network container, read production Sentry and incident.io context, search other linked repos when a contract changes, and watch a fix agent until findings are clean. Findings carry confidence, kind and line ranges. Thread replies get buttons; fix #n starts a Locus agent on the PR. Linked tickets, missed comments, remembered fixes, shadow models, later-bug benchmarks, auto-tune, per-repo settings, specialist passes, git history, trusted analyzers, a digest, stale nudges, presets and a health check are all available. Reviewer state moves to SQLite. Slack runs attach the PR's repo. Tagging the reviewer is never met with silence.

**Security.** Settings → Advanced → Rotate master key re-encrypts saved secrets. CLI agents never see Locus secrets, even when the CLI sandbox is off.

## 0.30.0 — 2026-11-26

A more powerful theme engine, 16 crafted themes plus 12 more across four style families, Lite UI by default with a Reviews workspace, Slack reviewers that no longer loop, and a turn-tick chat scrollbar. Settings → About is **0.30.0**.

**Appearance.** Themes now colour syntax highlighting, diffs and the terminal, can follow the system light/dark setting, and can remix another theme so only your changes are stored. Grow a whole palette from one seed colour, give dialogs, the composer, menus and the rail their own corners and fills, pick colours from a backdrop image, switch themes by time of day or per project, and import or export theme packs. Sixteen Crafted themes sit under a Crafted filter, and four new style families (Wayfinding, Cartography, Textile, Porcelain) bring the catalog to 238 palettes. Contrast checks cover more surfaces, and Fix contrast repairs them.

**Desktop.** The app opens in Lite UI with Home, Agents, Codebase and Reviews on the rail; switch to Full UI when you want every workspace. Reviews is its own place to track review activity and manage Slack reviewers. New sessions leave branch lock off so the agent can switch or create branches. In longer chats the scrollbar shows one tick per prompt, with hover previews.

**Slack reviewers.** Two reviewers in one channel no longer treat each other's dismissals as commands. Run now on a reviewer card checks for eligible pull requests immediately. Agents can list workspace emoji and see reactions on history and replies. Reply stop watching this thread to stop a reviewer reading a thread.

## 0.29.0 — 2026-11-24

Choose how slow tests run before a push, more reliable git tools on host clones, managed cloud sandboxes, a CLI sandbox setting, extra themes, and Slack reviewers that finish large PRs in parts. Settings → About is **0.29.0**.

**Harness and git.** The push and PR approval card can run tests, skip them, or publish now and test in the background. Slow suites prompt first instead of blocking silently; if nobody answers in two minutes, the tests run. A timed-out test gate now kills the whole process tree, not just `npm`. Git tools work on a folder that already holds a clone: they pick the forge from origin, fast-forward instead of merging, and say what to try next. A session can bypass named harness gates (test gate, pre-tool-use hooks, force-push refusal, recursive-delete refusal) when a managed policy allows it. Protected-branch pushes, secrets, sensitive paths, and allowlists stay non-bypassable.

**Managed sandboxes.** Run agents on Daytona, E2B, Modal, and Runloop from Settings → Workers. E2B templates can be built entirely in the app. Fargate tasks recover after interrupted provisioning. Set the CLI agent sandbox (filesystem and network, filesystem only, or off) under Settings → Advanced, including allowed loopback ports for a local proxy.

**Slack reviewers.** Large PRs can split into up to 12 parts grouped by folder, with a live summary as each part finishes. CLI reviewers can split with No token limits on, and prompts that used to overflow the command line now fit. Tag the bot in any thread of its channel to start a review. Adaptive and smart polling, live logs, and exclusions for people you do not want reviewed. Reply `full re-review` (or enable Force full re-review under Try it) to use the full PR diff even when the current commit has already been reviewed. Upload a workspace file to Slack by path; uploads wait for Slack to confirm they were shared.

**Appearance.** Eight extravagant theme styles (Baroque, Stained Glass, Steampunk, Art Nouveau, Casino, Circus, Disco, Psychedelic) add 24 palettes, 210 in total. Motion stops when the OS asks for reduced motion.

## 0.24.0 — 2026-11-22

Slack PR reviewers, operator-token API auth, sandboxed CLI agents, generated themes and 48 new palettes (186 in total), Android and Unreal workspaces, Fargate workers that open as a chat, any-language verification, and computer-use reliability. Settings → About is **0.24.0**.

**Slack PR reviewers.** Settings → Reviewers points a reviewer at a Slack channel. When someone posts a PR link, it reviews the PR and replies in that thread and on the PR. You can ask it to review again after a skip, review PRs nobody posted, run several reviews at once, use a CLI agent you already subscribe to, clone the repo to check around the diff, and answer questions in the thread. Tagging the bot in any thread of its channel starts a review there. Adaptive and smart polling slow a quiet reviewer down; Live logs show every Slack and forge API call as it happens.

**Reviewer quality.** Blocker and major findings are double-checked before posting. Settings shows accuracy, traces, in-progress and open chats, cost caps, skip labels, base-branch and requester filters, path-specific instructions, and a reaction legend that matches your channel. Reviews learn from dismissals and can propose them as REVIEW.md.

**Security.** The control plane no longer treats every process on this machine as you: `/api` and `/ws` need an operator token. CLI agents on Docker, worker, and VM sessions run in a sandbox, cannot reach the Locus HTTP API or other sessions, and Slack reviewer CLIs get the same treatment. Worker MCP is limited to that session. Opt out with `LOCUS_OPERATOR_AUTH=off` or `LOCUS_CLI_SANDBOX=off`.

**Appearance.** Generated themes let you describe a look, build one in the editor, or ask an agent to restyle the app. Eight structural styles (Brutalist, Glass, Paper, Retro OS, Blueprint, Neon, Clay, Zen) and eight more (Pixel, Comic, Sketch, HUD, Skeuo, Bauhaus, Y2K, Editorial, plus Origami, Art Deco, Memphis, Typewriter, Riso, Glitch, Kawaii, Receipt) bring the catalog to 186 palettes. Design has a Present mode for full-screen walkthroughs.

**Engineering.** Verification is no longer npm-only: environment files and detected presets cover Python, Go, Rust, Maven, Gradle and Make. Agents get language-server navigation and rename. Benchmarks are a tracked regression suite. OpenTelemetry export, a hash-chained audit log, daily spend budgets, headless `locus ci run`, CI logs with a fix loop, evidence-based Rank, and risk-gated merge are all available.

**Workspaces.** More → Android opens native (and React Native / Expo) app projects beside an emulator canvas. Games offers Unreal next to Unity and Godot. Fargate workers open as a chat: pick one in New agent and the task boots in the background. Plan-usage meters sit next to the model picker for agent CLIs.

**Turns and first runs.** The turn card shows cost and time. Compare ranks parallel attempts. Start-up steps replace a spinner. Try a sample task runs a tiny Host repo with one failing test. Computer-use is more reliable, with native VM actions and shared control. Home, Reviewers, Android and Design are easier to read, and you can create from the collapsed sidebar.

**Also.** Skills load from folder layouts, and chat can add skills and MCP servers. A step can be handed to another model. Git tools work in a folder that already holds a clone. Stale `locus/agent` images rebuild when they are missing iptables.

## 0.21.0 — 2026-11-13

Decide from the Inbox, a turn summary card, tray and actionable notifications, encrypted backup and restore, background update checks with one-click install, a model benchmark, a smoother first hour with a public repo, and much faster workspaces on large repos. Settings → About is **0.21.0**.

**Inbox decisions.** The Inbox shows a decision card for each waiting item: what will run, where it runs, the agent's last words, and a risk hint. Approve, Deny, Always allow and Open chat sit on the card, with keyboard shortcuts (J/K, A, D, Enter) and **Approve all** when several chats wait on the same tool.

**Turn summary and first task.** When a turn changes files, runs tests or opens a PR, a card under the reply lists the files changed, whether tests passed, and next steps: Review changes, Open PR, Continue, or Undo this turn. The first-task card on New agent now suggests real work on your most recent repo or folder.

**Tray and notifications.** The desktop app has a tray icon and dock/taskbar badge with the needs-you count. Notifications say what the agent wants and open the chat when clicked; on macOS, approvals can be answered straight from the notification.

**Backup and restore.** Settings → Advanced → Back up and restore, or `locus backup` / `locus restore`, writes one passphrase-encrypted file with your sessions, settings, boards, projects, Jobs, Brain, workspaces and stored keys. Machine-bound keys are never copied; the vault is re-encrypted for the new machine, so a restore on a new laptop keeps every provider key. A wrong passphrase or tampered file is refused.

**Updates.** The desktop checks for new releases shortly after launch and every six hours, and **Install** downloads, verifies the checksum and installs (in place for Linux AppImage). Turn it off in Settings → About. CLI: `locus update`.

**Model benchmark.** Settings → Benchmark, or `locus eval run`, runs five small coding tasks against the models you pick and records pass rate, tokens, cost, tool calls and time per model.

**First hour with a public repo.** With Docker stopped, actions that need a container say so and offer to start on Host instead. A linked repo is preselected across New agent, Design, Jobs, Brain and IDE. No-token accounts show their rate limit and when it resets. Codebase gains an About card for the repo, and the setup wizard tests local servers such as Ollama with a real call.

**Performance on large repos.** Agent search after an edit no longer rebuilds the whole index (seconds down to milliseconds on very large repos), VM file listings, search without ripgrep, repo index rebuilds, the repo map and Quick Open are all much faster, and the desktop app now ships ripgrep.

**Fixes.** Undo on a git workspace reliably restores edited files. The desktop app uses Electron's async secure-storage API, so the deprecation warnings are gone and existing vault keys still unlock. The control plane and worker start without `ssh-keygen` (only VM agents need it).

## 0.20.0 — 2026-11-11

Eight new Terminal themes, a UI/UX polish pass on Swarm, the composer, and empty states, and launchers that check Docker is actually running before they start. Settings → About is **0.20.0**.

**Terminal themes.** Settings → Appearance adds a **Terminal** filter and group. Console is joined by eight terminal-window themes that share its titlebar, scanlines, and monospace type: Green Screen, White Phosphor, Cathode, Darkroom, Cobalt, Uplink, Mainframe, and Teletype (light).

**Docker readiness.** The Agents, Design, and Games launchers now check that the Docker daemon is answering before they start. When it isn't, they start on Host and say "Docker isn't running" instead of launching and failing, and the Docker footer reports when the daemon is down.

**UI/UX pass.** The Swarm sidebar no longer runs under the chat, narrow windows get the same rail and slide-over list as Developer, and teammate rows show full names. In the composer, the model picker shrinks instead of covering Stop, Queue, and Send. Empty states, Settings spacing, and the setup screen are more consistent, and the phone top bar is tidier.

**Fixes.** Repeated Docker errors and a stale "Waiting for the guest…" no longer linger in the thread, and "Loading local model…" no longer shows while a reply is streaming. The scroll tick rail no longer covers message text, collapsed-rail peek titles show in full, and Settings → Integrations lists each forge once.

## 0.19.0 — 2026-11-11

Inbox and a resizable sidebar with pinnable rail sections, the Console theme, a UI/UX polish pass across every section, and more reliable Jobs, worker uploads, and desktop updates. Settings → About is **0.19.0**.

**Sidebar and Inbox.** The icon rail opens with Inbox: agents, boards, Brain, and failing jobs waiting on you, with Approve / Deny on waiting tools. Sections from More can be pinned to the rail, reordered, and unpinned by right-clicking a rail icon. The list panel resizes (240–480px), session lists share All / Needs you / Running / Unread filters, and Alt+1–9 jumps between Inbox and pinned sections. On narrow windows the sidebar no longer slides under the chat, and the phone Needs you tab shares the Inbox list.

**UI/UX pass.** List headers, empty states, and filter chips are consistent across the app. The chat composer is a single frame with Send inside it, the model chip and topbar always agree, and Design sessions open with the canvas visible. Automations are called Jobs throughout. Settings pages lead with a one-line summary, providers are grouped Enabled / Available, and on/off settings are switches.

**Console theme.** Settings → Appearance adds Console: amber phosphor on charcoal with a monospace font and scanlines (`locus config theme console`).

**Jobs.** Run now checks Docker first and offers to switch to Host or start Docker. Jobs whose linked repo was removed run and save again, and run errors read as one plain sentence with details on demand.

**Codebase and IDE.** Public GitHub, GitLab, Bitbucket, Gitea, and Azure repos load pull requests and issues without a token, and blocked or rate-limited reads say so in place. README badges render correctly in the IDE.

**Fixes.** Uploads to guests on a worker plane no longer answer "Not found". Deleting the open agent returns to the new-agent screen, with Undo reopening it. The desktop app picks up rebuilt UI between releases and restarts a control plane left by an older build. Kiro CLI turns no longer duplicate tool chips, recognise more test runners as verification, and use Locus's Git tools instead of reading forge tokens from the environment.

**Under the hood.** Host, Docker, and worker guests share one tool catalog and lifecycle, simplifying how VMs, containers, and remote workers are driven.

## 0.18.0 — 2026-11-09

Worker VMs with proxied displays and golden disks, Azure and GCP placement, Slack Approve, Windows guest CLIs, and Linux installers. Settings → About is **0.18.0**.

**Workers.** QEMU guests on a LAN or cloud worker stream the display to the laptop over a pinned WebSocket instead of treating worker loopback as local. Phone threads get a view-only pane; control stays on the desktop. Golden VM disks upload once to the worker and reuse. Azure Container Instances and Google Compute Engine sit next to Fargate for placement. Worker planes namespace guests under one token.

**Slack.** Posting and uploading from an agent can be approved with Slack action buttons. Forge writes still confirm in Locus.

**Guests.** Cursor, Claude, Codex, and Kiro spawn over SSH into Windows VMs via PowerShell. Linux guests stay POSIX.

**Desktop.** The composer Explore / Review chip matches neighboring controls. Opening the model menu no longer flashes above the trigger. A usage hint shows combined LLM and VM spend. Setup offers a first Host task from the empty Agents state. On the phone, More opens Settings, New automation, and the command palette; threads gain Find in chat.

**Coding CLIs.** Kiro CLI stream-json envelopes map into the chat thread instead of finishing with no reply, and duplicate tool chips are gone. A turn that already ran the project's tests is not flagged Needs you for a scratch write or a trailing delete-only cleanup. Codex keeps file-change details in the thread.

**Packaging.** Linux ships AppImage, deb, and rpm. The agent image is tagged with both a stable alias and this version. About → Download and verify checks SHA256SUMS before opening the installer.

## 0.17.0 — 2026-11-08

Quieter desktop shell, more guest runtimes, extra forges, and more reliable installer builds. Settings → About is **0.17.0**.

**Runtimes.** Dev Container files can define install, start, ports, and image when a Locus environment file is absent. Docker, Podman, and nerdctl are all valid container engines. Linux guests on Apple silicon use arm64 QEMU; Windows guests stay x86_64. Host coding CLIs can run over SSH inside a Linux VM. LAN workers can run QEMU guests (live display stays on the worker).

**Forges and subscriptions.** Gitea, Forgejo, and Azure DevOps can be added as forges. Subscribe also understands Linear, Jira, Sentry, Grafana alerts, incident.io, and pull URLs from those extra forges.

**Desktop.** Shared themed dialogs, empty states, shortcuts, undo toasts, and command-palette search. Failed actions surface in the notice stack with Retry. Confirm and prompt no longer use the browser’s native dialogs. The computer column stays collapsed until the agent opens a canvas.

**Packaging.** Linux, macOS, and Windows installer jobs prefetch Electron and packaging tools through the GitHub Releases API and retry failed fetches.

## 0.16.1 — 2026-11-08

First public release.
