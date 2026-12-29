import { resultRows, toDocuments } from '@renderer/lib/resultRows'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ShellResult } from '../../../src/shared/types'
import { createTab } from '../../../src/renderer/src/lib/tabs'
import { useAppStore } from '../../../src/renderer/src/store/useAppStore'

const result = (id: string, pageSize = 50): ShellResult => ({
  kind: 'documents',
  data: [{ n: 1 }],
  count: 1,
  resultId: id,
  pageSize,
  skip: 0,
  documentSource: { database: 'db', collection: 'items' },
  pageable: true,
  truncated: true,
  totalStatus: 'known',
  totalCount: 100
})
const resultPage = (resultId: string, skip: number, pageSize: number): ShellResult => {
  const totalCount = 451
  const count = Math.min(pageSize, totalCount - skip)
  return {
    ...result(resultId, pageSize),
    skip,
    count,
    totalCount,
    data: Array.from({ length: count }, (_, i) => skip + i),
    truncated: skip + count < totalCount
  }
}
const execute = vi.fn()
const page = vi.fn()
const release = vi.fn()
const total = vi.fn()
const update = vi.fn()
const query = 'db.items.find().limit(100)'

beforeEach(() => {
  vi.stubGlobal('window', {
    api: {
      shell: { execute, page, release, total, abort: vi.fn().mockResolvedValue(true) },
      settings: { update },
      history: { list: vi.fn().mockResolvedValue([]) }
    }
  })
  release.mockResolvedValue(undefined)
  useAppStore.setState({
    tabs: [createTab('tab', { connectionId: 'c', code: query, activeDatabase: 'db' })],
    activeTabId: 'tab',
    settings: DEFAULT_SETTINGS,
    notifications: []
  })
  vi.clearAllMocks()
  execute.mockResolvedValue(result('backend'))
  page.mockImplementation(async (request) => ({
    ...result(request.resultId, request.pageSize),
    skip: request.skip
  }))
  update.mockImplementation(async (patch) => ({ ...DEFAULT_SETTINGS, ...patch }))
})
afterEach(() => {
  useAppStore.setState({ tabs: [createTab('empty')], activeTabId: 'empty' })
  vi.unstubAllGlobals()
})

describe('display pagination', () => {
  it.each(['updateDocument', 'setDocumentField', 'deleteDocument'] as const)(
    '%s refreshes only the original result when focus moves',
    async (action) => {
      await useAppStore.getState().runShell()
      const first = useAppStore.getState().tabs[0].activeResultId!
      execute.mockResolvedValueOnce({ kind: 'ack' })
      await useAppStore.getState().runShell('db.other.insertOne({})')
      const second = useAppStore.getState().tabs[0].activeResultId!
      useAppStore.getState().setActiveResultTab(first)
      const pending = Promise.withResolvers<{ ok: boolean }>()
      const save = () => pending.promise
      window.api.docs = { update: save, setField: save, delete: save } as typeof window.api.docs
      const writing = useAppStore.getState()[action]({
        connectionId: 'c',
        database: 'db',
        collection: 'items',
        id: 'abc',
        path: 'n',
        valueEjson: '2',
        documentEjson: '{"n":2}'
      })
      useAppStore.getState().setActiveResultTab(second)
      execute.mockResolvedValueOnce(result('refreshed'))
      pending.resolve({ ok: true })
      await writing
      expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ code: query }))
      expect(useAppStore.getState().tabs[0]).toMatchObject({
        activeResultId: second,
        results: [{ result: { resultId: 'refreshed' } }, { result: { kind: 'ack' } }]
      })
    }
  )

  it('does not refresh another query when the edited tab closes during a write', async () => {
    await useAppStore.getState().runShell()
    const pending = Promise.withResolvers<{ ok: boolean }>()
    window.api.docs = { delete: () => pending.promise } as typeof window.api.docs
    const writing = useAppStore
      .getState()
      .deleteDocument({ connectionId: 'c', database: 'db', collection: 'items', id: 'abc' })
    useAppStore.getState().duplicateTab('tab')
    await useAppStore.getState().runShell('db.other.find()')
    useAppStore.getState().closeTab('tab')
    pending.resolve({ ok: true })
    await writing
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('keeps the result and warns once when history cannot be saved', async () => {
    execute.mockResolvedValueOnce({ ...result('saved-result'), historySaveFailed: true })
    await useAppStore.getState().runShell()
    expect(useAppStore.getState().tabs[0]).toMatchObject({
      runFailed: false,
      results: [{ result: { kind: 'documents', resultId: 'saved-result' } }]
    })
    expect(useAppStore.getState().notifications).toMatchObject([
      { variant: 'warn', source: 'query' }
    ])
  })

  it('uses the selected display size for the focused result and as the default for a different query', async () => {
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, queryLimit: 100 } })
    execute.mockResolvedValueOnce(result('backend', 100))
    await useAppStore.getState().runShell()
    const initial = useAppStore.getState().tabs[0].results[0]
    await useAppStore.getState().setResultPageSize(500)
    expect(execute).toHaveBeenCalledOnce()
    expect(page).toHaveBeenCalledWith(
      expect.objectContaining({ resultId: 'backend', pageSize: 500, skip: 0 })
    )
    expect(update).toHaveBeenCalledWith({ queryLimit: 500 })
    expect(useAppStore.getState().tabs[0]).toMatchObject({
      code: query,
      results: [{ id: initial.id, executedAt: initial.executedAt, result: { pageSize: 500 } }]
    })

    const nextQuery = 'db.other.find().limit(50)'
    execute.mockResolvedValueOnce(result('next', 500))
    await useAppStore.getState().runShell(nextQuery)
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: nextQuery, pageSize: 500 })
    )
  })

  it('retains paging state per result and patches the correct result if focus switches during a page read', async () => {
    await useAppStore.getState().runShell()
    const first = useAppStore.getState().tabs[0].activeResultId!
    execute.mockResolvedValue(result('second', 20))
    await useAppStore.getState().runShell()
    const second = useAppStore.getState().tabs[0].activeResultId!
    useAppStore.getState().setActiveResultTab(first)
    let finish!: (value: ShellResult) => void
    page.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const reading = useAppStore.getState().loadPage(50)
    useAppStore.getState().setActiveResultTab(second)
    finish({ ...result('backend'), skip: 50 })
    await reading
    expect(useAppStore.getState().tabs[0].results).toMatchObject([
      { skip: 50, result: { pageSize: 50 } },
      { skip: 0, result: { pageSize: 20 } }
    ])
  })

  it('preserves manual Tree collapse when appending rows and resets it on a new page', async () => {
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, queryLimit: 'scroll' } })
    const current = () => useAppStore.getState().tabs[0].results[0]
    await useAppStore.getState().runShell()
    useAppStore.getState().setTreeExpandedPaths(new Set())
    await useAppStore.getState().loadMoreResult(current().id)
    expect(current().treeExpandedPaths).toEqual(new Set())
    await useAppStore.getState().loadPage(50, 50)
    expect(current().treeExpandedPaths).toBeUndefined()
  })

  it('loads one batch at a time in scroll mode and remembers it for later queries', async () => {
    execute.mockImplementation(async ({ pageSize }) => resultPage('backend', 0, pageSize))
    page.mockImplementation(async ({ resultId, skip, pageSize }) =>
      resultPage(resultId, skip, pageSize)
    )
    await useAppStore.getState().runShell()
    await useAppStore.getState().setResultPageSize('scroll')
    const first = useAppStore.getState().tabs[0].results[0]
    expect(first).toMatchObject({
      pageMode: 'scroll',
      skip: 0,
      result: { count: 200, truncated: true }
    })
    expect(update).toHaveBeenCalledWith({ queryLimit: 'scroll' })
    await useAppStore.getState().loadMoreResult(first.id)
    expect(toDocuments(resultRows(useAppStore.getState().tabs[0].results[0].result.data))).toEqual(
      Array.from({ length: 400 }, (_, i) => i)
    )
    expect(page.mock.calls.map(([request]) => request.skip)).toEqual([0, 200])
    expect(execute).toHaveBeenCalledOnce()

    execute.mockImplementationOnce(async ({ pageSize }) => resultPage('next', 0, pageSize))
    await useAppStore.getState().runShell('db.other.find()')
    expect(useAppStore.getState().tabs[0].results[1]).toMatchObject({
      pageMode: 'scroll',
      result: { count: 200 }
    })
    expect(page).toHaveBeenCalledTimes(2)
  })

  it('reads every bounded batch in load-all mode without rerunning the active query', async () => {
    execute.mockImplementation(async ({ pageSize }) => resultPage('backend', 0, pageSize))
    page.mockImplementation(async ({ resultId, skip, pageSize }) =>
      resultPage(resultId, skip, pageSize)
    )
    await useAppStore.getState().runShell()
    await useAppStore.getState().setResultPageSize('all')
    const first = useAppStore.getState().tabs[0].results[0]
    expect(first).toMatchObject({
      pageMode: 'all',
      skip: 0,
      result: { count: 451, truncated: false }
    })
    expect(toDocuments(resultRows(first.result.data))).toEqual(
      Array.from({ length: 451 }, (_, i) => i)
    )
    expect(page.mock.calls.map(([request]) => [request.skip, request.pageSize])).toEqual([
      [0, 200],
      [200, 200],
      [400, 200]
    ])
    expect(execute).toHaveBeenCalledOnce()
    expect(update).toHaveBeenCalledWith({ queryLimit: 'all' })

    execute.mockImplementationOnce(async ({ pageSize }) => resultPage('next', 0, pageSize))
    await useAppStore.getState().runShell('db.other.find()')
    expect(useAppStore.getState().tabs[0].results[1]).toMatchObject({
      pageMode: 'all',
      result: { count: 451, truncated: false }
    })
    expect(page.mock.calls.slice(3).map(([request]) => request.skip)).toEqual([200, 400])
  })

  it('keeps the rows already read when a full load is stopped', async () => {
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, queryLimit: 'all' } })
    execute.mockImplementation(async ({ pageSize }) => resultPage('backend', 0, pageSize))
    let finish!: (value: ShellResult) => void
    page.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const reading = useAppStore.getState().runShell()
    await vi.waitFor(() => expect(page).toHaveBeenCalledOnce())
    await useAppStore.getState().stopShell()
    const { api } = window
    expect(api.shell.abort).toHaveBeenCalledWith(page.mock.lastCall?.[0].execId)
    finish({ kind: 'error', error: 'stopped', failureKind: 'cancelled' })
    await reading
    const tab = useAppStore.getState().tabs[0]
    expect(tab).toMatchObject({
      running: false,
      runFailed: false,
      results: [{ result: { count: 200 }, pageReadIssue: {} }]
    })
    expect(page).toHaveBeenCalledOnce()
    expect(useAppStore.getState().notifications).toEqual([])
  })

  it('preserves displayed documents and the display size if fetching a page fails', async () => {
    await useAppStore.getState().runShell()
    const initial = useAppStore.getState().tabs[0].results[0].result
    page.mockResolvedValue({ kind: 'error', error: 'cursor expired', failureKind: 'execution' })
    await useAppStore.getState().setResultPageSize(100)
    expect(useAppStore.getState().tabs[0].results[0].result).toBe(initial)
    expect(useAppStore.getState().notifications).toHaveLength(1)
  })

  it('releases results on refresh, eviction, and tab/result closure', async () => {
    await useAppStore.getState().runShell()
    execute.mockResolvedValue(result('fresh'))
    await useAppStore.getState().refreshResult()
    expect(release).toHaveBeenCalledWith('backend')
    const refreshed = useAppStore.getState().tabs[0].activeResultId!
    useAppStore.getState().closeResultTab(refreshed)
    expect(release).toHaveBeenCalledWith('fresh')
    for (let i = 0; i < 9; i++) {
      execute.mockResolvedValue(result(`run-${i}`))
      await useAppStore.getState().runShell()
    }
    expect(release).toHaveBeenCalledWith('run-0')
    useAppStore.getState().closeTab('tab')
    expect(release).toHaveBeenCalledWith('run-8')
  })

  it('releases a late execution handle after its query tab closes', async () => {
    let finish!: (value: ShellResult) => void
    execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const running = useAppStore.getState().runShell()
    useAppStore.getState().closeTab('tab')
    finish(result('late'))
    await running
    expect(release).toHaveBeenCalledWith('late')
    expect(useAppStore.getState().tabs[0].results).toEqual([])
  })

  it('does not notify or restore a result that is closed during a page request', async () => {
    await useAppStore.getState().runShell()
    let finish!: (value: ShellResult) => void
    page.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const reading = useAppStore.getState().loadPage(50)
    useAppStore.getState().closeResultTab(useAppStore.getState().tabs[0].activeResultId!)
    finish({ kind: 'error', error: 'Result is closed', failureKind: 'execution' })
    await reading
    expect(useAppStore.getState().tabs[0].results).toEqual([])
    expect(useAppStore.getState().notifications).toEqual([])
  })

  it('does not overwrite a confirmed total with a late count response from the same result', async () => {
    let finish!: (value: { totalStatus: 'known'; totalCount: number }) => void
    total.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    execute.mockResolvedValue({
      ...result('backend'),
      totalStatus: 'counting',
      totalCount: undefined
    })
    await useAppStore.getState().runShell()
    page.mockResolvedValue({ ...result('backend'), totalCount: 80, truncated: false })
    await useAppStore.getState().loadPage(50)
    finish({ totalStatus: 'known', totalCount: 100 })
    await Promise.resolve()
    expect(useAppStore.getState().tabs[0].results[0].result.totalCount).toBe(80)
  })
})
