import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from '#desktop'
import { homedir } from 'node:os'
import { recordShellHistory } from '../../shared/shellHistory'
import { IPC } from '../../shared/ipc'
import { buildMongoUri } from '../../shared/connectionUri'
import { DEFAULT_SETTINGS } from '../../shared/types'
import type {
  AppSettings,
  ConnectionConfig,
  ConnectionLogTarget,
  ConnectionInput,
  DiagnoseScope,
  DocReadRequest,
  DocMutateRequest,
  DocSetFieldRequest,
  DocUpdateRequest,
  ExportFileRequest,
  ImportRequest,
  MongoJsonSchema,
  OpenFileOptions,
  QuerySource,
  SavedQueryInput,
  SchemaTarget,
  ShellRequest,
  ShellPageRequest
} from '../../shared/types'
import { connectionStore } from '../store/connectionStore'
import { queryStore } from '../store/queryStore'
import { settingsStore } from '../store/settingsStore'
import { schemaStore } from '../store/schemaStore'
import { testLogKey } from '../mongo/connectionLogs'
import { sessionManager } from '../mongo/desktopSession'
import { diagnoseConnection } from '../ssh/tunnel'
import type { DecryptedConnection } from '../mongo/uri'
import {
  dropCollection,
  estimateCollectionCount,
  listCollections,
  listDatabases,
  listIndexes,
  listUsers,
  sampleFields
} from '../mongo/catalog'
import {
  executeShell,
  abortShell,
  readShellPage,
  readShellTotal,
  releaseShellResult
} from '../mongo/shellEngine'
import { shellResults } from '../mongo/shellResults'
import { deleteDocument, setDocumentField, updateDocument } from '../mongo/docOps'
import { analyzeCollectionSchema } from '../mongo/schemaAnalysis'
import { SCHEMA_SAMPLE_SIZE, type SchemaSampleSize } from '../../shared/schemaStoreCore'
import {
  cancelExport,
  chooseExportDirectory,
  exportData,
  openExportedFile,
  revealExportedFile
} from '../io/exporter'
import { cancelImport, importData } from '../io/importer'
import { registerConnectionTransferIpc } from './registerConnectionTransferIpc'

async function withRenderer<T>(
  owner: WebContents,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  const close = (): void => controller.abort()
  owner.once('destroyed', close)
  try {
    return await run(controller.signal)
  } finally {
    owner.removeListener('destroyed', close)
  }
}

/**
 * Turn a (possibly partial) ConnectionInput into the decrypted shape used to
 * build a client. Blank secret fields on an existing connection fall back to
 * the stored values so "Test" works after editing without re-typing secrets.
 */
function inputToDecrypted(input: ConnectionInput): DecryptedConnection {
  const { password, sshPassword, sshPassphrase, jumpSshPassphrase, copyFromId, ...rest } = input
  const config: ConnectionConfig = {
    ...rest,
    hasPassword: !!password,
    hasSshPassword: !!sshPassword,
    hasSshPassphrase: !!sshPassphrase,
    hasJumpSshPassphrase: !!jumpSshPassphrase,
    createdAt: 0,
    updatedAt: 0
  }

  let pw = password
  let sshPw = sshPassword
  let sshPp = sshPassphrase
  let jumpPp = jumpSshPassphrase
  const secretId = copyFromId || input.id
  if (secretId) {
    const stored = connectionStore.getDecrypted(secretId)
    if (stored) {
      if (!pw) pw = stored.password
      if (!sshPw) sshPw = stored.sshPassword
      if (!sshPp) sshPp = stored.sshPassphrase
      if (!jumpPp) jumpPp = stored.jumpSshPassphrase
    }
  }
  return {
    config,
    password: pw,
    sshPassword: sshPw,
    sshPassphrase: sshPp,
    jumpSshPassphrase: jumpPp
  }
}

const PASSWORD_PLACEHOLDER = '<password>'

/**
 * Build a connection string from the CURRENT form fields for "To URL" — works
 * while creating or editing. With `includePassword`, inline the plaintext: the
 * just-typed one, else (editing a saved connection without re-typing) the one
 * decrypted from the store. Otherwise emit a readable `<password>` placeholder.
 */
function buildConnectionUri(input: ConnectionInput, includePassword: boolean): string {
  const scram = input.auth.type === 'scram' && !!input.auth.username?.trim()
  let password: string | undefined
  let encodePassword = true
  if (scram) {
    if (includePassword) {
      const secretId = input.copyFromId || input.id
      password =
        input.password || (secretId ? connectionStore.getDecrypted(secretId)?.password : undefined)
    } else {
      password = PASSWORD_PLACEHOLDER
      encodePassword = false
    }
  }
  return buildMongoUri({
    useSrv: input.useSrv,
    host: input.host.trim(),
    port: input.useSrv ? null : (input.port ?? 27017),
    replicaSet: input.replicaSet?.trim() || undefined,
    defaultDatabase: input.defaultDatabase?.trim() || undefined,
    authType: input.auth.type,
    username: input.auth.username?.trim() || undefined,
    password,
    encodePassword,
    authSource: input.auth.authSource?.trim() || undefined,
    tlsEnabled: input.tls.enabled,
    tlsAllowInvalid: !!input.tls.allowInvalidCertificates,
    options: input.options
  })
}

export function registerIpc(
  openSettingsWindow: (owner: BrowserWindow) => void,
  onLanguageChange?: () => void
): void {
  registerConnectionTransferIpc()
  sessionManager.onStatusChanged((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(IPC.sessionStatusChanged, status)
      }
    }
  })

  // connections
  ipcMain.handle(IPC.connectionsList, () => connectionStore.listConnections())
  ipcMain.handle(IPC.connectionsSave, (_e, input: ConnectionInput) =>
    connectionStore.saveConnection(input)
  )
  ipcMain.handle(IPC.connectionsDelete, async (_e, id: string) => {
    await sessionManager.disconnect(id)
    sessionManager.logs.clear(id)
    connectionStore.deleteConnection(id)
    schemaStore.deleteConnection(id)
  })
  ipcMain.handle(IPC.connectionsTest, (_e, input: ConnectionInput, testId: string) =>
    sessionManager.test(inputToDecrypted(input), testId)
  )
  ipcMain.handle(IPC.connectionsCachedAuthorization, (_e, input: ConnectionInput) =>
    sessionManager.cachedAuthorization(inputToDecrypted(input))
  )
  ipcMain.handle(IPC.connectionsDiagnose, (_e, input: ConnectionInput, scope: DiagnoseScope) =>
    diagnoseConnection(inputToDecrypted(input), scope)
  )
  ipcMain.handle(
    IPC.connectionsBuildUri,
    (_e, input: ConnectionInput, opts: { includePassword: boolean }) =>
      buildConnectionUri(input, !!opts?.includePassword)
  )
  // Native file picker (e.g. choosing an SSH private key). Returns the absolute
  // path, or null if cancelled. `~` in defaultPath is expanded here (the OS
  // dialog does not expand it).
  ipcMain.handle(IPC.dialogOpenFile, async (_e, opts?: OpenFileOptions) => {
    const defaultPath = opts?.defaultPath?.replace(/^~(?=$|[/\\])/, homedir())
    const o: OpenDialogOptions = {
      properties: ['openFile'],
      title: opts?.title,
      defaultPath,
      filters: opts?.filters
    }
    const win = BrowserWindow.getFocusedWindow()
    const r = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o)
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  })

  // session
  ipcMain.handle(IPC.sessionConnect, (_e, id: string) => sessionManager.connect(id))
  ipcMain.handle(IPC.sessionDisconnect, (_e, id: string) => sessionManager.disconnect(id))
  const logId = (target: ConnectionLogTarget) =>
    typeof target === 'string' ? target : testLogKey(target.testId)
  ipcMain.handle(IPC.sessionLogs, (_e, target: ConnectionLogTarget, revision: number) =>
    sessionManager.logs.read(logId(target), revision)
  )
  ipcMain.handle(IPC.sessionClearLogs, (_e, target: ConnectionLogTarget) =>
    sessionManager.logs.clear(logId(target))
  )
  ipcMain.handle(IPC.sessionStatus, (_e, id: string) => sessionManager.getStatus(id))
  ipcMain.handle(IPC.sessionAuthorization, (_e, id: string, input: ConnectionInput) =>
    sessionManager.authorization(id, inputToDecrypted(input))
  )

  // catalog
  ipcMain.handle(IPC.catalogDatabases, (_e, id: string) => listDatabases(id, sessionManager))
  ipcMain.handle(IPC.catalogCollections, (_e, id: string, db: string) =>
    listCollections(id, db, sessionManager)
  )
  ipcMain.handle(IPC.catalogCollectionCount, (_e, id: string, db: string, coll: string) =>
    estimateCollectionCount(id, db, coll, sessionManager)
  )
  ipcMain.handle(IPC.catalogDropCollection, (event, id: string, db: string, coll: string) =>
    withRenderer(event.sender, (signal) =>
      dropCollection(
        id,
        db,
        coll,
        { timeoutMS: DEFAULT_SETTINGS.queryTimeoutMS, signal },
        sessionManager
      )
    )
  )
  ipcMain.handle(IPC.catalogIndexes, (_e, id: string, db: string, coll: string) =>
    listIndexes(id, db, coll, sessionManager)
  )
  ipcMain.handle(IPC.catalogUsers, (_e, id: string, db: string) =>
    listUsers(id, db, sessionManager)
  )
  ipcMain.handle(IPC.catalogSampleFields, (_e, id: string, db: string, coll: string) =>
    sampleFields(id, db, coll, sessionManager)
  )

  // local Schema analysis + editable model
  ipcMain.handle(IPC.schemasGet, (_e, target: SchemaTarget) => schemaStore.get(target))
  ipcMain.handle(
    IPC.schemasAnalyze,
    (event, target: SchemaTarget, size: SchemaSampleSize = SCHEMA_SAMPLE_SIZE) =>
      withRenderer(event.sender, async (signal) => {
        const analysis = await analyzeCollectionSchema(
          sessionManager,
          target,
          settingsStore.get().queryTimeoutMS,
          size,
          signal
        )
        return schemaStore.saveAnalysis(target, analysis, size)
      })
  )
  ipcMain.handle(IPC.schemasSaveDraft, (_e, target: SchemaTarget, draft: MongoJsonSchema) =>
    schemaStore.saveDraft(target, draft)
  )
  ipcMain.handle(IPC.schemasOverwriteDraft, (_e, target: SchemaTarget) =>
    schemaStore.overwriteDraft(target)
  )

  // shell — run, then record an automatic history entry
  const shellOwners = new WeakSet<WebContents>()
  ipcMain.handle(IPC.shellExecute, async (event, req: ShellRequest) => {
    if (!shellOwners.has(event.sender)) {
      shellOwners.add(event.sender)
      const ownerId = event.sender.id
      event.sender.once('destroyed', () => {
        void shellResults.closeOwner(ownerId)
      })
    }
    const result = await executeShell(req, event.sender.id, sessionManager)
    return recordShellHistory(req, result, (entry) =>
      queryStore.addHistory(entry, settingsStore.get().historyLimit)
    )
  })
  // Cancel an in-flight run (slow find/aggregate). Returns false if it already
  // finished — the renderer just clears its spinner either way.
  ipcMain.handle(IPC.shellAbort, (_e, execId: string) => abortShell(execId))
  ipcMain.handle(IPC.shellPage, (event, req: ShellPageRequest) =>
    readShellPage(req, event.sender.id)
  )
  ipcMain.handle(IPC.shellTotal, (event, resultId: string) =>
    readShellTotal(resultId, event.sender.id)
  )
  ipcMain.handle(IPC.shellRelease, (event, resultId: string) =>
    releaseShellResult(resultId, event.sender.id)
  )

  // saved queries
  ipcMain.handle(IPC.queriesList, () => queryStore.listQueries())
  ipcMain.handle(IPC.queriesSave, (_e, input: SavedQueryInput) => queryStore.saveQuery(input))
  ipcMain.handle(IPC.queriesDelete, (_e, source: QuerySource, ids: string[]) =>
    queryStore.deleteQueries(source, ids)
  )
  ipcMain.handle(IPC.queriesUndoDelete, (_e, token: string) =>
    queryStore.undoDelete(token, settingsStore.get().historyLimit)
  )

  // history
  ipcMain.handle(IPC.historyList, () => {
    queryStore.trimHistory(settingsStore.get().historyLimit)
    return queryStore.listHistory()
  })

  // document read/edit/delete
  ipcMain.handle(IPC.docRead, (event, req: DocReadRequest) =>
    withRenderer(event.sender, (signal) =>
      sessionManager.documentReads.read(
        req,
        event.sender.id,
        settingsStore.get().queryTimeoutMS || 30_000,
        signal
      )
    )
  )
  ipcMain.handle(IPC.docReadCancel, (event, taskId: string) =>
    sessionManager.documentReads.cancel(taskId, event.sender.id)
  )
  ipcMain.handle(IPC.docUpdate, (_e, req: DocUpdateRequest) => updateDocument(req))
  ipcMain.handle(IPC.docSetField, (_e, req: DocSetFieldRequest) => setDocumentField(req))
  ipcMain.handle(IPC.docDelete, (_e, req: DocMutateRequest) => deleteDocument(req))

  // import / export
  ipcMain.handle(IPC.ioChooseExportDirectory, (event, useDefault?: boolean) =>
    chooseExportDirectory(
      BrowserWindow.fromWebContents(event.sender),
      event.sender,
      settingsStore.get().defaultExportDirectory,
      useDefault === true
    )
  )
  ipcMain.handle(IPC.ioExport, (event, req: ExportFileRequest) =>
    exportData(req, BrowserWindow.fromWebContents(event.sender), event.sender)
  )
  ipcMain.handle(IPC.ioExportCancel, (event, taskId: string) =>
    cancelExport(taskId, event.sender.id)
  )
  ipcMain.handle(IPC.ioOpenExportedFile, (event, taskId: string) =>
    openExportedFile(taskId, event.sender)
  )
  ipcMain.handle(IPC.ioRevealExportedFile, (event, taskId: string) =>
    revealExportedFile(taskId, event.sender)
  )
  ipcMain.handle(IPC.ioImport, (event, req: ImportRequest) =>
    importData(req, BrowserWindow.fromWebContents(event.sender), event.sender)
  )
  ipcMain.handle(IPC.ioImportCancel, (event, taskId: string) =>
    cancelImport(taskId, event.sender.id)
  )

  // settings
  ipcMain.handle(IPC.appOpenSettings, (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (owner) openSettingsWindow(owner)
  })
  ipcMain.handle(IPC.settingsGet, () => settingsStore.get())
  ipcMain.handle(IPC.settingsUpdate, (_e, patch: Partial<AppSettings>) => {
    const settings = settingsStore.update(patch)
    if (patch.language !== undefined) onLanguageChange?.()
    if (patch.historyLimit !== undefined) queryStore.trimHistory(settings.historyLimit)
    return settings
  })
}
