#!/bin/bash
set -euo pipefail
stage=out/installer
out=dist/release
mkdir -p "$stage/legacy" "$out"
cp -R dist/nsh/AMDM "$stage/desktop"
# Keep the NSIS uninstaller and the migration tool outside the directory
# NSH replaces. Portable archives contain only the NSH desktop.
if [[ $RUNNER_OS == Windows ]]; then
  os=win32
  digest=41bd7900bd42d0f49110a81617876137041fbbf473466920248ddb076349ef91
  "$SYSTEMROOT/Microsoft.NET/Framework64/v4.0.30319/csc.exe" -target:winexe -platform:x64 -win32icon:"$(cygpath -w "$PWD/build/icon.ico")" -out:"$(cygpath -w "$PWD/$stage/AMDM.exe")" "$(cygpath -w "$PWD/scripts/release/launcher.cs")"
  cp dist/nsh/*-windows-x86_64.zip "$out/"
  target=--win
else
  os=linux
  digest=994bc3664cc3ac55b50c21a58d345cf8322003d37f5439a81801e3267e6145e2
  install -m755 scripts/release/appimage.sh "$stage/amdm"
  cp dist/nsh/*-linux-x86_64.tar.gz "$out/"
  target=--linux
fi
curl -fsSL --max-time 300 "https://github.com/electron/electron/releases/download/v44.9.1/electron-v44.9.1-$os-x64.zip" -o out/legacy.zip
echo "$digest  out/legacy.zip" | sha256sum -c -
if [[ $RUNNER_OS == Windows ]]; then
  python -m zipfile -e out/legacy.zip "$stage/legacy"
else
  unzip -q out/legacy.zip -d "$stage/legacy"
fi
helper="$stage/legacy/resources/app"
mkdir -p "$helper"
echo '{"name":"amdm","version":"26.12.3","main":"legacy-profile.cjs"}' > "$helper/package.json"
cp scripts/release/legacy-profile.cjs prototypes/nsh-webview/{credential-key,storage}.cjs out/nsh/runtime/keyring.node "$helper/"
# Keep the NSIS template include paths below the Windows path limit.
pnpm --config.node-linker=hoisted dlx electron-builder@27.0.0-alpha.17 "$target" --x64 --config scripts/release/installer.yml --prepackaged "$stage" --publish never
if [[ $RUNNER_OS == Windows ]]; then
  cp dist/installer/{*.exe,*.exe.blockmap,latest.yml} "$out/"
else
  cp dist/installer/{*.AppImage,latest-linux.yml} "$out/"
fi
