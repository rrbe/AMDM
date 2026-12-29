import type {
  SavedQuery,
  SavedQueryInput,
  HistoryEntry,
  QueryDeletion,
  QuerySource
} from '@shared/types'
import { appNotice, errMessage, tr } from './notices'
import type { StoreSlice } from './useAppStore'

export interface QueriesSlice {
  savedQueries: SavedQuery[]
  history: HistoryEntry[]

  loadQueries(): Promise<void>
  saveQuery(input: SavedQueryInput): Promise<SavedQuery | null>
  deleteQueries(source: QuerySource, ids: string[]): Promise<QueryDeletion | null>
  undoQueryDeletion(source: QuerySource, token: string): Promise<void>
  loadHistory(): Promise<void>
}

export const createQueriesSlice: StoreSlice<QueriesSlice> = (set, get) => ({
  savedQueries: [],
  history: [],

  async loadQueries() {
    try {
      set({ savedQueries: await window.api.queries.list() })
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.loadSavedQueriesFailed', { error: errMessage(e) }),
          'system',
          'queries:load'
        )
      )
    }
  },

  async saveQuery(input) {
    try {
      const saved = await window.api.queries.save(input)
      await get().loadQueries()
      get().notify(
        appNotice('success', tr('notify.saveQuerySuccess', { name: saved.name }), 'query')
      )
      return saved
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.saveQueryFailed', { error: errMessage(e) }), 'query')
      )
      return null
    }
  },

  async loadHistory() {
    try {
      set({ history: await window.api.history.list() })
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.loadHistoryFailed', { error: errMessage(e) }),
          'system',
          'history:load'
        )
      )
    }
  },

  async deleteQueries(source, ids) {
    try {
      const batch = await window.api.queries.delete(source, ids)
      await (source === 'saved' ? get().loadQueries() : get().loadHistory())
      return batch
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.deleteQueryFailed', { error: errMessage(e) }), 'query')
      )
      return null
    }
  },

  async undoQueryDeletion(source, token) {
    try {
      await window.api.queries.undoDelete(token)
      await (source === 'saved' ? get().loadQueries() : get().loadHistory())
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.undoQueryDeletionFailed', { error: errMessage(e) }), 'query')
      )
    }
  }
})
