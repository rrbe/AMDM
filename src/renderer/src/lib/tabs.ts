/**
 * Pure helpers for the multi-tab query workspace. The store holds `tabs` +
 * `activeTabId`; each tab carries its own editor code, run state, and a strip
 * of result tabs (one per run, capped) so runs are independent and several
 * outcomes can be compared side by side.
 * Keeping the list/label logic here (no store, no React) makes it unit-testable.
 */
import type { ResultPageMode, ResultView, ShellResult } from '@shared/types'
import { createGridViewState, type GridViewState } from './gridLayout'
import type { ResultChartConfig } from './resultChart'
import type { QueryEditorMemory } from './queryUndo'

export type { ResultView }
export const RESULT_VIEW_LABELS = {
  tree: 'Tree',
  json: 'JSON',
  table: 'Table',
  grid: 'Grid'
} as const
export type ResultFoldView = 'json' | 'console' | 'explain'

/** The query that produced a result (refresh / doc-edit target). */
export interface ResultQuery {
  connectionId: string
  database: string
  code: string
}

/** One entry in a tab's result strip: a run outcome plus its paging state. */
export interface ResultTab {
  id: string
  pinned?: boolean
  /** Selected data view for this result tab. */
  resultView?: ResultView
  tableColumnWidths?: Record<string, number>
  chartConfig?: ResultChartConfig
  showConsole?: boolean
  /** Imperative scroll and focus state, scoped to the displayed page. */
  grid: GridViewState
  treeExpandedPaths?: ReadonlySet<string>
  foldedLines?: Partial<Record<ResultFoldView, number[]>>
  /** 1-based run sequence within its query tab (drives the "结果 N" label).
      Monotonic — eviction of old results never renumbers survivors. */
  seq: number
  result: ShellResult
  sessionOwner?: symbol
  /** Local wall-clock time when this result was received. */
  executedAt: number
  /** Query that produced `result`; explicit refresh/doc edits re-run this. */
  query: ResultQuery | null
  /** Page offset of the current result page (0 = first page). */
  skip: number
  pageMode?: ResultPageMode
  pendingPageMode?: ResultPageMode
  pageReadIssue?: { error?: string }
}

/** Upper bound on unpinned results per tab; the oldest is evicted when a new run
    lands because each result can hold a full page of EJSON docs. */
export const MAX_RESULT_TABS = 8

/** State that a destroyed desktop workspace cannot restore. */
export function hasWorkspaceContent(tabs: readonly QueryTab[]): boolean {
  return (
    tabs.length > 1 ||
    tabs.some((tab) => !!tab.code.trim() || tab.results.length > 0 || tab.running)
  )
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/
const DB_MEMBERS = new Set([
  'getCollection',
  'getSiblingDB',
  'getCollectionNames',
  'getCollectionInfos',
  'getName',
  'version',
  'runCommand',
  'adminCommand',
  'aggregate',
  'admin',
  'collection',
  'collections',
  'command',
  'createCollection',
  'createIndex',
  'dropCollection',
  'dropDatabase',
  'indexInformation',
  'listCollections',
  'profilingLevel',
  'removeUser',
  'renameCollection',
  'setProfilingLevel',
  'stats',
  'watch',
  'namespace',
  'databaseName',
  'options',
  'readConcern',
  'writeConcern',
  'readPreference',
  's',
  'client'
])

/** Shell-safe collection reference for generated browse queries. */
export function dbCollRef(collection: string): string {
  return IDENTIFIER.test(collection) && !DB_MEMBERS.has(collection)
    ? `db.${collection}`
    : `db.getCollection(${JSON.stringify(collection)})`
}

/** Shell query for the complete server-side definition of one named index. */
export function indexDetailsQuery(collection: string, indexName: string): string {
  const name = JSON.stringify(indexName)
  return `${dbCollRef(collection)}.getIndexes().filter((index) => index.name === ${name})`
}

export interface QueryTab {
  id: string
  /** Connection this tab executes against. */
  connectionId: string | null
  /** Per-tab active database shown in the workspace breadcrumb. */
  activeDatabase: string
  code: string
  /** Most recent execution first, independent of result tab order and lifetime. */
  executedQueries: string[]
  /** Owned by this tab's lazy editor across mounts. */
  editorMemory: QueryEditorMemory
  /** True while `code` is blank or a programmatic fill (browse seed, loaded
      query) the user hasn't edited. Only pristine tabs may be refilled in
      place; anything the user typed gets a tab of its own. Cleared by the
      editor's onChange (user keystrokes only — external value syncs don't
      fire it), never set back. */
  pristine: boolean
  /** Result strip in display order; unpinned results are capped at MAX_RESULT_TABS. */
  results: ResultTab[]
  /** Focused result tab id (null = nothing has run yet). */
  activeResultId: string | null
  /** Last manually arranged Table columns, retained for this query tab's lifetime. */
  tableColumnOrder: string[]
  visibleFields: string[] | null
  /** Monotonic run counter feeding ResultTab.seq. */
  resultSeq: number
  running: boolean
  /** True after Stop is requested and before the run settles. */
  stopping: boolean
  /** True when the last completed run failed; user-initiated Stop is not a failure. */
  runFailed: boolean
  /** execId of this tab's in-flight run, for Stop / cleanup on close. */
  runningExecId: string | null
}

/** A fresh, empty tab. `id` is injected so callers control id generation. */
export function createTab(id: string, init: Partial<QueryTab> = {}): QueryTab {
  return {
    id,
    connectionId: null,
    activeDatabase: '',
    code: '',
    executedQueries: [],
    editorMemory: { runs: [], next: 0, forward: [] },
    pristine: true,
    results: [],
    activeResultId: null,
    tableColumnOrder: [],
    visibleFields: null,
    resultSeq: 0,
    running: false,
    stopping: false,
    runFailed: false,
    runningExecId: null,
    ...init
  }
}

/** Whether a completed run should leave the query tab's red failure dot on. */
export function isRunFailure(result: ShellResult): boolean {
  return (
    result.kind === 'error' && result.errorName !== 'Aborted' && result.failureKind !== 'cancelled'
  )
}

/**
 * Where a programmatic editor fill (browse-collection seed, saved query or
 * history load) should land without clobbering user work:
 * - `focusId`: a tab already holds exactly this fill — just focus it.
 * - `reuseId`: the active tab is still pristine and has no results — refill it
 *   in place (so clicking through the catalog doesn't spray tabs).
 * - neither: the caller opens a fresh tab.
 */
export function pickFillTarget(
  tabs: QueryTab[],
  activeTabId: string,
  match?: { connectionId: string; database: string; code: string }
): { focusId?: string; reuseId?: string } {
  if (match) {
    const existing = tabs.find(
      (t) =>
        t.connectionId === match.connectionId &&
        t.activeDatabase === match.database &&
        t.code === match.code
    )
    if (existing) return { focusId: existing.id }
  }
  const active = tabs.find((t) => t.id === activeTabId)
  if (
    active?.pristine &&
    !active.running &&
    active.results.length === 0 &&
    (!match || active.connectionId === match.connectionId)
  )
    return { reuseId: active.id }
  return {}
}

/** Immutably patch one tab by id (others keep identity → stable selectors). */
export function patchTab(tabs: QueryTab[], id: string, patch: Partial<QueryTab>): QueryTab[] {
  return tabs.map((t) => (t.id === id ? { ...t, ...patch } : t))
}

/**
 * Which tab id should become active after `closeId` is removed. Returns the
 * left neighbor (else the right) when the closed tab was active; otherwise the
 * current active id is preserved. `undefined` when nothing would remain.
 * Generic over `{ id }` so it serves both query tabs and result tabs.
 */
export function pickActiveAfterClose<T extends { id: string }>(
  tabs: T[],
  activeId: string,
  closeId: string
): string | undefined {
  if (activeId !== closeId) return activeId
  const idx = tabs.findIndex((t) => t.id === closeId)
  const remaining = tabs.filter((t) => t.id !== closeId)
  if (remaining.length === 0) return undefined
  // Prefer the previous tab, falling back to the one that shifts into its place.
  const prev = tabs[idx - 1]
  if (prev && remaining.some((t) => t.id === prev.id)) return prev.id
  return remaining[Math.min(idx, remaining.length - 1)].id
}

// ---------------------------------------------------------------------------
// Result strip helpers — every run appends a result tab; paging/refresh patch
// the focused one in place. All return Partial<QueryTab> for use with patchTab.
// ---------------------------------------------------------------------------

/** The focused result tab of `tab`, or null when nothing has run yet. */
export function activeResult(tab: QueryTab): ResultTab | null {
  return tab.results.find((r) => r.id === tab.activeResultId) ?? null
}

/** Move a tab to another tab's index without replacing its editor or result state. */
export function moveTab<T extends { id: string }>(
  tabs: T[],
  sourceId: string,
  targetId: string
): T[] {
  const from = tabs.findIndex((tab) => tab.id === sourceId)
  const to = tabs.findIndex((tab) => tab.id === targetId)
  if (from < 0 || to < 0 || from === to) return tabs
  const next = [...tabs]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** Append a new run's result as a fresh, focused result tab (evicting the
    oldest unpinned results beyond `max`). */
export function appendResult(
  tab: QueryTab,
  id: string,
  result: ShellResult,
  query: ResultQuery | null,
  max = MAX_RESULT_TABS,
  pageMode?: ResultPageMode,
  sessionOwner?: symbol
): Partial<QueryTab> {
  const seq = tab.resultSeq + 1
  const results: ResultTab[] = [
    ...tab.results,
    {
      id,
      seq,
      result,
      sessionOwner,
      executedAt: Date.now(),
      query,
      skip: 0,
      resultView: 'tree',
      grid: createGridViewState(),
      ...(pageMode && { pageMode })
    }
  ]
  const unpinned = results.filter((entry) => !entry.pinned)
  // Display order can change; eviction still follows the run sequence.
  const evicted = new Set(
    unpinned.sort((a, b) => a.seq - b.seq).slice(0, Math.max(0, unpinned.length - max))
  )
  return {
    results: evicted.size ? results.filter((entry) => !evicted.has(entry)) : results,
    activeResultId: id,
    resultSeq: seq
  }
}

/** Immutably patch one result tab by id (no-op shape when the id is absent —
    e.g. the tab was closed while its page load was in flight). */
export function patchResult(
  tab: QueryTab,
  resultId: string,
  patch: Partial<ResultTab>
): Partial<QueryTab> {
  return {
    results: tab.results.map((r) =>
      r.id === resultId
        ? {
            ...r,
            ...patch,
            treeExpandedPaths:
              patch.treeExpandedPaths ??
              (patch.result && patch.result.data !== r.result.data
                ? undefined
                : r.treeExpandedPaths),
            foldedLines:
              patch.foldedLines ??
              (patch.result && patch.result !== r.result ? undefined : r.foldedLines),
            grid:
              patch.grid ??
              (patch.result && patch.result.data !== r.result.data ? createGridViewState() : r.grid)
          }
        : r
    )
  }
}

/** Close one result tab, moving focus to a neighbor when it was active. */
export function closeResult(tab: QueryTab, resultId: string): Partial<QueryTab> {
  if (tab.results.some((result) => result.id === resultId && result.pinned)) return {}
  const results = tab.results.filter((r) => r.id !== resultId)
  if (results.length === tab.results.length) return {}
  const next = tab.activeResultId
    ? pickActiveAfterClose(tab.results, tab.activeResultId, resultId)
    : undefined
  return { results, activeResultId: next ?? null }
}

/** Short display label for a result tab: target collection (or result kind)
    plus the run sequence, e.g. "orders 3" / "Explain 2" / "结果 1". */
export function resultTabLabel(rt: ResultTab): string {
  if (rt.result.kind === 'explain') return `Explain ${rt.seq}`
  if (rt.result.kind === 'error') return `错误 ${rt.seq}`
  const coll = rt.result.collection
  return coll ? `${coll} ${rt.seq}` : `结果 ${rt.seq}`
}

/** Collection referenced by the tab's Shell code, when it uses a supported db form. */
export function tabCollection(tab: QueryTab): string | null {
  // Order matters: match `getCollection("x")` and `db["x"]` BEFORE the generic
  // `db.<name>` (else `.getCollection` is captured as the name).
  const m =
    /\bdb\s*(?:\.\s*getCollection\(\s*['"]([^'"]+)['"]\s*\)|\[\s*['"]([^'"]+)['"]\s*\]|\.\s*([A-Za-z_$][\w$]*))/.exec(
      tab.code
    )
  const coll = m?.[1] ?? m?.[2] ?? m?.[3]
  const reserved = new Set(['getCollection', 'getSiblingDB', 'runCommand', 'adminCommand'])
  return coll && !reserved.has(coll) ? coll : null
}

/** Short display label for a tab: the targeted collection, else "查询 N". */
export function tabLabel(tab: QueryTab, index: number): string {
  return tabCollection(tab) ?? `查询 ${index + 1}`
}

/** Searchable text shown by the query-tab picker. */
export function tabSearchText(tab: QueryTab, index: number, connectionName?: string): string {
  return [tabLabel(tab, index), connectionName, tab.activeDatabase].filter(Boolean).join('\n')
}

export function matchesTabSearch(filterText: string, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase()
  return !normalized || filterText.toLocaleLowerCase().includes(normalized)
}
