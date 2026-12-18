#!/usr/bin/env bash
# docker/start.sh refuses taken ports before `docker compose up`, using stub
# ss/lsof/docker on the PATH. Exits non-zero on the first failed assertion.
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-start-preflight.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  exit 1
}

make_tools() {
  bin=$1
  mkdir -p "$bin"
  for tool in sh bash awk sed sort grep head tail cat dirname tr mktemp rm od; do
    real=$(command -v "$tool" 2>/dev/null || true)
    [ -n "$real" ] && ln -sf "$real" "$bin/$tool"
  done
}

write_docker_stub() {
  cat > "$1/docker" <<'EOF'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$1 ${2:-}" in
  "compose ps")
    if [ -n "${STUB_OLD_PS:-}" ]; then
      case "$*" in
        *--format*) echo "format value could not be parsed" >&2; exit 1 ;;
        *-q*) echo abc123 ;;
      esac
    else
      printf '%s\n' "${OWN_PORTS:-}"
    fi
    ;;
  "compose up") ;;
  "ps --filter")
    case "$3" in
      "publish=${OTHER_CONTAINER_PORT:-none}") echo "${OTHER_CONTAINER_NAME:-}" ;;
      "id=abc123") [ -n "${STUB_OLD_PS:-}" ] && printf '%s\n' "${OWN_PORTS:-}" ;;
    esac
    ;;
esac
exit 0
EOF
  chmod +x "$1/docker"
}

write_ss_stub() {
  cat > "$1/ss" <<'EOF'
#!/bin/sh
echo "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process"
for entry in ${TAKEN:-}; do
  port=${entry%%=*}
  proc=${entry#*=}
  name=${proc%%/*}
  pid=${proc#*/}
  echo "LISTEN 0 4096 127.0.0.1:$port 0.0.0.0:* users:((\"$name\",pid=$pid,fd=3))"
done
echo "LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:((\"sshd\",pid=1,fd=3))"
EOF
  chmod +x "$1/ss"
}

write_lsof_stub() {
  cat > "$1/lsof" <<'EOF'
#!/bin/sh
want=
for arg in "$@"; do
  case "$arg" in -iTCP:*) want=${arg#-iTCP:} ;; esac
done
found=1
for entry in ${TAKEN:-}; do
  port=${entry%%=*}
  proc=${entry#*=}
  if [ "$port" = "$want" ]; then
    echo "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME"
    echo "${proc%%/*} ${proc#*/} me 3u IPv4 0x1 0t0 TCP 127.0.0.1:$port (LISTEN)"
    found=0
  fi
done
exit $found
EOF
  chmod +x "$1/lsof"
}

setup_case() {
  tools=$1
  case_dir="$SCRATCH/$2"
  mkdir -p "$case_dir/repo/docker"
  cp "$ROOT/docker/start.sh" "$case_dir/repo/docker/start.sh"
  cp "$ROOT/docker/ports.sh" "$case_dir/repo/docker/ports.sh"
  mkdir -p "$case_dir/repo/docker/devmode"
  cp "$ROOT/docker/devmode/compose-env.sh" "$case_dir/repo/docker/devmode/compose-env.sh"
  cp "$ROOT/docker-compose.yml" "$case_dir/repo/docker-compose.yml"
  cat > "$case_dir/repo/docker/prepare.sh" <<'EOF'
#!/bin/sh
echo "prepare" >> "$STUB_LOG"
EOF
  cat > "$case_dir/repo/docker/db-ports.sh" <<'EOF2'
#!/bin/sh
echo "db-ports" >> "$STUB_LOG"
EOF2
  chmod +x "$case_dir/repo/docker/start.sh" "$case_dir/repo/docker/prepare.sh"
  make_tools "$case_dir/bin"
  write_docker_stub "$case_dir/bin"
  case "$tools" in
    *ss*) write_ss_stub "$case_dir/bin" ;;
  esac
  case "$tools" in
    *lsof*) write_lsof_stub "$case_dir/bin" ;;
  esac
  : > "$case_dir/log"
}

run_start() {
  env -i HOME="$HOME" PATH="$case_dir/bin" STUB_LOG="$case_dir/log" "$@" \
    sh "$case_dir/repo/docker/start.sh" > "$SCRATCH/out" 2>&1 < /dev/null
}

setup_case ss free-ss
run_start TAKEN= || fail "free ports (ss): start.sh exited non-zero"
grep -q '^docker compose up' "$case_dir/log" || fail "free ports (ss): compose up was not run"
grep -q 'already in use' "$SCRATCH/out" && fail "free ports (ss): printed a port warning"
echo "ok - free ports pass with ss"

setup_case lsof free-lsof
run_start TAKEN= || fail "free ports (lsof): start.sh exited non-zero"
grep -q '^docker compose up' "$case_dir/log" || fail "free ports (lsof): compose up was not run"
echo "ok - free ports pass with lsof"

setup_case none free-busybox-lsof
printf '#!/bin/sh\nprintf "1\\t/bin/busybox\\t0\\t/dev/null\\n1\\t/bin/busybox\\t3\\tsocket:[42]\\n"\n' > "$case_dir/bin/lsof"
chmod +x "$case_dir/bin/lsof"
run_start TAKEN= || fail "free ports (BusyBox lsof): start.sh exited non-zero"
grep -q '^docker compose up' "$case_dir/log" || fail "free ports (BusyBox lsof): compose up was not run"
echo "ok - free ports pass with BusyBox lsof"

setup_case ss taken-ss
if run_start TAKEN="6333=qdrant/4242"; then fail "taken 6333 (ss): start.sh exited 0"; fi
grep -q '^docker compose up' "$case_dir/log" && fail "taken 6333 (ss): compose up ran"
grep -q '^prepare' "$case_dir/log" && fail "taken 6333 (ss): prepare.sh ran"
grep -q 'Port 6333 is already in use by qdrant (pid 4242)' "$SCRATCH/out" || fail "taken 6333 (ss): message lacks port or holder"
grep -q 'kill 4242' "$SCRATCH/out" || fail "taken 6333 (ss): message lacks how to free it"
[ "$(grep -c 'already in use' "$SCRATCH/out")" -eq 1 ] || fail "taken 6333 (ss): expected exactly one port line"
echo "ok - taken 6333 stops before compose up (ss)"

setup_case lsof taken-lsof
if run_start TAKEN="6333=mongod/77 27017=mongod/78"; then fail "taken ports (lsof): start.sh exited 0"; fi
grep -q '^docker compose up' "$case_dir/log" && fail "taken ports (lsof): compose up ran"
grep -q 'Port 6333 is already in use by mongod (pid 77)' "$SCRATCH/out" || fail "taken 6333 (lsof): message lacks port or holder"
grep -q 'Port 27017 is already in use by mongod (pid 78)' "$SCRATCH/out" || fail "taken 27017 (lsof): message lacks port or holder"
[ "$(grep -c 'already in use' "$SCRATCH/out")" -eq 2 ] || fail "taken ports (lsof): expected one line per taken port"
echo "ok - one line per taken port (lsof)"

setup_case ss own-container
run_start TAKEN="6333=docker-proxy/9" OWN_PORTS="127.0.0.1:6333->6333/tcp" || fail "own container on 6333: start.sh exited non-zero"
grep -q '^docker compose up' "$case_dir/log" || fail "own container on 6333: compose up was not run"
echo "ok - a port held by Teros's own container passes"

setup_case ss own-container-old-compose
run_start STUB_OLD_PS=1 TAKEN="10001=docker-proxy/9" OWN_PORTS="127.0.0.1:10001->3000/tcp" || fail "own container, old compose ps: start.sh exited non-zero"
grep -q 'already in use' "$SCRATCH/out" && fail "own container, old compose ps: refused its own port"
grep -q '^docker compose up' "$case_dir/log" || fail "own container, old compose ps: compose up was not run"
echo "ok - a Compose whose ps has no --format template still recognises its own ports"

setup_case ss other-container
if run_start TAKEN="6333=docker-proxy/9" OTHER_CONTAINER_PORT=6333 OTHER_CONTAINER_NAME=old-qdrant; then fail "other container on 6333: start.sh exited 0"; fi
grep -q 'Port 6333 is already in use by container old-qdrant; stop it with: docker stop old-qdrant' "$SCRATCH/out" || fail "other container on 6333: message lacks container name"
grep -q '^docker compose up' "$case_dir/log" && fail "other container on 6333: compose up ran"
echo "ok - a port held by another container names it"

setup_case none no-tools
run_start TAKEN="6333=qdrant/4242" || fail "no ss/lsof: start.sh exited non-zero"
grep -q 'already in use' "$SCRATCH/out" && fail "no ss/lsof: printed a port warning"
grep -q '^docker compose up' "$case_dir/log" || fail "no ss/lsof: compose up was not run"
echo "ok - passes silently without ss and lsof"


write_reset_override() {
  cat > "$case_dir/repo/docker-compose.override.yml" <<'EOF2'
services:
  mongodb:
    ports: !reset []
  qdrant:
    ports: !reset []
EOF2
}

setup_case ss db-ports-order
run_start TAKEN= || fail "db-ports order: start.sh exited non-zero"
[ "$(grep -v '^docker' "$case_dir/log" | tr '\n' ' ')" = "db-ports prepare " ] || fail "db-ports order: expected db-ports then prepare, got: $(tr '\n' ' ' < "$case_dir/log")"
echo "ok - db-ports.sh runs before the port check and prepare.sh"

setup_case ss reset-override
write_reset_override
run_start TAKEN="6333=qdrant/4242 27017=mongod/78" || fail "reset override: start.sh exited non-zero"
grep -q 'already in use' "$SCRATCH/out" && fail "reset override: asked for 6333 or 27017"
grep -q '^docker compose up' "$case_dir/log" || fail "reset override: compose up was not run"
echo "ok - with the override, taken 6333 and 27017 do not stop the start"

setup_case lsof reset-override-backend-taken
write_reset_override
run_start TEROS_PORT_CONFLICT=next TAKEN="6333=qdrant/4242 10001=node/55" || fail "reset override, 10001 taken: start.sh exited non-zero"
grep -q 'Port 10001 (TEROS_BACKEND_PORT) is in use by node (pid 55).' "$SCRATCH/out" || fail "reset override, 10001 taken: message lacks port or holder"
[ "$(grep -c 'in use' "$SCRATCH/out")" -eq 1 ] || fail "reset override, 10001 taken: expected only the 10001 line"
grep -q '^docker compose up' "$case_dir/log" || fail "reset override, 10001 taken: compose up did not run"
echo "ok - with the override, 10001 and 10002 are still checked (and 10001 moves when the answer is next)"

setup_case ss other-override
printf 'services:\n  mongodb:\n    environment:\n      EXTRA: "1"\n' > "$case_dir/repo/docker-compose.override.yml"
if run_start TAKEN="27017=mongod/78"; then fail "override without a port reset: start.sh exited 0"; fi
grep -q 'Port 27017 is already in use by mongod (pid 78)' "$SCRATCH/out" || fail "override without a port reset: 27017 not checked"
echo "ok - an override that keeps the ports still has 27017 checked"

run_start_args() {
  args=$1
  shift
  env -i HOME="$HOME" PATH="$case_dir/bin" STUB_LOG="$case_dir/log" "$@" \
    sh "$case_dir/repo/docker/start.sh" $args > "$SCRATCH/out" 2>&1 < /dev/null
}

env_line() { sed -n "s/^$1=//p" "$case_dir/repo/.env" | tail -n 1; }

setup_case ss ports-from-env
printf 'TEROS_BACKEND_PORT=10011\nTEROS_APP_PORT=10012\n' > "$case_dir/repo/.env"
run_start TAKEN="10001=nginx/5 10002=nginx/5" || fail "ports from .env: start.sh exited non-zero"
grep -q 'already in use' "$SCRATCH/out" && fail "ports from .env: checked the default ports"
grep -q '^docker compose up' "$case_dir/log" || fail "ports from .env: compose up was not run"
grep -q 'Frontend: http://localhost:10012$' "$SCRATCH/out" || fail "ports from .env: wrong address in the starting line"
grep -q 'New address\|To use other ports' "$SCRATCH/out" && fail "ports from .env: talked about moving although nothing moved"
echo "ok - the ports in .env are the ones checked and shown"

setup_case ss saved-port-taken-no-answer
printf 'TEROS_APP_PORT=10012\n' > "$case_dir/repo/.env"
if run_start TAKEN="10012=python3/42"; then fail "saved port taken, nobody to ask: start.sh exited 0"; fi
grep -q 'Port 10012 (TEROS_APP_PORT) is in use by python3 (pid 42).' "$SCRATCH/out" || fail "saved port taken, nobody to ask: does not say which port and what holds it"
grep -q 'Next free port: 10014 for the web app (the backend stays on 10001).' "$SCRATCH/out" || fail "saved port taken, nobody to ask: does not name the next free port"
grep -q 'There is no terminal to ask, so Teros was not started.' "$SCRATCH/out" || fail "saved port taken, nobody to ask: does not say why it stopped"
grep -q 'TEROS_PORT_CONFLICT=next ./docker/start.sh' "$SCRATCH/out" || fail "saved port taken, nobody to ask: does not name the variable"
[ "$(env_line TEROS_APP_PORT)" = 10012 ] || fail "saved port taken, nobody to ask: moved the port by itself"
grep -q '^docker compose up' "$case_dir/log" && fail "saved port taken, nobody to ask: compose up ran"
echo "ok - a saved port taken and nobody to ask: start.sh stops, names the next free port and TEROS_PORT_CONFLICT, moves nothing"

setup_case ss saved-port-taken-stop
printf 'TEROS_APP_PORT=10012\n' > "$case_dir/repo/.env"
if run_start TEROS_PORT_CONFLICT=stop TAKEN="10012=python3/42"; then fail "TEROS_PORT_CONFLICT=stop: start.sh exited 0"; fi
grep -q 'Teros was not started, as you chose.' "$SCRATCH/out" || fail "TEROS_PORT_CONFLICT=stop: does not say it stopped as chosen"
[ "$(env_line TEROS_APP_PORT)" = 10012 ] || fail "TEROS_PORT_CONFLICT=stop: moved the port"
echo "ok - TEROS_PORT_CONFLICT=stop stops and moves nothing"

setup_case ss saved-port-taken
printf 'TEROS_APP_PORT=10012\nAPP_URL=http://localhost:10012      # app\nEXPO_PUBLIC_BACKEND_URL=http://localhost:10001\nCORS_ALLOWED_ORIGINS=http://localhost:100123\n' > "$case_dir/repo/.env"
run_start TEROS_PORT_CONFLICT=next TAKEN="10012=python3/42 10013=python3/43" || fail "saved port taken: start.sh exited non-zero"
new=$(env_line TEROS_APP_PORT)
[ "$new" = 10014 ] || fail "saved port taken: TEROS_APP_PORT=$new is not the next free port (10014)"
grep -q "Teros uses 10014 and saves it in .env." "$SCRATCH/out" || fail "saved port taken: no line saying where Teros moved"
[ "$(env_line APP_URL)" = "http://localhost:$new      # app" ] || fail "saved port taken: APP_URL not moved with the port"
[ "$(env_line EXPO_PUBLIC_BACKEND_URL)" = 'http://localhost:10001' ] || fail "saved port taken: the backend address changed"
[ "$(env_line CORS_ALLOWED_ORIGINS)" = 'http://localhost:100123' ] || fail "saved port taken: a longer port that starts the same was changed"
grep -q '^docker compose up' "$case_dir/log" || fail "saved port taken: compose up was not run"
grep -q "^  New address: http://localhost:$new  (was http://localhost:10012; port 10012 is now used by python3 (pid 42))\$" "$SCRATCH/out" || fail "saved port taken: the new address, the old one and why are not printed on their own line"
grep -q 'To use other ports: set TEROS_APP_PORT and TEROS_BACKEND_PORT in .env' "$SCRATCH/out" || fail "saved port taken: does not say how to choose the ports"
echo "ok - a saved port taken, answer next: the next free port, the address moved in .env and the new address printed"

setup_case ss move-both
: > "$case_dir/repo/.env"
run_start TEROS_PORT_CONFLICT=next TAKEN="10001=nginx/5 10002=nginx/5 10004=nginx/6" || fail "both taken: start.sh exited non-zero"
b=$(env_line TEROS_BACKEND_PORT); a=$(env_line TEROS_APP_PORT)
[ "$b" = 10005 ] && [ "$a" = 10006 ] || fail "both taken: expected the two free neighbours 10005 and 10006, got $b and $a"
grep -q "Frontend: http://localhost:$a\$" "$SCRATCH/out" || fail "both taken: last line does not show the new address"
echo "ok - both ports taken, answer next: the lowest two free neighbours above them, in order"

setup_case ss shell-fixed
printf 'TEROS_APP_PORT=10012\n' > "$case_dir/repo/.env"
run_start TEROS_PORT_CONFLICT=next TEROS_APP_PORT=10012 TAKEN="10012=python3/42" || fail "port fixed in the shell: start.sh exited non-zero"
[ "$(env_line TEROS_APP_PORT)" = 10014 ] || fail "port fixed in the shell: not the next free port"
grep -q "Port 10012 (TEROS_APP_PORT, set in your shell) is in use by python3 (pid 42)." "$SCRATCH/out" || fail "port fixed in the shell: does not say the asked port is in use"
echo "ok - a port asked for in the shell and taken: the next free one when the answer is next"

setup_case ss backend-taken-skips-map
: > "$case_dir/repo/.env"
run_start TEROS_PORT_CONFLICT=next TAKEN="10001=nginx/5" || fail "backend taken: start.sh exited non-zero"
[ "$(env_line TEROS_BACKEND_PORT)" = 10003 ] || fail "backend taken: expected 10003 (10002 is the web app's), got $(env_line TEROS_BACKEND_PORT)"
setup_case ss app-taken-skips-map
: > "$case_dir/repo/.env"
run_start TEROS_PORT_CONFLICT=next TAKEN="10002=nginx/5 10003=nginx/5 10004=nginx/5 10005=nginx/5 10006=nginx/5 10007=nginx/5 10008=nginx/5 10009=nginx/5" || fail "app taken up to 10009: start.sh exited non-zero"
[ "$(env_line TEROS_APP_PORT)" = 10014 ] || fail "app taken up to 10009: expected 10014 (10010 to 10013 are Teros's), got $(env_line TEROS_APP_PORT)"
echo "ok - the next free ports never land on a port of the map"

setup_case ss publish-db-map
printf 'TEROS_MONGODB_PORT=10010\nTEROS_QDRANT_PORT=10012\n' > "$case_dir/repo/.env"
if run_start TAKEN="10010=mongod/9"; then fail "map database port taken: start.sh exited 0"; fi
grep -q 'Port 10010 is already in use by mongod (pid 9)' "$SCRATCH/out" || fail "map database port taken: 10010 not checked"
setup_case ss publish-db-map-ignores-27017
printf 'TEROS_MONGODB_PORT=10010\nTEROS_QDRANT_PORT=10012\n' > "$case_dir/repo/.env"
run_start TAKEN="27017=mongod/9 6333=qdrant/8" || fail "27017 and 6333 taken, map ports free: start.sh exited non-zero"
echo "ok - published database ports are the map's, 27017 and 6333 do not matter"

if grep -q 'random' "$ROOT/docker/ports.sh" "$ROOT/docker/start.sh"; then fail "a random port is still picked somewhere"; fi
echo "ok - no random ports"

write_publishing_db_ports() {
  cat > "$case_dir/repo/docker/db-ports.sh" <<'EOF2'
#!/bin/sh
echo "db-ports" >> "$STUB_LOG"
[ "${TEROS_DB_PORTS_DONE:-}" = 1 ] && exit 0
if grep -q '^TEROS_PUBLISH_DB_PORTS=1' .env; then rm -f docker-compose.override.yml; exit 0; fi
printf 'services:\n  mongodb:\n    ports: !reset []\n  qdrant:\n    ports: !reset []\n' > docker-compose.override.yml
EOF2
}

setup_case ss publish-db-taken
write_publishing_db_ports
printf 'TEROS_PUBLISH_DB_PORTS=1\n' > "$case_dir/repo/.env"
run_start TAKEN="27017=mongod/9" || fail "TEROS_PUBLISH_DB_PORTS=1 and 27017 taken: start.sh exited non-zero"
grep -q 'Port 27017 is in use by mongod (pid 9), so MongoDB and Qdrant stay inside Docker: TEROS_PUBLISH_DB_PORTS is now 0 in .env (set it back to 1 once 27017 is free).' "$SCRATCH/out" || fail "TEROS_PUBLISH_DB_PORTS=1 and 27017 taken: does not say it keeps them off"
[ "$(env_line TEROS_PUBLISH_DB_PORTS)" = 0 ] || fail "TEROS_PUBLISH_DB_PORTS=1 and 27017 taken: setting not 0"
grep -q 'ports: !reset' "$case_dir/repo/docker-compose.override.yml" || fail "TEROS_PUBLISH_DB_PORTS=1 and 27017 taken: no override"
grep -q '^docker compose up' "$case_dir/log" || fail "TEROS_PUBLISH_DB_PORTS=1 and 27017 taken: compose up did not run"
echo "ok - published database ports that are taken are kept off the host instead of stopping"

setup_case ss station-port-taken
printf 'AGENT_APPS_STATION_PUBLIC_URL=http://localhost:10031\n' > "$case_dir/repo/.env"
run_start TAKEN="10031=whisper/7" || fail "10031 taken: start.sh exited non-zero"
[ "$(env_line TEROS_STATION_PORT)" = 10032 ] || fail "10031 taken: TEROS_STATION_PORT=$(env_line TEROS_STATION_PORT), expected the next free port 10032"
[ "$(env_line AGENT_APPS_STATION_PUBLIC_URL)" = 'http://localhost:10032' ] || fail "10031 taken: the Station's public URL did not move with its port"
grep -q 'already in use\|There is no terminal' "$SCRATCH/out" && fail "10031 taken: asked or warned about the Station port"
grep -qi 'station' "$SCRATCH/out" && fail "10031 taken: talked about the Station"
grep -q '^docker compose up' "$case_dir/log" || fail "10031 taken: compose up was not run"
echo "ok - a taken 10031 moves the Station to the next free port, saved in .env, without a question"

setup_case ss station-port-own
printf 'TEROS_STATION_PORT=10032\n' > "$case_dir/repo/.env"
run_start TAKEN="10032=docker-proxy/9" OWN_PORTS="127.0.0.1:10032->10031/tcp" || fail "Station on its own port: start.sh exited non-zero"
[ "$(env_line TEROS_STATION_PORT)" = 10032 ] || fail "Station on its own port: moved it"
echo "ok - the Station keeps a saved port its own container holds"

setup_case ss station-port-not-in-map
: > "$case_dir/repo/.env"
run_start TEROS_PORT_CONFLICT=next TAKEN="10029=nginx/5 10030=nginx/5" TEROS_APP_PORT=10029 || fail "web app moving past 10031: start.sh exited non-zero"
[ "$(env_line TEROS_APP_PORT)" = 10032 ] || fail "web app moving past 10031: expected 10032 (10031 is the Station's), got $(env_line TEROS_APP_PORT)"
echo "ok - the backend and web app never move onto the Station's port"

setup_case ss compose-file-missing-override
printf 'FOO=bar\nCOMPOSE_FILE=docker-compose.yml:docker-compose.override.yml\n' > "$case_dir/repo/.env"
run_start TAKEN= || fail "COMPOSE_FILE naming a missing override: start.sh exited non-zero"
stub=$(. "$ROOT/docker/ports.sh"; printf '%s' "$TEROS_OVERRIDE_STUB")
[ -n "$stub" ] && [ -f "$case_dir/repo/docker-compose.override.yml" ] && [ "$(cat "$case_dir/repo/docker-compose.override.yml")" = "$stub" ] || fail "COMPOSE_FILE naming a missing override: no stub written"
head -n 1 "$case_dir/repo/docker-compose.override.yml" | grep -qx '# teros: generated stub override' || fail "COMPOSE_FILE naming a missing override: the stub does not start with its marker"
[ "$(env_line COMPOSE_FILE)" = 'docker-compose.yml:docker-compose.override.yml' ] || fail "COMPOSE_FILE naming a missing override: COMPOSE_FILE changed"
grep -q '^docker compose up' "$case_dir/log" || fail "COMPOSE_FILE naming a missing override: compose up was not run"
echo "ok - a COMPOSE_FILE that names a missing override starts, with the stub and COMPOSE_FILE untouched"

setup_case ss custom-override
printf 'services:\n  backend:\n    environment:\n      MINE: "1"\n' > "$case_dir/repo/docker-compose.override.yml"
cp "$case_dir/repo/docker-compose.override.yml" "$SCRATCH/custom-copy"
run_start TAKEN= || fail "custom override: start.sh exited non-zero"
cmp -s "$case_dir/repo/docker-compose.override.yml" "$SCRATCH/custom-copy" || fail "custom override: the file was changed"
echo "ok - a customized override is kept as it is"

echo "start-preflight: all passed"
