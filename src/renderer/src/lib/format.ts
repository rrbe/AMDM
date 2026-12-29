/**
 * Pretty-print EJSON values into an array of indented text lines for the
 * (virtualized) JSON view. We render extended types in shell style
 * (`ObjectId("..")`, `ISODate("..")`, `NumberLong("..")`) rather than raw
 * `{ $oid: ".." }`, matching what developers expect from the mongo shell.
 *
 * Output is line-based so the JSON view can virtualize by line and stay smooth
 * for very large results (we never build one giant string and hand it to the
 * DOM).
 */
import type { CollectionSort } from '@shared/types'
import { entriesOf, formatScalar, isExtended } from './ejson'

/** A colored segment of a JSON line (key, scalar value, or punctuation). */
export interface JsonToken {
  text: string
  /** CSS class: 'json-key' | 'json-punct' | `v-${ValueType}` for scalars. */
  cls: string
  /** Original UTC shell value when display text uses a result time zone. */
  copyText?: string
}

export interface JsonLine {
  /** Indentation depth (number of 2-space units). */
  depth: number
  /** Rendered line text (indent-free; the plain fallback for export/edit/explain). */
  text: string
  /** Same content split into colored segments, for the syntax-highlighted view. */
  tokens: JsonToken[]
  /** Non-empty container: the matching closing line and its punctuation. */
  fold?: { end: number; closeText: string }
}

export interface JsonLineSource<T extends { depth: number; fold?: JsonLine['fold'] }> {
  length: number
  getLine(index: number): T
  hasFoldable(includeRoot: boolean): boolean
  foldableIndexes(includeRoot: boolean): number[]
  visibleRows(collapsed: ReadonlySet<number>): { length: number; at(row: number): number }
}

const INDENT = '  '

function quoteKey(key: string): string {
  // Always quote keys in JSON-ish output for predictability.
  return JSON.stringify(key)
}

function punct(text: string): JsonToken {
  return { text, cls: 'json-punct' }
}

/** Build display tokens with source UTC copy values for BSON Dates. */
function scalarToken(value: unknown, timeZone?: string): JsonToken {
  const { type, text } = formatScalar(value, timeZone)
  const token: JsonToken = {
    text: type === 'string' ? JSON.stringify(text) : text,
    cls: `v-${type}`
  }
  if (type === 'date' && timeZone) token.copyText = formatScalar(value).text
  return token
}

const INLINE_PREVIEW_ITEMS = 5
const INLINE_PREVIEW_TEXT_LENGTH = 80

export function inlineText(text: string): string {
  return text.length > INLINE_PREVIEW_TEXT_LENGTH
    ? `${text.slice(0, INLINE_PREVIEW_TEXT_LENGTH)}…`
    : text
}

function inlineValue(value: unknown, timeZone?: string): JsonToken {
  if (Array.isArray(value))
    return { text: value.length ? `[ ${value.length} ]` : '[]', cls: 'v-array' }
  if (typeof value === 'object' && value !== null && !isExtended(value)) {
    return { text: Object.keys(value).length ? '{ … }' : '{}', cls: 'v-object' }
  }
  if (typeof value === 'string') return { text: JSON.stringify(inlineText(value)), cls: 'v-string' }
  const token = scalarToken(value, timeZone)
  return { ...token, text: inlineText(token.text) }
}

/** One level of an object/array, with bounded entries and text for Table cells. */
export function toInlineJsonTokens(value: unknown, timeZone?: string): JsonToken[] {
  const isArray = Array.isArray(value)
  if (!isArray && (typeof value !== 'object' || value === null || isExtended(value))) {
    return [inlineValue(value, timeZone)]
  }

  const tokens: JsonToken[] = [punct(isArray ? '[' : '{')]
  let count = 0
  const addValue = (item: unknown, key?: string): void => {
    tokens.push(punct(count++ ? ', ' : ' '))
    if (key !== undefined) {
      const text = inlineText(key)
      tokens.push(
        { text: /^[A-Za-z_$][\w$]*$/.test(text) ? text : quoteKey(text), cls: 'json-key' },
        punct(': ')
      )
    }
    tokens.push(inlineValue(item, timeZone))
  }

  if (isArray) {
    for (let index = 0; index < Math.min(value.length, INLINE_PREVIEW_ITEMS); index++)
      addValue(value[index])
    if (value.length > INLINE_PREVIEW_ITEMS) tokens.push(punct(', …'))
  } else {
    for (const key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      if (count === INLINE_PREVIEW_ITEMS) {
        tokens.push(punct(', …'))
        break
      }
      addValue((value as Record<string, unknown>)[key], key)
    }
  }
  tokens.push(punct(`${count ? ' ' : ''}${isArray ? ']' : '}'}`))
  return tokens
}

/**
 * Recursively flatten a value into JsonLine[]. `keyPrefix`, when provided, is
 * prepended to the opening line (e.g. `"name": `).
 */
function pushLines(
  value: unknown,
  depth: number,
  keyText: string | null,
  trailingComma: boolean,
  out: JsonLine[],
  timeZone: string | undefined,
  sort: CollectionSort,
  idFirst: boolean
): void {
  const comma = trailingComma ? ',' : ''
  const keyPrefix = keyText === null ? '' : `${keyText}: `
  const keyToks: JsonToken[] =
    keyText === null ? [] : [{ text: keyText, cls: 'json-key' }, punct(': ')]
  const commaToks: JsonToken[] = comma ? [punct(comma)] : []

  // A plain array or plain (non-extended) object is a container — even when
  // empty (it renders as `{}` / `[]`). Everything else (scalars, extended EJSON
  // wrappers like {$oid}) is a leaf rendered via formatScalar.
  const isArray = Array.isArray(value)
  const isContainer = isArray || (typeof value === 'object' && value !== null && !isExtended(value))

  if (!isContainer) {
    const token = scalarToken(value, timeZone)
    const valText = token.text
    out.push({
      depth,
      text: `${keyPrefix}${valText}${comma}`,
      tokens: [...keyToks, token, ...commaToks]
    })
    return
  }

  const open = isArray ? '[' : '{'
  const close = isArray ? ']' : '}'
  const entries = entriesOf(value, sort, idFirst)

  if (entries.length === 0) {
    out.push({
      depth,
      text: `${keyPrefix}${open}${close}${comma}`,
      tokens: [...keyToks, punct(`${open}${close}`), ...commaToks]
    })
    return
  }

  const start = out.length
  out.push({ depth, text: `${keyPrefix}${open}`, tokens: [...keyToks, punct(open)] })
  entries.forEach(([k, v], i) => {
    const last = i === entries.length - 1
    const childKey = isArray ? null : quoteKey(k)
    pushLines(v, depth + 1, childKey, !last, out, timeZone, sort, idFirst)
  })
  out.push({ depth, text: `${close}${comma}`, tokens: [punct(close), ...commaToks] })
  out[start].fold = { end: out.length - 1, closeText: `${close}${comma}` }
}

/** Flatten any EJSON value into virtualizable lines. */
export function toJsonLines(
  value: unknown,
  timeZone?: string,
  sort: CollectionSort = 'natural',
  idFirst = false
): JsonLine[] {
  const out: JsonLine[] = []
  pushLines(value, 0, null, false, out, timeZone, sort, idFirst)
  return out
}

/** Project the full line array onto visible rows without visiting hidden subtrees. */
export function visibleJsonLineIndexes(
  lines: readonly { fold?: JsonLine['fold'] }[],
  collapsed: ReadonlySet<number>
): number[] {
  const visible: number[] = []
  for (let index = 0; index < lines.length; index++) {
    visible.push(index)
    const fold = lines[index].fold
    if (fold && collapsed.has(index)) index = fold.end
  }
  return visible
}

/** Indentation string for a given depth (exported for the view to apply). */
export function indentFor(depth: number): string {
  return INDENT.repeat(depth)
}
