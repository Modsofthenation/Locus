# Architecture

Locus is a **local control plane**. The desktop (or CLI) talks to a loopback HTTP/WebSocket server. That server drives a **guest** — a Docker container, a QEMU VM, or a folder on this disk. LLM keys, forge tokens, and session state stay under `~/.locus`.

```
You  →  apps/desktop or apps/cli
            │  loopback :7420
            ▼
       apps/server          sessions, vault, approvals, forge, Slack
            │
            ├─ packages/hypervisor     QEMU / Docker (or mocks)
            ├─ packages/guest-agent    tools over SSH / WinRM / docker exec
            ├─ packages/providers     model streaming + native / CLI loops
            ├─ packages/alb            Agent Loop Builder workflow graphs
            └─ packages/worker         optional LAN/cloud host for Docker/Host
```

Domain vocabulary (Agent, Guest, Forge, Turn, …) lives in [CONTEXT.md](../CONTEXT.md).

## Repository layout

```
apps/
  desktop/     Vite + React UI, Electron shell, installers
  server/      Hono API, WebSocket hub, session and automation services
  cli/         Terminal client for the same loopback API (`npx locus`)
  android/     WebView around the phone shell
  chrome-extension/  Unpacked MV3 extension for Host "Use my Chrome"
packages/
  shared/      Types and pure helpers (models, protocol, recipes)
  hypervisor/  QEMU + Docker engines, mock fallbacks
  providers/   OpenAI-compatible + Anthropic streaming, Cursor / Claude / Codex / Kiro CLI
  guest-agent/ Guest tool catalog, SSH / WinRM, git auth
  alb/         Agent Loop Builder workflow runtime (graphs, gates, templates)
  worker/      LAN Docker/Host guest service (`npm run dev:worker`)
  compute/     Fargate placement quotes / RunTask
images/agent/  First-party Docker image (`locus/agent`)
docs/          Operator guides
scripts/       Release helpers
```

Each app and package has its own README.

## Control plane (`apps/server/src`)

Composition root stays at the top of `src/`: `index.ts` boots the process, `app.ts` mounts HTTP routes.

| Folder | Responsibility |
|--------|----------------|
| `http/` | Route modules extracted from the app (docker including Swarm, repo, automation, workflow, board, project, brain, workspace, slack, grafana, design) |
| `core/` | Store, vault, hub, guests (thin adapter over the Guest factory), sockets, rate limit, redaction |
| `session/` | Agent turns, create, checkpoints, subscriptions, tool gates |
| `workspace/` | Files, git dirty, LSP, repo index, host folders |
| `git/` | GitHub / GitLab / Bitbucket adapters, linked repos |
| `slack/` | Slack gateway, OAuth, Socket Mode, cache |
| `design/` | Design kits, systems, canvas promote |
| `boards/` | Planning canvases under `~/.locus/boards` |
| `projects/` | Body-of-work documents under `~/.locus/projects` |
| `brain/` | Knowledge graph + distilled memory under `~/.locus/brain` |
| `automations/` | Scheduled and webhook jobs |
| `workflows/` | Agent Loop Builder import, templates, run / resume |
| `integrations/` | MCP, Grafana, Sentry, Confluence, Linear, incident.io, AWS IAM, Portainer, Kubernetes, plugins, Cursor CLI, web search |
| `media/` | Artifacts, attachments, recordings, screenshots, shares |
| `runtime/` | Preview, browser CDP stream, Chrome extension hub, phone remote, Tailscale, jail |
| `evals/` | Coding / harness / Docker eval tests |

Eval fixtures and mock media live in `apps/server/fixtures` (sibling of `src/`).

`session/sessions.ts` holds `SessionService`: its state, its public API, and one-line delegators. The long method bodies live beside it as free functions that take the service as `svc: SessionInternals` (`sessionInternals.ts`):

| Module | What it holds |
|--------|---------------|
| `agentLoop.ts` | The model turn loop and plan-turn finish |
| `toolExecution.ts` | `executeTool`, the runtime / host / CLI git catalogs, settle and publish |
| `sessionMemoryTools.ts` | Skill, plugin, MCP, theme, and memory tools; memory and Brain prompt context |
| `cursorTurns.ts` | Cursor Cloud and CLI-provider turn plumbing |
| `publishTestGate.ts` | The test gate before a push or pull request |
| `guestProvisioning.ts` | Machine status, clone and image-build progress, guest environment and git auth |
| `sessionCreateFlow.ts` | `create` and the first prompt |
| `sessionMetaPatch.ts` | `patchMeta`, Needs you, operator approvals |
| `turnFollowUps.ts` | Repo hooks and post-turn follow-ups |
| `turnUsage.ts` | Usage, context budget, spend caps, streamed text and thinking |
| `workerGuests.ts` | Guests on a worker: connect, display, reaping, checkpoint resume |

### Worker threads (`core/cpuPool.ts`)

The control plane is one Node event loop, so a long synchronous job stalls every HTTP request, WebSocket stream and agent turn at once. CPU-bound jobs go to a small pool of worker threads instead: building the trigram grep index (`workspace/grepIndexBuild.ts`) and parsing ctags output and extracting symbols for the repo index (`workspace/repoIndexSymbols.ts`). Several jobs run side by side, for example when parallel attempts each index their own worktree.

- Jobs are registered in `core/cpuTasks.ts`. A job belongs there only if it is CPU-heavy and its input and output are small, or its output is typed arrays (those move to the main thread without a copy). Copying a large object to a worker costs about as much as the work, so session saves and model streaming stay on the main thread.
- The pool starts workers on first use, up to `min(4, CPU cores − 1)`, and stops each one after 30 s without work. `LOCUS_CPU_WORKERS` sets the size; `0` turns the pool off. Tests run inline unless they set it.
- The desktop bundle ships `cpuWorker.mjs` beside `server/index.mjs` (`apps/desktop/scripts/bundle-server.mjs`). From source, the worker runs through the tsx loader.
- When no worker can start, or one dies mid-job, the job runs inline on the main thread and yields to the event loop now and then, as it did before the pool.

## Desktop UI (`apps/desktop`)

```
apps/desktop/
  electron/     Main process (window, vault key, zoom, close guard)
  src/
    App.tsx     Shell composition
    components/ Feature folders: layout, chat, design, game, workspace, guest,
                codebase, slack, grafana, docker, automations, board, projects, settings
    lib/        Renderer helpers
    state/      UI store
  test/         Packaging / bundle tests
  public/       Logos, theme images
```

Renderer imports use the `@/` alias (`@/components/chat/ChatPane`, `@/lib/api`).

## Slack PR reviewer

The reviewer described in [slack-pr-reviewer.md](slack-pr-reviewer.md). `packages/shared/src/models/slackReviewer.ts` (the public entry point; it re-exports the pure helpers from `slackReviewerConfig.ts` (config, defaults, parsing), `slackReviewRequests.ts` (runs, link detection, thread requests, repo and requester gates), `slackReviewDiff.ts` (globs, diff compaction, large PRs in parts), `slackReviewPrompt.ts` (system prompt, user message, guidelines and other context), `slackReviewResult.ts` (result parsing and settling), `slackReviewFormat.ts` (Slack and forge text, status templates) and `slackReviewNotes.ts` (repo notes, REVIEW.md conventions, dismissals on the PR) beside it), `slackReviewerEffective.ts` beside it (pure: per-repo settings, `.locus/review.yml`, request options), `apps/server/src/slack/slackReviewer.ts` (`SlackReviewerService`: polling, queue, Slack posts), beside it in `apps/server/src/slack/`: `reviewPipeline.ts` (the review itself as named stages: gates and settings, then `reviewPipelinePlan.ts` (context, diff plan, user message), `reviewPipelineModel.ts` (clone, analyzers, model passes, settling and verification) and `reviewPipelinePost.ts` (forge review, final reply, reactions)), `reviewRun.ts` (the state a review carries between stages, and `finishReview` bookkeeping), `reviewerScan.ts` (reading the channel), `reviewerRepoNotes.ts` (remembered dismissals and fixes, Propose as REVIEW.md), `reviewerState.ts` (state file shapes and limits), `reviewModel.ts` (model call, tool loop, cost cap, verification), `reviewerThreads.ts` (thread watching, dismissals, votes), `reviewerAutoReview.ts` (`autoReview` and "@locus review" PR comments), `reviewerMentions.ts` (tags outside a watched thread, and the mentions log), `reviewerAnswer.ts` (thread questions), `reviewerHelpers.ts` (provider picks, message filters, forge reads), `reviewerRepoContext.ts` (`.locus/review.yml`, nested guidelines, linked repo prompt, request options), `reviewerDeps.ts` (service deps and context), `reviewCheckout.ts` (the clone and its read-only tools), `reviewSpecialists.ts` ([specialist passes](slack-pr-reviewer/what-it-checks.md#specialist-passes)), `reviewTriage.ts` ([risk, walkthrough and test plan](slack-pr-reviewer/what-it-checks.md#risk-walkthrough-and-test-plan)), `reviewerSuggest.ts` ([suggested reviewers](slack-pr-reviewer/what-it-checks.md#suggested-reviewers)), `reviewHistory.ts` (`git_log`, `git_blame`), `reviewSymbols.ts` (the symbol index) and `reviewAnalyzers.ts` (Semgrep, ast-grep). Their pure parts are `slackReviewSpecialists.ts`, `slackReviewTriage.ts` and `slackReviewOwners.ts` in `packages/shared/src/models/`; the tool definitions, prompt notes, symbol extractor and analyzer parsers are in `slackReviewTools.ts` there. Slack commands are parsed in `slackReviewerCommands.ts` (pure) and applied by `reviewerCommands.ts`; the weekly impact post is `slackReviewerImpact.ts` and `reviewerImpact.ts`; the preview on recent PRs is `slackReviewPreview.ts` and the preview half of `reviewBenchmark.ts`. The container image for hosting a reviewer is described in [slack-reviewer-hosting.md](slack-reviewer-hosting.md).

## Data on disk

Operator data is **not** in this repo. Default: `~/.locus` (sessions, vault, indexes, golden images, recordings). Do not commit it. See [SECURITY.md](../SECURITY.md).
