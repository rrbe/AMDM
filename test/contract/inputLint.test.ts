import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('enforces disabled native text assistance with the project Oxlint configuration', () => {
  const cases = [
    ['<Input />', null],
    ['<input autoCorrect="off" />', null],
    ['<textarea spellCheck={false} autoCorrect={"off"} />', null],
    ['<input type="checkbox" />', null],
    ['<input type="radio" />', null],
    ['<input type="color" />', null],
    ['<input type="number" />', null],
    ['<Input spellCheck="false" />', null],
    ['<Input spellCheck="true" />', 'no-spellcheck'],
    ['<input type="text" autoCorrect={mode} />', 'no-autocorrect'],
    ['<Input spellCheck />', 'no-spellcheck'],
    ['<div spellCheck={true} />', 'no-spellcheck'],
    ['<Input spellCheck={enabled} />', 'no-spellcheck'],
    ['<Input autoCorrect="on" />', 'no-autocorrect'],
    ['<BaseInput {...props} />', 'no-autocorrect'],
    ['<input />', 'no-autocorrect'],
    ['<input type="search" />', 'no-autocorrect'],
    ['<textarea />', 'no-autocorrect'],
    ['new BrowserWindow({ webPreferences: { spellcheck: false } })', null],
    ['new BrowserWindow({ webPreferences: { spellcheck: true } })', 'no-spellcheck'],
    ['new BrowserWindow({})', 'no-spellcheck']
  ] as const
  const dir = mkdtempSync(join(tmpdir(), 'amdm-input-lint-'))
  try {
    const file = join(dir, 'inputs.tsx')
    writeFileSync(file, cases.map(([code], i) => `export const example${i} = ${code};`).join('\n'))
    const result = spawnSync(
      process.execPath,
      ['node_modules/oxlint/bin/oxlint', '-c', '.oxlintrc.json', '-f', 'json', file],
      { encoding: 'utf8' }
    )
    expect(result.status, result.stderr).toBe(1)
    const {
      diagnostics
    }: {
      diagnostics: { code: string; labels: { span: { line: number } }[] }[]
    } = JSON.parse(result.stdout)
    const actual = diagnostics.map(({ code, labels }) => [labels[0].span.line, code])
    const expected = cases.flatMap(([, rule], i) => (rule ? [[i + 1, `amdm(${rule})`]] : []))
    expect(actual.sort()).toEqual(expected.sort())
  } finally {
    rmSync(dir, { recursive: true })
  }
})
