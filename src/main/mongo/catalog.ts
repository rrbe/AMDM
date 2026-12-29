import type { MongoClient } from 'mongodb'
import { readAuthorization } from './authorization'
import type { CollectionInfo, DatabaseInfo, IndexInfo, UserInfo } from '../../shared/types'
import type { SessionManager } from './sessionManager'
import {
  dropCollectionOnDb,
  estimateCollectionCountOnDb,
  listCollectionsOnDb,
  listIndexesOnDb,
  sampleFieldsOnDb
} from './catalogCore'

/**
 * True when an error is the benign result of a concurrent disconnect: a lazy
 * catalog fetch was still in flight when `client.close()` interrupted its
 * checked-out connection (MongoClientClosedError), or the session was already
 * torn down before the op started (getClient → "not open"). The result is no
 * longer needed, so callers swallow these and return an empty result instead
 * of rejecting the IPC handler (which Electron would log as an error).
 */
export function isClientClosed(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const closedNames = new Set([
    'MongoClientClosedError',
    'MongoNotConnectedError',
    'MongoTopologyClosedError',
    'MongoExpiredSessionError'
  ])
  if (closedNames.has(err.name)) return true
  return /client was closed|Connection is not open|Topology is closed/i.test(err.message)
}

/** Run a catalog op, treating a concurrent-disconnect race as an empty result. */
export async function guardClosed<T>(op: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await op()
  } catch (err) {
    if (isClientClosed(err)) return fallback
    throw err
  }
}

export async function listDatabases(
  connectionId: string,
  sessions: SessionManager
): Promise<DatabaseInfo[]> {
  return guardClosed(async () => {
    const client = sessions.getClient(connectionId)
    // Two independent admin commands — fire them concurrently so the
    // Compass-parity privilege probe adds no latency on top of listDatabases.
    // authorizedDatabaseNames swallows its own errors, so Promise.all only
    // rejects if listDatabases itself fails (handled by guardClosed).
    const [res, authorizedNames] = await Promise.all([
      client.db('admin').admin().listDatabases(),
      authorizedDatabaseNames(client)
    ])
    const byName = new Map<string, DatabaseInfo>()
    for (const d of res.databases) {
      byName.set(d.name, {
        name: d.name,
        sizeOnDisk: typeof d.sizeOnDisk === 'number' ? d.sizeOnDisk : undefined,
        empty: d.empty
      })
    }
    // Compass parity: a database the user is authorized on but that holds no
    // data yet is NOT returned by listDatabases. Surface those too (as empty),
    // derived from the authenticated user's privileges, so the tree matches
    // what Compass shows (dashed/empty databases).
    for (const name of authorizedNames) {
      if (!byName.has(name)) byName.set(name, { name, empty: true })
    }
    return [...byName.values()]
  }, [])
}

/**
 * Database names the current user is explicitly authorized on, taken from the
 * privileges that `connectionStatus` reports (each privilege's `resource.db`).
 * `showPrivileges: true` flattens every granted role into concrete privileges,
 * so a `readWrite@somedb` grant surfaces `somedb` even when it has no data.
 * Cluster-wide privileges (`resource.db === ''`) are skipped — they target "any
 * database", not a specific one. Never throws: a probe failure (e.g. an
 * unsupported command on a compatible server) just yields no extra databases.
 */
async function authorizedDatabaseNames(client: MongoClient): Promise<string[]> {
  const { authorization } = await readAuthorization(client)
  const names = new Set<string>()
  for (const p of authorization?.privileges ?? []) {
    const db = p.resource.db
    if (typeof db === 'string' && db !== '') names.add(db)
  }
  return [...names]
}

export async function listCollections(
  connectionId: string,
  database: string,
  sessions: SessionManager
): Promise<CollectionInfo[]> {
  return guardClosed(() => listCollectionsOnDb(sessions.getClient(connectionId).db(database)), [])
}

export async function estimateCollectionCount(
  connectionId: string,
  database: string,
  collection: string,
  sessions: SessionManager
): Promise<number> {
  return guardClosed(
    () => estimateCollectionCountOnDb(sessions.getClient(connectionId).db(database), collection),
    0
  )
}

export async function listIndexes(
  connectionId: string,
  database: string,
  collection: string,
  sessions: SessionManager
): Promise<IndexInfo[]> {
  return guardClosed(
    () => listIndexesOnDb(sessions.getClient(connectionId).db(database), collection),
    []
  )
}

// --- field sampling for autocomplete (bounded + cached) ---

const SAMPLE_LIMIT = 50
const fieldCache = new Map<string, Promise<string[]>>()

/** Destructive catalog operations must surface disconnects and server failures. */
export async function dropCollection(
  connectionId: string,
  database: string,
  collection: string,
  options: { timeoutMS: number; signal: AbortSignal },
  sessions: SessionManager
): Promise<void> {
  await dropCollectionOnDb(sessions.getClient(connectionId).db(database), collection, options)
  fieldCache.delete(`${connectionId}:${database}.${collection}`)
}

/**
 * Sample a bounded number of documents and return their (dot-pathed) field
 * names for autocomplete. Cached per connection+namespace for the session.
 * Field extraction runs in the serializer worker to avoid blocking the main thread.
 */
export async function sampleFields(
  connectionId: string,
  database: string,
  collection: string,
  sessions: SessionManager
): Promise<string[]> {
  const cacheKey = `${connectionId}:${database}.${collection}`
  // Cache the in-flight work. A disconnect or drop can now discard the entry
  // without a late response putting it back into a new session.
  return guardClosed(async () => {
    const cached = fieldCache.get(cacheKey)
    if (cached) return cached
    const db = sessions.getClient(connectionId).db(database)
    const pending = sampleFieldsOnDb(db, collection, SAMPLE_LIMIT)
    if (fieldCache.size >= 500) fieldCache.delete(fieldCache.keys().next().value!)
    fieldCache.set(cacheKey, pending)
    try {
      return await pending
    } catch (error) {
      if (fieldCache.get(cacheKey) === pending) fieldCache.delete(cacheKey)
      throw error
    }
  }, [])
}

export async function listUsers(
  connectionId: string,
  database: string,
  sessions: SessionManager
): Promise<UserInfo[]> {
  // Insufficient privileges / unsupported (inner catch) and disconnect races
  // (guardClosed) both surface as an empty list rather than an error.
  return guardClosed(async () => {
    const client = sessions.getClient(connectionId)
    try {
      const res = (await client.db(database).command({ usersInfo: 1 })) as {
        users?: Array<{ user: string; db: string; roles: Array<{ role: string; db: string }> }>
      }
      return (res.users ?? []).map((u) => ({ user: u.user, db: u.db, roles: u.roles ?? [] }))
    } catch (err) {
      if (isClientClosed(err)) throw err // let guardClosed handle the race
      return []
    }
  }, [])
}

export function clearFieldCache(connectionId: string): void {
  for (const key of fieldCache.keys()) {
    if (key.startsWith(`${connectionId}:`)) fieldCache.delete(key)
  }
}
