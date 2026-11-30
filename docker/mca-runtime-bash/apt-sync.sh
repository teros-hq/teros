#!/bin/bash
list="${TEROS_APT_LIST:-/app-data/.state/apt-packages.txt}"
apt="${TEROS_APT_GET:-/usr/bin/apt-get}"
stamp="${TEROS_APT_STAMP:-/var/tmp/teros-apt-sync.stamp}"
[ -s "$list" ] || exit 0
sum="$(cksum < "$list")"
[ -f "$stamp" ] && [ "$(cat "$stamp")" = "$sum" ] && exit 0
missing=""
while read -r pkg; do
  [ -n "$pkg" ] || continue
  dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "ok installed" || missing="$missing $pkg"
done < "$list"
if [ -n "$missing" ]; then
  opts=(-y -qq --no-install-recommends -o DPkg::Lock::Timeout=120)
  "$apt" install "${opts[@]}" $missing >/dev/null 2>&1 \
    || { "$apt" update -qq >/dev/null 2>&1; "$apt" install "${opts[@]}" $missing >/dev/null 2>&1; }
fi
echo "$sum" > "$stamp"
exit 0
