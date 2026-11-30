#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/teros-naming.XXXXXX")" && pwd -P)
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  [ -f "$SCRATCH/log" ] && sed 's/^/  log | /' "$SCRATCH/log"
  exit 1
}

mkdir -p "$SCRATCH/bin"
cat > "$SCRATCH/bin/docker" <<'EOF'
#!/bin/bash
W=$WORLD
echo "docker $*" >> "$STUB_LOG"
touch "$W/containers" "$W/volumes" "$W/networks" "$W/images"
match_container() {
  local line=$1 f name labels
  name=${line%%|*}
  labels=$(printf '%s' "$line" | cut -d'|' -f2)
  for f in "${FILTERS[@]}"; do
    case "$f" in
      name=*) printf '%s' "$name" | grep -Eq -- "${f#name=}" || return 1 ;;
      label=*=*) case ",$labels," in *",${f#label=},"*) ;; *) return 1 ;; esac ;;
      label=*) case ",$labels," in *",${f#label=}="*) ;; *) return 1 ;; esac ;;
    esac
  done
  return 0
}
FILTERS=()
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --filter ] && FILTERS+=("${args[$((i + 1))]}")
done
case "$1 $2" in
  "container inspect")
    name=${!#}
    line=$(grep "^$name|" "$W/containers") || exit 1
    case "$*" in *ai.teros.install*) printf '%s' "$line" | cut -d'|' -f2 | tr ',' '\n' | sed -n 's/^ai.teros.install=//p' ;; esac
    exit 0 ;;
  "ps -aq"|"ps -a")
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      match_container "$line" && echo "${line%%|*}"
    done < "$W/containers"
    exit 0 ;;
  "volume inspect") grep -qx "${!#}" "$W/volumes"; exit ;;
  "volume ls") exit 0 ;;
  "network ls") cat "$W/networks"; exit 0 ;;
  "image ls")
    for f in "${FILTERS[@]}"; do
      case "$f" in reference=*) pat=${f#reference=}; pat=${pat%%/*}; grep "^$pat/" "$W/images" ;; esac
    done
    exit 0 ;;
  "image inspect") grep -qx "${!#}" "$W/images"; exit ;;
  "rm -f") grep -v "^$3|" "$W/containers" > "$W/c.tmp"; mv "$W/c.tmp" "$W/containers"; exit 0 ;;
esac
if [ "$1" = inspect ]; then
  name=${!#}
  line=$(grep "^$name|" "$W/containers") || exit 1
  case "$*" in
    *Mounts*) printf '%s' "$line" | cut -d'|' -f3 | tr ',' '\n' ;;
    *Networks*) printf '%s' "$line" | cut -d'|' -f4 | tr ',' '\n' ;;
    *Config.Image*) printf '%s' "$line" | cut -d'|' -f5 ;;
    *com.docker.compose.project*) printf '%s' "$line" | cut -d'|' -f2 | tr ',' '\n' | sed -n 's/^com.docker.compose.project=//p' ;;
    *ai.teros.install*) printf '%s' "$line" | cut -d'|' -f2 | tr ',' '\n' | sed -n 's/^ai.teros.install=//p' ;;
  esac
  exit 0
fi
exit 0
EOF
chmod +x "$SCRATCH/bin/docker"

new_world() {
  W="$SCRATCH/case-$1"
  rm -rf "$W"
  mkdir -p "$W/world" "$W/teros/docker"
  cp "$ROOT/docker/naming.sh" "$W/teros/docker/naming.sh"
  printf 'CONTAINER_AGENT_TOKEN=abc\n' > "$W/teros/.env"
  : > "$SCRATCH/log"
}

run_naming() {
  (cd "$W/teros" && env PATH="$SCRATCH/bin:$PATH" WORLD="$W/world" STUB_LOG="$SCRATCH/log" sh ./docker/naming.sh "$@") > "$SCRATCH/out" 2>&1
}

env_of() { sed -n "s/^$1=//p" "$W/teros/.env" | tail -n 1; }
removed_anything() { grep -Eq '^docker (rm|network rm|volume rm|image rm)' "$SCRATCH/log"; }

new_world clean
run_naming ensure || fail "clean: exit code"
[ "$(env_of TEROS_INSTALL)" = teros ] || fail "clean: not named teros: $(cat "$W/teros/.env")"
[ "$(env_of COMPOSE_PROJECT_NAME)" = teros ] || fail "clean: Compose project is not teros"
[ ! -s "$SCRATCH/out" ] || fail "clean: said something although nothing was in the way"
[ "$(cd "$W/teros" && env PATH="$SCRATCH/bin:$PATH" WORLD="$W/world" STUB_LOG="$SCRATCH/log" sh ./docker/naming.sh app-prefix)" = "" ] || fail "clean: app containers get a prefix"
echo "ok - with nothing in the way the install is named teros, as today"

new_world taken
printf 'teros-backend|com.docker.compose.project=teros|\n' > "$W/world/containers"
printf 'teros_mongodb_data\n' > "$W/world/volumes"
run_naming ensure || fail "taken: exit code"
[ "$(env_of TEROS_INSTALL)" = teros-2 ] || fail "taken: not named teros-2: $(cat "$W/teros/.env")"
[ "$(env_of COMPOSE_PROJECT_NAME)" = teros-2 ] || fail "taken: Compose project is not teros-2"
[ "$(wc -l < "$SCRATCH/out" | tr -d ' ')" = 1 ] || fail "taken: not exactly one line"
grep -qx 'The name teros-backend is taken by a container, so this Teros is named teros-2.' "$SCRATCH/out" || fail "taken: the line does not say what and why"
removed_anything && fail "taken: removed something"
[ "$(cd "$W/teros" && env PATH="$SCRATCH/bin:$PATH" WORLD="$W/world" STUB_LOG="$SCRATCH/log" sh ./docker/naming.sh app-prefix)" = "teros-2-" ] || fail "taken: app containers have no prefix of their own"
echo "ok - a container named teros-backend that is not ours: named teros-2, said in one line, nothing touched"

new_world next
printf 'teros-backend|com.docker.compose.project=teros|\n' > "$W/world/containers"
printf 'teros-2_ws_abc\n' > "$W/world/networks"
run_naming ensure || fail "next: exit code"
[ "$(env_of TEROS_INSTALL)" = teros-3 ] || fail "next: not named teros-3: $(cat "$W/teros/.env")"
echo "ok - teros and teros-2 in use: named teros-3"

for clash in 'image:teros/mca-runtime:latest' 'container:mca-teros-stranger||' 'container:teros-svc-whisper|ai.teros.local-service=whisper|' 'network:teros_egress' 'volume:teros_qdrant_data'; do
  new_world "one-$RANDOM"
  kind=${clash%%:*}
  value=${clash#*:}
  case "$kind" in
    image) printf '%s\n' "$value" > "$W/world/images" ;;
    container) printf '%s\n' "$value" > "$W/world/containers" ;;
    network) printf '%s\n' "$value" > "$W/world/networks" ;;
    volume) printf '%s\n' "$value" > "$W/world/volumes" ;;
  esac
  run_naming ensure || fail "$clash: exit code"
  [ "$(env_of TEROS_INSTALL)" = teros-2 ] || fail "$clash: a $kind with Teros's name did not move this install to teros-2"
  removed_anything && fail "$clash: removed something"
done
echo "ok - a runtime image, an app container, a local service, a network or a volume with Teros's names each move the install to teros-2"

new_world kept
printf 'TEROS_INSTALL=teros-7\n' >> "$W/teros/.env"
printf 'teros-backend|com.docker.compose.project=teros|\n' > "$W/world/containers"
run_naming ensure || fail "kept: exit code"
[ "$(env_of TEROS_INSTALL)" = teros-7 ] || fail "kept: the saved name changed"
[ "$(env_of COMPOSE_PROJECT_NAME)" = teros-7 ] || fail "kept: the Compose project does not follow the saved name"
[ ! -s "$SCRATCH/out" ] || fail "kept: said something on a re-run"
echo "ok - a saved name is kept on every later run"

new_world legacy
mkdir -p "$W/teros/.secrets/system"
echo '{ "masterKey": "x" }' > "$W/teros/.secrets/system/encryption.json"
mv "$W/teros" "$W/.teros"
mkdir -p "$W/teros"
mv "$W/.teros" "$W/teros/.teros"
legacy_dir="$W/teros/.teros"
printf 'teros_mongodb_data\n' > "$W/world/volumes"
printf 'mca-teros-bash-1234||%s/mcas/mca.teros.bash|teros_egress\nmca-teros-other||/home/alice/else/mcas\nteros-backend|com.docker.compose.project=teros,com.docker.compose.project.working_dir=%s||teros_teros-network|ghcr.io/teros-hq/teros-backend:1.4.17\n' "$legacy_dir" "$legacy_dir" > "$W/world/containers"
(cd "$legacy_dir" && env PATH="$SCRATCH/bin:$PATH" WORLD="$W/world" STUB_LOG="$SCRATCH/log" sh ./docker/naming.sh ensure) > "$SCRATCH/out" 2>&1 || fail "legacy: exit code"
[ "$(sed -n 's/^TEROS_INSTALL=//p' "$legacy_dir/.env")" = teros ] || fail "legacy: an install of an earlier version is not recognised as teros: $(cat "$legacy_dir/.env")"
grep -q '^mca-teros-other|' "$W/world/containers" || fail "legacy: removed a container that mounts nothing of this install"
grep -q '^mca-teros-bash-1234|' "$W/world/containers" && fail "legacy: kept an unlabelled app container of the earlier version"
grep -q 'Stopped 1 app container' "$SCRATCH/out" || fail "legacy: does not say it stopped the earlier app container"
grep -qx 'docker network rm teros_egress' "$SCRATCH/log" || fail "legacy: the egress network its own app container was on is not recreated with a label"
grep -qx 'ghcr.io/teros-hq/teros-backend:1.4.17' "$legacy_dir/.teros-images" || fail "legacy: the image its own backend ran is not recorded as its own"
echo "ok - an install of an earlier version keeps its name and data; only its own app containers (they mount its folder) are restarted, labelled"

echo "naming: all passed"
