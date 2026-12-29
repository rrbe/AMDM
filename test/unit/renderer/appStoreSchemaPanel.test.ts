import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SchemaModel } from '../../../src/shared/types'
import { schemaPanelKey } from '../../../src/renderer/src/lib/schemaPanel'
import { useAppStore } from '../../../src/renderer/src/store/useAppStore'

const target = { connectionId: 'c1', database: 'shop', collection: 'orders' }
const other = { ...target, collection: 'customers' }
const model = (analyzedAt: number, sampleSize = 50): SchemaModel => ({
  target,
  analysis: {
    analyzedAt,
    sampleSize,
    fields: [],
    generated: { bsonType: 'object' }
  },
  draft: { bsonType: 'object' },
  draftUpdatedAt: analyzedAt
})

describe('shared Schema sidebar state', () => {
  beforeEach(() => useAppStore.setState(useAppStore.getInitialState(), true))
  afterEach(() => vi.unstubAllGlobals())

  it('loads only the local snapshot and retains view state when analysis changes', async () => {
    const get = vi.fn().mockResolvedValue(model(1))
    const analyze = vi.fn().mockResolvedValue(model(2))
    vi.stubGlobal('window', { api: { schemas: { get, analyze } } })
    await useAppStore.getState().loadSchemaModel(target)
    await useAppStore.getState().loadSchemaModel(target)
    expect(get).toHaveBeenCalledTimes(1)
    expect(analyze).not.toHaveBeenCalled()
    useAppStore.getState().updateSchemaPanel(target, {
      search: 'name',
      expanded: new Set(['profile']),
      scrollTop: 250
    })
    await useAppStore.getState().analyzeSchema(target)
    expect(useAppStore.getState().schemaPanels[schemaPanelKey(target)]).toMatchObject({
      model: model(2),
      search: 'name',
      scrollTop: 250,
      analyzing: false
    })
  })

  it('does not analyze a missing local snapshot', async () => {
    const analyze = vi.fn()
    vi.stubGlobal('window', {
      api: { schemas: { get: vi.fn().mockResolvedValue(null), analyze } }
    })
    expect(await useAppStore.getState().loadSchemaModel(target)).toBeNull()
    expect(useAppStore.getState().schemaPanels[schemaPanelKey(target)].model).toBeNull()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('does not overwrite a refreshed analysis with a late local snapshot', async () => {
    let resolve!: (value: SchemaModel) => void
    vi.stubGlobal('window', {
      api: {
        schemas: {
          get: () =>
            new Promise<SchemaModel>((done) => {
              resolve = done
            }),
          analyze: vi.fn().mockResolvedValue(model(2))
        }
      }
    })
    const loading = useAppStore.getState().loadSchemaModel(target)
    await useAppStore.getState().analyzeSchema(target)
    resolve(model(1))
    expect(await loading).toEqual(model(2))
  })

  it('keeps results owned by their namespace and suppresses duplicate analysis requests', async () => {
    let resolve!: (value: SchemaModel) => void
    const response = new Promise<SchemaModel>((done) => {
      resolve = done
    })
    const analyze = vi.fn(() => response)
    vi.stubGlobal('window', { api: { schemas: { analyze } } })
    const pending = useAppStore.getState().analyzeSchema(target)
    const duplicate = useAppStore.getState().analyzeSchema(target)
    await Promise.resolve()
    expect(analyze).toHaveBeenCalledTimes(1)
    useAppStore.getState().updateSchemaPanel(other, { search: 'email' })
    resolve(model(2))
    expect(await pending).toEqual(model(2))
    expect(await duplicate).toEqual(model(2))
    expect(useAppStore.getState().schemaPanels[schemaPanelKey(other)].model).toBeUndefined()
    expect(useAppStore.getState().schemaPanels[schemaPanelKey(other)].search).toBe('email')
  })

  it('releases connection state and rejects late analysis after reconnect creates a new owner', async () => {
    let resolve!: (value: SchemaModel) => void
    vi.stubGlobal('window', {
      api: {
        schemas: {
          analyze: () =>
            new Promise<SchemaModel>((done) => {
              resolve = done
            })
        },
        session: { disconnect: vi.fn().mockResolvedValue(undefined) }
      }
    })
    const pending = useAppStore.getState().analyzeSchema(target)
    await Promise.resolve()
    await useAppStore.getState().disconnect('c1')
    expect(useAppStore.getState().schemaPanels).toEqual({})
    useAppStore.getState().updateSchemaPanel(target, { search: 'new session' })
    resolve(model(2))
    expect(await pending).toBeNull()
    expect(useAppStore.getState().schemaPanels[schemaPanelKey(target)].model).toBeUndefined()
    expect(useAppStore.getState().notifications).toEqual([])
  })

  it('publishes each stage before requesting the next and retains it if the larger sample fails', async () => {
    const results = [
      Promise.withResolvers<SchemaModel>(),
      Promise.withResolvers<SchemaModel>(),
      Promise.withResolvers<SchemaModel>()
    ]
    const analyze = vi.fn((_target, size) => {
      return results[[1, 10, 50].indexOf(size)].promise
    })
    vi.stubGlobal('window', { api: { schemas: { analyze } } })
    const key = schemaPanelKey(target)
    const run = useAppStore.getState().analyzeSchema(target)
    await Promise.resolve()
    expect(analyze.mock.calls.map(([, size]) => size)).toEqual([1])

    results[0].resolve(model(1, 1))
    await Promise.resolve()
    expect(useAppStore.getState().schemaPanels[key]).toMatchObject({
      model: model(1, 1),
      analyzing: true
    })
    expect(analyze.mock.calls.map(([, size]) => size)).toEqual([1, 10])
    useAppStore
      .getState()
      .updateSchemaPanel(target, { expanded: new Set(['profile']), search: 'name' })

    results[1].resolve(model(2, 10))
    await Promise.resolve()
    expect(useAppStore.getState().schemaPanels[key]).toMatchObject({
      model: model(2, 10),
      analyzing: true,
      expanded: new Set(['profile']),
      search: 'name'
    })
    expect(analyze.mock.calls.map(([, size]) => size)).toEqual([1, 10, 50])

    results[2].reject(new Error('timed out'))
    await run
    expect(useAppStore.getState().schemaPanels[key]).toMatchObject({
      model: model(2, 10),
      analyzing: false,
      error: 'timed out'
    })
    expect(useAppStore.getState().notifications).toHaveLength(1)
  })

  it('stops sampling once a stage exhausts the collection', async () => {
    const analyze = vi.fn().mockResolvedValueOnce(model(1, 1)).mockResolvedValueOnce(model(2, 6))
    vi.stubGlobal('window', { api: { schemas: { analyze } } })
    expect(await useAppStore.getState().analyzeSchema(target)).toEqual(model(2, 6))
    expect(analyze.mock.calls).toEqual([
      [target, 1],
      [target, 10]
    ])
  })

  it('keeps the last snapshot on refresh failure and exposes the error once', async () => {
    vi.stubGlobal('window', {
      api: {
        schemas: {
          get: vi.fn().mockResolvedValue(model(1)),
          analyze: vi.fn().mockRejectedValue(new Error('not authorized'))
        }
      }
    })
    await useAppStore.getState().loadSchemaModel(target)
    await useAppStore.getState().analyzeSchema(target)
    expect(useAppStore.getState().schemaPanels[schemaPanelKey(target)]).toMatchObject({
      model: model(1),
      analyzing: false,
      error: 'not authorized'
    })
    expect(useAppStore.getState().notifications).toHaveLength(1)
  })
})
