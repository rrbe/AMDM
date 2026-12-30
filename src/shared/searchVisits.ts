export interface SearchVisit {
  id: string
  at: number
}

export const SEARCH_VISIT_LIMIT = 50

export function parseSearchVisits(value: string | null): SearchVisit[] {
  if (!value) return []
  return normalizeSearchVisits(JSON.parse(value))
}

export function normalizeSearchVisits(parsed: unknown): SearchVisit[] {
  if (!Array.isArray(parsed)) return []
  const ids = new Set<string>()
  return parsed
    .filter((item): item is SearchVisit => {
      if (
        !item ||
        typeof item.id !== 'string' ||
        typeof item.at !== 'number' ||
        !Number.isFinite(item.at) ||
        ids.has(item.id)
      )
        return false
      ids.add(item.id)
      return true
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, SEARCH_VISIT_LIMIT)
    .map(({ id, at }) => ({ id, at }))
}
