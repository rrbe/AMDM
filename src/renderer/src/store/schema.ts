import type { MongoJsonSchema, SchemaModel, SchemaTarget } from '@shared/types'
import { SCHEMA_SAMPLE_SIZES } from '@shared/schemaStoreCore'
import { patchSchemaPanel, schemaPanelKey, type SchemaPanelState } from '@renderer/lib/schemaPanel'
import { appNotice, errMessage, tr } from './notices'
import type { StoreSlice } from './useAppStore'

export interface SchemaSlice {
  /** Bounded session cache shared by the Schema sidebar and model editor. */
  schemaPanels: Record<string, SchemaPanelState>

  updateSchemaPanel(
    target: SchemaTarget,
    patch: Pick<Partial<SchemaPanelState>, 'search' | 'expanded' | 'scrollTop'>
  ): void
  loadSchemaModel(target: SchemaTarget): Promise<SchemaModel | null>
  analyzeSchema(target: SchemaTarget): Promise<SchemaModel | null>
  saveSchemaDraft(target: SchemaTarget, draft: MongoJsonSchema): Promise<SchemaModel | null>
  overwriteSchemaDraft(target: SchemaTarget): Promise<SchemaModel | null>
}

export const createSchemaSlice: StoreSlice<SchemaSlice> = (set, get) => ({
  schemaPanels: {},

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
      set((s) => ({
        schemaPanels: patchSchemaPanel(s.schemaPanels, target, { error: errMessage(e) })
      }))
      get().notify(
        appNotice(
          'error',
          tr('notify.loadSchemaFailed', { error: errMessage(e) }),
          'document',
          'schema:load'
        )
      )
      return null
    }
  },

  analyzeSchema(target) {
    const key = schemaPanelKey(target)
    const pending = get().schemaPanels[key]?.analysisRequest
    if (pending) return pending
    set((s) => ({
      schemaPanels: patchSchemaPanel(s.schemaPanels, target, { analyzing: true, error: null })
    }))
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
        set((s) => ({
          schemaPanels: patchSchemaPanel(s.schemaPanels, target, { error: errMessage(e) })
        }))
        get().notify(
          appNotice('error', tr('notify.analyzeSchemaFailed', { error: errMessage(e) }), 'document')
        )
        return null
      } finally {
        if (get().schemaPanels[key]?.owner === owner) {
          set((s) => ({
            schemaPanels: patchSchemaPanel(s.schemaPanels, target, {
              analyzing: false,
              analysisRequest: undefined
            })
          }))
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
      get().notify(
        appNotice('error', tr('notify.saveSchemaFailed', { error: errMessage(e) }), 'document')
      )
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
      get().notify(
        appNotice('error', tr('notify.overwriteSchemaFailed', { error: errMessage(e) }), 'document')
      )
      return null
    }
  }
})
