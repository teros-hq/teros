#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

new_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
  fi
}

effective_token() {
  raw=$(sed -n 's/^CONTAINER_AGENT_TOKEN=//p' .env | tail -n 1)
  raw=$(printf '%s' "$raw" | sed 's/^[[:space:]]*//')
  case "$raw" in
    \#*) printf '%s' "$raw" ;;
    \"*) printf '%s' "$raw" | sed 's/^"\([^"]*\)".*/\1/' ;;
    \'*) printf '%s' "$raw" | sed "s/^'\([^']*\)'.*/\1/" ;;
    *) printf '%s' "$raw" | sed 's/[[:space:]]#.*$//; s/[[:space:]]*$//' ;;
  esac
}

ensure_agent_token() {
  [ -f .env ] || return 0
  token=$(effective_token)
  case "$token" in
    "" | *[[:space:]]* | *\#*) ;;
    *) return 0 ;;
  esac
  fresh=$(new_token)
  awk -v t="$fresh" '
    /^CONTAINER_AGENT_TOKEN=/ { print "CONTAINER_AGENT_TOKEN=" t; done = 1; next }
    { print }
    END { if (!done) print "CONTAINER_AGENT_TOKEN=" t }
  ' .env > .env.prepare.tmp
  cat .env.prepare.tmp > .env
  rm -f .env.prepare.tmp
  echo "CONTAINER_AGENT_TOKEN was empty or placeholder text; wrote a new random token to .env."
}

copy_out_of_backend() {
  cid=$1
  src=$2
  dst=$3
  mounts=$(docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$cid" 2>/dev/null || true)
  if printf '%s\n' "$mounts" | grep -qx "$src"; then
    return 0
  fi
  image=$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null) || return 0
  mkdir -p data
  if docker cp "$cid:$src" - 2>/dev/null | docker run --rm -i --user 0 --network none --entrypoint sh \
      -v "$PWD/data:/data" "$image" -c "mkdir -p '/$dst' && tar -x -C '/$dst' --strip-components=1" >/dev/null 2>&1; then
    echo "Kept $src from the running backend in $dst."
  fi
}

keep_backend_data() {
  command -v docker >/dev/null 2>&1 || return 0
  [ -f .env ] || return 0
  cids=$(docker compose ps -aq backend 2>/dev/null || true)
  for cid in $cids; do
    copy_out_of_backend "$cid" /app/packages/backend/static/uploads data/backend/static-uploads
    copy_out_of_backend "$cid" /app/packages/backend/uploads data/backend/uploads
    copy_out_of_backend "$cid" /data/agent-apps-objects data/backend/objects
  done
  mkdir -p data/backend/static-uploads data/backend/uploads data/backend/objects 2>/dev/null || true
}

ensure_agent_token
sh ./docker/naming.sh ensure
sh ./docker/db-ports.sh
keep_backend_data
