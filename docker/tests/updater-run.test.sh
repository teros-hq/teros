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
  H=$(mktemp -d "$SCRATCH/home-XXXXXX")
  mkdir -p "$H/.teros/.git"
  echo "TEROS_IMAGE_TAG=1.6.0" > "$H/.teros/.env"
  OUT=$(mktemp "$SCRATCH/out-XXXXXX")
  ST="$H/.teros/data/update/status.json"
}
# fake_installer <body> — an installer that records its environment, then runs <body>.
fake_installer() {
  F=$(mktemp "$SCRATCH/install-XXXXXX")
  cat > "$F" <<EOF
#!/bin/bash
echo "from_app=\$TEROS_UPDATE_FROM_APP version=\$TEROS_VERSION pwd=\$PWD"
mkdir -p "\$DOCKER_CONFIG/buildx" && echo "docker_config_writable=yes"
$1
EOF
}
FAKEBIN="$SCRATCH/bin"
mkdir -p "$FAKEBIN"
cat > "$FAKEBIN/docker" <<'EOF2'
#!/bin/bash
echo "$*" >> "$HOME/docker-calls"
case "$1" in
  ps) [ -n "${FAKE_NO_MONGO:-}" ] || echo mongo1 ;;
  exec)
    shift 2
    [ -n "${FAKE_ROOT_USER:-}" ] && export MONGO_INITDB_ROOT_USERNAME="$FAKE_ROOT_USER" MONGO_INITDB_ROOT_PASSWORD="$FAKE_ROOT_PASS"
    exec "$@" ;;
esac
EOF2
cat > "$FAKEBIN/mongodump" <<'EOF2'
#!/bin/bash
echo "$*" >> "$HOME/mongodump-argv"
db=""
while [ $# -gt 0 ]; do
  case "$1" in
    --db) db=$2; shift ;;
    --config) cat "$2" > "$HOME/mongodump-config"; ps -o args= -p $$ >> "$HOME/mongodump-ps" ;;
  esac
  shift
done
[ "${FAKE_DUMP_FAIL:-}" = "$db" ] && { echo "dump of $db failed" >&2; exit 1; }
[ "${FAKE_DUMP_NOSPACE:-}" = "$db" ] && { echo "write /dev/stdout: no space left on device" >&2; exit 1; }
[ "${FAKE_DUMP_EMPTY:-}" = "$db" ] && exit 0
printf 'archive of %s' "$db"
EOF2
cat > "$FAKEBIN/df" <<'EOF2'
#!/bin/bash
[ -n "${FAKE_FREE_KB:-}" ] || exec /bin/df "$@"
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nfake 1 1 %s 1%% /\n' "$FAKE_FREE_KB"
EOF2
chmod +x "$FAKEBIN/mongodump" "$FAKEBIN/df"
chmod +x "$FAKEBIN/docker"
run() {
  env -i PATH="$FAKEBIN:/usr/bin:/bin" HOME="$H" TEROS_VERSION="${V:-1.7.0}" TEROS_INSTALL_URL="$URL" \
    FAKE_NO_MONGO="${FAKE_NO_MONGO:-}" FAKE_DUMP_FAIL="${FAKE_DUMP_FAIL:-}" FAKE_DUMP_EMPTY="${FAKE_DUMP_EMPTY:-}" \
    FAKE_DUMP_NOSPACE="${FAKE_DUMP_NOSPACE:-}" FAKE_FREE_KB="${FAKE_FREE_KB:-}" FAKE_ROOT_USER="${FAKE_ROOT_USER:-}" FAKE_ROOT_PASS="${FAKE_ROOT_PASS:-}" \
    ${KEEP:+TEROS_UPDATE_BACKUPS_KEEP=$KEEP} bash "$RUN" > "$OUT" 2>&1
  CODE=$?
}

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

# ── [UPD-AC-44] both databases are saved before the update, the last three kept ────────────
new_home
fake_installer 'ls "$HOME/.teros/data/backups/mongo" > "$HOME/backups-seen-by-installer"'
URL="file://$F"
B="$H/.teros/data/backups/mongo"
mkdir -p "$B/20200101T000000Z-1-1.5.0" "$B/20200102T000000Z-1-1.5.1" "$B/20200103T000000Z-1-1.6.0" "$B/20200104T000000Z-9-1.6.0.partial"
run
NEW=$(ls -1d "$B"/*/ | grep -v -e 2020 | head -n 1)
check "[UPD-AC-44] exits 0" [ "$CODE" = 0 ]
check "[UPD-AC-44] finds the mongodb container of this install" grep -q "ps -q --filter label=com.docker.compose.project.working_dir=$H/.teros --filter label=com.docker.compose.service=mongodb" "$H/docker-calls"
check "[UPD-AC-44] dumps teros and agentapps inside the mongodb container" bash -c "grep -c '^exec mongo1 sh -c ' '$H/docker-calls' | grep -qx 2 && grep -q ' sh teros\$' '$H/docker-calls' && grep -q ' sh agentapps\$' '$H/docker-calls'"
check "[UPD-AC-44] with no root user, mongodump gets no credentials" bash -c "[ \$(grep -c -- '--quiet --gzip --archive --db' '$H/mongodump-argv') = 2 ] && ! grep -q -- '--username\\|--password\\|--config' '$H/mongodump-argv'"
check "[UPD-AC-44] the copy is complete before the installer runs" bash -c "grep -q -- '-1.6.0\$' '$H/backups-seen-by-installer' && [ \"\$(cat '$NEW/teros.archive.gz')\" = 'archive of teros' ] && [ \"\$(cat '$NEW/agentapps.archive.gz')\" = 'archive of agentapps' ]"
check "[UPD-AC-44] the copy names the version it was taken from" bash -c "echo '$NEW' | grep -q -- '-1.6.0/\$'"
check "[UPD-AC-44] only the person who installed can read it" bash -c "[ \"\$(stat -c %a '$B' 2>/dev/null || stat -f %Lp '$B')\" = 700 ] && [ \"\$(stat -c %a '$NEW/teros.archive.gz' 2>/dev/null || stat -f %Lp '$NEW/teros.archive.gz')\" = 600 ]"
check "[UPD-AC-44] keeps the last three copies and drops the oldest" bash -c "[ \$(ls -1d '$B'/*/ | grep -vc partial) = 3 ] && [ ! -e '$B/20200101T000000Z-1-1.5.0' ] && [ -d '$B/20200102T000000Z-1-1.5.1' ]"
check "[UPD-AC-44] a copy left half-written by an earlier run is removed" [ ! -e "$B/20200104T000000Z-9-1.6.0.partial" ]
check "[UPD-AC-44] the log says where the copy is" grep -q "Databases saved in $B/" "$H/.teros/data/update/update.log"

new_home
fake_installer 'true'
URL="file://$F"
B="$H/.teros/data/backups/mongo"
mkdir -p "$B/20200101T000000Z-1-1.5.0" "$B/20200102T000000Z-1-1.5.1"
KEEP=1 run
check "[UPD-AC-44] TEROS_UPDATE_BACKUPS_KEEP=1 keeps only the new copy" bash -c "[ \$(ls -1d '$B'/*/ | wc -l | tr -d ' ') = 1 ] && ls -1d '$B'/*/ | grep -q -- '-1.6.0/\$'"

new_home
echo "AGENT_APPS_STATION_DATABASE=station_custom # set at install" >> "$H/.teros/.env"
fake_installer 'echo "update_backup=$TEROS_UPDATE_BACKUP" > "$HOME/installer-env"; ls -1d "$HOME/.teros/data/backups/mongo"/*/ > "$HOME/backups-seen-by-installer"'
URL="file://$F"
B="$H/.teros/data/backups/mongo"
mkdir -p "$B/20200101T000000Z-1-1.5.0" "$B/20200102T000000Z-1-1.5.1" "$B/20200103T000000Z-1-1.6.0"
run
NEW=$(ls -1d "$B"/*/ | grep -v -e 2020 | head -n 1)
check "[UPD-AC-46] a custom Station database: exits 0" [ "$CODE" = 0 ]
check "[UPD-AC-46] dumps teros and the Station database the install names, not agentapps" bash -c "grep -q ' sh teros\$' '$H/docker-calls' && grep -q ' sh station_custom\$' '$H/docker-calls' && ! grep -q ' sh agentapps\$' '$H/docker-calls' && [ \"\$(cat '$NEW/station_custom.archive.gz')\" = 'archive of station_custom' ]"
check "[UPD-AC-46] the installer is told where this run's copy is" grep -qx "update_backup=${NEW%/}" "$H/installer-env"
check "[UPD-AC-46] with the retention full, one update leaves three copies, the new one and the two newest older ones" bash -c "[ \$(ls -1d '$B'/*/ | wc -l | tr -d ' ') = 3 ] && [ -d '$B/20200103T000000Z-1-1.6.0' ] && [ -d '$B/20200102T000000Z-1-1.5.1' ] && [ ! -e '$B/20200101T000000Z-1-1.5.0' ]"

new_home
echo "AGENT_APPS_STATION_DATABASE=bad/name" >> "$H/.teros/.env"
fake_installer 'touch "$HOME/installer-ran"'
URL="file://$F"
run
check "[UPD-AC-46] a Station database name Mongo cannot have: exits 1, the installer does not run, nothing is dumped" bash -c "[ '$CODE' = 1 ] && [ ! -e '$H/installer-ran' ] && [ ! -e '$H/mongodump-argv' ] && grep -q '\"step\":\"failed\"' '$ST'"

new_home
fake_installer 'true'
URL="file://$F"
ROOTPW="s3cr'et\"\$x \`y\` p@ss"
FAKE_ROOT_USER=root FAKE_ROOT_PASS="$ROOTPW" run
check "[UPD-AC-44] with a root user: exits 0" [ "$CODE" = 0 ]
check "[UPD-AC-44] mongodump gets the root user and reads the password from a config on a file descriptor" bash -c "[ \$(grep -c -- '--username root --authenticationDatabase admin --config /dev/fd/3' '$H/mongodump-argv') = 2 ]"
check "[UPD-AC-44] the config holds the password exactly, as a YAML single-quoted string" bash -c "[ \"\$(cat '$H/mongodump-config')\" = \"password: 's3cr''et\\\"\\\$x \\\`y\\\` p@ss'\" ]"
check "[UPD-AC-44] the password is in no command line, docker call, log or status" bash -c "! grep -rqF -- 's3cr' '$H/mongodump-argv' '$H/mongodump-ps' '$H/docker-calls' '$H/.teros/data/update'"

new_home
fake_installer 'touch "$HOME/installer-ran"'
URL="file://$F"
B="$H/.teros/data/backups/mongo"
mkdir -p "$B/20200101T000000Z-1-1.5.0" "$B/20200102T000000Z-1-1.5.1" "$B/20200103T000000Z-1-1.6.0"
FAKE_FREE_KB=1000 run
check "[UPD-AC-44] short of disk space: exits 1 and the installer does not run" bash -c "[ '$CODE' = 1 ] && [ ! -e '$H/installer-ran' ]"
check "[UPD-AC-44] short of disk space: the status says so, with what is free and needed" grep -q '"step":"failed".*Not enough disk space for a copy of the databases: 0 MB free in .*about 64 MB needed. Nothing was updated' "$ST"
check "[UPD-AC-44] short of disk space: the oldest copies beyond the newest two are dropped to make room" bash -c "[ \$(ls -1d '$B'/*/ | wc -l | tr -d ' ') = 2 ] && [ -d '$B/20200103T000000Z-1-1.6.0' ] && [ -d '$B/20200102T000000Z-1-1.5.1' ]"
check "[UPD-AC-44] short of disk space: mongodump does not run" [ ! -e "$H/mongodump-argv" ]

new_home
fake_installer 'touch "$HOME/installer-ran"'
URL="file://$F"
FAKE_DUMP_NOSPACE=agentapps run
check "[UPD-AC-44] the disk fills during the dump: exits 1, says so, leaves no copy" bash -c "[ '$CODE' = 1 ] && [ ! -e '$H/installer-ran' ] && grep -q '\"step\":\"failed\".*Not enough disk space for a copy of the databases in' '$ST' && [ -z \"\$(ls -A '$H/.teros/data/backups/mongo')\" ]"

for why in "FAKE_NO_MONGO=1:no running mongodb" "FAKE_DUMP_FAIL=agentapps:agentapps dump fails" "FAKE_DUMP_EMPTY=teros:teros dump is empty"; do
  new_home
  fake_installer 'touch "$HOME/installer-ran"'
  URL="file://$F"
  export "${why%%:*}"
  run
  unset FAKE_NO_MONGO FAKE_DUMP_FAIL FAKE_DUMP_EMPTY
  check "[UPD-AC-44] ${why#*:}: exits 1 and the installer does not run" bash -c "[ '$CODE' = 1 ] && [ ! -e '$H/installer-ran' ]"
  check "[UPD-AC-44] ${why#*:}: status says failed and that nothing was updated" grep -q '"step":"failed".*Could not save a copy of the databases, so nothing was updated' "$ST"
  check "[UPD-AC-44] ${why#*:}: no half-written copy is left" bash -c "[ -z \"\$(ls -A '$H/.teros/data/backups/mongo' 2>/dev/null)\" ]"
done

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
