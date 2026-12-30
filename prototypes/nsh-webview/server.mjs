import { resolveLanguage } from '../../src/shared/language'
import { randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { writeJson } from '../../src/main/store/writeJson'
import { normalizeSearchVisits, parseSearchVisits } from '../../src/shared/searchVisits'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { serveStatic } from '../../src/web/server'
import { IPC } from '../../src/shared/ipc'
import { registerUpdatesIpc } from './updates.mjs'
import { registerIpc } from '../../src/main/ipc/registerIpc'
import { connectionStore } from '../../src/main/store/connectionStore'
import { queryStore } from '../../src/main/store/queryStore'
import { settingsStore } from '../../src/main/store/settingsStore'
import { schemaStore } from '../../src/main/store/schemaStore'
import { sessionManager } from '../../src/main/mongo/desktopSession'
import { shutdownImports } from '../../src/main/io/importer'
import { serializerPool } from '../../src/main/workers/serializerPool'
import { handlers, windows, listen, profile, loadKey, native } from './desktop.mjs'

import { migrateMacCredentials } from './mac-credentials.mjs'

await mkdir(profile, { recursive: true, mode: 0o700 })
if (process.platform === 'darwin') await migrateMacCredentials(profile)
for (const store of [connectionStore, queryStore, settingsStore, schemaStore]) store.init()
if (
  connectionStore
    .listConnections()
    .some((c) => c.hasPassword || c.hasSshPassword || c.hasSshPassphrase || c.hasJumpSshPassphrase)
)
  await loadKey(false)
registerIpc(() => {
  void native('settings').catch(console.error)
})
registerUpdatesIpc()
const visitsPath = join(profile, 'search-visits.json')
handlers.set(IPC.appLoadSearchVisits, () =>
  existsSync(visitsPath) ? parseSearchVisits(readFileSync(visitsPath, 'utf8')) : []
)
handlers.set(IPC.appSaveSearchVisits, (_, visits) => {
  writeJson(visitsPath, normalizeSearchVisits(visits))
})
handlers.set(IPC.appWorkspaceChanged, (event, hasContent) => {
  event.sender.hasContent = hasContent === true
})

const previewChannel = IPC.editorPalettePreview
handlers.set(previewChannel, ({ sender }, message) => {
  sender.previewing = message.palette !== null
  for (const { webContents } of windows.values())
    if (webContents !== sender) webContents.send(previewChannel, message)
})

const web = join(import.meta.dirname, 'web')
const server = createServer()
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const host = '127.0.0.1:' + server.address().port
const origin = 'http://' + host
const token = randomBytes(32).toString('hex')
const cookie = 'amdm=' + randomBytes(32).toString('hex')

let nextOwnerId = 0
function subscribe(id, res) {
  if (windows.has(id) || windows.size >= 2) return res.writeHead(409).end()
  const sender = Object.assign(new EventEmitter(), {
    id: ++nextOwnerId,
    page: id,
    isDestroyed: () => res.destroyed || res.writableEnded,
    send: (channel, data) => res.write('data: ' + JSON.stringify([channel, data]) + '\n\n')
  })
  windows.set(id, { webContents: sender, isDestroyed: sender.isDestroyed })
  res.once('close', () => {
    windows.delete(id)
    if (sender.previewing) handlers.get(previewChannel)({ sender }, { palette: null })
    sender.emit('destroyed')
  })
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store'
  })
  res.write(': ready\n\n')
}

// One metadata line followed by raw UTF-8. Decode across chunk boundaries and
// publish only after a complete upload from a live window.
async function saveQuery(sender, req, res) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  for await (const chunk of req) {
    size += chunk.length
    if (size > 128 * 1024 * 1024) throw new Error('Query upload exceeds 128 MiB')
    text += decoder.decode(chunk, { stream: true })
  }
  text += decoder.decode()
  const split = text.indexOf('\n')
  if (split < 0 || split > 65536) throw new Error('Invalid query metadata')
  const metadata = JSON.parse(text.slice(0, split))
  if (sender.isDestroyed() || res.destroyed) throw new Error('Query upload cancelled')
  const saved = await handlers.get(IPC.queriesSave)(
    { sender },
    { ...metadata, code: text.slice(split + 1) }
  )
  res.end(JSON.stringify({ value: { ...saved, code: undefined } }))
}

async function invoke(sender, req, res, save) {
  try {
    if (save) return await saveQuery(sender, req, res)
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 32 * 1024 * 1024) throw new Error('Request exceeds 32 MiB')
      chunks.push(chunk)
    }
    const [channel, ...args] = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const handler = handlers.get(channel)
    if (!handler || sender.isDestroyed()) throw new Error('Unknown desktop request')
    const [c] = args
    if (
      channel === IPC.connectionsImportApply ||
      (channel === IPC.connectionsSave &&
        (c.password || c.sshPassword || c.sshPassphrase || c.jumpSshPassphrase))
    )
      await loadKey(true)
    const value = await handler({ sender }, ...args)
    if (channel === IPC.settingsUpdate) {
      for (const { webContents } of windows.values())
        if (webContents !== sender) webContents.send('settings:sync', value)
    }
    res.end(JSON.stringify({ value }))
  } catch (e) {
    res.end(JSON.stringify({ error: e.message }))
  }
}

server.on('request', (req, res) => {
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin))
    return res.writeHead(403).end()
  if (req.url === '/' && req.method === 'GET' && req.headers.authorization === 'Bearer ' + token) {
    res.setHeader('Set-Cookie', cookie + '; HttpOnly; SameSite=Strict; Path=/')
  } else if (req.headers.cookie !== cookie) return res.writeHead(403).end()
  const route = /^\/(events|invoke|save)\/([0-9a-f-]{36})$/.exec(req.url)
  if (route?.[1] === 'events' && req.method === 'GET') return subscribe(route[2], res)
  if (
    (route?.[1] === 'invoke' || route?.[1] === 'save') &&
    req.method === 'POST' &&
    req.headers.origin === origin &&
    req.headers['content-type'] ===
      (route[1] === 'save' ? 'application/octet-stream' : 'application/json')
  ) {
    const win = windows.get(route[2])
    if (!win) return res.writeHead(403).end()
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    return void invoke(win.webContents, req, res, route[1] === 'save')
  }
  if (req.method === 'GET' && req.url === '/appearance.css') {
    const theme = settingsStore.get().theme
    res.writeHead(200, {
      'Content-Type': 'text/css',
      'Cache-Control': 'no-store'
    })
    const dark = 'body:has(#root:empty){background: #212124}'
    return res.end(
      theme === 'system'
        ? '@media(prefers-color-scheme:dark){' + dark + '}'
        : theme === 'dark'
          ? dark
          : ''
    )
  }
  if (req.method === 'GET') return serveStatic(web, req, res)
  res.writeHead(404).end()
})

let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  const closed = new Promise((resolve) => server.close(resolve))
  server.closeAllConnections()
  await Promise.all([closed, shutdownImports(), sessionManager.shutdown()])
  serializerPool.dispose()
  process.stdin.destroy()
}
process.once('SIGTERM', shutdown)
const windowFile = join(profile, 'window-state.json')
function savedPlacement() {
  if (!existsSync(windowFile)) return
  try {
    const { bounds, isFullScreen, isMaximized } = JSON.parse(readFileSync(windowFile, 'utf8'))
    if (!bounds) return
    const { x, y, width, height } = bounds
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return
    return {
      mode: isFullScreen ? 'fullScreen' : isMaximized ? 'maximized' : 'normal',
      bounds: { origin: { x, y }, size: { width, height } }
    }
  } catch (error) {
    console.error('Unable to restore window bounds', error)
  }
}

const messages = {
  en: {
    message: 'Close AMDM?',
    detail:
      'All database connections will be disconnected and running queries will be cancelled. Open tabs and unsaved content will not be restored.',
    buttons: ['Cancel', 'Close AMDM']
  },
  'zh-CN': {
    message: '关闭 AMDM？',
    detail: '将断开所有数据库连接并取消正在执行的查询。已打开的标签页和未保存的内容不会恢复。',
    buttons: ['取消', '关闭 AMDM']
  },
  'zh-TW': {
    message: '關閉 AMDM？',
    detail: '將中斷所有資料庫連線並取消正在執行的查詢。已開啟的分頁和未儲存的內容不會還原。',
    buttons: ['取消', '關閉 AMDM']
  }
}

listen((placement) => {
  if (placement) {
    const {
      mode,
      bounds: { origin, size }
    } = placement
    try {
      writeJson(windowFile, {
        version: 1,
        bounds: { ...origin, ...size },
        isFullScreen: mode === 'fullScreen',
        isMaximized: mode === 'maximized'
      })
    } catch (error) {
      console.error('Unable to save window bounds', error)
    }
  }
  const confirm =
    settingsStore.get().confirmBeforeQuit &&
    (sessionManager.hasActiveSessions() ||
      Array.from(windows.values()).some((w) => w.webContents.hasContent))
  const locale = resolveLanguage(settingsStore.get().language, [
    Intl.DateTimeFormat().resolvedOptions().locale
  ])
  console.log(JSON.stringify({ method: 'quit', confirm, prompt: messages[locale] }))
}, shutdown)
console.log(
  JSON.stringify({
    method: 'ready',
    placement: savedPlacement(),
    origin,
    token
  })
)
