# syntax=docker/dockerfile:1
# Multi-stage build for Teros Frontend

FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS manifests

WORKDIR /manifests
COPY scripts/docker/normalize-manifests.mjs /usr/local/bin/normalize-manifests.mjs
COPY --parents package.json packages/*/package.json mcas/*/package.json ./
RUN node /usr/local/bin/normalize-manifests.mjs /manifests build

FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS test-builder

# pnpm at the version of the root package.json's packageManager (node:26 has no corepack).
RUN timeout 300 npm install -g pnpm@12.23.0

WORKDIR /app

# node-pty (a transitive dependency through xterm/terminal) is compiled with node-gyp and needs
# Python and a toolchain on Alpine. Without them `pnpm install` fails with "Could not find any
# Python installation to use". Dockerfile.browser does the same. TER-553.
RUN timeout 300 apk add --no-cache python3 make g++

# Build arguments for environment variables (injected at build time)
# These MUST be provided — no defaults to prevent accidental production usage
ARG EXPO_PUBLIC_WS_URL
ARG EXPO_PUBLIC_BACKEND_URL

# Set as environment variables for the build
ENV EXPO_PUBLIC_WS_URL=$EXPO_PUBLIC_WS_URL
ENV EXPO_PUBLIC_BACKEND_URL=$EXPO_PUBLIC_BACKEND_URL

# Validate required build args (independent of the code, so it runs early and fails fast)
RUN if [ -z "$EXPO_PUBLIC_WS_URL" ]; then echo "ERROR: EXPO_PUBLIC_WS_URL is required" && exit 1; fi && \
    if [ -z "$EXPO_PUBLIC_BACKEND_URL" ]; then echo "ERROR: EXPO_PUBLIC_BACKEND_URL is required" && exit 1; fi

# The pnpm workspace needs EVERY package.json (packages/* + mcas/*) to resolve.
# mcas/*/*.tgz, packages/*/vendor/*.tgz: vendored `file:./x.tgz` deps (e.g. @teros/ocr in
# file-processor, the Agent Apps of the Station); without them
# `pnpm install --frozen-lockfile` cannot find the tarball.
COPY --from=manifests /manifests/ ./
COPY --parents pnpm-lock.yaml pnpm-workspace.yaml mcas/*/*.tgz packages/*/vendor/*.tgz ./
# GITHUB_TOKEN through a secret mount (it stays out of every layer): @vscode/ripgrep (transitive)
# and other deps download binaries from GitHub in their postinstall; without a token GitHub allows
# 60 req/h and answers 504. The Actions token allows 1000 req/h. TER-553.
RUN --mount=type=secret,id=github_token \
    --mount=type=cache,id=pnpm-app,target=/pnpm-store,sharing=locked \
    GITHUB_TOKEN="$(cat /run/secrets/github_token 2>/dev/null || true)" pnpm_config_store_dir=/pnpm-store \
    timeout 1200 pnpm install --frozen-lockfile --config.fetchTimeout=120000
COPY --parents \
    --exclude=packages/app/package.json \
    --exclude=packages/shared/package.json \
    --exclude=packages/workflows/package.json \
    --exclude=**/*.test.ts \
    --exclude=**/*.test.tsx \
    packages/app packages/shared packages/workflows ./

# Build @teros/shared first (generates dist/ needed by the app)
WORKDIR /app/packages/shared
RUN npx tsc --build

# Build @teros/workflows too (app imports it — main/types resolve from dist/,
# same gap as 519e9a0da fixed in the production Dockerfile)
WORKDIR /app/packages/workflows
RUN npx tsc --build

# Build the web app
WORKDIR /app/packages/app
# Same heap fix as the production Dockerfile (765b2e6da): expo export with
# 43 React.lazy window imports OOMs on the default 4GB Node heap.
ENV NODE_OPTIONS="--max-old-space-size=8192"
ENV EXPO_EXPORT_FLAGS=--no-minify
RUN pnpm build

FROM nginx:alpine@sha256:72ba65eb42c10344912a84ff42408db7d34f2feb642204570ab8fc5ffd29f1d3 AS test

# Copy nginx config
COPY packages/app/nginx.conf /etc/nginx/conf.d/default.conf

# Copy built app from builder stage
COPY --from=test-builder /app/packages/app/dist /usr/share/nginx/html

# Expose port
EXPOSE 80

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost/health || exit 1

# Start nginx
CMD ["nginx", "-g", "daemon off;"]

# Stage 1: Build the app with Node/pnpm
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder

# pnpm at the version of the root package.json's packageManager (node:26 has no corepack).
RUN npm install -g pnpm@12.23.0

WORKDIR /app

# Optional build arguments (WEBCFG-REQ-9). The published image is built WITHOUT
# them: the backend URLs are read at serve time from /config.js, which
# docker/20-runtime-config.sh writes from TEROS_BACKEND_URL / TEROS_WS_URL when
# the container starts. When given, they are inlined as the fallback.
ARG EXPO_PUBLIC_WS_URL=
ARG EXPO_PUBLIC_BACKEND_URL=

# Set as environment variables for the build
ENV EXPO_PUBLIC_WS_URL=$EXPO_PUBLIC_WS_URL
ENV EXPO_PUBLIC_BACKEND_URL=$EXPO_PUBLIC_BACKEND_URL

# Copy package files first (for better caching)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/app/package.json ./packages/app/
COPY packages/shared/package.json ./packages/shared/
COPY packages/workflows/package.json ./packages/workflows/
COPY packages/mca-sdk/package.json ./packages/mca-sdk/
# The vendored Agent Apps tarballs: the app's surface runtime and the pinned protocol.
COPY packages/agent-apps-station/vendor ./packages/agent-apps-station/vendor

# Copy MCA package.json files (local workspace dependencies)
COPY mcas/mca.teros.filesystem/package.json ./mcas/mca.teros.filesystem/
COPY mcas/mca.teros.workflows/package.json ./mcas/mca.teros.workflows/
COPY mcas/mca.teros.bash/package.json ./mcas/mca.teros.bash/

# Only the workspaces the app is built from are here: pnpm prunes the lockfile entries
# of the others (keeping every locked version). The root devDependencies serve the
# root-level tests and scripts, which this image does not run, and name workspaces
# that are not copied, so they are dropped first. CI=true: no TTY prompts.
ENV CI=true
RUN npm pkg delete devDependencies && pnpm install --no-frozen-lockfile --prefer-offline

# Copy source code
COPY packages/shared ./packages/shared
COPY packages/app ./packages/app
COPY packages/mca-sdk ./packages/mca-sdk
COPY packages/workflows ./packages/workflows

# Copy MCA source (needed for workspace resolution)
COPY mcas/mca.teros.filesystem ./mcas/mca.teros.filesystem
COPY mcas/mca.teros.workflows ./mcas/mca.teros.workflows
COPY mcas/mca.teros.bash ./mcas/mca.teros.bash

# Build @teros/shared first (generates dist/ needed by the app)
WORKDIR /app/packages/shared
RUN npx tsc --build

# Build the web app
WORKDIR /app/packages/app
ENV NODE_OPTIONS="--max-old-space-size=8192"
RUN pnpm build

# Stage 2: Serve with nginx
FROM nginx:alpine@sha256:72ba65eb42c10344912a84ff42408db7d34f2feb642204570ab8fc5ffd29f1d3

# Copy nginx config
COPY packages/app/nginx.conf /etc/nginx/conf.d/default.conf

# Runtime config: the nginx image runs /docker-entrypoint.d/* before starting.
# Writes /usr/share/nginx/html/config.js from TEROS_BACKEND_URL / TEROS_WS_URL.
COPY --chmod=755 packages/app/docker/20-runtime-config.sh /docker-entrypoint.d/20-runtime-config.sh

# Copy built app from builder stage
COPY --from=builder /app/packages/app/dist /usr/share/nginx/html

# Expose port
EXPOSE 80

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost/health || exit 1

# Start nginx
CMD ["nginx", "-g", "daemon off;"]
