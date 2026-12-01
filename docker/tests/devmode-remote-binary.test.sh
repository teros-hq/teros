#!/usr/bin/env bash
# Developer Mode: the Teros Remote program comes from the published manifest and
# is kept only when its sha256 matches it (docker/devmode/remote-binary.sh,
# DEVM-REQ-23). wget, uname and sha256sum are stubbed: the "feed" is a folder.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
fail() { echo "FAIL: $*"; exit 1; }
command -v node >/dev/null || fail "node is needed to run this test"

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/stub" "$T/feed"
# wget -q -O <out> <url>: urls are https://feed/<file> → $T/feed/<file>
cat > "$T/stub/wget" <<EOF
#!/bin/sh
out=\$3; url=\$4
[ -f "$T/offline" ] && exit 4
f="$T/feed/\${url##*/}"
[ -f "\$f" ] || exit 8
cp "\$f" "\$out"
EOF
printf '#!/bin/sh\necho aarch64\n' > "$T/stub/uname"
# shellcheck disable=SC2016 # written into the stub
printf '#!/bin/sh\nshasum -a 256 "$1"\n' > "$T/stub/sha256sum"
chmod +x "$T/stub/"*
export PATH="$T/stub:$PATH"
export TEROS_REMOTE_MANIFEST_URL=https://feed/teros-remote-manifest.json

publish() { # publish <bytes> [<sha256 to announce>]
  printf '%s' "$1" > "$T/feed/teros-remote-linux-arm64-musl"
  sha=${2:-$(shasum -a 256 "$T/feed/teros-remote-linux-arm64-musl" | cut -d' ' -f1)}
  cat > "$T/feed/teros-remote-manifest.json" <<EOF
{ "version": "0.9.4", "assets": {
  "linux-arm64": { "url": "https://feed/teros-remote-linux-arm64", "sha256": "$(printf 'a%.0s' $(seq 64))", "size": 1 },
  "linux-arm64-musl": { "url": "https://feed/teros-remote-linux-arm64-musl", "sha256": "$sha", "size": 1 } } }
EOF
}

# shellcheck source=docker/devmode/remote-binary.sh disable=SC1091
. "$ROOT/docker/devmode/remote-binary.sh"
D="$T/bin"

publish "musl build v1"
bin=$(remote_binary "$D" 2>/dev/null) || fail "a good binary was refused"
[ "$(cat "$bin")" = "musl build v1" ] || fail "did not take the musl asset"
[ -x "$bin" ] || fail "the binary is not executable"
echo "ok - [DEVM-AC-26] the musl asset is downloaded and kept when its sha256 matches the manifest"

publish "tampered bytes" "$(printf 'b%.0s' $(seq 64))"
rm -f "$D/teros-remote" "$D/teros-remote.sha256"
if remote_binary "$D" 2>"$T/err" >/dev/null; then fail "a tampered binary was accepted"; fi
[ ! -e "$D/teros-remote" ] && [ ! -e "$D/teros-remote.download" ] || fail "a refused binary was kept"
grep -q REFUSED "$T/err" || fail "the refusal is not said"
echo "ok - [DEVM-AC-26] a binary whose sha256 differs from the manifest is refused and not kept"

publish "musl build v1"
remote_binary "$D" >/dev/null 2>&1 || fail "setup"
publish "musl build v2"
bin=$(remote_binary "$D" 2>/dev/null) || fail "the new version was refused"
[ "$(cat "$bin")" = "musl build v2" ] || fail "a new version in the manifest was not downloaded"
echo "ok - a new version in the manifest replaces the kept binary"

touch "$T/offline"
bin=$(remote_binary "$D" 2>/dev/null) || fail "offline with a verified binary failed"
[ "$(cat "$bin")" = "musl build v2" ] || fail "offline did not reuse the verified binary"
printf 'changed' > "$D/teros-remote"
if remote_binary "$D" >/dev/null 2>&1; then fail "offline accepted a binary changed after verification"; fi
echo "ok - offline, only a binary that still matches its verified sha256 is used"
