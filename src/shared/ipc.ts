/**
 * IPC channel names + the typed `window.api` surface exposed by the preload
 * bridge. Keep this in sync on both sides — the renderer only ever talks to the
 * main process through this contract.
 */
import type { SearchVisit } from './searchVisits'
import type { ConnectionTransferApi } from './connectionTransfer'
import type { SchemaSampleSize } from './schemaStoreCore'
import type {
  AppSettings,
  AuthorizationResult,
  CollectionInfo,
  ConnectionConfig,
  ConnectionInput,
  ConnectionLogTarget,
  ConnectionLogEntry,
  ConnectionStatus,
  DatabaseInfo,
  DiagnoseScope,
  DiagnoseStage,
  OpenFileOptions,
  DataOpResult,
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
  QueryDeletion,
  QuerySource,
  ImportRequest,
  IndexInfo,
  MongoJsonSchema,
  SavedQuery,
  SavedQueryInput,
  SchemaModel,
  SchemaTarget,
  ShellRequest,
  ShellPageRequest,
  ShellResult,
  ShellResultTotal,
  TestResult,
  UpdateState,
  UserInfo
} from './types'

export const IPC = {
  connectionsList: 'connections:list',
  connectionsSave: 'connections:save',
  connectionsDelete: 'connections:delete',
  connectionsTest: 'connections:test',
  connectionsCachedAuthorization: 'connections:cachedAuthorization',
  connectionsDiagnose: 'connections:diagnose',
  connectionsBuildUri: 'connections:buildUri',
  connectionsExport: 'connections:export',
  connectionsImportPreview: 'connections:importPreview',
  connectionsImportApply: 'connections:importApply',
  connectionsImportRelease: 'connections:importRelease',

  sessionConnect: 'session:connect',
  sessionDisconnect: 'session:disconnect',
  sessionLogs: 'session:logs',
  sessionClearLogs: 'session:clearLogs',
  sessionStatus: 'session:status',
  sessionAuthorization: 'session:authorization',
  sessionStatusChanged: 'session:statusChanged',

  catalogDatabases: 'catalog:databases',
  catalogCollections: 'catalog:collections',
  catalogCollectionCount: 'catalog:collectionCount',
  catalogDropCollection: 'catalog:dropCollection',
  catalogIndexes: 'catalog:indexes',
  catalogUsers: 'catalog:users',
  catalogSampleFields: 'catalog:sampleFields',

  schemasGet: 'schemas:get',
  schemasAnalyze: 'schemas:analyze',
  schemasSaveDraft: 'schemas:saveDraft',
  schemasOverwriteDraft: 'schemas:overwriteDraft',

  shellExecute: 'shell:execute',
  shellAbort: 'shell:abort',
  shellPage: 'shell:page',
  shellTotal: 'shell:total',
  shellRelease: 'shell:release',

  queriesList: 'queries:list',
  queriesSave: 'queries:save',
  queriesDelete: 'queries:delete',
  queriesUndoDelete: 'queries:undoDelete',

  historyList: 'history:list',

  docUpdate: 'doc:update',
  docSetField: 'doc:setField',
  docDelete: 'doc:delete',
  docRead: 'doc:read',
  docReadCancel: 'doc:readCancel',

  ioExport: 'io:export',
  ioChooseExportDirectory: 'io:chooseExportDirectory',
  ioExportCancel: 'io:exportCancel',
  ioExportProgress: 'io:exportProgress',
  ioOpenExportedFile: 'io:openExportedFile',
  ioRevealExportedFile: 'io:revealExportedFile',
  ioImport: 'io:import',
  ioImportCancel: 'io:importCancel',

  settingsGet: 'settings:get',
  editorPalettePreview: 'amdm-editor-palette-preview',
  settingsUpdate: 'settings:update',

  appOpenSettings: 'app:openSettings',
  appLoadSearchVisits: 'app:loadSearchVisits',
  appSaveSearchVisits: 'app:saveSearchVisits',
  appWorkspaceChanged: 'app:workspaceChanged',

  updatesCheck: 'updates:check',
  updatesGetState: 'updates:getState',
  updatesSetAutomaticChecks: 'updates:setAutomaticChecks',
  updatesShowAvailable: 'updates:showAvailable',
  updatesCancelDownload: 'updates:cancelDownload',
  updatesStateChanged: 'updates:stateChanged',

  dialogOpenFile: 'dialog:openFile'
} as const

/** The API shape exposed on `window.api` (see preload). */
export interface Api {
  connectionTransfer?: ConnectionTransferApi
  app: {
    openSettings(): Promise<void>
    /** Desktop-only workspace loss warning; carries no query text or credentials. */
    workspaceChanged(hasContent: boolean): void
    /** Ask the focused WebView to paste into the active selection. */
    paste?(): void
    onCloseTab?(listener: () => void): () => void
    closeWindow?(): void
    loadSearchVisits(): Promise<SearchVisit[]>
    saveSearchVisits(visits: SearchVisit[]): Promise<void>
  }
  connections: {
    list(): Promise<ConnectionConfig[]>
    save(input: ConnectionInput): Promise<ConnectionConfig>
    delete(id: string): Promise<void>
    test(input: ConnectionInput, testId: string): Promise<TestResult>
    cachedAuthorization(input: ConnectionInput): Promise<AuthorizationResult | null>
    /** Single-hop SSH connectivity check (`scope`: the target host or the jump host). */
    diagnose(input: ConnectionInput, scope: DiagnoseScope): Promise<DiagnoseStage[]>
    /**
     * Build a connection string from the CURRENT form fields ("To URL" export) —
     * works while creating or editing. With `includePassword`, the plaintext
     * password is inlined (from the form if just typed, else — when editing a
     * saved connection not re-typed — decrypted from the store, which renderers
     * never hold); otherwise a readable `<password>` placeholder is used.
     */
    buildUri(input: ConnectionInput, opts: { includePassword: boolean }): Promise<string>
  }
  session: {
    connect(connectionId: string): Promise<ConnectionStatus>
    disconnect(connectionId: string): Promise<void>
    logs(target: ConnectionLogTarget, revision: number): Promise<ConnectionLogEntry[] | null>
    clearLogs(target: ConnectionLogTarget): Promise<void>
    status(connectionId: string): Promise<ConnectionStatus>
    authorization(connectionId: string, input: ConnectionInput): Promise<AuthorizationResult>
    /** Driver topology monitoring reports unexpected disconnects and recovery here. */
    onStatusChanged(listener: (status: ConnectionStatus) => void): () => void
  }
  catalog: {
    databases(connectionId: string): Promise<DatabaseInfo[]>
    collections(connectionId: string, database: string): Promise<CollectionInfo[]>
    collectionCount(connectionId: string, database: string, collection: string): Promise<number>
    dropCollection(connectionId: string, database: string, collection: string): Promise<void>
    indexes(connectionId: string, database: string, collection: string): Promise<IndexInfo[]>
    users(connectionId: string, database: string): Promise<UserInfo[]>
    /** Bounded, cached field-name sampling for autocomplete. */
    sampleFields(connectionId: string, database: string, collection: string): Promise<string[]>
  }
  schemas: {
    get(target: SchemaTarget): Promise<SchemaModel | null>
    /** Re-sample the collection; an existing user draft is preserved. */
    analyze(target: SchemaTarget, sampleSize?: SchemaSampleSize): Promise<SchemaModel>
    saveDraft(target: SchemaTarget, draft: MongoJsonSchema): Promise<SchemaModel>
    /** Explicitly replace the user draft with the latest generated Schema. */
    overwriteDraft(target: SchemaTarget): Promise<SchemaModel>
  }
  shell: {
    execute(request: ShellRequest): Promise<ShellResult>
    page(request: ShellPageRequest): Promise<ShellResult>
    total(resultId: string): Promise<ShellResultTotal>
    release(resultId: string): Promise<void>
    /** Cancel an in-flight run by its `execId`. Resolves true if a matching
        run was found and signalled, false if it had already finished. */
    abort(execId: string): Promise<boolean>
  }
  queries: {
    list(): Promise<SavedQuery[]>
    save(input: SavedQueryInput): Promise<SavedQuery>
    delete(source: QuerySource, ids: string[]): Promise<QueryDeletion>
    undoDelete(token: string): Promise<void>
  }
  history: {
    list(): Promise<HistoryEntry[]>
  }
  docs: {
    read(request: DocReadRequest): Promise<DocReadResult>
    cancelRead(taskId: string): Promise<boolean>
    update(request: DocUpdateRequest): Promise<DocMutateResult>
    setField(request: DocSetFieldRequest): Promise<DocMutateResult>
    delete(request: DocMutateRequest): Promise<DocMutateResult>
  }
  io: {
    /** Grant the default directory or let the user choose an owner-scoped export directory. */
    chooseExportDirectory(useDefault?: boolean): Promise<ExportDirectorySelection | null>
    /** Export a collection or bounded Renderer result to the granted destination. */
    export(request: ExportFileRequest): Promise<DataOpResult>
    cancelExport(taskId: string): Promise<boolean>
    onExportProgress(listener: (progress: ExportProgress) => void): () => void
    /** Open this Renderer owner's latest completed export in its default application. */
    openExportedFile(taskId: string): Promise<string | null>
    /** Reveal this Renderer owner's latest completed export in the platform file manager. */
    revealExportedFile(taskId: string): Promise<string | null>
    /** Import into a collection; opens an open dialog for the source file. */
    import(request: ImportRequest): Promise<DataOpResult>
    cancelImport(taskId: string): Promise<boolean>
  }
  settings: {
    get(): Promise<AppSettings>
    /** Merge a partial patch and return the full updated settings. */
    update(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  updates: {
    /** Returns false when updates are unavailable in this build. */
    checkForUpdates(): Promise<boolean>
    getState(): Promise<UpdateState>
    setAutomaticChecks(enabled: boolean): Promise<UpdateState>
    /** Show the native macOS updater, download an update, or restart to install it. */
    showAvailableUpdate(): Promise<boolean>
    /** Cancel an active Windows/Linux update download. */
    cancelDownload(): Promise<boolean>
    onStateChanged(listener: (state: UpdateState) => void): () => void
  }
  dialog: {
    /** Native open-file picker; resolves the chosen absolute path, or null if cancelled. */
    openFile(opts?: OpenFileOptions): Promise<string | null>
  }
}
