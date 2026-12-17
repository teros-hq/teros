#!/bin/sh
# Keep MongoDB and Qdrant off the host on a self-hosted install.
#
# The backend reaches both over the compose network, so this writes an
# untracked, git-ignored docker-compose.override.yml that resets their ports.
# TEROS_PUBLISH_DB_PORTS=1 in .env publishes them on 127.0.0.1 at TEROS_MONGODB_PORT
# and TEROS_QDRANT_PORT (10010 and 10012, written to .env when missing). A Compose
# older than 2.19 cannot apply the override: the ports stay published and this
# says so in one line. Never runs on the cloud (TEROS_EDITION=cloud), and leaves
# a docker-compose.override.yml written by someone else alone.
set -eu
cd "$(dirname "$0")/.."

[ "${TEROS_DB_PORTS_DONE:-}" = 1 ] && exit 0

. ./docker/ports.sh
. ./docker/devmode/compose-env.sh
OVERRIDE=docker-compose.override.yml

env_value() {
  eval "val=\${$1:-}"
  if [ -n "$val" ]; then
    printf '%s' "$val"
    return 0
  fi
  [ -f .env ] || return 0
  raw=$(sed -n "s/^$1=//p" .env | tail -n 1)
  raw=$(printf '%s' "$raw" | sed 's/^[[:space:]]*//')
  case "$raw" in
    \"*) printf '%s' "$raw" | sed 's/^"\([^"]*\)".*/\1/' ;;
    \'*) printf '%s' "$raw" | sed "s/^'\([^']*\)'.*/\1/" ;;
    *) printf '%s' "$raw" | sed 's/[[:space:]]#.*$//; s/[[:space:]]*$//' ;;
  esac
}

override_text() {
  printf 'services:\n  mongodb:\n    ports: !reset []\n  qdrant:\n    ports: !reset []\n'
}

hides_ports() {
  [ -f "$OVERRIDE" ] && [ "$(cat "$OVERRIDE")" = "$(override_text)" ]
}

is_ours() {
  hides_ports || override_is_stub "$OVERRIDE"
}

put_stub() {
  printf '%s\n' "$TEROS_OVERRIDE_STUB" > "$OVERRIDE.tmp"
  mv "$OVERRIDE.tmp" "$OVERRIDE"
}

remove_ours() {
  if hides_ports; then
    put_stub
    return 0
  fi
  return 1
}

compose_config() {
  devmode_compose_env
  CONTAINER_AGENT_TOKEN=${CONTAINER_AGENT_TOKEN:-unused} docker compose config 2>/dev/null
}

ports_hidden() {
  cfg=$(compose_config) || return 1
  ! printf '%s\n' "$cfg" | grep -Eq "$PUBLISHED"
}

ensure_override_stub
command -v docker >/dev/null 2>&1 || exit 0

tree_default_edition() {
  sed -n "s/^export const DEFAULT_TEROS_EDITION[^=]*= *'\([a-z-]*\)'.*/\1/p" packages/shared/src/edition-default.ts 2>/dev/null
}

case "$(env_value TEROS_EDITION | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
  self-hosted | selfhosted | oss) ;;
  cloud)
    remove_ours || true
    exit 0
    ;;
  *)
    if [ "$(tree_default_edition)" = cloud ]; then
      remove_ours || true
      exit 0
    fi
    ;;
esac

if [ -f .env ]; then
  [ -s .env ] && [ -n "$(tail -c 1 .env)" ] && echo >> .env
  [ -n "$(env_value TEROS_MONGODB_PORT)" ] || echo "TEROS_MONGODB_PORT=$TEROS_DEFAULT_MONGODB_PORT" >> .env
  [ -n "$(env_value TEROS_QDRANT_PORT)" ] || echo "TEROS_QDRANT_PORT=$TEROS_DEFAULT_QDRANT_PORT" >> .env
fi
MP=$(env_value TEROS_MONGODB_PORT)
QP=$(env_value TEROS_QDRANT_PORT)
MP=${MP:-27017}
QP=${QP:-6333}
PUBLISHED="^[[:space:]]*published:[[:space:]]*\"?(27017|6333|$MP|$QP)\"?[[:space:]]*\$"

case "$(env_value TEROS_PUBLISH_DB_PORTS)" in
  1 | true | yes | on)
    if remove_ours; then
      echo "MongoDB and Qdrant are published again on 127.0.0.1:$MP and 127.0.0.1:$QP (TEROS_PUBLISH_DB_PORTS=1 in .env)."
    fi
    exit 0
    ;;
esac

if [ -f "$OVERRIDE" ] && ! is_ours; then
  exit 0
fi

had=0
hides_ports && had=1
override_text > "$OVERRIDE.tmp"
mv "$OVERRIDE.tmp" "$OVERRIDE"

if ports_hidden; then
  if [ "$had" -eq 0 ]; then
    echo "MongoDB and Qdrant are no longer published on the host; set TEROS_PUBLISH_DB_PORTS=1 in .env to reach them on 127.0.0.1:$MP and 127.0.0.1:$QP."
  fi
  exit 0
fi

put_stub
if compose_config >/dev/null; then
  version=$(docker compose version --short 2>/dev/null || echo unknown)
  echo "Docker Compose $version could not apply $OVERRIDE (it needs 2.19 or newer, and a COMPOSE_FILE in .env must name it), so MongoDB and Qdrant stay published on 127.0.0.1:$MP and 127.0.0.1:$QP."
fi
exit 0
