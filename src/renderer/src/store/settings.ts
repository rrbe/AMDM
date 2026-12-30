import { DEFAULT_SETTINGS, type AppSettings, type UpdateState } from '@shared/types'
import { appNotice, errMessage, tr } from './notices'
import type { SetAppState, GetAppState, StoreSlice } from './useAppStore'

// Settings live in a separate BrowserWindow, hence a separate Zustand store.
// BroadcastChannel is the native, dependency-free bridge between same-origin
// renderer windows; the main process remains the persistence authority.
let settingsChannel: BroadcastChannel | null | undefined
let settingsSubscribed = false
let updatesSubscribed = false

function getSettingsChannel(): BroadcastChannel | null {
  if (settingsChannel !== undefined) return settingsChannel
  settingsChannel =
    // oxlint-disable-next-line desktop/no-direct-channel
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('amdm-settings')
  return settingsChannel
}

function subscribeToSettings(set: SetAppState, get: GetAppState): void {
  if (settingsSubscribed) return
  const channel = getSettingsChannel()
  if (!channel) return
  settingsSubscribed = true
  channel.addEventListener('message', (event: MessageEvent<AppSettings>) => {
    const historyLimitChanged = get().settings.historyLimit !== event.data.historyLimit
    set({ settings: event.data })
    if (historyLimitChanged) void get().loadHistory()
  })
}

function subscribeToUpdates(set: SetAppState): void {
  if (updatesSubscribed) return
  updatesSubscribed = true
  window.api.updates.onStateChanged((updateState) => {
    set({ updateState })
  })
}

const EMPTY_UPDATE_STATE: UpdateState = {
  available: false,
  automaticallyChecksForUpdates: false,
  phase: 'idle',
  availableVersion: null,
  downloadProgress: null
}

export interface SettingsSlice {
  settings: AppSettings
  updateState: UpdateState

  checkForUpdates(): Promise<boolean>
  loadUpdateState(): Promise<void>
  setAutomaticUpdateChecks(enabled: boolean): Promise<void>
  showAvailableUpdate(): Promise<boolean>
  cancelUpdateDownload(): Promise<boolean>
  openSettings(): Promise<void>
  loadSettings(): Promise<void>
  updateSettings(patch: Partial<AppSettings>): Promise<void>
}

export const createSettingsSlice: StoreSlice<SettingsSlice> = (set, get) => ({
  settings: DEFAULT_SETTINGS,
  updateState: EMPTY_UPDATE_STATE,

  async checkForUpdates() {
    try {
      const started = await window.api.updates.checkForUpdates()
      if (!started) {
        get().notify(
          appNotice('warn', tr('notify.updateCheckUnavailable'), 'settings', 'updates:unavailable')
        )
      }
      return started
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.updateCheckFailed', { error: errMessage(e) }),
          'settings',
          'updates:check'
        )
      )
      return false
    }
  },

  async loadUpdateState() {
    subscribeToUpdates(set)
    try {
      set({ updateState: await window.api.updates.getState() })
    } catch {
      set({ updateState: EMPTY_UPDATE_STATE })
    }
  },

  async setAutomaticUpdateChecks(enabled) {
    try {
      set({ updateState: await window.api.updates.setAutomaticChecks(enabled) })
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.updateCheckFailed', { error: errMessage(e) }),
          'settings',
          'updates:automatic'
        )
      )
    }
  },

  async showAvailableUpdate() {
    try {
      const started = await window.api.updates.showAvailableUpdate()
      if (!started) {
        get().notify(
          appNotice('warn', tr('notify.updateCheckUnavailable'), 'settings', 'updates:unavailable')
        )
      }
      return started
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.updateDownloadFailed', { error: errMessage(e) }),
          'settings',
          'updates:show'
        )
      )
      return false
    }
  },

  async cancelUpdateDownload() {
    try {
      return await window.api.updates.cancelDownload()
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.cancelUpdateFailed', { error: errMessage(e) }),
          'settings',
          'updates:cancel'
        )
      )
      return false
    }
  },

  async openSettings() {
    try {
      await window.api.app.openSettings()
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.openSettingsFailed'),
          'system',
          'settings:open',
          errMessage(e)
        )
      )
    }
  },

  async loadSettings() {
    subscribeToSettings(set, get)
    try {
      const settings = await window.api.settings.get()
      set({ settings })
    } catch (e) {
      get().notify(
        appNotice(
          'warn',
          tr('notify.loadSettingsFailed'),
          'settings',
          'settings:load',
          errMessage(e)
        )
      )
    }
  },

  async updateSettings(patch) {
    // Optimistic: apply immediately so the UI reflects the toggle, then persist.
    set((s) => ({ settings: { ...s.settings, ...patch } }))
    try {
      const saved = await window.api.settings.update(patch)
      set({ settings: saved })
      getSettingsChannel()?.postMessage(saved)
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.saveSettingsFailed', { error: errMessage(e) }),
          'settings',
          'settings:save'
        )
      )
    }
  }
})
