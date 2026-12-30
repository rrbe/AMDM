# Renderer Development Constraints

## State management

`useAppStore.ts` composes one Zustand store. Keep actions and backend calls in their owning slices under `store/`. Workspace owns tabs, execution owns query and page lifetimes, and catalog owns metadata for the current connection session. Explorer and Quick Search share the data model in `lib/catalogRows.ts`. Bind UI handlers in Explorer. Asynchronous actions should write errors into displayable state instead of throwing them into the React render path.

Capture the originating tab and result before starting a document mutation. Refresh only if that result and session are still current when the write completes. A user can switch focus while the request is in flight.

## Result data and view state

IPC pages arrive as arrays. Scroll and load-all retain the original batches in `ResultPages`. Use `resultRows`, iteration and `.at()` to read either representation. Treat each page as immutable so field discovery and JSON line indexes can reuse it. Materialize a full array only for an explicit operation that needs one.

Each `ResultTab` owns its selected view, Console visibility and grid position. Keep high-frequency grid measurements in its view state. View filters and sorting change presentation. Editing, copying and exporting use the corresponding source documents.

## Notifications and selectors

Global notifications use the bounded `notifications` queue in the store. Producers must report a non-cancelled, user-relevant asynchronous failure exactly once, with a stable `source` and `dedupeKey` when it can repeat. Keep contextual details in their owning result, form, or progress UI as well; the toast is the attention layer, not the only error record. Do not notify for expected cancellation, inline validation, owner cleanup, or best-effort background decoration such as autocomplete sampling. Classify timeout/network/auth failures in main and carry the stable failure kind over IPC instead of parsing localized or driver-generated messages in Renderer.

Display dates using the application's time zone in every result view and preview. Copy, export, and edit use the UTC source value. In JSON and structured Console output, copying a complete BSON Date token yields its UTC value. Partial selections and plain output preserve the selected characters. Determine BSON types from source EJSON.

Zustand selectors must return stable references:

- Update `Set`, arrays, and nested records immutably.
- Preserve references for unchanged branches to avoid unrelated component renders.
- Do not create non-memoized object or array literals inside selectors.

## Shell editor

Keep CodeMirror's JavaScript parser for syntax and local scopes. Shell semantic colors layer over it; completion uses Mongosh's official declarations from `@mongosh/shell-api/api`, augmented with live collection names and AMDM's `driverDb`. `scripts/mongosh-editor-types.mjs` resolves declarations at build time, so no Shell runtime enters the Renderer. Restart the development server after editing this generator.

Keep editor analysis off the interactive path. Diagnostics use the loaded catalog for the selected connection and database. An unloaded catalog cannot establish that a collection is missing. Warnings allow writes to new collections. Analysis must never execute code or fetch metadata. Discard stale diagnostics after edits, catalog updates, or context switches.

## UI validation

Validate desktop interactions in the NSH WebView. Run `pnpm build` and `pnpm test:packaged`. Use the native WebView inspector or the isolated NSH test host to check computed styles, events, focus, scrolling and state.

Use screenshots only for final visual judgments such as color, spacing, radius, and shadow. They do not replace interaction and computed-style validation.

### Desktop regression checks

Oxlint checks direct access to localStorage, BroadcastChannel and navigator.clipboard in Renderer TypeScript. The file exceptions in .oxlintrc.json identify current callers, including legacy search history and palette preview. Remove their exceptions as each caller moves to the desktop bridge. A new feature should reuse profile storage, window messages or the existing clipboard functions.

For an interaction regression, reproduce the failure with the affected host and retain the smallest check that catches it. Run the same scenario after the fix. The desktop scenario checks result page restoration, selection movement and Quick Search focus. On macOS it also follows the Table copy submenu through Query selection replacement and undo using an in-memory clipboard. The Chrome shell test exercises keyboard paste with browser clipboard permissions. For OS menu routing or clipboard permissions, also try physical keys in the packaged app with a disposable profile.
