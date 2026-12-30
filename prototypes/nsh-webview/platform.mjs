import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const target = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform]
export const nodeName = process.platform === 'win32' ? 'node.exe' : 'node'
export const profileName = 'AMDM Preview'

export function profilePath(home, env) {
  if (process.platform === 'darwin') {
    const support = join(home, 'Library/Application Support')
    const standard = join(support, 'amdm')
    const preview = join(support, profileName)
    const hasData = (dir) =>
      ['connections.json', 'queries.json', 'settings.json', 'schemas.json'].some((file) =>
        existsSync(join(dir, file))
      )
    return !hasData(standard) && hasData(preview) ? preview : standard
  }
  if (process.platform === 'win32') return join(env.APPDATA, profileName)
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), profileName)
}

// Test processes must never resolve the desktop user's profile on any platform.
export function isolatedEnv(home) {
  return {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: join(home, '.config')
  }
}
