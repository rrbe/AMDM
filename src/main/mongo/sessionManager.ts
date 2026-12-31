import { MongoClient, type TopologyDescriptionChangedEvent } from 'mongodb'
import type {
  AuthorizationResult,
  ConnectionStatus,
  FailureKind,
  TestResult
} from '../../shared/types'
import { SshTunnel } from '../ssh/tunnel'
import { buildTunnelOptions, classifyConnError } from '../ssh/tunnelCore'
import { buildClientArgs, type DecryptedConnection } from './uri'
import { classifyOperationFailure } from './errorCore'
import { readAuthorization } from './authorization'
import { AuthorizationCache, authorizationCacheKey } from './authorizationCache'
import { clearFieldCache } from './catalog'
import { ConnectionLogs, testLogKey } from './connectionLogs'
import { DocumentReads } from './documentReads'
import { shellResults } from './shellResults'

function classifyConnectionFailure(error: unknown): FailureKind {
  const connectionKind = classifyConnError(error).kind
  if (connectionKind !== 'other') return connectionKind
  const operationKind = classifyOperationFailure(error)
  return operationKind === 'execution' ? 'unknown' : operationKind
}

export interface ConnectionSource {
  getDecrypted(id: string): DecryptedConnection | null
  recordSshHostKey?(id: string, fingerprint: string): void
  recordSshJumpHostKey?(id: string, fingerprint: string): void
}

interface Session {
  client: MongoClient
  authorizationKey: string
  tunnel?: SshTunnel
  status: ConnectionStatus
  stopMonitoring: () => void
}

interface PendingSession {
  client?: MongoClient
  tunnel?: SshTunnel
}

/** Owns all live MongoClient connections and their SSH tunnels. */
export class SessionManager {
  readonly logs = new ConnectionLogs()
  readonly documentReads = new DocumentReads(this)
  private sessions = new Map<string, Session>()
  private authorizationCache = new AuthorizationCache()
  private pending = new Map<string, PendingSession>()
  private disconnecting = new Map<string, Promise<void>>()
  private statusListeners = new Set<(status: ConnectionStatus) => void>()
  private shuttingDown = false

  constructor(private readonly connections: ConnectionSource) {}

  hasActiveSessions(): boolean {
    return this.sessions.size > 0 || this.pending.size > 0 || this.disconnecting.size > 0
  }

  onStatusChanged(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  private publishStatus(status: ConnectionStatus): void {
    for (const listener of this.statusListeners) {
      try {
        listener(status)
      } catch (error) {
        console.error('[session status listener]', error)
      }
    }
  }

  getStatus(id: string): ConnectionStatus {
    if (this.pending.has(id)) return { id, state: 'connecting' }
    return this.sessions.get(id)?.status ?? { id, state: 'disconnected' }
  }

  getClient(id: string): MongoClient {
    if (this.shuttingDown) throw new Error('Application is closing.')
    const s = this.sessions.get(id)
    if (!s || s.status.state !== 'connected') {
      throw new Error('Connection is not open. Connect first.')
    }
    return s.client
  }

  cachedAuthorization(dec: DecryptedConnection): AuthorizationResult | null {
    return this.authorizationCache.get(authorizationCacheKey(dec))
  }

  async authorization(id: string, expected: DecryptedConnection): Promise<AuthorizationResult> {
    const client = this.getClient(id)
    const key = this.sessions.get(id)!.authorizationKey
    if (key !== authorizationCacheKey(expected)) return {}
    const cached = this.authorizationCache.get(key)
    if (cached) return cached
    const result = await readAuthorization(client)
    this.authorizationCache.set(key, result)
    return result
  }

  /** Local forwarded port if this connection runs over an SSH tunnel. */
  getTunnelPort(id: string): number | undefined {
    return this.sessions.get(id)?.tunnel?.localPort
  }

  private async probe(client: MongoClient): Promise<{ topology?: string; serverVersion?: string }> {
    try {
      const admin = client.db('admin')
      const hello = (await admin.command({ hello: 1 })) as Record<string, unknown>
      const build = (await admin.command({ buildInfo: 1 })) as Record<string, unknown>
      const topology = hello.setName
        ? 'ReplicaSet'
        : hello.msg === 'isdbgrid'
          ? 'Sharded'
          : 'Single'
      return { topology, serverVersion: build.version as string | undefined }
    } catch {
      return {}
    }
  }

  async connect(id: string): Promise<ConnectionStatus> {
    if (this.shuttingDown) return { id, state: 'disconnected' }
    // tear down any existing session for this id first
    await this.disconnect(id)
    if (this.shuttingDown) return { id, state: 'disconnected' }

    const dec = this.connections.getDecrypted(id)
    if (!dec) {
      const status: ConnectionStatus = {
        id,
        state: 'error',
        error: 'Connection not found',
        failureKind: 'unknown'
      }
      return status
    }

    const log = this.logs.start(id, dec)
    const pending: PendingSession = {}
    this.pending.set(id, pending)
    let tunnel: SshTunnel | undefined
    let client: MongoClient | undefined
    try {
      let tunnelPort: number | undefined
      if (dec.config.ssh.enabled) {
        tunnel = new SshTunnel()
        pending.tunnel = tunnel
        await tunnel.open(buildTunnelOptions(dec))
        if (this.pending.get(id) !== pending) {
          tunnel.close()
          return { id, state: 'disconnected' }
        }
        tunnelPort = tunnel.localPort
      }

      const { uri, options } = buildClientArgs(dec, tunnelPort)
      const connectedClient = new MongoClient(uri, { ...options, ...log.options })
      client = connectedClient
      pending.client = connectedClient
      await connectedClient.connect()
      const info = await this.probe(connectedClient)

      if (this.pending.get(id) !== pending) {
        await connectedClient.close().catch(() => {})
        tunnel?.close()
        return { id, state: 'disconnected' }
      }

      const status: ConnectionStatus = {
        id,
        state: 'connected',
        topology: info.topology,
        serverVersion: info.serverVersion
      }
      this.pending.delete(id)
      const session: Session = {
        client: connectedClient,
        authorizationKey: authorizationCacheKey(dec),
        tunnel,
        status,
        stopMonitoring: () => {}
      }
      const onTopologyChanged = (event: TopologyDescriptionChangedEvent): void => {
        if (this.sessions.get(id) !== session) return
        const available = event.newDescription.hasKnownServers
        if (available === (session.status.state === 'connected')) return

        const topologyError = event.newDescription.error
        session.status = available
          ? {
              id,
              state: 'connected',
              topology: event.newDescription.type,
              serverVersion: status.serverVersion
            }
          : {
              id,
              state: 'error',
              error: topologyError?.message ?? 'Connection lost',
              failureKind: classifyConnectionFailure(topologyError),
              topology: event.newDescription.type,
              serverVersion: status.serverVersion
            }
        this.publishStatus(session.status)
      }
      connectedClient.on('topologyDescriptionChanged', onTopologyChanged)
      session.stopMonitoring = () =>
        connectedClient.removeListener('topologyDescriptionChanged', onTopologyChanged)
      this.sessions.set(id, session)
      // TOFU: persist the host key(s) learned on first connect so later connects verify them.
      if (tunnel?.learnedHostKey) {
        this.connections.recordSshHostKey?.(id, tunnel.learnedHostKey)
      }
      if (tunnel?.learnedJumpHostKey) {
        this.connections.recordSshJumpHostKey?.(id, tunnel.learnedJumpHostKey)
      }
      return status
    } catch (err) {
      const cancelled = this.pending.get(id) !== pending
      if (!cancelled) this.pending.delete(id)
      await client?.close().catch(() => {})
      tunnel?.close()
      if (cancelled) return { id, state: 'disconnected' }
      log.failure(tunnel && !client ? 'ssh' : 'connection', err)
      const status: ConnectionStatus = {
        id,
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
        failureKind: classifyConnectionFailure(err)
      }
      return status
    }
  }

  disconnect(id: string): Promise<void> {
    const existing = this.disconnecting.get(id)
    if (existing) return existing
    this.documentReads.closeConnection(id)
    clearFieldCache(id)
    const pending = this.pending.get(id)
    this.pending.delete(id)
    const s = this.sessions.get(id)
    this.sessions.delete(id)
    s?.stopMonitoring()
    const disconnecting = (async () => {
      try {
        await shellResults.closeConnection(id)
      } finally {
        pending?.tunnel?.close()
        s?.tunnel?.close()
        await Promise.all([pending?.client?.close(), s?.client.close()]).catch(() => {})
      }
    })().finally(() => {
      this.disconnecting.delete(id)
    })
    this.disconnecting.set(id, disconnecting)
    return disconnecting
  }

  async test(dec: DecryptedConnection, testId: string): Promise<TestResult> {
    const log = this.logs.start(testLogKey(testId), dec)
    const key = authorizationCacheKey(dec)
    let tunnel: SshTunnel | undefined
    let client: MongoClient | undefined
    try {
      let tunnelPort: number | undefined
      if (dec.config.ssh.enabled) {
        tunnel = new SshTunnel()
        tunnelPort = await tunnel.open(buildTunnelOptions(dec))
      }
      const { uri, options } = buildClientArgs(dec, tunnelPort)
      client = new MongoClient(uri, { ...options, ...log.options })
      await client.connect()
      const info = await this.probe(client)
      const authorization = await readAuthorization(client)
      this.authorizationCache.set(key, authorization)
      return {
        ok: true,
        topology: info.topology,
        serverVersion: info.serverVersion,
        ...authorization
      }
    } catch (err) {
      log.failure(tunnel && !client ? 'ssh' : 'connection', err)
      this.authorizationCache.set(key, {})
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        failureKind: classifyConnectionFailure(err)
      }
    } finally {
      await client?.close().catch(() => {})
      tunnel?.close()
    }
  }

  async closeAll(): Promise<void> {
    const ids = new Set([
      ...this.pending.keys(),
      ...this.sessions.keys(),
      ...this.disconnecting.keys()
    ])
    const results = await Promise.allSettled([...ids].map((id) => this.disconnect(id)))
    this.authorizationCache.clear()
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    await this.closeAll()
  }
}
