#!/bin/sh
TEROS_DEFAULT_BACKEND_PORT=10001
TEROS_DEFAULT_APP_PORT=10002
TEROS_DEFAULT_MONGODB_PORT=10010
TEROS_DEFAULT_CONTAINER_AGENT_PORT=10011
TEROS_DEFAULT_QDRANT_PORT=10012
TEROS_DEFAULT_WHISPER_PORT=10013
TEROS_DEFAULT_STATION_PORT=10031
TEROS_PORT_MAP="10001 10002 10010 10011 10012 10013 10031"

ports_env_value() {
  eval "ports_val=\${$1:-}"
  if [ -n "$ports_val" ]; then
    printf '%s' "$ports_val"
    return 0
  fi
  [ -f .env ] || return 0
  ports_raw=$(sed -n "s/^$1=//p" .env | tail -n 1)
  ports_raw=$(printf '%s' "$ports_raw" | sed 's/^[[:space:]]*//')
  case "$ports_raw" in
    \"*) printf '%s' "$ports_raw" | sed 's/^"\([^"]*\)".*/\1/' ;;
    \'*) printf '%s' "$ports_raw" | sed "s/^'\([^']*\)'.*/\1/" ;;
    *) printf '%s' "$ports_raw" | sed 's/[[:space:]]#.*$//; s/[[:space:]]*$//' ;;
  esac
}

ports_from_shell() {
  eval "[ -n \"\${$1:-}\" ]"
}

backend_port() {
  ports_p=$(ports_env_value TEROS_BACKEND_PORT)
  printf '%s' "${ports_p:-$TEROS_DEFAULT_BACKEND_PORT}"
}

app_port() {
  ports_p=$(ports_env_value TEROS_APP_PORT)
  printf '%s' "${ports_p:-$TEROS_DEFAULT_APP_PORT}"
}

station_port() {
  ports_p=$(ports_env_value TEROS_STATION_PORT)
  printf '%s' "${ports_p:-$TEROS_DEFAULT_STATION_PORT}"
}

app_url() {
  ports_u=$(ports_env_value APP_URL)
  if [ -n "$ports_u" ]; then
    printf '%s' "$ports_u"
  else
    printf 'http://localhost:%s' "$(app_port)"
  fi
}

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk -v p=":$1" 'NR > 1 && substr($4, length($4) - length(p) + 1) == p { found = 1 } END { exit !found }'
    return
  fi
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | grep -q LISTEN
    return
  fi
  return 1
}

next_free_port() {
  ports_p=$(( $1 + 1 ))
  shift
  while [ "$ports_p" -le 65535 ]; do
    case " $* $TEROS_PORT_MAP " in
      *" $ports_p "*) ;;
      *) port_in_use "$ports_p" || { printf '%s' "$ports_p"; return 0; } ;;
    esac
    ports_p=$((ports_p + 1))
  done
  return 1
}

next_free_pair() {
  ports_p=$(( $1 + 1 ))
  while [ "$ports_p" -lt 65535 ]; do
    case " $TEROS_PORT_MAP " in
      *" $ports_p "* | *" $((ports_p + 1)) "*) ;;
      *) port_in_use "$ports_p" || port_in_use "$((ports_p + 1))" || { printf '%s %s' "$ports_p" "$((ports_p + 1))"; return 0; } ;;
    esac
    ports_p=$((ports_p + 1))
  done
  return 1
}

move_port_in_env() {
  [ -f .env ] || : > .env
  K=$1 OLD=$2 NEW=$3 awk '
    function swap(s, host,   pat, out, i, rest) {
      pat = "//" host ":" o
      out = ""
      while ((i = index(s, pat)) > 0) {
        rest = substr(s, i + length(pat))
        if (substr(rest, 1, 1) ~ /[0-9]/) {
          out = out substr(s, 1, i + length(pat) - 1)
        } else {
          out = out substr(s, 1, i - 1) "//" host ":" n
        }
        s = rest
      }
      return out s
    }
    BEGIN { k = ENVIRON["K"]; o = ENVIRON["OLD"]; n = ENVIRON["NEW"]; done = 0 }
    index($0, k "=") == 1 { if (!done) { print k "=" n; done = 1 }; next }
    /^(APP_URL|EXPO_PUBLIC_BACKEND_URL|EXPO_PUBLIC_WS_URL|STATIC_BASE_URL|CORS_ALLOWED_ORIGINS|AGENT_APPS_STATION_PUBLIC_URL)=/ {
      print swap(swap($0, "localhost"), "127.0.0.1")
      next
    }
    { print }
    END { if (!done) print k "=" n }
  ' .env > .env.ports.tmp
  cat .env.ports.tmp > .env
  rm -f .env.ports.tmp
}

TEROS_OVERRIDE_STUB_MARKER='# teros: generated stub override'
TEROS_OVERRIDE_STUB="$TEROS_OVERRIDE_STUB_MARKER
# Changes nothing. Teros keeps this file so that a COMPOSE_FILE naming it still works.
services: {}"
TEROS_OVERRIDE_STUBS_SHIPPED='# Changes nothing. Teros keeps this file so that a COMPOSE_FILE naming it still works.
services: {}'

override_is_stub() {
  [ -f "$1" ] || return 1
  [ "$(cat "$1")" = "$TEROS_OVERRIDE_STUBS_SHIPPED" ] && return 0
  [ "$(head -n 1 "$1")" = "$TEROS_OVERRIDE_STUB_MARKER" ] || return 1
  [ -z "$(grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' -e '^services:[[:space:]]*{}[[:space:]]*$' "$1")" ]
}

ensure_override_stub() {
  if [ -e docker-compose.override.yml ] || [ -L docker-compose.override.yml ]; then
    return 0
  fi
  printf '%s\n' "$TEROS_OVERRIDE_STUB" > docker-compose.override.yml
}

ver_newer() {
  awk -v a="${1#v}" -v b="${2#v}" '
    function key(v,  n, p, m) {
      n = split(v, p, "-"); split(p[1], m, ".")
      return sprintf("%06d%06d%06d", m[1], m[2], m[3]) (n > 1 ? "-" substr(v, index(v, "-") + 1) : "~")
    }
    BEGIN { exit !(key(a) > key(b)) }'
}

is_version() {
  printf '%s\n' "${1#v}" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
}

running_version() {
  rv_c=$(docker compose ps -a -q backend 2>/dev/null </dev/null | head -n 1 || true)
  [ -n "$rv_c" ] || return 0
  docker inspect --format '{{.Config.Image}}' "$rv_c" 2>/dev/null </dev/null \
    | sed -n 's/^.*:\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*[-0-9A-Za-z.]*\)$/\1/p' || true
}

changelog_version() {
  sed -n 's/^## v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*[-0-9A-Za-z.]*\).*/\1/p' | head -n 1
}

commit_version() {
  cv=$(git tag --points-at "$1" -l 'v*' 2>/dev/null </dev/null | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)
  [ -n "$cv" ] || cv=$(git tag --points-at "$1" -l 'v*' 2>/dev/null </dev/null | head -n 1 || true)
  if is_version "$cv"; then
    printf '%s\n' "${cv#v}"
    return 0
  fi
  git show "$1:CHANGELOG.md" 2>/dev/null </dev/null | changelog_version || true
  return 0
}

folder_version() {
  fv=$(ports_env_value TEROS_IMAGE_TAG)
  if is_version "$fv"; then
    printf '%s\n' "${fv#v}"
    return 0
  fi
  [ -f CHANGELOG.md ] && changelog_version < CHANGELOG.md
  return 0
}

previous_commit() {
  pc_head=$(git rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null </dev/null) || return 0
  git log -g --format=%H HEAD 2>/dev/null </dev/null | awk -v h="$pc_head" '$0 != h { print; exit }' || true
  return 0
}

settled_version() {
  if [ -f .teros-version ]; then
    sed -n '1p' .teros-version
    return 0
  fi
  sv_prev=$(previous_commit)
  [ -n "$sv_prev" ] || return 0
  sv=$(commit_version "$sv_prev")
  case "$sv" in
    *-*) ;;
    *) is_version "$sv" && ver_newer 1.7.0-0 "$sv" && printf '%s\n' "$sv" ;;
  esac
  return 0
}

folder_moved_from() {
  fm_tag=$(git rev-parse -q --verify "refs/tags/v${1#v}^{commit}" 2>/dev/null </dev/null || true)
  [ "$fm_tag" != "$(git rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null </dev/null || true)" ]
}

record_version() {
  rv_v=$(folder_version)
  is_version "$rv_v" && printf '%s\n' "$rv_v" > .teros-version
  return 0
}
