import type { SavedQuery, SavedQueryInput, HistoryEntry } from '@shared/types'
import { appNotice, errMessage, tr } from './notices'
import type { StoreSlice } from './useAppStore'

export interface QueriesSlice {
  savedQueries: SavedQuery[]
  history: HistoryEntry[]

  loadQueries(): Promise<void>
  saveQuery(input: SavedQueryInput): Promise<SavedQuery | null>
  deleteQuery(id: string): Promise<void>
  loadHistory(): Promise<void>
  clearHistory(): Promise<void>
}

export const createQueriesSlice: StoreSlice<QueriesSlice> = (set, get) => ({
  savedQueries: [],
  history: [],

  async loadQueries() {
    try {
      set({ savedQueries: await window.api.queries.list() })
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.loadSavedQueriesFailed', { error: errMessage(e) }), 'system', 'queries:load')
      )
    }
  },

  async saveQuery(input) {
    try {
      const saved = await window.api.queries.save(input)
      await get().loadQueries()
      get().notify(appNotice('success', tr('notify.saveQuerySuccess', { name: saved.name }), 'query'))
      return saved
    } catch (e) {
      get().notify(appNotice('error', tr('notify.saveQueryFailed', { error: errMessage(e) }), 'query'))
      return null
    }
  },

  async deleteQuery(id) {
    try {
      await window.api.queries.delete(id)
      await get().loadQueries()
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.deleteQueryFailed', { error: errMessage(e) }), 'query', `query:${id}:delete`)
      )
    }
  },

  async loadHistory() {
    try {
      set({ history: await window.api.history.list() })
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.loadHistoryFailed', { error: errMessage(e) }), 'system', 'history:load')
      )
    }
  },

  async clearHistory() {
    try {
      await window.api.history.clear()
      set({ history: [] })
    } catch (e) {
      get().notify(appNotice('error', tr('notify.clearHistoryFailed', { error: errMessage(e) }), 'system'))
    }
  }
})
