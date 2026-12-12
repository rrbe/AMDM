import { extname } from 'node:path'
import { EJSON } from 'bson'
import type { Document } from 'mongodb'

export type ImportFileFormat = 'json' | 'csv' | 'tsv' | 'xlsx' | 'bson'

function parseDocument(text: string): Document {
  const value = EJSON.parse(text, { relaxed: false })
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error('JSON import requires document objects.')
  }
  return value as Document
}

/** Frame complete objects across UTF-8 stream chunks. EJSON owns the syntax
 * and type checks inside each object. Only the current document is buffered. */
export async function* jsonDocuments(input: AsyncIterable<string>): AsyncGenerator<Document> {
  let state: 'start' | 'array' | 'item' | 'separator' | 'line' | 'done' = 'start'
  let array = false
  let depth = 0
  let quoted = false
  let escaped = false
  let text = ''
  for await (const chunk of input) {
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]
      if (!depth) {
        if (ch === '\n' && state === 'line') state = 'item'
        if (/\s/.test(ch)) continue
        if (state === 'start' && ch === '[') {
          array = true
          state = 'array'
        } else if ((state === 'array' || state === 'separator') && ch === ']') {
          state = 'done'
        } else if (state === 'separator' && ch === ',') {
          state = 'item'
        } else if ((state === 'start' || state === 'array' || state === 'item') && ch === '{') {
          start = i
          depth = 1
        } else throw new Error('JSON import requires document objects.')
      } else if (escaped) escaped = false
      else if (quoted && ch === '\\') escaped = true
      else if (ch === '"') quoted = !quoted
      else if (!quoted && ch === '{') depth++
      else if (!quoted && ch === '}' && --depth === 0) {
        const record = text + chunk.slice(start, i + 1)
        // Outside an array, a multi-line object must be the entire file.
        if (!array && record.includes('\n')) {
          if (state === 'item') throw new Error('NDJSON requires one document per line.')
          state = 'done'
        } else {
          state = array ? 'separator' : 'line'
        }
        yield parseDocument(record)
        text = ''
      }
    }
    if (depth) text += chunk.slice(start)
  }
  if (depth || (array && state !== 'done')) throw new Error('Incomplete JSON import file.')
}

/** Detect the importer from the selected file name; JSON encodings share a reader. */
export function detectImportFileFormat(filePath: string): ImportFileFormat {
  const lowerPath = filePath.toLowerCase()
  if (lowerPath.endsWith('.bson.gz') || lowerPath.endsWith('.bson')) return 'bson'
  const extension = extname(lowerPath)
  if (extension === '.json' || extension === '.jsonl' || extension === '.ndjson') return 'json'
  if (extension === '.csv') return 'csv'
  if (extension === '.tsv') return 'tsv'
  if (extension === '.xlsx') return 'xlsx'
  throw new Error(`Unsupported import file type: ${extension || '(none)'}`)
}
