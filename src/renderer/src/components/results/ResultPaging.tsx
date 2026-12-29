import { useMemo } from 'react'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { QUERY_LIMITS, type ResultPageSize, type ShellResult } from '@shared/types'
import { useAppStore, getActiveResult, getActiveTab } from '@renderer/store/useAppStore'
import { formatQueryTime } from '@renderer/lib/queryTime'
import { Tooltip } from '@renderer/components/ui/Tooltip'
import { Select } from '@renderer/components/ui/Select'

export function ResultMeta({
  result,
  executedAt
}: {
  result: ShellResult
  executedAt: number
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const parts = useMemo(() => {
    const out: { text: string; cls?: string }[] = []
    if (result.kind === 'documents') {
      if (result.truncated && !result.pageable) {
        out.push({ text: t('result.truncated'), cls: 'truncated' })
      }
    } else if (result.kind === 'value') {
      out.push({ text: t('result.kindValue') })
    } else if (result.kind === 'ack') {
      out.push({ text: t('result.kindAck') })
    }
    if (result.output?.length) {
      out.push({ text: t('result.outputLines', { count: result.output.length }) })
    }
    const queryTime = formatQueryTime(executedAt, i18n.resolvedLanguage)
    if (queryTime) out.push({ text: queryTime })
    if (typeof result.elapsedMs === 'number') {
      out.push({
        text: t('result.elapsed', { ms: result.elapsedMs }),
        cls:
          result.elapsedMs >= 5000
            ? 'text-destructive'
            : result.elapsedMs >= 1000
              ? 'text-[var(--warn)]'
              : undefined
      })
    }
    return out
  }, [result, executedAt, i18n.resolvedLanguage, t])

  return (
    <div className="result-meta">
      {parts.map((p, i) => (
        <span key={i} className="result-meta-part">
          {i > 0 && <span className="result-meta-separator" aria-hidden="true" />}
          <span className={p.cls}>{p.text}</span>
        </span>
      ))}
    </div>
  )
}

/** Display range for this execution; pages never rerun its script. */
export function ResultPager({ result }: { result: ShellResult }): React.JSX.Element | null {
  const { t } = useTranslation()
  const skip = useAppStore((s) => getActiveResult(s)?.skip ?? 0)
  const entry = useAppStore((s) => getActiveResult(s))
  const pageMode = entry?.pendingPageMode ?? entry?.pageMode
  const issue = entry?.pageReadIssue
  const pageSize = result.pageSize ?? 50
  const running = useAppStore((s) => getActiveTab(s).running)
  const loadPage = useAppStore((s) => s.loadPage)
  const loadMoreResult = useAppStore((s) => s.loadMoreResult)

  const count = result.count ?? 0
  const from = count === 0 ? 0 : skip + 1
  const to = count === 0 ? 0 : skip + count
  const nextLabel = t(pageMode === 'scroll' ? 'result.loadMore' : 'result.nextPage')
  return (
    <div className="result-pager">
      {!pageMode && (
        <Tooltip content={t('result.prevPage')}>
          <button
            className="ghost"
            disabled={!result.pageable || skip === 0 || running}
            aria-label={t('result.prevPage')}
            onClick={() => void loadPage(Math.max(0, skip - pageSize))}
          >
            <ChevronLeft size={15} />
          </button>
        </Tooltip>
      )}
      <span className="result-range" aria-live="polite">
        {from}–{to}
      </span>
      {pageMode && running && (
        <Loader2
          size={14}
          className="animate-spin"
          role="status"
          aria-label={t('common.loading')}
        />
      )}
      {pageMode && issue && !running && (
        <span className="text-muted-foreground" title={issue.error}>
          {t(issue.error ? 'result.loadFailed' : 'result.loadStopped')}
        </span>
      )}
      {pageMode !== 'all' && (
        <Tooltip content={nextLabel}>
          <button
            className="ghost"
            disabled={!result.pageable || !result.truncated || running}
            aria-label={nextLabel}
            onClick={() =>
              pageMode === 'scroll'
                ? void loadMoreResult(entry!.id)
                : void loadPage(skip + pageSize)
            }
          >
            <ChevronRight size={15} />
          </button>
        </Tooltip>
      )}
    </div>
  )
}

/** Display page size belongs to the focused result, independent of query limits. */
export function PageSizeControl({ pageable }: { pageable: boolean }): React.JSX.Element {
  const { t } = useTranslation()
  const pageSize = useAppStore((s) => {
    const active = getActiveResult(s)
    return (
      active?.pendingPageMode ??
      active?.pageMode ??
      active?.result.pageSize ??
      s.settings.queryLimit
    )
  })
  const setResultPageSize = useAppStore((s) => s.setResultPageSize)
  const running = useAppStore((s) => getActiveTab(s).running)

  return (
    <div className="page-size">
      {typeof pageSize === 'number' && <span>{t('result.pageSizeLabel')}</span>}
      <Select<ResultPageSize>
        value={pageSize}
        options={QUERY_LIMITS.map((value) =>
          typeof value === 'number'
            ? { label: String(value), value }
            : { label: t(`result.pageSize_${value}`), value, disabled: !pageable }
        )}
        disabled={running}
        onChange={(n) => void setResultPageSize(n)}
        className={`h-6 px-2 text-center text-xs ${typeof pageSize === 'number' ? 'w-[72px]' : 'w-auto'}`}
        popupClassName="whitespace-nowrap"
        aria-label={t('result.pageSizeLabel')}
      />
      {typeof pageSize === 'number' && <span>{t('result.pageSizeSuffix')}</span>}
    </div>
  )
}
