# AMDM (Another Mongo Desktop Manager)

[English](./README.md) | [中文](./README_CN.md)

A lean MongoDB desktop client built with NSH, the system WebView and Node.js.

![AMDM light theme with an aggregation query, table results, and collection schema](./docs/screenshots/table-light.png)

<details>
<summary>More screenshots: document tree, dark theme, and visual explain</summary>

**Document tree**

![Nested order document with BSON types and collection details](./docs/screenshots/tree-light.png)

**Dark theme**

![Product document in the dark JSON view](./docs/screenshots/json-dark.png)

**Visual explain**

![Query execution statistics and an indexed execution plan](./docs/screenshots/explain-light.png)

</details>

## Run

Follow the [NSH build instructions](prototypes/nsh-webview/README.md) to install the CLI and standalone Node.js. The desktop app keeps its own profile. Writes to connected databases take effect immediately.

```bash
pnpm install --frozen-lockfile
pnpm dev                             # start NSH, restart after source edits
pnpm typecheck                       # check shared code and renderer types
pnpm test:unit                       # unit and contract tests
pnpm build                           # package the desktop in dist/nsh
pnpm test:nsh                        # run packaged and desktop interaction tests
```

## Features

- Browse databases / collections / indexes / users
- Inline document editing, multi-tab views
- Run queries with the official Mongosh evaluator (`find` / `aggregate` / `runCommand` …)
- Autocomplete, saved queries, and history
- Native import / export for JSON / JSONL / CSV / TSV / XLSX / BSON
- Connection backups, MongoDB URL lists, and client-specific connection transfers
- Tree / JSON / Table / Grid / Chart result views
- Visual explain
- Internal [Web edition](docs/web.md) for browser access

On desktop, right-click the Connections heading or empty space to import/export
connections, or a connection row to export that connection. Choose an AMDM backup,
plain URL list, Compass JSON, Studio 3T URI file, NoSQLBooster URI list, or a Robo 3T
URL for pasting. Passwords are excluded by default; AMDM backups can encrypt the
entire contents. SSH private keys and TLS certificates are referenced by path and
must be moved separately. Standard URLs omit SSH tunnels, names, and colors.

## Installation and updates

Choose your installer from [GitHub Releases](https://github.com/rrbe/AMDM/releases/latest).

| System | Installer |
|---|---|
| macOS 14 or later, Apple Silicon | `arm64-mac.dmg` or `arm64-mac.zip` |
| macOS 14 or later, Intel | `x64-mac.dmg` or `x64-mac.zip` |
| Windows x64 | `AMDM.Setup.*.exe` |
| Linux x64 | `.AppImage` with GTK 4, WebKitGTK 6 and Secret Service |

Electron users can check for updates in Settings. Export a passphrase-protected
connection backup first. Use the installer or AppImage for the first Windows
or Linux upgrade to import the old profile. Existing NSH profiles are preserved.
Import additional connections from a backup. Quit AMDM before replacing it
manually. Extract portable archives to their own writable directory.

Automatic checks download available updates in the background. In Settings,
choose to restart and install or install on quit. To replace an earlier build
of 26.12.4 with the rebuilt package of the same version, install it manually once.

macOS builds use ad-hoc signing and are not notarized. On first launch, select Open Anyway in Privacy & Security or run `xattr -dr com.apple.quarantine /Applications/AMDM.app`.

## License

[GNU GPL v3.0](./LICENSE)
