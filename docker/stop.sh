#!/bin/sh
# Stop Teros. Data (MongoDB, Qdrant, workspaces) stays in the Docker volumes
# and in ./data; `docker compose down -v` would delete the databases.
set -eu
cd "$(dirname "$0")/.."

name=$(sh ./docker/naming.sh name)
prefix=$(sh ./docker/naming.sh app-prefix)

apps=$(docker ps -aq --filter "label=ai.teros.install=$name" --filter "name=^${prefix}mca-")
if [ -n "$apps" ]; then
  echo "Stopping app containers..."
  docker rm -f $apps >/dev/null
fi

services=$(docker ps -aq --filter "label=ai.teros.install=$name" --filter 'label=ai.teros.local-service')
if [ -n "$services" ]; then
  echo "Stopping services Teros runs on this machine (their downloads are kept)..."
  docker rm -f $services >/dev/null
fi

. ./docker/devmode/compose-env.sh
devmode_compose_env
docker compose down

for net in $(docker network ls --format '{{.Name}}' --filter "label=ai.teros.install=$name" || true); do
  docker network rm "$net" >/dev/null 2>&1 || echo "Could not remove network $net: something else still uses it."
done
