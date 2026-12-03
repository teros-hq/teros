#!/bin/bash
# Teros updater: the one-shot container the backend starts through the Docker socket when a
# system admin presses "Update now" or an automatic update is due (spec UPD).
#
#   @spec UPD-REQ-17 — the update runs outside the backend, in a container that is not part of
#                      the install's Compose project and keeps running while the backend stops.
#   @spec UPD-REQ-19 — every step is written to <install>/data/update/status.json and the
#                      output to <install>/data/update/update.log.
#   @spec UPD-REQ-39 — the installer runs as a person would run it on the host, and this script,
#                      not the installer, writes the status file.
#
# The backend fixes everything it is given (UPD-NFR-2): HOME is the home folder on the host
# that holds .teros (mounted at the same absolute path), TEROS_VERSION the offered version of the
# last manifest it read, and the container shares the host's network. This script downloads the
# installer that get.teros.ai serves now and runs it with no terminal, which makes it update the
# install it finds with no questions, as `curl … | bash` on the host would. The installer needs
# nothing made for this: it checks the backend on `localhost`, which is the host's here.
set -u

TEROS_DIR="${HOME:?HOME must be the host home that holds .teros}/.teros"

# image_tag — the version the install runs, as its .env sets it (TEROS_IMAGE_TAG).
image_tag() {
  sed -n 's/^TEROS_IMAGE_TAG=//p' "$TEROS_DIR/.env" 2>/dev/null | tail -n 1 | sed 's/[[:space:]]#.*$//; s/["'\''[:space:]]//g'
}

# `teros-update check-local-work` changes nothing: it tells the backend whether Developer Mode
# has local work an update would overwrite (UPD-REQ-16, DEVM-REQ-20). The backend image has no
# git; this one does. Exit 0: no Developer Mode or no local work. Exit 3: local work, with what
# is in the way and what to do on stdout.
if [ "${1:-}" = check-local-work ]; then
  [ -f "$TEROS_DIR/data/devmode/enabled" ] || exit 0
  cd "$TEROS_DIR" || exit 1
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'
  sh ./docker/devmode/check-local-work.sh "$(image_tag)" && exit 0
  exit 3
fi

# Running as the person who installed (UPD-REQ-17), HOME is a folder Docker made as root to
# mount .teros in: nothing can be written there. The Docker CLI writes its configuration under
# ~/.docker (buildx, contexts), so it gets a folder of its own. The images are public.
export DOCKER_CONFIG="${DOCKER_CONFIG:-$(mktemp -d "${TMPDIR:-/tmp}/teros-docker.XXXXXX")}"

VERSION="${TEROS_VERSION:?TEROS_VERSION must name the target version}"
INSTALL_URL="${TEROS_INSTALL_URL:-https://get.teros.ai/install.sh}"
UPDATE_DIR="$TEROS_DIR/data/update"
STATUS="$UPDATE_DIR/status.json"
LOG="$UPDATE_DIR/update.log"
FROM=$(image_tag)

# status <step> [<message>] — writes the status file in one move, so the backend never reads
# half a file. JSON strings: quotes, backslashes and control characters are dropped.
status() {
  local msg
  msg=$(printf '%s' "${2:-}" | tr -d '"\\' | tr '\000-\037' ' ' | cut -c1-300)
  printf '{"schemaVersion":1,"step":"%s","version":"%s","from":"%s","at":"%s","message":"%s","log":"%s"}\n' \
    "$1" "$VERSION" "$FROM" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$msg" "$LOG" > "$STATUS.tmp" && mv "$STATUS.tmp" "$STATUS"
}

if [ ! -d "$TEROS_DIR/.git" ]; then
  echo "No Teros install at $TEROS_DIR." >&2
  exit 1
fi
if ! [[ "$VERSION" =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$ ]]; then
  echo "TEROS_VERSION must be x.y.z, got $VERSION." >&2
  exit 1
fi
mkdir -p "$UPDATE_DIR"
: > "$LOG"
status preparing "Downloading the installer"

INSTALLER=$(mktemp "${TMPDIR:-/tmp}/teros-install.XXXXXX")
trap 'rm -f "$INSTALLER"' EXIT
if ! curl -fsSL -m 120 "$INSTALL_URL" -o "$INSTALLER" >> "$LOG" 2>&1; then
  status failed "Could not download the installer from $INSTALL_URL."
  exit 1
fi

cd "$HOME" || exit 1
# Every line of the installer goes to the log. Its phase headers (" Download ───",
# " Start ───", printed bare with NO_COLOR) give the steps: Download gets the new images while the
# install keeps running, Start restarts it. An installer that prints them differently only
# leaves the step at `preparing` until it ends.
NO_COLOR=1 bash "$INSTALLER" < /dev/null 2>&1 | while IFS= read -r line || [ -n "$line" ]; do
  printf '%s\n' "$line" >> "$LOG"
  case "$line" in
    " Download ─"*) status downloading ;;
    " Start ─"*) status restarting ;;
  esac
done
rc=${PIPESTATUS[0]}
if [ "$rc" = 0 ]; then
  status done
else
  status failed "The installer stopped with exit code $rc."
fi
exit "$rc"
