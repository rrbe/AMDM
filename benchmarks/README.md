# Performance benchmarks

These scripts are reusable measurement tools for performance work. Keep raw
samples, compare equivalent native builds on the same machine, and change one
variable at a time. ESM/CJS is one possible comparison, not a built-in scenario.

## Commands

```bash
# Install the optional Electron comparison tools.
pnpm install -r --frozen-lockfile
pnpm exec install-electron

# Production build with five complete pnpm build:electron runs.
pnpm bench:build
pnpm bench:build --iterations 10 --output /tmp/amdm-before-build

# Prepare a native packaged app (macOS arm64 example).
pnpm dist:dir --mac --arm64 --config.electronDist=node_modules/electron/dist

# Actual UI behavior: Explorer connection, editor typing, Run button/shortcut,
# JSON/Table results, and Settings in packaged Electron.
pnpm test:e2e

# Runtime: ten launches per cache phase, five subsequent queries per launch.
pnpm bench:runtime
pnpm bench:runtime --iterations 20 --warm-queries 10 --output /tmp/amdm-after-runtime

# Measure another already-built artifact; --app names the executable.
pnpm bench:runtime --app /path/to/AMDM.app/Contents/MacOS/AMDM --output /tmp/amdm-before-runtime

# Native quick-search input-to-paint latency, using synthetic pressure data.
pnpm bench:search --iterations 25 --output /tmp/amdm-search
```

`--iterations` and `--warm-queries` accept integers from 1 to 50. Build and runtime
reports default to `dist/benchmarks/build/` and `dist/benchmarks/runtime/`; each run
overwrites that directory's named report/log files. Use different `--output`
directories to preserve before/after results. `pnpm clean` and `dist:prepare`
remove `dist/`, so keep comparison reports outside `dist/` when rebuilding.

On Windows/Linux, build for the host architecture with `pnpm dist:dir
--config.electronDist=node_modules/electron/dist`. Linux needs a graphical
session, or `xvfb-run --auto-servernum pnpm test:e2e` / `pnpm bench:runtime` under
Xvfb. MongoDB uses `mongodb-memory-server` with version 8.2.1 by default for runtime
benchmarks; `MONGOMS_VERSION`, `MONGOMS_DOWNLOAD_DIR`, and `MONGOMS_SYSTEM_BINARY`
can select the version/cache/local binary. Replica sets run as local processes.

### Desktop comparison

On macOS arm64, prepare both apps before measuring. See the
[NSH build prerequisites](../prototypes/nsh-webview/README.md#build-and-run).
Keep the windows visible on the same display and check the reported viewport
and device scale before comparing results.

```bash
pnpm install -r --frozen-lockfile
pnpm exec install-electron
pnpm prepare:sparkle
pnpm build:electron
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm package:dir --mac --arm64
pnpm build:nsh
pnpm bench:desktop --host nsh --iterations 10
pnpm bench:desktop --host electron --iterations 10
```

The command accepts 1–25 iterations and writes raw samples and a summary to
`dist/benchmarks/desktop-<host>` or `--output`. Electron uses its packaged
executable. NSH runs a temporary test host with a copy of the packaged Node
runtime and web assets. Each run uses an isolated profile and a local replica
set with 200 documents containing nested data and 40 string fields.

The first query is a single sample. Warm queries measure the time to receive
50 documents through the desktop API. The shared scenario also enters a query
in the editor, clicks Run and cycles through Tree, JSON and Table. It scrolls
to the last cell and back on each cycle, recording mounted cells. View and
scroll samples exclude the first cycle and end one animation frame after
the expected content appears in the DOM. Synthetic DOM input measures
interaction timing, excluding device latency. Use separate measurements
for physical display frames, startup and memory.

## Measurements and reports

- **Build:** elapsed time of the complete `pnpm build:electron` command, including pnpm
  startup and both Electron Vite and mongosh bundling. Output JS/CSS byte sizes
  and one log per build are recorded. It does not measure packaging/compression.
- **Startup:** process creation until the initial Renderer UI and preload bridge
  are ready. This is not full editor/autocomplete readiness.
- **First query:** Renderer IPC request until the returned result, including
  lazy mongosh loading, database evaluation, and serialization. Application-side
  elapsed time is also retained in the raw samples.
- **Subsequent queries:** repeated identical requests in the same process;
  summaries use the median of each launch's subsequent queries.
- **Compile cache:** fresh cache for each measured launch, followed by launches
  that reuse the persisted cache from the first fresh-cache sample. One extra
  warm-up launch is excluded. Fresh V8 cache does not clear OS file caches.

The runtime fixture is 200 indexed documents with 40 scalar fields and nested
values; each cursor query returns 50 documents. Every sample checks the result
count, canonical BSON values, truncation, worker startup, and runtime errors.
Profiles and compile caches are temporary and removed after the run. Debugging
is enabled consistently; compare reports collected with the same harness.

Both scripts write `report.json` and `report.md` with median, p95, min/max, sample
count, commit/working-tree state, platform, architecture, CPU, and Node metadata.
Runtime additionally records the measured `app.asar` SHA-256 and application/
Electron/Node versions, so an external artifact is not confused with the source
checkout. `samples.json` preserves progress if runtime sampling fails. Timings
have no fixed pass/fail threshold; correctness failures stop the benchmark.

This initial suite does not measure result painting, view switching, scrolling,
memory growth, or long-running database workloads. A faster IPC result is not
evidence of faster table interaction.

## Extending it

### Quick Search

`bench:search` creates an isolated profile with 1,000 saved queries and 1,000
history entries. Main-process IPC fixtures provide 10,000 collection names and
empty execution results; the script creates 100 Query tabs and 800 Data tabs
through Electron UI actions. Searchable code totals about 20 million characters.
It does not connect to a real database or measure MongoDB/Shell execution speed.

Measurements start at native keyboard/input event timestamps and finish after
the updated UI has a paint opportunity. Literal, typo, and no-match inputs are
alternated across repeated panel openings. Reports include raw samples, median,
p95, maximum, mounted option counts, Renderer long tasks, machine metadata, and
the packaged app.asar checksum. Light/dark screenshots and single-group scrolling
are retained with the report. Closing and reopening uses the same cold search
worker lifecycle each time. The small, frequently used search UI is available
with the workspace; matching/index code still starts on demand in its worker.

This feature has explicit acceptance budgets: opening p95 ≤100ms and input to
updated results p95 ≤150ms on this fixture. The script fails if either is exceeded;
these are local acceptance targets, not a promise for every machine or unlimited
code size. `--iterations` accepts 5–50; keep comparison reports outside `dist/`
when rebuilding. The existing build/runtime suites retain their timing-only
reporting behavior.

`test/e2e/quick-search.test.mjs` separately verifies navigation against a real
MongoDB fixture, query loading without execution, result ownership, grouped
history, focus restoration, worker cleanup, and the inline failure path.

- Change the fixture and query in `runtime.mjs` to measure another database or
  serialization path; retain bounded results and correctness assertions.
- Add UI timing scenarios using `test/helpers/packagedElectron.mjs`. It provides
  native artifact discovery, isolated-profile launch, CDP attachment, DOM waits,
  real mouse input, graceful quit, and bounded process cleanup. The E2E in
  `test/e2e/shell.test.mjs` demonstrates editor keyboard input and result views.
- For rendering work, time real UI actions through animation frames, and record
  mounted cell/DOM counts, viewport, fixture shape, and build mode. Use the same
  before/after data and settings. Keep these measurements separate from IPC
  query duration.

The daily/manual workflow runs three build iterations and three launches per
cache phase, saving JSON, Markdown, logs, and E2E screenshots as artifacts. Use more local samples for
optimization decisions; runner timings from different machines are not paired
before/after evidence.
