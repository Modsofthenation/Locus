# Run your team's reviewer on a server

The [Slack PR reviewer](slack-pr-reviewer.md) runs inside the Locus control plane. On a laptop it stops when the laptop sleeps or the app quits. For a team, run it on a machine that is always on: a VM, a small cloud server, or a box under a desk.

This guide uses the server image in `apps/server/Dockerfile` and the compose file in `deploy/`. The image runs the control plane with no desktop UI. You drive it with the [CLI](cli.md) through `docker compose exec`.

## What you need

- A Linux machine with Docker and Docker Compose.
- Outbound HTTPS to Slack, your forge and your model provider. No inbound port.
- The tokens the reviewer uses on the desktop (see [Environment variables](#environment-variables)).

## 5-minute recipe

**1. Export from the desktop.** With the desktop app running:

```bash
npx locus reviewers export --out reviewers.json --to review-vm
```

This writes every reviewer to `reviewers.json` (name them to pick some: `locus reviewers export "API reviewer" …`). The file has no secrets. The command prints the variables to set on the server, and stops those reviewers on the desktop (see [One machine per reviewer](#one-machine-per-reviewer)).

**2. Set up the server.**

```bash
git clone https://github.com/Modsofthenation/Locus.git locus && cd locus
git checkout v0.40.0                      # the version your desktop runs
cp deploy/locus.env.example deploy/locus.env
chmod 600 deploy/locus.env
```

Fill in `deploy/locus.env` with the variables step 1 printed.

**3. Start it.**

```bash
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps      # wait for "healthy"
```

**4. Import the reviewers.** Copy `reviewers.json` to the server, then:

```bash
docker compose -f deploy/docker-compose.yml cp reviewers.json locus:/tmp/reviewers.json
docker compose -f deploy/docker-compose.yml exec locus locus reviewers import /tmp/reviewers.json
```

**5. Check it.**

```bash
docker compose -f deploy/docker-compose.yml exec locus locus reviewers health
```

Fix every `fail`. A `warn` for Socket Mode means the channel is polled instead (set `LOCUS_SLACK_APP_TOKEN` to get live events). Post a PR link in the channel to see a review.

To save typing, `alias locus-srv='docker compose -f deploy/docker-compose.yml exec locus locus'`.

## Environment variables

Locus reads these at start, saves them in its encrypted vault in `/data`, then removes them from its own environment. Agents, CLI tools and MCP servers it starts never see them. Empty values are ignored. Changing a value and restarting replaces the stored one.

| Variable | What |
| --- | --- |
| `LOCUS_SLACK_USER_TOKEN` | Slack user token (`xoxp-…`). Required: the reviewer reads the channel with it. |
| `LOCUS_SLACK_BOT_TOKEN` | Bot token (`xoxb-…`). Needed when the reviewer posts as the bot (the default). |
| `LOCUS_SLACK_APP_TOKEN` | App-level token (`xapp-…`) for Socket Mode: live events and thread tags. Without it the channel is polled. |
| `LOCUS_FORGE_TOKEN_<KIND>` | Forge token. `<KIND>` is `GITHUB`, `GITLAB`, `BITBUCKET`, `GITEA`, `FORGEJO` or `AZUREDEVOPS`. |
| `LOCUS_FORGE_URL_<KIND>` | API URL of a self-hosted forge, for example `https://gitlab.example.com/api/v4`. |
| `LOCUS_API_KEY_<ID or KIND>` | Model provider key. Matches a provider id first, then a kind: `LOCUS_API_KEY_ANTHROPIC`, `LOCUS_API_KEY_OPENAI`, `LOCUS_API_KEY_OPENROUTER`. Also turns the provider on. |
| `LOCUS_MASTER_KEY` | Optional. Key for the vault (64 hex characters or a passphrase). Without it Locus writes `/data/master.key`. |

The Slack tokens come from your Slack app on api.slack.com: **OAuth & Permissions** has the user and bot tokens, **Basic Information → App-Level Tokens** has the app token. Use the same app as the desktop. The user token acts as the person who installed it, so a shared service account is better than a personal one.

The variable names use the provider's kind, not its id on your desktop. On import, a reviewer pinned to a desktop provider id that the server doesn't have is moved to the server's provider of the same kind, and the import says so.

CLI agent providers (Claude Code, Codex CLI and the like) are not in the image. Use an API provider on the server.

## One machine per reviewer

If the desktop and the server both ran a reviewer, every review would be posted twice. Export prevents that:

- `locus reviewers export` turns the exported reviewers off on the desktop and marks them `hostedElsewhere` (with the `--to` name and the date). A marked reviewer never polls or posts on that machine, even if someone turns it on again.
- A Settings save can't clear the mark, so a desktop window that was open during the export can't bring the reviewer back.
- Reviews → Reviewers → **Health** (and `locus reviewers health`) shows a `hosted-elsewhere` warning on the marked copy, saying where it runs.
- `--keep-running` exports without marking, for a backup. Don't import such a file on another machine while this one runs the reviewers.

To change settings, edit the desktop copy (it stays in Settings, turned off), then `locus reviewers export --keep-running --out reviewers.json` and import that on the server. The desktop copy stays marked.

To move a reviewer back to the desktop, stop it on the server (export it there), then run `locus reviewers import reviewers.json` on the desktop. Import clears the mark.

## Keeping the reviewer's history

The server starts with empty reviewer state. It watches new posts from its first poll, so it doesn't re-review old links. It does not know the threads the desktop was watching, past votes, or remembered dismissals. To keep them, quit the desktop app and copy its state before the first import:

```bash
docker compose -f deploy/docker-compose.yml stop locus
docker compose -f deploy/docker-compose.yml cp ~/.locus/slack-reviewers locus:/data/
docker compose -f deploy/docker-compose.yml run --rm --user root --entrypoint chown locus -R node:node /data/slack-reviewers
docker compose -f deploy/docker-compose.yml start locus
```

## Without Docker

Any machine with Node.js 22.22+ and git works:

```bash
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
export LOCUS_HOME=/srv/locus
set -a; . ./deploy/locus.env; set +a
npx locus serve
```

Run it under systemd or another supervisor with `Restart=always`. Use the CLI on the same machine with the same `LOCUS_HOME`.

## Upgrading

```bash
git fetch --tags && git checkout v0.40.0
docker compose -f deploy/docker-compose.yml up -d --build
```

State stays in the `locus-data` volume. Reviews that were queued or running when it stopped are queued again at start. Keep the server on the same version as the desktops you export from.

## Logs

```bash
docker compose -f deploy/docker-compose.yml logs -f locus
```

The compose file keeps 5 files of 10 MB. Start-up logs say which variables were saved to the vault (names only) and which matched nothing. Per-review traces are in `/data/slack-reviewers/traces`, and `locus reviewers health` shows setup problems.

## What to back up

Everything is in the `locus-data` volume (`/data` in the container). The files that matter:

- `config.json`: reviewers and settings.
- `secrets.enc` and `master.key`: the vault and its key. With `LOCUS_MASTER_KEY` set, keep that value instead of `master.key`. The vault is useless without its key.
- `slack-reviewers/`: reviewer state, traces and benchmarks.

A plain copy of the volume while the container is stopped works. Or use `locus backup` (encrypted, see [cli.md](cli.md#backup-restore-and-updates)):

```bash
export LOCUS_BACKUP_PASSPHRASE='a long passphrase'
docker compose -f deploy/docker-compose.yml exec -e LOCUS_BACKUP_PASSPHRASE locus locus backup /tmp/locus.locusbak
docker compose -f deploy/docker-compose.yml cp locus:/tmp/locus.locusbak .
```

## Security notes

- The API listens on 127.0.0.1 inside the container, and the compose file publishes no port. Keep it that way. Don't set `bindHost` to `0.0.0.0` or publish 7420: the API can start agents and read every repo the forge token can.
- The CLI inside the container reads the operator token from `/data/operator.token`. Anyone who can run `docker exec` on the host can use the API and read the volume. Treat Docker access on that host as admin access to Locus.
- `deploy/locus.env` holds live tokens. Keep it `chmod 600`. `.gitignore` and `.dockerignore` leave it out of commits and build contexts. `docker inspect` shows the container's environment to anyone with Docker access.
- Removing a variable doesn't delete the stored value. To retire a token, revoke it in Slack, the forge or the provider.
- The container runs as the `node` user with all capabilities dropped and `no-new-privileges`.
- [Proving findings](slack-pr-reviewer/trusting-findings.md#proving-findings) needs Docker, which the image doesn't have, so `proveFindings` doesn't run there. Don't mount the host's Docker socket to get it: that gives the container root on the host.
- Prefer posting as the bot. A user token posts under a person's name.
