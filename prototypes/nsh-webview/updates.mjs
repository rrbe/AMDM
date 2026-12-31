import { IPC } from '../../src/shared/ipc'
import { nativeDialogs, nativeLocale } from '../../src/main/nativeDialogs'
import { settingsStore } from '../../src/main/store/settingsStore'
import { ipcMain, native, windows } from './desktop.mjs'

export function registerUpdatesIpc() {
  let update
  let phase = 'idle'
  let downloadProgress = null
  let showing = false
  const state = () => ({
    available: __HAS_FEED__,
    automaticallyChecksForUpdates: __HAS_FEED__ && settingsStore.get().automaticUpdateChecks,
    phase,
    availableVersion: update?.version ?? null,
    downloadProgress
  })
  function publish(next, progress = null) {
    phase = next
    downloadProgress = progress
    const current = state()
    for (const { webContents } of windows.values())
      webContents.send(IPC.updatesStateChanged, current)
    return current
  }
  const ask = (message, detail, buttons) =>
    native('confirm', { message, detail, buttons, cancelId: buttons.length - 1, update: true })

  async function download() {
    publish('downloading')
    const start = Date.now()
    try {
      const completed = await native('downloadUpdate', {}, ({ received, total }) => {
        const percent = total ? Math.min(100, Math.floor((100 * received) / total)) : 0
        if (downloadProgress?.percent !== percent)
          publish('downloading', {
            percent,
            transferred: received,
            total: total ?? 0,
            bytesPerSecond: Math.round((1000 * received) / Math.max(1, Date.now() - start))
          })
      })
      publish(completed ? 'downloaded' : 'available')
      return completed
    } catch (error) {
      publish('available')
      throw error
    }
  }
  function skip() {
    settingsStore.update({ skippedUpdateVersion: update.version })
    update = undefined
    publish('idle')
  }
  async function show() {
    if (!update || showing || phase === 'downloading') return false
    showing = true
    try {
      const t = nativeDialogs().update
      const title = 'AMDM ' + update.version
      const notes = (update.notes ?? '').replace(/^#+ /gm, '').replace(/\\([.\-#()])/g, '$1')
      if (!update.canInstall) {
        await ask(title, t.readOnly + '\n' + update.url, [t.ok])
        return true
      }
      if (phase !== 'downloaded') {
        const action = await ask(title, notes, [t.download, t.skip, t.later])
        if (action === 1) skip()
        if (action !== 0 || !(await download())) return true
      }
      const action = await ask(title, t.ready + '\n\n' + notes, [
        t.restart,
        t.onQuit,
        t.skip,
        t.later
      ])
      if (action === 2) skip()
      if (action === 0) await native('restartUpdate', {})
      if (action === 1) {
        await native('installOnQuit', {})
        await ask(title, t.scheduled, [t.ok])
      }
      return true
    } finally {
      showing = false
    }
  }
  async function check(quiet) {
    if (!__HAS_FEED__ || showing || phase === 'checking' || phase === 'downloading') return false
    if (phase === 'downloaded') return quiet || show()
    publish('checking')
    try {
      update = await native('update', { quiet, locale: nativeLocale() })
      if (quiet && update?.version === settingsStore.get().skippedUpdateVersion) update = undefined
      publish(update ? 'available' : 'idle')
    } catch (error) {
      update = undefined
      publish('idle')
      throw error
    }
    if (quiet) {
      if (update?.canInstall && state().automaticallyChecksForUpdates) await download()
    } else if (update) return show()
    else {
      const t = nativeDialogs().update
      await ask('AMDM', t.current, [t.ok])
    }
    return true
  }
  if (__HAS_FEED__) {
    const automatic = () => {
      if (settingsStore.get().automaticUpdateChecks) void check(true).catch(console.error)
    }
    setTimeout(automatic, 30_000).unref()
    setInterval(automatic, 6 * 60 * 60 * 1000).unref()
  }
  ipcMain.handle(IPC.updatesGetState, state)
  ipcMain.handle(IPC.updatesSetAutomaticChecks, (_, enabled) => {
    if (__HAS_FEED__) settingsStore.update({ automaticUpdateChecks: enabled })
    return publish(phase, downloadProgress)
  })
  ipcMain.handle(IPC.updatesCheck, () => check(false))
  ipcMain.handle(IPC.updatesShowAvailable, show)
  ipcMain.handle(
    IPC.updatesCancelDownload,
    () => phase === 'downloading' && native('cancelUpdate', {})
  )
}
