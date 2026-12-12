import { describe, expect, it } from 'vitest'
import { Int32, Long, ObjectId } from 'bson'
import { detectImportFileFormat, jsonDocuments } from '../../../src/main/io/importCore'

describe('import format detection', () => {
  it.each([
    ['data.json', 'json'],
    ['data.jsonl', 'json'],
    ['data.ndjson', 'json'],
    ['data.csv', 'csv'],
    ['data.tsv', 'tsv'],
    ['data.xlsx', 'xlsx'],
    ['data.bson', 'bson'],
    ['data.bson.gz', 'bson']
  ] as const)('detects %s', (filePath, format) => {
    expect(detectImportFileFormat(filePath)).toBe(format)
  })

  it('rejects unsupported extensions', () => {
    expect(() => detectImportFileFormat('data.txt')).toThrow('Unsupported import file type: .txt')
  })
})

describe('JSON import auto-detection', () => {
  async function parse(content: string) {
    async function* chunks() {
      for (const c of content) yield c
    }
    return Array.fromAsync(jsonDocuments(chunks()))
  }

  it('accepts a single pretty-printed Plain JSON document', async () => {
    expect(await parse('{\n  "name": "Ada",\n  "count": 2\n}')).toMatchObject([{ name: 'Ada' }])
  })

  it('accepts JSON Array and JSONL layouts', async () => {
    expect(await parse('[{"name":"Ada"},{"name":"Lin"}]')).toHaveLength(2)
    expect(await parse('{"name":"Ada"}\n{"name":"Lin"}\n')).toHaveLength(2)
    expect(await parse('\r\n{"msg":"a\\nb"}\r\n\r\n{"name":"Lin"}\r\n')).toHaveLength(2)
  })

  it('requires each record to occupy one line when there are multiple standalone documents', async () => {
    await expect(parse('{\n  "a": 1\n}\n{"b":2}')).rejects.toThrow()
    await expect(parse('{"a":1}\r\n{\r\n  "b":2\r\n}')).rejects.toThrow()
  })

  it('preserves Canonical EJSON types', async () => {
    const [document] = await parse(
      '{"_id":{"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"},"i":{"$numberInt":"7"},"l":{"$numberLong":"9007199254740993"}}'
    )
    expect(document._id).toBeInstanceOf(ObjectId)
    expect(document.i).toBeInstanceOf(Int32)
    expect(document.l).toBeInstanceOf(Long)
    expect(document.l.toString()).toBe('9007199254740993')
  })

  it('rejects non-document top-level values', async () => {
    await expect(parse('42')).rejects.toThrow('JSON import requires document objects.')
    await expect(parse('{"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"}')).rejects.toThrow(
      'JSON import requires document objects.'
    )
  })

  it('handles escaped quotes, nesting and multibyte strings across chunks', async () => {
    const docs = [{ s: '引号 " } \\', arr: [{ nested: true }] }, { empty: {} }]
    expect(await parse(JSON.stringify(docs, null, 2))).toEqual(docs)
    expect(await parse('[]')).toEqual([])
    expect(await parse('  ')).toEqual([])
  })

  it.each(['[{},]', '[{}', '{}{}', '{}\n{', '[{}{}]', '{}\n[]', '[{},42]', '{}]'])('rejects malformed input %s', async (text) => {
    await expect(parse(text)).rejects.toThrow()
  })
})
