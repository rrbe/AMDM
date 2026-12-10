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
  const options = { timeoutMS: timeoutMS > 0 ? timeoutMS : undefined, signal }
  const docs = await db
    .collection(collection)
    .aggregate([{ $sample: { size } }], options)
    .toArray()
  const analysis = await serializerPool.analyzeSchema(docs)
  return { ...analysis, analyzedAt: Date.now() }
}
