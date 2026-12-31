import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import storage from '../../../prototypes/nsh-webview/storage.cjs'

let dir: string
const old = (name: string) => join(dir, 'amdm', name)
const current = (name: string) => join(dir, 'AMDM Preview', name)
const run = () =>
  execFileSync(process.execPath, ['legacy-profile.cjs'], { cwd: dir, timeout: 5000 })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'amdm-profile-'))
  mkdirSync(old(''))
  mkdirSync(join(dir, 'node_modules/electron'), { recursive: true })
  cpSync('scripts/release/legacy-profile.cjs', join(dir, 'legacy-profile.cjs'))
  cpSync('prototypes/nsh-webview/storage.cjs', join(dir, 'storage.cjs'))
  writeFileSync(
    join(dir, 'credential-key.cjs'),
    'module.exports = async () => Buffer.alloc(32, 42)'
  )
  writeFileSync(
    join(dir, 'node_modules/electron/index.js'),
    `
    exports.app={whenReady:()=>Promise.resolve(),getPath:()=>require('node:path').resolve('amdm'),exit:process.exit}
    exports.dialog={showErrorBox:()=>{}}
    exports.safeStorage={decryptString(value) {
      if (value.toString() !== 'fixture') throw Error('Unavailable key')
      return 'example-password'
    }}`
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('converts all connection secrets and keeps the Electron profile intact', () => {
  const fields = ['encPassword', 'encSshPassword', 'encSshPassphrase', 'encJumpSshPassphrase']
  const original = JSON.stringify({
    version: 1,
    connections: [
      Object.fromEntries(fields.map((name) => [name, Buffer.from('fixture').toString('base64')]))
    ]
  })
  writeFileSync(old('connections.json'), original)
  for (const file of [
    'queries.json',
    'window-state.json',
    'settings.json',
    'schemas.json',
    'search-visits.json'
  ])
    writeFileSync(old(file), JSON.stringify({ id: file }))
  run()
  const converted = readFileSync(current('connections.json'), 'utf8')
  expect(converted).not.toContain('example-password')
  expect(readFileSync(old('connections.json'), 'utf8')).toBe(original)
  for (const field of fields)
    expect(
      storage.decrypt(
        Buffer.alloc(32, 42),
        Buffer.from(JSON.parse(converted).connections[0][field], 'base64')
      )
    ).toBe('example-password')
  for (const file of [
    'queries.json',
    'window-state.json',
    'settings.json',
    'schemas.json',
    'search-visits.json'
  ])
    expect(JSON.parse(readFileSync(current(file), 'utf8'))).toEqual({ id: file })
  writeFileSync(current('queries.json'), '{"edited":true}')
  run()
  expect(readFileSync(current('queries.json'), 'utf8')).toBe('{"edited":true}')
})

it('does not publish a partial profile when safeStorage cannot read a secret', () => {
  const original = JSON.stringify({ connections: [{ encPassword: 'dW5hdmFpbGFibGU=' }] })
  writeFileSync(old('connections.json'), original)
  expect(run).toThrow()
  expect(readFileSync(old('connections.json'), 'utf8')).toBe(original)
  expect(existsSync(current(''))).toBe(false)
})
