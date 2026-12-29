import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { groupStoredQueries, storedQueryRows } from '@renderer/lib/storedQueryRows'
import {
  HistoryView,
  SavedQueriesView
} from '../../../src/renderer/src/components/explorer/SavedQueriesPanel'

const testStore = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))

vi.mock('@renderer/store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown): unknown =>
    selector(testStore.state)
}))

const connection = {
  id: 'c1',
  name: 'local',
  useSrv: false,
  host: 'localhost',
  port: 27017,
  auth: { type: 'none' as const },
  ssh: { enabled: false },
  tls: { enabled: false },
  createdAt: 1,
  updatedAt: 1
}

describe('saved query previews', () => {
  const code = "db.addresses.find({ active: true, score: { $gte: 10 }, name: 'Ada' })"

  function seedStoredQueries(): void {
    testStore.state = {
      savedQueries: [
        {
          id: 'saved-1',
          name: 'active addresses',
          code,
          connectionId: 'c1',
          database: 'ezze',
          createdAt: new Date(2026, 9, 1, 9, 5).getTime(),
          updatedAt: new Date(2027, 9, 1, 9, 5).getTime()
        }
      ],
      history: [
        {
          id: 'history-1',
          code,
          connectionId: 'c1',
          database: 'ezze',
          ranAt: Date.now(),
          ok: true,
          summary: '1 docs · 8ms'
        }
      ],
      connections: [connection],
      settings: { undoToastSeconds: 5 }
    }
  }

  function expectSyntaxHighlighting(markup: string): void {
    expect(markup).toContain('class="syntax-variable">db</span>')
    expect(markup).toContain('class="syntax-property">addresses</span>')
    expect(markup).toContain('class="syntax-function">find</span>')
    expect(markup).toContain('class="syntax-keyword">true</span>')
    expect(markup).toContain('class="syntax-number">10</span>')
    expect(markup).toContain('class="syntax-string">&#x27;Ada&#x27;</span>')
  }

  const props = { onLoad: vi.fn(), onGroupChange: vi.fn() }

  it('uses the shared collapsed search header and keeps saved query code in the tooltip', () => {
    seedStoredQueries()
    const markup = renderToStaticMarkup(
      createElement(SavedQueriesView, { ...props, grouping: 'folder' })
    )
    expect(markup).toContain('class="side-search-heading"')
    expect(markup).toContain('class="explorer-search" inert=""')
    expect(markup).toContain('class="sq-name">active addresses')
    expect(markup).not.toContain('class="sq-code"')
  })

  it('shows the original save day, local time and connection alongside the database', () => {
    seedStoredQueries()

    const markup = renderToStaticMarkup(
      createElement(SavedQueriesView, { ...props, grouping: 'folder' })
    )
    expect(markup).toContain('Oct 1')
    expect(markup).toContain('Thu')
    expect(markup).toContain('class="sq-time">09:05')
    expect(markup).toContain('class="sq-connection">local')
    expect(markup).toContain('class="sq-database">ezze')
    expect(markup).not.toContain('2027')
  })

  it('highlights history previews and keeps successful run statistics in the tooltip', () => {
    seedStoredQueries()

    const markup = renderToStaticMarkup(createElement(HistoryView, { ...props, grouping: 'date' }))
    expectSyntaxHighlighting(markup)
    expect(markup).toContain('class="sq-connection">local')
    expect(markup).not.toContain('1 docs · 8ms')
  })
})

describe('stored query lists', () => {
  const midnight = new Date(2026, 11, 15).getTime()
  const query = {
    id: 'a',
    connectionId: connection.id,
    database: 'ezze',
    code: 'db.orders.find({\n  customerId: 42\n})'
  }

  it('groups repeated runs across local midnight, newest first, even within a minute', () => {
    const run = { ...query, ok: true, ranAt: midnight }
    const library = groupStoredQueries(
      [
        { ...run, id: 'before', ranAt: midnight - 1 },
        run,
        { ...run, id: 'after', ranAt: midnight + 1 }
      ],
      [connection],
      'zh-CN'
    )
    const { rows, ids } = storedQueryRows(library, '', new Set(), 'date')
    expect(ids).toEqual(['after', 'a', 'before'])
    expect(rows).toMatchObject([
      { kind: 'group', item: { day: '2026-12-15 周二' }, endIndex: 4 },
      { kind: 'run', count: 2, endIndex: 4 },
      { kind: 'query', key: 'after', runIndex: 1 },
      { kind: 'query', key: 'a', runIndex: 1 },
      { kind: 'group', item: { day: '2026-12-14 周一' }, endIndex: 7 },
      { kind: 'run', count: 1, endIndex: 7 },
      { kind: 'query', key: 'before', runIndex: 5 }
    ])
  })

  it('starts a new run on each connection or database change, including a return to the same source', () => {
    const run = { ...query, ok: true, ranAt: midnight }
    const library = groupStoredQueries(
      [
        run,
        { ...run, id: 'b', database: 'other' },
        { ...run, id: 'c', connectionId: 'c2' },
        { ...run, id: 'd' },
        { ...run, id: 'e' }
      ],
      [connection, { ...connection, id: 'c2' }],
      'zh-CN'
    )
    const { rows } = storedQueryRows(library, '', new Set(), 'date')
    expect(rows.filter((r) => r.kind === 'run').map((r) => r.count)).toEqual([1, 1, 1, 2])
    const grouped = storedQueryRows(library, '', new Set(), 'connection')
    expect(grouped.rows).toMatchObject([
      { kind: 'group', collapsed: true, ids: ['a', 'b', 'd', 'e'] },
      { kind: 'group', collapsed: true, ids: ['c'] }
    ])
    const expanded = storedQueryRows(library, '', new Set(['connection:c2']), 'connection')
    expect(expanded.rows.map((r) => r.kind)).toEqual(['group', 'group', 'day', 'run', 'query'])
    const filtered = storedQueryRows(library, 'ezze', new Set(['connection:c1']), 'connection')
    expect(filtered.ids).toEqual(['a', 'd', 'e', 'c'])
    expect(filtered.rows.filter((r) => r.kind === 'query').map((r) => r.key)).toEqual(['c'])
  })

  it('matches connection, database, weekday and code beyond the preview on the same run', () => {
    const run = { ...query, ok: true, ranAt: midnight }
    const library = groupStoredQueries(
      [
        run,
        { ...run, id: 'other', connectionId: 'c2' },
        { ...run, id: 'yesterday', ranAt: midnight - 1 }
      ],
      [connection, { ...connection, id: 'c2', name: 'Staging' }],
      'zh-CN',
      midnight
    )
    const { rows, ids } = storedQueryRows(
      library,
      '  LOCAL ezze 周二 CustomerId ',
      new Set(),
      'date'
    )
    expect(ids).toEqual(['a'])
    expect(rows).toMatchObject([
      { kind: 'group', item: { day: '2026-12-15 周二' } },
      { kind: 'run', count: 1 },
      { kind: 'query', key: 'a', matchAt: query.code.indexOf('customerId') }
    ])
    expect(storedQueryRows(library, '昨天 23:59 周一', new Set(), 'date').ids).toEqual([
      'yesterday'
    ])
    expect(storedQueryRows(library, '今天 12月15日 local', new Set(), 'date').ids).toEqual(['a'])
    expect(storedQueryRows(library, 'staging 2026-12-14', new Set(), 'date').rows).toEqual([])
  })

  it('keeps folder order, counts, collapse and move destinations independent of the filtered rows', () => {
    const saved = {
      ...query,
      name: 'Paid invoices',
      folder: 'Finance',
      createdAt: midnight,
      updatedAt: midnight
    }
    const library = groupStoredQueries(
      [
        { ...saved, id: 'b', folder: 'Archive' },
        { ...saved, id: 'c', folder: undefined },
        saved,
        { ...saved, id: 'd', name: 'Refunds' }
      ],
      [connection],
      'en'
    )
    const { rows } = storedQueryRows(library, '', new Set(['folder:Finance']), 'folder')
    expect(rows.filter((row) => row.kind === 'group')).toMatchObject([
      { key: 'folder:Archive', ids: ['b'], collapsed: false },
      { key: 'folder:Finance', ids: ['a', 'd'], collapsed: true },
      { key: 'folder:', ids: ['c'], collapsed: false }
    ])
    expect(rows.filter((row) => row.kind === 'query').map((row) => row.key)).toEqual(['b', 'c'])
    const filtered = storedQueryRows(library, 'finance invoices', new Set(), 'folder')
    expect(filtered.rows).toMatchObject([
      { kind: 'group', key: 'folder:Finance', ids: ['a'] },
      { kind: 'day', item: { day: '2026-12-15 Tue' } },
      { kind: 'query', key: 'a' }
    ])
    expect(library.folderNames).toEqual(['Archive', 'Finance'])
  })
})
