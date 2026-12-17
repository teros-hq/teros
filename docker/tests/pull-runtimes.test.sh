#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-pull-runtimes.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  [ -f "$SCRATCH/log" ] && sed 's/^/  log | /' "$SCRATCH/log"
  exit 1
}

mkdir -p "$SCRATCH/bin" "$SCRATCH/t/docker" "$SCRATCH/t/scripts"
cat > "$SCRATCH/bin/docker" <<'STUB'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$1 $2 $3" in
  "image inspect --format")
    [ "${STUB_INSPECT_FAIL:-0}" = 1 ] && exit 1
    salt=${STUB_ID_SALT:-a}
    if [ -n "${STUB_FLIP_AFTER:-}" ]; then
      n=$(( $(cat "$STUB_LOG.inspects" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$STUB_LOG.inspects"
      [ "$n" -gt "$STUB_FLIP_AFTER" ] && salt=flipped
    fi
    grep -qxF "$5" "$STUB_IMAGES" 2>/dev/null && echo "sha256:$salt-$5" ;;
  "image inspect "*) grep -qxF "$3" "$STUB_IMAGES" 2>/dev/null ;;
  "pull --quiet "*)
    case "${STUB_PULL_FAIL:-0}" in 1|"$3") exit 1 ;; esac
    grep -qxF "$3" "$STUB_IMAGES" 2>/dev/null || echo "$3" >> "$STUB_IMAGES" ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$SCRATCH/bin/docker"
cp "$ROOT/docker/pull-runtimes.sh" "$SCRATCH/t/docker/pull-runtimes.sh"
printf '#!/bin/sh\nexit 0\n' > "$SCRATCH/t/docker/prepare.sh"
printf '#!/bin/sh\necho "naming $*" >> "$STUB_LOG"\n[ "$1" = name ] && printf teros\nexit 0\n' > "$SCRATCH/t/docker/naming.sh"
printf '#!/bin/sh\necho "build-mca-runtimes" >> "$STUB_LOG"\n' > "$SCRATCH/t/scripts/build-mca-runtimes.sh"
chmod +x "$SCRATCH/t/docker/"*.sh "$SCRATCH/t/scripts/"*.sh
printf 'TEROS_IMAGE_TAG=1.7.0\n' > "$SCRATCH/t/.env"

pull_fail=0
id_salt=a
inspect_fail=0
old_launcher=0
flip_after=""
run() {
  : > "$SCRATCH/log"
  (cd "$SCRATCH/t" && env -u TEROS_IMAGE_TAG PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" STUB_IMAGES="$SCRATCH/images" STUB_PULL_FAIL="$pull_fail" STUB_ID_SALT="$id_salt" STUB_INSPECT_FAIL="$inspect_fail" STUB_FLIP_AFTER="$flip_after" $([ "$old_launcher" = 1 ] && echo TEROS_DB_PORTS_DONE=1) sh ./docker/pull-runtimes.sh "$@") > "$SCRATCH/out" 2>&1
}
switched() { grep -c '^naming runtime ' "$SCRATCH/log"; }

: > "$SCRATCH/images"
run --pull || fail "--pull exited non-zero"
[ "$(grep -c '^docker pull --quiet ghcr.io/teros-hq/teros-mca-runtime.*:1.7.0$' "$SCRATCH/log")" = 3 ] || fail "--pull did not pull the three runtimes of 1.7.0"
[ "$(switched)" = 0 ] || fail "--pull switched the runtimes the running Teros uses"
grep -q build-mca-runtimes "$SCRATCH/log" && fail "--pull built the runtimes"
echo "ok - --pull downloads the new runtimes and leaves the local names alone"

run --switch || fail "--switch exited non-zero"
grep -q '^docker pull' "$SCRATCH/log" && fail "--switch pulled again"
pin=$(sed -n 's|^docker tag sha256:a-ghcr.io/teros-hq/teros-mca-runtime:1.7.0 \(teros-runtime-switch/teros-mca-runtime:[0-9]*\)$|\1|p' "$SCRATCH/log")
[ -n "$pin" ] || fail "--switch did not take mca-runtime from the image ID it downloaded"
grep -qx "naming runtime $pin mca-runtime" "$SCRATCH/log" || fail "--switch did not point mca-runtime at the downloaded image"
grep -qx "docker image rm $pin" "$SCRATCH/log" || fail "--switch left its temporary tag $pin"
[ "$(switched)" = 3 ] || fail "--switch did not switch the three runtimes"
echo "ok - --switch points the local names at the downloaded release"

: > "$SCRATCH/images"
pull_fail=1; run --pull; code=$?; pull_fail=0; [ "$code" = 0 ] || fail "--pull with no registry exited non-zero"
grep -q build-mca-runtimes "$SCRATCH/log" && fail "--pull built the runtimes while the old Teros runs"
[ "$(switched)" = 0 ] || fail "--pull with no registry switched the runtimes"
run --switch || fail "--switch with nothing downloaded exited non-zero"
grep -q build-mca-runtimes "$SCRATCH/log" || fail "--switch with nothing downloaded did not build the runtimes"
echo "ok - a failed download builds the runtimes only at the switch"

: > "$SCRATCH/images"
run || fail "no argument exited non-zero"
[ "$(switched)" = 3 ] || fail "no argument did not pull and switch, as the installer and the smoke test expect"
echo "ok - no argument pulls and switches"

printf '%s\n' ghcr.io/teros-hq/teros-mca-runtime:latest ghcr.io/teros-hq/teros-mca-runtime-bash:latest ghcr.io/teros-hq/teros-mca-runtime-playwright:latest > "$SCRATCH/images"
cp "$SCRATCH/t/.env" "$SCRATCH/env.saved"; : > "$SCRATCH/t/.env"
pull_fail=1; run --pull; code=$?; pull_fail=0; [ "$code" = 0 ] || fail "--pull of latest with no registry exited non-zero"
run --switch || fail "--switch after a failed download of latest exited non-zero"
[ "$(switched)" = 0 ] || fail "--switch moved the local names to latest images this update never downloaded"
grep -q build-mca-runtimes "$SCRATCH/log" || fail "--switch trusted cached latest images instead of building"
echo "ok - [UPD-AC-47] cached latest images are not taken for a download that failed"

pull_fail=ghcr.io/teros-hq/teros-mca-runtime-bash:latest; run --pull; pull_fail=0
run --switch || fail "--switch after a partial download exited non-zero"
[ "$(switched)" = 0 ] || fail "--switch moved the local names after only part of the download"
grep -q build-mca-runtimes "$SCRATCH/log" || fail "--switch after a partial download did not build"
echo "ok - [UPD-AC-47] a partial download builds the runtimes at the switch"

run --pull || fail "--pull of latest exited non-zero"
id_salt=b; run --switch; id_salt=a
[ "$(switched)" = 0 ] || fail "--switch moved the local names to images other than the ones downloaded"
grep -q build-mca-runtimes "$SCRATCH/log" || fail "--switch did not build when the images changed after the download"
echo "ok - [UPD-AC-47] images replaced after the download are not switched to"

run --pull || fail "--pull of latest exited non-zero"
run --switch || fail "--switch exited non-zero"
[ "$(switched)" = 3 ] || fail "--switch did not switch the three downloaded latest runtimes"
run --switch || fail "a second --switch exited non-zero"
grep -q build-mca-runtimes "$SCRATCH/log" || fail "a second --switch reused the record of an earlier update"
echo "ok - [UPD-AC-47] the record of a download is used by one switch only"
cp "$SCRATCH/env.saved" "$SCRATCH/t/.env"

printf 'TEROS_IMAGE_TAG=1.7.0\n' > "$SCRATCH/t/.env"
: > "$SCRATCH/images"
inspect_fail=1; run --pull; code=$?; inspect_fail=0
[ "$code" = 0 ] || fail "--pull whose image ID cannot be read exited non-zero"
grep -q build-mca-runtimes "$SCRATCH/log" && fail "--pull built over the live runtime names when an image ID could not be read"
[ "$(switched)" = 0 ] || fail "--pull switched the runtimes when an image ID could not be read"
[ -e "$SCRATCH/t/.teros-runtimes" ] && fail "--pull kept a record of a download whose image ID could not be read"
run --switch || fail "--switch after an unreadable image ID exited non-zero"
grep -q build-mca-runtimes "$SCRATCH/log" || fail "--switch after an unreadable image ID did not build"
echo "ok - [UPD-AC-48] an image ID that cannot be read after the download defers the build to the switch"

: > "$SCRATCH/images"
old_launcher=1; run; code=$?; old_launcher=0
[ "$code" = 0 ] && fail "called with no argument by an older update.sh, it exited 0, so that update.sh goes on to restart"
[ "$(grep -c '^docker pull --quiet' "$SCRATCH/log")" = 3 ] || fail "called by an older update.sh, it did not download the runtimes"
[ "$(switched)" = 0 ] || fail "called by an older update.sh, it switched the runtimes before the new backend answers"
grep -q build-mca-runtimes "$SCRATCH/log" && fail "called by an older update.sh, it built the runtimes"
grep -q 'Run the update once more to finish it:  cd .* && ./docker/update.sh' "$SCRATCH/out" || fail "called by an older update.sh, it did not say to run the update again"
echo "ok - [UPD-AC-48] called by an older update.sh, it downloads, switches nothing and stops that update.sh"

: > "$SCRATCH/images"
run --pull || fail "--pull exited non-zero"
rm -f "$SCRATCH/log.inspects"
flip_after=3; run --switch; code=$?; flip_after=""
[ "$code" = 0 ] || fail "--switch exited non-zero"
grep -q flipped "$SCRATCH/log" && fail "the stub flipped too early"
[ "$(grep -c '^docker tag sha256:a-ghcr.io/teros-hq/teros-mca-runtime' "$SCRATCH/log")" = 3 ] || fail "--switch did not take the three runtimes from the image IDs it downloaded"
grep -q '^naming runtime ghcr.io/' "$SCRATCH/log" && fail "--switch resolved a runtime by its tag after checking it, so a tag replaced in between is switched to"
[ "$(switched)" = 3 ] || fail "--switch did not switch the three runtimes"
echo "ok - [UPD-AC-50] the switch takes each runtime from the image ID it checked, not from the tag again"

run --bogus && fail "an unknown argument was accepted"
echo "pull-runtimes: all passed"
