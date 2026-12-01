#!/bin/sh
# Developer Mode web service entrypoint (DEVM-REQ-4, DEVM-REQ-18, DEVM-REQ-19).
#
# Runs as root only to add the build tools native modules need and yarn, then
# hands over to web-user.sh as the person who installed Teros, so every file it
# writes in the source copy (node_modules, dist, .expo) belongs to them.
set -eu
apk add -q --no-cache python3 make g++ git su-exec >/dev/null
command -v yarn >/dev/null 2>&1 || npm install -g --silent yarn@1.22.22 >/dev/null 2>&1
mkdir -p /yarn-cache /tmp/devmode-home
chown "$TEROS_DEVMODE_UID:$TEROS_DEVMODE_GID" /yarn-cache /tmp/devmode-home
exec su-exec "$TEROS_DEVMODE_UID:$TEROS_DEVMODE_GID" sh /devmode/bin/web-user.sh
