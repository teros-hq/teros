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

env_value() {
  sed -n "s/^$1=//p" "$TEROS_DIR/.env" 2>/dev/null | tail -n 1 | sed 's/[[:space:]]#.*$//; s/["'\''[:space:]]//g'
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

BACKUPS="$TEROS_DIR/data/backups/mongo"
KEEP="${TEROS_UPDATE_BACKUPS_KEEP:-3}"
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || KEEP=3
STATION_DB=$(env_value AGENT_APPS_STATION_DATABASE)
STATION_DB=${STATION_DB:-agentapps}

WHY="Could not save a copy of the databases, so nothing was updated. See the log."
DUMP='p=$(printf %s "${MONGO_INITDB_ROOT_PASSWORD:-}" | sed "s/'"'"'/'"'"''"'"'/g")
exec mongodump --quiet --gzip --archive --db "$1" ${MONGO_INITDB_ROOT_USERNAME:+--username "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin --config /dev/fd/3} 3<<EOF
password: '"'"'$p'"'"'
EOF'

old_copies() {
  ls -1d "$BACKUPS"/*/ 2>/dev/null | grep -v '\.partial/$' | sort -r
}

free_kb() {
  df -Pk "$BACKUPS" 2>/dev/null | awk 'NR == 2 { print $4 }'
}

enough_space() {
  local last need free
  last=$(old_copies | head -n 1)
  need=65536
  if [ -n "$last" ]; then
    need=$(du -sk "$last" 2>/dev/null | awk '{ print int($1 * 1.2) + 1024 }')
    [ "${need:-0}" -ge 65536 ] || need=65536
  fi
  free=$(free_kb)
  [ -n "$free" ] || return 0
  [ "$free" -ge "$need" ] && return 0
  old_copies | tail -n "+$KEEP" | while IFS= read -r old; do
    rm -rf "$old" && echo "Removed the older copy $old to make room" >> "$LOG"
  done
  free=$(free_kb)
  [ "$free" -ge "$need" ] && return 0
  WHY="Not enough disk space for a copy of the databases: $((free / 1024)) MB free in $BACKUPS, about $((need / 1024)) MB needed. Nothing was updated."
  echo "$WHY" >> "$LOG"
  return 1
}

backup_databases() {
  local mongo dest db
  [[ "$STATION_DB" =~ ^[A-Za-z0-9_-]{1,63}$ ]] || { echo "AGENT_APPS_STATION_DATABASE is not a database name: $STATION_DB" >> "$LOG"; return 1; }
  mkdir -p "$BACKUPS" && chmod 700 "$BACKUPS" || return 1
  rm -rf "$BACKUPS"/*.partial
  mongo=$(docker ps -q \
    --filter "label=com.docker.compose.project.working_dir=$TEROS_DIR" \
    --filter "label=com.docker.compose.service=mongodb" 2>> "$LOG" | head -n 1)
  [ -n "$mongo" ] || { echo "No running mongodb container for $TEROS_DIR." >> "$LOG"; return 1; }
  enough_space || return 1
  dest="$BACKUPS/$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM-${FROM:-unknown}"
  mkdir -p "$dest.partial" && chmod 700 "$dest.partial" || return 1
  for db in teros "$STATION_DB"; do
    docker exec "$mongo" sh -c "$DUMP" sh "$db" > "$dest.partial/$db.archive.gz" 2>> "$LOG" || {
      grep -qi "no space left" "$LOG" && WHY="Not enough disk space for a copy of the databases in $BACKUPS. Nothing was updated."
      return 1
    }
    [ -s "$dest.partial/$db.archive.gz" ] || { echo "Empty dump of $db." >> "$LOG"; return 1; }
  done
  chmod 600 "$dest.partial"/*.archive.gz
  mv "$dest.partial" "$dest" || return 1
  echo "Databases saved in $dest" >> "$LOG"
  TEROS_UPDATE_BACKUP=$dest
  export TEROS_UPDATE_BACKUP
  old_copies | tail -n "+$((KEEP + 1))" | while IFS= read -r old; do
    rm -rf "$old" && echo "Removed the older copy $old" >> "$LOG"
  done
}

status preparing "Saving a copy of the databases"
if ! backup_databases; then
  rm -rf "$BACKUPS"/*.partial
  status failed "$WHY"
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
