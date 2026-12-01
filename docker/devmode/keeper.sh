#!/bin/sh
# Developer Mode git keeper: owns every git operation on the source copy
# (DEVM-REQ-6, DEVM-REQ-7, DEVM-REQ-8).
#
# Runs as the person who installed Teros (compose `user:`), in a stock image with
# git, with no network. Watches the shared state folder:
#   <state>/healthy           a start answered /health: record HEAD in <state>/last-good
#   <state>/rollback-request  the start wrapper gave up: save the failed change
#                             (commits and uncommitted edits) to teros-failed/<UTC time>,
#                             put the working branch back at the last version that
#                             started (or, if none started yet, at the commit of the
#                             installed images, tag v$TEROS_IMAGE_TAG), write
#                             <state>/last-rollback.json and touch <state>/rollback-done.
# When the failed change cannot be saved, nothing is reset: Teros stays down
# rather than lose work, and last-rollback.json carries the error.
ST=${DEVMODE_STATE_DIR:-/devmode/state}
SRC=${DEVMODE_SOURCE_DIR:-/app}

export HOME=/tmp
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'
export GIT_AUTHOR_NAME='Teros Developer Mode' GIT_AUTHOR_EMAIL='developer-mode@teros.local'
export GIT_COMMITTER_NAME='Teros Developer Mode' GIT_COMMITTER_EMAIL='developer-mode@teros.local'

cd "$SRC" || exit 1

# write_file <name> : stdin to <state>/<name>, atomically
write_file() {
  cat > "$ST/$1.tmp" && mv "$ST/$1.tmp" "$ST/$1"
}

json_string() {
  esc=$(printf '\033')
  printf '%s' "$1" | tr -d '\r' | sed -e "s/${esc}\[[0-9;]*[A-Za-z]//g" -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/	/\\t/g' | tr -d '\000-\010\013-\037'
}

# The failed start's last lines as a JSON array.
log_tail_json() {
  printf '['
  first=1
  if [ -f "$ST/failed-start.log" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      [ "$first" = 1 ] || printf ','
      first=0
      printf '"%s"' "$(json_string "$line")"
    done < "$ST/failed-start.log"
  fi
  printf ']'
}

record_rollback() {
  # $1 = at, $2 = failed branch or "", $3 = restored commit or "", $4 = error or ""
  {
    printf '{"at":"%s"' "$1"
    [ -n "$2" ] && printf ',"failedBranch":"%s"' "$2"
    [ -n "$3" ] && printf ',"restoredTo":"%s"' "$3"
    printf ',"logTail":%s' "$(log_tail_json)"
    [ -n "$4" ] && printf ',"error":"%s"' "$(json_string "$4")"
    printf '}\n'
  } | write_file last-rollback.json
}

way_back() {
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  good=$(cat "$ST/last-good" 2>/dev/null)
  if [ -z "$good" ]; then
    good=$(git rev-parse -q --verify "refs/tags/v${TEROS_IMAGE_TAG:-}^{commit}" 2>/dev/null)
  fi
  if [ -z "$good" ]; then
    record_rollback "$ts" "" "" "no version to go back to: nothing started yet and tag v${TEROS_IMAGE_TAG:-} is not in the source copy; nothing was reset"
    echo "[keeper] way back FAILED: no version to go back to"
    return
  fi
  cur=$(git branch --show-current)
  orig=$(git rev-parse HEAD)
  br="teros-failed/$ts"
  if ! git switch -q -c "$br"; then
    record_rollback "$ts" "" "" "could not create branch $br to keep the failed change; nothing was reset"
    echo "[keeper] way back FAILED: could not create $br, nothing reset"
    return
  fi
  if ! { git add -A && git commit -q --allow-empty -m "Developer Mode: start failed at $ts"; }; then
    # Back where we were, edits untouched: they move with the switch.
    if [ -n "$cur" ]; then git switch -q "$cur"; else git checkout -q --detach "$orig"; fi
    git branch -q -D "$br"
    record_rollback "$ts" "" "" "could not save the failed change in $br; nothing was reset"
    echo "[keeper] way back FAILED: could not save the failed change, nothing reset"
    return
  fi
  if [ -n "$cur" ]; then
    restored=$(git switch -q "$cur" && git reset -q --hard "$good" && git rev-parse HEAD)
  else
    restored=$(git checkout -q --detach "$good" && git rev-parse HEAD)
  fi
  if [ -z "$restored" ]; then
    record_rollback "$ts" "$br" "" "the failed change is saved in $br but the source copy could not be put back at $good"
    echo "[keeper] way back FAILED: saved $br but could not go back to $good"
    return
  fi
  record_rollback "$ts" "$br" "$restored" ""
  echo "[keeper] way back: saved $br, ${cur:-detached HEAD} put back at $restored"
}

echo "[keeper] watching $ST for $SRC"
while true; do
  if [ -f "$ST/healthy" ]; then
    rm -f "$ST/healthy"
    git rev-parse HEAD | write_file last-good
    echo "[keeper] last version that started: $(cat "$ST/last-good")"
  fi
  if [ -f "$ST/rollback-request" ]; then
    rm -f "$ST/rollback-request"
    way_back
    touch "$ST/rollback-done"
  fi
  sleep 1
done
