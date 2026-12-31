import { IPC, type Api } from '../shared/ipc'

type Channel = (typeof IPC)[keyof typeof IPC]

interface DesktopTransport {
  invoke<T>(channel: Channel, ...args: unknown[]): Promise<T>
  send(channel: Channel, ...args: unknown[]): void
  subscribe<T>(channel: Channel, listener: (value: T) => void): () => void
}

/** Keep channel names and payloads identical across desktop hosts. */
export function createDesktopApi({ invoke, send, subscribe }: DesktopTransport): Api {
  return {
    connectionTransfer: {
      export: (request) => invoke(IPC.connectionsExport, request),
      preview: (request) => invoke(IPC.connectionsImportPreview, request),
      apply: (request) => invoke(IPC.connectionsImportApply, request),
      release: (token) => invoke(IPC.connectionsImportRelease, token)
    },
    app: {
      openSettings: () => invoke(IPC.appOpenSettings),
      loadSearchVisits: () => invoke(IPC.appLoadSearchVisits),
      saveSearchVisits: (visits) => invoke(IPC.appSaveSearchVisits, visits),
      workspaceChanged: (hasContent) => send(IPC.appWorkspaceChanged, hasContent)
    },
    connections: {
      list: () => invoke(IPC.connectionsList),
      save: (input) => invoke(IPC.connectionsSave, input),
      delete: (id) => invoke(IPC.connectionsDelete, id),
      test: (input, testId) => invoke(IPC.connectionsTest, input, testId),
      cachedAuthorization: (input) => invoke(IPC.connectionsCachedAuthorization, input),
      diagnose: (input, scope) => invoke(IPC.connectionsDiagnose, input, scope),
      buildUri: (input, opts) => invoke(IPC.connectionsBuildUri, input, opts)
    },
    session: {
      connect: (connectionId) => invoke(IPC.sessionConnect, connectionId),
      disconnect: (connectionId) => invoke(IPC.sessionDisconnect, connectionId),
      logs: (id, revision) => invoke(IPC.sessionLogs, id, revision),
      clearLogs: (id) => invoke(IPC.sessionClearLogs, id),
      status: (connectionId) => invoke(IPC.sessionStatus, connectionId),
      authorization: (connectionId, input) => invoke(IPC.sessionAuthorization, connectionId, input),
      onStatusChanged: (listener) => subscribe(IPC.sessionStatusChanged, listener)
    },
    catalog: {
      databases: (connectionId) => invoke(IPC.catalogDatabases, connectionId),
      collections: (connectionId, database) =>
        invoke(IPC.catalogCollections, connectionId, database),
      collectionCount: (connectionId, database, collection) =>
        invoke(IPC.catalogCollectionCount, connectionId, database, collection),
      dropCollection: (connectionId, database, collection) =>
        invoke(IPC.catalogDropCollection, connectionId, database, collection),
      indexes: (connectionId, database, collection) =>
        invoke(IPC.catalogIndexes, connectionId, database, collection),
      users: (connectionId, database) => invoke(IPC.catalogUsers, connectionId, database),
      sampleFields: (connectionId, database, collection) =>
        invoke(IPC.catalogSampleFields, connectionId, database, collection)
    },
    schemas: {
      get: (target) => invoke(IPC.schemasGet, target),
      analyze: (target, sampleSize) => invoke(IPC.schemasAnalyze, target, sampleSize),
      saveDraft: (target, draft) => invoke(IPC.schemasSaveDraft, target, draft),
      overwriteDraft: (target) => invoke(IPC.schemasOverwriteDraft, target)
    },
    shell: {
      execute: (request) => invoke(IPC.shellExecute, request),
      page: (request) => invoke(IPC.shellPage, request),
      total: (resultId) => invoke(IPC.shellTotal, resultId),
      release: (resultId) => invoke(IPC.shellRelease, resultId),
      abort: (execId) => invoke(IPC.shellAbort, execId)
    },
    queries: {
      list: () => invoke(IPC.queriesList),
      save: (input) => invoke(IPC.queriesSave, input),
      delete: (source, ids) => invoke(IPC.queriesDelete, source, ids),
      undoDelete: (token) => invoke(IPC.queriesUndoDelete, token)
    },
    history: {
      list: () => invoke(IPC.historyList)
    },
    docs: {
      read: (request) => invoke(IPC.docRead, request),
      cancelRead: (taskId) => invoke(IPC.docReadCancel, taskId),
      update: (request) => invoke(IPC.docUpdate, request),
      setField: (request) => invoke(IPC.docSetField, request),
      delete: (request) => invoke(IPC.docDelete, request)
    },
    io: {
      chooseExportDirectory: (useDefault) => invoke(IPC.ioChooseExportDirectory, useDefault),
      export: (request) => invoke(IPC.ioExport, request),
      cancelExport: (taskId) => invoke(IPC.ioExportCancel, taskId),
      onExportProgress: (listener) => subscribe(IPC.ioExportProgress, listener),
      openExportedFile: (taskId) => invoke(IPC.ioOpenExportedFile, taskId),
      revealExportedFile: (taskId) => invoke(IPC.ioRevealExportedFile, taskId),
      import: (request) => invoke(IPC.ioImport, request),
      cancelImport: (taskId) => invoke(IPC.ioImportCancel, taskId)
    },
    settings: {
      get: () => invoke(IPC.settingsGet),
      update: (patch) => invoke(IPC.settingsUpdate, patch)
    },
    updates: {
      checkForUpdates: () => invoke(IPC.updatesCheck),
      getState: () => invoke(IPC.updatesGetState),
      setAutomaticChecks: (enabled) => invoke(IPC.updatesSetAutomaticChecks, enabled),
      showAvailableUpdate: () => invoke(IPC.updatesShowAvailable),
      cancelDownload: () => invoke(IPC.updatesCancelDownload),
      onStateChanged: (listener) => subscribe(IPC.updatesStateChanged, listener)
    },
    dialog: {
      openFile: (opts) => invoke(IPC.dialogOpenFile, opts)
    }
  }
}
