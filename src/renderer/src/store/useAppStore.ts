import { create, type StoreApi } from 'zustand'
import { randomUuid } from '@renderer/lib/randomUuid'
import {
  dismissNotification as removeNotification,
  enqueueNotification,
  type AppNotification,
  type NotificationInput
} from '@renderer/lib/notifications'
import { createConnectionsSlice, type ConnectionsSlice } from './connections'
import { createCatalogSlice, type CatalogSlice } from './catalog'
import { createWorkspaceSlice, type WorkspaceSlice } from './workspace'
import { createExecutionSlice, type ExecutionSlice } from './execution'
import { createDocumentsSlice, type DocumentsSlice } from './documents'
import { createQueriesSlice, type QueriesSlice } from './queries'
import { createSchemaSlice, type SchemaSlice } from './schema'
import { createIoSlice, type IoSlice, subscribeToExportProgress } from './io'
import { createSettingsSlice, type SettingsSlice } from './settings'

export { getActiveTab, getActiveResult } from './workspace'
export { emptyCatalog, type CatalogState, type NodeKind, type NodePayload } from './catalog'
export { statusFor } from './connections'
export type { QueryTab, ResultTab, ResultView } from '@renderer/lib/tabs'

export interface AppState
  extends
    ConnectionsSlice,
    CatalogSlice,
    WorkspaceSlice,
    ExecutionSlice,
    DocumentsSlice,
    QueriesSlice,
    SchemaSlice,
    IoSlice,
    SettingsSlice {
  initializing: boolean
  notifications: AppNotification[]
  bootstrap(): Promise<void>
  notify(input: NotificationInput): void
  dismissNotification(id: string): void
  clearNotifications(): void
}

export type SetAppState = StoreApi<AppState>['setState']
export type GetAppState = StoreApi<AppState>['getState']
export type StoreSlice<T> = (set: SetAppState, get: GetAppState) => T

/** One store for all Renderer state. Each slice owns its actions and their backend calls. */
export const useAppStore = create<AppState>((set, get) => ({
  ...createConnectionsSlice(set, get),
  ...createCatalogSlice(set, get),
  ...createWorkspaceSlice(set, get),
  ...createExecutionSlice(set, get),
  ...createDocumentsSlice(set, get),
  ...createQueriesSlice(set, get),
  ...createSchemaSlice(set, get),
  ...createIoSlice(set, get),
  ...createSettingsSlice(set, get),
  initializing: true,
  notifications: [],

  async bootstrap() {
    subscribeToExportProgress(set)
    set({ initializing: true })
    await Promise.all([
      get().loadConnections(),
      get().loadQueries(),
      get().loadHistory(),
      __WEB__ && get().loadSettings(),
      get().loadUpdateState()
    ])
    set({ initializing: false })
  },

  notify(input) {
    set((state) => ({
      notifications: enqueueNotification(state.notifications, input, {
        id: randomUuid(),
        now: Date.now()
      })
    }))
  },

  dismissNotification(id) {
    set((state) => ({ notifications: removeNotification(state.notifications, id) }))
  },

  clearNotifications() {
    set({ notifications: [] })
  }
}))

// Result ownership follows the tab/result lifecycle, including automatic eviction.
useAppStore.subscribe((state, previous) => {
  if (
    state.settings.resultFieldSort !== previous.settings.resultFieldSort ||
    state.settings.resultIdFirst !== previous.settings.resultIdFirst
  ) {
    useAppStore.setState({
      tabs: state.tabs.map((tab) => ({
        ...tab,
        tableColumnOrder: [],
        results: tab.results.map((result) => ({
          ...result,
          foldedLines: { ...result.foldedLines, json: [], console: [] }
        }))
      }))
    })
  }
  if (state.tabs === previous.tabs) return
  const tabs = new Map(state.tabs.map((tab) => [tab.id, tab]))
  for (const tab of previous.tabs) {
    const next = tabs.get(tab.id)
    if (!tab.results.length || next?.results === tab.results) continue
    const retained = new Set(next?.results.map((entry) => entry.result.resultId))
    for (const { result } of tab.results) {
      const id = result.resultId
      if (id && !retained.has(id)) {
        void window.api.shell.release(id).catch(() => {})
      }
    }
  }
})
