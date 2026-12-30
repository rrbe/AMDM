import { useSyncExternalStore } from 'react'
import type { SearchVisit } from './types'

import { normalizeSearchVisits, SEARCH_VISIT_LIMIT as LIMIT } from '@shared/searchVisits'
export { parseSearchVisits } from '@shared/searchVisits'
let visits: SearchVisit[] = []
const listeners = new Set<() => void>()
let saveTimer: ReturnType<typeof setTimeout> | undefined

let loading: Promise<void>
export function loadSearchVisits(): void {
  loading = restoreVisits()
}

async function restoreVisits(): Promise<void> {
  try {
    const stored = await window.api.app.loadSearchVisits()
    // A tab can open while the profile is loading.
    visits = normalizeSearchVisits([...visits, ...stored])
    for (const listener of listeners) listener()
  } catch (error) {
    console.warn('Unable to restore quick search visits', error)
  }
}

export function recordSearchVisit(id: string, at = Date.now()): void {
  visits = [{ id, at }, ...visits.filter((visit) => visit.id !== id)].slice(0, LIMIT)
  for (const listener of listeners) listener()
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSearchVisits, 100)
}

export function flushSearchVisits(): void {
  clearTimeout(saveTimer)
  saveTimer = undefined
  void loading
    .then(() => window.api.app.saveSearchVisits(visits))
    .catch((error) => console.warn('Unable to save quick search visits', error))
}

export function useSearchVisits(): SearchVisit[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => visits
  )
}
