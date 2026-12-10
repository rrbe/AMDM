import type { SchemaAnalysis, SchemaTarget } from '../../shared/types'
import { sessionManager } from './desktopSession'
import { analyzeCollectionSchemaOnDb } from './schemaAnalysisCore'
import { schemaTargetKey } from '../../shared/schemaStoreCore'

export async function analyzeCollectionSchema(
  target: SchemaTarget,
  timeoutMS: number,
  sampleSize: number,
  signal: AbortSignal
): Promise<SchemaAnalysis> {
  schemaTargetKey(target)
  const client = sessionManager.getClient(target.connectionId)
  const analysis = await analyzeCollectionSchemaOnDb(
    client.db(target.database), target.collection, timeoutMS, sampleSize, signal
  )
  signal.throwIfAborted()
  if (sessionManager.getClient(target.connectionId) !== client) throw new Error('Connection has changed.')
  return analysis
}
