import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { MongoMemoryServer } from 'mongodb-memory-server'
import ssh2 from 'ssh2'
import { nodeName, profilePath, isolatedEnv } from './platform.mjs'
import { packagedRuntime } from './host.mjs'

async function isolatedRuntime(t) {
  const dir = await mkdtemp(join(tmpdir(), 'amdm-nsh-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await cp(packagedRuntime, join(dir, 'runtime'), { recursive: true })
  return dir
}

async function openDesktop(t, dir) {
  const runtime = join(dir, 'runtime')
  const child = spawn(join(runtime, nodeName), [join(runtime, 'server.js')], {
    cwd: dir,
    env: { ...process.env, ...isolatedEnv(dir) }
  })
  t.after(() => child.kill())
  const exit = once(child, 'exit')
  let logs = ''
  child.stderr.on('data', (data) => (logs += data))
  const lines = createInterface({ input: child.stdout })
  const [first] = await once(lines, 'line', {
    signal: AbortSignal.timeout(5000)
  })
  const { origin, token } = JSON.parse(first)
  lines.on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (method === 'quit') return
    const result = {
      openFile: join(dir, 'items.json'),
      saveFile: join(dir, 'items.json'),
      openFolder: dir,
      update: true
    }[method]
    assert.ok(result, method)
    child.stdin.write(JSON.stringify({ id, result }) + '\n')
  })
  const request = (path, init) =>
    fetch(origin + path, { ...init, signal: AbortSignal.timeout(30000) })
  const page = await request('/', {
    headers: { authorization: 'Bearer ' + token }
  })
  assert.match(await page.text(), /preload\.js/)
  const cookie = page.headers.get('set-cookie').split(';')[0]
  const id = crypto.randomUUID()
  const events = await request('/events/' + id, { headers: { cookie } })
  assert.equal(events.status, 200)
  const headers = { cookie, origin, 'content-type': 'application/json' }
  const path = '/invoke/' + id
  for (const unauthorized of [
    { origin, 'x-forwarded-user': 'preview' },
    { ...headers, origin: 'https://example.com' }
  ]) {
    assert.equal((await request(path, { method: 'POST', headers: unauthorized })).status, 403)
  }
  return {
    async call(...args) {
      const response = await request(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(args)
      })
      assert.equal(response.status, 200, args[0] + ' HTTP ' + response.status)
      const body = await response.json()
      assert.equal(body.error, undefined, JSON.stringify(body))
      return body.value
    },
    async quitPrompt() {
      const reply = once(lines, 'line', { signal: AbortSignal.timeout(5000) })
      child.stdin.write('{"method":"quit"}\n')
      const [line] = await reply
      const message = JSON.parse(line)
      assert.equal(message.method, 'quit')
      return message.confirm
    },
    async close() {
      // Keep the event stream alive for the window lifetime, including across GC.
      await events.body.cancel()
      child.stdin.end()
      assert.deepEqual(await exit, [0, null], logs)
      assert.doesNotMatch(logs, /Worker unavailable/)
    }
  }
}

test('quit confirmation follows workspace content and the saved preference', async (t) => {
  const { call, quitPrompt, close } = await openDesktop(t, await isolatedRuntime(t))
  assert.equal(await quitPrompt(), false)
  await call('app:workspaceChanged', true)
  assert.equal(await quitPrompt(), true)
  await call('settings:update', { confirmBeforeQuit: false })
  assert.equal(await quitPrompt(), false)
  await close()
})

test('manual and automatic checks follow the packaged update feed', async (t) => {
  const dir = await isolatedRuntime(t)
  const { call, close } = await openDesktop(t, dir)
  const state = await call('updates:getState')
  const built = JSON.parse(await readFile('out/nsh/nsh.json', 'utf8'))
  assert.equal(state.available, Boolean(built.updater?.publicKey))
  assert.equal(await call('updates:check'), state.available)
  const enabled = await call('updates:setAutomaticChecks', true)
  assert.equal(enabled.automaticallyChecksForUpdates, state.available)
  await call('updates:setAutomaticChecks', false)
  await close()
  const reopened = await openDesktop(t, dir)
  const saved = await reopened.call('updates:getState')
  assert.equal(saved.automaticallyChecksForUpdates, false)
  await reopened.close()
})

test(
  'packaged desktop connects through SSH, imports, queries, exports and reopens its profile',
  { timeout: 90000 },
  async (t) => {
    const dir = await isolatedRuntime(t)
    const mongo = await MongoMemoryServer.create()
    t.after(() => mongo.stop())
    const url = new URL(mongo.getUri())
    const privateKeyPath = join(dir, 'test.key')
    await writeFile(privateKeyPath, ssh2.utils.generateKeyPairSync('ed25519').private, {
      mode: 0o600
    })
    let forwarded = 0
    const ssh = new ssh2.Server(
      { hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] },
      (client) => {
        client.on('authentication', (ctx) =>
          ctx.method === 'publickey' ? ctx.accept() : ctx.reject(['publickey'])
        )
        client.on('tcpip', (accept, reject, info) => {
          if (info.destIP !== url.hostname || info.destPort !== Number(url.port)) return reject()
          forwarded++
          const stream = accept()
          const socket = connect(Number(url.port), url.hostname)
          stream.pipe(socket).pipe(stream)
          stream.on('close', () => socket.destroy())
        })
      }
    )
    ssh.listen(0, '127.0.0.1')
    await once(ssh, 'listening')
    t.after(() => ssh.close())
    const { call, close, quitPrompt } = await openDesktop(t, dir)
    const { id } = await call('connections:save', {
      id: '',
      name: 'Test',
      host: url.host,
      useSrv: false,
      auth: { type: 'none' },
      tls: { enabled: false },
      ssh: {
        enabled: true,
        host: '127.0.0.1',
        port: ssh.address().port,
        username: 'test',
        authMethod: 'privateKey',
        privateKeyPath
      }
    })
    const status = await call('session:connect', id)
    assert.equal(status.state, 'connected', JSON.stringify(status))
    assert.ok(forwarded > 0)
    assert.equal(await quitPrompt(), true)
    await writeFile(join(dir, 'items.json'), '[{"n":0},{"n":1}]')
    const imported = await call('io:import', {
      taskId: 'import',
      connectionId: id,
      database: 'test',
      collection: 'items'
    })
    assert.equal(imported.count, 2, JSON.stringify(imported))
    const code = 'db.items.find().sort({n:1})'
    const result = await call('shell:execute', {
      connectionId: id,
      database: 'test',
      code,
      pageSize: 50,
      execId: crypto.randomUUID()
    })
    assert.equal(result.kind, 'documents', JSON.stringify(result))
    assert.deepEqual(result.data[0].n, { $numberInt: '0' })
    const selection = await call('io:chooseExportDirectory')
    const exported = await call('io:export', {
      taskId: 'export',
      source: 'cachedResult',
      resultId: result.resultId,
      format: 'json',
      skip: 0,
      count: 2,
      indexes: [1, 0],
      destination: {
        directorySelectionId: selection.selectionId,
        fileName: 'selected'
      }
    })
    assert.equal(exported.ok, true, JSON.stringify(exported))
    assert.deepEqual(
      JSON.parse(await readFile(join(dir, 'selected.json'), 'utf8')).map((doc) => doc.n),
      [1, 0]
    )
    await call('settings:update', { theme: 'dark' })
    await close()
    const reopened = await openDesktop(t, dir)
    assert.equal((await reopened.call('settings:get')).theme, 'dark')
    assert.equal((await reopened.call('connections:list'))[0].id, id)
    assert.equal((await reopened.call('history:list'))[0].code, code)
    await reopened.close()
  }
)

test(
  'stored credentials stay out of ordinary reads and connection exports',
  { timeout: 30000 },
  async (t) => {
    const dir = await isolatedRuntime(t)
    // Load the packaged native binding from outside the source tree.
    execFileSync(
      join(dir, 'runtime', nodeName),
      [
        '-e',
        "require('node:assert/strict').equal(typeof require('./keyring.node').AsyncEntry,'function')"
      ],
      { cwd: join(dir, 'runtime'), timeout: 10000 }
    )
    // Stub the key provider in the disposable copy to keep the OS credential store untouched.
    await writeFile(
      join(dir, 'runtime/credential-key.cjs'),
      'module.exports = async () => Buffer.alloc(32, 1);'
    )
    const { call, close } = await openDesktop(t, dir)
    const saved = await call('connections:save', {
      id: '',
      name: 'Local',
      host: '127.0.0.1:27017',
      useSrv: false,
      auth: { type: 'scram', username: 'fixture' },
      password: 'sample-password',
      tls: { enabled: false },
      ssh: { enabled: false }
    })
    assert.equal(saved.hasPassword, true)
    assert.equal(saved.password, undefined)
    const raw = await readFile(join(profilePath(dir, isolatedEnv(dir)), 'connections.json'), 'utf8')
    assert.doesNotMatch(raw, /sample-password|plain:/)
    const exported = await call('connections:export', {
      ids: [saved.id],
      format: 'amdm',
      includeSecrets: false,
      destination: 'file'
    })
    assert.equal(exported.count, 1, JSON.stringify(exported))
    assert.doesNotMatch(await readFile(join(dir, 'items.json'), 'utf8'), /sample-password/)
    const preview = await call('connections:importPreview', {})
    assert.equal(preview.rows[0].config.name, 'Local')
    assert.equal(preview.rows[0].config.password, undefined)
    await close()
    const reopened = await openDesktop(t, dir)
    const [connection] = await reopened.call('connections:list')
    assert.equal(connection.hasPassword, true)
    assert.equal(connection.password, undefined)
    const uri = await reopened.call('connections:buildUri', connection, {
      includePassword: true
    })
    assert.equal(new URL(uri).password, 'sample-password')
    await reopened.close()
  }
)

test(
  'macOS upgrades Electron credentials once and preserves the original profile',
  {
    skip: process.platform !== 'darwin'
  },
  async (t) => {
    const dir = await isolatedRuntime(t)
    const profile = join(dir, 'Library/Application Support/amdm')
    await mkdir(profile, { recursive: true })
    await mkdir(join(dir, 'Library/Application Support/AMDM Preview'))
    assert.equal(profilePath(dir, isolatedEnv(dir)), profile)
    const provider = join(dir, 'runtime/credential-key.cjs')
    const stub = 'module.exports = async () => Buffer.alloc(32, 1);'
    await writeFile(
      provider,
      stub + "module.exports.macStoragePassword = async () => 'fixture-key'"
    )
    const file = join(profile, 'connections.json')
    const encrypted = 'djEwFmnPCcTtH3tg0/2tWzfK3Q=='
    const original = JSON.stringify({
      version: 1,
      connections: [
        {
          id: 'one',
          name: 'Local',
          host: '127.0.0.1:27017',
          useSrv: false,
          auth: { type: 'scram', username: 'fixture' },
          tls: { enabled: false },
          ssh: { enabled: false },
          encPassword: encrypted,
          encSshPassword: encrypted,
          encSshPassphrase: encrypted,
          encJumpSshPassphrase: encrypted
        }
      ]
    })
    await writeFile(file, original)
    const first = await openDesktop(t, dir)
    await first.close()
    assert.equal(await readFile(join(profile, 'connections.electron.json'), 'utf8'), original)
    const converted = await readFile(file, 'utf8')
    assert.ok(!converted.includes(encrypted))
    assert.doesNotMatch(converted, /sample-password/)
    await writeFile(provider, stub)
    const second = await openDesktop(t, dir)
    const [connection] = await second.call('connections:list')
    const uri = await second.call('connections:buildUri', connection, { includePassword: true })
    assert.equal(new URL(uri).password, 'sample-password')
    await second.close()
    assert.equal(await readFile(file, 'utf8'), converted)
  }
)
