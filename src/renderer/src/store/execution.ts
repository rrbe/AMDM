import { pagesOf, ResultPages, resultRows } from '@renderer/lib/resultRows'
import {
  DEFAULT_SETTINGS,
  type DocMutateRequest,
  type ResultPageMode,
  type ResultPageSize,
  type ShellResult
} from '@shared/types'
import {
  activeResult,
  appendResult,
  isRunFailure,
  MAX_RESULT_TABS,
  patchResult,
  patchTab,
  type QueryTab,
  type ResultQuery,
  type ResultTab
} from '@renderer/lib/tabs'
import { enqueueNotification, type NotificationInput } from '@renderer/lib/notifications'
import { randomUuid } from '@renderer/lib/randomUuid'
import { getActiveTab, getActiveResult, patchTabResults } from './workspace'
import { appNotice, errMessage, tr } from './notices'
import type { AppState, StoreSlice } from './useAppStore'

interface ResultTarget {
  tabId: string
  id: string
  executedAt: number
  resultId?: string
  owner?: symbol
}

/** Capture before an asynchronous write. Focus can move to an unrelated script. */
export function captureResultTarget(
  state: AppState,
  mutation?: DocMutateRequest
): ResultTarget | undefined {
  const tab = getActiveTab(state)
  const entry = activeResult(tab)
  if (!entry?.query) return
  const source = entry.result.documentSource
  if (
    mutation &&
    (entry.query.connectionId !== mutation.connectionId ||
      source?.database !== mutation.database ||
      source.collection !== mutation.collection)
  )
    return
  return {
    tabId: tab.id,
    id: entry.id,
    executedAt: entry.executedAt,
    resultId: entry.result.resultId,
    owner: state.catalogs[entry.query.connectionId]?.owner
  }
}

export interface ExecutionSlice {
  /** Run the editor's script, or `codeOverride` when given (e.g. the current
      statement / selection from the right-click menu). */
  runShell(codeOverride?: string): Promise<void>
  /** Cancel the in-flight run (the Stop button / menu item). No-op when idle. */
  stopShell(): Promise<void>
  runExplain(): Promise<void>
  /** Refresh the captured result with a new execution, starting on page one. */
  refreshResult(target?: ResultTarget): Promise<void>
  /** Browse the existing execution without evaluating its script again. */
  loadPage(skip: number, pageSize?: ResultPageSize): Promise<void>
  loadMoreResult(resultTabId: string): Promise<void>
  /** Change the focused result's display size or loading mode and remember it. */
  setResultPageSize(size: ResultPageSize): Promise<void>
}

function shellFailureNotice(result: ShellResult, tabId: string): NotificationInput | null {
  if (
    result.kind !== 'error' ||
    result.errorName === 'Aborted' ||
    result.failureKind === 'cancelled'
  ) {
    return null
  }
  return appNotice(
    'error',
    result.failureKind === 'timeout' ? tr('notify.queryTimeout') : tr('notify.queryFailed'),
    'query',
    `query:${tabId}:${result.failureKind ?? result.errorName ?? 'unknown'}`,
    result.error ?? tr('notify.unknown')
  )
}

/** Apply an async result only while this exact execution still owns the tab. */
function patchCurrentExecution(
  s: { tabs: QueryTab[] },
  tabId: string,
  execId: string,
  make: (tab: QueryTab) => Partial<QueryTab>
): { tabs: QueryTab[] } | Record<string, never> {
  const tab = s.tabs.find((item) => item.id === tabId)
  if (!tab || tab.runningExecId !== execId) return {}
  return { tabs: patchTab(s.tabs, tabId, make(tab)) }
}

/** Append and explain actual result eviction in the same execution-owned state update. */
function appendExecutionResult(
  s: AppState,
  tabId: string,
  execId: string,
  result: ShellResult,
  query: ResultTab['query'],
  pageMode?: ResultPageMode,
  sessionOwner?: symbol
): Partial<AppState> {
  const tab = s.tabs.find((item) => item.id === tabId)
  if (!tab || tab.runningExecId !== execId) return {}
  const patch = appendResult(
    tab,
    randomUuid(),
    result,
    query,
    MAX_RESULT_TABS,
    pageMode,
    sessionOwner
  )
  if (query && result.errorName !== 'Aborted' && result.failureKind !== 'cancelled') {
    const previous = tab.executedQueries
    patch.executedQueries = (
      previous[0] === query.code ? previous : [query.code, ...previous]
    ).slice(0, s.settings.historyLimit)
  }
  const evicted = patch.results!.length < tab.results.length + 1
  return {
    tabs: patchTab(s.tabs, tabId, patch),
    notifications: evicted
      ? enqueueNotification(
          s.notifications,
          appNotice(
            'info',
            tr('notify.resultRetentionLimit', { count: MAX_RESULT_TABS }),
            'query',
            `query:${tabId}:resultRetention`
          ),
          { id: randomUuid(), now: Date.now() }
        )
      : s.notifications
  }
}

function ownsExecution(s: { tabs: QueryTab[] }, tabId: string, execId: string): boolean {
  return s.tabs.some((tab) => tab.id === tabId && tab.runningExecId === execId)
}

const RESULT_BATCH_SIZE = 200

export const createExecutionSlice: StoreSlice<ExecutionSlice> = (set, get) => {
  /** Read cached/cursor pages under the tab's existing Stop action. Publish once
      per scroll request or full read so views prepare the accumulated rows once. */
  async function readResultPages(
    tabId: string,
    entry: ResultTab,
    execId: string,
    skip: number,
    size: ResultPageSize
  ): Promise<boolean> {
    const resultId = entry.result.resultId!
    const pageMode = typeof size === 'number' ? undefined : size
    const pageSize = typeof size === 'number' ? size : RESULT_BATCH_SIZE
    const append = pageMode !== undefined && skip > 0
    const pages = append ? [...pagesOf(resultRows(entry.result.data))] : []
    const owningTab = (): QueryTab | undefined =>
      get().tabs.find(
        (tab) =>
          tab.id === tabId &&
          tab.runningExecId === execId &&
          tab.results.some((item) => item.id === entry.id && item.result.resultId === resultId)
      )
    let page: ShellResult | undefined
    let failure: ShellResult | undefined
    let offset = skip
    try {
      do {
        const tab = owningTab()
        if (!tab || tab.stopping) break
        const next = await window.api.shell.page({ resultId, skip: offset, pageSize, execId })
        if (next.kind === 'error') {
          failure = next
          break
        }
        page = next
        if (pageMode) {
          const batch = next.data as unknown[]
          if (batch.length) pages.push(batch)
          offset += batch.length
        }
      } while (pageMode === 'all' && page.truncated)
    } catch (e) {
      failure = { kind: 'error', error: errMessage(e), errorName: 'IPCError', failureKind: 'ipc' }
    }
    const tab = owningTab()
    if (!tab) return false
    const pageReadIssue =
      failure || (tab.stopping && (!page || page.truncated))
        ? { error: failure && isRunFailure(failure) ? failure.error : undefined }
        : undefined
    const documents = pages.length > 1 ? new ResultPages(pages) : (pages[0] ?? [])
    const lastPage = page
    set((state) =>
      patchCurrentExecution(state, tabId, execId, (currentTab) => {
        const current = currentTab.results.find((item) => item.id === entry.id)!
        if (!lastPage) return patchResult(currentTab, entry.id, { pageReadIssue })
        const result = {
          ...current.result,
          ...lastPage,
          ...(lastPage.totalStatus === 'counting' && current.result.totalStatus !== 'counting'
            ? { totalStatus: current.result.totalStatus, totalCount: current.result.totalCount }
            : {}),
          ...(pageMode && { data: documents, count: documents.length, skip: 0 })
        }
        return patchResult(currentTab, entry.id, {
          result,
          pageMode,
          pageReadIssue,
          skip: pageMode ? 0 : (lastPage.skip ?? skip),
          ...(append
            ? {
                grid: current.grid,
                treeExpandedPaths: current.treeExpandedPaths,
                foldedLines: current.foldedLines
              }
            : { foldedLines: {} })
        })
      })
    )
    const notification = failure && shellFailureNotice(failure, tabId)
    if (notification) get().notify(notification)
    return !!failure && isRunFailure(failure)
  }

  function updateResultTotal(tabId: string, result: ShellResult): void {
    const id = result.resultId
    if (!id || result.totalStatus !== 'counting') return
    void window.api.shell.total(id).then(
      (total) =>
        set((state) =>
          patchTabResults(state, tabId, (tab) => ({
            results: tab.results.map((item) =>
              item.result.resultId === id && item.result.totalStatus === 'counting'
                ? { ...item, result: { ...item.result, ...total } }
                : item
            )
          }))
        ),
      () =>
        set((state) =>
          patchTabResults(state, tabId, (tab) => ({
            results: tab.results.map((item) =>
              item.result.resultId === id && item.result.totalStatus === 'counting'
                ? { ...item, result: { ...item.result, totalStatus: 'unavailable' } }
                : item
            )
          }))
        )
    )
  }

  async function execute(
    tabId: string,
    query: ResultQuery,
    explain: boolean,
    refresh?: ResultTab
  ): Promise<void> {
    const { queryLimit, queryTimeoutMS: timeoutMS } = get().settings
    const sessionOwner = get().catalogs[query.connectionId]?.owner
    const size = refresh?.pageMode ?? refresh?.result.pageSize ?? queryLimit
    const pageMode = explain || typeof size === 'number' ? undefined : size
    const pageSize = typeof size === 'number' ? size : RESULT_BATCH_SIZE
    const execId = randomUuid()
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, {
        running: true,
        stopping: false,
        runFailed: false,
        runningExecId: execId
      })
    }))

    let runFailed = false
    try {
      let result: ShellResult
      try {
        result = await window.api.shell.execute({
          ...query,
          timeoutMS,
          execId,
          ...(explain ? { explain: true } : { pageSize })
        })
      } catch (e) {
        result = { kind: 'error', error: errMessage(e), errorName: 'IPCError', failureKind: 'ipc' }
      }
      const tab = get().tabs.find((t) => t.id === tabId && t.runningExecId === execId)
      if (!tab || (refresh && !tab.results.some((r) => r.id === refresh.id))) {
        if (result.resultId) void window.api.shell.release(result.resultId)
        return
      }
      runFailed = isRunFailure(result)
      if (refresh) {
        set((s) =>
          patchCurrentExecution(s, tabId, execId, (t) =>
            patchResult(t, refresh.id, {
              result,
              sessionOwner,
              pageMode,
              pageReadIssue: undefined,
              executedAt: Date.now(),
              skip: 0
            })
          )
        )
      } else {
        set((s) => appendExecutionResult(s, tabId, execId, result, query, pageMode, sessionOwner))
      }
      updateResultTotal(tabId, result)
      if (!ownsExecution(get(), tabId, execId)) return
      const notification = shellFailureNotice(result, tabId)
      if (notification) get().notify(notification)
      if (result.historySaveFailed) {
        get().notify(appNotice('warn', tr('notify.saveHistoryFailed'), 'query', 'history:save'))
      }
      const nextDatabase = result.useDatabase
      if (
        nextDatabase &&
        !refresh &&
        !explain &&
        sessionOwner === get().catalogs[query.connectionId]?.owner
      ) {
        set((s) =>
          patchCurrentExecution(s, tabId, execId, () => ({ activeDatabase: nextDatabase }))
        )
        if (get().catalogs[query.connectionId]?.collections[nextDatabase] === undefined) {
          void get().loadCollections(query.connectionId, nextDatabase)
        }
      }
      if (pageMode === 'all' && result.resultId && result.truncated) {
        const entry = get()
          .tabs.find((item) => item.id === tabId)
          ?.results.find((item) => item.result === result)
        if (entry)
          runFailed = await readResultPages(tabId, entry, execId, result.count ?? 0, pageMode)
      }
      if (!refresh && !result.historySaveFailed) void get().loadHistory()
    } finally {
      set((s) =>
        patchCurrentExecution(s, tabId, execId, () => ({
          running: false,
          stopping: false,
          runFailed,
          runningExecId: null
        }))
      )
    }
  }

  async function run(explain: boolean, codeOverride?: string): Promise<void> {
    const tab = getActiveTab(get())
    const { connectionId } = tab
    const code = codeOverride ?? tab.code
    if (!connectionId) {
      get().notify(
        appNotice('warn', tr('notify.noActiveConnection'), 'query', 'query:noConnection')
      )
      return
    }
    if (!code.trim()) return
    await execute(tab.id, { connectionId, database: tab.activeDatabase || 'test', code }, explain)
  }

  return {
    runShell: (code) => run(false, code),
    runExplain: () => run(true),

    async refreshResult(target = captureResultTarget(get())) {
      if (!target) return
      const tab = get().tabs.find((t) => t.id === target.tabId)
      const entry = tab?.results.find((r) => r.id === target.id)
      if (
        !tab ||
        tab.running ||
        !entry?.query ||
        entry.executedAt !== target.executedAt ||
        entry.result.resultId !== target.resultId ||
        tab.connectionId !== entry.query.connectionId ||
        get().catalogs[entry.query.connectionId]?.owner !== target.owner
      )
        return
      await execute(tab.id, entry.query, false, entry)
    },

    async stopShell() {
      const tab = getActiveTab(get())
      const execId = tab.runningExecId
      if (!execId || tab.stopping) return
      set((s) => ({ tabs: patchTab(s.tabs, tab.id, { stopping: true }) }))
      // Best-effort: the run's own `finally` clears the spinner even if abort
      // races past it (the run already finished).
      try {
        await window.api.shell.abort(execId)
      } catch (e) {
        set((s) => {
          const current = s.tabs.find((t) => t.id === tab.id)
          return current?.runningExecId === execId
            ? { tabs: patchTab(s.tabs, tab.id, { stopping: false }) }
            : {}
        })
        get().notify(
          appNotice(
            'error',
            tr('notify.stopQueryFailed'),
            'query',
            `query:${tab.id}:stop`,
            errMessage(e)
          )
        )
      }
    },

    async loadPage(skip, requestedPageSize) {
      const tab = getActiveTab(get())
      const tabId = tab.id
      const rt = activeResult(tab)
      if (!rt?.result.resultId || tab.running || skip < 0) return
      const pageSize =
        requestedPageSize ?? rt.pageMode ?? rt.result.pageSize ?? DEFAULT_SETTINGS.queryLimit
      const execId = randomUuid()
      const pendingPageMode = typeof requestedPageSize === 'string' ? requestedPageSize : undefined
      set((s) => ({
        tabs: patchTab(s.tabs, tabId, {
          running: true,
          stopping: false,
          runFailed: false,
          runningExecId: execId,
          ...(pendingPageMode && patchResult(tab, rt.id, { pendingPageMode }))
        })
      }))
      let runFailed = false
      try {
        runFailed = await readResultPages(tabId, rt, execId, skip, pageSize)
      } finally {
        set((s) =>
          patchCurrentExecution(s, tabId, execId, (current) => ({
            running: false,
            stopping: false,
            runFailed,
            runningExecId: null,
            ...(pendingPageMode && patchResult(current, rt.id, { pendingPageMode: undefined }))
          }))
        )
      }
    },

    async loadMoreResult(resultTabId) {
      const entry = getActiveResult(get())
      if (entry?.id !== resultTabId || entry.pageMode !== 'scroll' || !entry.result.truncated)
        return
      await get().loadPage(entry.result.count ?? 0)
    },

    async setResultPageSize(size) {
      const pageSize =
        typeof size === 'number' ? Math.min(2000, Math.max(1, Math.floor(size) || 1)) : size
      await Promise.all([
        get().loadPage(0, pageSize),
        pageSize !== get().settings.queryLimit
          ? get().updateSettings({ queryLimit: pageSize })
          : undefined
      ])
    }
  }
}
