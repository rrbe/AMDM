import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('checks input settings and desktop API boundaries with the project Oxlint configuration', () => {
  const cases = [
    ['localStorage.getItem("recent")', 'desktop(no-direct-storage)'],
    ['window["localStorage"].setItem("a", "b")', 'desktop(no-direct-storage)'],
    ['new BroadcastChannel("preview")', 'desktop(no-direct-channel)'],
    ['new globalThis.BroadcastChannel("preview")', 'desktop(no-direct-channel)'],
    ['navigator.clipboard?.readText()', 'desktop(no-direct-clipboard)'],
    ['window.navigator.clipboard.writeText("x")', 'desktop(no-direct-clipboard)'],
    ['(navigator) => navigator.clipboard.readText()', null],
    ['(storage) => storage.localStorage', null],
    ['<Input />', null],
    ['<input autoCorrect="off" />', null],
    ['<textarea spellCheck={false} autoCorrect={"off"} />', null],
    ['<input type="checkbox" />', null],
    ['<input type="radio" />', null],
    ['<input type="color" />', null],
    ['<input type="number" />', null],
    ['<Input spellCheck="false" />', null],
    ['<Input spellCheck="true" />', 'amdm(no-spellcheck)'],
    ['<input type="text" autoCorrect={mode} />', 'amdm(no-autocorrect)'],
    ['<Input spellCheck />', 'amdm(no-spellcheck)'],
    ['<div spellCheck={true} />', 'amdm(no-spellcheck)'],
    ['<Input spellCheck={enabled} />', 'amdm(no-spellcheck)'],
    ['<Input autoCorrect="on" />', 'amdm(no-autocorrect)'],
    ['<BaseInput {...props} />', 'amdm(no-autocorrect)'],
    ['<input />', 'amdm(no-autocorrect)'],
    ['<input type="search" />', 'amdm(no-autocorrect)'],
    ['<textarea />', 'amdm(no-autocorrect)'],
    ['new BrowserWindow({ webPreferences: { spellcheck: false } })', null],
    ['new BrowserWindow({ webPreferences: { spellcheck: true } })', 'amdm(no-spellcheck)'],
    ['new BrowserWindow({})', 'amdm(no-spellcheck)']
  ] as const
  const dir = mkdtempSync(join('src/renderer/src', 'amdm-input-lint-'))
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
    const expected = cases.flatMap(([, rule], i) => (rule ? [[i + 1, rule]] : []))
    expect(actual.sort()).toEqual(expected.sort())
  } finally {
    rmSync(dir, { recursive: true })
  }
})
