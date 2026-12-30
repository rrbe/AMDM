import { writeJson } from './writeJson'
import { randomUUID } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from '#desktop'
import { deleteQueries, undoQueryDeletion } from './queryDeletion'
import type {
  HistoryEntry,
  QueryDeletion,
  QuerySource,
  SavedQuery,
  SavedQueryInput
} from '../../shared/types'

interface QueryFile {
  version: 1
  queries: SavedQuery[]
  history: HistoryEntry[]
}

/** Persists saved queries + execution history to a JSON file in userData. */
class QueryStore {
  private filePath = ''
  private data: QueryFile = { version: 1, queries: [], history: [] }

  init(): void {
    this.filePath = join(app.getPath('userData'), 'queries.json')
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<QueryFile>
        this.data = {
          version: 1,
          queries: parsed.queries ?? [],
          history: parsed.history ?? []
        }
      } catch {
        this.data = { version: 1, queries: [], history: [] }
      }
    }
  }

  private persist(): void {
    writeJson(this.filePath, this.data)
  }

  // --- saved queries ---
  listQueries(): SavedQuery[] {
    return this.data.queries
  }

  saveQuery(input: SavedQueryInput): SavedQuery {
    const now = Date.now()
    const id = input.id || randomUUID()
    const existing = this.data.queries.find((q) => q.id === id)
    const folder = input.folder?.trim()
    const q: SavedQuery = {
      id,
      name: input.name,
      code: input.code,
      connectionId: input.connectionId,
      database: input.database,
      folder: folder || undefined,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }
    const idx = this.data.queries.findIndex((x) => x.id === id)
    const queries = this.data.queries.slice()
    if (idx >= 0) queries[idx] = q
    else queries.push(q)
    writeJson(this.filePath, { ...this.data, queries })
    this.data.queries = queries
    return q
  }

  deleteQueries(source: QuerySource, ids: string[]): QueryDeletion {
    return deleteQueries(this.data, source, ids, (next) => writeJson(this.filePath, next))
  }

  undoDelete(token: string, limit: number): void {
    undoQueryDeletion(this.data, token, limit, (next) => writeJson(this.filePath, next))
  }

  // --- history ---
  listHistory(): HistoryEntry[] {
    return this.data.history
  }

  addHistory(
    entry: {
      code: string
      connectionId: string
      database: string
      ok: boolean
      summary?: string
    },
    limit: number
  ): void {
    const cap = Math.max(1, Math.floor(limit) || 1)
    const item: HistoryEntry = {
      id: randomUUID(),
      ranAt: Date.now(),
      ...entry
    }
    const history = [item, ...this.data.history.slice(0, cap - 1)]
    writeJson(this.filePath, { ...this.data, history })
    this.data.history = history
  }

  trimHistory(limit: number): void {
    const cap = Math.max(1, Math.floor(limit) || 1)
    if (this.data.history.length <= cap) return
    this.data.history.length = cap
    this.persist()
  }
}

export const queryStore = new QueryStore()
