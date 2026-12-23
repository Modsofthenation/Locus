# Docs

- [Computer use](computer-use.md): browser/native actions, handoffs, permissions and real regression tasks.

Operator guides for running Locus. Screenshots used by the README gallery are in [screenshots/](screenshots/).

## Start here

| Guide | Covers |
|-------|--------|
| [../README.md](../README.md) | Product overview, install, screenshots |
| [../SECURITY.md](../SECURITY.md) | Threat model, vault, jail, vulnerability reporting |
| [architecture.md](architecture.md) | Control plane, repo layout, where code lives |
| [product-focus.md](product-focus.md) | Proposal: what Locus is best at, core vs Labs, measured targets |
| [labs.md](labs.md) | Labs areas (Design, Games, Assets, Android, IDE, Board, Grafana, Docker, Phone, Swarm) and Settings → Labs |
| [../CONTEXT.md](../CONTEXT.md) | Domain vocabulary (Agent, Guest, Forge, Turn) |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Setup, checks, PR expectations |

## Operator guides

| Guide | Covers |
|-------|--------|
| [cli.md](cli.md) | `npx locus` command map (agents, design, games, assets, IDE, workflows, Settings) |
| [quickstart-ollama.md](quickstart-ollama.md) | First Host agent with Ollama (no API key) |
| [troubleshooting.md](troubleshooting.md) | Demo replies, SQLite/Node 22.22, git tests, boot waits |
| [codebase.md](codebase.md) | Linked repos, PR review, Change Stack |
| [themes.md](themes.md) | Theme specs: seed palettes, adaptive light/dark, code and terminal colours, components, inheritance, schedules |
| [operator-tools.md](operator-tools.md) | Parallel verification, visual review, offline projects, worker recovery, webhook preview, and storage |
| [verify.md](verify.md) | `.locus/environment.json` `verify` block, presets, test reports |
| [code-intelligence.md](code-intelligence.md) | Agent `code_*` language-server tools |
| [benchmarks.md](benchmarks.md) | Bug-fix benchmark suites, miner, history, CI gate |
| [ci.md](ci.md) | `locus ci run`, GitHub Action, telemetry, audit, budgets |
| [ci-fix-loop.md](ci-fix-loop.md) | CI failure logs, Fix with agent, risk-gated merge |
| [slack.md](slack.md) | Local Slack client and Ask Locus |
| [slack-reviewer-quickstart.md](slack-reviewer-quickstart.md) | Set up a Slack PR reviewer in 5 minutes |
| [slack-pr-reviewer.md](slack-pr-reviewer.md) | Slack PR reviewer reference: an index of its topic pages in [slack-pr-reviewer/](slack-pr-reviewer/) (setting up, when it reviews, what it checks, trusting findings, tuning, Slack, operations) |
| [slack-reviewer-hosting.md](slack-reviewer-hosting.md) | Run your team's reviewer on a server, headless and always on |
| [phone.md](phone.md) | LAN pairing, Android app, phone shell |
| [android-builder.md](android-builder.md) | Native Android app workspace, emulator canvas, Gradle tests and APK builds |
| [chrome-extension.md](chrome-extension.md) | Host Use my Chrome (unpacked MV3 extension) |
| [agent-backends.md](agent-backends.md) | Workers, Host-on-worker, Fargate |
| [cli-agent-sandbox.md](cli-agent-sandbox.md) | Where CLI agents run, Docker-session sandbox, `LOCUS_CLI_SANDBOX` |
| [webhook-automations.md](webhook-automations.md) | Git push / PR / Slack webhooks |
| [grafana.md](grafana.md) | Grafana dashboards and Explore tools |
| [confluence.md](confluence.md) | Confluence page search / get / create |
| [figma.md](figma.md) | Figma file, node, and image tools |
| [linear.md](linear.md) | Linear issue tools |
| [incidentio.md](incidentio.md) | incident.io incident tools |
| [aws-iam.md](aws-iam.md) | AWS IAM / STS, PrivateLink, API Gateway, Bedrock SigV4 |
| [docker-swarm.md](docker-swarm.md) | Local Docker Swarm nodes, services, and `docker_swarm` |
| [portainer.md](portainer.md) | Portainer environments, containers, and stacks |
| [google.md](google.md) | Gmail, Google Calendar, and Google Drive |
| [kubernetes.md](kubernetes.md) | Kubernetes cluster tools |
| [sentry.md](sentry.md) | Sentry issue tools |
| [integration-plugins.md](integration-plugins.md) | Agent-authored HTTP plugins |
| [builtin-browser.md](builtin-browser.md) | In-app Chromium watch / takeover |
| [harness.md](harness.md) | Eval harness and safety walls |
| [public-release.md](public-release.md) | Public listing checklist (GitHub settings this tree cannot change) |

`slack-app-manifest.yaml` is the Slack app manifest to paste at api.slack.com.
