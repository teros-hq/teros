#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

LABEL=ai.teros.install
RECORD=.teros-images
DEFAULT=teros

env_file_value() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | tail -n 1 | sed 's/[[:space:]]#.*$//; s/["'\''[:space:]]//g'
}

env_file_set() {
  [ -f .env ] || : > .env
  K=$1 V=$2 awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; done = 0 }
    index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 }; next }
    { print }
    END { if (!done) print k "=" v }' .env > .env.naming.tmp
  cat .env.naming.tmp > .env
  rm -f .env.naming.tmp
}

valid_name() {
  case "$1" in
    "" | *[!a-z0-9_-]* | [!a-z0-9]*) return 1 ;;
  esac
  return 0
}

folder_project() {
  p=$(env_file_value COMPOSE_PROJECT_NAME)
  if [ -z "$p" ]; then
    p=$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-' | sed 's/^[^a-z0-9]*//')
  fi
  printf '%s' "${p:-$DEFAULT}"
}

has_output() {
  [ -n "$("$@" 2>/dev/null </dev/null || true)" ]
}

exists() {
  "$@" >/dev/null 2>&1 </dev/null
}

taken_by() {
  n=$1
  for c in backend container-agent frontend-1 mongodb-1 qdrant-1 svc-whisper; do
    if exists docker container inspect "$n-$c"; then printf '%s|a container' "$n-$c"; return 0; fi
  done
  if has_output docker ps -aq --filter "label=com.docker.compose.project=$n"; then printf '%s|a Compose project' "$n"; return 0; fi
  if has_output docker ps -aq --filter "label=$LABEL=$n"; then printf '%s|containers of another Teros' "$n"; return 0; fi
  for v in mongodb_data mongodb_config qdrant_data; do
    if exists docker volume inspect "${n}_$v"; then printf '%s|a volume' "${n}_$v"; return 0; fi
  done
  if has_output docker volume ls -q --filter "label=com.docker.compose.project=$n"; then printf '%s|volumes of a Compose project' "$n"; return 0; fi
  net=$(docker network ls --format '{{.Name}}' 2>/dev/null </dev/null | grep "^${n}_" | head -n 1 || true)
  if [ -n "$net" ]; then printf '%s|a network' "$net"; return 0; fi
  img=$(docker image ls --format '{{.Repository}}:{{.Tag}}' --filter "reference=$n/*" 2>/dev/null </dev/null | head -n 1 || true)
  if [ -n "$img" ]; then printf '%s|an image' "$img"; return 0; fi
  if [ "$n" = "$DEFAULT" ]; then
    c=$(docker ps -a --format '{{.Names}}' --filter 'name=^mca-' 2>/dev/null </dev/null | head -n 1 || true)
    if [ -n "$c" ]; then printf '%s|a container' "$c"; return 0; fi
    c=$(docker ps -a --format '{{.Names}}' --filter 'label=ai.teros.local-service' 2>/dev/null </dev/null | head -n 1 || true)
    if [ -n "$c" ]; then printf '%s|a container' "$c"; return 0; fi
    c=$(docker ps -a --format '{{.Names}}' --filter 'label=teros.term.stack' 2>/dev/null </dev/null | head -n 1 || true)
    if [ -n "$c" ]; then printf '%s|a container' "$c"; return 0; fi
  fi
  return 1
}

legacy_project() {
  p=$(folder_project)
  valid_name "$p" || return 1
  if has_output docker ps -aq --filter "label=com.docker.compose.project=$p" \
    --filter "label=com.docker.compose.project.working_dir=$PWD"; then
    printf '%s' "$p"
    return 0
  fi
  if [ -s .secrets/system/encryption.json ] && exists docker volume inspect "${p}_mongodb_data"; then
    printf '%s' "$p"
    return 0
  fi
  return 1
}

mounts_here() {
  docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Source}}{{end}}{{end}}' "$1" 2>/dev/null </dev/null \
    | grep -q "^$PWD/"
}

migrate_legacy() {
  p=$1
  nets=""
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=$p" \
      --filter "label=com.docker.compose.project.working_dir=$PWD" 2>/dev/null </dev/null); do
    nets="$nets $(docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$id" 2>/dev/null </dev/null | grep "^${p}_ws_" || true)"
    img=$(docker inspect --format '{{.Config.Image}}' "$id" 2>/dev/null </dev/null || true)
    case "$img" in ghcr.io/teros-hq/*) record "$img" ;; esac
  done
  moved=0
  for id in $(docker ps -aq 2>/dev/null </dev/null); do
    [ -n "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$id" 2>/dev/null </dev/null)" ] && continue
    [ -n "$(docker inspect --format "{{index .Config.Labels \"$LABEL\"}}" "$id" 2>/dev/null </dev/null)" ] && continue
    mounts_here "$id" || continue
    nets="$nets $(docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$id" 2>/dev/null </dev/null | grep -x "${p}_egress" || true)"
    docker rm -f "$id" >/dev/null 2>&1 </dev/null && moved=$((moved + 1))
  done
  for net in $(printf '%s\n' $nets | sort -u); do
    for id in $(docker ps -aq --filter "label=com.docker.compose.project=$p" \
        --filter "label=com.docker.compose.project.working_dir=$PWD" 2>/dev/null </dev/null); do
      docker network disconnect -f "$net" "$id" >/dev/null 2>&1 </dev/null || true
    done
    docker network rm "$net" >/dev/null 2>&1 </dev/null || true
  done
  [ "$moved" -gt 0 ] && echo "Stopped $moved app container(s) started by the earlier version of this Teros; they start again, labelled, when used."
  return 0
}

choose() {
  i=1
  while [ "$i" -le 50 ]; do
    if [ "$i" = 1 ]; then n=$DEFAULT; else n="$DEFAULT-$i"; fi
    if ! taken_by "$n" >/dev/null; then
      printf '%s' "$n"
      return 0
    fi
    i=$((i + 1))
  done
  return 1
}

ensure() {
  [ -f .env ] || return 0
  current=$(env_file_value TEROS_INSTALL)
  if [ -n "$current" ]; then
    valid_name "$current" || { echo "TEROS_INSTALL=$current in .env is not a valid name (lowercase letters, digits, - and _)." >&2; exit 1; }
    [ "$(env_file_value COMPOSE_PROJECT_NAME)" = "$current" ] || env_file_set COMPOSE_PROJECT_NAME "$current"
    return 0
  fi
  command -v docker >/dev/null 2>&1 || return 0
  if p=$(legacy_project); then
    env_file_set TEROS_INSTALL "$p"
    env_file_set COMPOSE_PROJECT_NAME "$p"
    migrate_legacy "$p"
    return 0
  fi
  FIRST_TAKEN=""
  n=$(choose) || { echo "No free name for this Teros: teros and teros-2 to teros-50 are all in use on this Docker." >&2; exit 1; }
  env_file_set TEROS_INSTALL "$n"
  env_file_set COMPOSE_PROJECT_NAME "$n"
  if [ "$n" != "$DEFAULT" ]; then
    FIRST_TAKEN=$(taken_by "$DEFAULT" || true)
    echo "The name ${FIRST_TAKEN%%|*} is taken by ${FIRST_TAKEN#*|}, so this Teros is named $n."
  fi
}

name() {
  ensure >/dev/null
  n=$(env_file_value TEROS_INSTALL)
  printf '%s' "${n:-$DEFAULT}"
}

app_prefix() {
  n=$(name)
  if [ "$n" = "$DEFAULT" ]; then printf ''; else printf '%s-' "$n"; fi
}

record() {
  for ref in "$@"; do
    grep -qxF "$ref" "$RECORD" 2>/dev/null || printf '%s\n' "$ref" >> "$RECORD"
  done
}

runtime() {
  src=$1
  rt=$2
  n=$(name)
  dest="$n/$rt:latest"
  owner=$(docker image inspect --format "{{index .Config.Labels \"$LABEL\"}}" "$dest" 2>/dev/null </dev/null || true)
  if exists docker image inspect "$dest" && [ "$owner" != "$n" ] && [ "$n" != "$DEFAULT" ]; then
    echo "The image $dest exists and is not part of this Teros; it was left alone." >&2
    exit 1
  fi
  printf 'FROM %s\nLABEL %s=%s\n' "$src" "$LABEL" "$n" | docker build -q -t "$dest" - >/dev/null
  prune_dangling
}

prune_dangling() {
  n=$(name)
  for id in $(docker image ls -q --filter dangling=true --filter "label=$LABEL=$n" 2>/dev/null </dev/null); do
    docker image rm "$id" >/dev/null 2>&1 </dev/null || true
  done
}

owned_images() {
  n=$(name)
  docker image ls --filter "label=$LABEL=$n" --format '{{.Repository}}:{{.Tag}}' 2>/dev/null </dev/null | grep -v ':<none>$' || true
  [ -f "$RECORD" ] && cat "$RECORD"
  return 0
}

drop_unused_records() {
  [ -f "$RECORD" ] || return 0
  keep=$(CONTAINER_AGENT_TOKEN=${CONTAINER_AGENT_TOKEN:-unused} docker compose config --images 2>/dev/null </dev/null || true)
  : > "$RECORD.tmp"
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    if printf '%s\n' "$keep" "$@" | grep -qxF "$ref"; then
      printf '%s\n' "$ref" >> "$RECORD.tmp"
    elif ! docker image inspect "$ref" >/dev/null 2>&1 </dev/null; then
      :
    elif ! docker image rm "$ref" >/dev/null 2>&1 </dev/null; then
      printf '%s\n' "$ref" >> "$RECORD.tmp"
    fi
  done < "$RECORD"
  mv "$RECORD.tmp" "$RECORD"
}

cmd=${1:-ensure}
[ $# -gt 0 ] && shift
case "$cmd" in
  ensure) ensure ;;
  name) name ;;
  app-prefix) app_prefix ;;
  record) record "$@" ;;
  runtime) runtime "$@" ;;
  owned-images) owned_images ;;
  drop-unused) drop_unused_records "$@" ;;
  *) echo "usage: sh docker/naming.sh [ensure|name|app-prefix|record <image>...|runtime <source image> <runtime>|owned-images|drop-unused [<image to keep>...]]" >&2; exit 2 ;;
esac
