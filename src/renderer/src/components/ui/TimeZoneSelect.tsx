import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  formatTimeZoneLabel,
  getSystemTimeZone,
  resolveResultTimeZone
} from '@renderer/lib/dateTimeZone'
import {
  getDailyTimeZoneChoices,
  matchesTimeZoneSearch,
  type TimeZoneChoice
} from '@renderer/lib/timeZoneOptions'
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect'

interface TimeZoneSelectProps {
  value: string
  onChange: (value: string) => void
  variant?: 'field' | 'menu'
}

export function TimeZoneSelect({
  value,
  onChange,
  variant = 'field'
}: TimeZoneSelectProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const [entries, setEntries] = useState<readonly TimeZoneChoice[]>([])
  const locale = i18n.resolvedLanguage ?? 'en'
  const choices = useMemo(() => {
    const byValue = new Map(entries.map((entry) => [entry.value, entry]))
    const system = byValue.get('system')
    if (system) {
      byValue.set('system', {
        ...system,
        searchText: `${t('settings.timeZoneSystem')} ${system.searchText}`
      })
    }
    return byValue
  }, [entries, t])
  const options = useMemo(() => {
    return [...choices.values()].map((choice) => ({
      value: choice.value,
      filterText: choice.searchText,
      pinned: choice.value === 'system',
      label:
        choice.value === 'system'
          ? `${t('settings.timeZoneSystem')} · ${choice.label}`
          : choice.label
    }))
  }, [choices, t])
  const matches = useCallback(
    (option: SearchableSelectOption<string>, query: string): boolean =>
      matchesTimeZoneSearch(choices.get(option.value)!, query),
    [choices]
  )
  const selectedLabel = useMemo(() => {
    if (variant === 'menu') return value === 'system' ? t('settings.timeZoneSystem') : value
    const label = formatTimeZoneLabel(resolveResultTimeZone(value), new Date(), locale)
    return value === 'system' ? `${t('settings.timeZoneSystem')} · ${label}` : label
  }, [value, variant, t, locale])

  return (
    <SearchableSelect
      value={value}
      onChange={onChange}
      onOpen={() => setEntries(getDailyTimeZoneChoices(new Date(), locale, getSystemTimeZone()))}
      side={variant === 'menu' ? 'right' : 'bottom'}
      options={options}
      matches={matches}
      triggerContent={
        variant === 'menu' ? (
          <>
            <span className="shrink-0">{t('settings.timeZone')}</span>
            <span className="ml-auto truncate text-muted-foreground">{selectedLabel}</span>
            <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </>
        ) : (
          <>
            <span className="truncate">{selectedLabel}</span>
            <ChevronDown size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </>
        )
      }
      placeholder={t('settings.timeZoneSearchPlaceholder')}
      emptyMessage={t('settings.timeZoneEmpty')}
      aria-label={t('settings.timeZone')}
      popupClassName="h-[min(360px,var(--available-height))] w-[min(520px,calc(100vw-24px))] min-w-0"
      variant={variant}
    />
  )
}
