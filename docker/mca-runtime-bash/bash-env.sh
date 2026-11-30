command_not_found_handle() {
  if [ -z "${TEROS_APT_SYNCING:-}" ] && command -v teros-apt-sync >/dev/null 2>&1; then
    TEROS_APT_SYNCING=1 teros-apt-sync
    hash -r
    if command -v -- "$1" >/dev/null 2>&1; then
      "$@"
      return $?
    fi
  fi
  printf 'bash: %s: command not found\n' "$1" >&2
  return 127
}
