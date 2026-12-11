#!/usr/bin/env bash
# packages/app/nginx.conf — how the frontend's nginx caches JavaScript and CSS (spec UPD, UPD-REQ-34).
# Runs the frontend's own nginx image with the install's configuration and a few fake files;
# needs Docker, nothing else.
#   bash docker/tests/frontend-cache.test.sh
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CONF="$ROOT/packages/app/nginx.conf"
# The nginx image the frontend's Dockerfile serves with, digest included.
IMAGE=$(sed -n 's/^FROM \(nginx:[^ ]*\).*/\1/p' "$ROOT/packages/app/Dockerfile" | tail -1)
SCRATCH=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/teros-frontend-cache.XXXXXX")" && pwd)
NAME="teros-frontend-cache-test-$$"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1
  rm -rf "$SCRATCH"
}
trap cleanup EXIT
PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "ok   $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL $1"; }
check() { local what=$1; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }

[ -n "$IMAGE" ] || { echo "FAIL no nginx image in packages/app/Dockerfile"; exit 1; }

# The site: a lazy chunk whose name stays the same when its content changes, a stylesheet,
# a font, the runtime config and the page.
mkdir -p "$SCRATCH/html/_expo/static/js/web" "$SCRATCH/html/_expo/static/css" "$SCRATCH/html/fonts"
echo 'console.log("v1")' > "$SCRATCH/html/_expo/static/js/web/SetupWindowContent-24bf2e.js"
echo 'body{color:red}' > "$SCRATCH/html/_expo/static/css/app-1a2b.css"
echo 'font' > "$SCRATCH/html/fonts/inter.woff2"
echo 'window.__TEROS_CONFIG__={}' > "$SCRATCH/html/config.js"
echo '<html></html>' > "$SCRATCH/html/index.html"

docker create --name "$NAME" -p 127.0.0.1::80 "$IMAGE" >/dev/null || { echo "FAIL docker create $IMAGE"; exit 1; }
docker cp "$CONF" "$NAME:/etc/nginx/conf.d/default.conf" >/dev/null
docker cp "$SCRATCH/html/." "$NAME:/usr/share/nginx/html/" >/dev/null
docker start "$NAME" >/dev/null || { echo "FAIL docker start"; exit 1; }
PORT=$(docker port "$NAME" 80/tcp | head -1 | sed 's/.*://')
BASE="http://127.0.0.1:$PORT"
for _ in $(seq 1 50); do curl -sf "$BASE/health" >/dev/null && break; sleep 0.2; done

JS=/_expo/static/js/web/SetupWindowContent-24bf2e.js
CSS=/_expo/static/css/app-1a2b.css
headers() { curl -s -D - -o /dev/null "$@"; }
cache_of() { headers "$BASE$1" | tr -d '\r' | grep -i '^cache-control:' | sed 's/^[^:]*: *//' | tr '\n' ' '; }
etag_of() { headers "$BASE$1" | tr -d '\r' | grep -i '^etag:' | sed 's/^[^:]*: *//'; }
status_with_etag() { curl -s -o /dev/null -w '%{http_code}' -H "If-None-Match: $2" "$BASE$1"; }

js_cache=$(cache_of "$JS")
css_cache=$(cache_of "$CSS")
check "[UPD-AC-36] a .js file is served with Cache-Control: no-cache ($js_cache)" \
  bash -c '[[ "$1" == *no-cache* && "$1" != *immutable* && "$1" != *max-age=3* ]]' _ "$js_cache"
check "[UPD-AC-36] a .css file is served with Cache-Control: no-cache ($css_cache)" \
  bash -c '[[ "$1" == *no-cache* && "$1" != *immutable* ]]' _ "$css_cache"

etag=$(etag_of "$JS")
check "[UPD-AC-36] the .js file carries an ETag" test -n "$etag"
check "[UPD-AC-36] asking again with that ETag answers 304" \
  test "$(status_with_etag "$JS" "$etag")" = "304"

# The same name with new content: the browser's revalidation gets the new file.
sleep 1 # Last-Modified has a one-second resolution.
echo 'console.log("v2")' > "$SCRATCH/v2.js"
docker cp "$SCRATCH/v2.js" "$NAME:/usr/share/nginx/html$JS" >/dev/null
check "[UPD-AC-36] after the file changes under the same name, the old ETag gets 200" \
  test "$(status_with_etag "$JS" "$etag")" = "200"
check "[UPD-AC-36] and the body is the new content" \
  test "$(curl -s "$BASE$JS")" = 'console.log("v2")'

config_cache=$(cache_of /config.js)
check "[UPD-AC-36] /config.js keeps Cache-Control: no-store ($config_cache)" \
  bash -c '[[ "$1" == *no-store* ]]' _ "$config_cache"

font_cache=$(cache_of /fonts/inter.woff2)
check "a font keeps its long-lived cache ($font_cache)" \
  bash -c '[[ "$1" == *immutable* ]]' _ "$font_cache"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
