import { afterEach, expect, it, vi } from 'vitest'
import { IPC } from '../../../src/shared/ipc'
import { registerUpdatesIpc } from '../../../prototypes/nsh-webview/updates.mjs'

const { handlers, native, preferences } = vi.hoisted(() => ({
  handlers: new Map(),
  native: vi.fn(),
  preferences: { language: 'zh-TW', automaticUpdateChecks: true }
}))
vi.mock('../../../prototypes/nsh-webview/desktop.mjs', () => ({
  ipcMain: { handle: (channel: string, handler: unknown) => handlers.set(channel, handler) },
  app: { getLocale: () => 'en' },
  windows: new Map(),
  native
}))
vi.mock('../../../src/main/store/settingsStore', () => ({
  settingsStore: {
    get: () => preferences,
    update: (patch: object) => Object.assign(preferences, patch)
  }
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('routes manual and timed checks to the native updater when a feed is configured', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('__HAS_FEED__', true)
  native.mockResolvedValue(null)
  registerUpdatesIpc()
  expect(handlers.get(IPC.updatesGetState)().available).toBe(true)
  await handlers.get(IPC.updatesCheck)()
  expect(native).toHaveBeenCalledWith('update', { quiet: false, locale: 'zh-TW' })
  await vi.advanceTimersByTimeAsync(30000)
  expect(native).toHaveBeenLastCalledWith('update', { quiet: true, locale: 'zh-TW' })
  handlers.get(IPC.updatesSetAutomaticChecks)(null, false)
  await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
  expect(native).toHaveBeenCalledTimes(3)
  native.mockRejectedValueOnce(new Error('Update unavailable'))
  await expect(handlers.get(IPC.updatesCheck)()).rejects.toThrow('Update unavailable')
})

it('downloads once in the background and schedules a verified update for quit', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('__HAS_FEED__', true)
  preferences.automaticUpdateChecks = true
  registerUpdatesIpc()
  native
    .mockReset()
    .mockResolvedValueOnce({ version: '27.1.1', canInstall: true })
    .mockImplementationOnce(async (_method, _opts, progress) => {
      progress({ received: 10, total: 40 })
      expect(handlers.get(IPC.updatesGetState)().downloadProgress.percent).toBe(25)
      return true
    })
  await vi.advanceTimersByTimeAsync(30000)
  expect(handlers.get(IPC.updatesGetState)().phase).toBe('downloaded')
  native.mockResolvedValueOnce(1)
  await handlers.get(IPC.updatesShowAvailable)()
  expect(native).toHaveBeenCalledWith('installOnQuit', {})
  expect(native.mock.calls.filter(([method]) => method === 'downloadUpdate')).toHaveLength(1)
})

it('remembers a skipped version on scheduled checks but still offers it manually', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('__HAS_FEED__', true)
  preferences.automaticUpdateChecks = true
  registerUpdatesIpc()
  const update = { version: '27.1.1', canInstall: true, notes: '更新說明' }
  native.mockReset().mockResolvedValueOnce(update).mockResolvedValueOnce(1)
  await handlers.get(IPC.updatesCheck)()
  expect(native.mock.calls[1][1]).toMatchObject({ buttons: ['下載更新', '略過此版本', '稍後提醒'] })
  native.mockResolvedValueOnce(update)
  await vi.advanceTimersByTimeAsync(30000)
  expect(handlers.get(IPC.updatesGetState)().phase).toBe('idle')
  native
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(0)
  await handlers.get(IPC.updatesCheck)()
  expect(native).toHaveBeenLastCalledWith('restartUpdate', {})
})

it('can cancel a transfer and retry it without an overlapping check', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('__HAS_FEED__', true)
  registerUpdatesIpc()
  const update = { version: '27.1.2', canInstall: true }
  const download = Promise.withResolvers<boolean>()
  native
    .mockReset()
    .mockResolvedValueOnce(update)
    .mockResolvedValueOnce(0)
    .mockReturnValueOnce(download.promise)
  const check = handlers.get(IPC.updatesCheck)()
  await vi.advanceTimersByTimeAsync(0)
  expect(handlers.get(IPC.updatesGetState)().phase).toBe('downloading')
  expect(await handlers.get(IPC.updatesCheck)()).toBe(false)
  native.mockResolvedValueOnce(true)
  expect(await handlers.get(IPC.updatesCancelDownload)()).toBe(true)
  download.resolve(false)
  await check
  expect(handlers.get(IPC.updatesGetState)().phase).toBe('available')
  native.mockResolvedValueOnce(0).mockResolvedValueOnce(true).mockResolvedValueOnce(3)
  await handlers.get(IPC.updatesShowAvailable)()
  expect(handlers.get(IPC.updatesGetState)().phase).toBe('downloaded')
})
