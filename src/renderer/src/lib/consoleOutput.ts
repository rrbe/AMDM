/**
 * Pure helpers for the Console result view: flatten captured shell output
 * (print/printjson/console.* lines, EJSON-canonical payloads) into display
 * lines the virtualized view can render — and back into plain text for ⌘C.
 * printjson payloads reuse the JSON view's shell-style line formatter, so
 * `ObjectId("..")` / `ISODate("..")` render identically in both views.
 */
import type { CollectionSort, ShellOutputLine } from '@shared/types'
import { toJsonLines, type JsonLine, type JsonToken } from './format'

export interface ConsoleLine {
  heading?: boolean
  /** Indentation depth (2-space units; always 0 for text lines). */
  depth: number
  /** Plain text of the line (indent-free). */
  text: string
  /** Syntax tokens when the line comes from a printjson payload. */
  tokens?: JsonToken[]
  fold?: JsonLine['fold']
  /** Console channel — 'warn'/'error' tint the line. */
  level: 'log' | 'warn' | 'error'
}

/** Flatten output entries into individual display lines, in call order. */
export function toConsoleLines(
  output: ShellOutputLine[],
  timeZone?: string,
  sort: CollectionSort = 'natural',
  idFirst = false
): ConsoleLine[] {
  const lines: ConsoleLine[] = []
  for (const [index, entry] of output.entries()) {
    const label = entry.source ? `#${index + 1}  ${entry.source}` : `#${index + 1}`
    lines.push({ depth: 0, text: label, heading: true, level: 'log' })
    const level = entry.level ?? 'log'
    if (entry.kind === 'json') {
      const offset = lines.length
      for (const jl of toJsonLines(entry.data, timeZone, sort, idFirst)) {
        lines.push({
          depth: jl.depth,
          text: jl.text,
          tokens: jl.tokens,
          fold: jl.fold && { ...jl.fold, end: offset + jl.fold.end },
          level
        })
      }
      if (entry.truncated) lines.push({ depth: 0, text: '…', level })
    } else {
      // A printed string may itself contain newlines — one display line each.
      for (const text of String(entry.text ?? '').split('\n')) {
        lines.push({ depth: 0, text, level })
      }
    }
  }
  return lines
}

/** The whole console as plain text (the ⌘C payload when nothing is selected). */
export function consoleText(output: ShellOutputLine[]): string {
  return toConsoleLines(output)
    .filter((line) => !line.heading)
    .map((l) => '  '.repeat(l.depth) + l.text)
    .join('\n')
}
