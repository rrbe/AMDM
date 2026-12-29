import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import 'dayjs/locale/zh-cn'
import 'dayjs/locale/zh-tw'

dayjs.extend(relativeTime)

const ONE_DAY_MS = 24 * 60 * 60 * 1000

function dayjsLocale(language?: string): string {
  const normalized = language?.toLowerCase()
  if (normalized === 'zh-tw' || normalized === 'zh-hk') return 'zh-tw'
  if (normalized?.startsWith('zh')) return 'zh-cn'
  return 'en'
}

/** Resolve at hover time so closed tooltips need no background timer. */
export function formatRelativeQueryTime(
  executedAt: number,
  language?: string,
  now = Date.now()
): string {
  return dayjs(executedAt).locale(dayjsLocale(language)).from(dayjs(now))
}

/** Compact query timestamp: clock time for the first day, relative time after that. */
export function formatQueryTime(executedAt: number, language?: string, now = Date.now()): string {
  const time = dayjs(executedAt)
  if (!time.isValid()) return ''
  const localized = time.locale(dayjsLocale(language))
  return now - executedAt > ONE_DAY_MS ? localized.from(dayjs(now)) : localized.format('HH:mm')
}

/** Saved and executed queries are grouped by local calendar day. */
export function formatQueryDay(timestamp: number, language?: string): string {
  return dayjs(timestamp).locale(dayjsLocale(language)).format('YYYY-MM-DD ddd')
}

export function queryDayLabel(timestamp: number, language?: string, now = Date.now()) {
  const today = dayjs(now)
  const date = dayjs(timestamp).locale(dayjsLocale(language))
  const chinese = dayjsLocale(language) !== 'en'
  const thisYear = date.year() === today.year()
  const offset = date.startOf('day').diff(today.startOf('day'), 'day')
  let relative = ''
  if (offset === 0 || offset === -1) {
    const label = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(offset, 'day')
    relative = label[0].toLocaleUpperCase() + label.slice(1)
  }
  return {
    relative,
    date: date.format(
      chinese ? (thisYear ? 'M 月 D 日' : 'YYYY 年 M 月 D 日') : thisYear ? 'MMM D' : 'MMM D, YYYY'
    ),
    weekday: date.format('ddd'),
    short: date.format(thisYear ? 'MM-DD' : 'YYYY-MM-DD')
  }
}
