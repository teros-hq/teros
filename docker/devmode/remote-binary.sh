#!/bin/sh
# Developer Mode: the Teros Remote program, from the published feed (DEVM-REQ-23).
#
# Sourced by remote-user.sh. remote_binary <dir> prints the path of a verified
# teros-remote binary for this machine, kept in <dir>:
#   - reads the manifest (TEROS_REMOTE_MANIFEST_URL, default the get.teros.ai feed)
#     and picks the musl asset for this architecture (the service runs on Alpine);
#   - reuses the binary in <dir> when its sha256 equals the manifest's;
#   - otherwise downloads the asset and keeps it only when its sha256 equals the
#     manifest's; a mismatch is refused and nothing is kept;
#   - when the manifest cannot be read, reuses the binary in <dir> only if it
#     still has the sha256 recorded when it was verified.
# Never needs the daemon's source repository. Messages go to stderr.

TEROS_REMOTE_MANIFEST_URL=${TEROS_REMOTE_MANIFEST_URL:-https://get.teros.ai/remote/teros-remote-manifest.json}

remote_asset_key() {
  case $(uname -m) in
    x86_64 | amd64) echo linux-x64-musl ;;
    aarch64 | arm64) echo linux-arm64-musl ;;
    *) echo "[remote] no Teros Remote build for $(uname -m)" >&2; return 1 ;;
  esac
}

remote_sha256() {
  sha256sum "$1" | cut -d' ' -f1
}

# remote_manifest_field <manifest file> <asset key>: prints "<version> <url> <sha256>"
remote_manifest_field() {
  # shellcheck disable=SC2016 # JavaScript, not shell
  node -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
    const a = m && m.assets && m.assets[process.argv[2]]
    if (!a || typeof a.url !== "string" || !/^[0-9a-f]{64}$/.test(a.sha256)) process.exit(3)
    console.log(`${m.version} ${a.url} ${a.sha256}`)
  ' "$1" "$2"
}

remote_binary() {
  dir=$1
  bin=$dir/teros-remote
  mkdir -p "$dir" || return 1
  key=$(remote_asset_key) || return 1

  if ! wget -q -O "$dir/manifest.json.tmp" "$TEROS_REMOTE_MANIFEST_URL"; then
    rm -f "$dir/manifest.json.tmp"
    if [ -x "$bin" ] && [ -f "$bin.sha256" ] && [ "$(remote_sha256 "$bin")" = "$(cat "$bin.sha256")" ]; then
      echo "[remote] the manifest could not be read; using the binary verified before" >&2
      echo "$bin"
      return 0
    fi
    echo "[remote] the manifest could not be read from $TEROS_REMOTE_MANIFEST_URL and there is no verified binary" >&2
    return 1
  fi
  if ! fields=$(remote_manifest_field "$dir/manifest.json.tmp" "$key"); then
    rm -f "$dir/manifest.json.tmp"
    echo "[remote] the manifest has no $key asset" >&2
    return 1
  fi
  rm -f "$dir/manifest.json.tmp"
  version=${fields%% *}
  rest=${fields#* }
  url=${rest%% *}
  sha=${rest#* }

  if [ -x "$bin" ] && [ "$(remote_sha256 "$bin")" = "$sha" ]; then
    echo "$sha" > "$bin.sha256"
    echo "$bin"
    return 0
  fi

  echo "[remote] downloading Teros Remote $version ($key)" >&2
  rm -f "$dir/teros-remote.download"
  if ! wget -q -O "$dir/teros-remote.download" "$url"; then
    rm -f "$dir/teros-remote.download"
    echo "[remote] could not download $url" >&2
    return 1
  fi
  got=$(remote_sha256 "$dir/teros-remote.download")
  if [ "$got" != "$sha" ]; then
    rm -f "$dir/teros-remote.download"
    echo "[remote] REFUSED: the downloaded binary's sha256 is $got, the manifest says $sha" >&2
    return 1
  fi
  chmod +x "$dir/teros-remote.download"
  mv "$dir/teros-remote.download" "$bin"
  echo "$sha" > "$bin.sha256"
  echo "[remote] Teros Remote $version verified" >&2
  echo "$bin"
}
