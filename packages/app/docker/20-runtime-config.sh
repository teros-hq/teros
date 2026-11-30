#!/bin/sh
# Writes /config.js from the container environment before nginx starts
# (the nginx image runs every executable in /docker-entrypoint.d/).
# The web bundle reads window.__TEROS_CONFIG__ before anything else, so one
# image serves any deployment. WEBCFG-REQ-7.
set -eu

json_string() {
  # Escape backslashes and double quotes so a value can never break out of
  # the string literal. URLs carry no other characters that need escaping.
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

edition() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
    cloud) printf 'cloud' ;;
    self-hosted | selfhosted | oss) printf 'self-hosted' ;;
    *) printf '' ;;
  esac
}

OUT=${TEROS_CONFIG_OUT:-/usr/share/nginx/html/config.js}
BACKEND=$(json_string "${TEROS_BACKEND_URL:-}")
WS=$(json_string "${TEROS_WS_URL:-}")
EDITION=$(edition "${TEROS_EDITION:-}")

printf 'window.__TEROS_CONFIG__={backendUrl:"%s",wsUrl:"%s",edition:"%s"};\n' "$BACKEND" "$WS" "$EDITION" > "$OUT"
echo "runtime-config: backendUrl=\"${TEROS_BACKEND_URL:-}\" wsUrl=\"${TEROS_WS_URL:-}\" edition=\"$EDITION\" -> $OUT"

if [ "$EDITION" = "self-hosted" ]; then
  HTML_DIR=${TEROS_HTML_DIR:-$(dirname "$OUT")}
  { printf 'User-agent: *\nDisallow: /\n' > "$HTML_DIR/robots.txt" && rm -f "$HTML_DIR/sitemap.xml"; } || echo "runtime-config: robots.txt left as built" >&2
  if [ -f "$HTML_DIR/index.html" ]; then
    sed \
      -e '/rel="canonical"/d' \
      -e '/<script type="application\/ld+json">/,/<\/script>/d' \
      -e 's#<html lang="es">#<html lang="en">#' \
      -e '/property="og:url"/d' \
      -e 's#https://os\.teros\.ai/icon-512\.png#/icon-512.png#g' \
      -e 's#og:locale" content="es_ES"#og:locale" content="en_US"#' \
      -e 's#Teros - Plataforma de asistentes IA personalizables con capacidades avanzadas\. Automatiza tareas, gestiona proyectos y potencia tu productividad con IA\.#Teros - your own AI agents, running on your own machine.#' \
      -e 's#Plataforma de asistentes IA con capacidades avanzadas\. Automatiza tareas, gestiona proyectos y potencia tu productividad\.#Your own AI agents, running on your own machine.#' \
      "$HTML_DIR/index.html" > "$HTML_DIR/index.html.tmp" && mv "$HTML_DIR/index.html.tmp" "$HTML_DIR/index.html" || echo "runtime-config: index.html left as built" >&2
  fi
  if [ -f "$HTML_DIR/manifest.json" ]; then
    sed -e 's#Plataforma de asistentes IA con capacidades avanzadas\. Automatiza tareas, gestiona proyectos y potencia tu productividad con inteligencia artificial\.#Your own AI agents, running on your own machine.#' "$HTML_DIR/manifest.json" > "$HTML_DIR/manifest.json.tmp" && mv "$HTML_DIR/manifest.json.tmp" "$HTML_DIR/manifest.json" || echo "runtime-config: manifest.json left as built" >&2
  fi
  echo "runtime-config: self-hosted page head (robots, sitemap, description) -> $HTML_DIR"
fi
