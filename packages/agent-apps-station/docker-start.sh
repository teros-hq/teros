#!/bin/sh
# Start the Teros Station in a container (spec AASTN).
#
# The Station listens on an internal address only (loopback or a private
# network). Inside a container loopback is not reachable from the backend,
# so, unless AGENT_APPS_STATION_HOST names one, it listens on the container's
# own address on the compose network: private, reachable by the backend as
# `station`, and through the published port from the host.
#
# Usage: docker-start.sh <command...>   (default: tsx src/main.ts)
set -e

if [ -z "$AGENT_APPS_STATION_HOST" ]; then
  AGENT_APPS_STATION_HOST=$(hostname -i | tr ' ' '\n' | grep -v '^127\.' | grep -v ':' | head -n1)
  if [ -z "$AGENT_APPS_STATION_HOST" ]; then
    echo "[TerosStation] cannot find the container's address; set AGENT_APPS_STATION_HOST" >&2
    exit 1
  fi
  export AGENT_APPS_STATION_HOST
fi

if [ "$#" -eq 0 ]; then
  set -- tsx src/main.ts
fi
exec "$@"
