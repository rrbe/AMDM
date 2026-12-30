import { type ResultRows } from '@renderer/lib/resultRows'
import { formatScalar, isExtended } from './ejson'
import { inlineText, toInlineJsonTokens } from './format'
import { plainScalarText } from './resultCopy'
import { cellValue, isPlainObject, type TableColumn } from './tableShape'

const SAMPLE_ROWS = 50
const SAMPLE_CELLS = 2_000
export const MAX_AUTO_WIDTH = 360

// Result snapshots are immutable. Retain only the latest measurement per live
// snapshot so switching views doesn't reformat and measure the same cells.
const measurements = new WeakMap<
  ResultRows,
  {
    headerFont: string
    bodyFont: string
    timeZone?: string
    widths: ReadonlyMap<string, number>
  }
>()

export function measureTableColumnWidths(
  columns: TableColumn[],
  docs: ResultRows,
  fontSize: number,
  timeZone?: string
): ReadonlyMap<string, number> {
  const widths = new Map<string, number>()
  if (!columns.length) return widths

  const style = getComputedStyle(document.documentElement)
  const headerFont = `500 ${style.getPropertyValue('--fs-sm')} ${style.getPropertyValue('--font-ui')}`
  const bodyFont = `${fontSize}px ${style.getPropertyValue('--font-mono')}`
  const cached = measurements.get(docs)
  // Column IDs encode the full path, including the label. Order doesn't affect sampling.
  if (
    cached &&
    cached.headerFont === headerFont &&
    cached.bodyFont === bodyFont &&
    cached.timeZone === timeZone &&
    cached.widths.size === columns.length &&
    columns.every((column) => cached.widths.has(column.id))
  )
    return cached.widths

  const context = document.createElement('canvas').getContext('2d')!
  context.font = headerFont
  for (const column of columns) {
    // The header reserves 28px padding, a 13px sort icon, a 6px gap and a 1px border.
    widths.set(column.id, Math.ceil(context.measureText(inlineText(column.label)).width) + 48)
  }

  context.font = bodyFont
  const sampleSize = Math.min(
    docs.length,
    SAMPLE_ROWS,
    Math.max(1, Math.floor(SAMPLE_CELLS / columns.length))
  )
  const textWidths = new Map<string | number, number>()
  for (const column of columns) {
    const samples: number[] = []
    for (let row = 0; row < sampleSize; row++) {
      const { present, value } = cellValue(docs.at(row), column.path)
      if (!present) continue
      let text: string
      if (Array.isArray(value) || (isPlainObject(value) && !isExtended(value))) {
        text = toInlineJsonTokens(value, timeZone)
          .map((token) => token.text)
          .join('')
      } else {
        const scalar = formatScalar(value, timeZone)
        text =
          column.path[0] === '_id' && scalar.type === 'objectId'
            ? plainScalarText(value)
            : scalar.text
      }
      text = inlineText(text)
      // Printable ASCII has a fixed advance in the table's monospace body font.
      // Unicode can use fallback fonts, combining marks or wide glyphs.
      const key = /^[\x20-\x7e]+$/.test(text) ? text.length : text
      let width = textWidths.get(key)
      if (width === undefined) {
        width = Math.ceil(context.measureText(text).width) + 21
        textWidths.set(key, width)
      }
      samples.push(width)
    }
    samples.sort((a, b) => a - b)
    const typicalWidth = samples[Math.ceil(samples.length * 0.9) - 1] ?? 0
    widths.set(column.id, Math.max(widths.get(column.id)!, typicalWidth))
  }
  if (document.fonts.status === 'loaded')
    measurements.set(docs, { headerFont, bodyFont, timeZone, widths })
  return widths
}
