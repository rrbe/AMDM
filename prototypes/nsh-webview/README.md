# AMDM

NSH hosts the desktop React renderer in WKWebView on macOS, WebView2 on Windows and WebKitGTK on Linux. A bundled Node process
runs the desktop IPC handlers, stores, SSH tunnels, import and serialization
workers, and Mongosh. The Node build resolves
`#desktop` to the NSH adapter, and Vite builds the renderer directly. An
authenticated loopback service carries requests and window events. NSH owns
the window controls, settings window, native file pickers and quit prompt.

**Use a test database.** Database writes take effect immediately. The desktop app
keeps connections, history, saved queries and preferences in its own profile.

| Platform | Profile | Credential key |
| --- | --- | --- |
| macOS | `~/Library/Application Support/amdm` | Keychain |
| Windows | `%APPDATA%\AMDM Preview` | Credential Manager |
| Linux | `$XDG_CONFIG_HOME/AMDM Preview` or `~/.config/AMDM Preview` | Secret Service |

On macOS, startup reuses the Electron profile and converts stored credentials through Keychain. The original encrypted file is retained as `connections.electron.json`. If only the preview profile has data, AMDM continues using it.

On Windows and Linux the installer and AppImage include a migration helper that
runs on the first upgrade when an Electron profile exists and the NSH profile
directory is absent. The helper uses Electron 44.9.1 safeStorage inside a dedicated
process to re-encrypt the four connection secret fields using the NSH credential
store. It stages the new profile before renaming it into place and leaves the
source files intact. Portable builds and NSH self-updates contain only the NSH app.

To transfer credentials between profiles, export an AMDM backup with secrets and a passphrase
from the previous installation before replacing it, then import it in NSH. Keep the backup and passphrase private. The Linux desktop needs a
running Secret Service to store credentials.

## Build and run

Use the [NSH CLI 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1)
on PATH or in `out/nsh-tools/nsh/bin`. Use Xcode command-line tools on
macOS, WebView2 on Windows, and GTK 4 with WebKitGTK 6 on Linux.
Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm dev:nsh
```

This starts the native host with the current Node executable. Restart the
command after source edits to refresh the staged files in `out/nsh-dev`.
The default `pnpm dev` uses this same host.

## Package and test

Use an official standalone Node distribution for the target architecture.
Packaging copies the current executable and its license into the app.
For example, with fnm and Node 26.15.1 installed, run
`fnm exec --using 26.15.1 pnpm build:nsh` if your default Node uses a shared
library. The NSH CLI can produce a smaller runner with a Rust toolchain.

```sh
pnpm build:nsh
pnpm exec tsc -p out/nsh
pnpm test:nsh
open "dist/nsh/AMDM.app"
```

The build stages the project in `out/nsh` and places the desktop under
`dist/nsh`. The `open` command above launches the ad hoc signed macOS app.
Windows and Linux builds contain the application directory for that host.

## Verification

The smoke tests copy the packaged runtime outside the repository and use
isolated profiles. They check request authentication, an SSH tunnel to a
local MongoDB instance, file import, a Mongosh query, ordered result export,
connection transfer, update settings, shutdown and profile persistence. Tests supply picker
paths over the host pipe and use a disposable key provider for the credential
round trip.

Keep the desktop unlocked and the window visible during the UI test.
WKWebView can suspend animation frames while the screen is locked.
The UI test runs the packaged renderer and Node runtime in an isolated NSH
test host. It checks the dark editor, Explorer navigation, a query entered in
CodeMirror, result views, scrolling, pagination and opening the settings window.
See the [desktop benchmark](../../benchmarks/README.md#desktop-interactions) for repeated measurements.

## Updates

The build reads its version from `package.json`. Setting `NSH_UPDATE_PUBLIC_KEY`
enables signed updates from `rrbe/AMDM` GitHub Releases. Local builds without
a key keep checks disabled. AMDM localizes the prompts and tracks download progress.
NSH verifies and installs the download. Automatic checks run 30 seconds after startup and every
six hours when enabled.

To enable the NSH release channel, generate a dedicated key pair outside
the checkout with `nsh keygen update`. Store the contents of `update.pub` in
the GitHub Actions repository variable `NSH_UPDATE_PUBLIC_KEY` and the
contents of `update.secret` in the secret `NSH_UPDATE_PRIVATE_KEY`. Keep a
secure backup of the key pair for subsequent releases.

The [release jobs](../../docs/development.md#update-artifacts) also require the original
`SPARKLE_ED_PRIVATE_KEY` GitHub secret for the Apple Silicon and Intel migration
feeds. CI exercises NSH signing with disposable keys.
