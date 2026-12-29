import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { MongoClient } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import {
  assertRuntimeHealthy,
  DebuggerClient,
  launchPackaged,
  waitForTarget,
  waitForUi
} from '../test/helpers/packagedElectron.mjs'

import { isolatedEnv, profilePath } from '../prototypes/nsh-webview/platform.mjs'

const root = resolve(import.meta.dirname, '..')
const diagnostics = join(root, 'dist', 'runtime-validation')
assert.equal(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).type, 'module')
await mkdir(diagnostics, { recursive: true })

const verifyNsh = process.argv.includes('--nsh')
const home = await mkdtemp(join(tmpdir(), 'amdm-esm-ci-'))
const profile = verifyNsh ? profilePath(home, isolatedEnv(home)) : home
let replicaSet, mongo, application
const debuggers = []
const report = { platform: process.platform, arch: process.arch }
try {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
  mongo = new MongoClient(replicaSet.getUri())
  await mongo.connect()
  await mongo
    .db('esm_ci')
    .collection('items')
    .insertMany(Array.from({ length: 5 }, (_, n) => ({ n, nested: { tags: ['esm', 'bson'] } })))
  application = await launchPackaged(root, profile)

  const renderer = await DebuggerClient.connect(
    (await waitForTarget(application.rendererPort, (target) => target.type === 'page'))
      .webSocketDebuggerUrl
  )
  debuggers.push(renderer)
  const main = await DebuggerClient.connect(
    (await waitForTarget(application.mainPort, () => true)).webSocketDebuggerUrl
  )
  debuggers.push(main)
  report.outputDirectories = await main.evaluate(
    "process.getBuiltinModule('fs').readdirSync(process.resourcesPath + '/app.asar/out').sort()"
  )
  assert.deepEqual(report.outputDirectories, ['main', 'preload', 'renderer'])
  await main.call('NodeWorker.enable', { waitForDebuggerOnStart: false })
  await main.call('Profiler.enable')
  await main.call('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
  await waitForUi(renderer)
  report.mainWindow = await renderer.evaluate(`({
    apiKeys: Object.keys(window.api), nodeAccess: typeof window.require,
    rootDisplay: getComputedStyle(document.getElementById('root')).display
  })`)
  assert.equal(report.mainWindow.nodeAccess, 'undefined')
  assert.notEqual(report.mainWindow.rootDisplay, 'none')
  report.updates = await renderer.evaluate('window.api.updates.getState()')
  assert.equal(report.updates.available, process.platform !== 'linux')
  await renderer.evaluate('window.api.updates.setAutomaticChecks(false)')

  const uri = new URL(replicaSet.getUri())
  const connection = {
    id: 'esm-ci',
    name: 'ESM CI',
    useSrv: false,
    host: uri.host,
    replicaSet: uri.searchParams.get('replicaSet'),
    defaultDatabase: 'esm_ci',
    auth: { type: 'none' },
    ssh: { enabled: false },
    tls: { enabled: false }
  }
  await renderer.evaluate(`window.api.connections.save(${JSON.stringify(connection)})`)
  await renderer.evaluate('window.api.session.connect("esm-ci")')
  const request = (code) => ({ connectionId: 'esm-ci', database: 'esm_ci', code, pageSize: 2 })
  const run = (code) =>
    renderer.evaluate(`window.api.shell.execute(${JSON.stringify(request(code))})`)
  // These are the first Shell calls: both await the same lazy ESM runtime load.
  const first = await renderer.evaluate(`Promise.all([
    window.api.shell.execute(${JSON.stringify(request('db.items.find().sort({n:1})'))}),
    window.api.shell.execute(${JSON.stringify(request('db.items.countDocuments()'))})
  ])`)
  assert.equal(first[0].kind, 'documents', JSON.stringify(first))
  assert.equal(first[0].count, 2)
  assert.equal(first[0].truncated, true)
  assert.deepEqual(first[0].data[0].n, { $numberInt: '0' })
  assert.deepEqual(first[1].data, { $numberInt: '5' })
  report.concurrentFirstQueries = first.map((result) => result.kind)
  const transaction = await run(`const s=db.getMongo().startSession();
    try { s.withTransaction(() => {
      s.getDatabase(db.getName()).items.updateOne({n:0}, {$set:{committed:true}})
    }) } finally { s.endSession() }
    db.items.findOne({n:0}).committed`)
  assert.equal(transaction.kind, 'value', JSON.stringify(transaction))
  assert.equal(transaction.data, true)
  assert.equal((await mongo.db('esm_ci').collection('items').findOne({ n: 0 })).committed, true)
  report.transaction = true
  const importFile = join(profile, 'items.xlsx')
  const workbook = new ExcelJS.Workbook()
  const unicode = '汉'.repeat(13_500)
  workbook.addWorksheet('Items').addRows([
    ['title', 'n', 'flag'],
    [unicode, { formula: '1-1', result: 0 }, { formula: '1=2', result: false }],
    ['Second', 2, true]
  ])
  await workbook.xlsx.writeFile(importFile)
  await main.evaluate(`(() => {
    const { dialog } = process.getBuiltinModule('module').createRequire(${JSON.stringify(join(root, 'package.json'))})('electron')
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async (...args) => {
      const directory = args.at(-1).properties.includes('openDirectory')
      if (directory) dialog.showOpenDialog = original
      return { canceled: false, filePaths: [directory ? ${JSON.stringify(profile)} : ${JSON.stringify(importFile)}] }
    }
    return true
  })()`)
  const imported = await renderer.evaluate(`window.api.io.import({
    taskId: 'packaged-import', connectionId: 'esm-ci', database: 'esm_ci', collection: 'imported'
  })`)
  assert.equal(imported.ok, true, JSON.stringify(imported))
  assert.equal(imported.count, 2)
  assert.equal(
    await mongo
      .db('esm_ci')
      .collection('imported')
      .countDocuments({ title: unicode, n: 0, flag: false }),
    1
  )
  assert.equal(
    await mongo.db('esm_ci').collection('imported').countDocuments({ title: 'Second', n: 2 }),
    1
  )
  const selection = await renderer.evaluate('window.api.io.chooseExportDirectory()')
  const exported = await renderer.evaluate(
    `window.api.io.export(${JSON.stringify({
      taskId: 'packaged-export',
      source: 'cachedResult',
      resultId: first[0].resultId,
      format: 'json',
      skip: 0,
      count: 2,
      indexes: [1, 0],
      destination: { directorySelectionId: selection.selectionId, fileName: 'selected' }
    })})`
  )
  assert.equal(exported.ok, true, JSON.stringify(exported))
  assert.deepEqual(
    JSON.parse(await readFile(join(profile, 'selected.json'), 'utf8')).map((doc) => doc.n),
    [1, 0]
  )
  report.imported = imported.count
  report.exported = exported.count
  report.workers = main.events
    .filter((event) => event.method === 'NodeWorker.attachedToWorker')
    .map((event) => event.params.workerInfo.url)
  assert.ok(
    report.workers.some((url) => url.includes('serializer.worker.js')),
    'Serializer worker did not start'
  )
  assert.ok(
    report.workers.some((url) => url.includes('import.worker.js')),
    'Import worker did not start'
  )
  assert.ok(
    !application.logs.includes('[import] Worker unavailable'),
    'Import worker fell back to the main process'
  )
  const coverage = await main.call('Profiler.takePreciseCoverage')
  await main.call('Profiler.stopPreciseCoverage')
  const mainScript = coverage.result.find((script) => script.url.endsWith('/out/main/index.js'))
  assert.ok(mainScript, 'Main process coverage missing')
  const mainSource = await readFile(join(root, 'out/main/index.js'), 'utf8')
  report.mainSerializerCalls = mainScript.functions
    .filter(
      (fn) =>
        fn.functionName === 'serialize' &&
        mainSource
          .slice(fn.ranges[0].startOffset, fn.ranges[0].endOffset)
          .includes('values.map(serializeValue)')
    )
    .reduce((count, fn) => count + fn.ranges[0].count, 0)
  assert.ok(report.mainSerializerCalls > 0, 'Serializer pool was not exercised')
  // Precise coverage omits scripts with no calls after recording starts.
  const serializerCore = coverage.result.find((script) =>
    script.url.includes('/chunks/schema-analysis-core-')
  )
  report.inlineSerializationCalls = (serializerCore?.functions ?? [])
    .filter((fn) => fn.functionName === 'serializeValue')
    .reduce((count, fn) => count + fn.ranges[0].count, 0)
  assert.equal(report.inlineSerializationCalls, 0, 'Serialization fell back to the main process')

  await renderer.evaluate('window.api.app.openSettings()')
  const settings = await DebuggerClient.connect(
    (await waitForTarget(application.rendererPort, (target) => target.url.includes('#settings')))
      .webSocketDebuggerUrl
  )
  debuggers.push(settings)
  assert.equal(await settings.evaluate('typeof window.api'), 'object')
  const preferences = await settings.evaluate('window.api.settings.get()')
  assert.ok(preferences && typeof preferences === 'object')
  report.settingsWindow = true
  report.exceptions = debuggers
    .flatMap((client) => client.events)
    .filter((event) => event.method === 'Runtime.exceptionThrown')
  assert.deepEqual(report.exceptions, [])
  assertRuntimeHealthy(debuggers, application)
  if (verifyNsh) {
    const { runWebView } = await import('../prototypes/nsh-webview/run-ui.mjs')
    // Use exactly the same disposable profile, with only one writer at a time.
    const saved = await renderer.evaluate(`(async () => {
      const target = { connectionId: 'esm-ci', database: 'esm_ci', collection: 'items' }
      await window.api.settings.update({ theme: 'dark', language: 'en' })
      await window.api.queries.save({ ...target, name: 'Items', code: 'db.items.find()' })
      await window.api.schemas.analyze(target)
      await window.api.schemas.saveDraft(target, { bsonType: 'object', required: ['n'] })
      return (${readProfile})()
    })()`)
    assert.ok(saved.history.length && saved.queries.length && saved.connections.length)
    assert.deepEqual(saved.schema.draft.required, ['n'])
    const backup = join(home, 'desktop-credentials.json')
    await main.evaluate(`(() => {
      const { dialog } = process.getBuiltinModule('module').createRequire(${JSON.stringify(join(root, 'package.json'))})('electron')
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(backup)} })
      return true
    })()`)
    const exported = await renderer.evaluate(`(async () => {
      const fixture = await window.api.connections.save({
        id: '', name: 'Transfer', host: '127.0.0.1:27017', useSrv: false,
        auth: { type: 'scram', username: 'fixture' }, password: 'fixture-db-password',
        tls: { enabled: false }, ssh: { enabled: false }
      })
      const result = await window.api.connectionTransfer.export({
        ids: [fixture.id], format: 'amdm', destination: 'file', includeSecrets: true,
        passphrase: 'fixture-transfer-passphrase'
      })
      await window.api.connections.delete(fixture.id)
      return result
    })()`)
    assert.equal(exported.count, 1, JSON.stringify(exported))
    assert.doesNotMatch(
      await readFile(backup, 'utf8'),
      /fixture-db-password|fixture-transfer-passphrase/
    )
    for (const client of debuggers) client.close()
    await application.stop()
    const reopened = await runWebView(home, readProfile, { backup })
    assert.deepEqual(reopened, saved)
    assert.doesNotMatch(
      await readFile(join(profile, 'connections.json'), 'utf8'),
      /fixture-db-password|plain:/
    )
    report.nshCredentialTransfer = true
    report.nshProfile = true
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  for (const client of debuggers) client.close()
  await application?.stop()
  await writeFile(join(diagnostics, 'electron.log'), application?.logs ?? '')
  await writeFile(join(diagnostics, 'report.json'), JSON.stringify(report, null, 2))
  await mongo?.close()
  await replicaSet?.stop()
  await rm(home, { recursive: true, force: true })
}

// Executed in both renderers, using the shared public desktop contract.
async function readProfile(transfer) {
  const { api } = window
  const target = { connectionId: 'esm-ci', database: 'esm_ci', collection: 'items' }
  const snapshot = {
    settings: await api.settings.get(),
    connections: await api.connections.list(),
    history: await api.history.list(),
    queries: await api.queries.list(),
    schema: await api.schemas.get(target)
  }
  if (transfer) {
    const locked = await api.connectionTransfer.preview({})
    if (!locked.needsPassword || locked.rows.length) throw new Error('Expected an encrypted backup')
    const preview = await api.connectionTransfer.preview({
      token: locked.token,
      passphrase: 'fixture-transfer-passphrase'
    })
    if (
      !preview.rows[0]?.config?.hasPassword ||
      JSON.stringify(preview).includes('fixture-db-password')
    )
      throw new Error('Expected a redacted connection preview')
    const imported = await api.connectionTransfer.apply({
      token: preview.token,
      entries: [{ index: 0 }]
    })
    const connection = imported.connections?.find((c) => c.name === 'Transfer')
    if (!connection?.hasPassword || connection.password)
      throw new Error('Expected protected credentials')
    const uri = await api.connections.buildUri(connection, { includePassword: true })
    if (new URL(uri).password !== 'fixture-db-password')
      throw new Error('Transferred password mismatch')
  }
  return snapshot
}
