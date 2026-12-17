# Runtime of the local development overlay (docker/compose/local.yml): the
# backend's Node and pnpm, tsx, the Docker CLI (container-agent, terminal
# window) and the toolchain native packages build with. No source: it is
# mounted at /app.
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
RUN apk add --no-cache docker-cli git python3 make g++ \
    && npm install -g pnpm@12.23.0 tsx
ENV pnpm_config_verify_deps_before_run=false
