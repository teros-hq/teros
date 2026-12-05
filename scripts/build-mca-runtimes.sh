#!/bin/bash
set -e

# Build the MCA runtime Docker images needed for a local `docker compose up`.
#
# The container-agent spawns MCA containers with `docker run` against images
# that must already exist on the Docker daemon — `docker compose up` does not
# build them (they are tagged images, not compose services). Run this once
# after cloning (and again whenever mcas/*/package.json or the runtime
# Dockerfiles change) before starting the stack.
#
# Mirrors the build steps of scripts/deploy-execution-host.sh (prod), minus
# the SSH/pm2/firewall orchestration that only applies to the execution host.
#
# Images built: mca-runtime (default), mca-runtime-playwright, mca-runtime-bash.
# mca-runtime-whatsapp is built only if WAHA_DOCKER_USERNAME/PASSWORD are set
# (paid upstream base image) — otherwise it is skipped with a warning.
#
# Usage:
#   ./scripts/build-mca-runtimes.sh

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

RUNTIME_REPO="${TEROS_RUNTIME_REPO:-teros}"
LABEL_ARGS=""
if [ -n "${TEROS_INSTALL:-}" ]; then
  LABEL_ARGS="--label ai.teros.install=$TEROS_INSTALL"
fi

echo "==> Generating MCA union dependency manifests..."
node scripts/gen-mca-union-deps.mjs

echo "==> Building mca-runtime image..."
docker build -t "$RUNTIME_REPO/mca-runtime:latest" $LABEL_ARGS -f docker/images/mca-runtime/Dockerfile .

echo "==> Building mca-runtime-playwright image..."
docker build -t "$RUNTIME_REPO/mca-runtime-playwright:latest" $LABEL_ARGS -f mcas/mca.teros.browser/docker/Dockerfile .

echo "==> Building mca-runtime-bash image..."
docker build -t "$RUNTIME_REPO/mca-runtime-bash:latest" $LABEL_ARGS -f mcas/mca.teros.bash/docker/Dockerfile .

if [ -n "$WAHA_DOCKER_USERNAME" ] && [ -n "$WAHA_DOCKER_PASSWORD" ]; then
  echo "==> Building mca-runtime-whatsapp image..."
  echo "$WAHA_DOCKER_PASSWORD" | docker login -u "$WAHA_DOCKER_USERNAME" --password-stdin
  docker build -t "$RUNTIME_REPO/mca-runtime-whatsapp:latest" $LABEL_ARGS -f mcas/mca.whatsapp/docker/Dockerfile .
  docker logout
else
  echo "==> Skipping mca-runtime-whatsapp (set WAHA_DOCKER_USERNAME/WAHA_DOCKER_PASSWORD to build it)"
fi

echo "==> Done. Run 'docker compose up' to start the stack."
