#!/bin/sh
# Developer Mode start wrapper: the backend container's command (DEVM-REQ-4/6/7).
#
# Runs on every start of the backend container (first start, reload, crash):
#   1. asks the web service to prepare the source copy and waits (wait-deps.sh);
#   2. starts the backend from the source copy (`yarn sync`, then tsx, both with
#      --conditions=bun so the shared packages run from their sources);
#   3. waits up to DEVMODE_START_LIMIT seconds for /health. A healthy start is
#      marked in <state>/healthy (the git keeper records its commit) and resets
#      the failure count. A start that does not answer counts as failed; after
#      DEVMODE_MAX_FAILS in a row it asks the git keeper for the way back and
#      waits for it. A failed start exits 1, so Docker starts the container again.
#
# The backend's output goes to <state>/start.log and to the container log; the
# last lines of a failed start are kept in <state>/failed-start.log for the
# way-back notice (DEVM-REQ-9). This wrapper does no git work: the backend image
# has no git.
ST=${DEVMODE_STATE_DIR:-/devmode/state}
LIMIT=${DEVMODE_START_LIMIT:-120}
MAXFAIL=${DEVMODE_MAX_FAILS:-3}
LOG=$ST/start.log
pid=""
tailpid=""

finish() {
  [ -n "$tailpid" ] && kill "$tailpid" 2>/dev/null
  exit "$1"
}

failed() {
  echo "[devmode] start failed: $1" >> "$LOG"
  tail -n 40 "$LOG" > "$ST/failed-start.log.tmp" && mv "$ST/failed-start.log.tmp" "$ST/failed-start.log"
  fails=$(( $(cat "$ST/fails" 2>/dev/null || echo 0) + 1 ))
  echo "$fails" > "$ST/fails"
  echo "[devmode] start failed ($fails/$MAXFAIL): $1"
  if [ "$fails" -ge "$MAXFAIL" ]; then
    echo "[devmode] asking the git keeper for the way back"
    rm -f "$ST/rollback-done"
    touch "$ST/rollback-request"
    i=0
    while [ ! -f "$ST/rollback-done" ] && [ "$i" -lt 120 ]; do
      sleep 1
      i=$((i + 1))
    done
    if [ -f "$ST/rollback-done" ]; then
      echo "[devmode] way back done: $(cat "$ST/last-rollback.json" 2>/dev/null)"
    else
      echo "[devmode] the git keeper did not answer in 120s"
    fi
    echo 0 > "$ST/fails"
  fi
  finish 1
}

trap '[ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null' TERM INT

: > "$LOG"
tail -F "$LOG" 2>/dev/null &
tailpid=$!

sh /devmode/bin/wait-deps.sh >> "$LOG" 2>&1
case $? in
  0) ;;
  *) failed "$(tail -n 1 "$LOG")" ;;
esac

# The catalogue sync runs from the sources too: without --conditions=bun it would
# read the shared packages' compiled dist/, which a change in the copy does not reach.
sh -c 'NODE_OPTIONS=--conditions=bun yarn sync && exec env NODE_OPTIONS="--import dd-trace/initialize.mjs --conditions=bun" tsx src/index.ts' >> "$LOG" 2>&1 &
pid=$!

t=0
while [ "$t" -lt "$LIMIT" ]; do
  if wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/health" 2>/dev/null; then
    echo 0 > "$ST/fails"
    touch "$ST/healthy"
    echo "[devmode] healthy after ${t}s"
    wait "$pid"
    rc=$?
    # A TERM interrupts the first wait; wait again for the backend's own exit code.
    kill -0 "$pid" 2>/dev/null && { wait "$pid"; rc=$?; }
    finish "$rc"
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
  t=$((t + 1))
done

if kill -0 "$pid" 2>/dev/null; then
  kill -TERM "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  failed "no answer on /health after ${LIMIT}s"
fi
failed "the backend stopped before answering /health"
