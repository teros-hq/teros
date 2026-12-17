#!/usr/bin/env bash
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
COMPOSE="$ROOT/docker-compose.yml"

fail() {
  echo "FAIL: $*"
  exit 1
}

service_block() {
  awk -v want="$1" '
    /^services:[[:space:]]*$/ { insvc = 1; next }
    /^[^[:space:]#]/ { insvc = 0 }
    insvc && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc); next }
    insvc && svc == want && !/^[[:space:]]*#/ { print }
  ' "$COMPOSE"
}

for svc in backend container-agent frontend; do
  block=$(service_block "$svc")
  [ -n "$block" ] || fail "service $svc not found in docker-compose.yml"
  stripped=$(printf '%s\n' "$block" | sed -e 's/\${TEROS_BACKEND_PORT:-10001}/BACKEND_PORT/g' -e 's/\${TEROS_APP_PORT:-10002}/APP_PORT/g')
  left=$(printf '%s\n' "$stripped" | grep -nE '1000[12]' || true)
  [ -z "$left" ] || fail "$svc still has a literal host port: $left"
  literal=$(printf '%s\n' "$stripped" | grep -vE '^[[:space:]]*test:' | grep -nE '(localhost|127\.0\.0\.1):[0-9]' || true)
  [ -z "$literal" ] || fail "$svc has a localhost address with a literal port: $literal"
done
echo "ok - backend, container-agent and frontend have no literal host port and no localhost address with a literal port"

backend=$(service_block backend)
frontend=$(service_block frontend)
printf '%s\n' "$backend" | grep -qF -- '- "127.0.0.1:${TEROS_BACKEND_PORT:-10001}:3000"' || fail "the backend does not publish TEROS_BACKEND_PORT"
printf '%s\n' "$frontend" | grep -qF -- '- "127.0.0.1:${TEROS_APP_PORT:-10002}:80"' || fail "the frontend does not publish TEROS_APP_PORT"
public_backend='${SERVER_BASE_URL:-${EXPO_PUBLIC_BACKEND_URL:-http://localhost:${TEROS_BACKEND_PORT:-10001}}}'
printf '%s\n' "$backend" | grep -qxF "      SERVER_BASE_URL: $public_backend" || fail "SERVER_BASE_URL is not built from SERVER_BASE_URL, EXPO_PUBLIC_BACKEND_URL, then TEROS_BACKEND_PORT"
printf '%s\n' "$backend" | grep -qxF "      STATIC_BASE_URL: $public_backend/static" || fail "STATIC_BASE_URL does not follow SERVER_BASE_URL"
grep -qE '^# SERVER_BASE_URL=' "$ROOT/.env.example" || fail ".env.example does not document SERVER_BASE_URL"
printf '%s\n' "$backend" | grep -qF 'APP_URL: ${APP_URL:-http://localhost:${TEROS_APP_PORT:-10002}}' || fail "APP_URL is not built from TEROS_APP_PORT"
printf '%s\n' "$frontend" | grep -qF 'TEROS_BACKEND_URL: ${EXPO_PUBLIC_BACKEND_URL-http://localhost:${TEROS_BACKEND_PORT:-10001}}' || fail "the web app's backend address is not built from TEROS_BACKEND_PORT"
printf '%s\n' "$frontend" | grep -qF 'TEROS_WS_URL: ${EXPO_PUBLIC_WS_URL-ws://localhost:${TEROS_BACKEND_PORT:-10001}/ws}' || fail "the web app's websocket address is not built from TEROS_BACKEND_PORT"
echo "ok - published ports and every address follow TEROS_BACKEND_PORT and TEROS_APP_PORT, with today's values as defaults"

for key in APP_URL EXPO_PUBLIC_BACKEND_URL EXPO_PUBLIC_WS_URL STATIC_BASE_URL SERVER_BASE_URL; do
  if grep -E "^$key=" "$ROOT/.env.example" | grep -qE '(localhost|127\.0\.0\.1):[0-9]'; then
    fail ".env.example sets $key to a localhost address with a literal port"
  fi
done
grep -qx 'TEROS_BACKEND_PORT=10001' "$ROOT/.env.example" || fail ".env.example does not document TEROS_BACKEND_PORT"
grep -qx 'TEROS_APP_PORT=10002' "$ROOT/.env.example" || fail ".env.example does not document TEROS_APP_PORT"
echo "ok - .env.example sets the two ports and no address with a literal port"

mongodb=$(service_block mongodb)
qdrant=$(service_block qdrant)
printf '%s\n' "$mongodb" | grep -qF -- '- "127.0.0.1:${TEROS_MONGODB_PORT:-27017}:27017"' || fail "mongodb: with TEROS_MONGODB_PORT unset (the cloud) it must publish 127.0.0.1:27017"
printf '%s\n' "$qdrant" | grep -qF -- '- "127.0.0.1:${TEROS_QDRANT_PORT:-6333}:6333"' || fail "qdrant: with TEROS_QDRANT_PORT unset (the cloud) it must publish 127.0.0.1:6333"
echo "ok - with the map variables unset, mongodb is on 127.0.0.1:27017 and qdrant on 127.0.0.1:6333"

echo "compose-ports: all passed"
