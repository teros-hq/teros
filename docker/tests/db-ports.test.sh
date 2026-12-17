#!/usr/bin/env bash
# docker/db-ports.sh against a stub docker whose `compose config` behaves like
# a recent Compose, an old one that ignores !reset, or one that rejects it.
# Exits non-zero on the first failed assertion.
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-db-ports.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  exit 1
}

make_tools() {
  bin=$1
  mkdir -p "$bin"
  for tool in sh bash awk sed sort grep head tail cat dirname tr mktemp rm mv printf; do
    real=$(command -v "$tool" 2>/dev/null || true)
    [ -n "$real" ] && ln -sf "$real" "$bin/$tool"
  done
}

write_docker_stub() {
  cat > "$1/docker" <<'EOF'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$1 ${2:-}" in
  "compose version") echo "${STUB_VERSION:-2.29.7}"; exit 0 ;;
  "compose config")
    [ -n "${CONTAINER_AGENT_TOKEN:-}" ] || { echo "required variable CONTAINER_AGENT_TOKEN is missing a value" >&2; exit 15; }
    hide=0
    if [ -f docker-compose.override.yml ]; then
      case "${STUB_COMPOSE:-new}" in
        new) grep -q '!reset \[\]' docker-compose.override.yml && hide=1 ;;
        broken) grep -q '!reset' docker-compose.override.yml && { echo "yaml: unknown tag !reset" >&2; exit 15; } ;;
      esac
    fi
    echo "services:"
    for svc in mongodb:27017 qdrant:6333 backend:10001 frontend:10002; do
      echo "  ${svc%%:*}:"
      case "$hide ${svc%%:*}" in
        "1 mongodb" | "1 qdrant") ;;
        *) printf '    ports:\n      - mode: ingress\n        host_ip: 127.0.0.1\n        target: 1\n        published: "%s"\n' "${svc#*:}" ;;
      esac
    done
    exit 0 ;;
esac
exit 0
EOF
  chmod +x "$1/docker"
}

stub_text() { (. "$ROOT/docker/ports.sh"; printf '%s' "$TEROS_OVERRIDE_STUB"); }
is_stub() { [ -f "$override" ] && [ -n "$(stub_text)" ] && [ "$(cat "$override")" = "$(stub_text)" ]; }

setup_case() {
  case_dir="$SCRATCH/$1"
  mkdir -p "$case_dir/repo/docker"
  cp "$ROOT/docker/db-ports.sh" "$ROOT/docker/ports.sh" "$case_dir/repo/docker/"
  mkdir -p "$case_dir/repo/docker/devmode"
  cp "$ROOT/docker/devmode/compose-env.sh" "$case_dir/repo/docker/devmode/compose-env.sh"
  : > "$case_dir/repo/.env"
  make_tools "$case_dir/bin"
  write_docker_stub "$case_dir/bin"
  : > "$case_dir/log"
  override="$case_dir/repo/docker-compose.override.yml"
}

run_db_ports() {
  env -i HOME="$HOME" PATH="$case_dir/bin" STUB_LOG="$case_dir/log" "$@" \
    sh "$case_dir/repo/docker/db-ports.sh" > "$SCRATCH/out" 2>&1
}

lines() { grep -c . "$SCRATCH/out"; }

expected_override() {
  printf 'services:\n  mongodb:\n    ports: !reset []\n  qdrant:\n    ports: !reset []\n'
}

git -C "$ROOT" check-ignore -q docker-compose.override.yml || fail "docker-compose.override.yml is not git-ignored"
echo "ok - the override is git-ignored"

setup_case fresh
run_db_ports || fail "fresh: exited non-zero"
[ "$(cat "$override" 2>/dev/null)" = "$(expected_override)" ] || fail "fresh: override not written as expected"
grep -q 'no longer published on the host; set TEROS_PUBLISH_DB_PORTS=1' "$SCRATCH/out" || fail "fresh: did not say the ports are off"
[ "$(lines)" -eq 1 ] || fail "fresh: expected one line"
grep -qx 'docker compose config' "$case_dir/log" || fail "fresh: did not prove the override with compose config"
grep -qx 'TEROS_MONGODB_PORT=10010' "$case_dir/repo/.env" || fail "fresh: TEROS_MONGODB_PORT=10010 not written to .env"
grep -qx 'TEROS_QDRANT_PORT=10012' "$case_dir/repo/.env" || fail "fresh: TEROS_QDRANT_PORT=10012 not written to .env"
echo "ok - a recent Compose gets the override and one line, and .env gets the database ports of the map"

run_db_ports || fail "second run: exited non-zero"
[ "$(lines)" -eq 0 ] || fail "second run: printed something"
[ "$(cat "$override")" = "$(expected_override)" ] || fail "second run: override changed"
echo "ok - the next start keeps it and says nothing"

setup_case old-ignores
run_db_ports STUB_COMPOSE=old STUB_VERSION=2.18.1 || fail "old compose: exited non-zero"
is_stub || fail "old compose: the override was not turned into the stub"
grep -q 'Docker Compose 2.18.1 could not apply docker-compose.override.yml' "$SCRATCH/out" || fail "old compose: no explanation"
grep -q 'stay published on 127.0.0.1:10010 and 127.0.0.1:10012' "$SCRATCH/out" || fail "old compose: does not say the ports stay"
[ "$(lines)" -eq 1 ] || fail "old compose: expected one line"
echo "ok - an old Compose that ignores !reset keeps the ports and says so in one line"

setup_case old-rejects
run_db_ports STUB_COMPOSE=broken STUB_VERSION=2.17.3 || fail "rejecting compose: exited non-zero"
is_stub || fail "rejecting compose: the override was not turned into the stub"
grep -q 'Docker Compose 2.17.3 could not apply' "$SCRATCH/out" || fail "rejecting compose: no explanation"
[ "$(lines)" -eq 1 ] || fail "rejecting compose: expected one line"
echo "ok - a Compose that rejects !reset gets only the stub, so the stack still starts"

setup_case escape-env-file
expected_override > "$override"
printf 'TEROS_PUBLISH_DB_PORTS=1   # inspect the database\n' > "$case_dir/repo/.env"
run_db_ports || fail "escape hatch: exited non-zero"
is_stub || fail "escape hatch: the override was not turned into the stub"
grep -q 'published again on 127.0.0.1:10010 and 127.0.0.1:10012 (TEROS_PUBLISH_DB_PORTS=1 in .env)' "$SCRATCH/out" || fail "escape hatch: did not say so"
run_db_ports || fail "escape hatch, second run: exited non-zero"
is_stub || fail "escape hatch, second run: the stub changed"
[ "$(lines)" -eq 0 ] || fail "escape hatch, second run: printed something"
echo "ok - TEROS_PUBLISH_DB_PORTS=1 in .env turns the override into the stub, once"

setup_case escape-env-var
run_db_ports TEROS_PUBLISH_DB_PORTS=true || fail "escape hatch (env): exited non-zero"
is_stub || fail "escape hatch (env): not the stub"
echo "ok - TEROS_PUBLISH_DB_PORTS from the environment counts too"

setup_case off-with-comment
printf 'TEROS_PUBLISH_DB_PORTS=0   # off\n' > "$case_dir/repo/.env"
run_db_ports || fail "explicit 0: exited non-zero"
[ "$(cat "$override" 2>/dev/null)" = "$(expected_override)" ] || fail "explicit 0: override not written"
echo "ok - TEROS_PUBLISH_DB_PORTS=0 keeps the ports off"

setup_case cloud
printf 'TEROS_EDITION=cloud\n' > "$case_dir/repo/.env"
run_db_ports || fail "cloud: exited non-zero"
is_stub || fail "cloud: not the stub"
[ "$(lines)" -eq 0 ] || fail "cloud: printed something"
grep -q 'compose' "$case_dir/log" && fail "cloud: ran docker compose"
[ "$(cat "$case_dir/repo/.env")" = 'TEROS_EDITION=cloud' ] || fail "cloud: .env changed"
echo "ok - TEROS_EDITION=cloud keeps only the stub, which changes nothing"

setup_case unset-in-cloud-tree
mkdir -p "$case_dir/repo/packages/shared/src"
printf "export const DEFAULT_TEROS_EDITION: 'self-hosted' | 'cloud' = 'cloud';\n" > "$case_dir/repo/packages/shared/src/edition-default.ts"
run_db_ports || fail "unset, cloud tree: exited non-zero"
is_stub || fail "unset, cloud tree: not the stub"
[ -s "$case_dir/repo/.env" ] && fail "unset, cloud tree: .env changed"
echo "ok - no TEROS_EDITION in a tree whose default is cloud keeps only the stub, as the backend runs as cloud"

setup_case unset-in-self-hosted-tree
mkdir -p "$case_dir/repo/packages/shared/src"
printf "export const DEFAULT_TEROS_EDITION: 'self-hosted' | 'cloud' = 'self-hosted';\n" > "$case_dir/repo/packages/shared/src/edition-default.ts"
run_db_ports || fail "unset, self-hosted tree: exited non-zero"
[ "$(cat "$override" 2>/dev/null)" = "$(expected_override)" ] || fail "unset, self-hosted tree: override not written"
echo "ok - no TEROS_EDITION in a tree whose default is self-hosted keeps the ports off"

setup_case explicit-self-hosted-in-cloud-tree
mkdir -p "$case_dir/repo/packages/shared/src"
printf "export const DEFAULT_TEROS_EDITION: 'self-hosted' | 'cloud' = 'cloud';\n" > "$case_dir/repo/packages/shared/src/edition-default.ts"
printf 'TEROS_EDITION=self-hosted\n' > "$case_dir/repo/.env"
run_db_ports || fail "self-hosted, cloud tree: exited non-zero"
[ "$(cat "$override" 2>/dev/null)" = "$(expected_override)" ] || fail "self-hosted, cloud tree: override not written"
echo "ok - TEROS_EDITION=self-hosted keeps the ports off whatever the tree default"

setup_case users-override
printf 'services:\n  backend:\n    environment:\n      EXTRA: "1"\n' > "$override"
cp "$override" "$SCRATCH/users-copy"
run_db_ports || fail "user override: exited non-zero"
cmp -s "$override" "$SCRATCH/users-copy" || fail "user override: file was changed"
[ "$(lines)" -eq 0 ] || fail "user override: printed something"
echo "ok - a docker-compose.override.yml written by someone else is left alone"

setup_case done-flag
run_db_ports TEROS_DB_PORTS_DONE=1 || fail "done flag: exited non-zero"
[ -e "$override" ] && fail "done flag: ran again"
echo "ok - runs once per start (TEROS_DB_PORTS_DONE)"

setup_case stub-when-missing
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml\n' > "$case_dir/repo/.env"
printf 'TEROS_PUBLISH_DB_PORTS=1\n' >> "$case_dir/repo/.env"
run_db_ports || fail "missing override: exited non-zero"
is_stub || fail "missing override: no stub written"
grep -qx 'COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml' "$case_dir/repo/.env" || fail "missing override: COMPOSE_FILE changed"
echo "ok - a missing override becomes the stub, so a COMPOSE_FILE that names it still works"

setup_case stub-then-hide
printf '%s\n' "$(stub_text)" > "$override"
run_db_ports || fail "stub then hide: exited non-zero"
[ "$(cat "$override")" = "$(expected_override)" ] || fail "stub then hide: the stub was not replaced by the override that hides the ports"
echo "ok - the stub is Teros's own, so the ports can still be kept off the host"

setup_case stub-reworded
printf '# teros: generated stub override\n# A reworded explanation from a later release.\n\nservices: {}\n' > "$override"
run_db_ports || fail "reworded stub: exited non-zero"
[ "$(cat "$override")" = "$(expected_override)" ] || fail "reworded stub: not treated as ours, so the DB ports stay published"
grep -q 'no longer published' "$SCRATCH/out" || fail "reworded stub: did not say the ports are off the host"
echo "ok - a stub whose text was reworded but keeps the marker is ours, and the DB ports stay off the host"

setup_case stub-shipped-before-marker
printf '# Changes nothing. Teros keeps this file so that a COMPOSE_FILE naming it still works.\nservices: {}\n' > "$override"
run_db_ports || fail "stub without marker: exited non-zero"
[ "$(cat "$override")" = "$(expected_override)" ] || fail "stub without marker: the text shipped before the marker is not ours"
echo "ok - the stub text shipped before the marker still counts as ours"

setup_case marker-with-user-services
printf '# teros: generated stub override\nservices:\n  backend:\n    environment:\n      MINE: "1"\n' > "$override"
cp "$override" "$SCRATCH/marker-user-copy"
run_db_ports || fail "marker with services: exited non-zero"
cmp -s "$override" "$SCRATCH/marker-user-copy" || fail "marker with services: someone's settings under the marker were overwritten"
echo "ok - a file with the marker but someone's own services is left alone"

echo "db-ports: all passed"
