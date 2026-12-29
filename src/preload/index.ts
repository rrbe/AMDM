import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type Api } from '../shared/ipc'

/**
 * Context-isolated bridge. The renderer gets a typed `window.api`; it cannot
 * touch Node or ipcRenderer directly. Every method is a thin invoke wrapper
 * around a channel declared in the shared IPC contract.
 */
const api: Api = {
  connectionTransfer: {
    export: (request) => ipcRenderer.invoke(IPC.connectionsExport, request),
    preview: (request) => ipcRenderer.invoke(IPC.connectionsImportPreview, request),
    apply: (request) => ipcRenderer.invoke(IPC.connectionsImportApply, request),
    release: (token) => ipcRenderer.invoke(IPC.connectionsImportRelease, token)
  },
  app: {
    openSettings: () => ipcRenderer.invoke(IPC.appOpenSettings),
    workspaceChanged: (hasContent) => ipcRenderer.send(IPC.appWorkspaceChanged, hasContent)
  },
  connections: {
    list: () => ipcRenderer.invoke(IPC.connectionsList),
    save: (input) => ipcRenderer.invoke(IPC.connectionsSave, input),
    delete: (id) => ipcRenderer.invoke(IPC.connectionsDelete, id),
    test: (input) => ipcRenderer.invoke(IPC.connectionsTest, input),
    cachedAuthorization: (input) => ipcRenderer.invoke(IPC.connectionsCachedAuthorization, input),
    diagnose: (input, scope) => ipcRenderer.invoke(IPC.connectionsDiagnose, input, scope),
    buildUri: (input, opts) => ipcRenderer.invoke(IPC.connectionsBuildUri, input, opts)
  },
  session: {
    connect: (connectionId) => ipcRenderer.invoke(IPC.sessionConnect, connectionId),
    disconnect: (connectionId) => ipcRenderer.invoke(IPC.sessionDisconnect, connectionId),
    status: (connectionId) => ipcRenderer.invoke(IPC.sessionStatus, connectionId),
    authorization: (connectionId, input) =>
      ipcRenderer.invoke(IPC.sessionAuthorization, connectionId, input),
    onStatusChanged: (listener) => {
      const handle = (
        _event: Electron.IpcRendererEvent,
        status: Parameters<typeof listener>[0]
      ): void => {
        listener(status)
      }
      ipcRenderer.on(IPC.sessionStatusChanged, handle)
      return () => ipcRenderer.removeListener(IPC.sessionStatusChanged, handle)
    }
  },
  catalog: {
    databases: (connectionId) => ipcRenderer.invoke(IPC.catalogDatabases, connectionId),
    collections: (connectionId, database) =>
      ipcRenderer.invoke(IPC.catalogCollections, connectionId, database),
    collectionCount: (connectionId, database, collection) =>
      ipcRenderer.invoke(IPC.catalogCollectionCount, connectionId, database, collection),
    dropCollection: (connectionId, database, collection) =>
      ipcRenderer.invoke(IPC.catalogDropCollection, connectionId, database, collection),
    indexes: (connectionId, database, collection) =>
      ipcRenderer.invoke(IPC.catalogIndexes, connectionId, database, collection),
    users: (connectionId, database) => ipcRenderer.invoke(IPC.catalogUsers, connectionId, database),
    sampleFields: (connectionId, database, collection) =>
      ipcRenderer.invoke(IPC.catalogSampleFields, connectionId, database, collection)
  },
  schemas: {
    get: (target) => ipcRenderer.invoke(IPC.schemasGet, target),
    analyze: (target, sampleSize) => ipcRenderer.invoke(IPC.schemasAnalyze, target, sampleSize),
    saveDraft: (target, draft) => ipcRenderer.invoke(IPC.schemasSaveDraft, target, draft),
    overwriteDraft: (target) => ipcRenderer.invoke(IPC.schemasOverwriteDraft, target)
  },
  shell: {
    execute: (request) => ipcRenderer.invoke(IPC.shellExecute, request),
    page: (request) => ipcRenderer.invoke(IPC.shellPage, request),
    total: (resultId) => ipcRenderer.invoke(IPC.shellTotal, resultId),
    release: (resultId) => ipcRenderer.invoke(IPC.shellRelease, resultId),
    abort: (execId) => ipcRenderer.invoke(IPC.shellAbort, execId)
  },
  queries: {
    list: () => ipcRenderer.invoke(IPC.queriesList),
    save: (input) => ipcRenderer.invoke(IPC.queriesSave, input),
    delete: (source, ids) => ipcRenderer.invoke(IPC.queriesDelete, source, ids),
    undoDelete: (token) => ipcRenderer.invoke(IPC.queriesUndoDelete, token)
  },
  history: {
    list: () => ipcRenderer.invoke(IPC.historyList)
  },
  docs: {
    read: (request) => ipcRenderer.invoke(IPC.docRead, request),
    cancelRead: (taskId) => ipcRenderer.invoke(IPC.docReadCancel, taskId),
    update: (request) => ipcRenderer.invoke(IPC.docUpdate, request),
    setField: (request) => ipcRenderer.invoke(IPC.docSetField, request),
    delete: (request) => ipcRenderer.invoke(IPC.docDelete, request)
  },
  io: {
    chooseExportDirectory: (useDefault) =>
      ipcRenderer.invoke(IPC.ioChooseExportDirectory, useDefault),
    export: (request) => ipcRenderer.invoke(IPC.ioExport, request),
    cancelExport: (taskId) => ipcRenderer.invoke(IPC.ioExportCancel, taskId),
    onExportProgress: (listener) => {
      const handle = (
        _event: Electron.IpcRendererEvent,
        progress: Parameters<typeof listener>[0]
      ): void => {
        listener(progress)
      }
      ipcRenderer.on(IPC.ioExportProgress, handle)
      return () => ipcRenderer.removeListener(IPC.ioExportProgress, handle)
    },
    openExportedFile: (taskId) => ipcRenderer.invoke(IPC.ioOpenExportedFile, taskId),
    revealExportedFile: (taskId) => ipcRenderer.invoke(IPC.ioRevealExportedFile, taskId),
    import: (request) => ipcRenderer.invoke(IPC.ioImport, request),
    cancelImport: (taskId) => ipcRenderer.invoke(IPC.ioImportCancel, taskId)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch)
  },
  updates: {
    checkForUpdates: () => ipcRenderer.invoke(IPC.updatesCheck),
    getState: () => ipcRenderer.invoke(IPC.updatesGetState),
    setAutomaticChecks: (enabled) => ipcRenderer.invoke(IPC.updatesSetAutomaticChecks, enabled),
    showAvailableUpdate: () => ipcRenderer.invoke(IPC.updatesShowAvailable),
    cancelDownload: () => ipcRenderer.invoke(IPC.updatesCancelDownload),
    onStateChanged: (listener) => {
      const handle = (
        _event: Electron.IpcRendererEvent,
        state: Parameters<typeof listener>[0]
      ): void => {
        listener(state)
      }
      ipcRenderer.on(IPC.updatesStateChanged, handle)
      return () => ipcRenderer.removeListener(IPC.updatesStateChanged, handle)
    }
  },
  dialog: {
    openFile: (opts) => ipcRenderer.invoke(IPC.dialogOpenFile, opts)
  }
}

contextBridge.exposeInMainWorld('api', api)
