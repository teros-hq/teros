#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
COMPOSE="$ROOT/docker-compose.yml"

fail() {
  echo "FAIL: $*"
  exit 1
}

block() {
  awk -v want="$1" '
    /^[^[:space:]#]/ { top = $1; sub(/:$/, "", top) }
    /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { name = $1; sub(/:$/, "", name) }
    top == "services" && name == want && !/^[[:space:]]*#/ { print }
  ' "$COMPOSE"
}

for svc in mongodb qdrant; do
  b=$(block "$svc")
  [ -n "$b" ] || fail "service $svc not found"
  printf '%s\n' "$b" | grep -Eq 'labels|TEROS_INSTALL|container_name' && fail "$svc changed: the cloud's deploy runs it from this file and would recreate it"
done
echo "ok - mongodb and qdrant, which the cloud deploy starts from this file, carry no new label, name or variable"

volumes=$(awk '/^volumes:/ { on = 1; next } /^[^[:space:]]/ { on = 0 } on' "$COMPOSE")
printf '%s\n' "$volumes" | grep -q labels && fail "the volumes got labels: Compose would offer to recreate (empty) an existing volume"
echo "ok - the volumes are declared as before (a label would make Compose offer to recreate an existing volume)"

grep -qF 'name: ${TEROS_INSTALL:-teros}_teros-network' "$COMPOSE" || fail "the internal network is not named after the install"
echo "ok - the internal network is <install>_teros-network, teros_teros-network when TEROS_INSTALL is unset"

for svc in backend container-agent; do
  b=$(block "$svc")
  printf '%s\n' "$b" | grep -qF "container_name: \${TEROS_INSTALL:-teros}-$svc" || fail "$svc container name is not <install>-$svc"
  printf '%s\n' "$b" | grep -qF 'TEROS_INSTALL: ${TEROS_INSTALL:-teros}' || fail "$svc does not get TEROS_INSTALL"
  printf '%s\n' "$b" | grep -qF 'ai.teros.install: ${TEROS_INSTALL:-teros}' || fail "$svc has no ownership label"
  printf '%s\n' "$b" | grep -qF 'MCA_CALLBACK_HOST: ${TEROS_INSTALL:-teros}-backend' || fail "$svc does not call back the install's own backend"
done
agent=$(block container-agent)
printf '%s\n' "$agent" | grep -qF 'BACKEND_CONTAINER_NAME: ${TEROS_INSTALL:-teros}-backend' || fail "the agent does not connect the install's own backend to workspace networks"
printf '%s\n' "$agent" | grep -qF 'CONTAINER_AGENT_CONTAINER_NAME: ${TEROS_INSTALL:-teros}-container-agent' || fail "the agent does not connect itself to workspace networks"
block frontend | grep -qF 'ai.teros.install: ${TEROS_INSTALL:-teros}' || fail "frontend has no ownership label"
echo "ok - backend and container-agent are <install>-backend and <install>-container-agent (teros-backend and teros-container-agent by default), labelled, and find each other by those names"

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  cfg=$(cd "$ROOT" && env -u TEROS_INSTALL COMPOSE_FILE=docker-compose.yml CONTAINER_AGENT_TOKEN=x docker compose -p teros config 2>/dev/null)
  if [ -n "$cfg" ]; then
    printf '%s\n' "$cfg" | grep -qx '    name: teros_teros-network' || fail "unset TEROS_INSTALL: network is not teros_teros-network"
    printf '%s\n' "$cfg" | grep -qx '    container_name: teros-backend' || fail "unset TEROS_INSTALL: backend is not teros-backend"
    echo "ok - docker compose config without TEROS_INSTALL gives today's names"
  fi
fi
echo "compose-naming: all passed"
