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
if [ "$1 ${2:-}" = "compose exec" ]; then
  [ "${STUB_MONGO_AUTH:-0}" = 1 ]; exit $?
fi
if [ "$1 ${2:-}" = "compose pull" ]; then
  [ "${STUB_COMPOSE_PULL_FAIL:-0}" = 1 ] && exit 1
  sed -n 's/^TEROS_IMAGE_TAG=/env-at-pull=/p' .env >> "$STUB_LOG"
  echo "shell-at-pull=${TEROS_IMAGE_TAG:-}" >> "$STUB_LOG"
fi
exit 0
EOF
chmod +x "$SCRATCH/bin/docker"
cat > "$SCRATCH/bin/curl" <<'STUB'
#!/bin/sh
echo "curl $*" >> "$STUB_LOG"
[ "${STUB_BACKEND_DOWN:-0}" = 1 ] && exit 7
exit 0
STUB
chmod +x "$SCRATCH/bin/curl"

install_scripts() {
  mkdir -p "$1/docker"
  cp "$ROOT/docker/update.sh" "$1/docker/update.sh"
  cp "$ROOT/docker/ports.sh" "$1/docker/ports.sh"
  mkdir -p "$1/docker/devmode"
  cp "$ROOT/docker/devmode/compose-env.sh" "$1/docker/devmode/compose-env.sh"
  for stub in start.sh pull-runtimes.sh db-ports.sh; do
    printf '#!/bin/sh\necho "%s$*" TEROS_IMAGE_TAG=${TEROS_IMAGE_TAG:-} >> "$STUB_LOG"\n' "$stub " > "$1/docker/$stub"
  done
  printf '#!/bin/sh\n[ "${1:-}" = name ] && printf teros\nexit 0\n' > "$1/docker/naming.sh"
  mkdir -p "$1/scripts/security"
  printf '#!/bin/sh\necho mongo-create-users >> "$STUB_LOG"\n[ "${STUB_GRANT_FAIL:-0}" = 1 ] && exit 1\nexit 0\n' > "$1/scripts/security/mongo-create-users.sh"
  chmod +x "$1/docker/"*.sh
}

backend_down=0 mongo_auth=0 grant_fail=0
run_update() {
  : > "$1/log"
  (cd "$1" && env TEROS_BACKEND_WAIT=0 STUB_BACKEND_DOWN="$backend_down" STUB_MONGO_AUTH="$mongo_auth" STUB_GRANT_FAIL="$grant_fail" PATH="$SCRATCH/bin:$PATH" STUB_LOG="$1/log" sh ./docker/update.sh) > "$SCRATCH/out" 2>&1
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
grep -qx 'pull-runtimes.sh --pull TEROS_IMAGE_TAG=1.4.11' "$DETACHED/log" || fail "detached: pull-runtimes.sh did not get the new tag"
grep -q 'Teros updated to 1.4.11' "$SCRATCH/out" || fail "detached: final message does not name the new version"
[ "$(grep -oE '^([a-z-]+\.sh( --pull| --switch)?|curl)' "$DETACHED/log" | tr '\n' ' ')" = "db-ports.sh pull-runtimes.sh --pull start.sh curl pull-runtimes.sh --switch " ] || fail "detached: expected port check, runtimes pulled, up, backend answers, runtimes switched, in that order: $(tr '\n' ' ' < "$DETACHED/log")"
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

STOPPED="$SCRATCH/stopped"
git clone --quiet "file://$ORIGIN" "$STOPPED"
git -C "$STOPPED" checkout --quiet v1.4.10
install_scripts "$STOPPED"
printf 'TEROS_IMAGE_TAG=1.4.10\n' > "$STOPPED/.env"
backend_down=1; run_update "$STOPPED"; code=$?; backend_down=0; [ "$code" = 0 ] && fail "stopped: update.sh exited 0 with a backend that never answered"
grep -q '^pull-runtimes.sh --pull ' "$STOPPED/log" || fail "stopped: the new runtimes were not downloaded"
grep -q '^pull-runtimes.sh --switch' "$STOPPED/log" && fail "stopped: the runtimes were switched although the new backend never answered"
grep -q 'the app runtimes were not switched' "$SCRATCH/out" || fail "stopped: no message says the runtimes were kept"
grep -q 'Teros updated' "$SCRATCH/out" && fail "stopped: says it updated"
echo "ok - an update whose backend never answers keeps the running runtimes"

grep -q mongo-create-users "$DETACHED/log" && fail "detached: granted Mongo roles on an install without Mongo auth"

AUTH="$SCRATCH/auth"
git clone --quiet "file://$ORIGIN" "$AUTH"
git -C "$AUTH" checkout --quiet v1.4.10
install_scripts "$AUTH"
printf 'TEROS_IMAGE_TAG=1.4.10\n' > "$AUTH/.env"
mongo_auth=1; run_update "$AUTH"; code=$?; mongo_auth=0
[ "$code" = 0 ] || fail "auth: update.sh exited non-zero"
[ "$(grep -oE '^(mongo-create-users|start\.sh)' "$AUTH/log" | tr '\n' ' ')" = "mongo-create-users start.sh " ] || fail "auth: expected the roles granted once, before start.sh: $(tr '\n' ' ' < "$AUTH/log")"
echo "ok - an update of a Mongo auth install grants the roles before it restarts"

: > "$AUTH/log"
mongo_auth=1; grant_fail=1; run_update "$AUTH"; code=$?; mongo_auth=0; grant_fail=0
[ "$code" = 0 ] && fail "grant fails: update.sh exited 0"
grep -q '^start\.sh' "$AUTH/log" && fail "grant fails: restarted anyway"
grep -q 'bash scripts/security/mongo-create-users.sh   then ./docker/update.sh again' "$SCRATCH/out" || fail "grant fails: no exact command in the message"
echo "ok - an update whose roles cannot be granted stops before the restart and names the command"

CF="$SCRATCH/composefile"
git clone --quiet "file://$ORIGIN" "$CF"
git -C "$CF" checkout --quiet v1.4.10
install_scripts "$CF"
printf 'TEROS_IMAGE_TAG=1.4.10\nCOMPOSE_FILE=docker-compose.yml:docker-compose.override.yml\n' > "$CF/.env"
run_update "$CF" || fail "compose file: update.sh exited non-zero"
grep -qx 'COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml' "$CF/.env" || fail "compose file: COMPOSE_FILE changed: $(grep COMPOSE_FILE "$CF/.env")"
grep -q 'services: {}' "$CF/docker-compose.override.yml" || fail "compose file: no stub override before the images were pulled"
grep -q 'Teros updated to 1.4.11' "$SCRATCH/out" || fail "compose file: did not finish"
echo "ok - an update with a COMPOSE_FILE naming a missing override gets the stub and keeps COMPOSE_FILE"

INTENT="$SCRATCH/intent"
git clone --quiet "file://$ORIGIN" "$INTENT"
git -C "$INTENT" checkout --quiet v1.4.10
install_scripts "$INTENT"
printf 'TEROS_IMAGE_TAG=1.4.10\n' > "$INTENT/.env"
: > "$INTENT/log"
(cd "$INTENT" && env TEROS_BACKEND_WAIT=0 STUB_COMPOSE_PULL_FAIL=1 PATH="$SCRATCH/bin:$PATH" STUB_LOG="$INTENT/log" sh ./docker/update.sh) > "$SCRATCH/out" 2>&1 && fail "intent: update.sh exited 0 with a failing pull"
[ "$(cat "$INTENT/.teros-update-pending" 2>/dev/null)" = 1.4.11 ] || fail "intent: an update that stopped at the pull left no pending update of 1.4.11"
cp "$ROOT/docker/start.sh" "$INTENT/docker/start-real.sh"
(cd "$INTENT" && env -u TEROS_UPDATE_FINISHING PATH="$SCRATCH/bin:$PATH" STUB_LOG="$INTENT/log" sh ./docker/start-real.sh) > "$SCRATCH/out" 2>&1 && fail "intent: start.sh started a half-finished update"
grep -q 'The update to Teros 1.4.11 is not finished' "$SCRATCH/out" || fail "intent: start.sh did not say the update is not finished"
echo "ok - [UPD-AC-48] update.sh records the update before it moves the folder, so start.sh refuses after a pull that fails"

RC_ORIGIN="$SCRATCH/rc-origin"
git init --quiet "$RC_ORIGIN"
for t in v1.4.10 v1.4.11-rc.2 v1.4.11 v1.4.12-rc.1; do
  echo "$t" > "$RC_ORIGIN/VERSION"
  git -C "$RC_ORIGIN" add VERSION
  git -C "$RC_ORIGIN" commit --quiet -m "$t"
  git -C "$RC_ORIGIN" tag "$t"
done
[ "$(git -C "$RC_ORIGIN" tag -l 'v*' --sort=-v:refname | head -n 1)" = v1.4.12-rc.1 ] || fail "rc setup: git does not sort the rc first"
[ "$(git -C "$RC_ORIGIN" tag -l 'v1.4.11*' --sort=-v:refname | head -n 1)" = v1.4.11-rc.2 ] || fail "rc setup: git does not sort the rc above its release"

rc_install() {
  git clone --quiet "file://$RC_ORIGIN" "$1"
  git -C "$1" checkout --quiet "v$2"
  install_scripts "$1"
  printf 'TEROS_IMAGE_TAG=%s\n' "$2" > "$1/.env"
}
rc_update() {
  : > "$1/log"
  (cd "$1" && env -u TEROS_VERSION TEROS_BACKEND_WAIT=0 ${2:+TEROS_VERSION=$2} PATH="$SCRATCH/bin:$PATH" STUB_LOG="$1/log" sh ./docker/update.sh) > "$SCRATCH/out" 2>&1
}

RC1="$SCRATCH/rc-beside"
rc_install "$RC1" 1.4.10
rc_update "$RC1" || fail "rc beside the release: update.sh exited non-zero"
[ "$(cat "$RC1/VERSION")" = v1.4.11 ] || fail "rc: update.sh moved to $(cat "$RC1/VERSION"), not to the release v1.4.11"
grep -qx 'TEROS_IMAGE_TAG=1.4.11' "$RC1/.env" || fail "rc: .env is not pinned to 1.4.11: $(cat "$RC1/.env")"
grep -q 'Teros updated to 1.4.11' "$SCRATCH/out" || fail "rc: did not finish on 1.4.11"
echo "ok - [UPD-AC-49] an update takes the latest release, not an rc beside it or an rc newer than it"

RC2="$SCRATCH/rc-named"
rc_install "$RC2" 1.4.10
rc_update "$RC2" 1.4.12-rc.1 || fail "TEROS_VERSION names an rc: update.sh exited non-zero"
[ "$(cat "$RC2/VERSION")" = v1.4.12-rc.1 ] || fail "TEROS_VERSION=1.4.12-rc.1 moved to $(cat "$RC2/VERSION")"
grep -qx 'TEROS_IMAGE_TAG=1.4.12-rc.1' "$RC2/.env" || fail "TEROS_VERSION=1.4.12-rc.1: .env is not pinned to it"
echo "ok - [UPD-AC-49] TEROS_VERSION naming a pre-release moves to it"

rc_update "$RC2"; code=$?
[ "$code" = 0 ] || fail "on a newer pre-release: update.sh exited non-zero"
[ "$(cat "$RC2/VERSION")" = v1.4.12-rc.1 ] || fail "on 1.4.12-rc.1, update.sh went back to $(cat "$RC2/VERSION")"
grep -qx 'TEROS_IMAGE_TAG=1.4.12-rc.1' "$RC2/.env" || fail "on 1.4.12-rc.1, .env changed: $(cat "$RC2/.env")"
grep -q '^start\.sh' "$RC2/log" && fail "on 1.4.12-rc.1, update.sh restarted Teros"
grep -q 'newer than the latest release 1.4.11, so nothing was changed' "$SCRATCH/out" || fail "on 1.4.12-rc.1, no message says why nothing changed"
echo "ok - [UPD-AC-49] an install on a pre-release newer than the latest release is not moved back"

rc_update "$RC1" 9.9.9; code=$?
[ "$code" = 0 ] && fail "TEROS_VERSION=9.9.9, not a tag: update.sh exited 0"
[ "$(cat "$RC1/VERSION")" = v1.4.11 ] || fail "TEROS_VERSION=9.9.9 moved the install"
grep -q 'TEROS_VERSION=9.9.9 is not a version on origin; nothing was changed' "$SCRATCH/out" || fail "TEROS_VERSION=9.9.9: no message"
echo "ok - [UPD-AC-49] TEROS_VERSION naming no tag changes nothing"

echo "update-image-tag: all passed"
