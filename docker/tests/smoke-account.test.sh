#!/usr/bin/env bash
# docker/smoke-test.sh leaves smoke@teros.local as a normal user, also when the
# account already exists (an older smoke test made it a super admin).
# Uses a stub docker on the PATH. Exits non-zero on the first failed assertion.
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/teros-smoke-account.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT

fail() {
  echo "FAIL: $*"
  [ -f "$SCRATCH/out" ] && sed 's/^/  | /' "$SCRATCH/out"
  [ -f "$case_dir/log" ] && sed 's/^/  log | /' "$case_dir/log"
  exit 1
}

setup_case() {
  case_dir="$SCRATCH/$1"
  mkdir -p "$case_dir/repo/docker" "$case_dir/bin"
  for tool in sh bash awk sed sort grep head tail cat dirname tr mktemp rm od date mkdir cp printf; do
    real=$(command -v "$tool" 2>/dev/null || true)
    [ -n "$real" ] && ln -sf "$real" "$case_dir/bin/$tool"
  done
  cp "$ROOT/docker/smoke-test.sh" "$ROOT/docker/ports.sh" "$case_dir/repo/docker/"
  cp "$ROOT/.env.example" "$case_dir/repo/.env.example"
  printf '#!/bin/sh\nexit 0\n' > "$case_dir/repo/docker/prepare.sh"
  printf '#!/bin/sh\n[ "${1:-}" = name ] && printf teros\nexit 0\n' > "$case_dir/repo/docker/naming.sh"
  chmod +x "$case_dir/repo/docker/"*.sh
  cat > "$case_dir/bin/docker" <<'EOF'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *create-user.ts*) [ "${SMOKE_EXISTS:-0}" = 1 ] && exit 1 ;;
esac
exit 0
EOF
  chmod +x "$case_dir/bin/docker"
  : > "$case_dir/log"
}

run_smoke() {
  env -i HOME="$case_dir" PATH="$case_dir/bin" STUB_LOG="$case_dir/log" SMOKE_BUILD=0 "$@" \
    sh "$case_dir/repo/docker/smoke-test.sh" > "$SCRATCH/out" 2>&1 < /dev/null
}

setup_case new
run_smoke SMOKE_EXISTS=0 || fail "new account: smoke-test.sh exited non-zero"
grep -q 'create-user.ts smoke@teros.local .* --role user' "$case_dir/log" || fail "new account: not created with --role user"
grep -q 'set-password.ts' "$case_dir/log" && fail "new account: password reset ran"
echo "ok - a new smoke account is created as a normal user"

setup_case existing
run_smoke SMOKE_EXISTS=1 || fail "existing account: smoke-test.sh exited non-zero"
grep -q 'set-password.ts smoke@teros.local' "$case_dir/log" || fail "existing account: password was not reset"
grep -q 'mongosh .*"profile.email":"smoke@teros.local".*role:"user"' "$case_dir/log" \
  || fail "existing account: its role was not set back to user"
echo "ok - an existing smoke account is set back to a normal user"
