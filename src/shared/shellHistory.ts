import type { HistoryEntry, ShellRequest, ShellResult } from './types'

function summary({ kind, count, elapsedMs, errorName }: ShellResult): string {
  if (kind === 'documents') return `${count ?? 0} docs · ${elapsedMs ?? 0}ms`
  if (kind === 'explain') return `explain · ${elapsedMs ?? 0}ms`
  if (kind === 'error') return errorName ?? 'error'
  return `${kind} · ${elapsedMs ?? 0}ms`
}

/** A completed script may already have written data. Always deliver its actual outcome. */
export async function recordShellHistory(
  { connectionId, database, code }: ShellRequest,
  result: ShellResult,
  save: (entry: Omit<HistoryEntry, 'id' | 'ranAt'>) => void | Promise<void>
): Promise<ShellResult> {
  try {
    await save({
      connectionId,
      database,
      code,
      ok: result.kind !== 'error',
      summary: summary(result)
    })
    return result
  } catch {
    return { ...result, historySaveFailed: true }
  }
}
