import { pagesOf, type ResultRows } from './resultRows'
import { isExtended } from './ejson'
import { isPlainObject } from './tableShape'

interface FieldInfo {
  fields: string[]
  allDocuments: boolean
}

const fieldInfoCache = new WeakMap<ResultRows, FieldInfo>()

function* collectResultFieldInfo(docs: ResultRows): Generator<void, FieldInfo> {
  const fields = new Set<string>()
  let allDocuments = docs.length > 0
  for (const page of pagesOf(docs)) {
    const cached = fieldInfoCache.get(page)
    if (cached) {
      for (const key of cached.fields) fields.add(key)
      if (!cached.allDocuments) allDocuments = false
      continue
    }
    const keys = new Set<string>()
    let objects = true
    for (const value of page) {
      if (isPlainObject(value) && !isExtended(value)) {
        for (const key of Object.keys(value)) keys.add(key)
      } else objects = false
      yield
    }
    if (page !== docs) fieldInfoCache.set(page, { fields: [...keys], allDocuments: objects })
    if (!objects) allDocuments = false
    for (const key of keys) fields.add(key)
  }
  return { fields: [...fields], allDocuments }
}

export function cachedResultFieldInfo(docs: ResultRows) {
  return fieldInfoCache.get(docs)
}

export function getResultFieldInfo(docs: ResultRows) {
  const cached = fieldInfoCache.get(docs)
  if (cached) return cached
  const iterator = collectResultFieldInfo(docs)
  let step = iterator.next()
  while (!step.done) step = iterator.next()
  const info = step.value
  fieldInfoCache.set(docs, info)
  return info
}

export async function prepareResultFieldInfo(docs: ResultRows, signal: AbortSignal) {
  const cached = fieldInfoCache.get(docs)
  if (cached) return cached
  const iterator = collectResultFieldInfo(docs)
  let step = iterator.next()
  let deadline = performance.now() + 6
  while (!step.done) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      deadline = performance.now() + 6
    }
    step = iterator.next()
  }
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  fieldInfoCache.set(docs, step.value)
  return step.value
}

export function selectDisplayFields(docs: unknown[], fields: readonly string[] | null): unknown[]
export function selectDisplayFields(docs: ResultRows, fields: readonly string[] | null): ResultRows
export function selectDisplayFields(
  docs: ResultRows,
  fields: readonly string[] | null
): ResultRows {
  if (fields === null) return docs
  const selected = new Set(fields)
  return Array.from(docs, (doc) => {
    if (!isPlainObject(doc) || isExtended(doc)) return doc
    const keys = Object.keys(doc)
    const shown = keys.filter((key) => selected.has(key))
    if (shown.length === keys.length) return doc
    if (shown.length > keys.length / 2) {
      const projected = { ...doc }
      for (const key of keys) if (!selected.has(key)) delete projected[key]
      return projected
    }
    return Object.fromEntries(shown.map((key) => [key, doc[key]]))
  })
}
