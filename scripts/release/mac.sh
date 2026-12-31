#!/bin/bash
set -euo pipefail
version=$(node -p 'require("./package.json").version')
arch=$(node -p 'process.arch')
cpu=$(uname -m)
bundle=dist/nsh/AMDM.app
plist="$bundle/Contents/Info.plist"
# Sparkle 2.9 validates the old EdDSA key and compares CFBundleVersion.
# The NSH manifest identity remains the one in Resources/nsh/app.json.
key=yF0fhsSuotJutGHezmoAFb3+M7nA6gcOln5aEWycXp8=
plutil -replace CFBundleVersion -string "$version" "$plist"
plutil -replace CFBundleIdentifier -string com.shawn.amdm "$plist"
plutil -replace SUPublicEDKey -string "$key" "$plist"
codesign --force --sign - "$bundle"
codesign --verify --strict --deep "$bundle"
for binary in MacOS/AMDM Resources/nsh/assets/runtime/{node,keyring.node}; do
  lipo "$bundle/Contents/$binary" -verify_arch "$cpu"
done
test "$("$bundle/Contents/Resources/nsh/assets/runtime/node" -p 'process.arch')" = "$arch"
out="$PWD/dist/release"
mkdir -p "$out"
base="AMDM-$version-$arch-mac"
if [[ $cpu == arm64 ]]; then cpu=aarch64; fi
# All three formats must contain the same signed bundle, including for NSH deltas.
COPYFILE_DISABLE=1 tar -czf "$out/AMDM-$version-macos-$cpu.tar.gz" -C dist/nsh AMDM.app
ditto -c -k --keepParent "$bundle" "$out/$base.zip"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/disk"
ditto -xk "$out/$base.zip" "$stage/disk"
codesign --verify --strict --deep "$stage/disk/AMDM.app"
ln -s /Applications "$stage/disk/Applications"
hdiutil create -quiet -fs HFS+ -format UDZO -volname "AMDM $version" -srcfolder "$stage/disk" "$out/$base.dmg"
hdiutil verify -quiet "$out/$base.dmg"
