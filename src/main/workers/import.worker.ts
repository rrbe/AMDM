import { parentPort, workerData } from 'node:worker_threads'
import { stageImport } from '../io/importStreams'

parentPort!.postMessage('ready')
const { file, output } = workerData
try {
  await stageImport(file, output, new AbortController().signal)
  parentPort!.postMessage({ ok: true })
} catch (error) {
  parentPort!.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error)
  })
}
