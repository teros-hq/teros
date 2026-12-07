#!/usr/bin/env bash
set -euo pipefail

[ $# -ge 1 ] || { echo "usage: $0 <compose service>..." >&2; exit 2; }

args=()
for service in "$@"; do
  args+=(--set "$service.tags=teros-test-$service")
done

delay="${CI_IMAGES_RETRY_DELAY:-10}"
attempts=3
markers=(
  'failed to receive status'
  'rpc error: code = Unavailable'
  'connection reset by peer'
  'unexpected EOF'
  'error reading from server'
  'failed to dial'
  'no active session'
)

log=$(mktemp)
trap 'rm -f "$log"' EXIT

for ((attempt = 1; attempt <= attempts; attempt++)); do
  code=0
  docker buildx bake -f docker/compose/test.yml -f docker/compose/e2e.yml --set "*.context=." "$@" "${args[@]}" --load 2>&1 | tee "$log" || code=$?
  if [ "$code" -eq 0 ]; then exit 0; fi

  matched=""
  for marker in "${markers[@]}"; do
    if grep -qF -- "$marker" "$log"; then
      matched="$marker"
      break
    fi
  done

  [ -n "$matched" ] || exit "$code"
  [ "$attempt" -lt "$attempts" ] || exit "$code"

  echo "::warning::ci-images: attempt $attempt/$attempts failed with a builder error ($matched); restarting the builder and retrying" >&2
  docker buildx inspect --bootstrap >/dev/null 2>&1 || true
  sleep "$delay"
done
