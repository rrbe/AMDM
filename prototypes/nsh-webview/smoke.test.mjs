import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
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
  // Windows can keep the copied node.exe locked briefly after the child closes.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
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
  const closed = once(child, 'close')
  let logs = ''
  child.stderr.on('data', (data) => (logs += data))
  const lines = createInterface({ input: child.stdout })
  const [first] = await once(lines, 'line', {
    signal: AbortSignal.timeout(5000)
  })
  const { origin, token, placement, locale: initialLocale } = JSON.parse(first)
  let locale = initialLocale
  const openFiles = []
  lines.on('line', (line) => {
    const { id, method, options, locale: nextLocale } = JSON.parse(line)
    if (method === 'openFile') openFiles.push(options)
    if (method === 'language') {
      locale = nextLocale
      return
    }
    if (method === 'quit') return
    const result = {
      openFile: join(dir, 'items.json'),
      saveFile: join(dir, 'items.json'),
      openFolder: dir,
      update: null,
      confirm: 0
    }[method]
    assert.notEqual(result, undefined, method)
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
    placement,
    openFiles,
    disconnect: () => events.body.cancel(),
    async watchPreview() {
      const peer = await request('/events/' + crypto.randomUUID(), { headers: { cookie } })
      const reader = peer.body.pipeThrough(new TextDecoderStream()).getReader()
      let pending = ''
      return {
        async next() {
          while (!pending.includes('data: ') || !pending.split('data: ')[1].includes('\n\n')) {
            const { done, value } = await reader.read()
            assert.equal(done, false)
            pending += value
          }
          const start = pending.indexOf('data: ') + 6
          const end = pending.indexOf('\n\n', start)
          const message = JSON.parse(pending.slice(start, end))
          pending = pending.slice(end + 2)
          return message
        },
        close: () => reader.cancel()
      }
    },
    async abortSave(metadata) {
      const upload = httpRequest(origin + '/save/' + id, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        signal: AbortSignal.timeout(5000)
      })
      const disconnected = once(upload, 'error')
      upload.write(JSON.stringify(metadata) + '\npartial body', () => upload.destroy())
      const [error] = await disconnected
      assert.equal(error.code, 'ECONNRESET')
    },
    async save(metadata, code) {
      const response = await request('/save/' + id, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        body: new Blob([JSON.stringify(metadata), '\n', code])
      })
      const body = await response.json()
      assert.equal(body.error, undefined)
      assert.equal(body.value.code, undefined)
      return body.value
    },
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
    get locale() {
      return locale
    },
    async quitPrompt(bounds, expected) {
      const reply = once(lines, 'line', { signal: AbortSignal.timeout(5000) })
      child.stdin.write(JSON.stringify({ method: 'quit', placement: bounds }) + '\n')
      const [line] = await reply
      const message = JSON.parse(line)
      assert.equal(message.method, 'quit')
      if (expected) assert.equal(message.prompt.detail, expected)
      return message.confirm
    },
    async close() {
      // Keep the event stream alive for the window lifetime, including across GC.
      await events.body.cancel()
      child.stdin.end()
      assert.deepEqual(await closed, [0, null], logs)
      assert.doesNotMatch(logs, /Worker unavailable/)
    }
  }
}

test('packaged mongosh loads its code cache and recompiles when V8 rejects it', async (t) => {
  const dir = join(await isolatedRuntime(t), 'runtime')
  const load = () => {
    const result = spawnSync(
      join(dir, nodeName),
      [
        '--input-type=module',
        '-e',
        `
          import { ShellEvaluator, CompassServiceProvider } from './mongosh-runtime.mjs'
          if (typeof ShellEvaluator !== 'function' || typeof CompassServiceProvider !== 'function') process.exit(1)
        `
      ],
      { cwd: dir, timeout: 15000, encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    return result.stderr
  }
  assert.doesNotMatch(load(), /V8 recompiled/)
  await writeFile(join(dir, 'mongosh-cache.bin'), Buffer.from('invalid'))
  assert.match(load(), /V8 recompiled/)
})

test('large query bodies survive a restart with Unicode and line breaks intact', async (t) => {
  const dir = await isolatedRuntime(t)
  const first = await openDesktop(t, dir)
  const code = 'a'.repeat(32 * 1024 * 1024) + '\n查询😀\r\n'
  const saved = await first.save({ name: 'Example' }, code)
  await first.abortSave({ id: saved.id, name: 'Interrupted' })
  assert.equal((await first.call('queries:list'))[0].name, 'Example')
  await first.close()
  const second = await openDesktop(t, dir)
  const [query] = await second.call('queries:list')
  assert.equal(query.id, saved.id)
  assert.ok(query.code === code)
  await second.close()
})

test('palette previews are transient and reset when the settings window closes', async (t) => {
  const first = await openDesktop(t, await isolatedRuntime(t))
  const peer = await first.watchPreview()
  const channel = 'amdm-editor-palette-preview'
  const preview = { palette: { background: '#bc2134' } }
  const original = await first.call('settings:get')
  await first.call(channel, preview)
  assert.deepEqual(await peer.next(), [channel, preview])
  await first.call(channel, { palette: null })
  assert.deepEqual(await peer.next(), [channel, { palette: null }])
  assert.deepEqual(await first.call('settings:get'), original)
  await first.call(channel, preview)
  assert.deepEqual(await peer.next(), [channel, preview])
  await first.disconnect()
  assert.deepEqual(await peer.next(), [channel, { palette: null }])
  await peer.close()
  await first.close()
})

test('recent visits survive restarts and contain only identifiers and timestamps', async (t) => {
  const dir = await isolatedRuntime(t)
  const first = await openDesktop(t, dir)
  const visit = { id: '["saved","example"]', at: 42 }
  const newer = { id: '["connections","two"]', at: 120 }
  const older = { id: '["connections","one"]', at: 90 }
  await first.call('app:saveSearchVisits', [{ ...visit, code: 'private' }, older, newer])
  await first.close()
  const next = await openDesktop(t, dir)
  assert.deepEqual(await next.call('app:loadSearchVisits'), [newer, older, visit])
  await next.close()
})

test('desktop restores the profile window and uses the selected quit language', async (t) => {
  const dir = await isolatedRuntime(t)
  const first = await openDesktop(t, dir)
  const placement = {
    mode: 'maximized',
    bounds: { origin: { x: 35, y: 50 }, size: { width: 1111, height: 703 } }
  }
  await first.call('app:workspaceChanged', true)
  await first.call('settings:update', { language: 'en' })
  assert.equal(
    await first.quitPrompt(
      undefined,
      'All database connections will be disconnected and running queries will be cancelled. Open tabs and unsaved content will not be restored.'
    ),
    true
  )
  assert.equal(first.locale, 'en')
  await first.call('settings:update', { language: 'zh-CN' })
  assert.equal(
    await first.quitPrompt(
      placement,
      '将断开所有数据库连接并取消正在执行的查询。已打开的标签页和未保存的内容不会恢复。'
    ),
    true
  )
  assert.equal(first.locale, 'zh-CN')
  await first.call('settings:update', { language: 'zh-TW' })
  assert.equal(
    await first.quitPrompt(
      undefined,
      '將中斷所有資料庫連線並取消正在執行的查詢。已開啟的分頁和未儲存的內容不會還原。'
    ),
    true
  )
  assert.equal(first.locale, 'zh-TW')
  await first.close()
  const next = await openDesktop(t, dir)
  assert.equal(next.locale, 'zh-TW')
  assert.deepEqual(next.placement, placement)
  const fullScreen = {
    mode: 'fullScreen',
    bounds: { origin: { x: -1100, y: 0 }, size: { width: 1100, height: 660 } }
  }
  await next.quitPrompt(fullScreen)
  await next.close()
  const restored = await openDesktop(t, dir)
  assert.deepEqual(restored.placement, fullScreen)
  await restored.close()
})

test('quit confirmation follows workspace content and the saved preference', async (t) => {
  const { call, quitPrompt, close } = await openDesktop(t, await isolatedRuntime(t))
  assert.equal(await quitPrompt(), false)
  await call('app:workspaceChanged', true)
  assert.equal(await quitPrompt(), true)
  await call('settings:update', { confirmBeforeQuit: false })
  assert.equal(await quitPrompt(), false)
  await close()
})

test('SSH file picker starts in the requested directory', async (t) => {
  const dir = await isolatedRuntime(t)
  await mkdir(join(dir, '.ssh'))
  const { call, close, openFiles } = await openDesktop(t, dir)
  const selected = await call('dialog:openFile', { title: 'Private key', defaultPath: '~/.ssh' })
  assert.deepEqual(openFiles, [{ title: 'Private key', directory: join(dir, '.ssh') }])
  assert.equal(selected, join(dir, 'items.json'))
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
    // Exercise ssh2 with independently generated client and host PEM keys.
    const fixtureKey = () =>
      generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        privateKeyEncoding: { format: 'pem', type: 'sec1' }
      }).privateKey
    const privateKeyPath = join(dir, 'test.key')
    await writeFile(privateKeyPath, fixtureKey(), {
      mode: 0o600
    })
    let forwarded = 0
    const ssh = new ssh2.Server({ hostKeys: [fixtureKey()] }, (client) => {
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
    })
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
    const logs = await call('session:logs', id, -1)
    assert.ok(logs.some((entry) => entry.message === 'Connection ready'))
    assert.ok(logs.every((entry) => entry.component !== 'command'))
    await call('session:clearLogs', id)
    assert.deepEqual(await call('session:logs', id, -1), [])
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
    const { call, close, openFiles } = await openDesktop(t, dir)
    await call('settings:update', { language: 'zh-TW' })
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
    assert.equal(openFiles[0].title, '匯入連線')
    assert.equal(openFiles[0].filters[0].name, '連線檔案')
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
    const preview = join(dir, 'Library/Application Support/AMDM Preview')
    await mkdir(preview)
    const previewFile = join(preview, 'settings.json')
    const preference = JSON.stringify({ version: 1, settings: { theme: 'light' } })
    await writeFile(previewFile, preference)
    assert.equal(profilePath(dir, isolatedEnv(dir)), preview)
    await writeFile(
      join(profile, 'settings.json'),
      JSON.stringify({ version: 1, settings: { theme: 'dark' } })
    )
    await writeFile(
      join(profile, 'queries.json'),
      JSON.stringify({
        version: 1,
        queries: [{ id: 'saved', name: 'Saved', code: 'db.items.find()' }],
        history: [{ id: 'previous', code: 'db.items.countDocuments()' }]
      })
    )
    const mongo = await MongoMemoryServer.create({
      auth: { enable: true, customRootName: 'fixture', customRootPwd: 'sample-password' }
    })
    t.after(() => mongo.stop())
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
          host: new URL(mongo.getUri()).host,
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
    assert.equal((await first.call('settings:get')).theme, 'dark')
    assert.equal((await first.call('session:connect', 'one')).state, 'connected')
    await first.call('queries:save', { id: 'saved', name: 'Edited', code: 'db.items.findOne()' })
    await first.close()
    assert.equal(await readFile(join(profile, 'connections.electron.json'), 'utf8'), original)
    const converted = await readFile(file, 'utf8')
    assert.ok(!converted.includes(encrypted))
    assert.doesNotMatch(converted, /sample-password/)
    await writeFile(provider, stub)
    const second = await openDesktop(t, dir)
    assert.equal((await second.call('session:connect', 'one')).state, 'connected')
    assert.deepEqual(
      (await second.call('queries:list')).map((q) => q.name),
      ['Edited']
    )
    assert.deepEqual(
      (await second.call('history:list')).map((q) => q.id),
      ['previous']
    )
    assert.equal(await readFile(previewFile, 'utf8'), preference)
    const [connection] = await second.call('connections:list')
    const uri = await second.call('connections:buildUri', connection, { includePassword: true })
    assert.equal(new URL(uri).password, 'sample-password')
    await second.close()
    assert.equal(await readFile(file, 'utf8'), converted)
  }
)
