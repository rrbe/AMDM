import type {
  AuthorizationResult,
  ConnectionConfig,
  ConnectionInput,
  ConnectionLogTarget,
  ConnectionLogEntry,
  ConnectionStatus,
  DiagnoseScope,
  DiagnoseStage,
  TestResult
} from '@shared/types'
import { patchTab } from '@renderer/lib/tabs'
import { releaseSchemaPanels } from '@renderer/lib/schemaPanel'
import type { NotificationInput } from '@renderer/lib/notifications'
import { catalogSearchSnapshot } from '@renderer/lib/catalogSearch'
import { emptyCatalog } from './catalog'
import type {
  ConnectionExportRequest,
  ConnectionTransferResult,
  ConnectionImportPreview,
  ConnectionImportRequest,
  ConnectionImportResult
} from '@shared/connectionTransfer'
import { getActiveTab } from './workspace'
import { appNotice, errMessage, tr } from './notices'
import type { AppState, StoreSlice } from './useAppStore'

export function statusFor(
  connId: string,
  statuses: Record<string, ConnectionStatus>
): ConnectionStatus {
  return statuses[connId] ?? { id: connId, state: 'disconnected' }
}

function connectionTransferNotice(error: string, action: string): NotificationInput {
  return appNotice(
    'error',
    tr(`connectionTransfer.errors.${error}`, {
      defaultValue: tr('connectionTransfer.errors.generic')
    }),
    'connection',
    `connectionTransfer:${action}:${error}`
  )
}

/** Concurrent callers share one session attempt instead of opening duplicate
    clients/tunnels for the same Connection. */
const connectionAttempts = new Map<string, { promise: Promise<void>; token: object }>()

/** A new connection attempt replaces every cache owned by the old session. */
function releaseSession(state: AppState, id: string, retainSnapshot: boolean) {
  const { [id]: previous, ...catalogs } = state.catalogs
  const expandedConnections = new Set(state.expandedConnections)
  expandedConnections.delete(id)
  const catalogSearchSnapshots = { ...state.catalogSearchSnapshots }
  if (!retainSnapshot) delete catalogSearchSnapshots[id]
  else if (previous) catalogSearchSnapshots[id] = catalogSearchSnapshot(previous)
  return {
    catalogs,
    expandedConnections,
    catalogSearchSnapshots,
    fieldCache: Object.fromEntries(
      Object.entries(state.fieldCache).filter(([key]) => !key.startsWith(`${id}:`))
    ),
    schemaPanels: releaseSchemaPanels(state.schemaPanels, id)
  }
}

export interface ConnectionsSlice {
  connections: ConnectionConfig[]
  statuses: Record<string, ConnectionStatus>

  loadConnections(): Promise<void>

  // ---- actions: connection crud ----
  saveConnection(input: ConnectionInput): Promise<ConnectionConfig | null>
  deleteConnection(id: string): Promise<void>
  testConnection(input: ConnectionInput, testId: string): Promise<TestResult>
  readConnectionAuthorization(id: string, input: ConnectionInput): Promise<AuthorizationResult>
  cachedConnectionAuthorization(input: ConnectionInput): Promise<AuthorizationResult | null>
  /** Build a connection string from the current form fields ("To URL"). */
  buildConnectionUri(
    input: ConnectionInput,
    opts: { includePassword: boolean }
  ): Promise<string | null>
  /** Open a native file picker (e.g. SSH private key); resolves the path or null. */
  pickFile(opts?: { title?: string; defaultPath?: string }): Promise<string | null>
  /** Run a single-hop SSH connectivity check (target or jump) for the form fields. */
  diagnoseConnection(input: ConnectionInput, scope: DiagnoseScope): Promise<DiagnoseStage[]>

  // ---- actions: connection transfer (desktop only) ----
  exportConnections(request: ConnectionExportRequest): Promise<ConnectionTransferResult>
  previewConnectionImport(request: {
    token?: string
    passphrase?: string
  }): Promise<ConnectionImportPreview | null>
  applyConnectionImport(request: ConnectionImportRequest): Promise<ConnectionImportResult>
  releaseConnectionImport(token: string): Promise<void>

  // ---- actions: session ----
  connect(id: string): Promise<void>
  disconnect(id: string): Promise<void>
  connectionLogs(
    target: ConnectionLogTarget,
    revision: number
  ): Promise<ConnectionLogEntry[] | null>
  clearConnectionLogs(target: ConnectionLogTarget): Promise<void>
  syncSessionStatus(status: ConnectionStatus): void
}

export const createConnectionsSlice: StoreSlice<ConnectionsSlice> = (set, get) => ({
  connections: [],
  statuses: {},

  async loadConnections() {
    try {
      const connections = await window.api.connections.list()
      set({ connections })
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.loadConnectionsFailed', { error: errMessage(e) }),
          'connection',
          'connections:load'
        )
      )
    }
  },

  // ----------------------------------------------------------------- conn crud
  async saveConnection(input) {
    try {
      const saved = await window.api.connections.save(input)
      await get().loadConnections()
      return saved
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.saveConnectionFailed', { error: errMessage(e) }),
          'connection'
        )
      )
      return null
    }
  },

  async exportConnections(request) {
    let result: ConnectionTransferResult
    try {
      result = window.api.connectionTransfer
        ? await window.api.connectionTransfer.export(request)
        : { error: 'UNAVAILABLE' }
    } catch {
      result = { error: 'UNKNOWN' }
    }
    if (result.error && !result.cancelled && result.error !== 'cancelled')
      get().notify(connectionTransferNotice(result.error, 'export'))
    return result
  },

  async previewConnectionImport(request) {
    let result: ConnectionImportPreview | null
    try {
      result = window.api.connectionTransfer
        ? await window.api.connectionTransfer.preview(request)
        : { token: '', fileName: '', rows: [], error: 'UNAVAILABLE' }
    } catch {
      result = { token: request.token ?? '', fileName: '', rows: [], error: 'UNKNOWN' }
    }
    // Password prompts and invalid individual rows are inline validation.
    if (result?.error && result.error !== 'cancelled' && !result.needsPassword)
      get().notify(connectionTransferNotice(result.error, 'preview'))
    return result
  },

  async applyConnectionImport(request) {
    let result: ConnectionImportResult
    try {
      result = window.api.connectionTransfer
        ? await window.api.connectionTransfer.apply(request)
        : { error: 'UNAVAILABLE' }
    } catch {
      result = { error: 'UNKNOWN' }
    }
    if (result.error && !result.cancelled && result.error !== 'cancelled')
      get().notify(connectionTransferNotice(result.error, 'import'))
    if (!result.error && !result.cancelled) {
      set((s) => {
        const replacedIds = new Set(result.replacedIds ?? [])
        if (!replacedIds.size) {
          return {
            connections: result.connections ?? s.connections,
            settings: result.settings ?? s.settings
          }
        }
        const catalogs = { ...s.catalogs }
        const catalogSearchSnapshots = { ...s.catalogSearchSnapshots }
        let schemaPanels = s.schemaPanels
        for (const id of replacedIds) {
          delete catalogs[id]
          delete catalogSearchSnapshots[id]
          schemaPanels = releaseSchemaPanels(schemaPanels, id)
        }
        const replacedPrefixes = [...replacedIds].map((id) => `${id}:`)
        const fieldCache = Object.fromEntries(
          Object.entries(s.fieldCache).filter(
            ([key]) => !replacedPrefixes.some((prefix) => key.startsWith(prefix))
          )
        )
        return {
          connections: result.connections ?? s.connections,
          settings: result.settings ?? s.settings,
          catalogs,
          catalogSearchSnapshots,
          schemaPanels,
          fieldCache
        }
      })
      get().notify(
        appNotice(
          'success',
          tr('connectionTransfer.importSuccess', { count: result.count ?? 0 }),
          'connection'
        )
      )
    }
    return result
  },

  async releaseConnectionImport(token) {
    try {
      await window.api.connectionTransfer?.release(token)
    } catch {
      // Owner cleanup is best effort and must not produce a notification.
    }
  },

  async deleteConnection(id) {
    try {
      await window.api.connections.delete(id)
      set((s) => {
        const { [id]: _removedStatus, ...statuses } = s.statuses
        const tabs = s.tabs.map((tab) =>
          tab.connectionId === id ? { ...tab, connectionId: null } : tab
        )
        return {
          ...releaseSession(s, id, false),
          statuses,
          tabs,
          activeConnectionId: s.activeConnectionId === id ? null : s.activeConnectionId
        }
      })
      await get().loadConnections()
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.deleteConnectionFailed', { error: errMessage(e) }),
          'connection',
          `connection:${id}:delete`
        )
      )
    }
  },

  async testConnection(input, testId) {
    try {
      return await window.api.connections.test(input, testId)
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('notify.testConnectionFailed'),
          'connection',
          'connection:test',
          error
        )
      )
      return { ok: false, error, failureKind: 'ipc' }
    }
  },

  async cachedConnectionAuthorization(input) {
    try {
      return await window.api.connections.cachedAuthorization(input)
    } catch (error) {
      return { authorizationError: errMessage(error) }
    }
  },

  async readConnectionAuthorization(id, input) {
    try {
      return await window.api.session.authorization(id, input)
    } catch (error) {
      return { authorizationError: errMessage(error) }
    }
  },

  async buildConnectionUri(input, opts) {
    try {
      return await window.api.connections.buildUri(input, opts)
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.buildUriFailed', { error: errMessage(e) }), 'connection')
      )
      return null
    }
  },

  async pickFile(opts) {
    try {
      return await window.api.dialog.openFile(opts)
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.pickFileFailed', { error: errMessage(e) }),
          'io',
          'dialog:openFile'
        )
      )
      return null
    }
  },

  async diagnoseConnection(input, scope) {
    try {
      return await window.api.connections.diagnose(input, scope)
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.diagnoseFailed', { error: errMessage(e) }), 'connection')
      )
      return []
    }
  },

  // ------------------------------------------------------------------- session
  connectionLogs: (id, revision) => window.api.session.logs(id, revision),
  clearConnectionLogs: (id) => window.api.session.clearLogs(id),

  async connect(id) {
    const pending = connectionAttempts.get(id)
    if (pending && get().statuses[id]?.state === 'connecting') return pending.promise

    const token = {}
    const attempt = (async (): Promise<void> => {
      set((s) => ({
        ...releaseSession(s, id, true),
        statuses: { ...s.statuses, [id]: { id, state: 'connecting' } }
      }))
      try {
        const status = await window.api.session.connect(id)
        // A disconnect or newer retry may have won while this call was pending.
        if (
          connectionAttempts.get(id)?.token !== token ||
          get().statuses[id]?.state !== 'connecting'
        )
          return
        set((s) => {
          // Auto-expand the connection in the explorer so its databases appear.
          const expandedConnections = new Set(s.expandedConnections)
          if (status.state === 'connected') expandedConnections.add(id)
          const { [id]: _snapshot, ...remainingSnapshots } = s.catalogSearchSnapshots
          return {
            statuses: { ...s.statuses, [id]: status },
            catalogs:
              status.state === 'connected' ? { ...s.catalogs, [id]: emptyCatalog() } : s.catalogs,
            catalogSearchSnapshots:
              status.state === 'connected' ? remainingSnapshots : s.catalogSearchSnapshots,
            expandedConnections
          }
        })
        const statusKey = `connection:${id}:status`
        if (status.state === 'error') {
          get().notify(
            appNotice(
              'error',
              status.failureKind === 'timeout'
                ? tr('notify.connectTimeout')
                : tr('notify.connectFailedTitle'),
              'connection',
              statusKey,
              status.error ?? tr('notify.unknown')
            )
          )
        } else if (
          status.state === 'connected' &&
          get().notifications.some(
            (notification) =>
              notification.dedupeKey === statusKey && notification.variant === 'error'
          )
        ) {
          const connection = get().connections.find((item) => item.id === id)
          get().notify(
            appNotice(
              'success',
              tr('notify.connectionRestoredNamed', { name: connection?.name ?? id }),
              'connection',
              statusKey
            )
          )
        }
        if (status.state === 'connected') {
          // Connecting is an explorer action: it must not create or focus a query tab.
          // If this is a reconnect for the active tab, preserve the default-db warmup.
          const conn = get().connections.find((c) => c.id === id)
          const db = conn?.defaultDatabase
          if (db && getActiveTab(get()).connectionId === id) {
            set((s) =>
              getActiveTab(s).activeDatabase
                ? {}
                : { tabs: patchTab(s.tabs, s.activeTabId, { activeDatabase: db }) }
            )
          }
          await get().loadDatabases(id)
          // Prefetch the active db's collection names so `db.` completion works
          // without expanding the tree (only that db; skip if already cached).
          const activeTab = getActiveTab(get())
          const activeDb = activeTab.connectionId === id ? activeTab.activeDatabase : ''
          if (activeDb && get().catalogs[id]?.collections[activeDb] === undefined) {
            void get().loadCollections(id, activeDb)
          }
        }
      } catch (e) {
        if (
          connectionAttempts.get(id)?.token !== token ||
          get().statuses[id]?.state !== 'connecting'
        )
          return
        const error = errMessage(e)
        set((s) => ({
          statuses: { ...s.statuses, [id]: { id, state: 'error', error, failureKind: 'ipc' } }
        }))
        get().notify(
          appNotice(
            'error',
            tr('notify.connectFailedTitle'),
            'connection',
            `connection:${id}:status`,
            error
          )
        )
      }
    })()

    connectionAttempts.set(id, { promise: attempt, token })
    try {
      await attempt
    } finally {
      if (connectionAttempts.get(id)?.token === token) connectionAttempts.delete(id)
    }
  },

  async disconnect(id) {
    // Update immediately; closing an in-flight driver connection may finish asynchronously.
    set((s) => ({
      ...releaseSession(s, id, true),
      statuses: { ...s.statuses, [id]: { id, state: 'disconnected' } }
    }))
    try {
      await window.api.session.disconnect(id)
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.disconnectFailed', { error: errMessage(e) }),
          'connection',
          `connection:${id}:disconnect`
        )
      )
    }
  },

  syncSessionStatus(status) {
    const previous = get().statuses[status.id]
    set((s) => ({
      statuses: { ...s.statuses, [status.id]: status },
      ...(status.state === 'disconnected'
        ? releaseSession(s, status.id, true)
        : status.state === 'error'
          ? { schemaPanels: releaseSchemaPanels(s.schemaPanels, status.id) }
          : {})
    }))
    if (previous?.state === status.state) return
    const key = `connection:${status.id}:status`
    if (status.state === 'error') {
      const connection = get().connections.find((item) => item.id === status.id)
      get().notify(
        appNotice(
          'error',
          status.failureKind === 'timeout'
            ? tr('notify.connectionRuntimeTimeout', { name: connection?.name ?? status.id })
            : tr('notify.connectionLost', { name: connection?.name ?? status.id }),
          'connection',
          key,
          status.error ?? tr('notify.unknown')
        )
      )
    } else if (previous?.state === 'error' && status.state === 'connected') {
      const connection = get().connections.find((item) => item.id === status.id)
      get().notify(
        appNotice(
          'success',
          tr('notify.connectionRestoredNamed', { name: connection?.name ?? status.id }),
          'connection',
          key
        )
      )
    }
  }
})
