#!/usr/bin/env bash
# datastore-isolation P0b — create or upgrade the Mongo role users on an EXISTING deployment.
#
# Why this exists: docker/mongo-init/ only runs on a FRESH data volume. A running
# deployment keeps its volume, so the users are created, or given the roles a
# newer Teros needs, here.
#
# Order on an existing volume (the official image starts mongod with --auth as
# soon as MONGO_INITDB_ROOT_USERNAME/PASSWORD are set):
#   1. Set MONGO_* in .env (see .env.example) and start mongodb with
#      docker/compose/auth.yml (COMPOSE_FILE in .env, or -f on every call).
#   2. Run this script from the repo root. It runs inside the mongodb container
#      and reads every name and password from that container's environment, so
#      no password is on a command line. If `admin` has no users yet, root is
#      created first through the localhost exception.
#   3. The rw user gets readWrite and dbAdmin (migrations set collection
#      validators) on the Teros database and readWrite on the Station database
#      (agentapps, 1.7.0); the ro user read on both. Idempotent: an existing user
#      keeps its password and is granted the roles it lacks.
#
# The container is the install's mongodb service (docker compose ps), or MONGO_CONTAINER.
set -euo pipefail

CONTAINER="${MONGO_CONTAINER:-$(docker compose ps -q mongodb 2>/dev/null | head -n 1)}"
[ -n "$CONTAINER" ] || { echo "[mongo-create-users] no running mongodb container here; start it, or set MONGO_CONTAINER" >&2; exit 1; }

STATION_DB=${AGENT_APPS_STATION_DATABASE:-}
if [ -z "$STATION_DB" ] && [ -f .env ]; then
  STATION_DB=$(sed -n 's/^AGENT_APPS_STATION_DATABASE=//p' .env | tail -n 1 | sed 's/[[:space:]]#.*$//; s/["'\''[:space:]]//g')
fi
STATION_DB=${STATION_DB:-agentapps}
if ! [[ "$STATION_DB" =~ ^[A-Za-z0-9_-]{1,63}$ ]]; then
  echo "[mongo-create-users] AGENT_APPS_STATION_DATABASE is not a database name: $STATION_DB" >&2
  exit 1
fi

docker exec -i -e MONGO_STATION_DATABASE="$STATION_DB" "$CONTAINER" sh -c 'f=$(mktemp) && cat > "$f" && mongosh --quiet --norc --file "$f"; rc=$?; rm -f "$f"; exit $rc' <<'JS'
const env = process.env;
const admin = db.getSiblingDB('admin');
for (const name of ['MONGO_INITDB_ROOT_USERNAME', 'MONGO_INITDB_ROOT_PASSWORD', 'MONGO_RW_PASSWORD', 'MONGO_RO_PASSWORD']) {
  if (!env[name]) {
    print(`[mongo-create-users] the mongodb container has no ${name}: start it with docker/compose/auth.yml and MONGO_* in .env`);
    quit(1);
  }
}
let signedIn = false;
try {
  signedIn = admin.auth(env.MONGO_INITDB_ROOT_USERNAME, env.MONGO_INITDB_ROOT_PASSWORD).ok === 1;
} catch (e) {
  signedIn = false;
}
if (!signedIn) {
  admin.createUser({ user: env.MONGO_INITDB_ROOT_USERNAME, pwd: env.MONGO_INITDB_ROOT_PASSWORD, roles: [{ role: 'root', db: 'admin' }] });
  print(`[mongo-create-users] admin had no users — created ${env.MONGO_INITDB_ROOT_USERNAME} through the localhost exception`);
  admin.auth(env.MONGO_INITDB_ROOT_USERNAME, env.MONGO_INITDB_ROOT_PASSWORD);
}
const dbName = env.MONGO_INITDB_DATABASE || 'teros';
const stationDbName = env.MONGO_STATION_DATABASE || 'agentapps';
const users = [
  {
    user: env.MONGO_RW_USER || 'teros_rw',
    pwd: env.MONGO_RW_PASSWORD,
    roles: [{ role: 'readWrite', db: dbName }, { role: 'dbAdmin', db: dbName }, { role: 'readWrite', db: stationDbName }],
  },
  { user: env.MONGO_RO_USER || 'teros_ro', pwd: env.MONGO_RO_PASSWORD, roles: [{ role: 'read', db: dbName }, { role: 'read', db: stationDbName }] },
];
for (const u of users) {
  const said = u.roles.map((r) => `${r.role} on ${r.db}`).join(', ');
  if (admin.getUser(u.user)) {
    admin.grantRolesToUser(u.user, u.roles);
    print(`[mongo-create-users] ${u.user} exists — granted ${said}`);
  } else {
    admin.createUser({ user: u.user, pwd: u.pwd, roles: u.roles });
    print(`[mongo-create-users] created ${u.user} (${said})`);
  }
}
JS
echo "[mongo-create-users] done. The backend and the Station connect as ${MONGO_RW_USER:-teros_rw} (docker/compose/auth.yml)."
