import { nativeDialogs } from '../nativeDialogs'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { dialog, type BrowserWindow, type WebContents } from '#desktop'
import type { Collection, Document } from 'mongodb'
import type { DataOpResult, ImportRequest } from '../../shared/types'
import { sessionManager } from '../mongo/desktopSession'
import { bsonRecords, decodeBsonDoc } from './bsonFileCore'
import { detectImportFileFormat } from './importCore'

interface ImportTask {
  ownerId: number
  controller: AbortController
  running?: Promise<DataOpResult>
}

const tasks = new Map<string, ImportTask>()

/** Native pickers own no files. Wait only for imports that started staging. */
export async function shutdownImports(): Promise<void> {
  const pending: Promise<DataOpResult>[] = []
  for (const task of tasks.values()) {
    task.controller.abort()
    if (task.running) pending.push(task.running)
  }
  await Promise.allSettled(pending)
}

export function cancelImport(taskId: string, ownerId: number): boolean {
  const task = tasks.get(taskId)
  if (task?.ownerId !== ownerId) return false
  task.controller.abort()
  return true
}

async function prepare(file: string, output: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const directory = dirname(output)
  let started = false
  let worker: Worker | undefined
  const stop = (): void => {
    void worker?.terminate()
  }
  let response: { ok: boolean; error?: string }
  try {
    worker = new Worker(new URL('./import.worker.js', import.meta.url), {
      workerData: { file, output },
      // ExcelJS can spill worksheet XML to temporary files.
      env: { ...process.env, TMPDIR: directory, TEMP: directory, TMP: directory }
    })
    signal.addEventListener('abort', stop, { once: true })
    response = await new Promise((resolve, reject) => {
      worker!.on('message', (message) => {
        if (message === 'ready') started = true
        else resolve(message)
      })
      worker!.once('error', reject)
      worker!.once('exit', (code) => reject(new Error(`Import worker exited (${code})`)))
    })
  } catch (error) {
    signal.throwIfAborted()
    if (started) throw error
    console.warn('[import] Worker unavailable, using the streaming reader', error)
    const { stageImport } = await import('./importStreams')
    return await stageImport(file, output, signal)
  } finally {
    signal.removeEventListener('abort', stop)
    await worker?.terminate()
  }
  signal.throwIfAborted()
  if (!response.ok) throw new Error(response.error)
}

/** Allow an in-flight batch to report the number of acknowledged writes before stopping. */
async function insertSnapshot(file: string, collection: Collection, signal: AbortSignal) {
  let inserted = 0
  let failures = 0
  let bytes = 0
  let batch: Document[] = []
  const flush = async (): Promise<void> => {
    try {
      const result = await collection.insertMany(batch, { ordered: false, timeoutMS: 30_000 })
      inserted += result.insertedCount
    } catch (error) {
      const result = (error as { result?: { insertedCount?: number; nInserted?: number } }).result
      const count = result?.insertedCount ?? result?.nInserted
      if (count === undefined) throw error
      inserted += count
      failures += batch.length - count
    }
    batch = []
    bytes = 0
  }
  for await (const record of bsonRecords(createReadStream(file))) {
    if (signal.aborted) break
    if (batch.length && bytes + record.length > 16 * 1024 * 1024) await flush()
    if (signal.aborted) break
    batch.push(decodeBsonDoc(record))
    bytes += record.length
    if (batch.length === 1000) await flush()
  }
  if (batch.length && !signal.aborted) await flush()
  return { inserted, failures }
}

async function importFile(
  filePath: string,
  collection: Collection,
  signal: AbortSignal
): Promise<DataOpResult> {
  const format = detectImportFileFormat(filePath)
  const directory = await mkdtemp(join(tmpdir(), 'amdm-import-'))
  try {
    const snapshot = join(directory, 'documents.bson')
    await prepare(filePath, snapshot, signal)
    const { inserted, failures } = await insertSnapshot(snapshot, collection, signal)
    if (signal.aborted) return { ok: false, cancelled: true, count: inserted, filePath }
    const empty =
      format === 'bson' ? 'No documents found in the file.' : 'No rows found in the file.'
    return {
      ok: true,
      filePath,
      count: inserted,
      warning: failures
        ? `${failures} document(s) were skipped (e.g. duplicate _id).`
        : inserted
          ? undefined
          : empty
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function importData(
  req: ImportRequest,
  win: BrowserWindow | null,
  owner: WebContents
): Promise<DataOpResult> {
  if (!req.taskId || tasks.has(req.taskId))
    return { ok: false, error: 'Invalid or duplicate import task id.' }
  const controller = new AbortController()
  const { signal } = controller
  const stop = (): void => controller.abort()
  const task: ImportTask = { ownerId: owner.id, controller }
  tasks.set(req.taskId, task)
  owner.once('destroyed', stop)
  let filePath: string | undefined
  try {
    const client = sessionManager.getClient(req.connectionId)
    client.once('topologyClosed', stop)
    try {
      const options = {
        properties: ['openFile' as const],
        filters: [
          {
            name: nativeDialogs().dataFiles,
            extensions: ['json', 'jsonl', 'ndjson', 'csv', 'tsv', 'xlsx', 'bson', 'gz']
          }
        ]
      }
      const picked = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      if (picked.canceled || !picked.filePaths.length || signal.aborted)
        return { ok: false, cancelled: true }
      filePath = picked.filePaths[0]
      const collection = client.db(req.database).collection(req.collection)
      task.running = importFile(filePath, collection, signal)
      return await task.running
    } finally {
      client.removeListener('topologyClosed', stop)
    }
  } catch (error) {
    if (signal.aborted) return { ok: false, cancelled: true, filePath }
    return { ok: false, error: error instanceof Error ? error.message : String(error), filePath }
  } finally {
    owner.removeListener('destroyed', stop)
    tasks.delete(req.taskId)
  }
}
