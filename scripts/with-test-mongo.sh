#!/usr/bin/env bash
# with-test-mongo.sh
#
# Run a command against an ephemeral MongoDB 7.0 single-node replica set and
# tear the server down afterwards.
#
# One entry point for a host and for CI:
#
#   - Host (glibc: Ubuntu/Debian and a Cloud Agent VM). MONGODB_URI is unset.
#     The script downloads MongoDB 7.0.16 (Ubuntu 22.04 build, the same major
#     as the mongo:7.0 service in docker/compose/test.yml), listens on
#     127.0.0.1:27019, initiates replica set rs0, exports MONGODB_URI, runs
#     the command, then stops the server and deletes the dbpath.
#   - CI container (docker/compose/test.yml). MONGODB_URI is already
#     mongodb://mongodb:27017 and that process is already replica set rs0.
#     The script does not start a second mongod — the Ubuntu binary does not
#     run on the Alpine test image — and execs the command unchanged.
#
# With no arguments, from the repo root, it runs every backend test file that
# opens a MongoClient. Those are the suites that skip or fail when Mongo is
# absent. A command is run from the caller's working directory, which in CI
# is packages/backend:
#
#   bash scripts/with-test-mongo.sh
#   bash scripts/with-test-mongo.sh bun test tests/unit/todo-autoplay.test.ts
#
# Port 27019 is fixed (docs/standards/TESTING-STRATEGY.md). Port 27017 is the
# production port and is never used. If 27019 is taken, the script exits.

set -euo pipefail

if ! command -v bun >/dev/null 2>&1 && [[ -x "${HOME}/.bun/bin/bun" ]]; then
  export PATH="${HOME}/.bun/bin:${PATH}"
fi
if ! command -v bun >/dev/null 2>&1; then
  echo "bun is required (https://bun.sh). It is the backend test runner." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MONGO_VERSION="7.0.16"
MONGO_TARBALL="mongodb-linux-x86_64-ubuntu2204-${MONGO_VERSION}.tgz"
MONGO_URL="https://fastdl.mongodb.org/linux/${MONGO_TARBALL}"
MONGO_SHA256="376c258ae9b104b88814214bc3214a2e0d1300d8192d24d8c46259f364866422"
MONGO_PORT="27019"
CALLER_PWD="$(pwd)"

# Paths relative to packages/backend. Printed one per line.
mongo_suite_paths() {
  local f
  (
    cd "$ROOT"
    grep -R -l -E 'new MongoClient|MongoClient\.connect' \
      --include='*.test.ts' \
      packages/backend/tests packages/backend/src \
      | sort \
      | sed 's|^packages/backend/||'
  )
}

# Prints nothing. Runs bun test. Does not exec: the caller may own a mongod
# whose EXIT trap must still run.
run_default_suite() {
  local -a suite=()
  mapfile -t suite < <(mongo_suite_paths)
  if [[ ${#suite[@]} -eq 0 ]]; then
    echo "No Mongo-backed backend tests found" >&2
    exit 1
  fi
  cd "$ROOT/packages/backend"
  bun test "${suite[@]}"
}

if [[ -n "${MONGODB_URI:-}" ]]; then
  if [[ $# -eq 0 ]]; then
    run_default_suite
    exit $?
  fi
  cd "$CALLER_PWD"
  exec "$@"
fi

CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/teros-test-mongo"
BINDIR="$CACHE/mongodb-linux-x86_64-ubuntu2204-${MONGO_VERSION}/bin"
MONGOD="$BINDIR/mongod"

if [[ ! -x "$MONGOD" ]]; then
  mkdir -p "$CACHE"
  echo "Downloading MongoDB ${MONGO_VERSION}..."
  curl -fsSL "$MONGO_URL" -o "$CACHE/$MONGO_TARBALL"
  echo "${MONGO_SHA256}  $CACHE/$MONGO_TARBALL" | sha256sum -c -
  tar -xzf "$CACHE/$MONGO_TARBALL" -C "$CACHE"
fi
if [[ ! -x "$MONGOD" ]]; then
  echo "mongod ${MONGO_VERSION} is missing under ${BINDIR}" >&2
  exit 1
fi

if (echo >/dev/tcp/127.0.0.1/"$MONGO_PORT") >/dev/null 2>&1; then
  echo "127.0.0.1:${MONGO_PORT} is already in use. This script does not pick another port." >&2
  exit 1
fi

DBPATH="$(mktemp -d "${TMPDIR:-/tmp}/teros-test-mongo.XXXXXX")"
"$MONGOD" \
  --replSet rs0 \
  --bind_ip 127.0.0.1 \
  --port "$MONGO_PORT" \
  --dbpath "$DBPATH" \
  --wiredTigerCacheSizeGB 0.25 \
  --logpath "$DBPATH/mongod.log" \
  --fork

cleanup() {
  "$MONGOD" --dbpath "$DBPATH" --shutdown >/dev/null 2>&1 || true
  rm -rf "$DBPATH"
}
trap cleanup EXIT

if ! bun "$ROOT/scripts/test-mongo-init.mjs" "$MONGO_PORT"; then
  echo "mongod did not become a primary on 127.0.0.1:${MONGO_PORT}" >&2
  tail -n 40 "$DBPATH/mongod.log" >&2 || true
  exit 1
fi

export MONGODB_URI="mongodb://127.0.0.1:${MONGO_PORT}/?replicaSet=rs0"
export NODE_ENV="${NODE_ENV:-test}"
echo "MONGODB_URI=${MONGODB_URI}"

if [[ $# -eq 0 ]]; then
  run_default_suite
else
  cd "$CALLER_PWD"
  "$@"
fi
