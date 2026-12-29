import { lazy, Suspense } from 'react'
import { Check, ChevronRight, Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAppStore, getActiveTab } from '@renderer/store/useAppStore'
import type { ResultRows } from '@renderer/lib/resultRows'
import { Popover } from '@renderer/components/ui/Popover'
import { ResultFieldSelect } from './ResultFieldSelect'

const TimeZoneSelect = lazy(async () => ({
  default: (await import('@renderer/components/ui/TimeZoneSelect')).TimeZoneSelect
}))

export function ResultDisplayOptions({
  docs,
  table = false
}: {
  docs?: ResultRows
  table?: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  const visibleFields = useAppStore((s) => getActiveTab(s).visibleFields)
  const dateTimeZone = useAppStore((s) => s.settings.dateTimeZone)
  const tableAutoWidth = useAppStore((s) => s.settings.tableAutoWidth)
  const updateSettings = useAppStore((s) => s.updateSettings)
  return (
    <Popover
      label={t('result.displayOptions')}
      trigger={
        <button
          type="button"
          className="ghost result-action shrink-0"
          aria-label={t('result.displayOptions')}
          title={t('result.displayOptions')}
        >
          <Settings size={16} aria-hidden="true" />
          {docs && visibleFields !== null && (
            <span className="ml-1">
              {t('result.selectedFields', { count: visibleFields.length })}
            </span>
          )}
        </button>
      }
    >
      <div className="result-display-options min-h-8 w-[256px] max-w-full">
        {docs && (
          <ResultFieldSelect
            docs={docs}
            trigger={
              <button type="button" className="ctx-item">
                {t('result.selectFields')}
                <ChevronRight size={14} className="text-muted-foreground" aria-hidden="true" />
              </button>
            }
          />
        )}
        {table && (
          <button
            type="button"
            className="ctx-item"
            aria-pressed={tableAutoWidth}
            onClick={() => void updateSettings({ tableAutoWidth: !tableAutoWidth })}
          >
            {t('result.tableAutoWidth')}
            {tableAutoWidth && <Check size={14} aria-hidden="true" />}
          </button>
        )}
        <Suspense fallback={null}>
          <TimeZoneSelect
            variant="menu"
            value={dateTimeZone}
            onChange={(dateTimeZone) => void updateSettings({ dateTimeZone })}
          />
        </Suspense>
      </div>
    </Popover>
  )
}
