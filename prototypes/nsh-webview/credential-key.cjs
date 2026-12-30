// The native binding talks to Keychain, Credential Manager or Secret Service.
// Keep the binary key local to the backend and require storage that survives a reboot.
const { AsyncEntry } = require('./keyring.node')
const { randomBytes } = require('node:crypto')

module.exports = async function credentialKey(create) {
  const entry = new AsyncEntry('com.amdm.nsh-preview', 'connections', {
    linux: { store: 'secret-service' }
  })
  const signal = AbortSignal.timeout(30000)
  const current = await entry.getSecret(signal)
  if (current !== null) return Buffer.from(current)
  if (!create) throw new Error('Connection encryption key is unavailable')
  const key = randomBytes(32)
  await entry.setSecret(key, signal)
  return key
}

module.exports.macStoragePassword = async function () {
  const entry = new AsyncEntry('amdm Safe Storage', 'amdm Key')
  const password = await entry.getPassword(AbortSignal.timeout(60000))
  if (!password) throw new Error('AMDM Safe Storage is unavailable in Keychain')
  return password
}
