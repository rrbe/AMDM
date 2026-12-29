import type { ConnectionConfig, HistoryEntry, SavedQuery } from '@shared/types'
import { formatQueryDay, queryDayLabel } from './queryTime'

export type StoredQuery = SavedQuery | HistoryEntry
export type QueryGrouping = 'date' | 'folder' | 'connection'

export interface QueryItem {
  query: StoredQuery
  timestamp: number
  day: string
  label: ReturnType<typeof queryDayLabel>
  time: string
  connection?: ConnectionConfig
}

export function groupStoredQueries(
  queries: StoredQuery[],
  connections: ConnectionConfig[],
  language: string,
  now = Date.now()
) {
  const labels = new Map<string, QueryItem['label']>()
  const clock = new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const byId = new Map(connections.map((connection) => [connection.id, connection]))
  const folders = new Set<string>()
  const items = queries.map((query) => {
    if ('name' in query && query.folder) folders.add(query.folder)
    const timestamp = 'ranAt' in query ? query.ranAt : query.createdAt
    const day = formatQueryDay(timestamp, language)
    let label = labels.get(day)
    if (!label) {
      label = queryDayLabel(timestamp, language, now)
      labels.set(day, label)
    }
    return {
      query,
      timestamp,
      day,
      label,
      time: clock.format(timestamp),
      connection: query.connectionId ? byId.get(query.connectionId) : undefined
    }
  })
  items.sort((a, b) => b.timestamp - a.timestamp)
  return { items, folderNames: [...folders].sort((a, b) => a.localeCompare(b)) }
}

interface RowBase {
  key: string
  item: QueryItem
  groupIndex: number
}

interface QueryGroup extends RowBase {
  kind: 'group'
  grouping: QueryGrouping
  ids: string[]
  collapsed: boolean
  endIndex: number
}

interface QueryRun extends RowBase {
  kind: 'run'
  count: number
  endIndex: number
}

export type StoredQueryRow =
  | QueryGroup
  | QueryRun
  | (RowBase & { kind: 'day' })
  | (RowBase & { kind: 'query'; runIndex: number; matchAt: number })

// Words can match different fields. Return the first code hit for the preview,
// -1 for a metadata-only match, or null to leave this query out.
function matchQuery(
  { query, connection, day, label, time }: QueryItem,
  terms: string[]
): number | null {
  if (!terms.length) return -1
  const fields = [
    connection?.name ?? query.connectionId,
    query.database,
    day,
    time,
    label.relative,
    label.date,
    label.date.replaceAll(' ', '')
  ]
  if ('name' in query) fields.push(query.name, query.folder)
  else fields.push(query.summary)
  const detail = fields.join(' ').toLocaleLowerCase()
  let code: string | undefined
  let matchAt = -1
  for (const term of terms) {
    if (detail.includes(term)) continue
    code ??= query.code.toLocaleLowerCase()
    const index = code.indexOf(term)
    if (index < 0) return null
    if (matchAt < 0) matchAt = index
  }
  return matchAt
}

function groupName({ query, day }: QueryItem, grouping: QueryGrouping): string {
  if (grouping === 'connection') return query.connectionId ?? ''
  if (grouping === 'folder' && 'name' in query) return query.folder ?? ''
  return day
}

export function storedQueryRows(
  { items, folderNames }: ReturnType<typeof groupStoredQueries>,
  search: string,
  toggled: ReadonlySet<string>,
  mode: QueryGrouping
) {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const grouping = mode === 'folder' && !folderNames.length ? 'date' : mode
  const groups = new Map<string, { item: QueryItem; matchAt: number }[]>()
  if (grouping === 'folder') {
    for (const folder of [...folderNames, '']) groups.set(folder, [])
  }
  for (const item of items) {
    const matchAt = matchQuery(item, terms)
    if (matchAt === null) continue
    const name = groupName(item, grouping)
    const group = groups.get(name)
    if (group) group.push({ item, matchAt })
    else groups.set(name, [{ item, matchAt }])
  }

  const rows: StoredQueryRow[] = []
  const ids: string[] = []
  for (const [name, matches] of groups) {
    if (!matches.length) continue
    const key = `${grouping}:${name}`
    const groupIndex = rows.length
    const initiallyClosed = grouping === 'connection' && !terms.length
    const group: QueryGroup = {
      kind: 'group',
      key,
      grouping,
      groupIndex,
      item: matches[0].item,
      ids: matches.map(({ item }) => item.query.id),
      collapsed: initiallyClosed !== toggled.has(key),
      endIndex: groupIndex + 1
    }
    rows.push(group)
    for (const id of group.ids) ids.push(id)
    if (group.collapsed) continue

    let day = ''
    let run: QueryRun | undefined
    let runIndex = -1
    for (const { item, matchAt } of matches) {
      const { query } = item
      if (item.day !== day) {
        day = item.day
        run = undefined
        if (grouping !== 'date')
          rows.push({ kind: 'day', key: `day:${key}:${day}`, item, groupIndex })
      }
      if ('ranAt' in query) {
        const last = run?.item.query
        if (!run || last?.connectionId !== query.connectionId || last.database !== query.database) {
          runIndex = rows.length
          run = { kind: 'run', key: `run:${query.id}`, groupIndex, item, count: 0, endIndex: 0 }
          rows.push(run)
        }
        run.count++
        run.endIndex = rows.length + 1
      }
      rows.push({ kind: 'query', key: query.id, item, groupIndex, runIndex, matchAt })
    }
    group.endIndex = rows.length
  }
  return { rows, ids, terms }
}
