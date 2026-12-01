#!/usr/bin/env bash
# Developer Mode git keeper (docker/devmode/keeper.sh): last version that started
# and the way back, run against a throwaway repository (DEVM-REQ-6/7/8).
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
KEEPER="$ROOT/docker/devmode/keeper.sh"
TMP=$(mktemp -d)
KPID=""
trap '[ -n "$KPID" ] && kill "$KPID" 2>/dev/null; rm -rf "$TMP"' EXIT

fail() {
  echo "FAIL: $*"
  exit 1
}

# new_repo <name>: a repository with one commit tagged v9.9.9, on branch developer-mode
new_repo() {
  repo="$TMP/$1"
  mkdir -p "$repo" "$TMP/$1-state"
  git -C "$repo" init -q -b developer-mode
  git -C "$repo" -c user.name=t -c user.email=t@x commit -q --allow-empty -m base
  printf 'ok\n' > "$repo/app.ts"
  printf 'node_modules/\n' > "$repo/.gitignore"
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@x commit -q -m "installed version"
  git -C "$repo" tag v9.9.9
}

start_keeper() {
  DEVMODE_STATE_DIR="$TMP/$1-state" DEVMODE_SOURCE_DIR="$TMP/$1" TEROS_IMAGE_TAG=${2:-9.9.9} \
    sh "$KEEPER" > "$TMP/$1-keeper.log" 2>&1 &
  KPID=$!
}

stop_keeper() {
  kill "$KPID" 2>/dev/null
  wait "$KPID" 2>/dev/null
  KPID=""
}

# wait_for <file>
wait_for() {
  for _ in $(seq 1 50); do
    [ -e "$1" ] && return 0
    sleep 0.2
  done
  return 1
}

json() {
  node -e 'const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(JSON.stringify(v[process.argv[2]]))' "$1" "$2"
}

# --- 1. healthy start records HEAD, then a broken change goes back to it ---
new_repo a
st="$TMP/a-state"
start_keeper a
touch "$st/healthy"
wait_for "$st/last-good" || fail "a healthy start did not record the last version that started"
good=$(git -C "$TMP/a" rev-parse HEAD)
[ "$(cat "$st/last-good")" = "$good" ] || fail "last-good is not HEAD"
echo "ok - [DEVM-AC-6] a healthy start records HEAD as the last version that started"

printf 'broken = ;\n' >> "$TMP/a/app.ts"
git -C "$TMP/a" -c user.name=t -c user.email=t@x commit -qam "broken change"
bad=$(git -C "$TMP/a" rev-parse HEAD)
printf 'uncommitted\n' > "$TMP/a/note.ts"
esc=$(printf '\033')
printf 'line with "quotes" and \\ backslash\n%s[31mSyntaxError%s[0m: Unexpected token\n' "$esc" "$esc" > "$st/failed-start.log"
touch "$st/rollback-request"
wait_for "$st/rollback-done" || fail "the way back did not finish"
[ "$(git -C "$TMP/a" rev-parse HEAD)" = "$good" ] || fail "the working branch is not back at the last version that started"
[ "$(git -C "$TMP/a" branch --show-current)" = developer-mode ] || fail "the working branch changed"
[ -z "$(git -C "$TMP/a" status --porcelain)" ] || fail "the source copy is not clean after the way back"
branch=$(json "$st/last-rollback.json" failedBranch | tr -d '"')
case "$branch" in teros-failed/*) ;; *) fail "failed branch is '$branch'" ;; esac
git -C "$TMP/a" merge-base --is-ancestor "$bad" "$branch" || fail "the failed branch lacks the broken commit"
git -C "$TMP/a" show "$branch:note.ts" | grep -q uncommitted || fail "the failed branch lacks the uncommitted edit"
[ "$(json "$st/last-rollback.json" restoredTo)" = "\"$good\"" ] || fail "restoredTo is not the last version that started"
json "$st/last-rollback.json" logTail | grep -q 'SyntaxError: Unexpected token' || fail "logTail lacks the failed start's lines"
json "$st/last-rollback.json" logTail | grep -q 'with \\"quotes\\"' || fail "logTail lost the quotes"
echo "ok - [DEVM-AC-7] a broken change goes back to the last version that started"
echo "ok - [DEVM-AC-8] the broken commit and the uncommitted edit are kept in teros-failed/<UTC time>"
stop_keeper

# --- 2. the failed change cannot be saved: nothing is reset ---
new_repo b
st="$TMP/b-state"
git -C "$TMP/b" branch teros-failed
printf 'broken = ;\n' >> "$TMP/b/app.ts"
head_before=$(git -C "$TMP/b" rev-parse HEAD)
start_keeper b
touch "$st/rollback-request"
wait_for "$st/rollback-done" || fail "the way back did not answer"
[ "$(git -C "$TMP/b" rev-parse HEAD)" = "$head_before" ] || fail "HEAD moved although the change could not be saved"
grep -q 'broken = ;' "$TMP/b/app.ts" || fail "the uncommitted edit was lost"
[ "$(git -C "$TMP/b" branch --show-current)" = developer-mode ] || fail "left on another branch"
json "$st/last-rollback.json" error | grep -q 'nothing was reset' || fail "no error recorded"
[ "$(json "$st/last-rollback.json" failedBranch)" = undefined ] || fail "a failed branch is reported although none was saved"
echo "ok - a failed change that cannot be saved resets nothing and says so"
stop_keeper

# --- 3. nothing started yet: back to the installed version's tag ---
new_repo c
st="$TMP/c-state"
tagged=$(git -C "$TMP/c" rev-parse HEAD)
printf 'broken = ;\n' >> "$TMP/c/app.ts"
git -C "$TMP/c" -c user.name=t -c user.email=t@x commit -qam "broken before any start"
start_keeper c
touch "$st/rollback-request"
wait_for "$st/rollback-done" || fail "the way back did not answer"
[ "$(git -C "$TMP/c" rev-parse HEAD)" = "$tagged" ] || fail "not back at tag v9.9.9"
echo "ok - with no start recorded, the way back goes to the installed version (v\$TEROS_IMAGE_TAG)"
stop_keeper

# --- 4. nothing started and no tag: nothing is reset ---
new_repo d
st="$TMP/d-state"
printf 'broken = ;\n' >> "$TMP/d/app.ts"
head_before=$(git -C "$TMP/d" rev-parse HEAD)
start_keeper d 0.0.0
touch "$st/rollback-request"
wait_for "$st/rollback-done" || fail "the way back did not answer"
[ "$(git -C "$TMP/d" rev-parse HEAD)" = "$head_before" ] || fail "HEAD moved with nowhere to go back to"
grep -q 'broken = ;' "$TMP/d/app.ts" || fail "the edit was lost"
json "$st/last-rollback.json" error | grep -q 'no version to go back to' || fail "no error recorded"
echo "ok - with no version to go back to, nothing is reset and the error is recorded"
stop_keeper
