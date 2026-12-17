#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-update-from-old.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  [ -f "$SCRATCH/log" ] && sed 's/^/  log | /' "$SCRATCH/log"
  exit 1
}

export GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export HOME="$SCRATCH/home"
mkdir -p "$HOME"
git config --global init.defaultBranch main
git config --global advice.detachedHead false

tree() {
  rm -rf "$1/docker" "$1/scripts"
  mkdir -p "$1/docker/devmode" "$1/scripts/security"
  cp "$ROOT/docker/ports.sh" "$1/docker/ports.sh"
  cp "$ROOT/docker/devmode/compose-env.sh" "$1/docker/devmode/compose-env.sh"
  cp "$ROOT/docker/pull-runtimes.sh" "$1/docker/pull-runtimes.sh"
  cp "$2" "$1/docker/update.sh"
  printf '#!/bin/sh\nexit 0\n' > "$1/docker/prepare.sh"
  printf '#!/bin/sh\necho db-ports >> "$STUB_LOG"\nexit 0\n' > "$1/docker/db-ports.sh"
  printf '#!/bin/sh\necho "start.sh $*" >> "$STUB_LOG"\n[ "${STUB_START_FAIL:-0}" = 1 ] && { echo "backend exited 1" >&2; exit 1; }\nexit 0\n' > "$1/docker/start.sh"
  printf '#!/bin/sh\necho "naming $*" >> "$STUB_LOG"\n[ "$1" = name ] && printf teros\nexit 0\n' > "$1/docker/naming.sh"
  printf '#!/bin/sh\necho build-mca-runtimes >> "$STUB_LOG"\n' > "$1/scripts/build-mca-runtimes.sh"
  printf '#!/bin/sh\necho mongo-create-users >> "$STUB_LOG"\n' > "$1/scripts/security/mongo-create-users.sh"
  chmod +x "$1/docker/"*.sh "$1/scripts/"*.sh "$1/scripts/security/"*.sh
}

ORIGIN="$SCRATCH/origin"
git init --quiet "$ORIGIN"
printf '/.env\n/.teros-runtimes\n' > "$ORIGIN/.gitignore"
tree "$ORIGIN" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh"
git -C "$ORIGIN" add -A
git -C "$ORIGIN" commit --quiet -m v1.6.2
git -C "$ORIGIN" tag v1.6.2
tree "$ORIGIN" "$ROOT/docker/update.sh"
git -C "$ORIGIN" add -A
git -C "$ORIGIN" commit --quiet -m v1.7.0
git -C "$ORIGIN" tag v1.7.0

mkdir -p "$SCRATCH/bin"
cat > "$SCRATCH/bin/docker" <<'EOF'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$1 ${2:-} ${3:-}" in
  "compose exec "*) exit 0 ;;
  "compose pull "*) [ "${STUB_COMPOSE_PULL_FAIL:-0}" = 1 ] && { echo "Error response from daemon: denied" >&2; exit 1; } ;;
  "compose ps -a") [ -n "${STUB_RUNNING:-}" ] && echo backend1 ;;
  "inspect --format {{.Config.Image}}") [ -n "${STUB_RUNNING:-}" ] && echo "ghcr.io/teros-hq/teros-backend:$STUB_RUNNING" ;;
  "compose config "*) exit 0 ;;
  "image inspect --format") grep -qxF "$5" "$STUB_IMAGES" 2>/dev/null && echo "sha256:$5" ;;
  "image inspect "*) grep -qxF "$3" "$STUB_IMAGES" 2>/dev/null ;;
  "pull --quiet "*) echo "$3" >> "$STUB_IMAGES" ;;
esac
exit 0
EOF
cat > "$SCRATCH/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$STUB_LOG"
[ "${STUB_START_FAIL:-0}" = 1 ] && exit 7
exit 0
EOF
chmod +x "$SCRATCH/bin/docker" "$SCRATCH/bin/curl"

T="$SCRATCH/install"
git clone --quiet "file://$ORIGIN" "$T"
git -C "$T" checkout --quiet v1.6.2
printf 'TEROS_IMAGE_TAG=1.6.2\nCOMPOSE_FILE=docker-compose.yml:docker/compose/auth.yml\n' > "$T/.env"
cmp -s "$T/docker/update.sh" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh" || fail "setup: the install does not run the v1.6.2 update.sh"

start_fail=0 want="" running="" pull_fail=0
run_update() {
  : > "$SCRATCH/log"
  (cd "$T" && env -u TEROS_DB_PORTS_DONE -u TEROS_VERSION ${want:+TEROS_VERSION=$want} STUB_RUNNING="$running" STUB_COMPOSE_PULL_FAIL="$pull_fail" TEROS_BACKEND_WAIT=0 STUB_START_FAIL="$start_fail" STUB_IMAGES="$SCRATCH/images" PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" sh ./docker/update.sh) > "$SCRATCH/out" 2>&1
}
switched() { grep -c '^naming runtime ' "$SCRATCH/log"; }

: > "$SCRATCH/images"
start_fail=1; run_update; code=$?
[ "$code" = 0 ] && fail "v1.6.2's update.sh exited 0"
[ "$(git -C "$T" describe --tags --exact-match)" = v1.7.0 ] || fail "v1.6.2's update.sh did not move the install to v1.7.0"
[ "$(grep -c '^docker pull --quiet ghcr.io/teros-hq/teros-mca-runtime.*:1.7.0$' "$SCRATCH/log")" = 3 ] || fail "v1.6.2's update.sh did not download the runtimes of 1.7.0"
[ "$(switched)" = 0 ] || fail "v1.6.2's update.sh moved the local runtime names to 1.7.0 while the 1.6.2 backend runs"
grep -q build-mca-runtimes "$SCRATCH/log" && fail "v1.6.2's update.sh built the runtimes"
grep -q '^start.sh' "$SCRATCH/log" && fail "v1.6.2's update.sh restarted Teros without the role grant and the health wait"
grep -q 'Run the update once more to finish it:  cd .* && ./docker/update.sh' "$SCRATCH/out" || fail "v1.6.2's update.sh did not say to run the update again"
[ "$(cat "$T/.teros-update-pending" 2>/dev/null)" = 1.7.0 ] || fail "v1.6.2's update.sh left no .teros-update-pending naming 1.7.0"
echo "ok - [UPD-AC-48] v1.6.2's own update.sh downloads 1.7.0, switches no runtime, restarts nothing and says to run it again"

cp "$ROOT/docker/start.sh" "$T/docker/start-real.sh"
: > "$SCRATCH/log"
(cd "$T" && env -u TEROS_UPDATE_FINISHING PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" STUB_IMAGES="$SCRATCH/images" sh ./docker/start-real.sh) > "$SCRATCH/out" 2>&1; code=$?
rm -f "$T/docker/start-real.sh"
[ "$code" = 0 ] && fail "start.sh exited 0 while the update is not finished"
grep -q '^docker' "$SCRATCH/log" && fail "start.sh ran docker while the update is not finished"
grep -q 'The update to Teros 1.7.0 is not finished' "$SCRATCH/out" && grep -q 'Finish it with:  cd .* && ./docker/update.sh' "$SCRATCH/out" || fail "start.sh did not say to finish the update with update.sh"
echo "ok - [UPD-AC-48] start.sh refuses to start 1.7.0 while its update is not finished, and names update.sh"

cmp -s "$T/docker/update.sh" "$ROOT/docker/update.sh" || fail "setup: the second run is not the new update.sh"
run_update; code=$?
[ "$code" = 0 ] && fail "the second run exited 0 with a backend that does not start"
[ "$(switched)" = 0 ] || fail "the second run switched the runtimes although the new backend never answered"
[ -f "$T/.teros-update-pending" ] || fail "a second run that failed removed .teros-update-pending"
echo "ok - [UPD-AC-48] run again with a start that fails, the runtimes are still not switched"

start_fail=0; run_update || fail "the third run exited non-zero"
order=$(grep -oE '^(mongo-create-users|start\.sh|curl|naming runtime)' "$SCRATCH/log" | uniq | tr '\n' ' ')
[ "$order" = "mongo-create-users start.sh curl naming runtime " ] || fail "expected the role grant, the restart, the backend answering, then the switch: $order"
[ "$(switched)" = 3 ] || fail "the third run did not switch the three runtimes"
grep -q 'Teros updated to 1.7.0' "$SCRATCH/out" || fail "the third run did not say it updated"
[ -e "$T/.teros-update-pending" ] && fail "the run that finished the update left .teros-update-pending"
echo "ok - [UPD-AC-48] run again on an authenticated Mongo, it grants the roles, restarts and switches once the backend answers"

OLD="$SCRATCH/origin-149"
git init --quiet "$OLD"
printf '/.env\n/.teros-runtimes\n/.teros-update-pending\n' > "$OLD/.gitignore"
tree "$OLD" "$ROOT/docker/tests/fixtures/update-v1.4.9.sh"
git -C "$OLD" add -A
git -C "$OLD" commit --quiet -m v1.4.9
old_commit=$(git -C "$OLD" rev-parse HEAD)
tree "$OLD" "$ROOT/docker/update.sh"
git -C "$OLD" add -A
git -C "$OLD" commit --quiet -m v1.7.0
T="$SCRATCH/install-149"
git clone --quiet "file://$OLD" "$T"
git -C "$T" reset --quiet --hard "$old_commit"
printf 'TEROS_IMAGE_TAG=latest\n' > "$T/.env"
cmp -s "$T/docker/update.sh" "$ROOT/docker/tests/fixtures/update-v1.4.9.sh" || fail "setup: the branch install does not run the v1.4.9 update.sh"
: > "$SCRATCH/images"
start_fail=0; run_update; code=$?
[ "$code" = 0 ] && fail "v1.4.9's update.sh exited 0"
[ "$(git -C "$T" rev-parse HEAD)" = "$(git -C "$OLD" rev-parse HEAD)" ] || fail "v1.4.9's update.sh did not pull the new tree"
[ "$(grep -c '^docker pull --quiet ghcr.io/teros-hq/teros-mca-runtime' "$SCRATCH/log")" = 3 ] || fail "v1.4.9's update.sh did not download the runtimes"
[ "$(switched)" = 0 ] || fail "v1.4.9's update.sh switched the runtimes"
grep -q '^docker compose up' "$SCRATCH/log" && fail "v1.4.9's update.sh restarted Teros without the grant and the health wait"
[ -f "$T/.teros-update-pending" ] || fail "v1.4.9's update.sh left no .teros-update-pending"
grep -q 'Run the update once more to finish it' "$SCRATCH/out" || fail "v1.4.9's update.sh did not say to run the update again"
echo "ok - [UPD-AC-48] v1.4.9's update.sh, which sets no TEROS_DB_PORTS_DONE, is stopped the same way before it restarts"
run_update || fail "the second run after v1.4.9 exited non-zero"
[ "$(switched)" = 3 ] && [ ! -e "$T/.teros-update-pending" ] || fail "the second run after v1.4.9 did not finish the update"
echo "ok - [UPD-AC-48] the second run after v1.4.9's update.sh finishes it"

RCO="$SCRATCH/origin-rc"
git init --quiet "$RCO"
printf '/.env\n/.teros-runtimes\n/.teros-update-pending\n' > "$RCO/.gitignore"
tree "$RCO" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh"
git -C "$RCO" add -A
git -C "$RCO" commit --quiet -m v1.6.2
git -C "$RCO" tag v1.6.2
tree "$RCO" "$ROOT/docker/update.sh"
git -C "$RCO" add -A
git -C "$RCO" commit --quiet -m v1.7.0-rc.1
git -C "$RCO" tag v1.7.0-rc.1
rc_install() {
  T="$SCRATCH/$1"
  git clone --quiet "file://$RCO" "$T"
  git -C "$T" checkout --quiet v1.6.2
  printf 'TEROS_IMAGE_TAG=1.6.2\n' > "$T/.env"
  : > "$SCRATCH/images"
}
on_162() {
  [ "$(git -C "$T" describe --tags --exact-match)" = v1.6.2 ] && grep -qx 'TEROS_IMAGE_TAG=1.6.2' "$T/.env" && cmp -s "$T/docker/update.sh" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh"
}
real_start() {
  cp "$ROOT/docker/start.sh" "$T/docker/start-real.sh"
  : > "$SCRATCH/log"
  (cd "$T" && env -u TEROS_UPDATE_FINISHING STUB_RUNNING="$running" PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" STUB_IMAGES="$SCRATCH/images" sh ./docker/start-real.sh) > "$SCRATCH/out" 2>&1
  start_code=$?
  rm -f "$T/docker/start-real.sh"
}

rc_install rc-unasked
running=1.6.2; run_update; code=$?
[ "$code" = 0 ] && fail "unasked rc: v1.6.2's update.sh exited 0"
on_162 || fail "unasked rc: the install is not back on v1.6.2: $(git -C "$T" describe --tags) $(cat "$T/.env")"
[ -e "$T/.teros-update-pending" ] && fail "unasked rc: a pending update was left"
[ -e "$T/.teros-runtimes" ] && fail "unasked rc: a runtime record was left"
grep -q '^docker pull' "$SCRATCH/log" && fail "unasked rc: the rc runtimes were downloaded"
[ "$(switched)" = 0 ] || fail "unasked rc: runtimes were switched"
grep -q '^start.sh' "$SCRATCH/log" && fail "unasked rc: Teros was restarted"
grep -q 'Release candidates are installed only when named, so nothing was updated' "$SCRATCH/out" && grep -q 'To try 1.7.0-rc.1:  TEROS_VERSION=1.7.0-rc.1 ./docker/update.sh' "$SCRATCH/out" || fail "unasked rc: no message says what happened and how to opt in"
(cd "$T" && PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" sh ./docker/start.sh) || fail "unasked rc: 1.6.2's start.sh does not start afterwards"
run_update; [ "$?" = 0 ] && fail "unasked rc, run again: exited 0"
on_162 || fail "unasked rc, run again: the install did not stay on v1.6.2"
echo "ok - [UPD-AC-51] v1.6.2's update.sh with only v1.6.2 and v1.7.0-rc.1 on origin and no TEROS_VERSION leaves Teros on v1.6.2, working, and says how to opt in"

rc_install rc-asked
running=1.6.2; want=1.7.0-rc.1; run_update; code=$?; want=""
[ "$code" = 0 ] && fail "asked rc: v1.6.2's update.sh exited 0"
[ "$(git -C "$T" describe --tags --exact-match)" = v1.7.0-rc.1 ] || fail "asked rc: not on the rc"
[ "$(cat "$T/.teros-update-pending" 2>/dev/null)" = 1.7.0-rc.1 ] || fail "asked rc: no pending update of the rc"
[ "$(switched)" = 0 ] || fail "asked rc: runtimes were switched by the old launcher"
run_update || fail "asked rc: the second run, with no TEROS_VERSION, exited non-zero"
[ "$(switched)" = 3 ] || fail "asked rc: the second run did not switch the runtimes"
grep -q 'Finishing the update to 1.7.0-rc.1' "$SCRATCH/out" && grep -q 'Teros updated to 1.7.0-rc.1' "$SCRATCH/out" || fail "asked rc: the second run did not finish the rc"
[ "$(git -C "$T" describe --tags --exact-match)" = v1.7.0-rc.1 ] || fail "asked rc: the second run left the rc"
[ -e "$T/.teros-update-pending" ] && fail "asked rc: the pending marker survived the finished update"
echo "ok - [UPD-AC-51] with TEROS_VERSION=1.7.0-rc.1 the old launcher stops and the next run, without TEROS_VERSION, finishes the rc"

rc_install rc-pull-fails
running=1.6.2; pull_fail=1; run_update; code=$?; pull_fail=0
[ "$code" = 0 ] && fail "pull fails: v1.6.2's update.sh exited 0"
grep -qx 'TEROS_IMAGE_TAG=1.7.0-rc.1' "$T/.env" || fail "pull fails: setup expected the rc pinned by the old launcher"
real_start
[ "$start_code" = 0 ] && fail "pull fails: start.sh started 1.7.0-rc.1 over a 1.6.2 install without the update"
grep -q '^docker compose up' "$SCRATCH/log" && fail "pull fails: start.sh ran compose up"
grep -q 'Teros 1.6.2 is installed and this folder holds 1.7.0-rc.1, so Teros was not started' "$SCRATCH/out" || fail "pull fails: start.sh did not say why"
echo "ok - [UPD-AC-51] a pull that fails before the runtime helper: start.sh refuses to start the rc over 1.6.2"
run_update || fail "pull fails: the next run exited non-zero"
on_162 || fail "pull fails: the next run did not put the install back on v1.6.2"
grep -q 'a release candidate nobody asked for' "$SCRATCH/out" || fail "pull fails: the next run did not say why"
grep -q '^start.sh' "$SCRATCH/log" && fail "pull fails: the next run restarted Teros"
echo "ok - [UPD-AC-51] then update.sh puts the folder back on v1.6.2, the release that runs"


rc_install rc-stopped-pull-fails
running=""; pull_fail=1; run_update; code=$?; pull_fail=0
[ "$code" = 0 ] && fail "stopped, pull fails: v1.6.2's update.sh exited 0"
grep -qx 'TEROS_IMAGE_TAG=1.7.0-rc.1' "$T/.env" || fail "stopped, pull fails: setup expected the rc pinned by the old launcher"
real_start
[ "$start_code" = 0 ] && fail "stopped, pull fails: start.sh started 1.7.0-rc.1 over a stopped 1.6.2 install"
grep -q '^docker compose up' "$SCRATCH/log" && fail "stopped, pull fails: start.sh ran compose up"
grep -q 'Teros 1.6.2 is installed and this folder holds 1.7.0-rc.1, so Teros was not started' "$SCRATCH/out" || fail "stopped, pull fails: start.sh did not say why"
run_update || fail "stopped, pull fails: the next run exited non-zero"
grep -q 'newer than the latest release' "$SCRATCH/out" && fail "stopped, pull fails: update.sh took the rc pin as the version that runs"
on_162 || fail "stopped, pull fails: the next run did not put the install back on v1.6.2"
echo "ok - [UPD-AC-52] stopped with stop.sh and a pull that fails before the helper: start.sh refuses the rc and update.sh puts the folder back on v1.6.2"

RCF="$SCRATCH/origin-final"
git init --quiet "$RCF"
printf '/.env\n/.teros-runtimes\n/.teros-update-pending\n/.teros-version\n' > "$RCF/.gitignore"
tree "$RCF" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh"
git -C "$RCF" add -A
git -C "$RCF" commit --quiet -m v1.6.2
git -C "$RCF" tag v1.6.2
tree "$RCF" "$ROOT/docker/update.sh"
git -C "$RCF" add -A
git -C "$RCF" commit --quiet -m v1.7.0-rc.1
git -C "$RCF" tag v1.7.0-rc.1
printf 'final\n' > "$RCF/RELEASE"
git -C "$RCF" add -A
git -C "$RCF" commit --quiet -m v1.7.0
git -C "$RCF" tag v1.7.0
final_install() {
  T="$SCRATCH/$1"
  git clone --quiet "file://$RCF" "$T"
  git -C "$T" checkout --quiet v1.6.2
  printf 'TEROS_IMAGE_TAG=1.6.2\n' > "$T/.env"
  : > "$SCRATCH/images"
}
reaches_final() {
  [ "$code" = 0 ] && fail "$1: v1.6.2's update.sh exited 0"
  [ "$(git -C "$T" describe --tags --exact-match)" = v1.7.0 ] || fail "$1: the old launcher left the folder on $(git -C "$T" describe --tags)"
  grep -qx 'TEROS_IMAGE_TAG=1.7.0' "$T/.env" || fail "$1: .env is not pinned to 1.7.0: $(cat "$T/.env")"
  [ "$(cat "$T/.teros-update-pending" 2>/dev/null)" = 1.7.0 ] || fail "$1: the pending update does not name 1.7.0"
  grep -q 'rc\.1' "$T/.teros-runtimes" 2>/dev/null && fail "$1: rc runtimes were recorded"
  grep -q 'Run the update once more to finish it:  cd .* && ./docker/update.sh' "$SCRATCH/out" || fail "$1: no command to finish the update"
  run_update || fail "$1: the second run exited non-zero"
  grep -q 'Teros updated to 1.7.0\.' "$SCRATCH/out" || fail "$1: the second run did not finish 1.7.0"
  grep -q 'rc\.1' "$SCRATCH/out" && fail "$1: the second run mentions the rc"
  [ "$(git -C "$T" describe --tags --exact-match)" = v1.7.0 ] || fail "$1: the second run left v1.7.0"
  [ "$(switched)" = 3 ] && [ ! -e "$T/.teros-update-pending" ] || fail "$1: the second run did not finish the switch"
  [ "$(cat "$T/.teros-version" 2>/dev/null)" = 1.7.0 ] || fail "$1: the finished update recorded no version"
  running=""; real_start
  [ "$start_code" = 0 ] && grep -q '^docker compose up' "$SCRATCH/log" || fail "$1: start.sh after stop.sh does not start the finished 1.7.0"
}

final_install final-named
running=1.6.2; want=1.7.0; run_update; code=$?; want=""
reaches_final "TEROS_VERSION=1.7.0"
echo "ok - [UPD-AC-52] TEROS_VERSION=1.7.0 with v1.7.0-rc.1 beside it: v1.6.2's update.sh ends on the final, never the rc"

final_install final-unnamed
running=1.6.2; run_update; code=$?
reaches_final "no TEROS_VERSION"
echo "ok - [UPD-AC-52] no TEROS_VERSION with v1.7.0-rc.1 beside v1.7.0: v1.6.2's update.sh reaches 1.7.0 in two runs"

dev_tree() {
  tree "$1" "$2"
  if [ "$3" = old ]; then
    git -C "$ROOT" archive v1.6.2 docker/devmode | tar -x -C "$1"
  else
    cp "$ROOT"/docker/devmode/*.sh "$1/docker/devmode/"
  fi
}
dev_origin() {
  git init --quiet "$1"
  printf '/.env\n/data/\n/docker-compose.override.yml\n/.teros-runtimes\n/.teros-update-pending\n/.teros-version\n' > "$1/.gitignore"
  dev_tree "$1" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh" old
  git -C "$1" add -A
  git -C "$1" commit --quiet -m v1.6.2
  git -C "$1" tag v1.6.2
  dev_tree "$1" "$ROOT/docker/update.sh" new
  git -C "$1" add -A
  git -C "$1" commit --quiet -m v1.7.0-rc.1
  git -C "$1" tag v1.7.0-rc.1
  if [ "${2:-}" = final ]; then
    printf 'final\n' > "$1/RELEASE"
    git -C "$1" add -A
    git -C "$1" commit --quiet -m v1.7.0
    git -C "$1" tag v1.7.0
  fi
}
dev_install() {
  T="$SCRATCH/$2"
  git clone --quiet --branch v1.6.2 "file://$1" "$T" 2>/dev/null
  printf 'TEROS_IMAGE_TAG=1.6.2\n' > "$T/.env"
  (cd "$T" && sh ./docker/devmode/enable.sh) >/dev/null || fail "$2: setup could not turn Developer Mode on"
  [ -f "$T/data/devmode/enabled" ] && [ "$(git -C "$T" branch --show-current)" = developer-mode ] || fail "$2: setup has no Developer Mode branch"
  : > "$SCRATCH/images"
}
dev_on() {
  [ "$(git -C "$T" branch --show-current)" = developer-mode ] || fail "$2: the working branch is gone: HEAD is $(git -C "$T" describe --tags --always)"
  [ "$(git -C "$T" rev-parse HEAD)" = "$(git -C "$T" rev-parse "$1^{commit}")" ] || fail "$2: the working branch is not at $1 but at $(git -C "$T" describe --tags --always)"
  grep -qx "TEROS_IMAGE_TAG=${1#v}" "$T/.env" || fail "$2: .env is not pinned to ${1#v}"
  cmp -s "$T/data/devmode/bin/start.sh" "$T/docker/devmode/start.sh" || fail "$2: the Developer Mode scripts are not the ones of ${1#v}"
}

DEVRC="$SCRATCH/origin-dev-rc"
dev_origin "$DEVRC"
dev_install "$DEVRC" dev-stopped-rc
running=""; pull_fail=1; run_update; code=$?; pull_fail=0
[ "$code" = 0 ] && fail "dev, stopped, rc: v1.6.2's update.sh exited 0"
[ "$(git -C "$T" branch --show-current)" = developer-mode ] && grep -qx 'TEROS_IMAGE_TAG=1.7.0-rc.1' "$T/.env" || fail "dev, stopped, rc: setup expected v1.6.2's update.sh to move the branch onto the rc"
real_start
[ "$start_code" = 0 ] && fail "dev, stopped, rc: start.sh started the rc nobody asked for"
grep -q '^docker compose up' "$SCRATCH/log" && fail "dev, stopped, rc: start.sh ran compose up"
[ -e "$T/.teros-version" ] && fail "dev, stopped, rc: start.sh recorded $(cat "$T/.teros-version") as finished"
grep -q 'Teros 1.6.2 is installed and this folder holds 1.7.0-rc.1, so Teros was not started' "$SCRATCH/out" || fail "dev, stopped, rc: start.sh did not say why"
run_update || fail "dev, stopped, rc: the next update.sh exited non-zero"
dev_on v1.6.2 "dev, stopped, rc, after update.sh"
cmp -s "$T/docker/update.sh" "$ROOT/docker/tests/fixtures/update-v1.6.2.sh" || fail "dev, stopped, rc: the folder does not hold v1.6.2's update.sh"
[ -e "$T/.teros-update-pending" ] && fail "dev, stopped, rc: a pending update was left"
echo "ok - [UPD-AC-53] Developer Mode, stopped, v1.6.2's update.sh moves the branch onto an rc and its pull fails: start.sh refuses, update.sh puts the branch back on v1.6.2 with its scripts"

dev_install "$DEVRC" dev-rc-refused
running=1.6.2; run_update; code=$?
[ "$code" = 0 ] && fail "dev, rc only: v1.6.2's update.sh exited 0"
dev_on v1.6.2 "dev, rc only"
[ -e "$T/.teros-update-pending" ] && fail "dev, rc only: a pending update was left"
grep -q 'so nothing was updated' "$SCRATCH/out" || fail "dev, rc only: no message says nothing was updated"
echo "ok - [UPD-AC-53] Developer Mode, only an rc above v1.6.2: the helper puts the working branch back on v1.6.2 with its scripts"

DEVFINAL="$SCRATCH/origin-dev-final"
dev_origin "$DEVFINAL" final
dev_install "$DEVFINAL" dev-final
running=""; run_update; code=$?
[ "$code" = 0 ] && fail "dev, final: v1.6.2's update.sh exited 0"
dev_on v1.7.0 "dev, final, first run"
[ "$(cat "$T/.teros-update-pending" 2>/dev/null)" = 1.7.0 ] || fail "dev, final: no pending update of 1.7.0"
grep -q 'nothing was updated' "$SCRATCH/out" && fail "dev, final: the helper said nothing was updated"
real_start
[ "$start_code" = 0 ] && fail "dev, final: start.sh started before the update finished"
run_update || fail "dev, final: the second run exited non-zero"
dev_on v1.7.0 "dev, final, second run"
[ "$(switched)" = 3 ] && [ ! -e "$T/.teros-update-pending" ] && [ "$(cat "$T/.teros-version" 2>/dev/null)" = 1.7.0 ] || fail "dev, final: the second run did not finish 1.7.0"
grep -q 'rc\.1' "$SCRATCH/out" && fail "dev, final: the second run mentions the rc"
echo "ok - [UPD-AC-53] Developer Mode with v1.7.0 beside its rc: the working branch goes to 1.7.0 pending, and the next run finishes it on the branch"

BR="$SCRATCH/origin-149-changelog"
git init --quiet "$BR"
printf '/.env\n/data/\n/docker-compose.override.yml\n/.teros-runtimes\n/.teros-update-pending\n/.teros-version\n' > "$BR/.gitignore"
tree "$BR" "$ROOT/docker/tests/fixtures/update-v1.4.9.sh"
printf '# Changelog\n\n## v1.4.9 - old\n' > "$BR/CHANGELOG.md"
git -C "$BR" add -A
git -C "$BR" commit --quiet -m v1.4.9
br_old=$(git -C "$BR" rev-parse HEAD)
tree "$BR" "$ROOT/docker/update.sh"
printf '# Changelog\n\n## v1.7.0 - Unreleased\n\n## v1.4.9 - old\n' > "$BR/CHANGELOG.md"
git -C "$BR" add -A
git -C "$BR" commit --quiet -m "release tree"
T="$SCRATCH/install-149-early"
git clone --quiet "file://$BR" "$T"
git -C "$T" reset --quiet --hard "$br_old"
printf 'TEROS_IMAGE_TAG=latest\n' > "$T/.env"
: > "$SCRATCH/images"
running=latest; pull_fail=1; run_update; code=$?; pull_fail=0
[ "$code" = 0 ] && fail "v1.4.9 early: v1.4.9's update.sh exited 0"
[ "$(git -C "$T" rev-parse HEAD)" = "$(git -C "$BR" rev-parse HEAD)" ] || fail "v1.4.9 early: setup expected the branch pulled"
[ -e "$T/.teros-update-pending" ] && fail "v1.4.9 early: setup expected no pending marker"
real_start
[ "$start_code" = 0 ] && fail "v1.4.9 early: start.sh started the new tree on latest without the update"
grep -q '^docker compose up' "$SCRATCH/log" && fail "v1.4.9 early: start.sh ran compose up"
grep -q 'Teros 1.4.9 is installed and this folder holds 1.7.0, so Teros was not started' "$SCRATCH/out" || fail "v1.4.9 early: start.sh did not say why"
run_update || fail "v1.4.9 early: the next update.sh exited non-zero"
[ "$(switched)" = 3 ] || fail "v1.4.9 early: the next update.sh did not switch the runtimes"
[ "$(cat "$T/.teros-version" 2>/dev/null)" = 1.7.0 ] || fail "v1.4.9 early: the finished update recorded no version"
running=""; real_start
[ "$start_code" = 0 ] && grep -q '^docker compose up' "$SCRATCH/log" || fail "v1.4.9 early: start.sh after the finished update does not start"
echo "ok - [UPD-AC-53] a v1.4.9 branch install on latest whose pull fails early: start.sh refuses by the branch move, not the tag, and the next update.sh finishes it"
echo "update-from-old-launchers: all passed"
