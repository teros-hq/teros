#!/usr/bin/env bash
# Developer Mode and updates (DEVM-REQ-20) and the compose overlay switch
# (DEVM-REQ-21, compose side), on throwaway folders.
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CHECK="$ROOT/docker/devmode/check-local-work.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fail() {
  echo "FAIL: $*"
  exit 1
}

repo="$TMP/install"
mkdir -p "$repo"
git -C "$repo" init -q -b developer-mode
printf 'ok\n' > "$repo/app.ts"
printf '/data/\n.env\n' > "$repo/.gitignore"
git -C "$repo" add -A
git -C "$repo" -c user.name=t -c user.email=t@x commit -q -m "installed version"
git -C "$repo" tag v1.0.0

# --- update guard ---
(cd "$repo" && sh "$CHECK" 1.0.0 >/dev/null) || fail "a copy with no local work blocked the update"
echo "ok - [DEVM-AC-22] with no local work the update goes ahead"

mkdir -p "$repo/data" && printf 'x' > "$repo/data/ignored" && printf 'A=1\n' > "$repo/.env"
(cd "$repo" && sh "$CHECK" 1.0.0 >/dev/null) || fail "ignored files (data/, .env) counted as local work"
echo "ok - files git ignores (data/, .env) are not local work"

printf 'edit\n' >> "$repo/app.ts"
out=$(cd "$repo" && sh "$CHECK" 1.0.0) && fail "an uncommitted edit did not stop the update"
printf '%s\n' "$out" | grep -q 'app.ts' || fail "the stop message does not name the edited file"
printf '%s\n' "$out" | grep -q 'Nothing was changed' || fail "the stop message does not say nothing changed"
git -C "$repo" -c user.name=t -c user.email=t@x commit -qam "my change"
out=$(cd "$repo" && sh "$CHECK" 1.0.0) && fail "a local commit did not stop the update"
printf '%s\n' "$out" | grep -q 'my change' || fail "the stop message does not name the local commit"
echo "ok - [DEVM-AC-22] an uncommitted edit or a local commit stops the update and is named"

(cd "$repo" && sh "$CHECK" 2.0.0 >/dev/null) && fail "a missing installed tag let the update go ahead"
echo "ok - without the installed version's tag the update stops (local work cannot be checked)"

# --- the overlay is added only while Developer Mode is on ---
compose_file() {
  (cd "$repo" && unset COMPOSE_FILE && . "$ROOT/docker/devmode/compose-env.sh" && devmode_compose_env && printf '%s' "${COMPOSE_FILE:-<unset>}")
}
[ "$(compose_file)" = "<unset>" ] || fail "COMPOSE_FILE set with Developer Mode off"
echo "ok - [DEVM-AC-2] with Developer Mode off, Compose runs as before (no COMPOSE_FILE)"

mkdir -p "$repo/data/devmode" && touch "$repo/data/devmode/enabled"
[ "$(compose_file)" = "docker-compose.yml:docker-compose.dev.yml" ] || fail "overlay not added: $(compose_file)"
touch "$repo/docker-compose.override.yml"
[ "$(compose_file)" = "docker-compose.yml:docker-compose.override.yml:docker-compose.dev.yml" ] \
  || fail "the databases' override is dropped with the overlay: $(compose_file)"
echo "ok - [DEVM-AC-23] with Developer Mode on, the overlay is added and the databases' override kept"
