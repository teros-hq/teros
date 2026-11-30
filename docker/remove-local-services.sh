#!/bin/sh
# Remove the optional services Teros started on this machine (for example
# Whisper for voice notes): their containers, their images and their
# downloads in data/volumes/services. Run it before deleting a Teros install;
# Setup > Remove does the same for one service while Teros runs.
set -eu
cd "$(dirname "$0")/.."

name=$(sh ./docker/naming.sh name)
ids=$(docker ps -aq --filter "label=ai.teros.install=$name" --filter 'label=ai.teros.local-service' 2>/dev/null || true)
images=""
for id in $ids; do
  images="$images $(docker inspect --format '{{.Config.Image}}' "$id" 2>/dev/null || true)"
  docker rm -f "$id" >/dev/null 2>&1 || true
done

dir=data/volumes/services
if [ -d "$dir" ] && ! rm -rf "$dir" 2>/dev/null; then
  helper=$(printf '%s\n' $images | head -n 1)
  [ -n "$helper" ] || helper=$(docker compose images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -v '<none>' | head -n 1 || true)
  if [ -n "$helper" ]; then
    docker run --rm --user 0 --entrypoint sh -v "$PWD/data/volumes:/teros-volumes" "$helper" -c 'rm -rf /teros-volumes/services' >/dev/null 2>&1 || true
  fi
fi

for image in $images; do
  docker image rm "$image" >/dev/null 2>&1 || true
done

if [ -d "$dir" ]; then
  echo "Could not delete $dir; remove it with: sudo rm -rf $PWD/$dir"
  exit 1
fi
echo "Removed $(printf '%s' "$ids" | wc -w | tr -d ' ') local service(s) and their downloads."
