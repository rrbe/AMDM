import type { ResultChartConfig } from '@renderer/lib/resultChart'
import { randomUuid } from '@renderer/lib/randomUuid'
import {
  activeResult,
  closeResult,
  createTab,
  dbCollRef,
  indexDetailsQuery,
  moveTab,
  patchResult,
  patchTab,
  pickFillTarget,
  type QueryTab,
  type ResultTab,
  type ResultView,
  type ResultFoldView
} from '@renderer/lib/tabs'
import { appNotice, errMessage, tr } from './notices'
import type { StoreSlice, SetAppState, GetAppState } from './useAppStore'

/** The focused tab. Always defined — the store guarantees ≥1 tab exists; the
    `?? tabs[0]` is just a belt-and-suspenders for a stale activeTabId. */
export function getActiveTab(s: { tabs: QueryTab[]; activeTabId: string }): QueryTab {
  return s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0]
}

/** The active tab's focused result tab (null = nothing has run yet). */
export function getActiveResult(s: { tabs: QueryTab[]; activeTabId: string }): ResultTab | null {
  return activeResult(getActiveTab(s))
}

/** Apply a result-strip patch (append/patch/close) to one tab by id, reading
    the tab's CURRENT state inside `set` so concurrent runs don't clobber. */
export function patchTabResults(
  s: { tabs: QueryTab[] },
  tabId: string,
  make: (tab: QueryTab) => Partial<QueryTab>
): { tabs: QueryTab[] } | Record<string, never> {
  const tab = s.tabs.find((t) => t.id === tabId)
  if (!tab) return {}
  return { tabs: patchTab(s.tabs, tabId, make(tab)) }
}

/** The tab present at first render (so init can point activeTabId at it). */
const INITIAL_TAB = createTab(randomUuid())

export interface WorkspaceSlice {
  activeConnectionId: string | null

  /** Open query tabs; each carries its own code/db/run state plus a strip of
      result tabs (one per run, capped — see lib/tabs MAX_RESULT_TABS). */
  tabs: QueryTab[]
  /** Id of the focused tab (always references an existing tab; ≥1 tab exists). */
  activeTabId: string

  setActiveConnection(id: string | null): void

  /** Open a new empty query tab and focus it. */
  newTab(afterId?: string): void
  /** Copy a tab's query and connection into a new tab beside it. */
  duplicateTab(id: string): void
  /** Focus an existing tab. */
  setActiveTab(id: string): void
  moveQueryTab(sourceId: string, targetId: string): void
  /** Close a tab (aborts its run if any); always leaves ≥1 tab open. */
  closeTab(id: string): void
  /** Close several tabs in one update, aborting any running queries. */
  closeTabs(ids: string[]): void

  // ---- actions: result tabs (operate on the active query tab) ----
  /** Focus one of the active tab's result tabs. */
  setActiveResultTab(id: string, queryTabId?: string): void
  moveResultTab(sourceId: string, targetId: string): void
  setResultTabPinned(id: string, pinned: boolean): void
  /** Close one of the active tab's result tabs. */
  closeResultTab(id: string): void

  // ---- actions: shell (operate on the active tab) ----
  setCode(code: string): void
  formatCode(): Promise<void>
  setActiveDatabase(db: string): void
  setResultView(view: ResultView): void
  setResultConsole(show: boolean): void
  setResultChartConfig(config: ResultChartConfig): void
  setTreeExpandedPaths(paths: ReadonlySet<string>): void
  setResultFoldedLines(view: ResultFoldView, lines: number[]): void
  setVisibleFields(fields: string[] | null): void
  setTableColumnWidths(resultId: string, widths: Record<string, number>): void
  setTableColumnOrder(order: string[]): void
  /** Browse a collection from the explorer: run a bounded newest-first query
      on first fill; focus an identical browse tab without re-running it. */
  browseCollection(db: string, coll: string): void
  /** Open and run a query for one index's complete server-side definition. */
  inspectIndex(db: string, coll: string, indexName: string): void

  /** Load a query/history snippet into its connection-bound editor (never auto-runs). */
  applyQuery(code: string, database?: string, connectionId?: string): void
}

function openCatalogQuery(
  set: SetAppState,
  get: GetAppState,
  database: string,
  code: string
): void {
  const state = get()
  const { connectionId } = getActiveTab(state)
  if (!connectionId) return
  const { focusId, reuseId } = pickFillTarget(state.tabs, state.activeTabId, {
    connectionId,
    database,
    code
  })
  if (focusId) {
    set({ activeTabId: focusId })
    return
  }
  if (reuseId) {
    set({ tabs: patchTab(state.tabs, reuseId, { activeDatabase: database, code }) })
  } else {
    const tab = createTab(randomUuid(), { connectionId, activeDatabase: database, code })
    set({ tabs: [...state.tabs, tab], activeTabId: tab.id })
  }
  void get().runShell()
}

export const createWorkspaceSlice: StoreSlice<WorkspaceSlice> = (set, get) => ({
  activeConnectionId: null,

  tabs: [INITIAL_TAB],
  activeTabId: INITIAL_TAB.id,

  setActiveConnection(id) {
    if (id === null) {
      set({ activeConnectionId: null })
      return
    }
    set((s) => {
      const active = getActiveTab(s)
      if (active.connectionId === id) return { activeConnectionId: id }
      const existing = s.tabs.find((tab) => tab.connectionId === id)
      if (existing) return { activeConnectionId: id, activeTabId: existing.id }
      if (active.connectionId === null && active.pristine && active.results.length === 0) {
        return {
          activeConnectionId: id,
          tabs: patchTab(s.tabs, active.id, { connectionId: id })
        }
      }
      const tab = createTab(randomUuid(), { connectionId: id })
      return { activeConnectionId: id, tabs: [...s.tabs, tab], activeTabId: tab.id }
    })
  },

  newTab(afterId) {
    set((s) => {
      const index = afterId ? s.tabs.findIndex((item) => item.id === afterId) : -1
      const connectionId = index < 0 ? s.activeConnectionId : s.tabs[index].connectionId
      const tab = createTab(randomUuid(), { connectionId })
      const tabs = [...s.tabs]
      tabs.splice(index < 0 ? tabs.length : index + 1, 0, tab)
      return { tabs, activeTabId: tab.id, activeConnectionId: connectionId }
    })
  },

  duplicateTab(id) {
    set((s) => {
      const index = s.tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return s
      const source = s.tabs[index]
      const tab = createTab(randomUuid(), {
        connectionId: source.connectionId,
        activeDatabase: source.activeDatabase,
        code: source.code,
        pristine: !source.code.trim()
      })
      const tabs = [...s.tabs]
      tabs.splice(index + 1, 0, tab)
      return { tabs, activeTabId: tab.id, activeConnectionId: tab.connectionId }
    })
  },

  setActiveTab(id) {
    set((s) => {
      const tab = s.tabs.find((item) => item.id === id)
      return tab ? { activeTabId: id, activeConnectionId: tab.connectionId } : {}
    })
  },

  moveQueryTab(sourceId, targetId) {
    set((s) => {
      const tabs = moveTab(s.tabs, sourceId, targetId)
      return tabs === s.tabs ? s : { tabs }
    })
  },

  closeTab(id) {
    get().closeTabs([id])
  },

  closeTabs(ids) {
    const closingIds = new Set(ids)
    for (const tab of get().tabs) {
      if (closingIds.has(tab.id) && tab.runningExecId) {
        void window.api.shell.abort(tab.runningExecId).catch(() => {})
      }
    }
    set((s) => {
      const remaining = s.tabs.filter((t) => !closingIds.has(t.id))
      if (remaining.length === s.tabs.length) return s
      if (remaining.length === 0) {
        const fresh = createTab(randomUuid(), { connectionId: s.activeConnectionId })
        return { tabs: [fresh], activeTabId: fresh.id }
      }
      const activeIndex = s.tabs.findIndex((tab) => tab.id === s.activeTabId)
      const leftNeighbor = s.tabs
        .slice(0, activeIndex)
        .reverse()
        .find((tab) => !closingIds.has(tab.id))
      const nextActive = remaining.some((tab) => tab.id === s.activeTabId)
        ? s.activeTabId
        : (leftNeighbor?.id ?? remaining[0].id)
      const activeConnectionId =
        remaining.find((tab) => tab.id === nextActive)?.connectionId ?? null
      return { tabs: remaining, activeTabId: nextActive, activeConnectionId }
    })
  },

  // --------------------------------------------------------------- result tabs
  setActiveResultTab(id, queryTabId) {
    set((s) => {
      const tabId = queryTabId ?? s.activeTabId
      const tab = s.tabs.find((item) => item.id === tabId)
      if (!tab) return s
      return {
        tabs: patchTab(s.tabs, tabId, { activeResultId: id }),
        ...(queryTabId ? { activeTabId: tabId, activeConnectionId: tab.connectionId } : {})
      }
    })
  },

  moveResultTab(sourceId, targetId) {
    set((s) => {
      const tab = getActiveTab(s)
      const results = moveTab(tab.results, sourceId, targetId)
      return results === tab.results ? s : { tabs: patchTab(s.tabs, tab.id, { results }) }
    })
  },

  closeResultTab(id) {
    set((s) => patchTabResults(s, s.activeTabId, (t) => closeResult(t, id)))
  },

  setResultTabPinned(id, pinned) {
    set((s) => patchTabResults(s, s.activeTabId, (t) => patchResult(t, id, { pinned })))
  },

  // --------------------------------------------------------------------- shell
  // All shell actions read/write the *active* tab. Async runs capture their
  // tab id up front and patch THAT tab on completion, so switching tabs (or
  // running another) mid-flight stays correct and tabs run independently.
  setCode(code) {
    // Only real user edits reach here (the editor skips external value syncs),
    // so typing permanently marks the tab as holding user work.
    set((s) => ({
      tabs: patchTab(s.tabs, s.activeTabId, { code, pristine: false })
    }))
  },

  // Pretty-print the editor's JS with Prettier (lazy-loaded). A syntax error
  // surfaces through the notification queue rather than throwing into UI.
  async formatCode() {
    const tab = getActiveTab(get())
    const code = tab.code
    if (!code.trim()) return
    try {
      const { formatJs } = await import('@renderer/lib/formatJs')
      const formatted = await formatJs(code)
      if (formatted !== code) set((s) => ({ tabs: patchTab(s.tabs, tab.id, { code: formatted }) }))
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.formatFailed', { error: errMessage(e) }),
          'query',
          `query:${tab.id}:format`
        )
      )
    }
  },

  setActiveDatabase(db) {
    set((s) => ({ tabs: patchTab(s.tabs, s.activeTabId, { activeDatabase: db }) }))
    // Warm the new db's collection names for `db.` completion (skip if cached).
    const connId = getActiveTab(get()).connectionId
    if (connId && db && get().catalogs[connId]?.collections[db] === undefined) {
      void get().loadCollections(connId, db)
    }
  },

  setResultView(view) {
    set((s) => {
      const tab = getActiveTab(s)
      if (!tab.activeResultId) return s
      return {
        tabs: patchTab(s.tabs, tab.id, patchResult(tab, tab.activeResultId, { resultView: view }))
      }
    })
  },

  setResultConsole(showConsole) {
    set((s) => {
      const tab = getActiveTab(s)
      if (!tab.activeResultId) return s
      return {
        tabs: patchTab(s.tabs, tab.id, patchResult(tab, tab.activeResultId, { showConsole }))
      }
    })
  },

  setResultChartConfig(config) {
    set((s) => {
      const tab = getActiveTab(s)
      if (!tab.activeResultId) return s
      return {
        tabs: patchTab(
          s.tabs,
          tab.id,
          patchResult(tab, tab.activeResultId, { chartConfig: config })
        )
      }
    })
  },

  setTreeExpandedPaths(treeExpandedPaths) {
    set((s) => {
      const tab = getActiveTab(s)
      if (!tab.activeResultId) return s
      return {
        tabs: patchTab(s.tabs, tab.id, patchResult(tab, tab.activeResultId, { treeExpandedPaths }))
      }
    })
  },

  setResultFoldedLines(view, lines) {
    set((s) => {
      const tab = getActiveTab(s)
      const result = activeResult(tab)
      if (!result) return s
      return {
        tabs: patchTab(
          s.tabs,
          tab.id,
          patchResult(tab, result.id, {
            foldedLines: { ...result.foldedLines, [view]: lines }
          })
        )
      }
    })
  },

  setVisibleFields(fields) {
    set((s) => ({
      tabs: patchTab(s.tabs, s.activeTabId, {
        visibleFields: fields,
        results: getActiveTab(s).results.map((result) => ({
          ...result,
          grid:
            fields &&
            result.grid?.focused?.field != null &&
            !fields.includes(result.grid.focused.field)
              ? { ...result.grid, focused: null }
              : result.grid,
          foldedLines: { ...result.foldedLines, json: undefined }
        }))
      })
    }))
  },

  setTableColumnWidths(resultId, widths) {
    set((s) => {
      const tab = getActiveTab(s)
      if (tab.activeResultId !== resultId) return s
      return {
        tabs: patchTab(s.tabs, tab.id, patchResult(tab, resultId, { tableColumnWidths: widths }))
      }
    })
  },

  setTableColumnOrder(order) {
    set((s) => ({ tabs: patchTab(s.tabs, s.activeTabId, { tableColumnOrder: order }) }))
  },

  browseCollection(db, coll) {
    openCatalogQuery(set, get, db, `${dbCollRef(coll)}.find({}).sort({ _id: -1 }).limit(100)`)
  },

  inspectIndex(db, coll, indexName) {
    openCatalogQuery(set, get, db, indexDetailsQuery(coll, indexName))
  },

  applyQuery(code, database, connectionId) {
    // Never auto-run. Loads land like browse seeds: refill
    // the active tab while it's pristine, else open a tab of their own —
    // loading a query must not clobber code the user wrote.
    const targetConnectionId = connectionId ?? get().activeConnectionId
    if (!targetConnectionId) {
      get().notify(
        appNotice('warn', tr('notify.noActiveConnection'), 'query', 'query:noConnection')
      )
      return
    }
    set((s) => {
      const active = getActiveTab(s)
      const targetTab =
        active.connectionId === targetConnectionId
          ? active
          : s.tabs.find((tab) => tab.connectionId === targetConnectionId)
      const activeDatabase = database || targetTab?.activeDatabase || ''
      const match = { connectionId: targetConnectionId, database: activeDatabase, code }
      const { focusId, reuseId } = pickFillTarget(s.tabs, targetTab?.id ?? s.activeTabId, match)
      if (focusId) {
        return { activeConnectionId: targetConnectionId, activeTabId: focusId }
      }
      if (reuseId) {
        return {
          activeConnectionId: targetConnectionId,
          activeTabId: reuseId,
          tabs: patchTab(s.tabs, reuseId, {
            connectionId: targetConnectionId,
            code,
            activeDatabase
          })
        }
      }
      const tab = createTab(randomUuid(), {
        connectionId: targetConnectionId,
        code,
        activeDatabase
      })
      return {
        activeConnectionId: targetConnectionId,
        tabs: [...s.tabs, tab],
        activeTabId: tab.id
      }
    })
  }
})
