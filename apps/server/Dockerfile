# Locus control plane, headless (no desktop UI). Runs the Slack PR reviewer, automations and the
# loopback API on an always-on machine. Guide: docs/slack-reviewer-hosting.md.
#
# Build from the repository root:
#   docker build -f apps/server/Dockerfile -t locus/server .

ARG NODE_VERSION=22.22

FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
# npm ci needs every workspace manifest to match the lockfile. It installs only the workspaces
# named here: the server, the CLI, and the packages the server imports. Scripts are off: none
# are needed (ripgrep and esbuild ship their binaries as optional packages).
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/cli/package.json apps/cli/
COPY apps/desktop/package.json apps/desktop/
COPY packages/alb/package.json packages/alb/
COPY packages/compute/package.json packages/compute/
COPY packages/guest-agent/package.json packages/guest-agent/
COPY packages/hypervisor/package.json packages/hypervisor/
COPY packages/providers/package.json packages/providers/
COPY packages/shared/package.json packages/shared/
COPY packages/worker/package.json packages/worker/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
      --workspace=@locus/server --workspace=@locus/cli --workspace=@locus/alb \
      --workspace=@locus/compute --workspace=@locus/guest-agent --workspace=@locus/hypervisor \
      --workspace=@locus/providers --workspace=@locus/shared --workspace=@locus/worker \
    && npm cache clean --force

FROM node:${NODE_VERSION}-bookworm-slim
# git: review clones. openssh-client: the host key Locus creates at start. tini: PID 1, so
# `docker stop` reaches Node.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git openssh-client tini \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    LOCUS_HOME=/data \
    HOME=/home/node \
    GIT_TERMINAL_PROMPT=0

WORKDIR /app
# node_modules at the root and inside workspaces (versions that could not be hoisted).
COPY --from=deps /app /app
COPY apps/server apps/server
COPY apps/cli apps/cli
COPY packages/alb packages/alb
COPY packages/compute packages/compute
COPY packages/guest-agent packages/guest-agent
COPY packages/hypervisor packages/hypervisor
COPY packages/providers packages/providers
COPY packages/shared packages/shared
COPY packages/worker packages/worker
RUN ln -s /app/apps/cli/bin/locus.mjs /usr/local/bin/locus \
    && mkdir -p /data \
    && chown node:node /data

USER node
VOLUME ["/data"]

# The API listens on 127.0.0.1:7420 inside the container and is not published. The reviewer only
# makes outbound calls (Slack Socket Mode or polling, the forge, the model provider). Use the
# CLI through `docker exec` (it reads the operator token from /data).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7420/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--import", "tsx", "apps/server/src/index.ts"]
