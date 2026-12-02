#!/bin/sh
# Developer Mode Teros Remote, as the person who installed Teros
# (DEVM-REQ-22, DEVM-REQ-23, DEVM-REQ-11).
#
#   - gets the verified Teros Remote program (remote-binary.sh);
#   - pairs it with this install: limited to the source copy (--root), bash on,
#     tunnel to the backend over the compose network. The key is created once and
#     kept in the service's own config folder (TEROS_REMOTE_CONFIG_DIR), never on
#     the host's Teros Remote;
#   - hands the key to the backend in <remote dir>/key (0600), which installs the
#     Teros Remote app in the admin's Private workspace with it
#     (packages/backend/src/services/devmode/remote-pairing.ts);
#   - runs the daemon in the foreground.
set -eu
R=${DEVMODE_REMOTE_DIR:-/devmode/remote}
SRC=${TEROS_DEVMODE_SOURCE:?TEROS_DEVMODE_SOURCE is the source copy}
SERVER=${TEROS_REMOTE_SERVER:-ws://backend:3000/ws/remote}
export HOME=/tmp/devmode-home
export pnpm_config_store_dir=/pnpm-store
export TEROS_REMOTE_CONFIG_DIR="$R/config"

# shellcheck disable=SC1091 # copied next to this script by enable.sh
. /devmode/bin/remote-binary.sh
BIN=$(remote_binary "$R/bin") || exit 1

# Git as the agents will use it on the source copy.
git config --global --add safe.directory "$SRC"
git config --global user.name >/dev/null 2>&1 || git config --global user.name "Teros Developer Mode"
git config --global user.email >/dev/null 2>&1 || git config --global user.email "developer-mode@teros.local"

# Without --new-key the key is reused, so the pairing survives every restart;
# server, root and bash are written again each time.
"$BIN" pair --server "$SERVER" --name "${TEROS_REMOTE_NAME:-teros-source}" \
  --root "$SRC" --exec --no-wait > /dev/null

# shellcheck disable=SC2016 # JavaScript, not shell
node -e '
  const fs = require("fs")
  const [config, out] = process.argv.slice(1)
  const key = JSON.parse(fs.readFileSync(config, "utf8")).key
  if (typeof key !== "string" || key.length === 0) process.exit(3)
  fs.writeFileSync(out + ".tmp", key, { mode: 0o600 })
  fs.renameSync(out + ".tmp", out)
' "$TEROS_REMOTE_CONFIG_DIR/config.json" "$R/key"
echo "[remote] paired with this install, limited to $SRC"

exec "$BIN" start
