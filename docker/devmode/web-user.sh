#!/bin/sh
# Developer Mode web service, as the person who installed Teros.
#
# Prepares the source copy when asked (<state>/prepare-request, written by
# wait-deps.sh on every start of the backend and the container agent):
#   - installs the dependencies with pnpm when the declared ones changed since
#     the last good install (DEVM-REQ-18); a hash that already failed is not
#     retried until the files change (a way back changes them);
#   - compiles the shared packages, so a change to them reaches the web app
#     (DEVM-REQ-19; the backend runs them from their sources);
#   - answers in <state>/prepared: "<hash> ok" or "<hash> failed".
# Runs the Expo dev server from the source copy with live reload on 8081
# (DEVM-REQ-4, DEVM-REQ-19) and starts it again whenever the dependencies in the
# copy change, whoever installed them (this service, or an agent running pnpm
# through Teros Remote): a running Metro keeps its old file map and every bundle
# fails until it starts again.
ST=${DEVMODE_STATE_DIR:-/devmode/state}
export HOME=/tmp/devmode-home
export pnpm_config_store_dir=/pnpm-store
cd /app || exit 1
expo_pid=""
expo_deps=""

write_file() {
  cat > "$ST/$1.tmp" && mv "$ST/$1.tmp" "$ST/$1"
}

# What pnpm writes at the end of every install or add.
deps_stamp() {
  cksum node_modules/.modules.yaml 2>/dev/null
}

start_expo() {
  expo_deps=$(deps_stamp)
  (cd packages/app && exec ../../node_modules/.bin/expo start --web --port 8081) &
  expo_pid=$!
  echo "[web] Expo dev server started (pid $expo_pid)"
}

stop_expo() {
  [ -n "$expo_pid" ] || return 0
  kill "$expo_pid" 2>/dev/null
  wait "$expo_pid" 2>/dev/null
  expo_pid=""
}

compile_shared() {
  for p in shared core mca-sdk workflows; do
    (cd "packages/$p" && ../../node_modules/.bin/tsc -p . >/dev/null 2>&1) \
      || echo "[web] packages/$p compiled with errors (the files were still written)"
  done
}

# prepare <requested hash>
prepare() {
  requested=$1
  installed=$(cat "$ST/deps-installed" 2>/dev/null)
  if [ "$requested" != "$installed" ] || [ ! -d node_modules ]; then
    if [ "$requested" = "$(cat "$ST/deps-failed" 2>/dev/null)" ]; then
      echo "$requested failed" | write_file prepared
      return
    fi
    echo "[web] installing dependencies ($requested)"
    stop_expo
    if pnpm install --no-frozen-lockfile --config.confirmModulesPurge=false --config.fetchTimeout=600000; then
      # pnpm may have rewritten the lockfile: record the hash the files have now.
      sh /devmode/bin/deps-hash.sh /app | write_file deps-installed
      rm -f "$ST/deps-failed"
    else
      echo "$requested" | write_file deps-failed
      echo "$requested failed" | write_file prepared
      echo "[web] dependency install failed"
      return
    fi
  fi
  compile_shared
  echo "$requested ok" | write_file prepared
  echo "[web] prepared $requested"
}

prepare "$(sh /devmode/bin/deps-hash.sh /app)"
trap 'stop_expo; exit 0' TERM INT
while true; do
  if [ -f "$ST/prepare-request" ]; then
    h=$(cat "$ST/prepare-request")
    rm -f "$ST/prepare-request"
    prepare "$h"
  fi
  if [ -n "$expo_pid" ] && [ "$(deps_stamp)" != "$expo_deps" ]; then
    echo "[web] the dependencies in the source copy changed; starting the dev server again"
    stop_expo
  fi
  if [ -d node_modules/.bin ] && { [ -z "$expo_pid" ] || ! kill -0 "$expo_pid" 2>/dev/null; }; then
    start_expo
  fi
  sleep 1
done
