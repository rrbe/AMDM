#!/usr/bin/env bash
set -euo pipefail

# Use the prebuilt host independently of the runner's Rust toolchain.
node_bin=$(command -v node)
nsh_bin=$(command -v nsh)
git_bin=$(command -v git)
# Intel Mac runners put Homebrew Cargo alongside Git in /usr/local/bin.
if [[ "$RUNNER_OS" == macOS ]]; then git_bin=/usr/bin/git; fi
tools="${node_bin%/*}:${nsh_bin%/*}:${git_bin%/*}"
if [[ "$RUNNER_OS" == Windows ]]; then
  export MSYS2_ENV_CONV_EXCL=NSH_UPDATE_PUBLIC_KEY
  # Packaging uses the Windows tar.exe for ZIP archives.
  tools="$tools:$(cygpath -u "$SYSTEMROOT")/System32"
fi
export PATH="$tools:/usr/bin:/bin:/usr/sbin:/sbin"
exec node "$@"
