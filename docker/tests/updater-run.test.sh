#!/usr/bin/env bash
# docker/updater/run.sh — the updater container's entrypoint (spec UPD).
# A fake installer served over file:// stands in for get.teros.ai; nothing reaches Docker.
#   bash docker/tests/updater-run.test.sh
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
RUN="$ROOT/docker/updater/run.sh"
SCRATCH=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/teros-updater-run.XXXXXX")" && pwd)
trap 'rm -rf "$SCRATCH"' EXIT
PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "ok   $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL $1"; [ -f "$OUT" ] && sed 's/^/  | /' "$OUT"; }
check() { local what=$1; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }

new_home() {
  H="$SCRATCH/home-$RANDOM"
  mkdir -p "$H/.teros/.git"
  echo "TEROS_IMAGE_TAG=1.6.0" > "$H/.teros/.env"
  OUT="$SCRATCH/out-$RANDOM"
  ST="$H/.teros/data/update/status.json"
}
# fake_installer <body> — an installer that records its environment, then runs <body>.
fake_installer() {
  F="$SCRATCH/install-$RANDOM.sh"
  cat > "$F" <<EOF
#!/bin/bash
echo "from_app=\$TEROS_UPDATE_FROM_APP version=\$TEROS_VERSION pwd=\$PWD"
mkdir -p "\$DOCKER_CONFIG/buildx" && echo "docker_config_writable=yes"
$1
EOF
}
run() { env -i PATH="/usr/bin:/bin" HOME="$H" TEROS_VERSION="${V:-1.7.0}" TEROS_INSTALL_URL="$URL" bash "$RUN" > "$OUT" 2>&1; CODE=$?; }

# seen <step> — what the fake installer runs after printing a phase header: waits for the status
# file to reach <step> (the updater reads the output as it comes) and keeps a copy of it.
SEEN='seen() { for _ in $(seq 50); do grep -q "\"step\":\"$1\"" "$HOME/.teros/data/update/status.json" 2>/dev/null \&\& break; sleep 0.1; done; cp "$HOME/.teros/data/update/status.json" "$HOME/seen-$1.json"; }'

# ── [UPD-AC-41] the installer runs as on the host; the updater writes every step ─────────────
new_home
fake_installer "$SEEN
seen preparing
echo ' Download ────────────────'
seen downloading
echo ' Start ───────────────────'
seen restarting
printf 'last line with no newline'"
URL="file://$F"
run
LOGF="$H/.teros/data/update/update.log"
check "[UPD-AC-41] exits 0 when the installer does" [ "$CODE" = 0 ]
check "[UPD-AC-41] runs the installer with the target version and without TEROS_UPDATE_FROM_APP" grep -q "^from_app= version=1.7.0" "$LOGF"
check "[UPD-AC-41] the Docker CLI gets a writable configuration folder outside HOME" grep -q "docker_config_writable=yes" "$LOGF"
check "[UPD-AC-41] runs the installer from the home folder" grep -q "pwd=$H\$" "$LOGF"
check "[UPD-AC-41] preparing while the installer starts" grep -q '"step":"preparing"' "$H/seen-preparing.json"
check "[UPD-AC-41] downloading once the installer reaches its Download phase" grep -q '"step":"downloading"' "$H/seen-downloading.json"
check "[UPD-AC-41] restarting once the installer reaches its Start phase" grep -q '"step":"restarting"' "$H/seen-restarting.json"
check "[UPD-AC-41] done when the installer exits 0" grep -q '"step":"done"' "$ST"
check "[UPD-AC-41] the status names the version the install ran before" grep -q '"version":"1.7.0","from":"1.6.0"' "$ST"
check "[UPD-AC-19] every line of the installer is in the log, the last one too" bash -c "grep -q ' Download ─' '$LOGF' && grep -q 'last line with no newline' '$LOGF'"
check "status is valid JSON" node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$ST"

# ── [UPD-AC-19] the installer cannot be downloaded ──────────────────────────────────────────
new_home
URL="file://$SCRATCH/missing.sh"
run
check "[UPD-AC-19] exits 1" [ "$CODE" = 1 ]
check "[UPD-AC-19] status says failed and why" grep -q '"step":"failed".*Could not download the installer' "$ST"
check "[UPD-AC-19] status names the log" grep -q "\"log\":\"$H/.teros/data/update/update.log\"" "$ST"
check "status is valid JSON" node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$ST"

# ── [UPD-AC-41] the installer stops with an error ───────────────────────────────────────────
new_home
fake_installer "echo ' Download ────────────────'; echo 'Could not reach ghcr.io'; exit 3"
URL="file://$F"
run
check "[UPD-AC-41] exit code of the installer is kept" [ "$CODE" = 3 ]
check "[UPD-AC-41] status says failed with the exit code" grep -q '"step":"failed".*exit code 3' "$ST"
check "[UPD-AC-19] the failure names the log" grep -q "\"log\":\"$H/.teros/data/update/update.log\"" "$ST"

# ── an install with no .env: the version it ran before is left empty ───────────────────────
new_home
rm -f "$H/.teros/.env"
fake_installer 'true'
URL="file://$F"
run
check "no .env: done with an empty from" grep -q '"step":"done".*"from":""' "$ST"

# ── [UPD-AC-43] data/update comes with the source copy; its files are not tracked ───────────
check "[UPD-AC-43] data/update is in the source copy" bash -c "git -C '$ROOT' ls-files --error-unmatch data/update/.gitkeep > /dev/null"
check "[UPD-AC-43] git ignores the status and log files" bash -c "git -C '$ROOT' check-ignore data/update/status.json data/update/update.log > /dev/null"
check "[UPD-AC-43] the backend gets the install folder and mounts data/update at the same path" bash -c "grep -q 'TEROS_INSTALL_DIR: \${PWD}\$' '$ROOT/docker-compose.yml' && grep -q -- '- \${PWD}/data/update:\${PWD}/data/update\$' '$ROOT/docker-compose.yml'"

# ── [UPD-AC-17] refuses what it was not given ───────────────────────────────────────────────
new_home
rm -rf "$H/.teros/.git"
URL="file://$F"
run
check "[UPD-AC-17] no install: exits 1 and writes nothing" bash -c "[ '$CODE' = 1 ] && [ ! -e '$ST' ]"
new_home
V='1.7.0; rm -rf /' run
check "[UPD-AC-17] a target that is not x.y.z is refused" bash -c "[ '$CODE' = 1 ] && [ ! -e '$ST' ]"

# ── [UPD-AC-16] check-local-work: Developer Mode with and without local work ────────────────
export GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
dev_home() {
  new_home
  rm -rf "$H/.teros"
  mkdir -p "$H/.teros/docker/devmode" "$H/.teros/data/devmode"
  cp "$ROOT/docker/devmode/check-local-work.sh" "$H/.teros/docker/devmode/"
  ( cd "$H/.teros" && git init -q && printf 'data/\n.env\n' > .gitignore && git add -A && git commit -qm v && git tag v1.6.0 )
  echo "TEROS_IMAGE_TAG=1.6.0" > "$H/.teros/.env"
}
check_run() { env -i PATH="/usr/bin:/bin" HOME="$H" GIT_CONFIG_NOSYSTEM=1 bash "$RUN" check-local-work > "$OUT" 2>&1; CODE=$?; }
new_home
check_run
check "[UPD-AC-16] no Developer Mode: exit 0" [ "$CODE" = 0 ]
dev_home
check_run
check "[UPD-AC-16] no Developer Mode switch file: exit 0" [ "$CODE" = 0 ]
touch "$H/.teros/data/devmode/enabled"
check_run
check "[UPD-AC-16] Developer Mode, clean copy at the installed tag: exit 0" [ "$CODE" = 0 ]
echo edit > "$H/.teros/README.md"
check_run
check "[UPD-AC-16] uncommitted edit: exit 3" [ "$CODE" = 3 ]
check "[UPD-AC-16] says what is in the way" grep -q "README.md" "$OUT"
check "[UPD-AC-16] writes no status file" [ ! -e "$H/.teros/data/update/status.json" ]

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
