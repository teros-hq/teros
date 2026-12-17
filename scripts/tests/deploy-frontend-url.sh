#!/bin/bash
set -eu
script="$(dirname "$0")/../deploy-server.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
{
  echo 'set -e'
  sed -n '/^EXPLICIT_FRONTEND_URL=/p; /^FRONTEND_URL="/p' "$script"
  sed -n '/^echo "\$SECRETS" > "\$APP_PATH\/.env"$/,/^fi$/p' "$script"
  echo 'echo "$FRONTEND_URL" > "$APP_PATH/frontend"'
} > "$tmp/check.sh"
export APP_PATH="$tmp"
unset FRONTEND_URL EXPECTED_FRONTEND_URL || true

SECRETS=$'OTHER=keep' EXPECTED_FRONTEND_URL=https://pre-os.teros.ai/ bash "$tmp/check.sh"
grep -qx 'APP_URL=https://pre-os.teros.ai' "$tmp/.env"
grep -qx 'OTHER=keep' "$tmp/.env"
grep -qx 'https://pre-os.teros.ai/' "$tmp/frontend"

SECRETS=$'APP_URL=https://os.teros.ai\nOTHER=keep' FRONTEND_URL=https://front.example bash "$tmp/check.sh"
grep -qx 'APP_URL=https://os.teros.ai' "$tmp/.env"
test "$(grep -c '^APP_URL=' "$tmp/.env")" = 1

SECRETS=$'OTHER=keep' bash "$tmp/check.sh"
test "$(grep -c '^APP_URL=' "$tmp/.env")" = 0
grep -qx 'https://os.teros.ai' "$tmp/frontend"
echo "deploy-frontend-url: ok"
