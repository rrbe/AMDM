import type { SchemaAnalysis, SchemaTarget } from '../../shared/types'
import type { SessionManager } from './sessionManager'
import { analyzeCollectionSchemaOnDb } from './schemaAnalysisCore'
import {
  schemaTargetKey,
  SCHEMA_SAMPLE_SIZES,
  type SchemaSampleSize
} from '../../shared/schemaStoreCore'

export async function analyzeCollectionSchema(
  sessions: SessionManager,
  target: SchemaTarget,
  timeoutMS: number,
  sampleSize: SchemaSampleSize,
  signal: AbortSignal
): Promise<SchemaAnalysis> {
  schemaTargetKey(target)
  if (!SCHEMA_SAMPLE_SIZES.includes(sampleSize)) throw new Error('Invalid Schema sample size.')
  const client = sessions.getClient(target.connectionId)
  const analysis = await analyzeCollectionSchemaOnDb(
    client.db(target.database),
    target.collection,
    timeoutMS,
    sampleSize,
    signal
  )
  signal.throwIfAborted()
  if (sessions.getClient(target.connectionId) !== client) throw new Error('Connection has changed.')
  return analysis
}
