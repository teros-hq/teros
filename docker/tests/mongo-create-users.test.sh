#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-mongo-users.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  [ -f "$SCRATCH/log" ] && sed 's/^/  log | /' "$SCRATCH/log"
  exit 1
}

mkdir -p "$SCRATCH/bin" "$SCRATCH/t/scripts/security"
cp "$ROOT/scripts/security/mongo-create-users.sh" "$SCRATCH/t/scripts/security/"
cat > "$SCRATCH/bin/docker" <<'EOF'
#!/bin/bash
echo "docker $*" >> "$STUB_LOG"
case "$1 $2" in
  "compose ps") echo mongo1 ;;
  "exec -i")
    shift 2
    station=""
    while [ "$1" = -e ]; do
      case "$2" in MONGO_STATION_DATABASE=*) station=${2#*=} ;; esac
      shift 2
    done
    station=${station:-${STUB_CONTAINER_STATION_DB:-agentapps}}
    cat > "$STUB_DIR/script.js"
    echo "readWrite on $station" >> "$STUB_LOG" ;;
esac
exit 0
EOF
chmod +x "$SCRATCH/bin/docker"

run() {
  : > "$SCRATCH/log"
  (cd "$SCRATCH/t" && env -u AGENT_APPS_STATION_DATABASE PATH="$SCRATCH/bin:$PATH" STUB_LOG="$SCRATCH/log" STUB_DIR="$SCRATCH" "$@" bash ./scripts/security/mongo-create-users.sh) > "$SCRATCH/out" 2>&1
}

printf 'AGENT_APPS_STATION_DATABASE=stations_alt # chosen at install\n' > "$SCRATCH/t/.env"
run || fail "a custom Station database: exited non-zero"
grep -qx 'readWrite on stations_alt' "$SCRATCH/log" || fail "a custom Station database: the grant went to another database, as in a mongodb container started before the name was set"
grep -q "env.MONGO_STATION_DATABASE || 'agentapps'" "$SCRATCH/script.js" || fail "the script no longer reads the Station database from MONGO_STATION_DATABASE"
echo "ok - [AASTN-AC-50] the grant goes to the Station database the install names, whatever the running mongodb container was started with"

run AGENT_APPS_STATION_DATABASE=from_shell || fail "a name in the environment: exited non-zero"
grep -qx 'readWrite on from_shell' "$SCRATCH/log" || fail "a name in the environment did not win over .env, as it does for Compose"
echo "ok - [AASTN-AC-50] a name in the environment wins over .env, as for Compose"

: > "$SCRATCH/t/.env"
run || fail "no name: exited non-zero"
grep -qx 'readWrite on agentapps' "$SCRATCH/log" || fail "no name: the grant did not go to agentapps"
echo "ok - [AASTN-AC-50] with no name the Station database is agentapps"

printf 'AGENT_APPS_STATION_DATABASE=bad/name\n' > "$SCRATCH/t/.env"
run; code=$?
[ "$code" = 0 ] && fail "a name Mongo cannot take: exited 0"
grep -q '^docker exec' "$SCRATCH/log" && fail "a name Mongo cannot take: the grant ran"
grep -q 'not a database name: bad/name' "$SCRATCH/out" || fail "a name Mongo cannot take: no message says why"
echo "ok - [AASTN-AC-50] a name Mongo cannot take stops before the grant"

echo "mongo-create-users: all passed"
