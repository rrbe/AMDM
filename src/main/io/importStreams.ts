import { createReadStream, createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { parse } from '@fast-csv/parse'
import dayjs from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat'
import ExcelJS from 'exceljs'
import type { Document } from 'mongodb'
import { bsonRecords, decodeBsonDoc, encodeBsonDoc, isGzip } from './bsonFileCore'
import { detectImportFileFormat, importNumber, jsonDocuments } from './importCore'

dayjs.extend(customParseFormat)

// Keep ExcelJS's CSV conversions while consuming records with backpressure.
const dates = ['YYYY-MM-DD[T]HH:mm:ssZ', 'YYYY-MM-DD[T]HH:mm:ss', 'MM-DD-YYYY', 'YYYY-MM-DD']

function csvValue(text: string): unknown {
  if (text === '') return undefined
  const number = Number(text)
  if (!Number.isNaN(number) && number !== Infinity) return importNumber(text.trim(), number)
  if (text === 'true' || text === 'false') return text === 'true'
  for (const format of dates) {
    const date = dayjs(text, format, true)
    if (date.isValid()) return date.toDate()
  }
  return text
}

function columnNames(row: unknown[]): string[] {
  const seen = new Set<string>()
  return row.map((value) => {
    const key = String(value ?? '').trim()
    if (key && seen.has(key))
      throw new Error(`Duplicate column name "${key}". Use unique column names.`)
    seen.add(key)
    return key
  })
}

async function* spreadsheetDocuments(rows: AsyncIterable<unknown[]>): AsyncGenerator<Document> {
  let headers: string[] | undefined
  for await (const row of rows) {
    if (!headers) {
      headers = columnNames(row)
      continue
    }
    const doc: Document = Object.create(null)
    row.forEach((cell, index) => {
      const key = headers![index]
      if (key && cell != null) doc[key] = cell
    })
    if (Object.keys(doc).length) yield doc
  }
}

interface DeferredWorksheet extends ExcelJS.stream.xlsx.WorksheetReader {
  id: number | string
  readMergeRanges(signal: AbortSignal): Promise<ExcelJS.Location[]>
}

// The XML parser has already resolved entities. Excel's own escapes need one pass.
function excelText(value: string): string {
  return value.replace(/_x([0-9a-f]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
}

function excelCell(row: ExcelJS.Row, column: number, value: unknown): unknown {
  if (typeof value === 'string') return value ? excelText(value) : undefined
  if (value && typeof value === 'object') {
    if ('error' in value) return value.error
    if ('formula' in value || 'sharedFormula' in value) {
      // ExcelJS omits falsy results from row.values, but cell.result retains them.
      const cell = row.getCell(column)
      value = cell.result
      if (value == null)
        throw new Error(
          `Cell ${cell.address} has no cached formula result. Recalculate and save the workbook before importing.`
        )
      if (typeof value === 'string') return excelText(value)
    }
  }
  if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    const cell = row.getCell(column) as ExcelJS.Cell & { numericText: string }
    return importNumber(cell.numericText, value)
  }
  return value
}

async function* spreadsheetRows(
  file: string,
  output: string,
  signal: AbortSignal
): AsyncGenerator<unknown[]> {
  // Emitting shared strings makes ExcelJS defer worksheets until styles and
  // workbook metadata are available, even when ZIP entries arrive out of order.
  const strings = await open(output + '.strings', 'w+', 0o600)
  const offsets = [0]
  const input = createReadStream(file)
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {
    styles: 'cache',
    sharedStrings: 'emit'
  })
  const events = reader.parse() as AsyncGenerator<
    | { index: number; text: string | ExcelJS.CellRichTextValue | null }
    | { eventType: 'worksheet'; value: DeferredWorksheet }
  >
  try {
    for await (const event of events) {
      signal.throwIfAborted()
      if ('index' in event) {
        const text =
          typeof event.text === 'string'
            ? event.text
            : (event.text?.richText.map((run) => run.text).join('') ?? '')
        const data = Buffer.from(JSON.stringify(excelText(text)))
        await strings.writeFile(data)
        offsets.push(offsets[offsets.length - 1] + data.length)
        continue
      }
      if (event.eventType !== 'worksheet') continue
      const sheet = event.value
      const first = Number(sheet.id) === Number(reader.model.sheets[0].id)
      const ranges = first
        ? (await sheet.readMergeRanges(signal)).sort((a, b) => b.top - a.top)
        : []
      const active = new Map<ExcelJS.Location, unknown>()
      let previous = 0

      // Only retain a merged cell's value until its last covered row.
      function fillRow(number: number, values: unknown[]): unknown[] {
        signal.throwIfAborted()
        previous = number
        while (ranges.length && ranges[ranges.length - 1].top <= number) {
          const range = ranges.pop()!
          if (range.bottom > 1_048_576) throw new Error('Merge range exceeds the Excel row limit.')
          if (range.top === number && values[range.left] != null)
            active.set(range, values[range.left])
        }
        for (const [range, value] of active) {
          for (let col = range.left; col <= range.right; col++) values[col] = value
          if (range.bottom === number) active.delete(range)
        }
        return values
      }

      for await (const row of sheet) {
        signal.throwIfAborted()
        if (!first) continue
        if (!previous && row.number !== 1) yield []
        // Spreadsheet writers may omit rows containing only merged cells.
        while (active.size && previous + 1 < row.number) yield fillRow(previous + 1, [])
        const values = row.values as unknown[]
        for (const [column, value] of values.entries()) {
          if (!value || typeof value !== 'object' || !('sharedString' in value)) {
            values[column] = excelCell(row, column, value)
            continue
          }
          const index = Number(value.sharedString)
          const length = offsets[index + 1] - offsets[index]
          if (!length) throw new Error('Invalid XLSX shared string reference.')
          const { buffer } = await strings.read(Buffer.alloc(length), 0, length, offsets[index])
          values[column] = JSON.parse(buffer.toString('utf8')) || undefined
        }
        yield fillRow(row.number, values)
      }
      while (active.size) yield fillRow(previous + 1, [])
    }
  } finally {
    input.destroy()
    await strings.close()
  }
}

async function* csvRows(
  file: string,
  delimiter: string,
  signal: AbortSignal
): AsyncGenerator<unknown[]> {
  const input = createReadStream(file, { signal })
  const parser = input.compose(parse({ delimiter }))
  let header = true
  for await (const row of parser) {
    const cells = row as string[]
    yield header ? cells : cells.map(csvValue)
    header = false
  }
}

async function* validateBson(input: AsyncIterable<Buffer>) {
  for await (const record of bsonRecords(input)) {
    decodeBsonDoc(record)
    yield record
  }
}

async function stageBson(file: string, output: string, signal: AbortSignal): Promise<void> {
  const handle = await open(file, 'r')
  try {
    const header = Buffer.alloc(2)
    await handle.read(header, 0, 2, 0)
    const input = handle.createReadStream()
    const destination = createWriteStream(output, { mode: 0o600 })
    if (isGzip(header)) await pipeline(input, createGunzip(), validateBson, destination, { signal })
    else await pipeline(input, validateBson, destination, { signal })
  } finally {
    await handle.close()
  }
}

/** Stage an immutable, validated snapshot before the first database write.
 * This also avoids parsing a changed input file on a second pass. */
export async function stageImport(
  file: string,
  output: string,
  signal: AbortSignal
): Promise<void> {
  const format = detectImportFileFormat(file)
  if (format === 'bson') return stageBson(file, output, signal)
  const documents =
    format === 'json'
      ? jsonDocuments(createReadStream(file, { encoding: 'utf8', signal }))
      : spreadsheetDocuments(
          format === 'xlsx'
            ? spreadsheetRows(file, output, signal)
            : csvRows(file, format === 'tsv' ? '\t' : ',', signal)
        )
  async function* records() {
    for await (const doc of documents) {
      signal.throwIfAborted()
      yield encodeBsonDoc(doc)
    }
  }
  await pipeline(records(), createWriteStream(output, { mode: 0o600 }), { signal })
}
