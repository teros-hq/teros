#!/bin/sh
# Developer Mode: one hash for the dependencies the source copy declares (DEVM-REQ-18).
#
# Usage: deps-hash.sh <source copy root>. Prints 40 hex characters. The start
# wrapper and the web service run it on the same path (/app), so both get the
# same hash for the same files. Every package.json outside node_modules, data/
# and .git counts, plus yarn.lock.
set -eu
cd "$1"
{
  find . \( -name node_modules -o -path ./data -o -path ./.git \) -prune -o -name package.json -type f -print \
    | LC_ALL=C sort \
    | while IFS= read -r f; do sha1sum "$f"; done
  if [ -f yarn.lock ]; then sha1sum yarn.lock; fi
} | sha1sum | cut -c1-40
