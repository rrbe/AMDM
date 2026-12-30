import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJson } from '../../src/main/store/writeJson'
import { loadKey, safeStorage } from './desktop.mjs'

const fields = ['encPassword', 'encSshPassword', 'encSshPassphrase', 'encJumpSshPassphrase']

export async function migrateMacCredentials(profile) {
  const file = join(profile, 'connections.json')
  if (!existsSync(file)) return
  const original = await readFile(file, 'utf8')
  const data = JSON.parse(original)
  const pending = []
  for (const connection of data.connections) {
    for (const field of fields) {
      const value = connection[field]
      if (!value || value.startsWith('plain:')) continue
      const bytes = Buffer.from(value, 'base64')
      if (bytes.subarray(0, 3).equals(Buffer.from('v10')) && (bytes.length - 3) % 16 === 0)
        pending.push({ connection, field, bytes })
    }
  }
  if (!pending.length) return

  // Electron's macOS safeStorage v10 format uses the app's Keychain password.
  const { default: provider } = await import('./credential-key.cjs')
  const password = await provider.macStoragePassword()
  const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')
  await loadKey(true)
  for (const { connection, field, bytes } of pending) {
    const cipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 32))
    const plaintext = Buffer.concat([cipher.update(bytes.subarray(3)), cipher.final()])
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plaintext)
    const encrypted = safeStorage.encryptString(text)
    if (safeStorage.decryptString(encrypted) !== text)
      throw new Error('Credential conversion failed')
    connection[field] = encrypted.toString('base64')
  }
  const backup = join(profile, 'connections.electron.json')
  if (!existsSync(backup)) await writeFile(backup, original, { mode: 0o600, flag: 'wx' })
  if ((await readFile(file, 'utf8')) !== original)
    throw new Error('Connections changed during upgrade')
  writeJson(file, data)
}
