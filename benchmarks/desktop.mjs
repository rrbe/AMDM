import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { MongoClient } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { benchmarkConnection, seedBenchmark } from './fixture.mjs'
import { environmentMetadata, statistics, writeReport } from './report.mjs'
import { desktopScenario } from './desktop-scenario.mjs'
import { isolatedEnv, profilePath } from '../prototypes/nsh-webview/platform.mjs'
import { packagedRuntime } from '../prototypes/nsh-webview/host.mjs'
import { runWebView } from '../prototypes/nsh-webview/run-ui.mjs'

const root = resolve(import.meta.dirname, '..')
const { values } = parseArgs({
  options: {
    host: { type: 'string', default: 'nsh' },
    iterations: { type: 'string', default: '10' },
    output: { type: 'string' }
  }
})
const { host } = values
assert.ok(['nsh', 'electron'].includes(host))
const iterations = Number(values.iterations)
assert.ok(
  Number.isInteger(iterations) && iterations >= 1 && iterations <= 25,
  'Expected 1–25 iterations'
)
const output = resolve(values.output ?? 'dist/benchmarks/desktop-' + host)

async function runElectron(profile) {
  const {
    launchPackaged,
    waitForTarget,
    DebuggerClient,
    focusWorkspace,
    assertRuntimeHealthy,
    quitPackaged
  } = await import('../test/helpers/packagedElectron.mjs')
  const app = await launchPackaged(root, profile)
  const clients = []
  try {
    for (const [port, predicate] of [
      [app.rendererPort, (t) => t.type === 'page'],
      [app.mainPort, () => true]
    ]) {
      clients.push(
        await DebuggerClient.connect((await waitForTarget(port, predicate)).webSocketDebuggerUrl)
      )
    }
    const [page, main] = clients
    await focusWorkspace(main, page)
    const result = await page.evaluate('(' + desktopScenario + ')(' + iterations + ')')
    assertRuntimeHealthy(clients, app)
    await quitPackaged(app, main, clients)
    return result
  } finally {
    for (const client of clients) client.close()
    await app.stop()
  }
}

const home = await mkdtemp(join(tmpdir(), 'amdm-desktop-bench-'))
const profile = profilePath(home, isolatedEnv(home))
let replicaSet, mongo
try {
  replicaSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION ?? '8.2.1' },
    replSet: { count: 1 }
  })
  mongo = new MongoClient(replicaSet.getUri())
  await mongo.connect()
  await seedBenchmark(mongo)
  await mkdir(profile, { recursive: true })
  // Keep field39 at the right edge even on narrow desktops. Alphabetical
  // sorting puts field4 through field9 after it and can virtualize it away.
  const config = {
    language: 'en',
    theme: 'dark',
    resultFieldSort: 'natural',
    automaticUpdateChecks: false,
    confirmBeforeQuit: false
  }
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ version: 1, settings: config }))
  await writeFile(
    join(profile, 'connections.json'),
    JSON.stringify({ version: 1, connections: [benchmarkConnection(replicaSet.getUri())] })
  )
  const checksum = createHash('sha256')
  let artifact
  if (host === 'nsh') {
    artifact = packagedRuntime
    const files = await readdir(artifact, { recursive: true, withFileTypes: true })
    for (const file of files
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name))
      .sort()) {
      checksum.update(file)
      for await (const chunk of createReadStream(file)) checksum.update(chunk)
    }
  } else {
    const { packagedExecutable } = await import('../test/helpers/packagedElectron.mjs')
    artifact = join(
      dirname(packagedExecutable(root)),
      process.platform === 'darwin' ? '../Resources' : 'resources',
      'app.asar'
    )
    for await (const chunk of createReadStream(artifact)) checksum.update(chunk)
  }
  const metadata = {
    ...environmentMetadata(root),
    host,
    iterations,
    artifact,
    sha256: checksum.digest('hex'),
    mongoVersion: (await mongo.db('admin').command({ buildInfo: 1 })).version
  }
  const sample =
    host === 'nsh'
      ? await runWebView(home, desktopScenario, { iterations })
      : await runElectron(profile)
  const summary = {
    warmQuery: statistics(sample.queries.slice(1)),
    ...Object.fromEntries(
      ['Tree', 'JSON', 'Table'].map((name) => [
        name,
        statistics(sample.views.filter((v) => v.name === name).map((v) => v.ms))
      ])
    ),
    scroll: statistics(sample.scroll.map((v) => v.ms))
  }
  const maxCells = Math.max(...sample.scroll.map((v) => v.cells))
  const lines = [
    '# Desktop interaction benchmark · ' + host,
    '',
    `Viewport ${sample.viewport.slice(0, 2).join(' × ')} at ${sample.viewport[2]}×. Peak sampled table cells ${maxCells}.`,
    '',
    'First query ' + sample.queries[0].toFixed(2) + ' ms (single observation).',
    '',
    '| Operation | Samples | Median (ms) | p95 (ms) |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(summary).map(
      ([key, stat]) =>
        '| ' + [key, stat.count, stat.median.toFixed(2), stat.p95.toFixed(2)].join(' | ') + ' |'
    ),
    '',
    'Query timings end on receipt of the result. View and scroll timings end one animation frame after the expected DOM content appears.',
    ''
  ]
  await writeReport(output, { metadata, sample, summary, maxCells }, lines.join('\n'))
  console.log(lines.join('\n'))
} finally {
  await mongo?.close()
  await replicaSet?.stop()
  await rm(home, { recursive: true, force: true })
}
