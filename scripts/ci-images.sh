#!/usr/bin/env bash
set -euo pipefail

[ $# -ge 1 ] || { echo "usage: $0 <compose service>..." >&2; exit 2; }

args=()
for service in "$@"; do
  args+=(--set "$service.tags=teros-test-$service")
done
docker buildx bake -f docker-compose.test.yml -f docker-compose.e2e.yml "$@" "${args[@]}" --load
