#!/bin/sh
# Developer Mode Teros Remote service entrypoint (DEVM-REQ-22, DEVM-REQ-11).
#
# Runs as root only to add, on the backend's runtime, what the daemon needs (bash,
# ripgrep) and what agents need on the source copy (git, the build tools native
# modules need, pnpm), then hands over to remote-user.sh as the person who
# installed Teros: the daemon never runs as root and every file it writes in the
# source copy belongs to that person.
set -eu
apk add -q --no-cache bash ripgrep python3 make g++ git su-exec >/dev/null
command -v pnpm >/dev/null 2>&1 || npm install -g --silent pnpm@12.23.0 >/dev/null 2>&1
# The install's data/ is hidden behind an empty tmpfs (docker/compose/dev.yml); put
# back the few files git tracks there, so git status shows no deletion an agent
# could commit. Only the tmpfs is written.
SRC=${TEROS_DEVMODE_SOURCE:?TEROS_DEVMODE_SOURCE is the source copy}
git -C "$SRC" -c safe.directory="$SRC" checkout -- data 2>/dev/null || true
R=${DEVMODE_REMOTE_DIR:-/devmode/remote}
mkdir -p "$R" /pnpm-store /tmp/devmode-home
chown "$TEROS_DEVMODE_UID:$TEROS_DEVMODE_GID" "$R" /pnpm-store /tmp/devmode-home
exec su-exec "$TEROS_DEVMODE_UID:$TEROS_DEVMODE_GID" sh /devmode/bin/remote-user.sh
