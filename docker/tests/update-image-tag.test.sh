#!/usr/bin/env bash
# docker/update.sh pins TEROS_IMAGE_TAG in .env to the tag a detached checkout
# moves to, before any image is pulled, and leaves .env alone on a branch.
# Uses a scratch git repo with two tags and a stub docker on the PATH.
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-update-tag.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  exit 1
}

export GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export HOME="$SCRATCH/home"
mkdir -p "$HOME"
git config --global init.defaultBranch main
git config --global advice.detachedHead false

ORIGIN="$SCRATCH/origin"
git init --quiet "$ORIGIN"
echo one > "$ORIGIN/VERSION"
git -C "$ORIGIN" add VERSION
git -C "$ORIGIN" commit --quiet -m one
git -C "$ORIGIN" tag v1.4.10
echo two > "$ORIGIN/VERSION"
git -C "$ORIGIN" commit --quiet -am two
git -C "$ORIGIN" tag v1.4.11

mkdir -p "$SCRATCH/bin"
cat > "$SCRATCH/bin/docker" <<'EOF'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
if [ "$1 ${2:-}" = "compose pull" ]; then
  sed -n 's/^TEROS_IMAGE_TAG=/env-at-pull=/p' .env >> "$STUB_LOG"
  echo "shell-at-pull=${TEROS_IMAGE_TAG:-}" >> "$STUB_LOG"
fi
exit 0
EOF
chmod +x "$SCRATCH/bin/docker"

install_scripts() {
  mkdir -p "$1/docker"
  cp "$ROOT/docker/update.sh" "$1/docker/update.sh"
  cp "$ROOT/docker/ports.sh" "$1/docker/ports.sh"
  mkdir -p "$1/docker/devmode"
  cp "$ROOT/docker/devmode/compose-env.sh" "$1/docker/devmode/compose-env.sh"
  for stub in start.sh pull-runtimes.sh db-ports.sh; do
    printf '#!/bin/sh\necho "%s TEROS_IMAGE_TAG=${TEROS_IMAGE_TAG:-}" >> "$STUB_LOG"\n' "$stub" > "$1/docker/$stub"
  done
  printf '#!/bin/sh\n[ "${1:-}" = name ] && printf teros\nexit 0\n' > "$1/docker/naming.sh"
  chmod +x "$1/docker/"*.sh
}

run_update() {
  : > "$1/log"
  (cd "$1" && env PATH="$SCRATCH/bin:$PATH" STUB_LOG="$1/log" sh ./docker/update.sh) > "$SCRATCH/out" 2>&1
}

DETACHED="$SCRATCH/detached"
git clone --quiet "file://$ORIGIN" "$DETACHED"
git -C "$DETACHED" checkout --quiet v1.4.10
install_scripts "$DETACHED"
printf 'FOO=bar\n# TEROS_IMAGE_TAG=latest\nTEROS_IMAGE_TAG=1.4.10\nCONTAINER_AGENT_TOKEN=abc\n' > "$DETACHED/.env"
grep -qx 'TEROS_IMAGE_TAG=1.4.10' "$DETACHED/.env" || fail "detached: setup .env lacks the old tag"
run_update "$DETACHED" || fail "detached: update.sh exited non-zero"
[ "$(git -C "$DETACHED" describe --tags --exact-match)" = "v1.4.11" ] || fail "detached: checkout did not move to v1.4.11"
expected=$(printf 'FOO=bar\n# TEROS_IMAGE_TAG=latest\nTEROS_IMAGE_TAG=1.4.11\nCONTAINER_AGENT_TOKEN=abc')
[ "$(cat "$DETACHED/.env")" = "$expected" ] || fail "detached: .env is not the old file with only the tag replaced: $(cat "$DETACHED/.env")"
grep -qx 'env-at-pull=1.4.11' "$DETACHED/log" || fail "detached: .env did not have the new tag at docker compose pull"
grep -qx 'shell-at-pull=1.4.11' "$DETACHED/log" || fail "detached: compose pull did not see the new tag"
grep -qx 'pull-runtimes.sh TEROS_IMAGE_TAG=1.4.11' "$DETACHED/log" || fail "detached: pull-runtimes.sh did not get the new tag"
grep -q 'Teros updated to 1.4.11' "$SCRATCH/out" || fail "detached: final message does not name the new version"
[ "$(grep -o '^[a-z-]*\.sh' "$DETACHED/log" | tr '\n' ' ')" = "db-ports.sh pull-runtimes.sh start.sh " ] || fail "detached: expected db-ports.sh, pull-runtimes.sh, start.sh (port check, prepare, up) in that order: $(tr '\n' ' ' < "$DETACHED/log")"
echo "ok - detached checkout replaces TEROS_IMAGE_TAG before the pull"

ADDED="$SCRATCH/added"
git clone --quiet "file://$ORIGIN" "$ADDED"
git -C "$ADDED" checkout --quiet v1.4.10
install_scripts "$ADDED"
printf 'FOO=bar\nCONTAINER_AGENT_TOKEN=abc\n' > "$ADDED/.env"
grep -q '^TEROS_IMAGE_TAG=' "$ADDED/.env" && fail "added: setup .env already has a tag"
run_update "$ADDED" || fail "added: update.sh exited non-zero"
expected=$(printf 'FOO=bar\nCONTAINER_AGENT_TOKEN=abc\nTEROS_IMAGE_TAG=1.4.11')
[ "$(cat "$ADDED/.env")" = "$expected" ] || fail "added: .env should gain only the tag line: $(cat "$ADDED/.env")"
grep -qx 'env-at-pull=1.4.11' "$ADDED/log" || fail "added: .env did not have the new tag at docker compose pull"
echo "ok - detached checkout adds TEROS_IMAGE_TAG when missing"

BRANCH="$SCRATCH/branch"
git clone --quiet "file://$ORIGIN" "$BRANCH"
git -C "$BRANCH" reset --quiet --hard v1.4.10
install_scripts "$BRANCH"
printf 'FOO=bar\nTEROS_IMAGE_TAG=1.4.10\n' > "$BRANCH/.env"
before=$(cat "$BRANCH/.env")
git -C "$BRANCH" symbolic-ref -q HEAD >/dev/null || fail "branch: setup is not on a branch"
run_update "$BRANCH" || fail "branch: update.sh exited non-zero"
[ "$(cat "$BRANCH/.env")" = "$before" ] || fail "branch: .env changed: $(cat "$BRANCH/.env")"
grep -qx 'env-at-pull=1.4.10' "$BRANCH/log" || fail "branch: .env tag at pull is not the untouched one"
grep -q 'Teros updated' "$SCRATCH/out" || fail "branch: no final message"
echo "ok - branch checkout leaves .env alone"

echo "update-image-tag: all passed"
