import { parse as parseJs } from '@babel/parser'
import type { Expression } from '@babel/types'
import { randomUUID } from 'node:crypto'
import { types } from 'node:util'
import type { Collection, Db, DistinctOptions, Document, FindOptions } from 'mongodb'
import type { ShellOutputLine } from '../../shared/types'
import { annotateConsoleCalls, consoleSourceExcerpt, currentConsoleSource } from './consoleSource'
import { documentSource } from './documentSource'
import { serializerPool } from '../workers/serializerPool'

/** Bound Console output until transport supports streaming. */
export const MAX_OUTPUT_LINES = 1000

/** Serialization may finish in a worker after Stop; discard its late result. */
export function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(signal.reason)
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function directDatabaseCall(node: Expression): boolean {
  if (node.type === 'AwaitExpression') return directDatabaseCall(node.argument)
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    const receiver = node.callee.object
    return receiver.type !== 'Super' && directDatabaseCall(receiver)
  }
  if (node.type === 'MemberExpression' && node.object.type !== 'Super')
    return directDatabaseCall(node.object)
  return node.type === 'Identifier' && (node.name === 'db' || node.name === 'driverDb')
}

export function prepareShellInput(
  code: string,
  database: string,
  outputContext?: Record<string, unknown>,
  captureResult?: (value: unknown, source: string, direct: boolean) => Promise<void>
) {
  let ast: ReturnType<typeof parseJs>
  let wrapAwait = false
  try {
    ast = parseJs(code, { sourceType: 'script' })
  } catch (error) {
    if (!(error instanceof SyntaxError && /'await' is only allowed/.test(error.message)))
      return { code }
    ast = parseJs(code, { sourceType: 'script', allowAwaitOutsideFunction: true })
    wrapAwait = true
  }
  const source = documentSource(ast.program, database)
  const statements = ast.program.body.filter((statement) => statement.type !== 'EmptyStatement')
  const last = statements.at(-1)
  const results =
    captureResult && outputContext
      ? statements.slice(0, -1).filter((statement) => statement.type === 'ExpressionStatement')
      : []
  const completionSource =
    results.length && last?.type === 'ExpressionStatement'
      ? consoleSourceExcerpt(code.slice(last.start!, last.end!))
      : undefined
  if (wrapAwait) {
    if (last?.type === 'ExpressionStatement') {
      code =
        code.slice(0, last.start!) +
        'return (' +
        code.slice(last.expression.start!, last.expression.end!) +
        ');' +
        code.slice(last.end!)
    }
  }
  if (results.length && captureResult && outputContext) {
    const helper = '__amdmResult_' + randomUUID().replaceAll('-', '')
    const sources = results.map((statement) => ({
      source: consoleSourceExcerpt(code.slice(statement.start!, statement.end!)),
      direct: directDatabaseCall(statement.expression)
    }))
    Object.defineProperty(outputContext, helper, {
      value(index: number, value: unknown) {
        if (value === undefined || types.isPromise(value)) return value
        const { source, direct } = sources[index]
        // Mongosh implicitly awaits its marked promises. Preserve the value
        // and await the capture before running the following statement.
        return Object.defineProperty(
          captureResult(value, source, direct).then(() => value),
          Symbol.for('@@mongosh.syntheticPromise'),
          { value: true }
        )
      }
    })
    const parts: string[] = []
    let offset = 0
    for (const [i, { start, end }] of results.entries()) {
      const finish = code[end! - 1] === ';' ? end! - 1 : end!
      parts.push(code.slice(offset, start!), `${helper}(${i}, (`, code.slice(start!, finish), '))')
      offset = finish
    }
    code = parts.join('') + code.slice(offset)
  }
  if (wrapAwait) code = `(async () => { ${code}\n})()`
  if (outputContext && /print|console/.test(code)) {
    code = annotateConsoleCalls(
      code,
      wrapAwait || results.length ? parseJs(code).program : ast.program,
      outputContext
    )
  }
  return { code, documentSource: source, completionSource }
}

function withReadOptions(
  options: Document | undefined,
  signal?: AbortSignal,
  timeoutMS?: number
): Document | undefined {
  if (!signal && !timeoutMS) return options
  return {
    ...(timeoutMS ? { maxTimeMS: timeoutMS } : {}),
    ...(options ?? {}),
    ...(signal ? { signal } : {})
  }
}

function makeDriverCollProxy(
  coll: Collection,
  signal?: AbortSignal,
  timeoutMS?: number
): Collection {
  return new Proxy(coll, {
    get(target, prop, receiver) {
      if (typeof prop !== 'string') return Reflect.get(target, prop, receiver)
      switch (prop) {
        case 'find':
          return (filter?: Document, options?: Document) =>
            target.find(filter ?? {}, withReadOptions(options, signal, timeoutMS) as FindOptions)
        case 'findOne':
          return (filter?: Document, options?: Document) =>
            target.findOne(filter ?? {}, withReadOptions(options, signal, timeoutMS) as FindOptions)
        case 'aggregate':
          return (pipeline?: Document[], options?: Document) =>
            target.aggregate(pipeline ?? [], withReadOptions(options, signal, timeoutMS))
        case 'countDocuments':
          return (filter?: Document, options?: Document) =>
            target.countDocuments(filter ?? {}, withReadOptions(options, signal, timeoutMS))
        case 'distinct':
          return (key: string, filter?: Document, options?: Document) =>
            target.distinct(
              key,
              filter ?? {},
              withReadOptions(options, signal, timeoutMS) as DistinctOptions
            )
        case 'indexes':
          return (options?: Document) => target.indexes(withReadOptions(options, signal, timeoutMS))
      }
      const value = (target as unknown as Record<string, unknown>)[prop]
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    }
  })
}

export function makeDriverDbProxy(db: Db, signal?: AbortSignal, timeoutMS?: number): Db {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (typeof prop !== 'string') return Reflect.get(target, prop, receiver)
      switch (prop) {
        case 'collection':
          return (name: string) => makeDriverCollProxy(target.collection(name), signal, timeoutMS)
        case 'aggregate':
          return (pipeline?: Document[], options?: Document) =>
            target.aggregate(pipeline ?? [], withReadOptions(options, signal, timeoutMS))
        case 'command':
          return (command: Document, options?: Document) =>
            target.command(command, withReadOptions(options, signal, timeoutMS))
        case 'listCollections':
          return (filter?: Document, options?: Document) =>
            target.listCollections(filter ?? {}, withReadOptions(options, signal, timeoutMS))
      }
      const value = (target as unknown as Record<string, unknown>)[prop]
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    }
  })
}

export class OutputCollector {
  private entries: (
    | {
        kind: 'print' | 'printjson'
        values: unknown[]
        source: string
        level: 'log' | 'warn' | 'error'
      }
    | { kind: 'result'; data: unknown; source: string; truncated: boolean }
  )[] = []
  truncated = false
  hasStatementResults = false

  private hasCapacity(): boolean {
    if (this.entries.length >= MAX_OUTPUT_LINES) {
      this.truncated = true
      return false
    }
    return true
  }

  push(
    kind: 'print' | 'printjson',
    values: unknown[],
    level: 'log' | 'warn' | 'error' = 'log',
    source = String(kind)
  ): void {
    if (this.hasCapacity())
      this.entries.push({ kind, values, level, source: currentConsoleSource() ?? source })
  }

  pushResult(data: unknown, source: string, truncated = false): void {
    this.hasStatementResults = true
    if (this.hasCapacity()) this.entries.push({ kind: 'result', data, source, truncated })
  }

  get size(): number {
    return this.entries.length
  }

  /** Convert the collected raw values into EJSON-safe wire lines. */
  async toLines(): Promise<ShellOutputLine[]> {
    const lines: ShellOutputLine[] = []
    for (const e of this.entries) {
      if (e.kind === 'result') {
        lines.push({
          kind: 'json',
          data: e.data,
          level: 'log',
          source: e.source,
          ...(e.truncated && { truncated: true })
        })
        continue
      }
      if (e.kind === 'printjson') {
        lines.push({
          kind: 'json',
          data: await serializerPool.serializeOne(e.values[0] ?? null),
          level: e.level,
          source: e.source
        })
        continue
      }
      // print/console: primitives via String(); objects (likely BSON) as a
      // compact EJSON string so `print('found:', doc)` stays one line.
      const parts: string[] = []
      for (const v of e.values) {
        if (v !== null && typeof v === 'object') {
          try {
            parts.push(JSON.stringify(await serializerPool.serializeOne(v)))
          } catch {
            parts.push(String(v))
          }
        } else {
          parts.push(String(v))
        }
      }
      lines.push({ kind: 'text', text: parts.join(' '), level: e.level, source: e.source })
    }
    return lines
  }
}

const DB_METHODS = new Set([
  'getMongo',
  'getCollection',
  'getSiblingDB',
  'getCollectionNames',
  'getCollectionInfos',
  'getName',
  'version',
  'runCommand',
  'adminCommand',
  'aggregate',
  'command',
  'stats',
  'listCollections',
  'admin',
  'collection',
  'dropDatabase',
  'createCollection',
  'watch'
])

/** Best-effort: which collection name should be displayed for this code? */
export function detectCollection(code: string): string | undefined {
  const getColl = /\bdb\.getCollection\(\s*['"]([^'"]+)['"]\s*\)/.exec(code)
  if (getColl) return getColl[1]
  const bracket = /\bdb\[\s*['"]([^'"]+)['"]\s*\]/.exec(code)
  if (bracket) return bracket[1]
  const dot = /\bdb\.([A-Za-z_$][\w$]*)/.exec(code)
  if (dot && !DB_METHODS.has(dot[1])) return dot[1]
  return undefined
}
