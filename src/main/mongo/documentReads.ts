import type { DocReadRequest, DocReadResult } from '../../shared/types'
import { serializerPool } from '../workers/serializerPool'
import { readDocumentOnDb } from './docOpsCore'
import type { SessionManager } from './sessionManager'

type Owner = string | number

/** A refresh belongs to both a window/page and a connection. Either can close first. */
export class DocumentReads {
  private tasks = new Map<
    string,
    { owner: Owner; connectionId: string; controller: AbortController }
  >()

  constructor(private readonly sessions: Pick<SessionManager, 'getClient'>) {}

  async read(
    request: DocReadRequest,
    owner: Owner,
    timeoutMS: number,
    signal?: AbortSignal
  ): Promise<DocReadResult> {
    const { taskId, connectionId, database, collection, id } = request
    if (!taskId) return { ok: false, found: false, error: 'Missing document refresh task id.' }
    const key = `${owner}:${taskId}`
    const controller = new AbortController()
    this.cancel(taskId, owner)
    this.tasks.set(key, { owner, connectionId, controller })
    const cancellation = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    try {
      const db = this.sessions.getClient(connectionId).db(database)
      const document = await readDocumentOnDb(db, collection, id, {
        signal: cancellation,
        timeoutMS
      })
      cancellation.throwIfAborted()
      if (document === null) return { ok: true, found: false }
      const value = await serializerPool.serializeOne(document)
      cancellation.throwIfAborted()
      return { ok: true, found: true, document: value }
    } catch (error) {
      return {
        ok: false,
        found: false,
        error: error instanceof Error ? error.message : String(error)
      }
    } finally {
      if (this.tasks.get(key)?.controller === controller) this.tasks.delete(key)
    }
  }

  cancel(taskId: string, owner: Owner): boolean {
    const task = this.tasks.get(`${owner}:${taskId}`)
    if (!task || task.owner !== owner) return false
    task.controller.abort(new DOMException('Document refresh cancelled', 'AbortError'))
    return true
  }

  closeOwner(owner: Owner): void {
    for (const task of this.tasks.values()) if (task.owner === owner) task.controller.abort()
  }

  closeConnection(connectionId: string): void {
    for (const task of this.tasks.values())
      if (task.connectionId === connectionId) task.controller.abort()
  }
}
