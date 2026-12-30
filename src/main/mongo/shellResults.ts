import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FindCursor, type Document, type FindOptions, type MongoClient } from 'mongodb'
import type { ResultRange, ShellResult, ShellResultTotal } from '../../shared/types'
import { serializerPool } from '../workers/serializerPool'
import { withAbort } from './shellSupport'

interface ResultCursor {
  hasNext(): Promise<boolean>
  next(): Promise<unknown>
  close(): Promise<void>
}

const CHUNK_SIZE = 50
const READ_TIMEOUT_MS = 30_000

/** A single execution's cursor and disk-backed pages. Only the requested page
 * crosses IPC; visiting a page never evaluates the user's script again. */
export class ShellResultSession {
  readonly id = randomUUID()
  private directory?: string
  private chunks: { from: number; count: number; path: string }[] = []
  private loaded = 0
  private documentSource?: ShellResult['documentSource']
  private cursor?: ResultCursor
  private exhausted = false
  private closed = false
  private failure?: unknown
  private reading: Promise<unknown> = Promise.resolve()
  private counting?: Promise<void>
  private cleanup?: () => Promise<void>
  private total: ShellResultTotal = { totalStatus: 'unknown' }

  constructor(
    readonly connectionId: string,
    readonly ownerId: number | string,
    readonly controller: AbortController,
    private timeoutMS: number
  ) {}

  get retainsCursor(): boolean {
    return !!this.cursor
  }

  retainCleanup(cleanup: () => Promise<void>): void {
    this.cleanup = cleanup
  }

  async capture(
    value: unknown[] | ResultCursor,
    nativeFind?: FindCursor,
    documentSource?: ShellResult['documentSource']
  ): Promise<void> {
    this.documentSource = documentSource
    const capturing = this.reading.then(() => this.captureValue(value, nativeFind))
    this.reading = capturing.catch(() => {})
    return capturing
  }

  private async captureValue(
    value: unknown[] | ResultCursor,
    nativeFind?: FindCursor
  ): Promise<void> {
    if (this.closed) throw new Error('Result is closed')
    if (Array.isArray(value)) {
      for (let from = 0; from < value.length; from += CHUNK_SIZE) {
        await this.append(value.slice(from, from + CHUNK_SIZE))
      }
      this.exhausted = true
      this.total = { totalStatus: 'known', totalCount: this.loaded }
    } else {
      this.cursor = value
      if (nativeFind && !nativeFind.id) this.countFind(nativeFind)
    }
  }

  private countFind(cursor: FindCursor): void {
    // The pinned Driver stores the original filter/options here. Do not parse
    // or rerun arbitrary Shell code to reconstruct a count query.
    const { cursorFilter, findOptions, client } = cursor as unknown as {
      cursorFilter: Document
      findOptions: FindOptions
      client: MongoClient
    }
    if (
      findOptions.min ||
      findOptions.max ||
      findOptions.tailable ||
      findOptions.session?.inTransaction()
    )
      return
    this.total = { totalStatus: 'counting' }
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
    this.counting = client
      .db(cursor.namespace.db)
      .collection(cursor.namespace.collection!)
      .countDocuments(cursorFilter, {
        ...(findOptions.skip ? { skip: findOptions.skip } : {}),
        ...(findOptions.limit ? { limit: Math.abs(findOptions.limit) } : {}),
        collation: findOptions.collation,
        hint: findOptions.hint,
        readConcern: cursor.readConcern,
        readPreference: cursor.readPreference,
        maxTimeMS: Math.min(this.timeoutMS || READ_TIMEOUT_MS, READ_TIMEOUT_MS),
        signal
      })
      .then(
        (totalCount) => {
          if (!this.exhausted && !this.closed) this.total = { totalStatus: 'known', totalCount }
        },
        () => {
          if (!this.exhausted && !this.closed) this.total = { totalStatus: 'unavailable' }
        }
      )
  }

  async getTotal(): Promise<ShellResultTotal> {
    if (this.total.totalStatus === 'counting') await this.counting
    return this.total
  }

  private async append(documents: unknown[]): Promise<unknown[]> {
    if (this.closed) throw new Error('Result is closed')
    this.directory ??= await mkdtemp(join(tmpdir(), 'amdm-result-'))
    const data = await withAbort(serializerPool.serialize(documents), this.controller.signal)
    const path = join(this.directory, `${this.chunks.length}.json`)
    await writeFile(path, JSON.stringify(data), { mode: 0o600, signal: this.controller.signal })
    this.chunks.push({ from: this.loaded, count: documents.length, path })
    this.loaded += documents.length
    return data
  }

  private async finishCursor(): Promise<void> {
    const cursor = this.cursor
    this.cursor = undefined
    try {
      await cursor?.close()
    } finally {
      const cleanup = this.cleanup
      this.cleanup = undefined
      await cleanup?.()
    }
  }

  async page(skip: number, pageSize: number): Promise<ShellResult> {
    // A cursor cannot be advanced by concurrent page requests.
    const reading = this.reading.then(() => this.readPage(skip, pageSize))
    this.reading = reading.catch(() => {})
    return reading
  }

  private async readPage(skip: number, pageSize: number): Promise<ShellResult> {
    if (this.closed) throw new Error('Result is closed. Run the query again.')
    if (skip > this.loaded) throw new Error('Page offset exceeds loaded results')
    const end = skip + pageSize
    const documents: unknown[] = []
    // Only the previously loaded prefix needs disk I/O. New chunks are already
    // canonical EJSON when append finishes writing them for later visits.
    const count = Math.min(end, this.loaded) - skip
    if (count > 0) {
      for await (const doc of this.cachedDocuments({ skip, count })) documents.push(doc)
    }
    if (!this.exhausted && this.loaded < end) {
      if (this.failure) throw this.failure
      const timer = setTimeout(
        () => this.controller.abort(new DOMException('Result reading timed out', 'TimeoutError')),
        this.timeoutMS || READ_TIMEOUT_MS
      )
      try {
        while (this.cursor && this.loaded < end) {
          const chunk: unknown[] = []
          while (
            chunk.length < Math.min(CHUNK_SIZE, end - this.loaded) &&
            (await withAbort(this.cursor.hasNext(), this.controller.signal))
          ) {
            chunk.push(await withAbort(this.cursor.next(), this.controller.signal))
          }
          if (chunk.length) documents.push(...(await this.append(chunk)))
          if (!(await withAbort(this.cursor.hasNext(), this.controller.signal))) {
            this.exhausted = true
            this.total = { totalStatus: 'known', totalCount: this.loaded }
            await this.finishCursor()
          }
        }
      } catch (error) {
        this.failure = error
        await this.finishCursor()
        throw error
      } finally {
        clearTimeout(timer)
      }
    }
    if (this.closed) throw new Error('Result is closed')
    return {
      kind: 'documents',
      data: documents,
      count: documents.length,
      resultId: this.id,
      pageSize,
      skip,
      pageable: true,
      ...(this.documentSource && { documentSource: this.documentSource }),
      truncated: !this.exhausted || end < this.loaded,
      ...this.total
    }
  }

  /** Read only already captured rows. Export never advances or cancels a live cursor. */
  async *cachedDocuments(
    { skip, count, indexes }: Omit<ResultRange, 'resultId'>,
    signal?: AbortSignal
  ): AsyncGenerator<unknown> {
    if (
      !Number.isSafeInteger(skip) ||
      !Number.isSafeInteger(count) ||
      skip < 0 ||
      count < 0 ||
      skip + count > this.loaded
    )
      throw new Error('Invalid result range')
    let chunk: (typeof this.chunks)[number] | undefined
    let data: unknown[] = []
    const size = indexes?.length ?? count
    for (let i = 0; i < size; i++) {
      signal?.throwIfAborted()
      if (this.closed) throw new Error('Result is closed')
      const index = indexes ? indexes[i] : i
      if (!Number.isSafeInteger(index) || index < 0 || index >= count)
        throw new Error('Invalid result index')
      const position = skip + index
      if (!chunk || position < chunk.from || position >= chunk.from + chunk.count) {
        let low = 0
        let high = this.chunks.length - 1
        while (low < high) {
          const mid = (low + high + 1) >>> 1
          if (this.chunks[mid].from <= position) low = mid
          else high = mid - 1
        }
        chunk = this.chunks[low]
        data = JSON.parse(await readFile(chunk.path, { encoding: 'utf8', signal })) as unknown[]
      }
      yield data[position - chunk.from]
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.controller.abort(new Error('Result is closed'))
    await this.reading
    try {
      await this.finishCursor()
    } finally {
      await this.counting
      if (this.directory) await rm(this.directory, { recursive: true, force: true })
      this.chunks = []
    }
  }
}

class ShellResults {
  private results = new Map<string, ShellResultSession>()

  create(
    connectionId: string,
    ownerId: number | string,
    controller: AbortController,
    timeoutMS: number
  ): ShellResultSession {
    const result = new ShellResultSession(connectionId, ownerId, controller, timeoutMS)
    this.results.set(result.id, result)
    return result
  }

  get(id: string, ownerId: number | string): ShellResultSession {
    const result = this.results.get(id)
    if (!result || result.ownerId !== ownerId)
      throw new Error('Result is closed. Run the query again.')
    return result
  }

  async release(id: string, ownerId: number | string): Promise<void> {
    const result = this.results.get(id)
    if (!result || result.ownerId !== ownerId) return
    this.results.delete(id)
    await result.close()
  }

  async closeConnection(connectionId: string): Promise<void> {
    await Promise.all(
      [...this.results.values()]
        .filter((r) => r.connectionId === connectionId)
        .map((r) => this.release(r.id, r.ownerId))
    )
  }

  async closeOwner(ownerId: number | string): Promise<void> {
    await Promise.all(
      [...this.results.values()]
        .filter((r) => r.ownerId === ownerId)
        .map((r) => this.release(r.id, ownerId))
    )
  }
}

export const shellResults = new ShellResults()
