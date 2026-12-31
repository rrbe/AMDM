import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConnectionLogTarget, ConnectionLogEntry } from '@shared/types'
import { Button } from '@renderer/components/common/Button'
import { Modal } from '@renderer/components/common/Modal'
import { Checkbox } from '@renderer/components/ui/Checkbox'
import { copyText } from '@renderer/lib/resultCopy'
import { formatDateInTimeZone, resolveResultTimeZone } from '@renderer/lib/dateTimeZone'
import { useAppStore } from '@renderer/store/useAppStore'
import { errMessage } from '@renderer/store/notices'

export function ConnectionLogModal({
  target,
  name,
  onClose
}: {
  target: ConnectionLogTarget
  name: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const read = useAppStore((s) => s.connectionLogs)
  const clear = useAppStore((s) => s.clearConnectionLogs)
  const notify = useAppStore((s) => s.notify)
  const zone = resolveResultTimeZone(useAppStore((s) => s.settings.dateTimeZone))
  const [entries, setEntries] = useState<ConnectionLogEntry[]>([])
  const [follow, setFollow] = useState(true)
  const [error, setError] = useState('')
  const [clearing, setClearing] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (clearing) return
    let active = true
    let timer: number
    let revision = -1
    async function refresh() {
      try {
        const next = await read(target, revision)
        if (!active) return
        if (next) {
          revision = next.at(-1)?.seq ?? 0
          setEntries(next)
        }
        timer = window.setTimeout(refresh, 750)
      } catch (e) {
        if (active) setError(errMessage(e))
      }
    }
    void refresh()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [target, read, clearing])

  useEffect(() => {
    const node = viewport.current
    if (follow && node) node.scrollTop = node.scrollHeight
  }, [entries, follow])

  async function clearAll() {
    setClearing(true)
    try {
      await clear(target)
      setEntries([])
      setError('')
    } catch (e) {
      setError(errMessage(e))
    } finally {
      setClearing(false)
    }
  }

  async function copyAll() {
    const text = entries
      .map((e) => [e.time, e.level, e.component, e.message, e.details].join(' ').trimEnd())
      .join('\n')
    if (await copyText(text))
      notify({ variant: 'success', title: t('notify.copied'), source: 'connection' })
  }

  return (
    <Modal
      title={t('connection.log.title')}
      titleMeta={name}
      onClose={onClose}
      size="lg"
      bodyClassName="p-0 overflow-hidden"
      footer={
        <>
          <Checkbox
            className="mr-auto"
            checked={follow}
            onCheckedChange={setFollow}
            label={t('connection.log.follow')}
          />
          <Button variant="ghost" busy={clearing} disabled={!entries.length} onClick={clearAll}>
            {t('connection.log.clear')}
          </Button>
          <Button disabled={!entries.length} onClick={copyAll}>
            {t('connection.log.copy')}
          </Button>
        </>
      }
    >
      {error && (
        <div role="alert" className="px-5 text-destructive">
          {error}
        </div>
      )}
      <div
        ref={viewport}
        className="h-[min(52vh,480px)] overflow-auto px-5 py-3 select-text font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {!entries.length && !error && (
          <div className="grid h-full place-items-center text-muted-foreground">
            {t('connection.log.empty')}
          </div>
        )}
        {entries.map((e) => {
          const time = formatDateInTimeZone(new Date(e.time), zone)
          const color =
            e.level === 'error'
              ? 'text-destructive'
              : e.level === 'warn'
                ? 'text-[var(--warn)]'
                : e.level === 'info'
                  ? 'text-[var(--ok)]'
                  : 'text-muted-foreground'
          const header = (
            <>
              <span className="text-muted-foreground" title={time}>
                {time.slice(11, 23)}
              </span>{' '}
              <span className={color}>{e.level}</span> [{e.component}] {e.message}
            </>
          )
          return e.details ? (
            <details key={e.seq} open={e.details.includes('"failure":')}>
              <summary className="cursor-pointer">{header}</summary>
              <div className="pl-5 text-[var(--text-secondary)]">{e.details}</div>
            </details>
          ) : (
            <div key={e.seq} className="pl-4">
              {header}
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
