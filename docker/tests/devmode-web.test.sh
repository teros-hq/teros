#!/usr/bin/env bash
# Developer Mode web service (docker/devmode/web-user.sh): when the dependencies in
# the source copy change while the dev server runs (an agent's `yarn add` through
# Teros Remote), the dev server starts again, so Metro does not keep a stale file
# map and the page keeps building (DEVM-REQ-18, DEVM-REQ-19).
# Runs the real script on a fake copy: its fixed paths are rewritten in a temp
# copy, expo and tsc are stubs.
set -u
unset CDPATH # an exported CDPATH breaks the scripts' relative cd
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
fail() { echo "FAIL: $*"; kill "${pid:-0}" 2>/dev/null; exit 1; }

T=$(mktemp -d)
trap 'kill "${pid:-0}" 2>/dev/null; rm -rf "$T"' EXIT
APP="$T/app" ST="$T/state" BIN="$T/bin"
mkdir -p "$APP/node_modules/.bin" "$APP/packages/app" "$ST" "$BIN"
for p in shared core mca-sdk workflows; do mkdir -p "$APP/packages/$p"; done
printf 'integrity-1' > "$APP/node_modules/.yarn-integrity"
# expo stub: records each start, then runs until killed
printf '#!/bin/sh\necho start >> "%s/expo-starts"\nexec sleep 300\n' "$T" > "$APP/node_modules/.bin/expo"
printf '#!/bin/sh\nexit 0\n' > "$APP/node_modules/.bin/tsc"
printf '#!/bin/sh\necho h1\n' > "$BIN/deps-hash.sh"
chmod +x "$APP/node_modules/.bin/"* "$BIN/deps-hash.sh"
echo h1 > "$ST/deps-installed"
sed -e "s#cd /app#cd $APP#" -e "s#/devmode/bin/#$BIN/#g" "$ROOT/docker/devmode/web-user.sh" > "$T/web-user.sh"

DEVMODE_STATE_DIR="$ST" sh "$T/web-user.sh" > "$T/out" 2>&1 &
pid=$!
starts() { if [ -f "$T/expo-starts" ]; then wc -l < "$T/expo-starts" | tr -d ' '; else echo 0; fi; }
wait_starts() { for _ in $(seq 1 50); do [ "$(starts)" -ge "$1" ] && return 0; sleep 0.2; done; return 1; }

wait_starts 1 || fail "the dev server did not start: $(cat "$T/out")"
sleep 2
[ "$(starts)" = 1 ] || fail "the dev server restarted with no change to the dependencies"

printf 'integrity-2' > "$APP/node_modules/.yarn-integrity"   # what `yarn add` leaves
wait_starts 2 || fail "the dev server kept running after the dependencies changed: $(cat "$T/out")"
grep -q "dependencies in the source copy changed" "$T/out" || fail "the restart is not said in the log"
echo "ok - [DEVM-AC-21] a dependency change in the copy starts the web dev server again, so the page keeps building"
