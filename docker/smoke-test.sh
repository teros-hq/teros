#!/bin/sh
# Smoke test for a Compose install, without a browser: builds and starts the
# stack from this checkout, signs in as a smoke user and runs one tool in a
# plain runtime app (datetime), one bash command and one file write and read,
# each through the real path (backend -> container-agent -> app container).
# Exit 0 when every tool returned a result.
set -eu
cd "$(dirname "$0")/.."
. ./docker/ports.sh
started=$(date +%s)

secret() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32; else od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; fi
}

[ -f .env ] || cp .env.example .env
mkdir -p .secrets/system
[ -f .secrets/system/auth.json ] || printf '{ "sessionTokenSecret": "%s" }\n' "$(secret)" > .secrets/system/auth.json
[ -f .secrets/system/encryption.json ] || printf '{ "masterKey": "%s" }\n' "$(secret)" > .secrets/system/encryption.json
[ -f .secrets/system/admin.json ] || printf '{ "apiKey": "%s" }\n' "$(secret)" > .secrets/system/admin.json
[ -f .secrets/system/database.json ] || printf '{ "uri": "mongodb://mongodb:27017", "database": "teros" }\n' > .secrets/system/database.json
./docker/prepare.sh

if [ "${SMOKE_BUILD:-1}" = "1" ]; then
  echo "Building the Teros images from this checkout..."
  docker compose build --quiet backend frontend
fi
repo=$(sh ./docker/naming.sh name)
for name in mca-runtime mca-runtime-bash; do
  docker image inspect "$repo/$name:latest" >/dev/null 2>&1 || { ./docker/pull-runtimes.sh; break; }
done

docker compose up -d --quiet-pull
echo "Waiting for the backend..."
i=0
until docker compose exec -T backend node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 90 ]; then
    docker compose logs --tail=60 backend container-agent
    echo "The backend did not answer within 180s."
    exit 1
  fi
  sleep 2
done

if command -v curl >/dev/null 2>&1; then
  bp=$(backend_port)
  ap=$(app_port)
  i=0
  until curl -fsS -o /dev/null "http://localhost:$bp/health" && curl -fsS -o /dev/null "http://localhost:$ap/"; do
    i=$((i + 1))
    if [ "$i" -gt 30 ]; then
      echo "FAIL host ports: http://localhost:$bp/health or http://localhost:$ap/ does not answer (TEROS_BACKEND_PORT=$bp, TEROS_APP_PORT=$ap)."
      exit 1
    fi
    sleep 2
  done
  config=$(curl -fsS "http://localhost:$ap/config.js")
  want=$(ports_env_value EXPO_PUBLIC_BACKEND_URL)
  if [ -z "$want" ] && [ -z "${EXPO_PUBLIC_BACKEND_URL+set}" ] && ! grep -q '^EXPO_PUBLIC_BACKEND_URL=' .env; then
    want="http://localhost:$bp"
  fi
  case "$config" in
    *"backendUrl:\"$want\""*) echo "PASS host ports: backend on :$bp, web app on :$ap, its config.js points at $want" ;;
    *) echo "FAIL host ports: config.js on :$ap does not point at $want: $config"; exit 1 ;;
  esac
fi

email=smoke@teros.local
password=$(secret)
if docker compose exec -T backend npx tsx src/scripts/create-user.ts "$email" "$password" Smoke --role user >/dev/null 2>&1; then
  :
else
  docker compose exec -T backend npx tsx src/scripts/set-password.ts "$email" "$password" >/dev/null
  docker compose exec -T mongodb mongosh --quiet --norc teros --eval 'db.users.updateOne({"profile.email":"smoke@teros.local"},{$set:{role:"user"}})' >/dev/null
fi

status=0
docker compose exec -T -e SMOKE_EMAIL="$email" -e SMOKE_PASSWORD="$password" backend tsx src/scripts/compose-smoke.ts || status=$?
if [ "$status" -ne 0 ]; then
  docker compose logs --tail=80 container-agent
fi
echo "Smoke test finished in $(( $(date +%s) - started ))s (exit $status)."
exit "$status"
