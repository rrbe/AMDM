import { once } from 'node:events'

export async function stopWebServer(server) {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return
  const stopped = once(server, 'exit', { signal: AbortSignal.timeout(10_000) })
  const forceStop = setTimeout(() => server.kill('SIGKILL'), 5000)
  try {
    server.kill('SIGTERM')
    await stopped
  } finally {
    clearTimeout(forceStop)
  }
}
