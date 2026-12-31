#!/bin/bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
config=${XDG_CONFIG_HOME:-$HOME/.config}
if [[ -d "$config/amdm" && ! -d "$config/AMDM Preview" ]]; then
  # A read-only AppImage cannot provide Chromium's setuid helper. The
  # offline converter runs only its main process and opens no WebViews.
  "$here/legacy/electron" --no-sandbox --disable-gpu --disable-background-networking
fi
# The AppImage mount is read-only. Keep the live installation on a writable
# filesystem, and preserve a newer version installed by the NSH updater.
root=${XDG_DATA_HOME:-$HOME/.local/share}/amdm/appimage
umask 077
mkdir -p "$root"
exec 9>"$root/install.lock"
flock -w 60 9
app="$root/AMDM"
version() {
  "$here/desktop/nsh/assets/runtime/node" -p 'require(process.argv[1]).version' "$1/nsh/app.json"
}
if [[ ! -x "$app/AMDM" ]] || ! printf '%s\n' "$(version "$here/desktop")" "$(version "$app")" | sort -V -C; then
  stage=$(mktemp -d "$root/stage.XXXXXX")
  trap 'rm -rf "$stage"' EXIT
  cp -a "$here/desktop" "$stage/AMDM"
  chmod -R u+w "$stage/AMDM"
  if [[ -d "$app" ]]; then mv "$app" "$stage/old"; fi
  if ! mv "$stage/AMDM" "$app"; then
    if [[ -d "$stage/old" ]]; then mv "$stage/old" "$app"; fi
    exit 1
  fi
  rm -rf "$stage"
fi
exec 9>&-
exec "$app/AMDM" "$@"
