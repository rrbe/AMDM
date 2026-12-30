import { EventEmitter } from 'node:events'
import type { WebContents } from '#desktop'
import ExcelJS from 'exceljs'
import { Int32, Long, ObjectId } from 'bson'
import { encodeBsonDocs, gzipBson } from '../../../src/main/io/bsonFileCore'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({
  filePath: '',
  insertMany: vi.fn(async (documents: unknown[]) => ({ insertedCount: documents.length })),
  showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [io.filePath] }))
}))

vi.mock('#desktop', () => ({
  app: { getLocale: () => 'en' },
  dialog: { showOpenDialog: io.showOpenDialog }
}))

vi.mock('../../../src/main/mongo/desktopSession', () => ({
  sessionManager: {
    getClient: () => ({
      once: vi.fn(),
      removeListener: vi.fn(),
      db: () => ({
        collection: () => ({ insertMany: io.insertMany })
      })
    })
  }
}))

import { cancelImport, importData, shutdownImports } from '../../../src/main/io/importer'

describe('automatic data import', () => {
  let directory: string
  const owner = Object.assign(new EventEmitter(), { id: 123 }) as WebContents
  const request = {
    taskId: 'task',
    connectionId: 'connection',
    database: 'database',
    collection: 'people'
  }
  const run = () => importData(request, null, owner)

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'amdm-import-'))
    io.insertMany.mockClear()
    io.showOpenDialog.mockClear()
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('detects and imports TSV files without a format selection', async () => {
    io.filePath = join(directory, 'people.tsv')
    writeFileSync(io.filePath, 'name\tcity\nAda\tShenzhen\n', 'utf8')

    const result = await run()
    expect(result).toMatchObject({ ok: true, filePath: io.filePath, count: 1 })
    expect(io.insertMany).toHaveBeenCalledWith([{ name: 'Ada', city: 'Shenzhen' }], {
      ordered: false,
      timeoutMS: 30_000
    })
    expect(io.showOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [
          expect.objectContaining({
            extensions: expect.arrayContaining(['jsonl', 'ndjson', 'tsv', 'bson'])
          })
        ]
      })
    )
  })

  it('validates through the last record before inserting and honors CSV quoting', async () => {
    io.filePath = join(directory, 'people.jsonl')
    writeFileSync(io.filePath, '{"valid":true}\n'.repeat(1001) + '{"truncated":')
    expect(await run()).toMatchObject({ ok: false })
    expect(io.insertMany).not.toHaveBeenCalled()
    io.filePath = join(directory, 'people.csv')
    writeFileSync(io.filePath, 'name,active,day\r\n"First,\nLast",true,2026-12-12\r\n')
    expect(await run()).toMatchObject({ ok: true, count: 1 })
    expect(io.insertMany.mock.calls[0][0]).toEqual([
      { name: 'First,\nLast', active: true, day: expect.any(Date) }
    ])
  })

  it('rejects multiple pretty-printed NDJSON records before writing any documents', async () => {
    io.filePath = join(directory, 'pretty.ndjson')
    writeFileSync(io.filePath, '{\n  "n": 1\n}\n{\n  "n": 2\n}')
    expect(await run()).toMatchObject({ ok: false, error: expect.any(String) })
    expect(io.insertMany).not.toHaveBeenCalled()
  })

  it.each(['csv', 'tsv', 'json'])('keeps adjacent 64-bit ids distinct in %s', async (extension) => {
    io.filePath = join(directory, 'large.' + extension)
    const ids = ['9007199254740992', '9007199254740993', '-9223372036854775808']
    writeFileSync(
      io.filePath,
      extension === 'json'
        ? '[' + ids.map((id) => '{"_id":' + id + '}').join(',') + ']'
        : ['_id', ...ids].join('\n')
    )
    expect(await run()).toMatchObject({ ok: true, count: ids.length })
    expect(io.insertMany.mock.calls[0][0]).toEqual(ids.map((id) => ({ _id: Long.fromString(id) })))
  })

  it('reads the original numeric token when XLSX contains an exact 64-bit integer', async () => {
    io.filePath = join(directory, 'ids.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('ids')
    sheet.addRows([['_id'], [1], [2]])
    // Write numeric XML directly from the cell models to avoid JS number rounding in the test writer.
    sheet.getCell('A2').model.value = '9007199254740992'
    sheet.getCell('A3').model.value = '9007199254740993'
    await workbook.xlsx.writeFile(io.filePath)
    expect(await run()).toMatchObject({ ok: true, count: 2 })
    expect(io.insertMany.mock.calls[0][0]).toEqual([
      { _id: Long.fromString('9007199254740992') },
      { _id: Long.fromString('9007199254740993') }
    ])
  })

  it.each(['xlsx', 'csv', 'tsv'])(
    'rejects duplicate trimmed %s headers before inserting',
    async (extension) => {
      io.filePath = join(directory, 'duplicate.' + extension)
      const rows = [
        ['key', 'name', ' name  '],
        ['sample', 'Ada', 'Lin']
      ]
      if (extension === 'xlsx') {
        const workbook = new ExcelJS.Workbook()
        workbook.addWorksheet('people').addRows(rows)
        await workbook.xlsx.writeFile(io.filePath)
      } else {
        writeFileSync(
          io.filePath,
          rows.map((row) => row.join(extension === 'tsv' ? '\t' : ',')).join('\n')
        )
      }
      expect(await run()).toMatchObject({
        ok: false,
        error: expect.stringMatching(/duplicate.*name/i)
      })
      expect(io.insertMany).not.toHaveBeenCalled()
    }
  )

  it('keeps header names as text while inferring ordinary CSV cell values', async () => {
    io.filePath = join(directory, 'columns.csv')
    writeFileSync(io.filePath, '001,1,2026-12-12,flag\nfirst,second,000123,false')
    expect(await run()).toMatchObject({ ok: true, count: 1 })
    expect(io.insertMany.mock.calls[0][0]).toEqual([
      { '001': 'first', '1': 'second', '2026-12-12': new Int32(123), flag: false }
    ])
  })

  it('imports the first worksheet only and preserves dates and computed values', async () => {
    io.filePath = join(directory, 'book.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('people')
    const date = new Date('2026-12-10T00:00:00Z')
    sheet.addRow(['name', 'start', 'count'])
    sheet.addRow(['Ada', date, { formula: '2+2', result: 4 }])
    workbook.addWorksheet('other').addRows([['ignore'], ['another']])
    await workbook.xlsx.writeFile(io.filePath)
    const result = await run()
    expect(result, result.error).toMatchObject({ ok: true, count: 1 })
    expect(io.insertMany.mock.calls[0][0]).toMatchObject([
      { name: 'Ada', start: date, count: new Int32(4) }
    ])
  })

  it('keeps UTF-8 characters intact across XLSX stream chunks', async () => {
    io.filePath = join(directory, 'unicode.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('strings')
    const names = ['汉'.repeat(13_500), '👋🌍'.repeat(4000)]
    sheet.addRow(['name'])
    for (const name of names) sheet.addRow([name])
    await workbook.xlsx.writeFile(io.filePath)
    expect(await run()).toMatchObject({ ok: true, count: names.length })
    expect(io.insertMany.mock.calls[0][0]).toEqual(names.map((name) => ({ name })))
  })

  it.each([false, true])(
    'reads all text runs and decodes XLSX escapes once with shared strings=%s',
    async (useSharedStrings) => {
      io.filePath = join(directory, 'text.xlsx')
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        filename: io.filePath,
        useSharedStrings
      })
      const sheet = workbook.addWorksheet('strings')
      sheet.addRow([
        { text: '文档', hyperlink: 'https://example.org' },
        'literal',
        'control',
        'escaped'
      ])
      sheet.addRow([
        { richText: [{ text: '你好', font: { bold: true } }, { text: ' AMDM &amp;' }] },
        'A &amp; B &lt;',
        'one_x000D_two',
        '_x005F_x000D_'
      ])
      await workbook.commit()
      expect(await run()).toMatchObject({ ok: true, count: 1 })
      expect(io.insertMany.mock.calls[0][0]).toEqual([
        {
          文档: '你好 AMDM &amp;',
          literal: 'A &amp; B &lt;',
          control: 'one\rtwo',
          escaped: '_x000D_'
        }
      ])
    }
  )

  it.each([false, true])(
    'preserves cached Excel formula types with date1904=%s',
    async (date1904) => {
      io.filePath = join(directory, 'formula.xlsx')
      const workbook = new ExcelJS.Workbook()
      workbook.properties.date1904 = date1904
      const sheet = workbook.addWorksheet('results')
      const date = new Date('2026-12-01T04:05:06.789Z')
      sheet.addRow(['flag', 'date', 'error', 'text'])
      sheet.addRow([
        { formula: '1=1', result: true },
        { formula: 'NOW()', result: date },
        { formula: '1/0', result: { error: '#DIV/0!' } },
        { formula: '"a"&"b"', result: 'ab' }
      ])
      sheet.getCell('B2').numFmt = 'yyyy-mm-dd'
      await workbook.xlsx.writeFile(io.filePath)
      expect(await run()).toMatchObject({ ok: true, count: 1 })
      expect(io.insertMany.mock.calls[0][0]).toEqual([
        { flag: true, date, error: { error: '#DIV/0!' }, text: 'ab' }
      ])
    }
  )

  it('preserves false, zero and empty strings in cached formula results', async () => {
    io.filePath = join(directory, 'falsy.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('values')
    sheet.addRow(['flag', 'count', 'text', 'ordinaryFalse', 'ordinaryZero', 'cellError'])
    sheet.addRow([
      { formula: '1=2', result: false },
      { formula: '1-1', result: 0 },
      { formula: '""', result: '' },
      false,
      0,
      { error: '#N/A' }
    ])
    await workbook.xlsx.writeFile(io.filePath)
    expect(await run()).toMatchObject({ ok: true, count: 1 })
    expect(io.insertMany.mock.calls[0][0]).toEqual([
      {
        flag: false,
        count: new Int32(0),
        text: '',
        ordinaryFalse: false,
        ordinaryZero: new Int32(0),
        cellError: '#N/A'
      }
    ])
  })

  it('identifies a formula without a cached result before inserting rows', async () => {
    io.filePath = join(directory, 'uncalculated.xlsx')
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('values').addRows([['n'], [1], [{ formula: 'SUM(A2)' }]])
    await workbook.xlsx.writeFile(io.filePath)
    expect(await run()).toMatchObject({ ok: false, error: expect.stringMatching(/A3.*cached/i) })
    expect(io.insertMany).not.toHaveBeenCalled()
  })

  it('fills only the cells covered by the Excel merge ranges', async () => {
    io.filePath = join(directory, 'merged.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('groups')
    sheet.addRows([['group', 'name', 'alias'], ['team', 'Ada'], [null, 'Lin'], [], [null, 'Sam']])
    sheet.mergeCells('B2:C2')
    sheet.mergeCells('A2:A4')
    await workbook.xlsx.writeFile(io.filePath)
    expect(await run()).toMatchObject({ ok: true, count: 4 })
    expect(io.insertMany.mock.calls[0][0]).toEqual([
      { group: 'team', name: 'Ada', alias: 'Ada' },
      { group: 'team', name: 'Lin' },
      { group: 'team' },
      { name: 'Sam' }
    ])
  })

  it('rejects a truncated workbook before inserting any rows', async () => {
    io.filePath = join(directory, 'cut.xlsx')
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('people').addRows([['name'], ['Ada']])
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer())
    writeFileSync(io.filePath, bytes.subarray(0, -16))
    expect(await run()).toMatchObject({ ok: false, error: expect.any(String) })
    expect(io.insertMany).not.toHaveBeenCalled()
  })

  it('keeps BSON types and counts duplicate keys across batches', async () => {
    io.filePath = join(directory, 'stream.bson')
    const first = { _id: new ObjectId(), n: new Int32(5), large: 'x'.repeat(150000) }
    writeFileSync(
      io.filePath,
      gzipBson(encodeBsonDocs([first, ...Array.from({ length: 1001 }, () => ({ s: 'ok' }))]))
    )
    io.insertMany.mockRejectedValueOnce({ result: { insertedCount: 999 } })
    expect(await run()).toMatchObject({
      ok: true,
      count: 1001,
      warning: expect.stringContaining('1 document')
    })
    expect(io.insertMany.mock.calls.map(([docs]) => docs.length)).toEqual([1000, 2])
    expect(io.insertMany.mock.calls[0][0][0]).toEqual(first)
  })

  it('rejects damaged plain and compressed BSON without starting a batch', async () => {
    const valid = encodeBsonDocs([{ ok: true }])
    for (const data of [
      Buffer.concat([valid, valid.subarray(0, 3)]),
      gzipBson(valid).subarray(0, -4)
    ]) {
      io.filePath = join(directory, 'damaged.bson')
      writeFileSync(io.filePath, data)
      expect(await run()).toMatchObject({ ok: false, error: expect.any(String) })
      expect(io.insertMany).not.toHaveBeenCalled()
    }
  })

  it('waits for active file cleanup when the application quits', async () => {
    io.filePath = join(directory, 'people.json')
    writeFileSync(io.filePath, JSON.stringify(Array.from({ length: 1001 }, (_, n) => ({ n }))))
    let stopped = false
    let shutdown: Promise<void> | undefined
    io.insertMany.mockImplementationOnce(async (docs) => {
      shutdown = shutdownImports().then(() => {
        stopped = true
      })
      await new Promise((resolve) => setImmediate(resolve))
      expect(stopped).toBe(false)
      return { insertedCount: docs.length }
    })
    expect(await run()).toMatchObject({ cancelled: true, count: 1000 })
    await shutdown
    expect(stopped).toBe(true)
    expect(io.insertMany).toHaveBeenCalledOnce()
  })

  it('stops at a batch boundary for the owning window and reports committed writes', async () => {
    io.filePath = join(directory, 'people.json')
    writeFileSync(io.filePath, JSON.stringify(Array.from({ length: 2001 }, (_, n) => ({ n }))))
    io.insertMany.mockImplementationOnce(async (docs) => {
      expect(cancelImport(request.taskId, owner.id + 1)).toBe(false)
      expect(cancelImport(request.taskId, owner.id)).toBe(true)
      return { insertedCount: docs.length }
    })
    expect(await run()).toMatchObject({ ok: false, cancelled: true, count: 1000 })
    expect(io.insertMany).toHaveBeenCalledOnce()
    expect(cancelImport(request.taskId, owner.id)).toBe(false)
    expect(owner.listenerCount('destroyed')).toBe(0)
  })
})
