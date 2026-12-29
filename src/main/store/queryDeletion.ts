import { randomUUID } from 'node:crypto'
import type { HistoryEntry, QueryDeletion, QuerySource, SavedQuery } from '../../shared/types'

interface Library {
  queries: SavedQuery[]
  history: HistoryEntry[]
}

type Update = Pick<Library, 'queries'> | Pick<Library, 'history'>

// A store (or a Web user) owns one undo batch. Never accept replacement
// history or query contents across the IPC / RPC boundary.
const pending = new WeakMap<Library, { token: string; restore: (limit: number) => Update }>()

function remove<T extends { id: string }>(rows: T[], ids: Set<string>) {
  const removed = new Map<string, T>()
  const order = rows.map((row) => row.id)
  const remaining = rows.filter((row) => {
    if (!ids.has(row.id)) return true
    removed.set(row.id, row)
    return false
  })

  // Keep newer writes, including edits under a reused id. Original order
  // distinguishes separate executions with the same millisecond timestamp.
  function restore(current: T[], prependNew: boolean): T[] {
    const entries = new Map(removed)
    for (const row of current) entries.set(row.id, row)
    const original: T[] = []
    for (const id of order) {
      const row = entries.get(id)
      if (row) original.push(row)
      entries.delete(id)
    }
    return prependNew ? [...entries.values(), ...original] : [...original, ...entries.values()]
  }
  return { remaining, count: removed.size, restore }
}

export function deleteQueries<T extends Library>(
  state: T,
  source: QuerySource,
  ids: string[],
  persist: (next: T) => void
): QueryDeletion {
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string'))
    throw new Error('Invalid query IDs')
  const selected = new Set(ids)
  const token = randomUUID()
  function commit(
    update: Update,
    count: number,
    restore: (limit: number) => Update
  ): QueryDeletion {
    if (count) {
      persist({ ...state, ...update })
      Object.assign(state, update)
      pending.set(state, { token, restore })
    }
    return { token, count }
  }
  if (source === 'saved') {
    const batch = remove(state.queries, selected)
    return commit({ queries: batch.remaining }, batch.count, () => ({
      queries: batch.restore(state.queries, false)
    }))
  }
  if (source !== 'history') throw new Error('Invalid query source')
  const batch = remove(state.history, selected)
  return commit({ history: batch.remaining }, batch.count, (limit) => ({
    history: batch.restore(state.history, true).slice(0, Math.max(1, limit))
  }))
}

export function undoQueryDeletion<T extends Library>(
  state: T,
  token: string,
  limit: number,
  persist: (next: T) => void
): void {
  const batch = pending.get(state)
  if (!batch || batch.token !== token) throw new Error('Query deletion is no longer available')
  const update = batch.restore(limit)
  persist({ ...state, ...update })
  Object.assign(state, update)
  pending.delete(state)
}
