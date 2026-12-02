#!/bin/sh
# Turn Developer Mode off for this install (DEVM-REQ-21, compose side).
#
# Teros goes back to the published images at the next docker/start.sh (run it
# with --remove-orphans so the git keeper goes away). The source copy, its
# branches and data/devmode stay on disk; enable.sh turns it on again.
set -eu
cd "$(dirname "$0")/../.."
rm -f data/devmode/enabled
echo "Developer Mode is off. Run docker/start.sh --remove-orphans to go back to the published images; the source copy is kept."
