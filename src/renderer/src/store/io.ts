import type {
  DataOpResult,
  ExportDirectorySelection,
  ExportFileRequest,
  ExportProgress,
  ImportRequest
} from '@shared/types'
import { appNotice, errMessage, tr } from './notices'
import type { SetAppState, StoreSlice } from './useAppStore'

let exportProgressSubscribed = false

export function subscribeToExportProgress(set: SetAppState): void {
  if (exportProgressSubscribed) return
  exportProgressSubscribed = true
  window.api.io.onExportProgress((progress) => {
    set((state) => ({
      exportProgress: { ...state.exportProgress, [progress.taskId]: progress }
    }))
  })
}

export interface IoSlice {
  exportProgress: Record<string, ExportProgress | undefined>
  chooseExportDirectory(useDefault?: boolean): Promise<ExportDirectorySelection | null>
  exportCollection(req: ExportFileRequest): Promise<DataOpResult>
  cancelExport(taskId: string): Promise<boolean>
  openExportedFile(taskId: string): Promise<string | null>
  revealExportedFile(taskId: string): Promise<string | null>
  clearExportProgress(taskId: string): void
  importCollection(req: ImportRequest): Promise<DataOpResult>
  cancelImport(taskId: string): Promise<boolean>
}

export const createIoSlice: StoreSlice<IoSlice> = (set, get) => ({
  exportProgress: {},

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
        get().notify(
          appNotice(
            'warn',
            tr('notify.exportWarning'),
            'io',
            `export:${req.taskId}:warning`,
            res.warning
          )
        )
      }
      return res
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice('error', tr('notify.exportFailed', { error }), 'io', `export:${req.taskId}`)
      )
      return { ok: false, error }
    }
  },

  async cancelExport(taskId) {
    try {
      return await window.api.io.cancelExport(taskId)
    } catch (e) {
      get().notify(
        appNotice(
          'error',
          tr('notify.cancelExportFailed'),
          'io',
          `export:${taskId}:cancel`,
          errMessage(e)
        )
      )
      return false
    }
  },

  async openExportedFile(taskId) {
    try {
      const error = await window.api.io.openExportedFile(taskId)
      if (error) {
        get().notify(
          appNotice(
            'error',
            tr('io.openExportedFileFailed', { error }),
            'io',
            `export:${taskId}:open`
          )
        )
      }
      return error
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('io.openExportedFileFailed', { error }),
          'io',
          `export:${taskId}:open`
        )
      )
      return error
    }
  },

  async revealExportedFile(taskId) {
    try {
      const error = await window.api.io.revealExportedFile(taskId)
      if (error) {
        get().notify(
          appNotice(
            'error',
            tr('io.revealExportedFileFailed', { error }),
            'io',
            `export:${taskId}:reveal`
          )
        )
      }
      return error
    } catch (e) {
      const error = errMessage(e)
      get().notify(
        appNotice(
          'error',
          tr('io.revealExportedFileFailed', { error }),
          'io',
          `export:${taskId}:reveal`
        )
      )
      return error
    }
  },

  clearExportProgress(taskId) {
    set((state) => {
      const { [taskId]: _removed, ...exportProgress } = state.exportProgress
      return { exportProgress }
    })
  },

  async cancelImport(taskId) {
    try {
      return await window.api.io.cancelImport(taskId)
    } catch (error) {
      get().notify(
        appNotice(
          'error',
          tr('notify.cancelImportFailed'),
          'io',
          `import:${taskId}:cancel`,
          errMessage(error)
        )
      )
      return false
    }
  },

  async importCollection(req) {
    try {
      const res = await window.api.io.import(req)
      const key = `import:${req.connectionId}:${req.database}:${req.collection}`
      if (!res.ok && !res.cancelled) {
        get().notify(
          appNotice(
            'error',
            tr('notify.importFailed', { error: res.error ?? tr('notify.unknown') }),
            'io',
            key
          )
        )
      } else if (res.warning) {
        get().notify(
          appNotice('warn', tr('notify.importWarning'), 'io', `${key}:warning`, res.warning)
        )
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
  }
})
