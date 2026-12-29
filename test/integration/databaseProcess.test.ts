import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchDatabaseProcess } from '../../prototypes/database-process/host'
import { startMongo, type MongoHarness } from '../helpers/mongo'

let mongo: MongoHarness
beforeAll(async () => {
  mongo = await startMongo()
})
afterAll(async () => {
  await mongo?.stop()
})

const target = { connectionId: 'isolated', database: 'isolated' }
async function connect(host: Awaited<ReturnType<typeof launchDatabaseProcess>>) {
  const status = await host.call('connect', {
    id: target.connectionId,
    name: 'Isolated',
    useSrv: false,
    host: new URL(mongo.server.getUri()).host,
    auth: { type: 'none' },
    tls: { enabled: false },
    ssh: { enabled: false },
    createdAt: 0,
    updatedAt: 0
  })
  expect(status.state).toBe('connected')
}

describe('isolated database process prototype', () => {
  it('owns the cursor, pages a single execution, and handles concurrent cancellation and shutdown', async () => {
    const host = await launchDatabaseProcess()
    const { call } = host
    try {
      await connect(host)
      const db = mongo.client.db(target.database)
      await db.collection('items').insertMany(Array.from({ length: 6 }, (_, i) => ({ i })))
      const result = await call('execute', {
        ...target,
        pageSize: 2,
        code: 'db.log.insertOne({once:true}); db.items.find().sort({i:1})'
      })
      expect(result.kind).toBe('documents')
      const id = result.resultId!
      expect(await call('total', id)).toMatchObject({ totalCount: 6 })
      const page = await call('page', { resultId: id, execId: 'next', skip: 2, pageSize: 2 })
      expect(page.data).toMatchObject([{ i: { $numberInt: '2' } }, { i: { $numberInt: '3' } }])
      expect(await db.collection('log').countDocuments()).toBe(1)
      await call('release', id)
      await expect(call('total', id)).rejects.toThrow('closed')

      const waiting = call('execute', {
        ...target,
        execId: 'waiting',
        code: 'for (let n=0; n<10000; n++) await db.items.countDocuments()'
      })
      const other = await call('execute', { ...target, code: 'db.items.countDocuments()' })
      expect(other.data).toEqual({ $numberInt: '6' })
      expect(await call('abort', 'waiting')).toBe(true)
      await expect(waiting).resolves.toMatchObject({ kind: 'error', failureKind: 'cancelled' })

      const before = performance.now()
      const compute = call('execute', {
        ...target,
        code: 'let n=0; for(let i=0;i<6000000;i++) n+=Math.sqrt(i); n'
      })
      const tick = new Promise<number>((resolve) =>
        setTimeout(() => resolve(performance.now() - before), 10)
      )
      expect(await Promise.race([tick, compute])).toEqual(expect.any(Number))
      expect((await compute).kind).toBe('value')
      console.log('Database process timing (ms)', {
        hostTimer: Math.round(await tick),
        compute: Math.round(performance.now() - before)
      })
      const retained = await call('execute', { ...target, code: 'db.items.find()', pageSize: 1 })
      expect(retained.resultId).toBeTruthy()
      await call('disconnect', target.connectionId)
      await expect(call('total', retained.resultId!)).rejects.toThrow('closed')
      expect(
        (await readdir(host.directory)).filter((name) => name.startsWith('amdm-result-'))
      ).toEqual([])
    } finally {
      await host.close()
    }
    expect(existsSync(host.directory)).toBe(false)
  })

  it('rejects pending calls and reclaims cached pages when the child dies', async () => {
    const host = await launchDatabaseProcess()
    try {
      await connect(host)
      await host.call('execute', { ...target, code: '[{n:1},{n:2}]', pageSize: 1 })
      expect((await readdir(host.directory)).some((name) => name.startsWith('amdm-result-'))).toBe(
        true
      )
      const waiting = host.call('execute', { ...target, code: 'await new Promise(() => {})' })
      // Unresolved user promises can outlive cooperative cancellation.
      expect(await host.call('execute', { ...target, code: '42' })).toMatchObject({ kind: 'value' })
      host.kill()
      await expect(waiting).rejects.toThrow(/exited|closed|EPIPE/i)
      await host.closed
      expect(existsSync(host.directory)).toBe(false)
    } finally {
      await host.close()
    }
  })
})
