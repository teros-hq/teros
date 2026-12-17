#!/bin/sh
# Update Teros: fetch the latest compose file and release images, restart.
#
# Images come from ghcr.io (see docker-compose.yml); nothing is built here. Pin
# a version with TEROS_IMAGE_TAG in .env. To run from a modified working tree
# instead, use `docker compose up -d --build`.
set -eu
cd "$(dirname "$0")/.."
. ./docker/ports.sh
. ./docker/devmode/compose-env.sh
ensure_override_stub

# Developer Mode (DEVM-REQ-20): stop before changing anything when the source
# copy has local work; the update would overwrite it.
devmode=0
if [ -f data/devmode/enabled ]; then
  devmode=1
  sh ./docker/devmode/check-local-work.sh "$(ports_env_value TEROS_IMAGE_TAG)" || exit 1
fi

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

roles_granted=0
grant_mongo_roles() {
  [ "$roles_granted" = 0 ] || return 0
  docker compose exec -T mongodb sh -c '[ -n "${MONGO_INITDB_ROOT_USERNAME:-}" ]' </dev/null >/dev/null 2>&1 || return 0
  roles_granted=1
  bash ./scripts/security/mongo-create-users.sh && return 0
  echo "Could not give the Mongo users the roles this Teros needs."
  echo "Run:  cd $(pwd) && bash scripts/security/mongo-create-users.sh   then ./docker/update.sh again."
  exit 1
}

sh ./docker/naming.sh ensure

if [ -d .git ]; then
  echo "Updating the repository..."
  if [ "$devmode" = 0 ] && git symbolic-ref -q HEAD >/dev/null; then
    pulled_from=$(git rev-parse -q --verify 'HEAD^{commit}' || true)
    git pull --ff-only --quiet
    if [ "$(git rev-parse -q --verify 'HEAD^{commit}' || true)" != "$pulled_from" ]; then
      pulled_to=$(folder_version)
      printf '%s\n' "${pulled_to:-latest}" > .teros-update-pending
    fi
  else
    git fetch --quiet --depth=1 --force --tags origin
    if [ -n "${TEROS_VERSION:-}" ]; then
      latest="v${TEROS_VERSION#v}"
      if ! is_version "$latest" || ! git rev-parse -q --verify "refs/tags/$latest" >/dev/null; then
        echo "TEROS_VERSION=$TEROS_VERSION is not a version on origin; nothing was changed."
        exit 1
      fi
    else
      latest=$(git tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)
      if [ -z "$latest" ]; then
        echo "No release tag found on origin; re-run the installer to update."
        exit 1
      fi
      pending=$(cat .teros-update-pending 2>/dev/null || true)
      pinned=$(ports_env_value TEROS_IMAGE_TAG)
      if [ -n "$pending" ] && is_version "$pending" && git rev-parse -q --verify "refs/tags/v${pending#v}" >/dev/null; then
        latest="v${pending#v}"
        echo "Finishing the update to ${latest#v}."
      else
        running=$(running_version)
        [ -n "$running" ] || running=$(settled_version)
        [ -n "$running" ] || running=$pinned
        if is_version "$running" && ver_newer "$running" "$latest"; then
          echo "This Teros runs ${running#v}, newer than the latest release ${latest#v}, so nothing was changed."
          echo "To move to another pre-release:  TEROS_VERSION=<version> ./docker/update.sh"
          exit 0
        fi
        case "$pinned" in
          *-*)
            if is_version "$pinned" && ver_newer "$pinned" "$latest"; then
              branch=$(git branch --show-current)
              git checkout --quiet --force "$latest"
              [ -n "$branch" ] && git switch --quiet -C "$branch"
              pin_image_tag "${latest#v}"
              [ "$devmode" = 1 ] && sh ./docker/devmode/enable.sh >/dev/null
              rm -f .teros-runtimes .teros-update-pending
              echo "This folder had been moved to ${pinned#v}, a release candidate nobody asked for (the update.sh of 1.6 and older takes them too)."
              echo "Teros ${running#v} keeps running and the folder is back on ${latest#v}, the latest release."
              echo "To try a release candidate:  TEROS_VERSION=${pinned#v} ./docker/update.sh"
              exit 0
            fi ;;
        esac
      fi
    fi
    printf '%s\n' "${latest#v}" > .teros-update-pending
    branch=$(git branch --show-current)
    git checkout --quiet --force "$latest"
    pin_image_tag "${latest#v}"
    if [ "$devmode" = 1 ]; then
      # The source copy moves with the images: same branch, at the new tag. The
      # last version that started belongs to the old images, so it is dropped
      # (the way back then goes to the new tag) and the scripts are refreshed.
      [ -n "$branch" ] && git switch --quiet -C "$branch"
      rm -f data/devmode/state/last-good
      sh ./docker/devmode/enable.sh >/dev/null
    fi
  fi
fi

ensure_override_stub
echo "Pulling release images..."
devmode_compose_env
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
./docker/pull-runtimes.sh --pull

grant_mongo_roles
echo "Restarting with the new images..."
TEROS_UPDATE_FINISHING=1 ./docker/start.sh --remove-orphans
grant_mongo_roles

backend_wait=${TEROS_BACKEND_WAIT:-240}
[ "$devmode" = 1 ] && backend_wait=${TEROS_BACKEND_WAIT:-1200}
waited=0
until curl -sf "http://localhost:$(backend_port)/health" >/dev/null 2>&1; do
  if [ "$waited" -ge "$backend_wait" ]; then
    echo "The new backend did not answer within ${backend_wait}s, so the app runtimes were not switched."
    echo "See: docker compose logs backend   then run ./docker/update.sh again."
    exit 1
  fi
  sleep 2
  waited=$((waited + 2))
done
./docker/pull-runtimes.sh --switch
record_version
rm -f .teros-update-pending

echo "Removing superseded images of this Teros..."
tag=${TEROS_IMAGE_TAG:-$(sed -n 's/^TEROS_IMAGE_TAG=//p' .env 2>/dev/null | tail -n 1)}
sh ./docker/naming.sh drop-unused \
  "${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}/teros-mca-runtime:${tag:-latest}" \
  "${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}/teros-mca-runtime-bash:${tag:-latest}" \
  "${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}/teros-mca-runtime-playwright:${tag:-latest}"

echo "Teros updated${TEROS_IMAGE_TAG:+ to $TEROS_IMAGE_TAG}. Frontend: $(app_url)"
