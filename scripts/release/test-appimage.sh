#!/bin/bash
set -euo pipefail
export XDG_DATA_HOME="$RUNNER_TEMP/data"
export XDG_CONFIG_HOME="$RUNNER_TEMP/config"
image=$(realpath dist/release/*.AppImage)
chmod +x "$image"
cd "$RUNNER_TEMP"
"$image" --appimage-extract >/dev/null
mkdir -p "$XDG_CONFIG_HOME/amdm"
echo '{"version":1,"queries":[{"id":"saved"}],"history":[{"id":"previous"}]}' > "$XDG_CONFIG_HOME/amdm/queries.json"
./squashfs-root/AppRun &
pid=$!
sleep 10
kill -0 "$pid"
grep -q previous "$XDG_CONFIG_HOME/AMDM Preview/queries.json"
test -x "$XDG_DATA_HOME/amdm/appimage/AMDM/AMDM"
kill "$pid"
