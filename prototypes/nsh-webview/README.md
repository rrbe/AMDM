# AMDM Desktop Preview for macOS

NSH hosts the desktop React renderer in WKWebView. A bundled Node process
runs the desktop IPC handlers, stores, SSH tunnels, import and serialization
workers, and Mongosh. Both hosts use the same renderer API factory. The Node build resolves
`#desktop` to the NSH adapter, and Vite builds the renderer directly. An
authenticated loopback service carries requests and window events. NSH owns
the window controls, settings window, native file pickers and quit prompt.

**Use a test database.** Database writes take effect immediately. The preview
keeps connections, history, saved queries and preferences in
`~/Library/Application Support/AMDM Preview`, separate from Electron. The Node
process encrypts stored connection secrets with a key held in the macOS login
Keychain under `com.amdm.nsh-preview`. Use the connection export and import
dialogs to transfer connections between editions.

## Build and run

Use the [NSH CLI 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1)
on PATH or in `out/nsh-tools/nsh/bin`, plus Xcode command-line tools. From the
repository root, run

```sh
pnpm install --frozen-lockfile
pnpm dev:nsh
```

This starts the native host with the current Node executable. Restart the
command after source edits to refresh the staged files in `out/nsh-dev`.
The regular `pnpm dev` command starts Electron.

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

The build stages the project in `out/nsh` and places the ad hoc signed app
and ZIP in `dist/nsh`. The preview is for local testing.

## Verification

The smoke tests copy the packaged runtime outside the repository and use
isolated profiles. They check request authentication, an SSH tunnel to a
local MongoDB instance, file import, a Mongosh query, ordered result export,
connection transfer, shutdown and profile persistence. Tests supply picker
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
through the NSH bridge and the test compares all five values. This check
leaves the installed apps' profiles and Keychain items untouched.

The macOS comparison used AMDM 26.12.3, Electron 44.9.1, Node 26.15.1 and
NSH 0.11.1 with a tailored runner on Apple silicon. Both ZIPs used `ditto -c -k --keepParent`.
App sizes sum logical file sizes.

| Artifact |   Electron |        NSH | Reduction |
| -------- | ---------: | ---------: | --------: |
| App      | 329.34 MiB | 183.20 MiB |     44.4% |
| ZIP      | 130.81 MiB |  58.58 MiB |     55.2% |

## Updates

This preview keeps updates disabled until a dedicated NSH feed is configured.
For a release, set `updater.url` to the HTTPS manifest location and
`updater.publicKey` to its verification key in `nsh.json` before building.
Increment the app version and build for each release. Use the macOS update
archive created by `nsh package` with `nsh update-manifest`, and publish the
archive, `latest.json` and `latest.json.sig` together. Keep the signing key
outside the project. NSH handles the update prompt and installation.
