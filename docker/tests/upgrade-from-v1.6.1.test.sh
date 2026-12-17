#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
FROM=v1.6.1
NEXT=v1.6.2
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-upgrade.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -s "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  [ -s "$SCRATCH/problems" ] && sed 's/^/  ! /' "$SCRATCH/problems"
  exit 1
}

old=$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$FROM^{commit}") \
  || fail "tag $FROM is not in this clone; run: git fetch origin tag $FROM"
common=$(cd "$ROOT" && cd "$(git rev-parse --git-common-dir)" && pwd)
head=$(git -C "$ROOT" rev-parse HEAD)

export GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export HOME="$SCRATCH/home"
mkdir -p "$HOME"
git config --global init.defaultBranch main
git config --global advice.detachedHead false

ORIGIN="$SCRATCH/origin.git"
git init --quiet --bare "$ORIGIN"
echo "$common/objects" > "$ORIGIN/objects/info/alternates"
(
  export GIT_DIR="$ORIGIN" GIT_WORK_TREE="$ROOT" GIT_INDEX_FILE="$SCRATCH/index"
  git read-tree "$head" && git add -A && git write-tree > "$SCRATCH/tree"
) || fail "could not snapshot the working tree"
new=$(GIT_DIR="$ORIGIN" git commit-tree "$(cat "$SCRATCH/tree")" -p "$old" -m next) || fail "could not commit the working tree"
GIT_DIR="$ORIGIN" git update-ref refs/heads/main "$old"
GIT_DIR="$ORIGIN" git update-ref "refs/tags/$FROM" "$old"
GIT_DIR="$ORIGIN" git update-ref "refs/tags/$NEXT" "$new"

mkdir -p "$SCRATCH/bin"
cat > "$SCRATCH/bin/docker" <<'EOF'
#!/bin/sh
call="docker $*"
echo "$call [COMPOSE_FILE=${COMPOSE_FILE:-}]" >> "$STUB_LOG"
bad=0
problem() { echo "$*" >> "$STUB_PROBLEMS"; bad=1; }
[ -f "$OLD_AGENT_MOUNT" ] || problem "the running agent's bind-mount source is missing: $OLD_AGENT_MOUNT (at: $call)"
if [ "${1:-}" = compose ]; then
  files=${COMPOSE_FILE:-}
  [ -z "$files" ] && [ -f .env ] && files=$(sed -n 's/^COMPOSE_FILE=//p' .env | tail -n 1)
  prev=""
  for a in "$@"; do
    case "$prev" in -f|--file) files="$files:$a" ;; esac
    prev=$a
  done
  [ -z "$files" ] && files=docker-compose.yml
  old_ifs=$IFS; IFS=:
  for f in $files; do
    [ -z "$f" ] || [ -f "$f" ] || problem "compose file missing: $f (at: $call)"
  done
  IFS=$old_ifs
fi
prev=""
for a in "$@"; do
  case "$prev" in
    -v|--volume)
      src=${a%%:*}
      case "$src" in /*|./*|../*) [ -e "$src" ] || problem "bind-mount source missing: $src (at: $call)" ;; esac ;;
  esac
  prev=$a
done
[ "$bad" = 0 ] || exit 1
[ "${1:-} ${2:-}" = "compose exec" ] && exit 1
exit 0
EOF
for quiet in ss lsof curl; do printf '#!/bin/sh\nexit 0\n' > "$SCRATCH/bin/$quiet"; done
chmod +x "$SCRATCH/bin/"*

install() {
  dir="$SCRATCH/$1"
  git clone --quiet --shared "$ORIGIN" "$dir" || fail "$1: clone failed"
  git -C "$dir" checkout --quiet "$FROM" || fail "$1: checkout $FROM failed"
  printf 'TEROS_INSTALL=teros\nTEROS_IMAGE_TAG=%s\nCONTAINER_AGENT_TOKEN=abc\n' "${FROM#v}" > "$dir/.env"
  rel=$(sed -n 's/.*{this\.config\.mcaBasePath}\/\([^:]*\):\/entrypoint\.sh.*/\1/p' \
    "$dir/packages/backend/src/services/docker-container-backend.ts" | head -n 1)
  [ -n "$rel" ] || fail "$1: no entrypoint bind mount found in $FROM's container backend"
  OLD_AGENT_MOUNT="$dir/mcas/$rel"
  [ -f "$OLD_AGENT_MOUNT" ] || fail "$1: $FROM itself lacks its agent's mount source"
}

run_update() {
  : > "$SCRATCH/log"; : > "$SCRATCH/problems"
  (cd "$dir" && env -u TEROS_DB_PORTS_DONE TEROS_BACKEND_WAIT=0 PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" STUB_PROBLEMS="$SCRATCH/problems" \
    OLD_AGENT_MOUNT="$OLD_AGENT_MOUNT" sh ./docker/update.sh < /dev/null) > "$SCRATCH/out" 2>&1
}

update() {
  dir="$SCRATCH/$1"
  run_update && fail "$1: $FROM's docker/update.sh exited 0, so it restarted Teros on the new release itself"
  grep -q 'Run the update once more to finish it' "$SCRATCH/out" || fail "$1: $FROM's docker/update.sh stopped without saying to run the update again"
  [ ! -s "$SCRATCH/problems" ] || fail "$1: the update used a path that does not exist"
  [ "$(git -C "$dir" rev-parse HEAD)" = "$new" ] || fail "$1: the install did not move to $NEXT"
  grep -q '^docker compose pull' "$SCRATCH/log" || fail "$1: the update never pulled images"
  run_update || fail "$1: the second run, with this tree's docker/update.sh, exited non-zero"
  [ ! -s "$SCRATCH/problems" ] || fail "$1: the second run used a path that does not exist"
  grep -q '^docker compose .*up' "$SCRATCH/log" || fail "$1: the second run did not restart Teros"
}

install plain
update plain
echo "ok - $FROM updates to this tree with Developer Mode off"

install devmode
(cd "$SCRATCH/devmode" && env PATH="$SCRATCH/bin:$PATH" STUB_LOG=/dev/null STUB_PROBLEMS=/dev/null \
  OLD_AGENT_MOUNT="$OLD_AGENT_MOUNT" sh ./docker/devmode/enable.sh) > "$SCRATCH/out" 2>&1 \
  || fail "devmode: $FROM's enable.sh failed"
[ -f "$SCRATCH/devmode/data/devmode/enabled" ] || fail "devmode: Developer Mode is not on"
update devmode
grep '^docker compose pull' "$SCRATCH/log" | grep -q 'COMPOSE_FILE=docker-compose.yml:.*dev' \
  || fail "devmode: the pull did not run with the Developer Mode overlay"
echo "ok - $FROM updates to this tree with Developer Mode on"

install composefile
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.auth.yml:docker-compose.replset.yml\n' >> "$SCRATCH/composefile/.env"
update composefile
echo "ok - $FROM updates to this tree with COMPOSE_FILE set by hand in .env"

echo "upgrade-from-v1.6.1: all passed"
