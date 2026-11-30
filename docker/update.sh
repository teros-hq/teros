#!/bin/sh
# Update Teros: fetch the latest compose file and release images, restart.
#
# Images come from ghcr.io (see docker-compose.yml); nothing is built here. Pin
# a version with TEROS_IMAGE_TAG in .env. To run from a modified working tree
# instead, use `docker compose up -d --build`.
set -eu
cd "$(dirname "$0")/.."
. ./docker/ports.sh

pin_image_tag() {
  TEROS_IMAGE_TAG=$1
  export TEROS_IMAGE_TAG
  [ -f .env ] || return 0
  awk -v t="$1" '
    /^TEROS_IMAGE_TAG=/ { print "TEROS_IMAGE_TAG=" t; done = 1; next }
    { print }
    END { if (!done) print "TEROS_IMAGE_TAG=" t }
  ' .env > .env.update.tmp
  cat .env.update.tmp > .env
  rm -f .env.update.tmp
  echo "Images pinned to $1 (TEROS_IMAGE_TAG in .env)."
}

sh ./docker/naming.sh ensure

if [ -d .git ]; then
  echo "Updating the repository..."
  if git symbolic-ref -q HEAD >/dev/null; then
    git pull --ff-only --quiet
  else
    git fetch --quiet --depth=1 --force --tags origin
    latest=$(git tag -l 'v*' --sort=-v:refname | head -n 1)
    if [ -z "$latest" ]; then
      echo "No release tag found on origin; re-run the installer to update."
      exit 1
    fi
    git checkout --quiet --force "$latest"
    pin_image_tag "${latest#v}"
  fi
fi

echo "Pulling release images..."
missing=""
for ref in $(docker compose config --images 2>/dev/null | grep '^ghcr\.io/teros-hq/' || true); do
  docker image inspect "$ref" >/dev/null 2>&1 || missing="$missing $ref"
done
docker compose pull
for ref in $missing; do
  docker image inspect "$ref" >/dev/null 2>&1 && sh ./docker/naming.sh record "$ref"
done
sh ./docker/db-ports.sh
TEROS_DB_PORTS_DONE=1
export TEROS_DB_PORTS_DONE
./docker/pull-runtimes.sh

echo "Restarting with the new images..."
./docker/start.sh --remove-orphans

echo "Removing superseded images of this Teros..."
tag=${TEROS_IMAGE_TAG:-$(sed -n 's/^TEROS_IMAGE_TAG=//p' .env 2>/dev/null | tail -n 1)}
sh ./docker/naming.sh drop-unused \
  "${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}/teros-mca-runtime:${tag:-latest}" \
  "${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}/teros-mca-runtime-bash:${tag:-latest}" \
  "${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}/teros-mca-runtime-playwright:${tag:-latest}"

echo "Teros updated${TEROS_IMAGE_TAG:+ to $TEROS_IMAGE_TAG}. Frontend: $(app_url)"
