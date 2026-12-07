# docker/images/test/Dockerfile
#
# Idle test environment container. Does NOT run tests on startup.
# Tests are executed on-demand via:
#   docker compose -f docker/compose/test.yml exec backend <command>
#
# Resolution notes:
#   @teros/core  — "main": "./src/index.ts"  → bun reads TS directly, no build
#   @teros/shared — resolved via "bun" export condition → dist/
#   All tests use bun:test (no vitest in this repo — @teros/core has vitest
#   declared but no .test.ts files written yet).

FROM oven/bun:1.3.4-alpine@sha256:1d653098bf847813e26adb2435f932b7cfa3c132a7e25dd5216dbb1f67dbd118

# pnpm (the root package.json's packageManager) installs the workspace dependencies
RUN apk add --no-cache nodejs npm && npm install -g pnpm@12.23.0

WORKDIR /app

# ── Dependency layer (cached unless manifests change) ────────────────────────
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json   ./packages/shared/
COPY packages/core/package.json     ./packages/core/
COPY packages/backend/package.json  ./packages/backend/
COPY packages/mca-sdk/package.json  ./packages/mca-sdk/
COPY packages/testing/package.json  ./packages/testing/
COPY packages/mca-testing/package.json ./packages/mca-testing/
COPY packages/workflows/package.json ./packages/workflows/

# The other workspaces are absent: pnpm prunes their lockfile entries.
ENV CI=true
RUN pnpm install --no-frozen-lockfile --prefer-offline

# ── Source code ───────────────────────────────────────────────────────────────
COPY packages/shared   ./packages/shared
COPY packages/core     ./packages/core
COPY packages/backend  ./packages/backend
COPY packages/testing  ./packages/testing
COPY packages/mca-sdk  ./packages/mca-sdk
COPY packages/mca-testing ./packages/mca-testing
COPY packages/workflows ./packages/workflows
# MCAs — needed by regression tests that import tool handlers directly
COPY mcas              ./mcas
# Root-level test suites (unit, acceptance) — referenced by pnpm test:unit
COPY tests             ./tests

# Stay alive — tests are run via `docker compose exec`
CMD ["sleep", "infinity"]
