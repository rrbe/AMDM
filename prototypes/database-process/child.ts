import type { ConnectionConfig, ShellPageRequest, ShellRequest } from '../../src/shared/types'
import { SessionManager } from '../../src/main/mongo/sessionManager'
import {
  abortShell,
  executeShell,
  readShellPage,
  readShellTotal,
  releaseShellResult
} from '../../src/main/mongo/shellEngine'
import { serializerPool } from '../../src/main/workers/serializerPool'

// One test workspace per child. The host never holds its driver, cursor or SSH objects.
const owner = process.pid
let config: ConnectionConfig
const sessions = new SessionManager({
  getDecrypted: (id) => (config?.id === id ? { config } : null)
})

const commands = {
  connect(connection: ConnectionConfig) {
    config = connection
    return sessions.connect(config.id)
  },
  execute: (request: ShellRequest) => executeShell(request, owner, sessions),
  page: (request: ShellPageRequest) => readShellPage(request, owner),
  total: (id: string) => readShellTotal(id, owner),
  release: (id: string) => releaseShellResult(id, owner),
  abort: (id: string) => abortShell(id),
  disconnect: (id: string) => sessions.disconnect(id),
  async shutdown() {
    await sessions.shutdown()
    serializerPool.dispose()
  }
}

export type Commands = typeof commands
type Request = {
  [K in keyof Commands]: { id: number; method: K; args: Parameters<Commands[K]> }
}[keyof Commands]

// Dispatch concurrently so an abort can overtake an asynchronous database operation.
process.on('message', async ({ id, method, args }: Request) => {
  try {
    const run = commands[method] as (...input: typeof args) => unknown
    const value = await run(...args)
    if (process.connected) process.send!({ id, value })
  } catch (error) {
    if (process.connected)
      process.send!({ id, error: error instanceof Error ? error.message : String(error) })
  }
})
process.once('disconnect', () => {
  void commands.shutdown()
})
