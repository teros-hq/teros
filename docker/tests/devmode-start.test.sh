#!/usr/bin/env bash
# Developer Mode start wrapper (docker/devmode/start.sh): every step of the backend's
# start runs the shared packages from the source copy (DEVM-REQ-4).
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
START="$ROOT/docker/devmode/start.sh"
fail() { echo "FAIL: $*"; exit 1; }

line=$(grep -E "yarn sync" "$START" | grep -v '^\s*#') || fail "start.sh does not run yarn sync"
case $line in
  *"NODE_OPTIONS=--conditions=bun yarn sync"*) ;;
  *) fail "the catalogue sync does not run with --conditions=bun: $line" ;;
esac
case $line in
  *"--conditions=bun\" tsx src/index.ts"*) ;;
  *) fail "the backend does not run with --conditions=bun: $line" ;;
esac
echo "ok - [DEVM-AC-4] the catalogue sync and the backend both run the shared packages from the source copy"
