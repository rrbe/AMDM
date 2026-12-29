import { fork } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import type { Commands } from './child'

/** Experimental Node host. Keep the production Electron and Web entrypoints unchanged. */
export async function launchDatabaseProcess() {
  const directory = await mkdtemp(resolve('out/db-process-'))
  const cleanup = () => rm(directory, { recursive: true, force: true })
  try {
    await build({
      entryPoints: {
        child: resolve('prototypes/database-process/child.ts'),
        'serializer.worker': resolve('src/main/workers/serializer.worker.ts')
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      outdir: directory
    })
  } catch (error) {
    await cleanup()
    throw error
  }

  const child = fork(join(directory, 'child.js'), [], {
    serialization: 'advanced',
    execArgv: [],
    env: { ...process.env, TMPDIR: directory, TEMP: directory, TMP: directory }
  })
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  let sequence = 0
  child.on('message', ({ id, value, error }: { id: number; value: unknown; error?: string }) => {
    const request = pending.get(id)
    pending.delete(id)
    if (error) request?.reject(new Error(error))
    else request?.resolve(value)
  })
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  child.on('error', fail)
  const closed = new Promise<void>((resolve) => {
    child.once('exit', () => {
      fail(new Error('Database process exited'))
      resolve()
    })
  }).then(cleanup)

  function call<K extends keyof Commands>(
    method: K,
    ...args: Parameters<Commands[K]>
  ): Promise<Awaited<ReturnType<Commands[K]>>> {
    if (!child.connected) return Promise.reject(new Error('Database process exited'))
    const id = ++sequence
    // Only the prototype owns this private child. Termination invalidates all
    // of its calls together, so never replay a potentially committed write.
    const deadline = setTimeout(() => child.kill('SIGKILL'), 15_000)
    return new Promise<Awaited<ReturnType<Commands[K]>>>((resolve, reject) => {
      pending.set(id, {
        resolve: (value) => resolve(value as Awaited<ReturnType<Commands[K]>>),
        reject
      })
      child.send({ id, method, args }, (error) => {
        if (error) {
          pending.delete(id)
          reject(error)
        }
      })
    }).finally(() => clearTimeout(deadline))
  }

  async function close(): Promise<void> {
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {
      if (child.connected) await call('shutdown')
    } finally {
      if (child.connected) child.disconnect()
      await closed
      clearTimeout(timer)
    }
  }

  return { call, close, closed, directory, kill: () => child.kill('SIGKILL') }
}
