import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { constants, Script } from 'node:vm'

// Load only the packaged vendor module here. V8 compiles the supplied source
// itself if it rejects the cache, e.g. on a CPU with different features.
async function loadVendor() {
  const [source, cachedData] = await Promise.all([
    readFile(new URL('mongosh-bundle.js', import.meta.url), 'utf8'),
    readFile(new URL('mongosh-cache.bin', import.meta.url))
  ])
  const script = new Script(source, {
    filename: 'mongosh-bundle.js',
    cachedData,
    importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER
  })
  if (script.cachedDataRejected) console.warn('V8 recompiled the packaged mongosh runtime')
  const vendor = {}
  script.runInThisContext()(vendor, createRequire(import.meta.url))
  return vendor.exports
}

export const {
  CompassServiceProvider,
  ShellEvaluator,
  ShellInstanceState,
  getShellApiType,
  toShellResult
} = await loadVendor()
