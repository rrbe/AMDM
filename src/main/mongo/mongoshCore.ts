import { existsSync } from 'node:fs'
import { enableCompileCache } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import type { ClientSession, MongoClient } from 'mongodb'
import { AbstractCursor, FindCursor } from 'mongodb'
import type {
  CompassServiceProvider,
  DevtoolsConnectOptions
} from '@mongosh/service-provider-node-driver'
import type { ShellInstanceState, ShellResult as MongoshResult } from '@mongosh/shell-api'
import type { ShellEvaluator } from '@mongosh/shell-evaluator'
import type { ShellResult } from '../../shared/types'
import { serializerPool } from '../workers/serializerPool'
import { classifyOperationFailure } from './errorCore'
import {
  detectCollection,
  makeDriverDbProxy,
  OutputCollector,
  prepareShellInput,
  withAbort
} from './shellSupport'
import type { ShellResultSession } from './shellResults'

const DEFAULT_LIMIT = 50
const EXEC_TIMEOUT_MS = 30_000

interface MongoshRuntime {
  CompassServiceProvider: typeof CompassServiceProvider
  ShellEvaluator: typeof ShellEvaluator
  ShellInstanceState: typeof ShellInstanceState
  getShellApiType(value: unknown): string | null
  toShellResult(value: unknown): Promise<MongoshResult>
}

let loadedRuntime: Promise<MongoshRuntime> | undefined
const providerCleanup = new WeakMap<CompassServiceProvider, () => void>()

function loadMongoshRuntime(): Promise<MongoshRuntime> {
  if (loadedRuntime) return loadedRuntime
  const packagedPath = join(import.meta.dirname, 'mongosh-runtime.mjs')
  const developmentPath = join(process.cwd(), 'out', 'main', 'mongosh-runtime.mjs')
  const runtimePath = existsSync(packagedPath) ? packagedPath : developmentPath
  // Persist V8's compiled form after the first load so later app launches do
  // not repeatedly parse the large generated runtime.
  enableCompileCache()
  loadedRuntime = import(pathToFileURL(runtimePath).href) as Promise<MongoshRuntime>
  return loadedRuntime
}

export async function createMongoshServiceProvider(
  client: MongoClient
): Promise<CompassServiceProvider> {
  const { CompassServiceProvider } = await loadMongoshRuntime()
  const event = 'topologyDescriptionChanged'
  const listenersBefore = new Set(client.listeners(event))
  const provider = new CompassServiceProvider(
    client,
    new EventEmitter(),
    client.options as unknown as DevtoolsConnectOptions
  )
  const addedListeners = client
    .listeners(event)
    .filter((listener) => !listenersBefore.has(listener))
  providerCleanup.set(provider, () => {
    for (const listener of addedListeners) client.removeListener(event, listener)
  })
  return provider
}

function releaseMongoshServiceProvider(provider: CompassServiceProvider): void {
  providerCleanup.get(provider)?.()
  providerCleanup.delete(provider)
}

function trackExecutionSessions(provider: CompassServiceProvider): () => Promise<void> {
  const sessions = new Set<ClientSession>()
  const startSession = provider.startSession.bind(provider)
  provider.startSession = ((options) => {
    const session = startSession(options)
    sessions.add(session)
    return session
  }) as CompassServiceProvider['startSession']
  return async () => {
    await Promise.allSettled([...sessions].map((session) => session.endSession()))
    sessions.clear()
  }
}

export interface MongoshEvaluationOptions {
  limit?: number
  skip?: number
  explain?: boolean
  timeoutMS?: number
  signal?: AbortSignal
  output?: OutputCollector
  resultSession?: ShellResultSession
}

export interface MongoshEvaluation {
  result: MongoshResult
  documentSource?: ShellResult['documentSource']
  completionSource?: string
  database: string
}

async function readDriverCursor(cursor: AbstractCursor, limit: number) {
  const documents: unknown[] = []
  try {
    while (documents.length < limit && (await cursor.hasNext())) documents.push(await cursor.next())
    return { documents, cursorHasMore: await cursor.hasNext() }
  } finally {
    await cursor.close()
  }
}

export async function evaluateMongosh(
  provider: CompassServiceProvider,
  database: string,
  code: string,
  options: MongoshEvaluationOptions = {}
): Promise<MongoshEvaluation> {
  const runtime = await loadMongoshRuntime()
  // AMDM renders results itself, so mongosh's deep-inspection wrappers only
  // add per-execution proxy/closure allocation without affecting output.
  const state = new runtime.ShellInstanceState(provider, undefined, {
    deepInspect: false
  })
  state.setPreFetchCollectionAndDatabaseNames(false)
  state.displayBatchSizeFromDBQuery = options.limit ?? DEFAULT_LIMIT
  state.currentDb = state.currentDb.getMongo().getDB(database)
  provider.baseCmdOptions = {
    ...provider.baseCmdOptions,
    ...(options.timeoutMS ? { maxTimeMS: options.timeoutMS } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  }

  const context = vm.createContext({})
  const contextObject = vm.runInContext('globalThis', context) as Record<string, unknown>
  if (options.output) {
    state.setEvaluationListener({
      onPrint(values, type) {
        options.output?.push(
          type,
          values.map((value) => value.printable)
        )
      }
    })
  }
  state.setCtx(contextObject)
  Object.defineProperty(contextObject, 'driverDb', {
    configurable: true,
    enumerable: true,
    get: () =>
      makeDriverDbProxy(
        provider.mongoClient.db(state.currentDb.getName()),
        options.signal,
        options.timeoutMS
      )
  })
  if (options.output) {
    const log =
      (method: 'log' | 'info' | 'warn' | 'error') =>
      (...values: unknown[]): void =>
        options.output?.push(
          'print',
          values,
          method === 'info' ? 'log' : method,
          `console.${method}`
        )
    contextObject.console = {
      log: log('log'),
      info: log('info'),
      warn: log('warn'),
      error: log('error')
    }
  }

  const limit = options.limit ?? DEFAULT_LIMIT
  const output = options.output
  const captureResult =
    output && !options.explain
      ? async (value: unknown, source: string, direct: boolean) => {
          const type = runtime.getShellApiType(value)
          const nativeCursor = value instanceof AbstractCursor
          const shellCursor =
            type === 'Cursor' || type === 'AggregationCursor' || type === 'RunCommandCursor'
          let printable: unknown
          let truncated = false
          if (nativeCursor || shellCursor) {
            if (!direct) {
              // A stored cursor can still be used by the rest of the script.
              printable = type ?? 'DriverCursor'
            } else {
              const preview = nativeCursor
                ? await readDriverCursor(value, limit)
                : await runtime
                    .toShellResult(value)
                    .then(
                      (result) => result.printable as Awaited<ReturnType<typeof readDriverCursor>>
                    )
                    .finally(() => (value as { close(): Promise<void> }).close())
              printable = preview.documents
              truncated = preview.cursorHasMore
            }
          } else {
            printable = (await runtime.toShellResult(value)).printable
          }
          if (Array.isArray(printable) && printable.length > limit) {
            printable = printable.slice(0, limit)
            truncated = true
          }
          try {
            output.pushResult(await serializerPool.serializeOne(printable), source, truncated)
          } catch (error) {
            output.push('print', [describeError(error).error], 'error', source)
          }
        }
      : undefined
  const input = prepareShellInput(code, database, output ? contextObject : undefined, captureResult)
  const evaluator = new runtime.ShellEvaluator(state, async (value) => {
    const type = runtime.getShellApiType(value)
    if (options.explain) {
      if (!value || typeof (value as { explain?: unknown }).explain !== 'function') {
        throw new Error('Explain is only supported for find()/aggregate() queries.')
      }
      value = await (value as { explain(verbosity: string): Promise<unknown> }).explain(
        'executionStats'
      )
    } else if (
      options.resultSession &&
      (Array.isArray(value) ||
        value instanceof AbstractCursor ||
        type === 'Cursor' ||
        type === 'AggregationCursor')
    ) {
      const native =
        value instanceof AbstractCursor ? value : (value as { _cursor?: unknown })._cursor
      await options.resultSession.capture(
        value,
        native instanceof FindCursor ? native : undefined,
        input.documentSource
      )
      const page = await options.resultSession.page(0, options.limit ?? DEFAULT_LIMIT)
      return {
        type: 'AMDMResultPage',
        rawValue: undefined,
        printable: page,
        ...(native instanceof AbstractCursor && native.namespace.collection
          ? {
              source: {
                namespace: { db: native.namespace.db, collection: native.namespace.collection }
              }
            }
          : {})
      }
    } else if (value instanceof AbstractCursor) {
      if (options.skip && value instanceof FindCursor) value.skip(options.skip)
      return {
        type: value instanceof FindCursor ? 'Cursor' : 'DriverCursor',
        rawValue: value,
        printable: await readDriverCursor(value, limit),
        ...(value.namespace.collection
          ? {
              source: {
                namespace: { db: value.namespace.db, collection: value.namespace.collection }
              }
            }
          : {})
      }
    } else if (
      options.skip &&
      type === 'Cursor' &&
      typeof (value as { skip?: unknown })?.skip === 'function'
    ) {
      const cursor = value as { skip(value: number): unknown }
      cursor.skip(options.skip)
    }
    return runtime.toShellResult(value)
  })
  const evaluate = async (input: string, _context: object, filename: string): Promise<unknown> => {
    const script = new vm.Script(input, { filename: filename || 'shell.js' })
    return script.runInContext(context, { timeout: EXEC_TIMEOUT_MS })
  }
  const onAbort = (): void => {
    void state.interrupted.set()
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (options.signal?.aborted) await state.interrupted.set()
    const result = await evaluator.customEval(evaluate, input.code, contextObject, 'shell.js')
    return {
      result,
      database: state.currentDb.getName(),
      documentSource: options.explain ? undefined : input.documentSource,
      completionSource: input.completionSource
    }
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
  }
}

const WRITE_RESULT_TYPES = new Set([
  'BulkWriteResult',
  'ClientBulkWriteResult',
  'DeleteResult',
  'InsertManyResult',
  'InsertOneResult',
  'UpdateResult'
])

function describeError(error: unknown): { error: string; errorName: string } {
  if (error && (typeof error === 'object' || typeof error === 'function')) {
    const value = error as { message?: unknown; name?: unknown }
    return {
      error: typeof value.message === 'string' ? value.message : String(error),
      errorName: typeof value.name === 'string' ? value.name : 'Error'
    }
  }
  return { error: String(error), errorName: 'Error' }
}

async function outputFields(
  output: OutputCollector
): Promise<Pick<ShellResult, 'output' | 'outputTruncated' | 'preferConsole'>> {
  if (output.size === 0) return {}
  return {
    output: await output.toLines(),
    ...(output.truncated && { outputTruncated: true }),
    ...(output.hasStatementResults && { preferConsole: true })
  }
}

async function adaptMongoshResult(
  evaluation: MongoshEvaluation,
  code: string,
  options: MongoshEvaluationOptions & { database: string },
  started: number
): Promise<ShellResult> {
  const { result } = evaluation
  const collection =
    evaluation.documentSource?.collection ??
    result.source?.namespace.collection ??
    detectCollection(code)
  const elapsedMs = Date.now() - started
  const common = { collection, documentSource: evaluation.documentSource, elapsedMs }

  if (result.type === 'AMDMResultPage') return { ...(result.printable as ShellResult), ...common }

  if (options.explain) {
    return {
      kind: 'explain',
      data: await serializerPool.serializeOne(result.printable),
      ...common
    }
  }

  const cursor = result.printable as { documents?: unknown[]; cursorHasMore?: boolean } | undefined
  if (result.type?.endsWith('Cursor') && Array.isArray(cursor?.documents)) {
    return {
      kind: 'documents',
      data: await serializerPool.serialize(cursor.documents),
      count: cursor.documents.length,
      truncated: cursor.cursorHasMore === true,
      pageable: result.type === 'Cursor',
      skip: options.skip ?? 0,
      ...common
    }
  }

  if (Array.isArray(result.printable)) {
    return {
      kind: 'documents',
      data: await serializerPool.serialize(result.printable),
      count: result.printable.length,
      truncated: false,
      ...common
    }
  }

  if (result.type && WRITE_RESULT_TYPES.has(result.type)) {
    return {
      kind: 'ack',
      data: await serializerPool.serializeOne(result.printable),
      ...common
    }
  }

  return {
    kind: 'value',
    data: await serializerPool.serializeOne(result.printable ?? null),
    ...(evaluation.database !== options.database ? { useDatabase: evaluation.database } : {}),
    ...common
  }
}

export interface RunMongoshOptions extends MongoshEvaluationOptions {
  database: string
}

export async function runMongoshOnClient(
  client: MongoClient,
  code: string,
  options: RunMongoshOptions
): Promise<ShellResult> {
  const started = Date.now()
  const output = new OutputCollector()
  let provider: CompassServiceProvider | undefined
  let releaseSessions: (() => Promise<void>) | undefined
  try {
    provider = await createMongoshServiceProvider(client)
    releaseSessions = trackExecutionSessions(provider)
    const evaluation = await evaluateMongosh(provider, options.database, code, {
      ...options,
      output
    })
    try {
      const finish = async (): Promise<ShellResult> => {
        const result = await adaptMongoshResult(evaluation, code, options, started)
        if (
          output.hasStatementResults &&
          evaluation.completionSource &&
          (result.kind === 'documents' || evaluation.result.rawValue !== undefined)
        ) {
          const limit = options.limit ?? DEFAULT_LIMIT
          const data = result.data
          const clipped = Array.isArray(data) && data.length > limit
          output.pushResult(
            clipped ? data.slice(0, limit) : data,
            evaluation.completionSource,
            result.truncated || clipped
          )
        }
        return { ...result, ...(await outputFields(output)) }
      }
      return await withAbort(finish(), options.signal)
    } finally {
      const rawValue = evaluation.result.rawValue as { close?: () => Promise<void> } | undefined
      if (typeof rawValue?.close === 'function') await rawValue.close().catch(() => {})
    }
  } catch (error) {
    if (options.signal?.aborted) {
      const timedOut = classifyOperationFailure(options.signal.reason) === 'timeout'
      return {
        kind: 'error',
        error: timedOut ? '查询读取超时' : '执行已停止',
        errorName: timedOut ? 'TimeoutError' : 'Aborted',
        failureKind: timedOut ? 'timeout' : 'cancelled',
        collection: detectCollection(code),
        elapsedMs: Date.now() - started,
        ...(await outputFields(output))
      }
    }
    const described = describeError(error)
    return {
      kind: 'error',
      ...described,
      failureKind: classifyOperationFailure(error),
      collection: detectCollection(code),
      elapsedMs: Date.now() - started,
      ...(await outputFields(output))
    }
  } finally {
    const cleanup = async (): Promise<void> => {
      await releaseSessions?.()
      if (provider) releaseMongoshServiceProvider(provider)
    }
    if (options.resultSession?.retainsCursor) options.resultSession.retainCleanup(cleanup)
    else await cleanup()
  }
}
