import type { CollectionInfo, DatabaseInfo, IndexInfo, UserInfo } from '@shared/types'
import { schemaPanelKey } from '@renderer/lib/schemaPanel'
import type { CatalogSearchSnapshot } from '@renderer/lib/catalogSearch'
import { appNotice, errMessage, tr } from './notices'
import type { AppState, GetAppState, SetAppState, StoreSlice } from './useAppStore'

/** Loaded children for a catalog node, keyed by a synthetic node id. */
export interface CatalogState {
  owner: symbol
  /** db name -> collections (undefined = not loaded yet). */
  collections: Record<string, CollectionInfo[] | undefined>
  /** `${db}` -> databases loaded flag handled separately. */
  databases?: DatabaseInfo[]
  /** `${db}/${coll}` -> indexes. */
  indexes: Record<string, IndexInfo[] | undefined>
  /** `${db}` -> users. */
  users: Record<string, UserInfo[] | undefined>
  /** Set of expanded node ids in the tree. */
  expanded: Set<string>
  /** Set of node ids currently loading. */
  loading: Set<string>
}

export function emptyCatalog(): CatalogState {
  return {
    owner: Symbol(),
    collections: {},
    databases: undefined,
    indexes: {},
    users: {},
    expanded: new Set(),
    loading: new Set()
  }
}

export type NodeKind = 'database' | 'collection' | 'indexes' | 'users'
export interface NodePayload {
  db?: string
  coll?: string
}

/** Helper to flip a node's loading flag immutably. */
function withLoading(
  s: AppState,
  connId: string,
  nodeId: string,
  on: boolean
): Pick<AppState, 'catalogs'> {
  const c = s.catalogs[connId] ?? emptyCatalog()
  const loading = new Set(c.loading)
  if (on) loading.add(nodeId)
  else loading.delete(nodeId)
  return { catalogs: { ...s.catalogs, [connId]: { ...c, loading } } }
}

function beginLoad(set: SetAppState, get: GetAppState, connId: string, nodeId: string) {
  set((s) => withLoading(s, connId, nodeId, true))
  const owner = get().catalogs[connId].owner
  return () => get().catalogs[connId]?.owner === owner
}

export interface CatalogSlice {
  catalogs: Record<string, CatalogState>
  /** Namespace-only snapshots retained for offline search until reconnect/delete. */
  catalogSearchSnapshots: Record<string, CatalogSearchSnapshot>
  /** Connection ids whose database subtree is expanded in the unified explorer. */
  expandedConnections: Set<string>

  /** Sampled field names for autocomplete, keyed `${connId}:${db}.${coll}`. */
  fieldCache: Record<string, string[]>

  /** Expand/collapse a connection's database subtree in the explorer. */
  toggleConnectionExpanded(id: string): void
  /** Reveal already-loaded catalog ancestors without fetching or opening a query. */
  revealCatalog(connId: string, ancestors: string[]): void

  // ---- actions: catalog ----
  toggleNode(connId: string, nodeId: string, kind: NodeKind, payload: NodePayload): Promise<void>
  loadDatabases(connId: string): Promise<void>
  loadCollections(connId: string, db: string): Promise<void>
  /** Refresh one collection's estimated document count and indexes together. */
  refreshCollection(connId: string, db: string, coll: string): Promise<void>
  dropCollection(connId: string, db: string, coll: string): Promise<void>
  loadIndexes(connId: string, db: string, coll: string): Promise<void>
  loadUsers(connId: string, db: string): Promise<void>

  /** Fetch (and cache) sampled field names for a collection. */
  sampleFields(connId: string, db: string, coll: string): Promise<string[]>
  /** Synchronous read of cached field names (for completion sources). */
  getFields(connId: string, db: string, coll: string): string[]
}

export const createCatalogSlice: StoreSlice<CatalogSlice> = (set, get) => ({
  catalogs: {},
  catalogSearchSnapshots: {},
  expandedConnections: new Set(),

  fieldCache: {},

  revealCatalog(connId, ancestors) {
    set((s) => {
      if (s.statuses[connId]?.state !== 'connected') return s
      const expandedConnections = new Set(s.expandedConnections).add(connId)
      const catalog = s.catalogs[connId]
      if (!catalog) return { expandedConnections }
      const expanded = new Set(catalog.expanded)
      for (const id of ancestors) expanded.add(id)
      return {
        expandedConnections,
        catalogs: { ...s.catalogs, [connId]: { ...catalog, expanded } }
      }
    })
  },

  toggleConnectionExpanded(id) {
    set((s) => {
      const expandedConnections = new Set(s.expandedConnections)
      if (expandedConnections.has(id)) expandedConnections.delete(id)
      else expandedConnections.add(id)
      return { expandedConnections }
    })
  },

  async toggleNode(connId, nodeId, kind, payload) {
    const cat = get().catalogs[connId] ?? emptyCatalog()
    const wasExpanded = cat.expanded.has(nodeId)

    // Collapse: just toggle off, keep cached children.
    if (wasExpanded) {
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        const expanded = new Set(c.expanded)
        expanded.delete(nodeId)
        return { catalogs: { ...s.catalogs, [connId]: { ...c, expanded } } }
      })
      return
    }

    // Expand: mark expanded, then lazily load children if not already cached.
    set((s) => {
      const c = s.catalogs[connId] ?? emptyCatalog()
      const expanded = new Set(c.expanded)
      expanded.add(nodeId)
      return { catalogs: { ...s.catalogs, [connId]: { ...c, expanded } } }
    })

    if (kind === 'database' && payload.db) {
      if (get().catalogs[connId]?.collections[payload.db] === undefined) {
        await get().loadCollections(connId, payload.db)
      }
    } else if (kind === 'collection' && payload.db && payload.coll) {
      const db = payload.db
      const coll = payload.coll
      const collection = get().catalogs[connId]?.collections[db]?.find((item) => item.name === coll)
      if (
        collection &&
        collection.type !== 'view' &&
        collection.estimatedCount === undefined &&
        !get().catalogs[connId]?.loading.has(nodeId)
      ) {
        void get().refreshCollection(connId, db, coll)
      }
    } else if (kind === 'indexes' && payload.db && payload.coll) {
      const key = `${payload.db}/${payload.coll}`
      const cat = get().catalogs[connId]
      if (cat?.indexes[key] === undefined && !cat.loading.has(`${connId}:coll:${key}`)) {
        await get().loadIndexes(connId, payload.db, payload.coll)
      }
    } else if (kind === 'users' && payload.db) {
      if (get().catalogs[connId]?.users[payload.db] === undefined) {
        await get().loadUsers(connId, payload.db)
      }
    }
  },

  async loadDatabases(connId) {
    const nodeId = `${connId}:databases`
    const ownsRequest = beginLoad(set, get, connId, nodeId)
    try {
      const databases = await window.api.catalog.databases(connId)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return { catalogs: { ...s.catalogs, [connId]: { ...c, databases } } }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadDatabasesFailed', { error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:databases`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async loadCollections(connId, db) {
    const nodeId = `${connId}:db:${db}`
    const ownsRequest = beginLoad(set, get, connId, nodeId)
    try {
      const collections = await window.api.catalog.collections(connId, db)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return {
          catalogs: {
            ...s.catalogs,
            [connId]: { ...c, collections: { ...c.collections, [db]: collections } }
          }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadCollectionsFailed', { db, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:collections`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async dropCollection(connId, db, coll) {
    const nodeId = `${connId}:coll:${db}/${coll}`
    if (get().catalogs[connId]?.loading.has(nodeId)) return
    const ownsRequest = beginLoad(set, get, connId, nodeId)
    try {
      await window.api.catalog.dropCollection(connId, db, coll)
      if (!ownsRequest()) return
      set((s) => {
        const fieldCache = { ...s.fieldCache }
        delete fieldCache[`${connId}:${db}.${coll}`]
        const schemaPanels = { ...s.schemaPanels }
        delete schemaPanels[
          schemaPanelKey({ connectionId: connId, database: db, collection: coll })
        ]
        const catalog = s.catalogs[connId]
        const indexes = { ...catalog.indexes }
        delete indexes[`${db}/${coll}`]
        const expanded = new Set(catalog.expanded)
        expanded.delete(nodeId)
        expanded.delete(`${connId}:idx:${db}/${coll}`)
        return {
          fieldCache,
          schemaPanels,
          catalogs: {
            ...s.catalogs,
            [connId]: {
              ...catalog,
              collections: {
                ...catalog.collections,
                [db]: catalog.collections[db]?.filter((collection) => collection.name !== coll)
              },
              indexes,
              expanded
            }
          }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.dropCollectionFailed', { target: `${db}.${coll}`, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:${coll}:drop`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async refreshCollection(connId, db, coll) {
    const nodeId = `${connId}:coll:${db}/${coll}`
    const catalog = get().catalogs[connId]
    const collection = catalog?.collections[db]?.find((item) => item.name === coll)
    if (!collection || collection.type === 'view' || catalog.loading.has(nodeId)) return

    const ownsRequest = beginLoad(set, get, connId, nodeId)
    try {
      const [estimatedCount, indexes] = await Promise.all([
        window.api.catalog.collectionCount(connId, db, coll),
        window.api.catalog.indexes(connId, db, coll)
      ])
      set((s) => {
        const c = s.catalogs[connId]
        const collections = c?.collections[db]
        if (!c || !collections?.includes(collection)) return {}
        return {
          catalogs: {
            ...s.catalogs,
            [connId]: {
              ...c,
              collections: {
                ...c.collections,
                [db]: collections.map((item) =>
                  item.name === coll ? { ...item, estimatedCount } : item
                )
              },
              indexes: { ...c.indexes, [`${db}/${coll}`]: indexes }
            }
          }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.refreshFailed', { error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:${coll}:refresh`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async loadIndexes(connId, db, coll) {
    const key = `${db}/${coll}`
    const nodeId = `${connId}:idx:${key}`
    const ownsRequest = beginLoad(set, get, connId, nodeId)
    try {
      const indexes = await window.api.catalog.indexes(connId, db, coll)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return {
          catalogs: {
            ...s.catalogs,
            [connId]: { ...c, indexes: { ...c.indexes, [key]: indexes } }
          }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadIndexesFailed', { key, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${key}:indexes`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async loadUsers(connId, db) {
    const nodeId = `${connId}:users:${db}`
    const ownsRequest = beginLoad(set, get, connId, nodeId)
    try {
      const users = await window.api.catalog.users(connId, db)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return {
          catalogs: { ...s.catalogs, [connId]: { ...c, users: { ...c.users, [db]: users } } }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadUsersFailed', { db, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:users`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async sampleFields(connId, db, coll) {
    const key = `${connId}:${db}.${coll}`
    const catalog = get().catalogs[connId]
    if (!catalog) return []
    const cached = get().fieldCache[key]
    if (cached) return cached
    try {
      const fields = await window.api.catalog.sampleFields(connId, db, coll)
      const current = get().catalogs[connId]
      if (current?.owner !== catalog.owner) return []
      if (
        catalog.collections[db]?.some((item) => item.name === coll) &&
        !current.collections[db]?.some((item) => item.name === coll)
      )
        return []
      set((s) => ({ fieldCache: { ...s.fieldCache, [key]: fields } }))
      return fields
    } catch {
      return []
    }
  },

  getFields(connId, db, coll) {
    return get().fieldCache[`${connId}:${db}.${coll}`] ?? []
  }
})
