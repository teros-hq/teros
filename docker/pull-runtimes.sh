#!/bin/sh
# Get the MCA runtime images the container-agent starts apps from.
#
# MCA manifests name their runtime as teros/mca-runtime[-bash|-playwright]:latest,
# and the container-agent runs them straight from the Docker daemon, so
# `docker compose pull` does not fetch them. This pulls the release builds
# from GHCR (same TEROS_IMAGE_TAG as the compose images) and tags them with
# those local names. If the pull fails (no network, unpublished tag), it
# builds them from this checkout with scripts/build-mca-runtimes.sh (slow).
set -eu
cd "$(dirname "$0")/.."

mode=${1:-all}
case "$mode" in
  all|--pull|--switch) ;;
  *) echo "usage: sh docker/pull-runtimes.sh [--pull|--switch]" >&2; exit 2 ;;
esac
old_update=0
if [ "$mode" = all ]; then
  if [ "${TEROS_DB_PORTS_DONE:-}" = 1 ] || ps -o args= -p "$PPID" 2>/dev/null | grep -q 'update\.sh'; then
    mode=--pull
    old_update=1
  fi
fi

./docker/prepare.sh

if [ -z "${TEROS_IMAGE_TAG:-}" ] && [ -f .env ]; then
  TEROS_IMAGE_TAG=$(sed -n 's/^TEROS_IMAGE_TAG=//p' .env | tail -n 1)
fi
TAG="${TEROS_IMAGE_TAG:-latest}"
REGISTRY="${TEROS_IMAGE_REGISTRY:-ghcr.io/teros-hq}"
PULLED=.teros-runtimes

pin_tag() {
  [ -f .env ] || return 0
  awk -v t="$1" '
    /^TEROS_IMAGE_TAG=/ { print "TEROS_IMAGE_TAG=" t; done = 1; next }
    { print }
    END { if (!done) print "TEROS_IMAGE_TAG=" t }
  ' .env > .env.update.tmp
  cat .env.update.tmp > .env
  rm -f .env.update.tmp
}

move_folder() {
  mf_branch=$(git branch --show-current)
  git checkout --quiet --force "$1"
  [ -n "$mf_branch" ] && git switch --quiet -C "$mf_branch"
  pin_tag "${1#v}"
  if [ -f data/devmode/enabled ]; then
    sh ./docker/devmode/enable.sh >/dev/null
  fi
}

asked=${TEROS_VERSION:+v${TEROS_VERSION#v}}
if [ "$old_update" = 1 ] && [ "$asked" != "v$TAG" ] && [ -d .git ]; then
  case "$TAG" in
    *-*)
      . ./docker/ports.sh
      prev=$(previous_commit)
      [ -n "$prev" ] && prev=$(git tag --points-at "$prev" -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)
      if [ -n "$asked" ] && git rev-parse -q --verify "refs/tags/$asked" >/dev/null; then
        target=$asked
      else
        target=$(git tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)
      fi
      rm -f "$PULLED" "$PULLED.tmp"
      if [ -n "$target" ] && { [ -z "$prev" ] || ver_newer "$target" "$prev"; }; then
        printf '%s\n' "${target#v}" > .teros-update-pending
        move_folder "$target"
        echo "The update script of the version before took $TAG, a release candidate. Release candidates are installed only when named, so this update goes to ${target#v} instead."
        TAG=${target#v}
      elif [ -n "$prev" ]; then
        move_folder "$prev"
        rm -f .teros-update-pending
        echo "The update script of the version before took $TAG, a release candidate. Release candidates are installed only when named, so nothing was updated."
        echo "This folder is back on ${prev#v} (TEROS_IMAGE_TAG in .env too), and the Teros that runs now keeps running."
        echo "To try $TAG:  TEROS_VERSION=$TAG ./docker/update.sh      To update to the latest release:  curl -fsSL https://get.teros.ai | sh"
        exit 1
      fi ;;
  esac
fi

TEROS_INSTALL=$(sh ./docker/naming.sh name)
TEROS_RUNTIME_REPO=$TEROS_INSTALL
export TEROS_INSTALL TEROS_RUNTIME_REPO

RUNTIMES="mca-runtime mca-runtime-bash mca-runtime-playwright"

image_id() {
  docker image inspect --format '{{.Id}}' "$1" 2>/dev/null || true
}

build_instead() {
  rm -f "$PULLED"
  echo "$1; building the runtimes locally instead (slow)."
  exec ./scripts/build-mca-runtimes.sh
}

pull_done() {
  [ "$old_update" = 1 ] || exit 0
  printf '%s\n' "$TAG" > .teros-update-pending
  echo "Teros $TAG is downloaded and the Teros that runs now keeps running."
  echo "This update was started by the update script of the version before, which cannot finish it safely."
  echo "Run the update once more to finish it:  cd $(pwd) && ./docker/update.sh"
  exit 1
}

incomplete() {
  rm -f "$PULLED" "$PULLED.tmp"
  if [ "$mode" = --pull ]; then
    echo "$1; the runtimes are built when Teros switches to them."
    pull_done
  fi
  build_instead "$1"
}

downloaded() {
  [ -f "$PULLED" ] || return 1
  for name in $RUNTIMES; do
    src="$REGISTRY/teros-$name:$TAG"
    want=$(awk -v n="$name" -v s="$src" '$1 == n && $2 == s { print $3 }' "$PULLED")
    [ -n "$want" ] && [ "$(image_id "$src")" = "$want" ] || return 1
  done
}

if [ "$mode" != --switch ]; then
  rm -f "$PULLED" "$PULLED.tmp"
  for name in $RUNTIMES; do
    echo "Pulling $name ($TAG)..."
    src="$REGISTRY/teros-$name:$TAG"
    had=0
    docker image inspect "$src" >/dev/null 2>&1 && had=1
    docker pull --quiet "$src" >/dev/null || incomplete "Could not pull $src"
    [ "$had" = 1 ] || sh ./docker/naming.sh record "$src"
    id=$(image_id "$src")
    [ -n "$id" ] || incomplete "Could not read the image ID of $src after its download"
    printf '%s %s %s\n' "$name" "$src" "$id" >> "$PULLED.tmp"
  done
  mv "$PULLED.tmp" "$PULLED"
fi

if [ "$mode" = --pull ]; then
  echo "MCA runtimes $TAG downloaded; the running Teros keeps its own until the new one is up."
  pull_done
fi

downloaded || build_instead "The runtimes of $TAG were not all downloaded by this update"
for name in $RUNTIMES; do
  id=$(awk -v n="$name" '$1 == n { print $3 }' "$PULLED")
  pin="teros-runtime-switch/$TEROS_INSTALL-$name:$$"
  docker tag "$id" "$pin"
  if ! sh ./docker/naming.sh runtime "$pin" "$name"; then
    docker image rm "$pin" >/dev/null 2>&1 || true
    exit 1
  fi
  docker image rm "$pin" >/dev/null 2>&1 || true
done
rm -f "$PULLED"

echo "MCA runtimes ready."
