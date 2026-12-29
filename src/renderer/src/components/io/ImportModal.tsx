/**
 * Import-into-a-collection modal.
 *
 * The main process opens an OS file picker, detects JSON / JSONL / CSV / TSV /
 * XLSX / BSON from the selected file, and ingests it via `importCollection`.
 *
 *  - BSON is read natively (plain `.bson`, gzip auto-detected) into the chosen
 *    target collection — no external tool, no namespace surprises.
 *  - `res.cancelled` (user dismissed the file dialog) just closes the modal.
 *  - `res.ok` keeps the modal open showing a success summary (+ any warning).
 *  - otherwise the error is shown in a red box.
 */
import { randomUuid } from '@renderer/lib/randomUuid'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '@renderer/components/common/Modal'
import { Button } from '@renderer/components/common/Button'
import { useAppStore } from '@renderer/store/useAppStore'
import type { DataOpResult } from '@shared/types'

interface ImportModalProps {
  connectionId: string
  database: string
  collection: string
  onClose: () => void
}

export function ImportModal({
  connectionId,
  database,
  collection,
  onClose
}: ImportModalProps): React.JSX.Element {
  const { t } = useTranslation()
  const importCollection = useAppStore((s) => s.importCollection)

  const [taskId, setTaskId] = useState<string>()
  const running = !!taskId
  const close = (): void => {
    if (taskId) void useAppStore.getState().cancelImport(taskId)
    else onClose()
  }
  const [result, setResult] = useState<DataOpResult | null>(null)

  const onImport = async (): Promise<void> => {
    setResult(null)
    const id = randomUuid()
    setTaskId(id)
    const res = await importCollection({ taskId: id, connectionId, database, collection })
    setTaskId(undefined)
    if (res.cancelled && !res.count) {
      onClose()
      return
    }
    setResult(res)
  }

  const success = result?.ok === true

  return (
    <Modal
      title={t('io.importTitle', { target: `${database}.${collection}` })}
      description={t('io.importDescription')}
      onClose={close}
      footer={
        <>
          <span className="spacer" />
          <Button onClick={close}>{success ? t('io.close') : t('io.cancel')}</Button>
          {!success && (
            <Button variant="primary" busy={running} onClick={() => void onImport()}>
              {t('io.importBtn')}
            </Button>
          )}
        </>
      }
    >
      {result?.cancelled && (
        <div className="io-result">{t('io.importStopped', { count: result.count })}</div>
      )}
      {result && !result.ok && !result.cancelled && (
        <div className="io-result err">{result.error ?? t('io.importFailed')}</div>
      )}
      {success && (
        <div className="io-result ok">
          {t('io.importSuccess', { count: result?.count ?? 0 })}
          {result?.warning ? <div className="io-warning">{result.warning}</div> : null}
        </div>
      )}
    </Modal>
  )
}
