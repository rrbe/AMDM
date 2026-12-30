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
  native.mockResolvedValue(true)
  registerUpdatesIpc()
  expect(handlers.get(IPC.updatesGetState)().available).toBe(true)
  await handlers.get(IPC.updatesCheck)()
  expect(native).toHaveBeenCalledWith('update', { quiet: false, locale: 'zh-TW' })
  await vi.advanceTimersByTimeAsync(30000)
  expect(native).toHaveBeenLastCalledWith('update', { quiet: true, locale: 'zh-TW' })
  handlers.get(IPC.updatesSetAutomaticChecks)(null, false)
  await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
  expect(native).toHaveBeenCalledTimes(2)
  native.mockRejectedValueOnce(new Error('Update unavailable'))
  await expect(handlers.get(IPC.updatesCheck)()).rejects.toThrow('Update unavailable')
})
