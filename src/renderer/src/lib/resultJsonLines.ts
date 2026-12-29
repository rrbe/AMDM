import { ResultPages } from './resultRows'
import type { CollectionSort } from '@shared/types'
import { isExtended, orderFieldNames } from './ejson'
import { toJsonLines, type JsonLine, type JsonLineSource } from './format'

interface Shape {
  value: Record<string, unknown> | unknown[]
  keys: string[]
  starts: number[]
  children: Map<number, Shape>
  length: number
}

interface Options {
  timeZone?: string
  sort: CollectionSort
  idFirst: boolean
}

interface JsonCache {
  sort: CollectionSort
  idFirst: boolean
  shapes: WeakMap<object, Shape>
  fields?: readonly string[] | null
  timeZone?: string
  source?: JsonLineSource<JsonLine>
  root?: Shape
}

const caches = new WeakMap<object, JsonCache>()

function cacheFor(value: unknown, options: Options): JsonCache {
  const key = typeof value === 'object' && value !== null ? value : undefined
  const cached = key && caches.get(key)
  if (cached && cached.sort === options.sort && cached.idFirst === options.idFirst) return cached
  const cache = {
    sort: options.sort,
    idFirst: options.idFirst,
    shapes: new WeakMap<object, Shape>()
  }
  if (key) caches.set(key, cache)
  return cache
}

export function cachedResultJsonLines(
  docs: unknown,
  fields: readonly string[] | null,
  options: Options
): JsonLineSource<JsonLine> | undefined {
  const cache = typeof docs === 'object' && docs !== null ? caches.get(docs) : undefined
  return cache?.sort === options.sort &&
    cache.idFirst === options.idFirst &&
    cache.fields === fields &&
    cache.timeZone === options.timeZone
    ? cache.source
    : undefined
}

export async function createResultJsonLines(
  docs: unknown,
  fields: readonly string[] | null,
  options: Options,
  signal: AbortSignal
): Promise<JsonLineSource<JsonLine>> {
  const existing = cachedResultJsonLines(docs, fields, options)
  if (existing) return existing
  const cache = cacheFor(docs, options)
  const selected = fields === null ? null : new Set(fields)
  function* prepare(
    value: unknown,
    depth: number,
    shapes: WeakMap<object, Shape>
  ): Generator<void, Shape | undefined> {
    if (typeof value !== 'object' || value === null || isExtended(value)) return undefined
    const filtered = depth === 1 && !Array.isArray(value) && selected !== null
    const selectionRoot = depth === 0 && selected !== null
    const cached = shapes.get(value)
    if (cached && !filtered && !selectionRoot) return cached
    const array = Array.isArray(value)
    const keys =
      filtered && selected.size === 0
        ? []
        : (cached?.keys ??
          (array
            ? Array.from({ length: value.length }, (_, index) => String(index))
            : orderFieldNames(Object.keys(value), options.sort, options.idFirst)))
    const shape: Shape = {
      value: value as Shape['value'],
      keys: filtered ? [] : keys,
      starts: [],
      children: new Map(),
      length: !filtered && keys.length ? 2 : 1
    }
    for (let index = 0; index < keys.length; index++) {
      if (index % 256 === 0) yield
      if (filtered && !selected.has(keys[index])) continue
      const projectedIndex = filtered ? shape.keys.length : index
      if (filtered) {
        if (shape.keys.length === 0) shape.length = 2
        shape.keys.push(keys[index])
      }
      const child =
        cached && filtered
          ? cached.children.get(index)
          : yield* prepare((value as Record<string, unknown>)[keys[index]], depth + 1, shapes)
      shape.starts.push(shape.length - 1)
      if (child) shape.children.set(projectedIndex, child)
      shape.length += child?.length ?? 1
    }
    if (!filtered && !selectionRoot) shapes.set(value, shape)
    return shape
  }
  // Page arrays share one pair of outer brackets. Each page keeps its own
  // offsets, even if it used to be the last page of a shorter snapshot.
  const roots: { shape: Shape; start: number }[] = []
  let length = 1
  function* indexPages(): Generator<void> {
    const pages = docs instanceof ResultPages ? docs.pages : [docs]
    let start = 0
    for (const page of pages) {
      const entry = cacheFor(page, options)
      const shape =
        entry.fields === fields && entry.root ? entry.root : yield* prepare(page, 0, entry.shapes)
      if (!shape) return
      if (entry.fields !== fields) entry.source = undefined
      entry.fields = fields
      entry.root = shape
      roots.push({ shape, start })
      length = start + shape.length
      start = length - 2
    }
  }
  const iterator = indexPages()
  let deadline = performance.now() + 6
  let step = iterator.next()
  while (!step.done) {
    if (signal.aborted) {
      iterator.return(undefined)
      throw new DOMException('Aborted', 'AbortError')
    }
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      deadline = performance.now() + 6
    }
    step = iterator.next()
  }
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  const root = roots[0]?.shape
  const formatted = new Map<number, JsonLine>()
  const getLine = (index: number): JsonLine => {
    const hit = formatted.get(index)
    if (hit) return hit
    if (!root) return toJsonLines(docs, options.timeZone, options.sort, options.idFirst)[0]
    let page = 0
    let limit = roots.length
    while (page + 1 < limit) {
      const mid = (page + limit) >>> 1
      if (roots[mid].start < index) page = mid
      else limit = mid
    }
    let { shape, start } = roots[page]
    let depth = 0
    let key: string | null = null
    let comma = false
    let line: JsonLine
    while (true) {
      const array = Array.isArray(shape.value)
      const prefix = key === null ? '' : `${key}: `
      const keyTokens =
        key === null
          ? []
          : [
              { text: key, cls: 'json-key' },
              { text: ': ', cls: 'json-punct' }
            ]
      const suffix = comma ? ',' : ''
      if (shape.keys.length === 0) {
        const text = array ? '[]' : '{}'
        line = {
          depth,
          text: prefix + text + suffix,
          tokens: [
            ...keyTokens,
            { text, cls: 'json-punct' },
            ...(comma ? [{ text: ',', cls: 'json-punct' }] : [])
          ]
        }
        break
      }
      if (index === start) {
        const closeText = (array ? ']' : '}') + suffix
        line = {
          depth,
          text: prefix + (array ? '[' : '{'),
          tokens: [...keyTokens, { text: array ? '[' : '{', cls: 'json-punct' }],
          fold: { end: depth === 0 ? length - 1 : start + shape.length - 1, closeText }
        }
        break
      }
      if (index === start + shape.length - 1) {
        const text = array ? ']' : '}'
        line = {
          depth,
          text: text + suffix,
          tokens: [
            { text, cls: 'json-punct' },
            ...(comma ? [{ text: ',', cls: 'json-punct' }] : [])
          ]
        }
        break
      }
      let low = 0
      let high = shape.starts.length
      while (low + 1 < high) {
        const middle = (low + high) >>> 1
        if (shape.starts[middle] <= index - start) low = middle
        else high = middle
      }
      const childKey = shape.keys[low]
      key = array ? null : JSON.stringify(childKey)
      comma = low < shape.keys.length - 1 || (depth === 0 && page + 1 < roots.length)
      depth++
      const child = shape.children.get(low)
      if (child) {
        start += shape.starts[low]
        shape = child
        continue
      }
      const scalar = toJsonLines(
        (shape.value as Record<string, unknown>)[childKey],
        options.timeZone,
        options.sort,
        options.idFirst
      )[0]
      const scalarPrefix = key === null ? '' : `${key}: `
      line = {
        depth,
        text: scalarPrefix + scalar.text + (comma ? ',' : ''),
        tokens: [
          ...(key === null
            ? []
            : [
                { text: key, cls: 'json-key' },
                { text: ': ', cls: 'json-punct' }
              ]),
          ...scalar.tokens,
          ...(comma ? [{ text: ',', cls: 'json-punct' }] : [])
        ]
      }
      break
    }
    if (formatted.size >= 256) formatted.delete(formatted.keys().next().value!)
    formatted.set(index, line)
    return line
  }
  const source: JsonLineSource<JsonLine> = {
    length,
    getLine,
    hasFoldable(includeRoot) {
      if (includeRoot) return !!root?.keys.length
      for (const { shape } of roots) {
        for (const child of shape.children.values()) if (child.keys.length) return true
      }
      return false
    },
    foldableIndexes(includeRoot) {
      const indexes: number[] = []
      const visit = (shape: Shape, start: number, depth: number): void => {
        if (!shape.keys.length) return
        if (depth > 0 || (includeRoot && start === 0)) indexes.push(start)
        for (const [index, child] of shape.children)
          visit(child, start + shape.starts[index], depth + 1)
      }
      for (const { shape, start } of roots) visit(shape, start, 0)
      return indexes
    },
    visibleRows(collapsed) {
      const ranges: { start: number; row: number; length: number }[] = []
      let cursor = 0
      let count = 0
      for (const index of [...collapsed].sort((a, b) => a - b)) {
        if (index < cursor || index >= length) continue
        const fold = getLine(index).fold
        if (!fold) continue
        const rangeLength = index + 1 - cursor
        ranges.push({ start: cursor, row: count, length: rangeLength })
        count += rangeLength
        cursor = fold.end + 1
      }
      if (cursor < length) ranges.push({ start: cursor, row: count, length: length - cursor })
      count += length - cursor
      return {
        length: count,
        at(row) {
          let low = 0
          let high = ranges.length
          while (low + 1 < high) {
            const middle = (low + high) >>> 1
            if (ranges[middle].row <= row) low = middle
            else high = middle
          }
          return ranges[low].start + row - ranges[low].row
        }
      }
    }
  }
  cache.fields = fields
  cache.timeZone = options.timeZone
  cache.source = source
  return source
}
