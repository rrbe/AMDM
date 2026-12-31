#!/bin/bash
set -euo pipefail
mkdir previous
previous=$(gh api --paginate 'repos/rrbe/AMDM/releases?per_page=100' --jq '.[]|select(.draft==false and .prerelease==false and any(.assets[];.name=="latest.json.sig"))|.tag_name' | { grep -vxF "$RELEASE_TAG" || true; } | sort -Vr | sed -n '1p')
if [[ -n $previous ]]; then
  gh release download "$previous" -R rrbe/AMDM -D previous -p '*-macos-*.tar.gz' -p '*-windows-x86_64.zip' -p '*-linux-x86_64.tar.gz'
  test "$(ls previous | wc -l)" -eq 4
fi
