/**
 * JSON-backed stores: queries/history, settings merge, and connection secrets.
 * The desktop app and safeStorage are faked (see helpers/desktop-mock.ts) and each
 * test runs against a fresh temp userData dir.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('#desktop', () => import('../../helpers/desktop-mock'))

import * as desktop from '../../helpers/desktop-mock'
import { queryStore } from '../../../src/main/store/queryStore'
import { settingsStore } from '../../../src/main/store/settingsStore'
import { connectionStore } from '../../../src/main/store/connectionStore'
import { schemaStore } from '../../../src/main/store/schemaStore'
import type {
  ConnectionInput,
  EditorColorScheme,
  SchemaAnalysis,
  SchemaTarget
} from '../../../src/shared/types'

let dir = ''

beforeEach(() => {
  dir = desktop.freshUserDataDir()
  desktop.safeStorage.available = true
  // Seed empty store files so init() resets in-memory state (init only reloads
  // when the file exists; a fresh dir alone would keep the prior test's data).
  desktop.seedStoreFile('queries.json', { version: 1, queries: [], history: [] })
  desktop.seedStoreFile('settings.json', { version: 1 })
  desktop.seedStoreFile('connections.json', { version: 1, connections: [] })
  desktop.seedStoreFile('schemas.json', { version: 1, models: {} })
  queryStore.init()
  settingsStore.init()
  connectionStore.init()
  schemaStore.init()
})

describe('queryStore — saved queries', () => {
  it('retains the original query when publishing an edit fails', () => {
    const original = queryStore.saveQuery({ name: 'q', code: 'original' })
    const path = join(dir, 'queries.json')
    renameSync(path, path + '.previous')
    mkdirSync(path)
    expect(() => queryStore.saveQuery({ ...original, code: 'changed' })).toThrow()
    expect(queryStore.listQueries()).toEqual([original])
    expect(readdirSync(dir).filter((file) => file.endsWith('.tmp'))).toEqual([])
  })

  it('upserts by id (save then update keeps a single entry)', () => {
    const saved = queryStore.saveQuery({ name: 'q1', code: 'db.a.find()' })
    expect(queryStore.listQueries()).toHaveLength(1)
    const updated = queryStore.saveQuery({ id: saved.id, name: 'q1-renamed', code: 'db.b.find()' })
    expect(updated.id).toBe(saved.id)
    expect(queryStore.listQueries()).toHaveLength(1)
    expect(queryStore.listQueries()[0].name).toBe('q1-renamed')
  })
  it('deletes only selected queries and keeps subsequent edits on undo', () => {
    const a = queryStore.saveQuery({ name: 'a', code: 'c', folder: 'Reports' })
    const b = queryStore.saveQuery({ name: 'b', code: 'c' })
    const c = queryStore.saveQuery({ name: 'c', code: 'c' })
    const batch = queryStore.deleteQueries('saved', [a.id, c.id, c.id, 'missing'])
    expect(batch.count).toBe(2)
    expect(queryStore.listQueries()).toEqual([b])
    const edited = queryStore.saveQuery({ id: b.id, name: 'new', code: 'd' })
    queryStore.undoDelete(batch.token, 1)
    expect(queryStore.listQueries()).toEqual([a, edited, c])
    expect(() => queryStore.undoDelete(batch.token, 1)).toThrow()
  })
})

describe('queryStore — history', () => {
  const entry = (code: string) => ({ code, connectionId: 'c', database: 'd', ok: true })

  it('keeps the last saved history and removes the temporary file when publishing fails', () => {
    queryStore.addHistory(entry('saved'), 3)
    const path = join(dir, 'queries.json')
    renameSync(path, path + '.previous')
    mkdirSync(path)
    expect(() => queryStore.addHistory(entry('unsaved'), 3)).toThrow()
    expect(queryStore.listHistory().map((item) => item.code)).toEqual(['saved'])
    expect(readdirSync(dir).filter((file) => file.endsWith('.tmp'))).toEqual([])
  })

  it('prepends newest-first and applies the configured cap immediately', () => {
    for (let i = 0; i < 5; i++) queryStore.addHistory(entry(String(i)), 3)
    const hist = queryStore.listHistory()
    expect(hist).toHaveLength(3)
    expect(hist[0].code).toBe('4') // newest first
    expect(hist[2].code).toBe('2') // oldest kept (0..1 dropped)
    queryStore.trimHistory(1)
    expect(queryStore.listHistory().map((item) => item.code)).toEqual(['4'])
  })
  it('restores selected runs in order behind new runs and applies the current limit', () => {
    for (const code of ['a', 'b', 'c']) queryStore.addHistory(entry(code), 3)
    const [c, b, a] = queryStore.listHistory()
    const batch = queryStore.deleteQueries('history', [a.id, c.id])
    expect(queryStore.listHistory()).toEqual([b])
    queryStore.addHistory(entry('d'), 3)
    queryStore.undoDelete(batch.token, 3)
    queryStore.init()
    expect(queryStore.listHistory()).toEqual([expect.objectContaining({ code: 'd' }), c, b])
  })

  it('does not apply failed batch writes or drop the previous undo', () => {
    queryStore.addHistory(entry('a'), 3)
    queryStore.addHistory(entry('b'), 3)
    const [b, a] = queryStore.listHistory()
    const batch = queryStore.deleteQueries('history', [b.id])
    const path = join(dir, 'queries.json')
    renameSync(path, path + '.previous')
    mkdirSync(path)
    expect(() => queryStore.deleteQueries('history', [a.id])).toThrow()
    expect(() => queryStore.undoDelete(batch.token, 3)).toThrow()
    expect(queryStore.listHistory()).toEqual([a])
    renameSync(path, path + '.blocked')
    queryStore.undoDelete(batch.token, 3)
    expect(queryStore.listHistory()).toEqual([b, a])
  })
})

describe('settingsStore', () => {
  it('returns defaults when nothing is stored', () => {
    expect(settingsStore.get()).toMatchObject({
      defaultExportDirectory: desktop.app.getPath('downloads'),
      queryLimit: 50,
      queryTimeoutMS: 30_000,
      historyLimit: 200,
      dataFontSize: 13,
      tableNestedDisplay: 'inline',
      gridHeightMode: 'fixed',
      enabledResultViews: ['tree', 'json', 'table'],
      theme: 'system',
      activeEditorColorSchemeId: 'pine',
      editorColorSchemes: [],
      sidebarWidth: 270,
      contextPanelWidth: 300,
      contextPanelOpen: false,
      editorHeight: 142,
      acknowledgedUpdateVersion: null,
      confirmBeforeQuit: true,
      automaticUpdateChecks: true
    })
  })
  it('merges + persists an update', () => {
    const next = settingsStore.update({ queryLimit: 100, contextPanelWidth: 420 })
    expect(next.queryLimit).toBe(100)
    settingsStore.init()
    expect(settingsStore.get().contextPanelWidth).toBe(420)
    expect(settingsStore.get().theme).toBe('system') // untouched
  })

  it('persists the selected default export directory', () => {
    const directory = join(desktop.app.getPath('userData'), 'exports')
    settingsStore.update({ defaultExportDirectory: directory })
    settingsStore.init()
    expect(settingsStore.get().defaultExportDirectory).toBe(directory)
  })

  it('defaults existing installations to inline previews and persists grouped headers', () => {
    desktop.seedStoreFile('settings.json', { version: 1, settings: { theme: 'dark' } })
    settingsStore.init()
    expect(settingsStore.get().tableNestedDisplay).toBe('inline')
    settingsStore.update({ tableNestedDisplay: 'grouped' })
    settingsStore.init()
    expect(settingsStore.get().tableNestedDisplay).toBe('grouped')
    settingsStore.update({ tableNestedDisplay: 'auto' })
    settingsStore.init()
    expect(settingsStore.get().tableNestedDisplay).toBe('auto')
    expect(settingsStore.get().theme).toBe('dark')
  })

  it('uses the default result views on upgrade and persists a single selected view', () => {
    desktop.seedStoreFile('settings.json', { version: 1, settings: { theme: 'dark' } })
    settingsStore.init()
    expect(settingsStore.get().enabledResultViews).toEqual(['tree', 'json', 'table'])
    settingsStore.update({ enabledResultViews: ['chart'] })
    expect(() => settingsStore.update({ enabledResultViews: [] })).toThrow()
    settingsStore.init()
    expect(settingsStore.get().enabledResultViews).toEqual(['chart'])
  })

  it('defaults existing installations to fixed Grid height and persists the selected mode', () => {
    desktop.seedStoreFile('settings.json', { version: 1, settings: { theme: 'dark' } })
    settingsStore.init()
    expect(settingsStore.get().gridHeightMode).toBe('fixed')
    settingsStore.update({ gridHeightMode: 'expanded' })
    settingsStore.init()
    expect(settingsStore.get().gridHeightMode).toBe('expanded')
    settingsStore.update({ gridHeightMode: 'fixed' })
    settingsStore.init()
    expect(settingsStore.get().gridHeightMode).toBe('fixed')
    expect(settingsStore.get().theme).toBe('dark')
  })

  it('persists the acknowledged update version', () => {
    settingsStore.update({ acknowledgedUpdateVersion: '26.8.11' })
    settingsStore.init()
    expect(settingsStore.get().acknowledgedUpdateVersion).toBe('26.8.11')
  })

  it('defaults existing installations to confirmation and persists the quit preference', () => {
    desktop.seedStoreFile('settings.json', { version: 1, settings: { theme: 'dark' } })
    settingsStore.init()
    expect(settingsStore.get().confirmBeforeQuit).toBe(true)
    settingsStore.update({ confirmBeforeQuit: false })
    settingsStore.init()
    expect(settingsStore.get().confirmBeforeQuit).toBe(false)
  })

  it('persists the automatic update-check preference', () => {
    settingsStore.update({ automaticUpdateChecks: false })
    settingsStore.init()
    expect(settingsStore.get().automaticUpdateChecks).toBe(false)
  })

  it('merges stored settings over defaults on load (forward-compatible upgrade)', () => {
    desktop.seedStoreFile('settings.json', { version: 1, settings: { theme: 'dark' } })
    settingsStore.init()
    expect(settingsStore.get()).toMatchObject({
      theme: 'dark',
      defaultExportDirectory: desktop.app.getPath('downloads'),
      queryLimit: 50,
      queryTimeoutMS: 30_000,
      historyLimit: 200,
      sidebarWidth: 270,
      contextPanelWidth: 300,
      contextPanelOpen: false
    })
  })

  it('persists connection order', () => {
    settingsStore.update({ connectionOrder: ['b', 'a'] })
    settingsStore.init()
    expect(settingsStore.get().connectionOrder).toEqual(['b', 'a'])
  })

  it('remembers both expanded and collapsed Details sidebar states', () => {
    settingsStore.update({ contextPanelOpen: true })
    settingsStore.init()
    expect(settingsStore.get().contextPanelOpen).toBe(true)
    settingsStore.update({ contextPanelOpen: false })
    settingsStore.init()
    expect(settingsStore.get().contextPanelOpen).toBe(false)
  })

  it('persists named editor color schemes', () => {
    const scheme: EditorColorScheme = {
      id: 'ocean',
      name: 'Ocean',
      light: {
        background: '#ffffff',
        foreground: '#111111',
        keyword: '#222222',
        string: '#333333',
        number: '#444444',
        type: '#555555',
        comment: '#666666'
      },
      dark: {
        background: '#000000',
        foreground: '#eeeeee',
        keyword: '#dddddd',
        string: '#cccccc',
        number: '#bbbbbb',
        type: '#aaaaaa',
        comment: '#999999'
      }
    }
    settingsStore.update({ activeEditorColorSchemeId: scheme.id, editorColorSchemes: [scheme] })
    settingsStore.init()
    expect(settingsStore.get()).toMatchObject({
      activeEditorColorSchemeId: scheme.id,
      editorColorSchemes: [scheme]
    })
  })
})

describe('schemaStore', () => {
  const target: SchemaTarget = { connectionId: 'c', database: 'db', collection: 'items' }
  const analysis = (field: string, at: number): SchemaAnalysis => ({
    analyzedAt: at,
    sampleSize: 1,
    fields: [],
    generated: { bsonType: 'object', properties: { [field]: { bsonType: 'string' } } }
  })

  it('updates observations without replacing the user draft', () => {
    schemaStore.saveAnalysis(target, analysis('old', 1))
    schemaStore.saveDraft(target, { bsonType: 'object', description: 'manual' })
    const updated = schemaStore.saveAnalysis(target, analysis('new', 2))
    expect(updated.analysis.generated).toHaveProperty('properties.new')
    expect(updated.draft.description).toBe('manual')
  })

  it('persists partial observations and initializes the draft from the completed sample', () => {
    schemaStore.saveAnalysis(target, analysis('first', 1), 1)
    schemaStore.init()
    expect(schemaStore.get(target)?.analysis.generated).toHaveProperty('properties.first')
    const complete = schemaStore.saveAnalysis(
      target,
      { ...analysis('final', 2), sampleSize: 50 },
      50
    )
    expect(complete.draft).toHaveProperty('properties.final')
    expect(schemaStore.saveAnalysis(target, analysis('preview', 3), 1)).toBe(complete)
  })

  it('preserves a draft saved between sampling stages', () => {
    schemaStore.saveAnalysis(target, analysis('first', 1), 1)
    const draft = { bsonType: 'object', description: 'custom draft' }
    schemaStore.saveDraft(target, draft)
    const complete = schemaStore.saveAnalysis(
      target,
      { ...analysis('final', 2), sampleSize: 50 },
      50
    )
    expect(complete.draft).toEqual(draft)
  })

  it('only overwrites the draft explicitly and cleans up deleted connections', () => {
    schemaStore.saveAnalysis(target, analysis('observed', 1))
    schemaStore.saveDraft(target, { bsonType: 'object', description: 'manual' })
    expect(schemaStore.overwriteDraft(target).draft).toHaveProperty('properties.observed')
    schemaStore.deleteConnection('c')
    expect(schemaStore.get(target)).toBeNull()
  })
})

describe('connectionStore — secret handling', () => {
  const input = (over: Partial<ConnectionInput> = {}): ConnectionInput => ({
    name: 'conn',
    useSrv: false,
    host: 'h',
    port: 27017,
    auth: { type: 'none' },
    ssh: { enabled: false },
    tls: { enabled: false },
    ...over
  })

  it('sanitized output exposes has* flags but no secret material', () => {
    const saved = connectionStore.saveConnection(input({ password: 'secret' }))
    expect(saved.hasPassword).toBe(true)
    expect(saved).not.toHaveProperty('password')
    expect(saved).not.toHaveProperty('encPassword')
    expect(connectionStore.listConnections()[0].hasPassword).toBe(true)
  })

  it('never writes the plaintext secret to disk', () => {
    connectionStore.saveConnection(input({ password: 'secret' }))
    const onDisk = readFileSync(join(dir, 'connections.json'), 'utf8')
    expect(onDisk).not.toContain('secret')
  })

  it('round-trips the secret through getDecrypted', () => {
    const saved = connectionStore.saveConnection(input({ password: 'secret' }))
    expect(connectionStore.getDecrypted(saved.id)?.password).toBe('secret')
  })

  it('nextSecret: undefined keeps, "" clears, a value replaces', () => {
    const saved = connectionStore.saveConnection(input({ password: 'secret' }))
    // undefined → keep the existing secret
    connectionStore.saveConnection(input({ id: saved.id, host: 'h2' }))
    expect(connectionStore.getDecrypted(saved.id)?.password).toBe('secret')
    // a new value → replace
    connectionStore.saveConnection(input({ id: saved.id, password: 'rotated' }))
    expect(connectionStore.getDecrypted(saved.id)?.password).toBe('rotated')
    // '' → clear
    const cleared = connectionStore.saveConnection(input({ id: saved.id, password: '' }))
    expect(cleared.hasPassword).toBe(false)
    expect(connectionStore.getDecrypted(saved.id)?.password).toBeUndefined()
  })

  it('encrypts SSH passphrases too', () => {
    const saved = connectionStore.saveConnection(
      input({ ssh: { enabled: true, host: 'gw' }, sshPassphrase: 'pp' })
    )
    expect(saved.hasSshPassphrase).toBe(true)
    expect(connectionStore.getDecrypted(saved.id)?.sshPassphrase).toBe('pp')
  })

  it('falls back to the dev path when OS encryption is unavailable, still round-tripping', () => {
    desktop.safeStorage.available = false
    const saved = connectionStore.saveConnection(input({ password: 'secret' }))
    expect(saved.hasPassword).toBe(true)
    expect(connectionStore.getDecrypted(saved.id)?.password).toBe('secret')
    const onDisk = readFileSync(join(dir, 'connections.json'), 'utf8')
    expect(onDisk).not.toContain('secret') // base64'd, not plaintext
  })

  it('deletes a connection', () => {
    const saved = connectionStore.saveConnection(input())
    connectionStore.deleteConnection(saved.id)
    expect(connectionStore.listConnections()).toEqual([])
  })
})
