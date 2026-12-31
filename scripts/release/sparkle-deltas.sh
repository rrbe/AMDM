#!/bin/bash
set -euo pipefail
version=$(node -p 'require("./package.json").version')
arch=$(node -p 'process.arch')
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
tool=build/sparkle/bin/BinaryDelta
out=dist/release
# These are the last three Electron releases. Later NSH releases use --previous.
for old in 26.12.3 26.12.2 26.12.1; do
  file="AMDM-$old-$arch-mac.zip"
  gh release download "v$old" -p "$file" -D "$stage"
  digest=$(gh release view "v$old" --json assets --jq ".assets[] | select(.name==\"$file\") | .digest")
  test "sha256:$(shasum -a 256 "$stage/$file" | cut -d' ' -f1)" = "$digest"
  ditto -xk "$stage/$file" "$stage/$old"
  before="$stage/$old/AMDM.app"
  plist="$before/Contents/Info.plist"
  for key in SUPublicEDKey CFBundleIdentifier; do
    test "$(plutil -extract "$key" raw "$plist")" = "$(plutil -extract "$key" raw dist/nsh/AMDM.app/Contents/Info.plist)"
  done
  test "$(plutil -extract CFBundleVersion raw "$plist")" = "$old"
  patch="AMDM$version-$old-$arch.delta"
  "$tool" create "$before" dist/nsh/AMDM.app "$stage/$patch"
  "$tool" apply "$before" "$stage/$old-updated.app" "$stage/$patch"
  codesign --verify --deep --strict "$stage/$old-updated.app"
  diff -qr "$stage/$old-updated.app" dist/nsh/AMDM.app
  if [[ $(stat -f%z "$stage/$patch") -lt $(stat -f%z "$out/AMDM-$version-$arch-mac.zip") ]]; then
    mv "$stage/$patch" "$out"
  fi
done
