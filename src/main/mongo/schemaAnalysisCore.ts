import type { Db } from 'mongodb'
import type { SchemaAnalysis } from '../../shared/types'
import { SCHEMA_SAMPLE_SIZE } from '../../shared/schemaStoreCore'
import { serializerPool } from '../workers/serializerPool'

/** Driver-facing core: bounded random sample, then off-thread inference. */
export async function analyzeCollectionSchemaOnDb(
  db: Db,
  collection: string,
  timeoutMS: number,
  sampleSize = SCHEMA_SAMPLE_SIZE,
  signal?: AbortSignal
): Promise<SchemaAnalysis> {
  const size = Math.min(SCHEMA_SAMPLE_SIZE, Math.max(1, Math.floor(sampleSize) || 1))
  const timeout = timeoutMS > 0 ? AbortSignal.timeout(timeoutMS) : undefined
  const querySignal = signal && timeout ? AbortSignal.any([signal, timeout]) : (signal ?? timeout)
  const docs = await db
    .collection(collection)
    .aggregate([{ $sample: { size } }], { signal: querySignal })
    .toArray()
  const analysis = await serializerPool.analyzeSchema(docs)
  return { ...analysis, analyzedAt: Date.now() }
}
