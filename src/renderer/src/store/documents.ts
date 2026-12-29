import type {
  DocReadRequest,
  DocReadResult,
  DocMutateRequest,
  DocMutateResult,
  DocSetFieldRequest,
  DocUpdateRequest
} from '@shared/types'
import { appNotice, errMessage, tr } from './notices'
import { captureResultTarget } from './execution'
import type { StoreSlice } from './useAppStore'

export interface DocumentsSlice {
  readDocument(req: DocReadRequest): Promise<DocReadResult>
  cancelDocumentRead(taskId: string): Promise<boolean>
  updateDocument(req: DocUpdateRequest): Promise<DocMutateResult>
  setDocumentField(req: DocSetFieldRequest): Promise<DocMutateResult>
  deleteDocument(req: DocMutateRequest): Promise<DocMutateResult>
}

export const createDocumentsSlice: StoreSlice<DocumentsSlice> = (_set, get) => {
  async function mutate(
    req: DocMutateRequest,
    action: string,
    write: () => Promise<DocMutateResult>
  ): Promise<DocMutateResult> {
    const target = captureResultTarget(get(), req)
    let result: DocMutateResult
    try {
      result = await write()
    } catch (error) {
      result = { ok: false, error: errMessage(error) }
    }
    if (result.ok) {
      if (target) await get().refreshResult(target)
    } else {
      const title = action === 'delete' ? 'notify.deleteFailed' : 'notify.updateFailed'
      get().notify(
        appNotice(
          'error',
          tr(title, { error: result.error ?? tr('notify.unknown') }),
          'document',
          `document:${req.connectionId}:${req.database}:${req.collection}:${action}`
        )
      )
    }
    return result
  }

  return {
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

    updateDocument: (req) => mutate(req, 'update', () => window.api.docs.update(req)),
    setDocumentField: (req) =>
      mutate(req, `field:${req.path}`, () => window.api.docs.setField(req)),
    deleteDocument: (req) => mutate(req, 'delete', () => window.api.docs.delete(req))
  }
}
