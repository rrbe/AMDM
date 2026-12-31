#!/bin/bash
set -euo pipefail
export XDG_DATA_HOME="$RUNNER_TEMP/data"
export XDG_CONFIG_HOME="$RUNNER_TEMP/config"
image=$(realpath dist/release/*.AppImage)
chmod +x "$image"
cd "$RUNNER_TEMP"
"$image" --appimage-extract >/dev/null
./squashfs-root/AppRun &
pid=$!
sleep 6
kill -0 "$pid"
test -x "$XDG_DATA_HOME/amdm/appimage/AMDM/AMDM"
kill "$pid"
