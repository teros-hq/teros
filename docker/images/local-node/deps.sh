#!/bin/sh
# The `deps` service of docker/compose/local.yml: installs the Linux
# dependencies of the backend, the Station and the web app into the
# node_modules volumes, then builds the workspace packages they import
# compiled. The install is skipped while pnpm-lock.yaml is the one it last
# installed (a copy kept in the root node_modules volume).
set -e
cd /app

stamp=node_modules/.teros-local-lock
if [ ! -f "$stamp" ] || ! cmp -s pnpm-lock.yaml "$stamp"; then
  echo "[deps] installing (pnpm-lock.yaml changed or first start)"
  pnpm install --frozen-lockfile \
    --filter teros \
    --filter '@teros/backend...' \
    --filter '@teros/agent-apps-station...' \
    --filter '@teros/app...'
  cp pnpm-lock.yaml "$stamp"
else
  echo "[deps] up to date"
fi

for p in shared core mca-sdk workflows; do
  if [ ! -d "packages/$p/dist" ]; then
    echo "[deps] building @teros/$p"
    pnpm --filter "@teros/$p" build
  fi
done
echo "[deps] ready"
