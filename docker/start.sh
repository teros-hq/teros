#!/bin/sh
# Start Teros (pulls the release images on first run, builds nothing).
#
set -eu
cd "$(dirname "$0")/.."
. ./docker/ports.sh

if [ -f .teros-update-pending ] && [ -z "${TEROS_UPDATE_FINISHING:-}" ]; then
  echo "The update to Teros $(cat .teros-update-pending) is not finished, so Teros was not started."
  echo "Finish it with:  cd $(pwd) && ./docker/update.sh"
  exit 1
fi
if [ -z "${TEROS_UPDATE_FINISHING:-}" ]; then
  start_target=$(folder_version)
  start_running=$(running_version)
  if [ -n "$start_running" ]; then
    if is_version "$start_target" && is_version "$start_running" && ver_newer 1.7.0-0 "$start_running" && ! ver_newer 1.7.0-0 "$start_target"; then
      echo "Teros $start_running is installed and this folder holds $start_target, so Teros was not started: an update from before 1.7.0 is finished by update.sh."
      echo "Finish it with:  cd $(pwd) && ./docker/update.sh"
      exit 1
    fi
  else
    start_settled=$(settled_version)
    start_crosses=0
    case "$start_target" in *-*) start_crosses=1 ;; esac
    is_version "$start_settled" && ver_newer 1.7.0-0 "$start_settled" && start_crosses=1
    if [ "$start_crosses" = 1 ] && is_version "$start_target" && is_version "$start_settled" && [ "${start_settled#v}" != "$start_target" ] && ! ver_newer 1.7.0-0 "$start_target" && folder_moved_from "$start_settled"; then
      echo "Teros $start_settled is installed and this folder holds $start_target, so Teros was not started: the update that moved this folder did not finish."
      echo "Finish it with:  cd $(pwd) && ./docker/update.sh"
      exit 1
    fi
  fi
fi

MOVED_NOTE=""
PORTS_MOVED=0
B_WHAT=""
A_WHAT=""

reset_services() {
  [ -f docker-compose.override.yml ] || return 0
  awk '
    /^services:[[:space:]]*$/ { insvc = 1; next }
    /^[^[:space:]#]/ { insvc = 0 }
    insvc && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc); next }
    insvc && svc != "" && /^[[:space:]]+ports:[[:space:]]*!(reset|override)[[:space:]]*\[\][[:space:]]*$/ { print svc }
  ' docker-compose.override.yml
}

published_ports() {
  hidden=" $(reset_services | tr '\n' ' ') "
  awk -v hidden="$hidden" -v bp="$(backend_port)" -v ap="$(app_port)" -v sp="$(station_port)" \
    -v mp="$(ports_env_value TEROS_MONGODB_PORT)" -v qp="$(ports_env_value TEROS_QDRANT_PORT)" '
    /^services:[[:space:]]*$/ { insvc = 1; next }
    /^[^[:space:]#]/ { insvc = 0 }
    insvc && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc); inports = 0; next }
    /^[[:space:]]*ports:[[:space:]]*$/ { inports = 1; next }
    inports && /^[[:space:]]*-[[:space:]]/ {
      line = $0
      gsub(/\$\{TEROS_BACKEND_PORT:-[0-9]+\}/, bp, line)
      gsub(/\$\{TEROS_APP_PORT:-[0-9]+\}/, ap, line)
      gsub(/\$\{TEROS_STATION_PORT:-[0-9]+\}/, sp, line)
      if (mp != "") gsub(/\$\{TEROS_MONGODB_PORT:-[0-9]+\}/, mp, line)
      if (qp != "") gsub(/\$\{TEROS_QDRANT_PORT:-[0-9]+\}/, qp, line)
      gsub(/\$\{[A-Z_]+:-/, "", line)
      gsub(/\}/, "", line)
      gsub(/["'\''[:space:]-]/, "", line)
      n = split(line, parts, ":")
      if (n >= 2 && parts[n - 1] ~ /^[0-9]+$/ && index(hidden, " " svc " ") == 0) print parts[n - 1]
      next
    }
    inports && /^[[:space:]]*#/ { next }
    { inports = 0 }
  ' docker-compose.yml | sort -u
}

own_ports() {
  command -v docker >/dev/null 2>&1 || return 0
  if docker compose ps --format '{{.Ports}}' 2>/dev/null; then
    return 0
  fi
  for id in $(docker compose ps -q 2>/dev/null || true); do
    docker ps --filter "id=$id" --format '{{.Ports}}' 2>/dev/null || true
  done
}

port_holder() {
  port=$1
  if command -v docker >/dev/null 2>&1; then
    name=$(docker ps --filter "publish=$port" --format '{{.Names}}' 2>/dev/null | head -n 1 || true)
    if [ -n "$name" ]; then
      echo "container $name|stop it with: docker stop $name"
      return 0
    fi
  fi
  if command -v ss >/dev/null 2>&1; then
    lines=$(ss -ltnp 2>/dev/null | awk -v p=":$port" 'NR > 1 && substr($4, length($4) - length(p) + 1) == p' || true)
    [ -n "$lines" ] || return 1
    proc=$(printf '%s\n' "$lines" | sed -n 's/.*users:(("\([^"]*\)",pid=\([0-9]*\).*/\1 \2/p' | head -n 1)
    if [ -n "$proc" ]; then
      set -- $proc
      echo "$1 (pid $2)|stop it, or run: kill $2"
    else
      echo "|find it with: sudo ss -ltnp 'sport = :$port'"
    fi
    return 0
  fi
  if command -v lsof >/dev/null 2>&1; then
    lines=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | awk 'NR > 1 && /LISTEN/' || true)
    [ -n "$lines" ] || return 1
    proc=$(printf '%s\n' "$lines" | awk 'NR == 1 { print $1, $2 }')
    set -- $proc
    echo "$1 (pid $2)|stop it, or run: kill $2"
    return 0
  fi
  return 1
}

taken_line() {
  if ports_from_shell "$1"; then
    echo "Port $2 ($1, set in your shell) is in use by $3."
  else
    echo "Port $2 ($1) is in use by $3."
  fi
}

ask_ports() {
  ANSWER=""
  case "${TEROS_PORT_CONFLICT:-}" in
    next | stop) ANSWER=$TEROS_PORT_CONFLICT; return 0 ;;
    "") ;;
    *) echo "TEROS_PORT_CONFLICT=$TEROS_PORT_CONFLICT is not an answer: use next (the next free ports) or stop."; ANSWER=stop; return 0 ;;
  esac
  if [ -t 0 ] && { : < /dev/tty; } 2>/dev/null; then
    while [ -z "$ANSWER" ]; do
      printf '%s' "$2"
      read -r line < /dev/tty || line=n
      case "$(printf '%s' "$line" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')" in
        y | yes | s | si | "sí") ANSWER=next ;;
        n | no | "") ANSWER=stop ;;
        *) echo "Please answer y or n." ;;
      esac
    done
  else
    ANSWER=none
  fi
}

resolve_ports() {
  bp=$1
  ap=$2
  nb=$bp
  na=$ap
  if [ -n "$B_WHAT" ] && [ -n "$A_WHAT" ]; then
    from=$bp
    [ "$ap" -gt "$from" ] && from=$ap
    pair=$(next_free_pair "$from") || { echo "Ports $bp and $ap are in use, and no two free ports were found above them."; exit 1; }
    nb=${pair% *}
    na=${pair#* }
    words="$nb and $na"
    proposal="Next free ports: $nb for the backend, $na for the web app."
    question="Use $nb (backend) and $na (web app) instead? [y/N] "
  elif [ -n "$B_WHAT" ]; then
    nb=$(next_free_port "$bp" "$ap") || { echo "Port $bp is in use, and no free port was found above it."; exit 1; }
    words=$nb
    proposal="Next free port: $nb for the backend (the web app stays on $ap)."
    question="Use $nb (backend) instead? [y/N] "
  else
    na=$(next_free_port "$ap" "$bp") || { echo "Port $ap is in use, and no free port was found above it."; exit 1; }
    words=$na
    proposal="Next free port: $na for the web app (the backend stays on $bp)."
    question="Use $na (web app) instead? [y/N] "
  fi
  [ -n "$B_WHAT" ] && taken_line TEROS_BACKEND_PORT "$bp" "$B_WHAT"
  [ -n "$A_WHAT" ] && taken_line TEROS_APP_PORT "$ap" "$A_WHAT"
  [ -n "${TEROS_PORT_CONFLICT:-}" ] || ! [ -t 0 ] && echo "$proposal"
  ask_ports "$words" "$question"
  if [ "$ANSWER" != next ]; then
    [ "$ANSWER" = none ] && echo "There is no terminal to ask, so Teros was not started."
    [ "$ANSWER" = stop ] && echo "Teros was not started, as you chose."
    echo "Free the port, then run ./docker/start.sh again."
    echo "To use $words instead without being asked: TEROS_PORT_CONFLICT=next ./docker/start.sh"
    exit 1
  fi
  if [ "$nb" != "$bp" ]; then
    move_port_in_env TEROS_BACKEND_PORT "$bp" "$nb"
    TEROS_BACKEND_PORT=$nb
    export TEROS_BACKEND_PORT
  fi
  if [ "$na" != "$ap" ]; then
    move_port_in_env TEROS_APP_PORT "$ap" "$na"
    TEROS_APP_PORT=$na
    export TEROS_APP_PORT
    MOVED_NOTE="was http://localhost:$ap; port $ap is now used by $A_WHAT"
  fi
  PORTS_MOVED=1
  echo "Teros uses $words and saves it in .env."
}

publish_db_ports_off() {
  ports_from_shell TEROS_PUBLISH_DB_PORTS && return 1
  case "$(ports_env_value TEROS_PUBLISH_DB_PORTS)" in
    1 | true | yes | on) ;;
    *) return 1 ;;
  esac
  move_port_in_env TEROS_PUBLISH_DB_PORTS 1 0
  TEROS_DB_PORTS_DONE= sh ./docker/db-ports.sh >/dev/null
  echo "Port $1 is in use${2:+ by $2}, so MongoDB and Qdrant stay inside Docker: TEROS_PUBLISH_DB_PORTS is now 0 in .env (set it back to 1 once $1 is free)."
}

move_station_port() {
  grep -q 'TEROS_STATION_PORT' docker-compose.yml 2>/dev/null || return 0
  command -v ss >/dev/null 2>&1 || command -v lsof >/dev/null 2>&1 || return 0
  sp=$(station_port)
  own_ports | grep -q ":$sp->" && return 0
  port_in_use "$sp" || return 0
  ns=$(next_free_port "$sp" "$(backend_port)" "$(app_port)") || { echo "Port $sp is in use, and no free port was found above it for the Teros Station."; exit 1; }
  move_port_in_env TEROS_STATION_PORT "$sp" "$ns"
  TEROS_STATION_PORT=$ns
  export TEROS_STATION_PORT
}

check_ports() {
  command -v ss >/dev/null 2>&1 || command -v lsof >/dev/null 2>&1 || return 0
  [ -f docker-compose.yml ] || return 0
  ours=$(own_ports)
  taken=0
  bp=$(backend_port)
  ap=$(app_port)
  db_retry=0
  for port in $(published_ports); do
    if printf '%s\n' "$ours" | grep -q ":$port->"; then
      continue
    fi
    if found=$(port_holder "$port"); then
      what=${found%%|*}
      fix=${found#*|}
      if [ "$port" = "$bp" ]; then
        B_WHAT=${what:-another program}
        continue
      fi
      if [ "$port" = "$ap" ]; then
        A_WHAT=${what:-another program}
        continue
      fi
      if [ "$db_retry" = 0 ] && publish_db_ports_off "$port" "$what"; then
        db_retry=1
        continue
      fi
      if [ -n "$what" ]; then
        echo "Port $port is already in use by $what; $fix, then run ./docker/start.sh again."
      else
        echo "Port $port is already in use; $fix, then run ./docker/start.sh again."
      fi
      taken=1
    fi
  done
  [ "$taken" -eq 0 ] || exit 1
  if [ -n "$B_WHAT$A_WHAT" ]; then
    resolve_ports "$bp" "$ap"
  fi
  if [ "$db_retry" = 1 ]; then
    for port in $(published_ports); do
      [ "$port" = "$(backend_port)" ] || [ "$port" = "$(app_port)" ] && continue
      printf '%s\n' "$ours" | grep -q ":$port->" && continue
      if found=$(port_holder "$port"); then
        what=${found%%|*}
        echo "Port $port is already in use${what:+ by $what}; ${found#*|}, then run ./docker/start.sh again."
        exit 1
      fi
    done
  fi
}

ensure_override_stub
sh ./docker/db-ports.sh
TEROS_DB_PORTS_DONE=1
export TEROS_DB_PORTS_DONE
move_station_port
check_ports
./docker/prepare.sh
. ./docker/devmode/compose-env.sh
devmode_compose_env
ensure_override_stub
docker compose up -d "$@"
[ -n "${TEROS_UPDATE_FINISHING:-}" ] || record_version
echo "Teros is starting. Frontend: $(app_url)"
if [ -n "$MOVED_NOTE" ]; then
  echo ""
  echo "  New address: $(app_url)  ($MOVED_NOTE)"
fi
if [ "$PORTS_MOVED" = 1 ]; then
  echo "  To use other ports: set TEROS_APP_PORT and TEROS_BACKEND_PORT in .env, then run ./docker/start.sh again."
fi
