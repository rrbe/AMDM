# AMDM Desktop Preview

NSH hosts the desktop React renderer in WKWebView on macOS, WebView2 on Windows and WebKitGTK on Linux. A bundled Node process
runs the desktop IPC handlers, stores, SSH tunnels, import and serialization
workers, and Mongosh. Both hosts use the same renderer API factory. The Node build resolves
`#desktop` to the NSH adapter, and Vite builds the renderer directly. An
authenticated loopback service carries requests and window events. NSH owns
the window controls, settings window, native file pickers and quit prompt.

**Use a test database.** Database writes take effect immediately. The preview
keeps connections, history, saved queries and preferences in its own profile.

| Platform | Profile | Credential key |
| --- | --- | --- |
| macOS | `~/Library/Application Support/AMDM Preview` | Keychain |
| Windows | `%APPDATA%\AMDM Preview` | Credential Manager |
| Linux | `$XDG_CONFIG_HOME/AMDM Preview` or `~/.config/AMDM Preview` | Secret Service |

To transfer credentials, export an AMDM backup with secrets and a passphrase
from Electron and import it in NSH. The two hosts use separate encryption
keys. Keep the backup and passphrase private. The Linux desktop needs a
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
open "dist/nsh/AMDM Desktop Preview.app"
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
See the [desktop benchmark](../../benchmarks/README.md#desktop-comparison)
for repeated measurements on both hosts.

With both packaged apps available, run `pnpm test:packaged --nsh` to open the
same temporary profile in sequence. Electron writes settings, a passwordless
connection, saved queries, history and a Schema draft. WKWebView reads them
through the NSH bridge and the test compares all five values. It also exports a
password-protected backup, verifies the redacted preview and checks that NSH
can use the imported test password. Only disposable profiles and keys are used.

The macOS comparison used AMDM 26.12.3, Electron 44.9.1, Node 26.15.1 and
NSH 0.11.1 with a tailored runner on Apple silicon. Both ZIPs used `ditto -c -k --keepParent`.
App sizes sum logical file sizes.

| Artifact |   Electron |        NSH | Reduction |
| -------- | ---------: | ---------: | --------: |
| App      | 327.76 MiB | 183.66 MiB |     44.0% |
| ZIP      | 130.45 MiB |  58.81 MiB |     54.9% |

## Updates

The build reads its version from `package.json`. Setting `NSH_UPDATE_PUBLIC_KEY`
enables signed updates from `rrbe/AMDM` GitHub Releases. Local builds without
a key keep checks disabled. NSH handles the prompt, download, verification
and installation. Automatic checks run 30 seconds after startup and every
six hours when enabled.

To enable the NSH release channel, generate a dedicated key pair outside
the checkout with `nsh keygen update`. Store the contents of `update.pub` in
the GitHub Actions repository variable `NSH_UPDATE_PUBLIC_KEY` and the
contents of `update.secret` in the secret `NSH_UPDATE_PRIVATE_KEY`. Keep a
secure backup of the key pair for subsequent releases.

On a version tag, the release workflow packages the macOS arm64, Windows x64
and Linux x64 archives when the public key is configured. The publishing
job signs a single `latest.json` and uploads it with `latest.json.sig` and
the archives. The original installers and Sparkle appcasts are built alongside
them. Pull requests exercise signing with disposable keys.
