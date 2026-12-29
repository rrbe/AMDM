import { join } from 'node:path'
import { app, BrowserWindow, shell, nativeImage, screen } from 'electron'
import appIcon from '../../build/icon.png?asset'
import { connectionStore } from './store/connectionStore'
import { queryStore } from './store/queryStore'
import { settingsStore } from './store/settingsStore'
import { schemaStore } from './store/schemaStore'
import { windowStateStore } from './store/windowStateStore'
import { resolveWindowBounds } from './store/windowStateCore'
import { registerAppLifecycle, trackMainWindow } from './appLifecycle'
import { registerIpc } from './ipc/registerIpc'
import { registerUpdatesIpc } from './ipc/registerUpdatesIpc'
import { updateSparkleLanguage } from './sparkle'
import { startUpdates } from './updater'
import { bringWindowToFront } from './windowOpenCore'

// Default geometry, also the floor on size. Saved bounds are reconciled against
// these + the connected displays in windowStateCore (off-screen safety).
const WINDOW_DEFAULTS = { width: 1440, height: 920, minWidth: 980, minHeight: 620 }
let settingsWindow: BrowserWindow | null = null

function openSettingsWindow(owner: BrowserWindow): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    bringWindowToFront(settingsWindow)
    return
  }

  const win = new BrowserWindow({
    width: 900,
    height: 620,
    minWidth: 720,
    minHeight: 500,
    show: false,
    title: 'Settings',
    maximizable: false,
    fullscreenable: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 13, y: 13 } : undefined,
    backgroundColor: '#edece8',
    icon: appIcon,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      sandbox: false
    }
  })
  settingsWindow = win
  win.on('closed', () => {
    if (settingsWindow === win) settingsWindow = null
  })
  win.once('ready-to-show', () => bringWindowToFront(win))

  const url = new URL(owner.webContents.getURL())
  url.hash = '#settings'
  void win.loadURL(url.toString())
}

function createWindow(): void {
  const saved = windowStateStore.get()
  const bounds = resolveWindowBounds(
    saved.bounds,
    screen.getAllDisplays().map((d) => d.workArea),
    {
      minWidth: WINDOW_DEFAULTS.minWidth,
      minHeight: WINDOW_DEFAULTS.minHeight,
      defaultWidth: WINDOW_DEFAULTS.width,
      defaultHeight: WINDOW_DEFAULTS.height
    }
  )

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: WINDOW_DEFAULTS.minWidth,
    minHeight: WINDOW_DEFAULTS.minHeight,
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // Align the macOS traffic lights with the sidebar's compact top row.
    trafficLightPosition: process.platform === 'darwin' ? { x: 13, y: 8 } : undefined,
    backgroundColor: '#1e1e1e',
    // Window/taskbar icon for Windows + Linux (macOS uses the .app bundle icon).
    icon: appIcon,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      sandbox: false
    }
  })
  trackMainWindow(win)

  // Full screen and maximize are mutually exclusive; full screen wins so the
  // restored geometry matches how the window was left.
  if (saved.isFullScreen) win.setFullScreen(true)
  else if (saved.isMaximized) win.maximize()

  win.on('ready-to-show', () => win.show())

  // Let the query workspace handle Cmd/Ctrl+W before Electron closes the window.
  win.webContents.on('before-input-event', (_event, input) => {
    const primaryModifier =
      process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta
    win.webContents.setIgnoreMenuShortcuts(
      primaryModifier && !input.alt && !input.shift && input.key.toLowerCase() === 'w'
    )
  })

  // Remember the window geometry across launches. getNormalBounds() returns the
  // restored (un-maximized, un-fullscreen) rect, so re-maximizing / re-entering
  // full screen next launch still restores to a sane size. Debounced because
  // resize/move fire in bursts while dragging.
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  const persistBounds = (): void => {
    if (win.isDestroyed()) return
    windowStateStore.save({
      bounds: win.getNormalBounds(),
      isMaximized: win.isMaximized(),
      isFullScreen: win.isFullScreen()
    })
  }
  const schedulePersist = (): void => {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(persistBounds, 400)
  }
  win.on('resize', schedulePersist)
  win.on('move', schedulePersist)
  win.on('maximize', schedulePersist)
  win.on('unmaximize', schedulePersist)
  win.on('enter-full-screen', schedulePersist)
  win.on('leave-full-screen', schedulePersist)
  win.on('close', () => {
    if (persistTimer) clearTimeout(persistTimer)
    persistBounds() // flush synchronously before the window goes away
  })

  // Dev diagnostics: surface renderer console + crashes in the terminal.
  // (Open DevTools yourself with Cmd/Ctrl+Alt+I when you need them.)
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.webContents.on('console-message', ({ level, message, lineNumber, sourceId }) => {
      console.log(`[renderer:${level}] ${message} (${sourceId}:${lineNumber})`)
    })
    win.webContents.on('render-process-gone', (_e, details) => {
      console.error('[renderer gone]', details)
    })
    win.webContents.on('preload-error', (_e, path, error) => {
      console.error('[preload error]', path, error)
    })
    win.webContents.on('did-fail-load', (_e, code, desc) => {
      console.error('[did-fail-load]', code, desc)
    })
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // electron-vite injects the dev server URL; fall back to the built file.
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    win.loadURL(devUrl)
  } else {
    win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Show our icon on the macOS dock during development (packaged builds use
  // the .app bundle icon, whose file lives inside the asar — skip those).
  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(nativeImage.createFromPath(appIcon))
  }

  connectionStore.init()
  queryStore.init()
  settingsStore.init()
  schemaStore.init()
  windowStateStore.init()
  registerAppLifecycle()
  registerIpc(openSettingsWindow, updateSparkleLanguage)
  registerUpdatesIpc()
  createWindow()
  startUpdates()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
