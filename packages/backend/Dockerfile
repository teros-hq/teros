# syntax=docker/dockerfile:1
# Backend image (also used by the container-agent service with another CMD).
#
# Size discipline: this image is published for every release, so it only
# carries what the backend needs at runtime. The frontend, e2e and MCA
# workspaces are NOT part of the install (their dependencies used to be hoisted
# in here: ~1 GB of Expo, Tamagui, React Native and per-MCA node_modules). MCA
# code runs in the mca-runtime images, which bring their own dependencies; the
# backend only reads the MCAs' manifests, tool definitions and static files.

# Runs the real Teros backend server for testing (sanity/acceptance).
# Copies the full monorepo so pnpm can resolve all workspace package.json files,
# then runs TypeScript directly with bun (no build step — faster CI iteration).

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS manifests

WORKDIR /manifests
COPY scripts/docker/normalize-manifests.mjs /usr/local/bin/normalize-manifests.mjs
COPY --parents package.json packages/*/package.json mcas/*/package.json ./
RUN bun /usr/local/bin/normalize-manifests.mjs /manifests

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS test

# bash: the terminal-crew unit tests (terminal-agent-auth, terminal-sleep)
# spawnSync("bash") for real-shell behaviour (materializeClaudeDirScript,
# scrollback resume, teros-agent-state). Alpine ships busybox ash only —
# without bash those tests fail with `out.status === null` in CI while
# passing on dev machines (2026-10-26, run 40310824941).
RUN timeout 300 apk add --no-cache bash curl git nodejs npm python3 make g++ \
    && timeout 300 npm install -g pnpm@12.23.0

WORKDIR /app

# Layer caching (TER-548): workspace manifests only → pnpm install → code, so the expensive
# pnpm install layer is invalidated only when dependencies change, not on every code change.
# mcas/*/*.tgz, packages/*/vendor/*.tgz: vendored `file:./x.tgz` deps (e.g. @teros/ocr in
# file-processor, the Agent Apps of the Station); without them
# `pnpm install --frozen-lockfile` cannot find the tarball.
COPY --from=manifests /manifests/ ./
COPY --parents pnpm-lock.yaml pnpm-workspace.yaml mcas/*/*.tgz packages/*/vendor/*.tgz ./

RUN --mount=type=secret,id=github_token \
    --mount=type=cache,id=pnpm-backend,target=/pnpm-store,sharing=locked \
    GITHUB_TOKEN="$(cat /run/secrets/github_token 2>/dev/null || true)" pnpm_config_store_dir=/pnpm-store \
    timeout 1200 pnpm install --frozen-lockfile --config.fetchTimeout=120000

# Code comes AFTER the install, so a code change keeps the cached install layer.
COPY . .

WORKDIR /app/packages/backend

# Create minimal secrets required for the backend to start in CI.
# These are test-only dummy values — no real credentials.
RUN mkdir -p /app/.secrets/system && \
    echo '{"masterKey":"0000000000000000000000000000000000000000000000000000000000000000"}' \
      > /app/.secrets/system/encryption.json

EXPOSE 3099

CMD ["bun", "run", "src/index.ts"]

# Stage 1: Build
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder

# pnpm at the version of the root package.json's packageManager (node:26 has no corepack).
RUN npm install -g pnpm@12.23.0

WORKDIR /app

# Install build tools required for native modules (node-pty, bcrypt, sharp)
RUN apk add --no-cache python3 make g++

# Copy workspace root files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Only the workspaces the backend is built from. @teros/testing is a backend
# devDependency, so its manifest must exist for the install to resolve.
COPY packages/shared/package.json ./packages/shared/
COPY packages/core/package.json ./packages/core/
COPY packages/backend/package.json ./packages/backend/
COPY packages/mca-sdk/package.json ./packages/mca-sdk/
COPY packages/testing/package.json ./packages/testing/
COPY packages/workflows/package.json ./packages/workflows/
# The Teros Station (spec AASTN) runs from this image too (docker-compose.yml,
# `station`): its manifest and the vendored Agent Apps tarballs it installs.
COPY packages/agent-apps-station/package.json ./packages/agent-apps-station/
COPY packages/agent-apps-station/vendor ./packages/agent-apps-station/vendor

# --no-frozen-lockfile: the lockfile covers the whole monorepo (app, e2e, MCAs);
# with those workspaces absent pnpm prunes their entries (keeping every locked
# version) instead of installing their dependencies too. The root devDependencies
# serve the root-level tests and scripts, which this image does not run, and name
# workspaces that are not copied, so they are dropped first. CI=true: no TTY prompts.
ENV CI=true
RUN npm pkg delete devDependencies && pnpm install --no-frozen-lockfile --prefer-offline

# Copy source code
COPY packages/shared ./packages/shared
COPY packages/core ./packages/core
COPY packages/backend ./packages/backend
COPY packages/mca-sdk ./packages/mca-sdk
COPY packages/testing ./packages/testing
COPY packages/workflows ./packages/workflows
COPY packages/agent-apps-station ./packages/agent-apps-station

# Build the TS packages in dependency order
WORKDIR /app/packages/shared
RUN pnpm build
WORKDIR /app/packages/core
RUN pnpm build
WORKDIR /app/packages/mca-sdk
RUN pnpm build
WORKDIR /app/packages/workflows
RUN pnpm build
WORKDIR /app/packages/backend
RUN pnpm build

# Drop devDependencies (typescript, vitest, @types, …) now that dist/ exists.
# tsx itself is installed globally in the runtime stage.
WORKDIR /app
RUN pnpm install --prod --no-frozen-lockfile --prefer-offline

# MCAs: manifests, tool definitions, static assets and sources for the boot sync.
# They are not workspaces of this install, so no node_modules come with them.
COPY mcas ./mcas

# Every package the runtime stage copies has a node_modules (possibly empty).
RUN mkdir -p /app/packages/shared/node_modules /app/packages/core/node_modules \
    /app/packages/mca-sdk/node_modules /app/packages/workflows/node_modules /app/packages/backend/node_modules

# Stage 2: Production
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5

WORKDIR /app

# Install tsx globally for running TypeScript, and pnpm for the default command
# (`pnpm start`), at the version of the root package.json's packageManager.
RUN npm install -g tsx pnpm@12.23.0
# This stage has no pnpm-workspace.yaml: `pnpm start` must not try to install first
# (pnpm 11+ verifies the dependencies before running a script by default).
ENV pnpm_config_verify_deps_before_run=false

# docker CLI: the container-agent launches MCA containers with `docker run` over the
# mounted socket, and the backend shells into them with `docker exec` for the terminal
# window. The base node:26-alpine image ships neither, so both would fail without this.
RUN apk add --no-cache docker-cli

# Copy built artifacts and dependencies
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
# pnpm keeps a workspace's dependency in the workspace's own node_modules when it
# cannot go to the root (e.g. pino for the backend, nanoid for workflows).
COPY --from=builder /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder /app/packages/core/node_modules ./packages/core/node_modules
COPY --from=builder /app/packages/mca-sdk/node_modules ./packages/mca-sdk/node_modules
COPY --from=builder /app/packages/workflows/node_modules ./packages/workflows/node_modules
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules

# Copy shared package (compiled + source for resolution)
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/shared/src ./packages/shared/src
COPY --from=builder /app/packages/shared/package.json ./packages/shared/

# Copy core package (compiled + source for resolution)
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/core/src ./packages/core/src
COPY --from=builder /app/packages/core/package.json ./packages/core/

# Copy mca-sdk package (compiled + source for resolution)
COPY --from=builder /app/packages/mca-sdk/dist ./packages/mca-sdk/dist
COPY --from=builder /app/packages/mca-sdk/src ./packages/mca-sdk/src
COPY --from=builder /app/packages/mca-sdk/package.json ./packages/mca-sdk/

# Copy workflows package (compiled + source for resolution)
COPY --from=builder /app/packages/workflows/dist ./packages/workflows/dist
COPY --from=builder /app/packages/workflows/src ./packages/workflows/src
COPY --from=builder /app/packages/workflows/package.json ./packages/workflows/

# Copy backend package (compiled + source for sync scripts)
COPY --from=builder /app/packages/backend/dist ./packages/backend/dist
COPY --from=builder /app/packages/backend/src ./packages/backend/src
COPY --from=builder /app/packages/backend/package.json ./packages/backend/
COPY --from=builder /app/packages/backend/static ./packages/backend/static
COPY --from=builder /app/packages/backend/templates ./packages/backend/templates
# The Teros Station: its source (it imports the backend's from ../backend/src),
# its start script and its node_modules.
COPY --from=builder /app/packages/agent-apps-station ./packages/agent-apps-station

# Copy MCAs (needed for MCA boot sync and tool definitions)
COPY --from=builder /app/mcas ./mcas

# Fix workspace symlinks - remove old ones and create correct absolute symlinks
RUN rm -rf node_modules/@teros && \
    mkdir -p node_modules/@teros && \
    ln -s /app/packages/shared node_modules/@teros/shared && \
    ln -s /app/packages/core node_modules/@teros/core && \
    ln -s /app/packages/mca-sdk node_modules/@teros/mca-sdk && \
    ln -s /app/packages/workflows node_modules/@teros/workflows

# Set working directory to backend
WORKDIR /app/packages/backend

# Expose WebSocket port
EXPOSE 3000

# Health check (start_period gives time for sync scripts before first check)
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

# The commit this image is built from (release-images.yml passes it); the community
# admin app reports it as the served commit (CADM-REQ-4). Empty on a local build.
ARG TEROS_REVISION=
ENV TEROS_REVISION=$TEROS_REVISION

# Start backend server
CMD ["pnpm", "start"]
