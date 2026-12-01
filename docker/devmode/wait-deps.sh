#!/bin/sh
# Developer Mode: ask the web service to prepare the source copy and wait for it
# (DEVM-REQ-18, DEVM-REQ-19).
#
# Preparing = install the dependencies when the declared ones changed since the
# last install, then compile the shared packages for the web app. Writes the
# request to <state>/prepare-request and waits until <state>/prepared says
# "<hash> ok" or "<hash> failed".
#
# Exit 0 when ready, 1 when the install failed, 2 when it did not answer in time.
# Prints the reason on failure.
set -eu
ST=${DEVMODE_STATE_DIR:-/devmode/state}
LIMIT=${DEVMODE_PREPARE_LIMIT:-1800}
hash=$(sh /devmode/bin/deps-hash.sh /app)
# The backend and the container agent ask at the same time: one temporary file each.
printf '%s\n' "$hash" > "$ST/prepare-request.$$.tmp"
mv "$ST/prepare-request.$$.tmp" "$ST/prepare-request"
echo "[devmode] waiting for the source copy to be prepared ($hash)"
t=0
while [ "$t" -lt "$LIMIT" ]; do
  case "$(cat "$ST/prepared" 2>/dev/null || true)" in
    "$hash ok") echo "[devmode] source copy prepared"; exit 0 ;;
    "$hash failed") echo "the dependencies could not be installed (see the frontend service log)"; exit 1 ;;
  esac
  sleep 1
  t=$((t + 1))
done
echo "the dependencies were not ready after ${LIMIT}s"
exit 2
