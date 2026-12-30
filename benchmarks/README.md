# Performance benchmarks

These scripts are reusable measurement tools for performance work. Keep raw
samples, compare equivalent native builds on the same machine, and change one
variable at a time. ESM/CJS is one possible comparison, not a built-in scenario.

## Commands

Follow the [NSH build guide](../prototypes/nsh-webview/README.md) to install the native CLI and standalone Node.js.

```sh
pnpm install --frozen-lockfile
pnpm bench:build --iterations 5
pnpm build
pnpm bench:desktop --iterations 10
```

The build benchmark times the full desktop build script including packaging. It records per-run logs, JS and CSS sizes, timings and machine metadata in `dist/benchmarks/build`. Use `--output` to keep separate runs.

## Desktop interactions

Keep the desktop unlocked and the WebView visible. On Linux use `xvfb-run -a dbus-run-session -- pnpm bench:desktop`.

The command accepts 1–25 iterations and writes raw samples and a summary to
`dist/benchmarks/desktop-nsh` or `--output`. NSH runs a temporary test host with a copy of the packaged Node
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

## Browser measurements

Install Chrome and run `pnpm build` first. These checks use headless Chrome with the packaged desktop service and an isolated profile. Use `pnpm bench:desktop` for native WebView timings.

- `pnpm bench:runtime --iterations 3 --warm-queries 3` records service and browser startup, first-query latency and subsequent queries with fresh and reused Node compile caches. Use `--runtime` to select another packaged runtime directory containing the Node executable and `server.js`.
- `pnpm bench:search --iterations 25` measures opening Quick Search, typing and navigating results. The benchmark supplies synthetic catalog and query responses for 10,000 collections, 100 query tabs, 800 results, 1,000 saved queries and 1,000 history entries. Opening and input-to-paint p95 limits are 100 ms and 150 ms respectively.

Reports go to `dist/benchmarks/runtime` and `dist/benchmarks/search` by default. Use `--output` to preserve a comparison run.

### Desktop PR comparison

The macOS PR job measures the candidate and builds the base commit on the same runner. Compare two saved runs with at least ten iterations each using:

```sh
node benchmarks/compare-desktop.mjs dist/benchmarks/desktop-base dist/benchmarks/desktop-nsh
```

The job summary compares medians and P95 for metrics present in the base. A timing increase exceeding both 20% and 5 ms produces a warning. The first query has only one observation and is excluded. The returnToTable metric starts when switching back to the paged Table result and ends one frame after its rows reappear.

The report also includes sample.motion with frame callback times and selection positions for Tree, JSON and Table. A transition with no positions between 5% and 95% of the distance produces a warning unless reduced motion is enabled. Review the raw samples and repeat on the same machine before attributing a change to the PR. Functional checks such as restored results, focus and selection geometry fail the job.
