# Teros Platform — all-in-one image for Railway (dev)
#
# Packages backend (Node/tsx, internal :3000) + frontend static export in one
# container. nginx listens on $PORT (injected by Railway), serves the static
# web bundle, and proxies backend paths + WebSocket upgrades to the backend.
#
# Why a single Dockerfile: the Teros HQ Railway app has no root-directory
# configuration, and railway.json is repo-wide — per-service Dockerfiles under
# packages/* would not be reliably picked up. railway.json points Railway at
# this file (build.dockerfilePath). Same origin for web + WS = no CORS gymnastics.
#
# Secrets are NOT baked into the image: docker/images/railway/entrypoint.sh renders
# .secrets/system/*.json from environment variables at container start
# (SecretsManager reads files only — there is no env-var fallback).
#
# Build args (Railway passes service variables as build args to Docker builds):
#   EXPO_PUBLIC_WS_URL        optional, e.g. wss://your-backend.example.com/ws (baked into the web bundle)
#   EXPO_PUBLIC_BACKEND_URL  optional, e.g. https://your-backend.example.com — default: same origin

# ── Stage 1: builder ─────────────────────────────────────────────────────────
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder

# pnpm at the version of the root package.json's packageManager (node:26 has no corepack).
RUN npm install -g pnpm@12.23.0

WORKDIR /app

# Build args for the Expo web export (must be present at build time)
ARG EXPO_PUBLIC_WS_URL=
ARG EXPO_PUBLIC_BACKEND_URL=
ENV EXPO_PUBLIC_WS_URL=$EXPO_PUBLIC_WS_URL \
    EXPO_PUBLIC_BACKEND_URL=$EXPO_PUBLIC_BACKEND_URL

# Build tools for native modules (node-pty, sharp, bcrypt)
RUN apk add --no-cache python3 make g++

# Workspace manifests first (layer caching), then full mcas/ — pnpm-lock.yaml
# references the MCA workspace packages, so they must exist for resolution.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/core/package.json ./packages/core/
COPY packages/backend/package.json ./packages/backend/
COPY packages/mca-sdk/package.json ./packages/mca-sdk/
COPY packages/testing/package.json ./packages/testing/
COPY packages/app/package.json ./packages/app/
COPY packages/e2e/package.json ./packages/e2e/
COPY packages/workflows/package.json ./packages/workflows/
COPY mcas ./mcas

RUN pnpm install --frozen-lockfile

# Source code
COPY packages/shared ./packages/shared
COPY packages/core ./packages/core
COPY packages/backend ./packages/backend
COPY packages/mca-sdk ./packages/mca-sdk
COPY packages/workflows ./packages/workflows
COPY packages/app ./packages/app
COPY scripts ./scripts

# Build the TS packages in dependency order (same as the compose backend image)
RUN cd packages/shared && pnpm build \
 && cd ../core && pnpm build \
 && cd ../mca-sdk && pnpm build \
 && cd ../workflows && pnpm build \
 && cd ../backend && pnpm build

# Build the web frontend (static export → packages/app/dist)
WORKDIR /app/packages/app
# Both args are optional (WEBCFG-REQ-9): with nothing set the web bundle talks to
# its own origin, which is exactly this image's layout (nginx proxies /ws and the
# API paths to the backend). Pass them only to point the web at another host.
ENV NODE_OPTIONS="--max-old-space-size=8192"
RUN pnpm build

# Every package the runtime stage copies has a node_modules (possibly empty).
RUN mkdir -p /app/packages/shared/node_modules /app/packages/core/node_modules \
    /app/packages/mca-sdk/node_modules /app/packages/workflows/node_modules /app/packages/backend/node_modules

# ── Stage 2: runtime ─────────────────────────────────────────────────────────
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5

WORKDIR /app

# tsx runs the backend + sync scripts; pnpm starts the backend (docker/images/railway/entrypoint.sh),
# at the version of the root package.json's packageManager.
# nginx serves the static frontend and proxies to the backend.
RUN npm install -g tsx pnpm@12.23.0 && apk add --no-cache nginx
# This stage has no pnpm-workspace.yaml: `pnpm start` must not try to install first
# (pnpm 11+ verifies the dependencies before running a script by default).
ENV pnpm_config_verify_deps_before_run=false

# Built artifacts and dependencies (mirrors packages/backend/Dockerfile)
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
# pnpm keeps a workspace's dependency in the workspace's own node_modules when it
# cannot go to the root (e.g. pino for the backend, nanoid for workflows).
COPY --from=builder /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder /app/packages/core/node_modules ./packages/core/node_modules
COPY --from=builder /app/packages/mca-sdk/node_modules ./packages/mca-sdk/node_modules
COPY --from=builder /app/packages/workflows/node_modules ./packages/workflows/node_modules
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/shared/src ./packages/shared/src
COPY --from=builder /app/packages/shared/package.json ./packages/shared/

COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/core/src ./packages/core/src
COPY --from=builder /app/packages/core/package.json ./packages/core/

COPY --from=builder /app/packages/mca-sdk/dist ./packages/mca-sdk/dist
COPY --from=builder /app/packages/mca-sdk/src ./packages/mca-sdk/src
COPY --from=builder /app/packages/mca-sdk/package.json ./packages/mca-sdk/

COPY --from=builder /app/packages/workflows/dist ./packages/workflows/dist
COPY --from=builder /app/packages/workflows/src ./packages/workflows/src
COPY --from=builder /app/packages/workflows/package.json ./packages/workflows/

COPY --from=builder /app/packages/backend/dist ./packages/backend/dist
COPY --from=builder /app/packages/backend/src ./packages/backend/src
COPY --from=builder /app/packages/backend/package.json ./packages/backend/
COPY --from=builder /app/packages/backend/static ./packages/backend/static
COPY --from=builder /app/packages/backend/templates ./packages/backend/templates

COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/mcas ./mcas

# Frontend static export served by nginx
COPY --from=builder /app/packages/app/dist /usr/share/nginx/html

# Railway support files
COPY docker/images/railway/entrypoint.sh /app/docker/images/railway/entrypoint.sh
COPY docker/images/railway/nginx.conf.template /app/docker/images/railway/nginx.conf.template
COPY docker/images/railway/seed-flags.mjs /app/docker/images/railway/seed-flags.mjs
RUN chmod +x /app/docker/images/railway/entrypoint.sh

# Workspace symlinks so @teros/* resolve from the hoisted node_modules
RUN rm -rf node_modules/@teros && \
    mkdir -p node_modules/@teros && \
    ln -s /app/packages/shared node_modules/@teros/shared && \
    ln -s /app/packages/core node_modules/@teros/core && \
    ln -s /app/packages/mca-sdk node_modules/@teros/mca-sdk && \
    ln -s /app/packages/workflows node_modules/@teros/workflows

# Defaults for this image (Railway variables override them at runtime).
# /data is where the Railway volume is mounted (workspaces, uploads, objects).
ENV MCA_BASE_PATH=/app/mcas \
    VOLUMES_BASE_PATH=/data/volumes \
    UPLOADS_PATH=/data/uploads \
    BACKEND_PORT=3000

EXPOSE 3000 8080

ENTRYPOINT ["/app/docker/images/railway/entrypoint.sh"]
