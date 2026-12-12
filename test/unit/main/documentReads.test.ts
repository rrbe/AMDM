import type { MongoClient } from 'mongodb'
import { describe, expect, it, vi } from 'vitest'
import { DocumentReads } from '../../../src/main/mongo/documentReads'
import { serializerPool } from '../../../src/main/workers/serializerPool'

vi.mock('../../../src/main/workers/serializerPool', () => ({
  serializerPool: { serializeOne: vi.fn() }
}))

const request = { taskId: 'read', connectionId: 'c', database: 'db', collection: 'people', id: 'a' }

function setup() {
  const pending: { signal: AbortSignal; resolve: (value: object | null) => void }[] = []
  const findOne = (_filter: unknown, { signal }: { signal: AbortSignal }) =>
    new Promise<object | null>((resolve) => pending.push({ signal, resolve }))
  const client = { db: () => ({ collection: () => ({ findOne }) }) } as unknown as MongoClient
  return { reads: new DocumentReads({ getClient: () => client }), pending }
}

describe('document refresh ownership', () => {
  it('cancels only the matching owner and keeps a replacement registered after late completion', async () => {
    const { reads, pending } = setup()
    const old = reads.read(request, 1, 1000)
    const other = reads.read(request, 2, 1000)
    const replacement = reads.read(request, 1, 1000)
    expect(pending.map((p) => p.signal.aborted)).toEqual([true, false, false])
    pending[0].resolve(null)
    expect(await old).toMatchObject({ ok: false })
    expect(reads.cancel(request.taskId, 1)).toBe(true)
    expect(pending.map((p) => p.signal.aborted)).toEqual([true, false, true])
    pending[1].resolve(null)
    pending[2].resolve(null)
    expect(await other).toEqual({ ok: true, found: false })
    expect(await replacement).toMatchObject({ ok: false })
    expect(reads.cancel(request.taskId, 1)).toBe(false)
  })

  it('discards serialization after disconnect and cancels pending reads when the page closes', async () => {
    const { reads, pending } = setup()
    const serializing = Promise.withResolvers<void>()
    const result = Promise.withResolvers<unknown>()
    vi.mocked(serializerPool.serializeOne).mockImplementationOnce(() => {
      serializing.resolve()
      return result.promise
    })
    const first = reads.read(request, 'page', 1000)
    const other = reads.read({ ...request, taskId: 'another', connectionId: 'd' }, 'page', 1000)
    pending[0].resolve({ _id: 'a' })
    await serializing.promise
    reads.closeConnection('c')
    expect(pending[1].signal.aborted).toBe(false)
    result.resolve({ _id: 'a' })
    expect(await first).toMatchObject({ ok: false, found: false })
    reads.closeOwner('page')
    expect(pending[1].signal.aborted).toBe(true)
    pending[1].resolve(null)
    expect(await other).toMatchObject({ ok: false })
  })
})
