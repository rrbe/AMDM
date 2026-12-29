/**
 * Catalog core (driver-only core + thin session
 * wrapper). These take a `Db` directly — no `sessionManager` — so they can be
 * integration-tested against a real MongoDB. `catalog.ts` wraps them with
 * session resolution, the disconnect-race guard, and field-sample caching.
 */
import { EJSON } from 'bson'
import type { Db } from 'mongodb'
import type { CollectionInfo, IndexInfo } from '../../shared/types'
import { serializerPool } from '../workers/serializerPool'

/** BSON → EJSON-canonical plain object (used for index key specs). */
export function toPlain(value: unknown): Record<string, unknown> {
  return JSON.parse(EJSON.stringify(value, { relaxed: false })) as Record<string, unknown>
}

export async function listCollectionsOnDb(db: Db): Promise<CollectionInfo[]> {
  // nameOnly:false to read `type` (collection/view/timeseries); we deliberately
  // Do not fetch per-collection counts here; catalog reads must stay bounded.
  const cols = await db.listCollections({}, { nameOnly: false }).toArray()
  return cols.map((c) => ({
    name: c.name,
    type: (c.type as CollectionInfo['type']) || 'collection'
  }))
}

export function estimateCollectionCountOnDb(db: Db, collection: string): Promise<number> {
  return db.collection(collection).estimatedDocumentCount()
}

export async function dropCollectionOnDb(
  db: Db,
  collection: string,
  options: { timeoutMS: number; signal: AbortSignal }
): Promise<void> {
  const { timeoutMS, signal } = options
  await db.command(
    { drop: collection },
    {
      signal: timeoutMS > 0 ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMS)]) : signal
    }
  )
}

export async function listIndexesOnDb(db: Db, collection: string): Promise<IndexInfo[]> {
  const idx = await db.collection(collection).indexes()
  return idx.map((i) => {
    const raw = i as Record<string, unknown>
    return {
      name: String(raw.name),
      key: toPlain(raw.key),
      unique: raw.unique === true,
      sparse: raw.sparse === true,
      ttlSeconds: typeof raw.expireAfterSeconds === 'number' ? raw.expireAfterSeconds : undefined
    }
  })
}

export async function sampleFieldsOnDb(
  db: Db,
  collection: string,
  limit: number
): Promise<string[]> {
  const docs = await db.collection(collection).find({}, { limit }).toArray()
  // Field extraction runs off the main thread via the serializer worker, with
  // an inline fallback so worker failure does not break catalog reads.
  return serializerPool.extractFields(docs)
}
