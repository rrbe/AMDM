import type {
  NotificationInput,
  NotificationSource,
  NotificationVariant
} from '@renderer/lib/notifications'
import i18n from '@renderer/i18n'

/** Shorthand for translating notification / error strings in the store. */
export const tr = i18n.t.bind(i18n)

export function errMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  return 'Unknown error'
}

export function appNotice(
  variant: NotificationVariant,
  title: string,
  source: NotificationSource,
  dedupeKey?: string,
  detail?: string
): NotificationInput {
  return { variant, title, source, dedupeKey, detail }
}
