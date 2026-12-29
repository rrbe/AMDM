/**
 * Pure console-output helpers (lib/consoleOutput): flattening captured shell
 * output into display lines, and the plain-text dump for ⌘C.
 */
import { describe, it, expect } from 'vitest'
import { consoleText, toConsoleLines } from '../../../src/renderer/src/lib/consoleOutput'
import { visibleJsonLineIndexes } from '../../../src/renderer/src/lib/format'
import type { ShellOutputLine } from '../../../src/shared/types'

describe('toConsoleLines', () => {
  it('keeps text lines as-is with their level', () => {
    const out: ShellOutputLine[] = [
      { kind: 'text', text: 'hello' },
      { kind: 'text', text: 'boom', level: 'error' }
    ]
    const lines = toConsoleLines(out)
    expect(lines).toHaveLength(4)
    expect(lines[1]).toMatchObject({ depth: 0, text: 'hello', level: 'log' })
    expect(lines[3]).toMatchObject({ text: 'boom', level: 'error' })
    expect(lines[1].tokens).toBeUndefined()
  })

  it('splits embedded newlines into separate display lines', () => {
    const lines = toConsoleLines([{ kind: 'text', text: 'a\nb\nc', source: 'print(message)' }])
    expect(lines.map((l) => l.text)).toEqual(['#1  print(message)', 'a', 'b', 'c'])
  })

  it('expands printjson payloads into indented, tokenized JSON lines', () => {
    const lines = toConsoleLines([
      { kind: 'json', data: { _id: { $oid: '65f1a2b3c4d5e6f7a8b9c0d1' }, n: 1 } }
    ])
    // { ... } over multiple lines, shell-style ObjectId rendering.
    expect(lines.length).toBeGreaterThan(2)
    expect(lines[1].text).toBe('{')
    expect(lines.some((l) => l.text.includes('ObjectId("65f1a2b3c4d5e6f7a8b9c0d1")'))).toBe(true)
    expect(lines.every((l) => l.level === 'log')).toBe(true)
    expect(lines[2].depth).toBe(1)
    expect(lines[2].tokens?.length).toBeGreaterThan(0)
  })

  it('formats printjson BSON Dates in the selected display zone', () => {
    const output: ShellOutputLine[] = [
      { kind: 'json', data: { at: { $date: '2026-10-15T09:50:05.154Z' } } }
    ]
    expect(toConsoleLines(output, 'Asia/Shanghai').map((line) => line.text)).toContain(
      '"at": ISODate("2026-10-15T17:50:05.154+08:00")'
    )
    expect(consoleText(output)).toContain('ISODate("2026-10-15T09:50:05.154Z")')
  })

  it('preserves call order across mixed entries', () => {
    const lines = toConsoleLines([
      { kind: 'text', text: 'before' },
      { kind: 'json', data: 42 },
      { kind: 'text', text: 'after' }
    ])
    expect(lines.map((l) => l.text)).toEqual(['#1', 'before', '#2', '42', '#3', 'after'])
  })

  it('folds each printjson payload without hiding adjacent text or payloads', () => {
    const output: ShellOutputLine[] = [
      { kind: 'text', text: 'before' },
      { kind: 'json', data: { a: [1, 2] } },
      { kind: 'text', text: 'between' },
      { kind: 'json', data: { b: 3 } }
    ]
    const lines = toConsoleLines(output)
    expect(lines[3].fold?.end).toBe(8)
    expect(lines[12].fold?.end).toBe(14)
    expect(visibleJsonLineIndexes(lines, new Set([3, 12]))).toEqual([0, 1, 2, 3, 9, 10, 11, 12])
    expect(consoleText(output)).toContain('  "a": [')
  })
})

describe('consoleText', () => {
  it('joins lines with indentation for the ⌘C payload', () => {
    const text = consoleText([
      { kind: 'text', text: 'count: 3' },
      { kind: 'json', data: { a: 1 } }
    ])
    expect(text).toBe('count: 3\n{\n  "a": 1\n}')
  })
})
