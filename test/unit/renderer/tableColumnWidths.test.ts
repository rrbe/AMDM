import { afterEach, expect, it, vi } from 'vitest'
import { measureTableColumnWidths } from '@renderer/lib/tableColumnWidths'
import { deriveTableColumnGroups } from '@renderer/lib/tableShape'

afterEach(() => vi.unstubAllGlobals())

it('reuses table widths only for the same rows, field set, fonts and time zone', () => {
  const measureText = vi.fn((text: string) => ({ width: text.length * 8 }))
  const fonts = { status: 'loading' }
  vi.stubGlobal('document', {
    fonts,
    createElement: () => ({ getContext: () => ({ measureText }) })
  })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => name }))
  const docs = [{ a: 'alpha', b: 'bravo' }]
  const columns = deriveTableColumnGroups(docs, 'inline').flatMap((group) => group.columns)
  const measure = (rows = docs, fields = columns, font = 14, zone = 'UTC') =>
    measureTableColumnWidths(fields, rows, font, zone)
  const loading = measure()
  fonts.status = 'loaded'
  const first = measure()
  expect(first).not.toBe(loading)
  measureText.mockClear()
  expect(measure(docs, [...columns].reverse())).toBe(first)
  expect(measureText).not.toHaveBeenCalled()
  expect(measure([...docs])).not.toBe(first)
  const resized = measure(docs, columns, 16)
  expect(resized).not.toBe(first)
  expect(measure(docs, columns, 16, 'Asia/Shanghai')).not.toBe(resized)
  expect(measure(docs, columns.slice(0, 1)).size).toBe(1)
  expect(measure(docs, columns.slice(1)).has(columns[1].id)).toBe(true)
})

it('shares monospace ASCII measurements and measures equal-length Unicode strings separately', () => {
  const measureText = vi.fn((text: string) => ({
    width: text.includes('汉') ? 160 : text.length * 8
  }))
  vi.stubGlobal('document', {
    fonts: { status: 'loaded' },
    createElement: () => ({ getContext: () => ({ measureText }) })
  })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => 'monospace' }))
  const docs = [{ a: 'iii' }, { a: 'WWW' }, { a: 'ééé' }, { a: '汉汉汉' }]
  const columns = deriveTableColumnGroups(docs, 'inline').flatMap((group) => group.columns)
  const widths = measureTableColumnWidths(columns, docs, 14)
  expect(measureText).toHaveBeenCalledTimes(4)
  expect(widths.get(columns[0].id)).toBe(181)
})
