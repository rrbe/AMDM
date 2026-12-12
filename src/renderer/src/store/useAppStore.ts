/**
 * The single source of truth for the renderer.
 *
 * Holds: connections, the active connection, per-connection status,
 * the lazily-loaded catalog tree state, the active database, the shell editor
 * code, per-tab result strips and views, and loading/error flags.
 *
 * All backend access happens here via `window.api`; components dispatch actions
 * and read state. Every async action catches rejections and surfaces relevant
 * failures through the bounded notification queue or contextual result state.
 */
import type { ResultChartConfig } from '@renderer/lib/resultChart'
import { create } from 'zustand'
import { DEFAULT_SETTINGS } from '@shared/types'
import type {
  AppSettings,
  AuthorizationResult,
  CollectionInfo,
  ConnectionConfig,
  ConnectionInput,
  ConnectionStatus,
  DatabaseInfo,
  DataOpResult,
  DiagnoseScope,
  DiagnoseStage,
  DocReadRequest,
  DocReadResult,
  DocMutateRequest,
  DocMutateResult,
  DocSetFieldRequest,
  DocUpdateRequest,
  ExportDirectorySelection,
  ExportFileRequest,
  ExportProgress,
  HistoryEntry,
  ImportRequest,
  IndexInfo,
  MongoJsonSchema,
  ResultPageMode,
  ResultPageSize,
  SavedQuery,
  SavedQueryInput,
  SchemaModel,
  SchemaTarget,
  ShellResult,
  TestResult,
  UpdateState,
  UserInfo
} from '@shared/types'
import type {
  ConnectionExportRequest,
  ConnectionTransferResult,
  ConnectionImportPreview,
  ConnectionImportRequest,
  ConnectionImportResult
} from '@shared/connectionTransfer'
import {
  activeResult,
  appendResult,
  closeResult,
  createTab,
  dbCollRef,
  indexDetailsQuery,
  isRunFailure,
  moveTab,
  MAX_RESULT_TABS,
  patchResult,
  patchTab,
  pickActiveAfterClose,
  pickFillTarget,
  type QueryTab,
  type ResultTab,
  type ResultView,
  type ResultFoldView
} from '@renderer/lib/tabs'
import {
  dismissNotification as removeNotification,
  enqueueNotification,
  type AppNotification,
  type NotificationInput,
  type NotificationSource,
  type NotificationVariant
} from '@renderer/lib/notifications'
import { randomUuid } from '@renderer/lib/randomUuid'
import i18n from '@renderer/i18n'
import { catalogSearchSnapshot, type CatalogSearchSnapshot } from '@renderer/lib/catalogSearch'
import { patchSchemaPanel, releaseSchemaPanels, schemaPanelKey, type SchemaPanelState } from '@renderer/lib/schemaPanel'
import { SCHEMA_SAMPLE_SIZES } from '@shared/schemaStoreCore'

/** Shorthand for translating notification / error strings in the store. */
const tr = i18n.t.bind(i18n)

export type { QueryTab, ResultTab, ResultView }

/** Loaded children for a catalog node, keyed by a synthetic node id. */
export interface CatalogState {
  owner: symbol
  /** db name -> collections (undefined = not loaded yet). */
  collections: Record<string, CollectionInfo[] | undefined>
  /** `${db}` -> databases loaded flag handled separately. */
  databases?: DatabaseInfo[]
  /** `${db}/${coll}` -> indexes. */
  indexes: Record<string, IndexInfo[] | undefined>
  /** `${db}` -> users. */
  users: Record<string, UserInfo[] | undefined>
  /** Set of expanded node ids in the tree. */
  expanded: Set<string>
  /** Set of node ids currently loading. */
  loading: Set<string>
}

function emptyCatalog(): CatalogState {
  return {
    owner: Symbol(),
    collections: {},
    databases: undefined,
    indexes: {},
    users: {},
    expanded: new Set(),
    loading: new Set()
  }
}

interface AppState {
  // ---- connections ----
  connections: ConnectionConfig[]
  statuses: Record<string, ConnectionStatus>
  activeConnectionId: string | null

  // ---- catalog (per connection) ----
  catalogs: Record<string, CatalogState>
  /** Namespace-only snapshots retained for offline search until reconnect/delete. */
  catalogSearchSnapshots: Record<string, CatalogSearchSnapshot>
  /** Connection ids whose database subtree is expanded in the unified explorer. */
  expandedConnections: Set<string>

  // ---- shell workspace (multi-tab) ----
  /** Open query tabs; each carries its own code/db/run state plus a strip of
      result tabs (one per run, capped — see lib/tabs MAX_RESULT_TABS). */
  tabs: QueryTab[]
  /** Id of the focused tab (always references an existing tab; ≥1 tab exists). */
  activeTabId: string

  // ---- saved queries + history + autocomplete (Phase 2) ----
  savedQueries: SavedQuery[]
  history: HistoryEntry[]
  /** Sampled field names for autocomplete, keyed `${connId}:${db}.${coll}`. */
  fieldCache: Record<string, string[]>
  /** Bounded session cache shared by the Schema sidebar and model editor. */
  schemaPanels: Record<string, SchemaPanelState>

  // ---- preferences ----
  settings: AppSettings
  updateState: UpdateState

  // ---- ui ----
  initializing: boolean
  notifications: AppNotification[]

  // ---- actions: bootstrap ----
  bootstrap(): Promise<void>
  loadConnections(): Promise<void>

  // ---- actions: connection crud ----
  saveConnection(input: ConnectionInput): Promise<ConnectionConfig | null>
  deleteConnection(id: string): Promise<void>
  testConnection(input: ConnectionInput): Promise<TestResult>
  readConnectionAuthorization(id: string, input: ConnectionInput): Promise<AuthorizationResult>
  cachedConnectionAuthorization(input: ConnectionInput): Promise<AuthorizationResult | null>
  /** Build a connection string from the current form fields ("To URL"). */
  buildConnectionUri(input: ConnectionInput, opts: { includePassword: boolean }): Promise<string | null>
  /** Open a native file picker (e.g. SSH private key); resolves the path or null. */
  pickFile(opts?: { title?: string; defaultPath?: string }): Promise<string | null>
  /** Run a single-hop SSH connectivity check (target or jump) for the form fields. */
  diagnoseConnection(input: ConnectionInput, scope: DiagnoseScope): Promise<DiagnoseStage[]>

  // ---- actions: connection transfer (desktop only) ----
  exportConnections(request: ConnectionExportRequest): Promise<ConnectionTransferResult>
  previewConnectionImport(request: { token?: string; passphrase?: string }): Promise<ConnectionImportPreview | null>
  applyConnectionImport(request: ConnectionImportRequest): Promise<ConnectionImportResult>
  releaseConnectionImport(token: string): Promise<void>

  // ---- actions: session ----
  connect(id: string): Promise<void>
  disconnect(id: string): Promise<void>
  syncSessionStatus(status: ConnectionStatus): void
  setActiveConnection(id: string | null): void
  /** Expand/collapse a connection's database subtree in the explorer. */
  toggleConnectionExpanded(id: string): void
  /** Reveal already-loaded catalog ancestors without fetching or opening a query. */
  revealCatalog(connId: string, ancestors: string[]): void

  // ---- actions: catalog ----
  toggleNode(connId: string, nodeId: string, kind: NodeKind, payload: NodePayload): Promise<void>
  loadDatabases(connId: string): Promise<void>
  loadCollections(connId: string, db: string): Promise<void>
  /** Refresh one collection's estimated document count and indexes together. */
  refreshCollection(connId: string, db: string, coll: string): Promise<void>
  dropCollection(connId: string, db: string, coll: string): Promise<void>
  loadIndexes(connId: string, db: string, coll: string): Promise<void>
  loadUsers(connId: string, db: string): Promise<void>

  // ---- actions: tabs ----
  /** Open a new empty query tab and focus it. */
  newTab(afterId?: string): void
  /** Copy a tab's query and connection into a new tab beside it. */
  duplicateTab(id: string): void
  /** Focus an existing tab. */
  setActiveTab(id: string): void
  moveQueryTab(sourceId: string, targetId: string): void
  /** Close a tab (aborts its run if any); always leaves ≥1 tab open. */
  closeTab(id: string): void
  /** Close several tabs in one update, aborting any running queries. */
  closeTabs(ids: string[]): void

  // ---- actions: result tabs (operate on the active query tab) ----
  /** Focus one of the active tab's result tabs. */
  setActiveResultTab(id: string, queryTabId?: string): void
  moveResultTab(sourceId: string, targetId: string): void
  setResultTabPinned(id: string, pinned: boolean): void
  /** Close one of the active tab's result tabs. */
  closeResultTab(id: string): void

  // ---- actions: shell (operate on the active tab) ----
  setCode(code: string): void
  formatCode(): Promise<void>
  setActiveDatabase(db: string): void
  setResultView(view: ResultView): void
  setResultChartConfig(config: ResultChartConfig): void
  setResultFoldedLines(view: ResultFoldView, lines: number[]): void
  setVisibleFields(fields: string[] | null): void
  setTableColumnWidths(resultId: string, widths: Record<string, number>): void
  setTableColumnOrder(order: string[]): void
  /** Browse a collection from the explorer: run a bounded newest-first query
      on first fill; focus an identical browse tab without re-running it. */
  browseCollection(db: string, coll: string): void
  /** Open and run a query for one index's complete server-side definition. */
  inspectIndex(db: string, coll: string, indexName: string): void
  /** Run the editor's script, or `codeOverride` when given (e.g. the current
      statement / selection from the right-click menu). */
  runShell(codeOverride?: string): Promise<void>
  /** Cancel the in-flight run (the Stop button / menu item). No-op when idle. */
  stopShell(): Promise<void>
  runExplain(): Promise<void>
  /** Refresh the active result with a new execution, starting on page one. */
  refreshResult(): Promise<void>
  /** Browse the existing execution without evaluating its script again. */
  loadPage(skip: number, pageSize?: ResultPageSize): Promise<void>
  loadMoreResult(resultTabId: string): Promise<void>
  /** Change the focused result's display size or loading mode and remember it. */
  setResultPageSize(size: ResultPageSize): Promise<void>
  notify(input: NotificationInput): void
  dismissNotification(id: string): void
  clearNotifications(): void

  // ---- actions: saved queries + history (Phase 2) ----
  loadQueries(): Promise<void>
  saveQuery(input: SavedQueryInput): Promise<SavedQuery | null>
  deleteQuery(id: string): Promise<void>
  loadHistory(): Promise<void>
  clearHistory(): Promise<void>
  /** Load a query/history snippet into its connection-bound editor (never auto-runs). */
  applyQuery(code: string, database?: string, connectionId?: string): void

  // ---- actions: autocomplete (Phase 2) ----
  /** Fetch (and cache) sampled field names for a collection. */
  sampleFields(connId: string, db: string, coll: string): Promise<string[]>
  /** Synchronous read of cached field names (for completion sources). */
  getFields(connId: string, db: string, coll: string): string[]

  // ---- actions: Schema analysis / local model ----
  updateSchemaPanel(target: SchemaTarget, patch: Pick<Partial<SchemaPanelState>, 'search' | 'expanded' | 'scrollTop'>): void
  loadSchemaModel(target: SchemaTarget): Promise<SchemaModel | null>
  analyzeSchema(target: SchemaTarget): Promise<SchemaModel | null>
  saveSchemaDraft(target: SchemaTarget, draft: MongoJsonSchema): Promise<SchemaModel | null>
  overwriteSchemaDraft(target: SchemaTarget): Promise<SchemaModel | null>

  // ---- actions: document read/edit/delete (Phase 2) ----
  readDocument(req: DocReadRequest): Promise<DocReadResult>
  cancelDocumentRead(taskId: string): Promise<boolean>
  updateDocument(req: DocUpdateRequest): Promise<DocMutateResult>
  setDocumentField(req: DocSetFieldRequest): Promise<DocMutateResult>
  deleteDocument(req: DocMutateRequest): Promise<DocMutateResult>

  // ---- actions: import/export (Phase 3) ----
  exportProgress: Record<string, ExportProgress | undefined>
  chooseExportDirectory(useDefault?: boolean): Promise<ExportDirectorySelection | null>
  exportCollection(req: ExportFileRequest): Promise<DataOpResult>
  cancelExport(taskId: string): Promise<boolean>
  openExportedFile(taskId: string): Promise<string | null>
  revealExportedFile(taskId: string): Promise<string | null>
  clearExportProgress(taskId: string): void
  importCollection(req: ImportRequest): Promise<DataOpResult>

  // ---- actions: preferences ----
  checkForUpdates(): Promise<boolean>
  loadUpdateState(): Promise<void>
  setAutomaticUpdateChecks(enabled: boolean): Promise<void>
  showAvailableUpdate(): Promise<boolean>
  cancelUpdateDownload(): Promise<boolean>
  openSettings(): Promise<void>
  loadSettings(): Promise<void>
  updateSettings(patch: Partial<AppSettings>): Promise<void>
}

export type NodeKind = 'database' | 'collection' | 'indexes' | 'users'
export interface NodePayload {
  db?: string
  coll?: string
}

function statusFor(connId: string, statuses: Record<string, ConnectionStatus>): ConnectionStatus {
  return statuses[connId] ?? { id: connId, state: 'disconnected' }
}

function errMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  return 'Unknown error'
}

function appNotice(
  variant: NotificationVariant,
  title: string,
  source: NotificationSource,
  dedupeKey?: string,
  detail?: string
): NotificationInput {
  return { variant, title, source, dedupeKey, detail }
}

function connectionTransferNotice(error: string, action: string): NotificationInput {
  return appNotice(
    'error',
    tr(`connectionTransfer.errors.${error}`, { defaultValue: tr('connectionTransfer.errors.generic') }),
    'connection',
    `connectionTransfer:${action}:${error}`
  )
}

function shellFailureNotice(result: ShellResult, tabId: string): NotificationInput | null {
  if (result.kind !== 'error' || result.errorName === 'Aborted' || result.failureKind === 'cancelled') {
    return null
  }
  return appNotice(
    'error',
    result.failureKind === 'timeout' ? tr('notify.queryTimeout') : tr('notify.queryFailed'),
    'query',
    `query:${tabId}:${result.failureKind ?? result.errorName ?? 'unknown'}`,
    result.error ?? tr('notify.unknown')
  )
}

/** Opaque per-run id so a run can be cancelled via `shell.abort` (Stop). */
function newExecId(): string {
  return randomUuid()
}

/** Stable id for a new tab. */
function newTabId(): string {
  return randomUuid()
}

/** Stable id for a new result tab. */
function newResultId(): string {
  return randomUuid()
}

/** The focused tab. Always defined — the store guarantees ≥1 tab exists; the
    `?? tabs[0]` is just a belt-and-suspenders for a stale activeTabId. */
export function getActiveTab(s: { tabs: QueryTab[]; activeTabId: string }): QueryTab {
  return s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0]
}

/** The active tab's focused result tab (null = nothing has run yet). */
export function getActiveResult(s: { tabs: QueryTab[]; activeTabId: string }): ResultTab | null {
  return activeResult(getActiveTab(s))
}

/** Apply a result-strip patch (append/patch/close) to one tab by id, reading
    the tab's CURRENT state inside `set` so concurrent runs don't clobber. */
function patchTabResults(
  s: { tabs: QueryTab[] },
  tabId: string,
  make: (tab: QueryTab) => Partial<QueryTab>
): { tabs: QueryTab[] } | Record<string, never> {
  const tab = s.tabs.find((t) => t.id === tabId)
  if (!tab) return {}
  return { tabs: patchTab(s.tabs, tabId, make(tab)) }
}

/** Apply an async result only while this exact execution still owns the tab. */
function patchCurrentExecution(
  s: { tabs: QueryTab[] },
  tabId: string,
  execId: string,
  make: (tab: QueryTab) => Partial<QueryTab>
): { tabs: QueryTab[] } | Record<string, never> {
  const tab = s.tabs.find((item) => item.id === tabId)
  if (!tab || tab.runningExecId !== execId) return {}
  return { tabs: patchTab(s.tabs, tabId, make(tab)) }
}

/** Append and explain actual result eviction in the same execution-owned state update. */
function appendExecutionResult(
  s: AppState,
  tabId: string,
  execId: string,
  result: ShellResult,
  query: ResultTab['query'],
  pageMode?: ResultPageMode
): Partial<AppState> {
  const tab = s.tabs.find((item) => item.id === tabId)
  if (!tab || tab.runningExecId !== execId) return {}
  const patch = appendResult(tab, newResultId(), result, query, MAX_RESULT_TABS, pageMode)
  const evicted = patch.results!.length < tab.results.length + 1
  return {
    tabs: patchTab(s.tabs, tabId, patch),
    notifications: evicted
      ? enqueueNotification(
          s.notifications,
          appNotice(
            'info',
            tr('notify.resultRetentionLimit', { count: MAX_RESULT_TABS }),
            'query',
            `query:${tabId}:resultRetention`
          ),
          { id: randomUuid(), now: Date.now() }
        )
      : s.notifications
  }
}

function ownsExecution(s: { tabs: QueryTab[] }, tabId: string, execId: string): boolean {
  return s.tabs.some((tab) => tab.id === tabId && tab.runningExecId === execId)
}

const RESULT_BATCH_SIZE = 200

/** Read cached/cursor pages under the tab's existing Stop action. Publish once
    per scroll request or full read so views prepare the accumulated rows once. */
async function readResultPages(
  tabId: string,
  entry: ResultTab,
  execId: string,
  skip: number,
  size: ResultPageSize
): Promise<boolean> {
  const resultId = entry.result.resultId!
  const pageMode = typeof size === 'number' ? undefined : size
  const pageSize = typeof size === 'number' ? size : RESULT_BATCH_SIZE
  const append = pageMode !== undefined && skip > 0
  const documents: unknown[] = append ? (entry.result.data as unknown[]).slice() : []
  const owningTab = (): QueryTab | undefined => useAppStore.getState().tabs.find((tab) =>
    tab.id === tabId && tab.runningExecId === execId &&
    tab.results.some((item) => item.id === entry.id && item.result.resultId === resultId)
  )
  let page: ShellResult | undefined
  let failure: ShellResult | undefined
  let offset = skip
  try {
    do {
      const tab = owningTab()
      if (!tab || tab.stopping) break
      const next = await window.api.shell.page({ resultId, skip: offset, pageSize, execId })
      if (next.kind === 'error') {
        failure = next
        break
      }
      page = next
      if (pageMode) {
        const batch = next.data as unknown[]
        documents.push(...batch)
        offset += batch.length
      }
    } while (pageMode === 'all' && page.truncated)
  } catch (e) {
    failure = { kind: 'error', error: errMessage(e), errorName: 'IPCError', failureKind: 'ipc' }
  }
  const tab = owningTab()
  if (!tab) return false
  const pageReadIssue = failure || (tab.stopping && (!page || page.truncated))
    ? { error: failure && isRunFailure(failure) ? failure.error : undefined }
    : undefined
  const lastPage = page
  useAppStore.setState((state) => patchCurrentExecution(state, tabId, execId, (currentTab) => {
    const current = currentTab.results.find((item) => item.id === entry.id)!
    if (!lastPage) return patchResult(currentTab, entry.id, { pageReadIssue })
    const result = {
      ...current.result, ...lastPage,
      ...(lastPage.totalStatus === 'counting' && current.result.totalStatus !== 'counting'
        ? { totalStatus: current.result.totalStatus, totalCount: current.result.totalCount }
        : {}),
      ...(pageMode && { data: documents, count: documents.length, skip: 0 })
    }
    return patchResult(currentTab, entry.id, {
      result, pageMode, pageReadIssue, skip: pageMode ? 0 : (lastPage.skip ?? skip),
      ...(append ? {} : { foldedLines: {} })
    })
  }))
  const notification = failure && shellFailureNotice(failure, tabId)
  if (notification) useAppStore.getState().notify(notification)
  return !!failure && isRunFailure(failure)
}

/** The tab present at first render (so init can point activeTabId at it). */
const INITIAL_TAB = createTab(newTabId())

/** Concurrent callers share one session attempt instead of opening duplicate
    clients/tunnels for the same Connection. */
const connectionAttempts = new Map<string, { promise: Promise<void>; token: object }>()

// Settings live in a separate BrowserWindow, hence a separate Zustand store.
// BroadcastChannel is the native, dependency-free bridge between same-origin
// renderer windows; the main process remains the persistence authority.
let settingsChannel: BroadcastChannel | null | undefined
let settingsSubscribed = false
let updatesSubscribed = false
let exportProgressSubscribed = false

function getSettingsChannel(): BroadcastChannel | null {
  if (settingsChannel !== undefined) return settingsChannel
  settingsChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('amdm-settings')
  return settingsChannel
}

function subscribeToSettings(): void {
  if (settingsSubscribed) return
  const channel = getSettingsChannel()
  if (!channel) return
  settingsSubscribed = true
  channel.addEventListener('message', (event: MessageEvent<AppSettings>) => {
    const historyLimitChanged = useAppStore.getState().settings.historyLimit !== event.data.historyLimit
    useAppStore.setState({ settings: event.data })
    if (historyLimitChanged) void useAppStore.getState().loadHistory()
  })
}

function subscribeToUpdates(): void {
  if (updatesSubscribed) return
  updatesSubscribed = true
  window.api.updates.onStateChanged((updateState) => {
    useAppStore.setState({ updateState })
  })
}

function subscribeToExportProgress(): void {
  if (exportProgressSubscribed) return
  exportProgressSubscribed = true
  window.api.io.onExportProgress((progress) => {
    useAppStore.setState((state) => ({
      exportProgress: { ...state.exportProgress, [progress.taskId]: progress }
    }))
  })
}

const EMPTY_UPDATE_STATE: UpdateState = {
  available: false,
  automaticallyChecksForUpdates: false,
  phase: 'idle',
  availableVersion: null,
  downloadProgress: null
}

export const useAppStore = create<AppState>((set, get) => ({
  connections: [],
  statuses: {},
  activeConnectionId: null,

  catalogs: {},
  catalogSearchSnapshots: {},
  expandedConnections: new Set(),

  tabs: [INITIAL_TAB],
  activeTabId: INITIAL_TAB.id,

  savedQueries: [],
  history: [],
  fieldCache: {},
  schemaPanels: {},

  settings: DEFAULT_SETTINGS,
  updateState: EMPTY_UPDATE_STATE,

  initializing: true,
  notifications: [],
  exportProgress: {},

  revealCatalog(connId, ancestors) {
    set((s) => {
      if (s.statuses[connId]?.state !== 'connected') return s
      const expandedConnections = new Set(s.expandedConnections).add(connId)
      const catalog = s.catalogs[connId]
      if (!catalog) return { expandedConnections }
      const expanded = new Set(catalog.expanded)
      for (const id of ancestors) expanded.add(id)
      return { expandedConnections, catalogs: { ...s.catalogs, [connId]: { ...catalog, expanded } } }
    })
  },

  // --------------------------------------------------------------------- boot
  async bootstrap() {
    subscribeToExportProgress()
    set({ initializing: true })
    await Promise.all([
      get().loadConnections(),
      get().loadQueries(),
      get().loadHistory(),
      get().loadSettings(),
      get().loadUpdateState()
    ])
    set({ initializing: false })
  },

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
      get().notify(appNotice('error', tr('notify.saveConnectionFailed', { error: errMessage(e) }), 'connection'))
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
    if (result.error && !result.cancelled && result.error !== 'cancelled') get().notify(connectionTransferNotice(result.error, 'export'))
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
    if (result?.error && result.error !== 'cancelled' && !result.needsPassword) get().notify(connectionTransferNotice(result.error, 'preview'))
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
    if (result.error && !result.cancelled && result.error !== 'cancelled') get().notify(connectionTransferNotice(result.error, 'import'))
    if (!result.error && !result.cancelled) {
      set((s) => {
        const replacedIds = new Set(result.replacedIds ?? [])
        if (!replacedIds.size) {
          return { connections: result.connections ?? s.connections, settings: result.settings ?? s.settings }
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
          Object.entries(s.fieldCache).filter(([key]) => !replacedPrefixes.some((prefix) => key.startsWith(prefix)))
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
        appNotice('success', tr('connectionTransfer.importSuccess', { count: result.count ?? 0 }), 'connection')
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
        const { [id]: _removedCatalog, ...catalogs } = s.catalogs
        const { [id]: _removedSnapshot, ...catalogSearchSnapshots } = s.catalogSearchSnapshots
        const { [id]: _removedStatus, ...statuses } = s.statuses
        const expandedConnections = new Set(s.expandedConnections)
        expandedConnections.delete(id)
        const tabs = s.tabs.map((tab) => (tab.connectionId === id ? { ...tab, connectionId: null } : tab))
        return {
          catalogs,
          schemaPanels: releaseSchemaPanels(s.schemaPanels, id),
          catalogSearchSnapshots,
          statuses,
          tabs,
          expandedConnections,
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

  async testConnection(input) {
    try {
      return await window.api.connections.test(input)
    } catch (e) {
      const error = errMessage(e)
      get().notify(appNotice('error', tr('notify.testConnectionFailed'), 'connection', 'connection:test', error))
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
      get().notify(appNotice('error', tr('notify.buildUriFailed', { error: errMessage(e) }), 'connection'))
      return null
    }
  },

  async pickFile(opts) {
    try {
      return await window.api.dialog.openFile(opts)
    } catch (e) {
      get().notify(appNotice('error', tr('notify.pickFileFailed', { error: errMessage(e) }), 'io', 'dialog:openFile'))
      return null
    }
  },

  async diagnoseConnection(input, scope) {
    try {
      return await window.api.connections.diagnose(input, scope)
    } catch (e) {
      get().notify(appNotice('error', tr('notify.diagnoseFailed', { error: errMessage(e) }), 'connection'))
      return []
    }
  },

  // ------------------------------------------------------------------- session
  async connect(id) {
    const pending = connectionAttempts.get(id)
    if (pending && get().statuses[id]?.state === 'connecting') return pending.promise

    const token = {}
    const attempt = (async (): Promise<void> => {
      set((s) => {
        const { [id]: _removed, ...catalogs } = s.catalogs
        const expandedConnections = new Set(s.expandedConnections)
        expandedConnections.delete(id)
        return {
          statuses: { ...s.statuses, [id]: { id, state: 'connecting' } },
          catalogs,
          catalogSearchSnapshots: _removed
            ? { ...s.catalogSearchSnapshots, [id]: catalogSearchSnapshot(_removed) }
            : s.catalogSearchSnapshots,
          expandedConnections
        }
      })
      try {
        const status = await window.api.session.connect(id)
        // A disconnect or newer retry may have won while this call was pending.
        if (connectionAttempts.get(id)?.token !== token || get().statuses[id]?.state !== 'connecting') return
        set((s) => {
          // Auto-expand the connection in the explorer so its databases appear.
          const expandedConnections = new Set(s.expandedConnections)
          if (status.state === 'connected') expandedConnections.add(id)
          const { [id]: _snapshot, ...remainingSnapshots } = s.catalogSearchSnapshots
          return {
            statuses: { ...s.statuses, [id]: status },
            catalogs: status.state === 'connected' ? { ...s.catalogs, [id]: emptyCatalog() } : s.catalogs,
            catalogSearchSnapshots: status.state === 'connected' ? remainingSnapshots : s.catalogSearchSnapshots,
            expandedConnections
          }
        })
        const statusKey = `connection:${id}:status`
        if (status.state === 'error') {
          get().notify(
            appNotice(
              'error',
              status.failureKind === 'timeout' ? tr('notify.connectTimeout') : tr('notify.connectFailedTitle'),
              'connection',
              statusKey,
              status.error ?? tr('notify.unknown')
            )
          )
        } else if (
          status.state === 'connected' &&
          get().notifications.some(
            (notification) => notification.dedupeKey === statusKey && notification.variant === 'error'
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
              getActiveTab(s).activeDatabase ? {} : { tabs: patchTab(s.tabs, s.activeTabId, { activeDatabase: db }) }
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
        if (connectionAttempts.get(id)?.token !== token || get().statuses[id]?.state !== 'connecting') return
        const error = errMessage(e)
        set((s) => ({
          statuses: { ...s.statuses, [id]: { id, state: 'error', error, failureKind: 'ipc' } }
        }))
        get().notify(
          appNotice('error', tr('notify.connectFailedTitle'), 'connection', `connection:${id}:status`, error)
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
    set((s) => {
      const { [id]: _removed, ...catalogs } = s.catalogs
      const expandedConnections = new Set(s.expandedConnections)
      expandedConnections.delete(id)
      return {
        statuses: { ...s.statuses, [id]: { id, state: 'disconnected' } },
        schemaPanels: releaseSchemaPanels(s.schemaPanels, id),
        catalogs,
        catalogSearchSnapshots: _removed
          ? { ...s.catalogSearchSnapshots, [id]: catalogSearchSnapshot(_removed) }
          : s.catalogSearchSnapshots,
        expandedConnections
      }
    })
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
      ...(status.state === 'disconnected' || status.state === 'error'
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
  },

  setActiveConnection(id) {
    if (id === null) {
      set({ activeConnectionId: null })
      return
    }
    set((s) => {
      const active = getActiveTab(s)
      if (active.connectionId === id) return { activeConnectionId: id }
      const existing = s.tabs.find((tab) => tab.connectionId === id)
      if (existing) return { activeConnectionId: id, activeTabId: existing.id }
      if (active.connectionId === null && active.pristine && active.results.length === 0) {
        return {
          activeConnectionId: id,
          tabs: patchTab(s.tabs, active.id, { connectionId: id })
        }
      }
      const tab = createTab(newTabId(), { connectionId: id })
      return { activeConnectionId: id, tabs: [...s.tabs, tab], activeTabId: tab.id }
    })
  },

  toggleConnectionExpanded(id) {
    set((s) => {
      const expandedConnections = new Set(s.expandedConnections)
      if (expandedConnections.has(id)) expandedConnections.delete(id)
      else expandedConnections.add(id)
      return { expandedConnections }
    })
  },

  // ------------------------------------------------------------------- catalog
  async toggleNode(connId, nodeId, kind, payload) {
    const cat = get().catalogs[connId] ?? emptyCatalog()
    const wasExpanded = cat.expanded.has(nodeId)

    // Collapse: just toggle off, keep cached children.
    if (wasExpanded) {
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        const expanded = new Set(c.expanded)
        expanded.delete(nodeId)
        return { catalogs: { ...s.catalogs, [connId]: { ...c, expanded } } }
      })
      return
    }

    // Expand: mark expanded, then lazily load children if not already cached.
    set((s) => {
      const c = s.catalogs[connId] ?? emptyCatalog()
      const expanded = new Set(c.expanded)
      expanded.add(nodeId)
      return { catalogs: { ...s.catalogs, [connId]: { ...c, expanded } } }
    })

    if (kind === 'database' && payload.db) {
      if (get().catalogs[connId]?.collections[payload.db] === undefined) {
        await get().loadCollections(connId, payload.db)
      }
    } else if (kind === 'collection' && payload.db && payload.coll) {
      const db = payload.db
      const coll = payload.coll
      const collection = get().catalogs[connId]?.collections[db]?.find((item) => item.name === coll)
      if (
        collection &&
        collection.type !== 'view' &&
        collection.estimatedCount === undefined &&
        !get().catalogs[connId]?.loading.has(nodeId)
      ) {
        void get().refreshCollection(connId, db, coll)
      }
    } else if (kind === 'indexes' && payload.db && payload.coll) {
      const key = `${payload.db}/${payload.coll}`
      const cat = get().catalogs[connId]
      if (cat?.indexes[key] === undefined && !cat.loading.has(`${connId}:coll:${key}`)) {
        await get().loadIndexes(connId, payload.db, payload.coll)
      }
    } else if (kind === 'users' && payload.db) {
      if (get().catalogs[connId]?.users[payload.db] === undefined) {
        await get().loadUsers(connId, payload.db)
      }
    }
  },

  async loadDatabases(connId) {
    const nodeId = `${connId}:databases`
    set((s) => withLoading(s, connId, nodeId, true))
    const owner = get().catalogs[connId].owner
    const ownsRequest = (): boolean => !!get().catalogs[connId] && get().catalogs[connId].owner === owner
    try {
      const databases = await window.api.catalog.databases(connId)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return { catalogs: { ...s.catalogs, [connId]: { ...c, databases } } }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadDatabasesFailed', { error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:databases`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async loadCollections(connId, db) {
    const nodeId = `${connId}:db:${db}`
    set((s) => withLoading(s, connId, nodeId, true))
    const owner = get().catalogs[connId].owner
    const ownsRequest = (): boolean => !!get().catalogs[connId] && get().catalogs[connId].owner === owner
    try {
      const collections = await window.api.catalog.collections(connId, db)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return {
          catalogs: {
            ...s.catalogs,
            [connId]: { ...c, collections: { ...c.collections, [db]: collections } }
          }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadCollectionsFailed', { db, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:collections`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async dropCollection(connId, db, coll) {
    const nodeId = `${connId}:coll:${db}/${coll}`
    if (get().catalogs[connId]?.loading.has(nodeId)) return
    set((s) => withLoading(s, connId, nodeId, true))
    try {
      await window.api.catalog.dropCollection(connId, db, coll)
      set((s) => {
        const fieldCache = { ...s.fieldCache }
        delete fieldCache[`${connId}:${db}.${coll}`]
        const schemaPanels = { ...s.schemaPanels }
        delete schemaPanels[schemaPanelKey({ connectionId: connId, database: db, collection: coll })]
        const catalog = s.catalogs[connId]
        if (!catalog) return { fieldCache, schemaPanels }
        const indexes = { ...catalog.indexes }
        delete indexes[`${db}/${coll}`]
        const expanded = new Set(catalog.expanded)
        expanded.delete(nodeId)
        expanded.delete(`${connId}:idx:${db}/${coll}`)
        return {
          fieldCache,
          schemaPanels,
          catalogs: {
            ...s.catalogs,
            [connId]: {
              ...catalog,
              collections: {
                ...catalog.collections,
                [db]: catalog.collections[db]?.filter((collection) => collection.name !== coll)
              },
              indexes,
              expanded
            }
          }
        }
      })
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.dropCollectionFailed', { target: `${db}.${coll}`, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:${coll}:drop`
        )
      )
    } finally {
      set((s) => (s.catalogs[connId] ? withLoading(s, connId, nodeId, false) : s))
    }
  },

  async refreshCollection(connId, db, coll) {
    const nodeId = `${connId}:coll:${db}/${coll}`
    const catalog = get().catalogs[connId]
    const collection = catalog?.collections[db]?.find((item) => item.name === coll)
    if (!collection || collection.type === 'view' || catalog.loading.has(nodeId)) return

    set((s) => withLoading(s, connId, nodeId, true))
    try {
      const [estimatedCount, indexes] = await Promise.all([
        window.api.catalog.collectionCount(connId, db, coll),
        window.api.catalog.indexes(connId, db, coll)
      ])
      set((s) => {
        const c = s.catalogs[connId]
        const collections = c?.collections[db]
        if (!c || !collections?.includes(collection)) return {}
        return {
          catalogs: {
            ...s.catalogs,
            [connId]: {
              ...c,
              collections: {
                ...c.collections,
                [db]: collections.map((item) => (item.name === coll ? { ...item, estimatedCount } : item))
              },
              indexes: { ...c.indexes, [`${db}/${coll}`]: indexes }
            }
          }
        }
      })
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.refreshFailed', { error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:${coll}:refresh`
        )
      )
    } finally {
      set((s) => (s.catalogs[connId] ? withLoading(s, connId, nodeId, false) : {}))
    }
  },

  async loadIndexes(connId, db, coll) {
    const key = `${db}/${coll}`
    const nodeId = `${connId}:idx:${key}`
    set((s) => withLoading(s, connId, nodeId, true))
    const owner = get().catalogs[connId].owner
    const ownsRequest = (): boolean => !!get().catalogs[connId] && get().catalogs[connId].owner === owner
    try {
      const indexes = await window.api.catalog.indexes(connId, db, coll)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return {
          catalogs: {
            ...s.catalogs,
            [connId]: { ...c, indexes: { ...c.indexes, [key]: indexes } }
          }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadIndexesFailed', { key, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${key}:indexes`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  async loadUsers(connId, db) {
    const nodeId = `${connId}:users:${db}`
    set((s) => withLoading(s, connId, nodeId, true))
    const owner = get().catalogs[connId].owner
    const ownsRequest = (): boolean => !!get().catalogs[connId] && get().catalogs[connId].owner === owner
    try {
      const users = await window.api.catalog.users(connId, db)
      if (!ownsRequest()) return
      set((s) => {
        const c = s.catalogs[connId] ?? emptyCatalog()
        return {
          catalogs: { ...s.catalogs, [connId]: { ...c, users: { ...c.users, [db]: users } } }
        }
      })
    } catch (e) {
      if (!ownsRequest()) return
      get().notify(
        appNotice(
          'error',
          tr('notify.loadUsersFailed', { db, error: errMessage(e) }),
          'catalog',
          `catalog:${connId}:${db}:users`
        )
      )
    } finally {
      if (ownsRequest()) set((s) => withLoading(s, connId, nodeId, false))
    }
  },

  // ---------------------------------------------------------------------- tabs
  newTab(afterId) {
    set((s) => {
      const index = afterId ? s.tabs.findIndex((item) => item.id === afterId) : -1
      const connectionId = index < 0 ? s.activeConnectionId : s.tabs[index].connectionId
      const tab = createTab(newTabId(), { connectionId })
      const tabs = [...s.tabs]
      tabs.splice(index < 0 ? tabs.length : index + 1, 0, tab)
      return { tabs, activeTabId: tab.id, activeConnectionId: connectionId }
    })
  },

  duplicateTab(id) {
    set((s) => {
      const index = s.tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return s
      const source = s.tabs[index]
      const tab = createTab(newTabId(), {
        connectionId: source.connectionId,
        activeDatabase: source.activeDatabase,
        code: source.code,
        pristine: !source.code.trim()
      })
      const tabs = [...s.tabs]
      tabs.splice(index + 1, 0, tab)
      return { tabs, activeTabId: tab.id, activeConnectionId: tab.connectionId }
    })
  },

  setActiveTab(id) {
    set((s) => {
      const tab = s.tabs.find((item) => item.id === id)
      return tab ? { activeTabId: id, activeConnectionId: tab.connectionId } : {}
    })
  },

  moveQueryTab(sourceId, targetId) {
    set((s) => {
      const tabs = moveTab(s.tabs, sourceId, targetId)
      return tabs === s.tabs ? s : { tabs }
    })
  },

  closeTab(id) {
    get().closeTabs([id])
  },

  closeTabs(ids) {
    const closingIds = new Set(ids)
    for (const tab of get().tabs) {
      if (closingIds.has(tab.id) && tab.runningExecId) {
        void window.api.shell.abort(tab.runningExecId).catch(() => {})
      }
    }
    set((s) => {
      const remaining = s.tabs.filter((t) => !closingIds.has(t.id))
      if (remaining.length === s.tabs.length) return s
      if (remaining.length === 0) {
        const fresh = createTab(newTabId(), { connectionId: s.activeConnectionId })
        return { tabs: [fresh], activeTabId: fresh.id }
      }
      const activeIndex = s.tabs.findIndex((tab) => tab.id === s.activeTabId)
      const leftNeighbor = s.tabs.slice(0, activeIndex).reverse().find((tab) => !closingIds.has(tab.id))
      const nextActive = remaining.some((tab) => tab.id === s.activeTabId)
        ? s.activeTabId
        : (leftNeighbor?.id ?? remaining[0].id)
      const activeConnectionId = remaining.find((tab) => tab.id === nextActive)?.connectionId ?? null
      return { tabs: remaining, activeTabId: nextActive, activeConnectionId }
    })
  },

  // --------------------------------------------------------------- result tabs
  setActiveResultTab(id, queryTabId) {
    set((s) => {
      const tabId = queryTabId ?? s.activeTabId
      const tab = s.tabs.find((item) => item.id === tabId)
      if (!tab) return s
      return {
        tabs: patchTab(s.tabs, tabId, { activeResultId: id }),
        ...(queryTabId ? { activeTabId: tabId, activeConnectionId: tab.connectionId } : {})
      }
    })
  },

  moveResultTab(sourceId, targetId) {
    set((s) => {
      const tab = getActiveTab(s)
      const results = moveTab(tab.results, sourceId, targetId)
      return results === tab.results ? s : { tabs: patchTab(s.tabs, tab.id, { results }) }
    })
  },

  closeResultTab(id) {
    set((s) => patchTabResults(s, s.activeTabId, (t) => closeResult(t, id)))
  },

  setResultTabPinned(id, pinned) {
    set((s) => patchTabResults(s, s.activeTabId, (t) => patchResult(t, id, { pinned })))
  },

  // --------------------------------------------------------------------- shell
  // All shell actions read/write the *active* tab. Async runs capture their
  // tab id up front and patch THAT tab on completion, so switching tabs (or
  // running another) mid-flight stays correct and tabs run independently.
  setCode(code) {
    // Only real user edits reach here (the editor skips external value syncs),
    // so typing permanently marks the tab as holding user work.
    set((s) => ({
      tabs: patchTab(s.tabs, s.activeTabId, { code, pristine: false })
    }))
  },

  // Pretty-print the editor's JS with Prettier (lazy-loaded). A syntax error
  // surfaces through the notification queue rather than throwing into UI.
  async formatCode() {
    const tab = getActiveTab(get())
    const code = tab.code
    if (!code.trim()) return
    try {
      const { formatJs } = await import('@renderer/lib/formatJs')
      const formatted = await formatJs(code)
      if (formatted !== code) set((s) => ({ tabs: patchTab(s.tabs, tab.id, { code: formatted }) }))
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.formatFailed', { error: errMessage(e) }), 'query', `query:${tab.id}:format`)
      )
    }
  },

  setActiveDatabase(db) {
    set((s) => ({ tabs: patchTab(s.tabs, s.activeTabId, { activeDatabase: db }) }))
    // Warm the new db's collection names for `db.` completion (skip if cached).
    const connId = getActiveTab(get()).connectionId
    if (connId && db && get().catalogs[connId]?.collections[db] === undefined) {
      void get().loadCollections(connId, db)
    }
  },

  setResultView(view) {
    set((s) => {
      const tab = getActiveTab(s)
      if (!tab.activeResultId) return s
      return { tabs: patchTab(s.tabs, tab.id, patchResult(tab, tab.activeResultId, { resultView: view })) }
    })
  },

  setResultChartConfig(config) {
    set((s) => {
      const tab = getActiveTab(s)
      if (!tab.activeResultId) return s
      return { tabs: patchTab(s.tabs, tab.id, patchResult(tab, tab.activeResultId, { chartConfig: config })) }
    })
  },

  setResultFoldedLines(view, lines) {
    set((s) => {
      const tab = getActiveTab(s)
      const result = activeResult(tab)
      if (!result) return s
      return {
        tabs: patchTab(s.tabs, tab.id, patchResult(tab, result.id, {
          foldedLines: { ...result.foldedLines, [view]: lines }
        }))
      }
    })
  },

  setVisibleFields(fields) {
    set((s) => ({ tabs: patchTab(s.tabs, s.activeTabId, {
      visibleFields: fields,
      results: getActiveTab(s).results.map((result) => ({
        ...result,
        foldedLines: { ...result.foldedLines, json: undefined }
      }))
    }) }))
  },

  setTableColumnWidths(resultId, widths) {
    set((s) => {
      const tab = getActiveTab(s)
      if (tab.activeResultId !== resultId) return s
      return { tabs: patchTab(s.tabs, tab.id, patchResult(tab, resultId, { tableColumnWidths: widths })) }
    })
  },

  setTableColumnOrder(order) {
    set((s) => ({ tabs: patchTab(s.tabs, s.activeTabId, { tableColumnOrder: order }) }))
  },

  browseCollection(db, coll) {
    const seed = `${dbCollRef(coll)}.find({}).sort({ _id: -1 }).limit(100)`
    let shouldRun = false
    set((s) => {
      const connectionId = getActiveTab(s).connectionId
      if (!connectionId) return {}
      const { focusId, reuseId } = pickFillTarget(s.tabs, s.activeTabId, {
        connectionId,
        database: db,
        code: seed
      })
      if (focusId) return { activeTabId: focusId }
      shouldRun = true
      if (reuseId) return { tabs: patchTab(s.tabs, reuseId, { activeDatabase: db, code: seed }) }
      const tab = createTab(newTabId(), { connectionId, activeDatabase: db, code: seed })
      return { tabs: [...s.tabs, tab], activeTabId: tab.id }
    })
    if (shouldRun) void get().runShell()
  },

  inspectIndex(db, coll, indexName) {
    const code = indexDetailsQuery(coll, indexName)
    let shouldRun = false
    set((s) => {
      const connectionId = getActiveTab(s).connectionId
      if (!connectionId) return {}
      const { focusId, reuseId } = pickFillTarget(s.tabs, s.activeTabId, {
        connectionId,
        database: db,
        code
      })
      if (focusId) return { activeTabId: focusId }
      shouldRun = true
      if (reuseId) return { tabs: patchTab(s.tabs, reuseId, { activeDatabase: db, code }) }
      const tab = createTab(newTabId(), { connectionId, activeDatabase: db, code })
      return { tabs: [...s.tabs, tab], activeTabId: tab.id }
    })
    if (shouldRun) void get().runShell()
  },

  async runShell(codeOverride) {
    const tab = getActiveTab(get())
    const connectionId = tab.connectionId
    const tabId = tab.id
    const code = codeOverride ?? tab.code
    if (!connectionId) {
      get().notify(appNotice('warn', tr('notify.noActiveConnection'), 'query', 'query:noConnection'))
      return
    }
    if (!code.trim()) return
    const database = tab.activeDatabase || 'test'
    const { queryLimit, queryTimeoutMS: timeoutMS } = get().settings
    const pageMode = typeof queryLimit === 'number' ? undefined : queryLimit
    const pageSize = typeof queryLimit === 'number' ? queryLimit : RESULT_BATCH_SIZE
    const execId = newExecId()
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, {
        running: true,
        stopping: false,
        runFailed: false,
        runningExecId: execId
      })
    }))
    const query = { connectionId, database, code }
    let runFailed = false
    try {
      // A fresh run always starts at page 0 and lands in a NEW result tab, so
      // earlier results stay around for side-by-side comparison.
      const result = await window.api.shell.execute({ ...query, pageSize, timeoutMS, execId })
      runFailed = isRunFailure(result)
      if (!ownsExecution(get(), tabId, execId)) {
        if (result.resultId) void window.api.shell.release(result.resultId)
        return
      }
      set((s) => appendExecutionResult(s, tabId, execId, result, query, pageMode))
      updateResultTotal(tabId, result)
      const notification = shellFailureNotice(result, tabId)
      if (notification && ownsExecution(get(), tabId, execId)) get().notify(notification)
      if (result.historySaveFailed) {
        get().notify(appNotice('warn', tr('notify.saveHistoryFailed'), 'query', 'history:save'))
      }
      // `use <db>` REPL command: switch only the tab that still owns this run.
      const nextDatabase = result.useDatabase
      if (nextDatabase && ownsExecution(get(), tabId, execId)) {
        set((s) => patchCurrentExecution(s, tabId, execId, () => ({ activeDatabase: nextDatabase })))
        if (get().catalogs[connectionId]?.collections[nextDatabase] === undefined) {
          void get().loadCollections(connectionId, nextDatabase)
        }
      }
      if (pageMode === 'all' && result.resultId && result.truncated) {
        const entry = get().tabs.find((item) => item.id === tabId)?.results.find((item) => item.result === result)
        if (entry) runFailed = await readResultPages(tabId, entry, execId, result.count ?? 0, pageMode)
      }
    } catch (e) {
      runFailed = true
      const result: ShellResult = {
        kind: 'error',
        error: errMessage(e),
        errorName: 'IPCError',
        failureKind: 'ipc'
      }
      set((s) => appendExecutionResult(s, tabId, execId, result, query))
      if (ownsExecution(get(), tabId, execId)) get().notify(shellFailureNotice(result, tabId)!)
    } finally {
      set((s) =>
        patchCurrentExecution(s, tabId, execId, () => ({
          running: false,
          stopping: false,
          runFailed,
          runningExecId: null
        }))
      )
    }
    void get().loadHistory()
  },

  async stopShell() {
    const tab = getActiveTab(get())
    const execId = tab.runningExecId
    if (!execId || tab.stopping) return
    set((s) => ({ tabs: patchTab(s.tabs, tab.id, { stopping: true }) }))
    // Best-effort: the run's own `finally` clears the spinner even if abort
    // races past it (the run already finished).
    try {
      await window.api.shell.abort(execId)
    } catch (e) {
      set((s) => {
        const current = s.tabs.find((t) => t.id === tab.id)
        return current?.runningExecId === execId ? { tabs: patchTab(s.tabs, tab.id, { stopping: false }) } : {}
      })
      get().notify(appNotice('error', tr('notify.stopQueryFailed'), 'query', `query:${tab.id}:stop`, errMessage(e)))
    }
  },

  async loadPage(skip, requestedPageSize) {
    const tab = getActiveTab(get())
    const tabId = tab.id
    const rt = activeResult(tab)
    if (!rt?.result.resultId || tab.running || skip < 0) return
    const pageSize = requestedPageSize ?? rt.pageMode ?? rt.result.pageSize ?? DEFAULT_SETTINGS.queryLimit
    const execId = newExecId()
    const pendingPageMode = typeof requestedPageSize === 'string' ? requestedPageSize : undefined
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, {
        running: true, stopping: false, runFailed: false, runningExecId: execId,
        ...(pendingPageMode && patchResult(tab, rt.id, { pendingPageMode }))
      })
    }))
    let runFailed = false
    try {
      runFailed = await readResultPages(tabId, rt, execId, skip, pageSize)
    } finally {
      set((s) => patchCurrentExecution(s, tabId, execId, (current) => ({
        running: false, stopping: false, runFailed, runningExecId: null,
        ...(pendingPageMode && patchResult(current, rt.id, { pendingPageMode: undefined }))
      })))
    }
  },

  async loadMoreResult(resultTabId) {
    const entry = getActiveResult(get())
    if (entry?.id !== resultTabId || entry.pageMode !== 'scroll' || !entry.result.truncated) return
    await get().loadPage(entry.result.count ?? 0)
  },

  async setResultPageSize(size) {
    const pageSize = typeof size === 'number' ? Math.min(2000, Math.max(1, Math.floor(size) || 1)) : size
    await Promise.all([
      get().loadPage(0, pageSize),
      pageSize !== get().settings.queryLimit ? get().updateSettings({ queryLimit: pageSize }) : undefined
    ])
  },

  async runExplain() {
    const tab = getActiveTab(get())
    const connectionId = tab.connectionId
    const tabId = tab.id
    const code = tab.code
    if (!connectionId) {
      get().notify(appNotice('warn', tr('notify.noActiveConnection'), 'query', 'query:noConnection'))
      return
    }
    if (!code.trim()) return
    const database = tab.activeDatabase || 'test'
    const timeoutMS = get().settings.queryTimeoutMS
    const execId = newExecId()
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, {
        running: true,
        stopping: false,
        runFailed: false,
        runningExecId: execId
      })
    }))
    const query = { connectionId, database, code }
    let runFailed = false
    try {
      const result = await window.api.shell.execute({ ...query, timeoutMS, explain: true, execId })
      runFailed = isRunFailure(result)
      if (!ownsExecution(get(), tabId, execId)) {
        if (result.resultId) void window.api.shell.release(result.resultId)
        return
      }
      set((s) => appendExecutionResult(s, tabId, execId, result, query))
      updateResultTotal(tabId, result)
      const notification = shellFailureNotice(result, tabId)
      if (notification && ownsExecution(get(), tabId, execId)) get().notify(notification)
      if (result.historySaveFailed) {
        get().notify(appNotice('warn', tr('notify.saveHistoryFailed'), 'query', 'history:save'))
      }
    } catch (e) {
      runFailed = true
      const result: ShellResult = {
        kind: 'error',
        error: errMessage(e),
        errorName: 'IPCError',
        failureKind: 'ipc'
      }
      set((s) => appendExecutionResult(s, tabId, execId, result, query))
      if (ownsExecution(get(), tabId, execId)) get().notify(shellFailureNotice(result, tabId)!)
    } finally {
      set((s) =>
        patchCurrentExecution(s, tabId, execId, () => ({
          running: false,
          stopping: false,
          runFailed,
          runningExecId: null
        }))
      )
    }
    void get().loadHistory()
  },

  async refreshResult() {
    const tab = getActiveTab(get())
    const tabId = tab.id
    const rt = activeResult(tab)
    if (!rt?.query) return
    const resultId = rt.id
    const size = rt.pageMode ?? rt.result.pageSize ?? get().settings.queryLimit
    const pageMode = typeof size === 'number' ? undefined : size
    const pageSize = typeof size === 'number' ? size : RESULT_BATCH_SIZE
    const timeoutMS = get().settings.queryTimeoutMS
    const execId = newExecId()
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, {
        running: true,
        stopping: false,
        runFailed: false,
        runningExecId: execId
      })
    }))
    let runFailed = false
    try {
      // Refresh is an explicit new execution. Display size stays with this result.
      const result = await window.api.shell.execute({
        ...rt.query,
        pageSize,
        timeoutMS,
        execId
      })
      runFailed = isRunFailure(result)
      if (!ownsExecution(get(), tabId, execId) || !get().tabs.find((t) => t.id === tabId)?.results.some((r) => r.id === resultId)) {
        if (result.resultId) void window.api.shell.release(result.resultId)
        return
      }
      set((s) =>
        patchCurrentExecution(s, tabId, execId, (t) =>
          patchResult(t, resultId, { result, pageMode, pageReadIssue: undefined, executedAt: Date.now(), skip: 0, foldedLines: {} })
        )
      )
      updateResultTotal(tabId, result)
      const notification = shellFailureNotice(result, tabId)
      if (notification && ownsExecution(get(), tabId, execId)) get().notify(notification)
      if (result.historySaveFailed) {
        get().notify(appNotice('warn', tr('notify.saveHistoryFailed'), 'query', 'history:save'))
      }
      if (pageMode === 'all' && result.resultId && result.truncated) {
        runFailed = await readResultPages(tabId, { ...rt, result }, execId, result.count ?? 0, pageMode)
      }
    } catch (e) {
      runFailed = true
      const result: ShellResult = {
        kind: 'error',
        error: errMessage(e),
        errorName: 'IPCError',
        failureKind: 'ipc'
      }
      set((s) =>
        patchCurrentExecution(s, tabId, execId, (t) =>
          patchResult(t, resultId, { result, executedAt: Date.now(), skip: 0, foldedLines: {} })
        )
      )
      if (ownsExecution(get(), tabId, execId)) get().notify(shellFailureNotice(result, tabId)!)
    } finally {
      set((s) =>
        patchCurrentExecution(s, tabId, execId, () => ({
          running: false,
          stopping: false,
          runFailed,
          runningExecId: null
        }))
      )
    }
  },

  notify(input) {
    set((state) => ({
      notifications: enqueueNotification(state.notifications, input, {
        id: randomUuid(),
        now: Date.now()
      })
    }))
  },

  dismissNotification(id) {
    set((state) => ({ notifications: removeNotification(state.notifications, id) }))
  },

  clearNotifications() {
    set({ notifications: [] })
  },

  // ----------------------------------------------------- saved queries + history
  async loadQueries() {
    try {
      set({ savedQueries: await window.api.queries.list() })
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.loadSavedQueriesFailed', { error: errMessage(e) }), 'system', 'queries:load')
      )
    }
  },

  async saveQuery(input) {
    try {
      const saved = await window.api.queries.save(input)
      await get().loadQueries()
      get().notify(appNotice('success', tr('notify.saveQuerySuccess', { name: saved.name }), 'query'))
      return saved
    } catch (e) {
      get().notify(appNotice('error', tr('notify.saveQueryFailed', { error: errMessage(e) }), 'query'))
      return null
    }
  },

  async deleteQuery(id) {
    try {
      await window.api.queries.delete(id)
      await get().loadQueries()
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.deleteQueryFailed', { error: errMessage(e) }), 'query', `query:${id}:delete`)
      )
    }
  },

  async loadHistory() {
    try {
      set({ history: await window.api.history.list() })
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.loadHistoryFailed', { error: errMessage(e) }), 'system', 'history:load')
      )
    }
  },

  async clearHistory() {
    try {
      await window.api.history.clear()
      set({ history: [] })
    } catch (e) {
      get().notify(appNotice('error', tr('notify.clearHistoryFailed', { error: errMessage(e) }), 'system'))
    }
  },

  applyQuery(code, database, connectionId) {
    // Never auto-run. Loads land like browse seeds: refill
    // the active tab while it's pristine, else open a tab of their own —
    // loading a query must not clobber code the user wrote.
    const targetConnectionId = connectionId ?? get().activeConnectionId
    if (!targetConnectionId) {
      get().notify(appNotice('warn', tr('notify.noActiveConnection'), 'query', 'query:noConnection'))
      return
    }
    set((s) => {
      const active = getActiveTab(s)
      const targetTab =
        active.connectionId === targetConnectionId
          ? active
          : s.tabs.find((tab) => tab.connectionId === targetConnectionId)
      const activeDatabase = database || targetTab?.activeDatabase || ''
      const match = { connectionId: targetConnectionId, database: activeDatabase, code }
      const { focusId, reuseId } = pickFillTarget(s.tabs, targetTab?.id ?? s.activeTabId, match)
      if (focusId) {
        return { activeConnectionId: targetConnectionId, activeTabId: focusId }
      }
      if (reuseId) {
        return {
          activeConnectionId: targetConnectionId,
          activeTabId: reuseId,
          tabs: patchTab(s.tabs, reuseId, {
            connectionId: targetConnectionId,
            code,
            activeDatabase
          })
        }
      }
      const tab = createTab(newTabId(), {
        connectionId: targetConnectionId,
        code,
        activeDatabase
      })
      return {
        activeConnectionId: targetConnectionId,
        tabs: [...s.tabs, tab],
        activeTabId: tab.id
      }
    })
  },

  // ---------------------------------------------------------------- autocomplete
  async sampleFields(connId, db, coll) {
    const key = `${connId}:${db}.${coll}`
    const cached = get().fieldCache[key]
    if (cached) return cached
    try {
      const fields = await window.api.catalog.sampleFields(connId, db, coll)
      set((s) => ({ fieldCache: { ...s.fieldCache, [key]: fields } }))
      return fields
    } catch {
      return []
    }
  },

  getFields(connId, db, coll) {
    return get().fieldCache[`${connId}:${db}.${coll}`] ?? []
  },

  // -------------------------------------------------------------- Schema model
  updateSchemaPanel(target, patch) {
    set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, patch) }))
  },

  async loadSchemaModel(target) {
    const key = schemaPanelKey(target)
    const cached = get().schemaPanels[key]
    if (cached?.model !== undefined) return cached.model
    set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { error: null }) }))
    const owner = get().schemaPanels[key].owner
    try {
      const model = await window.api.schemas.get(target)
      if (get().schemaPanels[key]?.owner !== owner) return null
      // An explicit analysis may have completed while the local snapshot was loading.
      if (get().schemaPanels[key].model !== undefined) return get().schemaPanels[key].model ?? null
      set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { model }) }))
      return model
    } catch (e) {
      if (get().schemaPanels[key]?.owner !== owner) return null
      set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { error: errMessage(e) }) }))
      get().notify(
        appNotice('error', tr('notify.loadSchemaFailed', { error: errMessage(e) }), 'document', 'schema:load')
      )
      return null
    }
  },

  analyzeSchema(target) {
    const key = schemaPanelKey(target)
    const pending = get().schemaPanels[key]?.analysisRequest
    if (pending) return pending
    set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { analyzing: true, error: null }) }))
    const owner = get().schemaPanels[key].owner
    const analysisRequest = Promise.resolve().then(async () => {
      try {
        let model: SchemaModel | null = null
        for (const size of SCHEMA_SAMPLE_SIZES) {
          if (get().schemaPanels[key]?.owner !== owner) return null
          model = await window.api.schemas.analyze(target, size)
          if (get().schemaPanels[key]?.owner !== owner) return null
          set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { model }) }))
          if (model.analysis.sampleSize < size) break
        }
        return model
      } catch (e) {
        if (get().schemaPanels[key]?.owner !== owner) return null
        set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { error: errMessage(e) }) }))
        get().notify(appNotice('error', tr('notify.analyzeSchemaFailed', { error: errMessage(e) }), 'document'))
        return null
      } finally {
        if (get().schemaPanels[key]?.owner === owner) {
          set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { analyzing: false, analysisRequest: undefined }) }))
        }
      }
    })
    set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { analysisRequest }) }))
    return analysisRequest
  },

  async saveSchemaDraft(target, draft) {
    const key = schemaPanelKey(target)
    const owner = get().schemaPanels[key]?.owner
    try {
      const model = await window.api.schemas.saveDraft(target, draft)
      if (owner && get().schemaPanels[key]?.owner === owner) {
        set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { model }) }))
      }
      get().notify(appNotice('success', tr('notify.schemaSaved'), 'document'))
      return model
    } catch (e) {
      get().notify(appNotice('error', tr('notify.saveSchemaFailed', { error: errMessage(e) }), 'document'))
      return null
    }
  },

  async overwriteSchemaDraft(target) {
    const key = schemaPanelKey(target)
    const owner = get().schemaPanels[key]?.owner
    try {
      const model = await window.api.schemas.overwriteDraft(target)
      if (owner && get().schemaPanels[key]?.owner === owner) {
        set((s) => ({ schemaPanels: patchSchemaPanel(s.schemaPanels, target, { model }) }))
      }
      get().notify(appNotice('success', tr('notify.schemaOverwritten'), 'document'))
      return model
    } catch (e) {
      get().notify(appNotice('error', tr('notify.overwriteSchemaFailed', { error: errMessage(e) }), 'document'))
      return null
    }
  },

  // --------------------------------------------------------- document operations
  async readDocument(req) {
    try {
      return await window.api.docs.read(req)
    } catch (e) {
      return { ok: false, found: false, error: errMessage(e) }
    }
  },

  async cancelDocumentRead(taskId) {
    try {
      return await window.api.docs.cancelRead(taskId)
    } catch {
      return false
    }
  },

  async updateDocument(req) {
    try {
      const res = await window.api.docs.update(req)
      if (res.ok) await get().refreshResult()
      else {
        get().notify(
          appNotice(
            'error',
            tr('notify.updateFailed', { error: res.error ?? tr('notify.unknown') }),
            'document',
            `document:${req.connectionId}:${req.database}:${req.collection}:update`
          )
        )
      }
      return res
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('notify.updateFailed', { error }),
          'document',
          `document:${req.connectionId}:${req.database}:${req.collection}:update`
        )
      )
      return { ok: false, error }
    }
  },

  async setDocumentField(req) {
    try {
      const res = await window.api.docs.setField(req)
      if (res.ok) await get().refreshResult()
      else {
        get().notify(
          appNotice(
            'error',
            tr('notify.updateFailed', { error: res.error ?? tr('notify.unknown') }),
            'document',
            `document:${req.connectionId}:${req.database}:${req.collection}:field:${req.path}`
          )
        )
      }
      return res
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('notify.updateFailed', { error }),
          'document',
          `document:${req.connectionId}:${req.database}:${req.collection}:field:${req.path}`
        )
      )
      return { ok: false, error }
    }
  },

  async deleteDocument(req) {
    try {
      const res = await window.api.docs.delete(req)
      if (res.ok) await get().refreshResult()
      else {
        get().notify(
          appNotice(
            'error',
            tr('notify.deleteFailed', { error: res.error ?? tr('notify.unknown') }),
            'document',
            `document:${req.connectionId}:${req.database}:${req.collection}:delete`
          )
        )
      }
      return res
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('notify.deleteFailed', { error }),
          'document',
          `document:${req.connectionId}:${req.database}:${req.collection}:delete`
        )
      )
      return { ok: false, error }
    }
  },

  // ------------------------------------------------------------- import/export
  async chooseExportDirectory(useDefault = false) {
    try {
      return await window.api.io.chooseExportDirectory(useDefault)
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('io.chooseExportDirectoryFailed', { error: errMessage(e) }),
          'io',
          'export:chooseDirectory'
        )
      )
      return null
    }
  },

  async exportCollection(req) {
    try {
      const res = await window.api.io.export(req)
      if (res.ok && req.format !== get().settings.lastExportFormat) {
        void get().updateSettings({ lastExportFormat: req.format })
      }
      if (!res.ok && !res.cancelled) {
        get().notify(
          appNotice(
            'error',
            tr('notify.exportFailed', { error: res.error ?? tr('notify.unknown') }),
            'io',
            `export:${req.taskId}`
          )
        )
      } else if (res.warning) {
        get().notify(appNotice('warn', tr('notify.exportWarning'), 'io', `export:${req.taskId}:warning`, res.warning))
      }
      return res
    } catch (e) {
      const error = errMessage(e)
      get().notify(appNotice('error', tr('notify.exportFailed', { error }), 'io', `export:${req.taskId}`))
      return { ok: false, error }
    }
  },

  async cancelExport(taskId) {
    try {
      return await window.api.io.cancelExport(taskId)
    } catch (e) {
      get().notify(appNotice('error', tr('notify.cancelExportFailed'), 'io', `export:${taskId}:cancel`, errMessage(e)))
      return false
    }
  },

  async openExportedFile(taskId) {
    try {
      const error = await window.api.io.openExportedFile(taskId)
      if (error) {
        get().notify(appNotice('error', tr('io.openExportedFileFailed', { error }), 'io', `export:${taskId}:open`))
      }
      return error
    } catch (e) {
      const error = errMessage(e)
      get().notify(appNotice('error', tr('io.openExportedFileFailed', { error }), 'io', `export:${taskId}:open`))
      return error
    }
  },

  async revealExportedFile(taskId) {
    try {
      const error = await window.api.io.revealExportedFile(taskId)
      if (error) {
        get().notify(appNotice('error', tr('io.revealExportedFileFailed', { error }), 'io', `export:${taskId}:reveal`))
      }
      return error
    } catch (e) {
      const error = errMessage(e)
      get().notify(appNotice('error', tr('io.revealExportedFileFailed', { error }), 'io', `export:${taskId}:reveal`))
      return error
    }
  },

  clearExportProgress(taskId) {
    set((state) => {
      const { [taskId]: _removed, ...exportProgress } = state.exportProgress
      return { exportProgress }
    })
  },

  async importCollection(req) {
    try {
      const res = await window.api.io.import(req)
      const key = `import:${req.connectionId}:${req.database}:${req.collection}`
      if (!res.ok && !res.cancelled) {
        get().notify(
          appNotice('error', tr('notify.importFailed', { error: res.error ?? tr('notify.unknown') }), 'io', key)
        )
      } else if (res.warning) {
        get().notify(appNotice('warn', tr('notify.importWarning'), 'io', `${key}:warning`, res.warning))
      }
      return res
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('notify.importFailed', { error }),
          'io',
          `import:${req.connectionId}:${req.database}:${req.collection}`
        )
      )
      return { ok: false, error }
    }
  },

  // -------------------------------------------------------------- preferences
  async checkForUpdates() {
    try {
      const started = await window.api.updates.checkForUpdates()
      if (!started) {
        get().notify(appNotice('warn', tr('notify.updateCheckUnavailable'), 'settings', 'updates:unavailable'))
      }
      return started
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.updateCheckFailed', { error: errMessage(e) }), 'settings', 'updates:check')
      )
      return false
    }
  },

  async loadUpdateState() {
    subscribeToUpdates()
    try {
      set({ updateState: await window.api.updates.getState() })
    } catch {
      set({ updateState: EMPTY_UPDATE_STATE })
    }
  },

  async setAutomaticUpdateChecks(enabled) {
    try {
      set({ updateState: await window.api.updates.setAutomaticChecks(enabled) })
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.updateCheckFailed', { error: errMessage(e) }), 'settings', 'updates:automatic')
      )
    }
  },

  async showAvailableUpdate() {
    try {
      const started = await window.api.updates.showAvailableUpdate()
      if (!started) {
        get().notify(appNotice('warn', tr('notify.updateCheckUnavailable'), 'settings', 'updates:unavailable'))
      }
      return started
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.updateDownloadFailed', { error: errMessage(e) }), 'settings', 'updates:show')
      )
      return false
    }
  },

  async cancelUpdateDownload() {
    try {
      return await window.api.updates.cancelDownload()
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.cancelUpdateFailed', { error: errMessage(e) }),
          'settings',
          'updates:cancel'
        )
      )
      return false
    }
  },

  async openSettings() {
    try {
      await window.api.app.openSettings()
    } catch (e) {
      get().notify(appNotice('error', tr('notify.openSettingsFailed'), 'system', 'settings:open', errMessage(e)))
    }
  },

  async loadSettings() {
    subscribeToSettings()
    try {
      const settings = await window.api.settings.get()
      set({ settings })
    } catch (e) {
      get().notify(appNotice('warn', tr('notify.loadSettingsFailed'), 'settings', 'settings:load', errMessage(e)))
    }
  },

  async updateSettings(patch) {
    // Optimistic: apply immediately so the UI reflects the toggle, then persist.
    set((s) => ({ settings: { ...s.settings, ...patch } }))
    try {
      const saved = await window.api.settings.update(patch)
      set({ settings: saved })
      getSettingsChannel()?.postMessage(saved)
    } catch (e) {
      get().notify(
        appNotice('error', tr('notify.saveSettingsFailed', { error: errMessage(e) }), 'settings', 'settings:save')
      )
    }
  }
}))

// Result ownership follows the tab/result lifecycle, including automatic eviction.
useAppStore.subscribe((state, previous) => {
  if (
    state.settings.resultFieldSort !== previous.settings.resultFieldSort ||
    state.settings.resultIdFirst !== previous.settings.resultIdFirst
  ) {
    useAppStore.setState({
      tabs: state.tabs.map((tab) => ({
        ...tab,
        tableColumnOrder: [],
        results: tab.results.map((result) => ({
          ...result,
          foldedLines: { ...result.foldedLines, json: [], console: [] }
        }))
      }))
    })
  }
  if (state.tabs === previous.tabs) return
  for (const tab of previous.tabs) {
    const next = state.tabs.find((item) => item.id === tab.id)
    if (next?.results === tab.results) continue
    for (const result of tab.results) {
      const id = result.result.resultId
      if (id && !next?.results.some((item) => item.result.resultId === id)) {
        void window.api.shell.release(id).catch(() => {})
      }
    }
  }
})

function updateResultTotal(tabId: string, result: ShellResult): void {
  const id = result.resultId
  if (!id || result.totalStatus !== 'counting') return
  void window.api.shell.total(id).then(
    (total) => useAppStore.setState((state) => patchTabResults(state, tabId, (tab) => ({
      results: tab.results.map((item) => item.result.resultId === id && item.result.totalStatus === 'counting'
        ? { ...item, result: { ...item.result, ...total } }
        : item)
    }))),
    () => useAppStore.setState((state) => patchTabResults(state, tabId, (tab) => ({
      results: tab.results.map((item) => item.result.resultId === id && item.result.totalStatus === 'counting'
        ? { ...item, result: { ...item.result, totalStatus: 'unavailable' } }
        : item)
    })))
  )
}

/** Helper to flip a node's loading flag immutably. */
function withLoading(s: AppState, connId: string, nodeId: string, on: boolean): Pick<AppState, 'catalogs'> {
  const c = s.catalogs[connId] ?? emptyCatalog()
  const loading = new Set(c.loading)
  if (on) loading.add(nodeId)
  else loading.delete(nodeId)
  return { catalogs: { ...s.catalogs, [connId]: { ...c, loading } } }
}

// Re-export the empty-catalog factory for selectors that need a fallback.
export { emptyCatalog, statusFor }
