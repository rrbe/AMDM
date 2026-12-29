import type { CollectionSort, ConnectionConfig, ConnectionState } from '@shared/types'
import type { CatalogState, NodeKind } from '@renderer/store/catalog'
import { formatScalar } from './ejson'
import { formatMongoHosts } from './connectionUri'
import { createCatalogSearch } from './catalogSearch'

export interface TreeRow {
  type: 'tree'
  id: string
  /** Owning connection — present on every catalog row so actions target it. */
  connId: string
  depth: number
  label: string
  icon: string
  kind: NodeKind | 'index' | 'leaf'
  expandable: boolean
  expanded: boolean
  loading: boolean
  /** Database has no data (sharded-empty or authorized-but-uncreated) — drawn
      dashed/muted, mirroring Compass. */
  empty?: boolean
  count?: number
  /** Approximate storage size shown beside an exact child count. */
  sizeOnDisk?: number
  approximateCount?: boolean
  /** Present on collection rows: enables the Export/Import hover actions. */
  collection?: { db: string; name: string; type: 'collection' | 'view' | 'timeseries' }
  /** Optional tooltip override; unlike ordinary catalog labels, it is always shown. */
  tooltip?: string
  cached?: boolean
  /** Present on index rows: enables index-specific actions. */
  indexName?: string
  /** Present on the Indexes folder and individual index rows. */
  indexCollection?: { db: string; name: string }
  /** Users folder's database. */
  database?: string
}

export interface ConnRow {
  type: 'connection'
  id: string
  conn: ConnectionConfig
  state: ConnectionState
  error?: string
  expandable: boolean
  expanded: boolean
  loading: boolean
}

export type Row = ConnRow | TreeRow

export function connectionSubtitle(conn: ConnectionConfig): string {
  return conn.useSrv ? `srv · ${conn.host}` : formatMongoHosts(conn.host, conn.port ?? 27017)
}

export function searchEntries(rows: Row[]): { id: string; text: string; detail?: string }[] {
  return rows.map((row) =>
    row.type === 'connection'
      ? { id: row.id, text: row.conn.name, detail: connectionSubtitle(row.conn) }
      : { id: row.id, text: row.label }
  )
}

export function filterExplorerRows(
  rows: Row[],
  search: string,
  matches = createCatalogSearch(searchEntries(rows))(search),
  expansion: ReadonlyMap<string, boolean> = new Map()
): Row[] {
  if (!search.trim()) return rows

  const visibleIds = new Set<string>()
  const ancestorIds = new Set<string>()
  const ancestors: Row[] = []
  for (const row of rows) {
    const depth = row.type === 'connection' ? 0 : row.depth
    ancestors.length = depth
    ancestors.push(row)
    if (matches.has(row.id)) {
      for (const ancestor of ancestors) visibleIds.add(ancestor.id)
      for (const ancestor of ancestors.slice(0, -1)) ancestorIds.add(ancestor.id)
    }
  }
  // Matching ancestors reveal the path; a matching node's expanded subtree
  // remains usable even when its children do not contain the search text.
  const result: Row[] = []
  const branch: { expanded: boolean; subtree: boolean }[] = []
  for (const row of rows) {
    const depth = row.type === 'connection' ? 0 : row.depth
    branch.length = depth
    const parent = branch[depth - 1]
    const visible = (!parent || parent.expanded) && (visibleIds.has(row.id) || parent?.subtree)
    const subtree = matches.has(row.id) || (parent?.subtree ?? false)
    const expanded = expansion.get(row.id) ?? (row.expanded || ancestorIds.has(row.id))
    branch.push({
      expanded: !!visible && expanded,
      subtree: !!visible && subtree
    })
    if (visible) result.push({ ...row, expanded })
  }
  return result
}

/**
 * Flatten one connection's expanded catalog into ordered rows (depth ≥ 1).
 * Search and Explorer consume the same rows. Only mounted rows need event handlers.
 */
export function flattenCatalog(
  connId: string,
  cat: Omit<CatalogState, 'owner'>,
  sort: CollectionSort,
  includeCollapsed = false
): TreeRow[] {
  const byName = (x: { name: string }, y: { name: string }): number => x.name.localeCompare(y.name)
  const rows: TreeRow[] = []
  const dbsRaw = cat.databases ?? []
  const dbs =
    sort === 'natural'
      ? dbsRaw
      : [...dbsRaw].sort((a, b) => (sort === 'alphaDesc' ? byName(b, a) : byName(a, b)))

  for (const db of dbs) {
    const dbNodeId = `${connId}:db:${db.name}`
    const dbExpanded = cat.expanded.has(dbNodeId)
    rows.push({
      type: 'tree',
      id: dbNodeId,
      connId,
      depth: 1,
      label: db.name,
      icon: 'database',
      kind: 'database',
      empty: db.empty === true,
      expandable: true,
      expanded: dbExpanded,
      loading: cat.loading.has(dbNodeId),
      count: cat.collections[db.name]?.length,
      sizeOnDisk: cat.collections[db.name] === undefined ? undefined : db.sizeOnDisk
    })

    if (!includeCollapsed && !dbExpanded) continue

    const collsRaw = cat.collections[db.name]
    // Do not render the trailing Users folder before collection loading finishes.
    // Otherwise it appears as the database's first child, then jumps below the
    // entire collection list when that list arrives, which looks like a re-sort.
    if (collsRaw === undefined) continue
    const colls =
      sort === 'natural'
        ? collsRaw
        : [...collsRaw].sort((a, b) => (sort === 'alphaDesc' ? byName(b, a) : byName(a, b)))

    for (const coll of colls) {
      const collNodeId = `${connId}:coll:${db.name}/${coll.name}`
      const collExpanded = cat.expanded.has(collNodeId)
      rows.push({
        type: 'tree',
        id: collNodeId,
        connId,
        depth: 2,
        label: coll.name,
        icon:
          coll.type === 'view' ? 'view' : coll.type === 'timeseries' ? 'timeseries' : 'collection',
        kind: 'collection',
        expandable: true,
        expanded: collExpanded,
        loading: cat.loading.has(collNodeId),
        count: coll.estimatedCount,
        approximateCount: coll.estimatedCount !== undefined,
        collection: { db: db.name, name: coll.name, type: coll.type }
      })

      if (!includeCollapsed && !collExpanded) continue

      const idxKey = `${db.name}/${coll.name}`
      const idxList = cat.indexes[idxKey]
      if (includeCollapsed && !collExpanded && idxList === undefined) continue
      // Initial metadata loading updates the count and indexes atomically. Keep
      // the subtree closed until both are ready so an empty Indexes folder does
      // not flash briefly before its count appears.
      if (cat.loading.has(collNodeId) && idxList === undefined) continue

      // Indexes folder
      const idxNodeId = `${connId}:idx:${db.name}/${coll.name}`
      const idxExpanded = cat.expanded.has(idxNodeId)
      rows.push({
        type: 'tree',
        id: idxNodeId,
        connId,
        depth: 3,
        label: 'Indexes',
        icon: 'indexes',
        kind: 'indexes',
        expandable: true,
        expanded: idxExpanded,
        loading: cat.loading.has(idxNodeId),
        count: idxList?.length,
        indexCollection: { db: db.name, name: coll.name }
      })
      if ((includeCollapsed || idxExpanded) && idxList) {
        for (const ix of idxList) {
          const keySpec = Object.entries(ix.key)
            .map(([k, v]) => `${k}: ${formatScalar(v).text}`)
            .join(', ')
          rows.push({
            type: 'tree',
            id: `${idxNodeId}:${ix.name}`,
            connId,
            depth: 4,
            label: `${ix.name} { ${keySpec} }${ix.unique ? ' · unique' : ''}`,
            tooltip: ix.name,
            indexName: ix.name,
            icon: 'index',
            kind: 'index',
            expandable: false,
            expanded: false,
            loading: false,
            indexCollection: { db: db.name, name: coll.name }
          })
        }
        if (idxList.length === 0) {
          rows.push(leafNote(`${idxNodeId}:empty`, connId, 4, 'no indexes'))
        }
      }
    }

    if (colls.length === 0) {
      rows.push(leafNote(`${dbNodeId}:empty`, connId, 2, 'no collections'))
    }

    // Users are a database concept, shown after the database's collections.
    const usersNodeId = `${connId}:users:${db.name}`
    const usersExpanded = cat.expanded.has(usersNodeId)
    const usersList = cat.users[db.name]
    if (includeCollapsed && !dbExpanded && usersList === undefined) continue
    rows.push({
      type: 'tree',
      id: usersNodeId,
      connId,
      depth: 2,
      label: 'Users',
      icon: 'users',
      kind: 'users',
      expandable: true,
      expanded: usersExpanded,
      loading: cat.loading.has(usersNodeId),
      count: usersList?.length,
      database: db.name
    })
    if ((includeCollapsed || usersExpanded) && usersList) {
      for (const u of usersList) {
        rows.push({
          type: 'tree',
          id: `${usersNodeId}:${u.db}.${u.user}`,
          connId,
          depth: 3,
          label: `${u.user} (${u.roles.map((r) => r.role).join(', ') || 'no roles'})`,
          icon: 'user',
          kind: 'leaf',
          expandable: false,
          expanded: false,
          loading: false
        })
      }
      if (usersList.length === 0) {
        rows.push(leafNote(`${usersNodeId}:empty`, connId, 3, 'no users'))
      }
    }
  }

  return rows
}

function leafNote(id: string, connId: string, depth: number, label: string): TreeRow {
  return {
    type: 'tree',
    id,
    connId,
    depth,
    label,
    icon: '',
    kind: 'leaf',
    expandable: false,
    expanded: false,
    loading: false
  }
}
