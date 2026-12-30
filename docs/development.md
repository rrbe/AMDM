# Development, Testing, and Packaging

## Package management

- Use pnpm exclusively; `package.json#packageManager` pins the version.
- `pnpm-workspace.yaml` uses a hoisted layout for native dependencies.
- pnpm v12 blocks dependency build scripts by default. When adding a package that compiles native code or downloads a binary, review and update `allowBuilds`.
- Documentation must reference scripts that exist in the current `package.json#scripts`. Check Markdown and workflows whenever a script is added, renamed, or removed.

## Linting and formatting

Run `pnpm hooks:install` once after installing dependencies to set the repository's
Git hooks path to `.githooks`. The pre-commit hook runs `pnpm check:staged` on staged
JavaScript and TypeScript files. CI runs `pnpm lint` and `pnpm format:check` across
the project. Both checks block on Oxlint warnings or Oxfmt differences.

Use `pnpm exec oxfmt --write <path>` to format a file or directory before staging.
Run `pnpm format` to format all JavaScript and TypeScript files. The Shell editor
uses Prettier standalone in the Renderer.

The [input rules](../scripts/oxlint/input.mjs) enforce disabled spellchecking and
autocorrection. Prefer the shared `Input` component. Set `autoCorrect="off"` on
native text inputs and textareas. JSX inherits `spellcheck="false"` from the HTML
root.

## NSH desktop

Run `pnpm install --frozen-lockfile` to install the desktop and Web dependencies. The default `pnpm dev` and `pnpm build` scripts use NSH on macOS, Linux and Windows. See the [NSH guide](../prototypes/nsh-webview/README.md) for prerequisites, `pnpm build:nsh` and `pnpm test:nsh`. See the [desktop benchmark](../benchmarks/README.md#desktop-interactions) for query, view and scroll measurements.

## Running tests locally

Use the [validation table](#validation-by-change-type) to select checks. Test files are outside the application tsconfig. When running a single integration file that uses Mongosh, build the runtime first because direct Vitest invocations skip the package pre-script:

```bash
pnpm build:mongosh-runtime
pnpm exec vitest run test/integration/shellPaging.test.ts
```

Integration tests reuse a cached `mongod` or download it on first use. Tests that exercise worker-backed code without built workers use the inline implementation.

Run `pnpm build` followed by `pnpm test:packaged` to exercise an isolated copy of the desktop runtime and the native NSH WebView. Keep the desktop visible during interaction tests.

Run `pnpm build:web` as well before `pnpm test:e2e`. The browser suite uses installed Chrome in headless mode with temporary profiles. Desktop scenarios run against the packaged Node service with a disposable credential key. Web scenarios launch the built Web server.

[CI](../.github/workflows/ci.yml) checks pull requests and master. [Daily checks](../.github/workflows/daily.yml) run cross-platform regression and can be triggered with `gh workflow run daily.yml --ref <branch>`.

## Local macOS installation

`pnpm install:mac` builds for the current architecture, replaces `/Applications/AMDM.app` and opens it. Export connections with a passphrase before replacing an installation that uses a different profile.

## Main-process dependency packaging

`prototypes/nsh-webview/build.mjs` bundles the Node service, workers and WebView assets into `out/nsh/runtime`. It copies the standalone Node executable and the platform-specific keyring binding. Verify their architecture in the packaged app under `dist/nsh` and run the packaged tests after changing dependencies.

`pnpm build:mongosh-runtime` manually rebuilds `out/main/mongosh-runtime.mjs` as an ESM bundle. Its `createRequire` banner supports dynamic Node built-in imports in the official CommonJS dependencies. Because the official Compass provider rejects explicit new connections such as `new Mongo(uri)`, the build excludes its unreachable connection/OIDC/SSH stack. The desktop and Web builds supply their own runtime output directories. Integration tests build the runtime through their pre-script.

## Update artifacts

Each release publishes NSH archives for macOS arm64, Windows x64 and Linux x64. With the [update keys](../prototypes/nsh-webview/README.md#updates) configured, the publishing job also signs and uploads `latest.json` and `latest.json.sig`. The manifest must cover all three archives.

## Release notes and changelog

The tag-triggered Release workflow generates notes from Git commit subjects between
published release tags, including direct master commits and commits merged through
PRs. Merge commits and version/changelog bookkeeping are excluded. `feat`, `fix`,
and `perf` are grouped separately; all other subjects remain under other updates.
Release entries are translated in `docs/release-notes/translations.json`, keyed by the
commit summary after removing the Conventional Commit type (scope and breaking-change
markers are retained). Each entry must contain reviewed `en` and `zh` text. Before
releasing, add translations for every new entry; the notes job fails on missing
translations. Commit language does not determine the displayed language.

The generator writes English and Chinese changelogs and a Chinese GitHub Release body. Dates follow tagged commits. Stable versions include changes from prereleases.

After publishing succeeds, a serialized job rebuilds both changelogs from all
published releases and commits them to master. Unpublished/draft releases do not
appear. A failed changelog job can be rerun without rebuilding or republishing the
installers. Branch rules must allow the workflow token to push this docs commit;
the job uses normal pushes and rebases over concurrent master commits. The
workflow token's push does not recursively trigger another workflow run.

To regenerate locally with the GitHub CLI authenticated and all tags available:

```bash
gh api --paginate --slurp 'repos/rrbe/AMDM/releases?per_page=100' > /tmp/amdm-releases.json
node scripts/generate-release-notes.mjs --releases /tmp/amdm-releases.json --changelog CHANGELOG.md --changelog-cn CHANGELOG_CN.md
# Preview a tagged release and its Chinese body:
node scripts/generate-release-notes.mjs --releases /tmp/amdm-releases.json --tag v26.9.2 --output /tmp/amdm-release-notes
```

Both changelogs are generated. Update the translation catalog before release;
do not edit generated Markdown directly. GitHub Releases remain Chinese and do
not switch with the app language. The first entry includes all commits reachable
from the first published tag.

## Validation by change type

| Change                           | Local validation                                                     |
| -------------------------------- | -------------------------------------------------------------------- |
| Documentation                    | Link/reference checks and `git diff --check`                         |
| GitHub Actions workflows          | `actionlint` and `git diff --check`                                  |
| TypeScript or UI logic            | `pnpm typecheck` and affected unit/contract test files                |
| MongoDB behavior, writes, or IPC  | The above plus relevant integration test files                       |
| Dependencies or build configuration | Production build for the affected target                            |
| Desktop main/preload/worker runtime or packaging | Build, package for the target architecture, and run `pnpm test:packaged`. Inspect the artifact for changed main-process dependencies. |
| Renderer interaction or styling   | Affected checks and [NSH UI validation](renderer.md#ui-validation) for complex interactions or observed regressions |

## Internal Web edition

`pnpm dev:web` starts the shared Renderer and the Web RPC adapter with HMR.
`pnpm build:web` builds the browser client, Node server, serializer worker, and
isolated mongosh runtime; `pnpm start:web` starts that server.
`pnpm test:web` launches the compiled server against MongoDB from an isolated
working directory and checks HTTP, pagination, workers, and shutdown. See
[AMDM Web](web.md) for SSO, persistence, capabilities, and deployment.
