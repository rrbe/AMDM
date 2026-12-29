# AMDM Desktop Preview for macOS

NSH hosts the desktop React renderer in WKWebView. A bundled Node process
runs the desktop IPC handlers, stores, SSH tunnels, import and serialization
workers, and Mongosh. The desktop preload defines the renderer API. An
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
on PATH, Xcode command-line tools, Rust and an official Node distribution for
the target architecture. The build copies the running Node executable and its
distribution license. From this worktree's root, run

```sh
pnpm install --frozen-lockfile
pnpm build
node prototypes/nsh-webview/build.mjs
pnpm exec tsc -p out/nsh
node --test prototypes/nsh-webview/smoke.test.mjs
open "dist/nsh/AMDM Desktop Preview.app"
```

The build stages the project in `out/nsh` and places the ad hoc signed app
and ZIP in `dist/nsh`. For an existing build, only the final command is needed.
The preview is for local testing.

## Verification

The smoke tests copy the packaged runtime outside the repository and use
isolated profiles. They check request authentication, an SSH tunnel to a
local MongoDB instance, file import, a Mongosh query, ordered result export,
connection transfer, shutdown and profile persistence. Tests supply picker
paths over the host pipe and use a disposable key provider for the credential
round trip.

The macOS comparison used AMDM 26.12.3, Electron 44.9.1, Node 26.15.1 and
NSH 0.11.1 on Apple silicon. Both ZIPs used `ditto -c -k --keepParent`.
App sizes sum logical file sizes.

| Artifact |   Electron |        NSH | Reduction |
| -------- | ---------: | ---------: | --------: |
| App      | 329.34 MiB | 190.55 MiB |     42.1% |
| ZIP      | 130.81 MiB |  59.54 MiB |     54.5% |

## Updates

This preview keeps updates disabled until a dedicated NSH feed is configured.
For a release, set `updater.url` to the HTTPS manifest location and
`updater.publicKey` to its verification key in `nsh.json` before building.
Increment the app version and build for each release. Use the macOS update
archive created by `nsh package` with `nsh update-manifest`, and publish the
archive, `latest.json` and `latest.json.sig` together. Keep the signing key
outside the project. NSH handles the update prompt and installation.
