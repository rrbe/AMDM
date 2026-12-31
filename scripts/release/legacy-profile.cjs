// Only the migration process uses the previous release's safeStorage API.
// It opens AMDM's own profile and writes a new profile, never a plaintext export.
const { app, dialog, safeStorage } = require('electron')
const {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  mkdtempSync
} = require('node:fs')
const { join, dirname } = require('node:path')
const credentialKey = require('./credential-key.cjs')
const { encrypt, decrypt } = require('./storage.cjs')

async function migrate() {
  const previous = app.getPath('userData')
  const target = join(dirname(previous), 'AMDM Preview')
  const files = [
    'connections.json',
    'queries.json',
    'settings.json',
    'window-state.json',
    'schemas.json',
    'search-visits.json'
  ]
  if (files.some((name) => existsSync(join(target, name)))) return
  const stage = mkdtempSync(join(dirname(previous), 'amdm-import-'))
  try {
    let key
    for (const name of files) {
      const path = join(previous, name)
      if (!existsSync(path)) continue
      const original = readFileSync(path, 'utf8')
      const data = JSON.parse(original)
      if (name === 'connections.json') {
        for (const item of data.connections) {
          for (const field of [
            'encPassword',
            'encSshPassword',
            'encSshPassphrase',
            'encJumpSshPassphrase'
          ]) {
            const value = item[field]
            if (!value) continue
            const plain = value.startsWith('plain:')
              ? Buffer.from(value.slice(6), 'base64').toString('utf8')
              : safeStorage.decryptString(Buffer.from(value, 'base64'))
            key ??= await credentialKey(true)
            const encoded = encrypt(key, plain)
            if (decrypt(key, encoded) !== plain) throw new Error('Credential conversion failed')
            item[field] = encoded.toString('base64')
          }
        }
      }
      writeFileSync(join(stage, name), JSON.stringify(data), { mode: 0o600, flag: 'wx' })
      if (readFileSync(path, 'utf8') !== original) throw new Error('Profile changed')
    }
    if (existsSync(target)) require('node:fs').rmdirSync(target)
    renameSync(stage, target)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

app
  .whenReady()
  .then(migrate)
  .then(
    () => app.exit(0),
    () => {
      dialog.showErrorBox(
        'AMDM',
        'Could not import your AMDM profile. Unlock your credential store and try again.\n无法迁移 AMDM 数据，请解锁系统凭据存储后重试。'
      )
      app.exit(1)
    }
  )
