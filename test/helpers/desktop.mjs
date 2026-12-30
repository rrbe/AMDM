import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, writeFile, mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { packagedRuntime } from '../../prototypes/nsh-webview/host.mjs'
import { isolatedEnv, nodeName, profilePath } from '../../prototypes/nsh-webview/platform.mjs'
import { launchBrowser, DebuggerClient, waitForTarget } from './browser.mjs'

export async function createProfile() {
  const home = await mkdtemp(join(tmpdir(), 'amdm-e2e-'))
  const profile = profilePath(home, isolatedEnv(home))
  await mkdir(profile, { recursive: true })
  return { home, profile }
}

// Exercise the packaged desktop bridge with CDP input. Native WebView checks run in test:nsh.
export async function launchDesktop(home, native) {
  const runtime = join(home, 'runtime')
  await cp(packagedRuntime, runtime, { recursive: true })
  await writeFile(
    join(runtime, 'credential-key.cjs'),
    'module.exports = async () => Buffer.alloc(32, 1);'
  )
  return launchRuntime(home, runtime, { native })
}

export async function launchRuntime(home, runtime, { native, cache }) {
  const env = isolatedEnv(home)
  if (cache) env.NODE_COMPILE_CACHE = cache
  const server = spawn(join(runtime, nodeName), [join(runtime, 'server.js')], {
    cwd: home,
    env: { ...process.env, ...env }
  })
  const exit = once(server, 'exit')
  const lines = createInterface({ input: server.stdout })
  let logs = '',
    browser,
    renderer
  server.stderr.on('data', (data) => (logs += data))
  async function stop() {
    server.stdin.end()
    try {
      await browser?.stop()
    } finally {
      const timeout = setTimeout(() => server.kill('SIGKILL'), 5000)
      try {
        await exit
      } finally {
        clearTimeout(timeout)
      }
    }
  }
  try {
    const [first] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) })
    const { origin, token } = JSON.parse(first)
    browser = await launchBrowser(join(home, 'chrome'))
    renderer = await DebuggerClient.connect(
      (await waitForTarget(browser.rendererPort, (t) => t.type === 'page')).webSocketDebuggerUrl
    )
    lines.on('line', async (line) => {
      const { id, method, options } = JSON.parse(line)
      if (method === 'language') return
      try {
        const result =
          method === 'settings'
            ? await renderer.call('Target.createTarget', { url: origin + '/#settings' })
            : await native(method, options)
        server.stdin.write(JSON.stringify({ id, result }) + '\n')
      } catch (e) {
        server.stdin.write(JSON.stringify({ id, error: e.message }) + '\n')
      }
    })
    const page = await fetch(origin, {
      headers: { authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(5000)
    })
    await page.body.cancel()
    const cookie = page.headers.get('set-cookie').split(';')[0]
    await renderer.call('Network.setCookie', {
      url: origin,
      name: 'amdm',
      value: cookie.slice('amdm='.length),
      httpOnly: true,
      sameSite: 'Strict'
    })
    await renderer.call('Page.navigate', { url: origin })
    return {
      renderer,
      rendererPort: browser.rendererPort,
      get logs() {
        return logs + browser.logs
      },
      stop
    }
  } catch (e) {
    renderer?.close()
    await stop()
    throw e
  }
}
