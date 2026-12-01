#!/bin/sh
# Turn Developer Mode on for this install (DEVM-REQ-21, compose side).
#
# Run from anywhere; works in the install folder, which must be a git checkout
# of the Teros source (the installer clones it at the images' tag). Idempotent:
# run it again after an update to refresh the scripts. Does not start anything:
# run docker/start.sh afterwards.
#   - copies the Developer Mode scripts to data/devmode/bin, out of the source
#     copy, so a change to the copy cannot break the way back;
#   - creates data/devmode/state, the shared state folder;
#   - writes TEROS_DEVMODE_UID / TEROS_DEVMODE_GID (this user) to .env;
#   - keeps the app symlinks the backend writes at start out of git status;
#   - puts a detached checkout on the working branch `developer-mode`;
#   - marks the install with data/devmode/enabled (docker/devmode/compose-env.sh).
set -eu
cd "$(dirname "$0")/../.."
[ -d .git ] || { echo "Developer Mode needs the install folder to be a git checkout of Teros." >&2; exit 1; }

mkdir -p data/devmode/bin data/devmode/state data/devmode/remote
for f in start.sh keeper.sh web.sh web-user.sh wait-deps.sh deps-hash.sh remote.sh remote-user.sh remote-binary.sh; do
  cp "docker/devmode/$f" "data/devmode/bin/$f.tmp"
  mv "data/devmode/bin/$f.tmp" "data/devmode/bin/$f"
done

set_env() {
  touch .env
  awk -v k="$1" -v v="$2" '
    index($0, k "=") == 1 { print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }
  ' .env > .env.devmode.tmp
  cat .env.devmode.tmp > .env
  rm -f .env.devmode.tmp
}
set_env TEROS_DEVMODE_UID "$(id -u)"
set_env TEROS_DEVMODE_GID "$(id -g)"

# The backend's `yarn sync` writes one symlink per app here at every start; the
# public tree neither has them nor ignores them, so without this they would count
# as local work (updates would stop) and end up in every failed branch. Local to
# this checkout: a tracked file is not affected.
grep -qxF '/packages/backend/static/mcas/' .git/info/exclude 2>/dev/null \
  || printf '%s\n' '/packages/backend/static/mcas/' >> .git/info/exclude

if [ -z "$(git branch --show-current)" ] && ! git show-ref -q --verify refs/heads/developer-mode; then
  git switch -q -c developer-mode
  echo "Source copy on branch developer-mode at $(git rev-parse --short HEAD)."
fi

touch data/devmode/enabled
echo "Developer Mode is on. Start Teros with docker/start.sh."
