import type { MongoClientOptions, MongoDBLogWritable } from 'mongodb'
import type { ConnectionLogEntry } from '../../shared/types'
import type { DecryptedConnection } from './uri'

function limit(text: string): string {
  return text.length > 4096 ? text.slice(0, 4096) + '…' : text
}

export function testLogKey(testId: string): string {
  return `test:${testId}`
}

export class ConnectionLogs {
  private buffers = new Map<string, ConnectionLogEntry[]>()
  private sequence = 0

  read(id: string, revision: number): ConnectionLogEntry[] | null {
    const entries = this.buffers.get(id) ?? []
    return (entries.at(-1)?.seq ?? 0) === revision ? null : entries
  }

  clear(id: string): void {
    this.buffers.delete(id)
  }

  start(id: string, dec: DecryptedConnection) {
    const secrets = [dec.password, dec.sshPassword, dec.sshPassphrase, dec.jumpSshPassphrase]
      .filter((value): value is string => !!value)
      .flatMap((value) => [value, encodeURIComponent(value)])
      .sort((a, b) => b.length - a.length)
    const redact = (text: string): string => {
      let result = text.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[redacted]')
      for (const secret of secrets) result = result.replaceAll(secret, '[redacted]')
      return result
    }
    const append = (
      time: Date,
      level: string,
      component: string,
      message: string,
      fields: Record<string, unknown>
    ) => {
      const entries = this.buffers.get(id) ?? []
      this.buffers.delete(id)
      this.buffers.set(id, entries)
      if (this.buffers.size > 64) this.buffers.delete(this.buffers.keys().next().value!)
      const details = JSON.stringify(fields, (_, value) =>
        value instanceof Error
          ? redact(value.message)
          : typeof value === 'string'
            ? redact(value)
            : typeof value === 'bigint'
              ? String(value)
              : value
      )
      entries.push({
        seq: ++this.sequence,
        time: time.toISOString(),
        level,
        component,
        message: limit(redact(message)),
        details: details === '{}' ? '' : limit(details)
      })
      if (entries.length > 200) entries.shift()
    }
    const destination: MongoDBLogWritable = {
      write({ t, c, s, message, reply: _reply, ...fields }) {
        append(t, s, c, message ?? '', fields)
      }
    }
    const options: MongoClientOptions = {
      mongodbLogPath: destination,
      mongodbLogComponentSeverities: {
        command: 'off',
        client: 'off',
        connection: 'debug',
        topology: 'debug',
        serverSelection: 'debug'
      }
    }
    return {
      options,
      failure(component: string, error: unknown) {
        append(
          new Date(),
          'error',
          component,
          error instanceof Error ? error.message : String(error),
          error instanceof Error && 'code' in error ? { code: error.code } : {}
        )
      }
    }
  }
}
