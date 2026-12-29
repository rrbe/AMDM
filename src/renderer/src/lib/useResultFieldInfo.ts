import { type ResultRows } from '@renderer/lib/resultRows'
import { useEffect, useState } from 'react'
import { cachedResultFieldInfo, prepareResultFieldInfo } from './resultFields'

export function useResultFieldInfo(docs: ResultRows, enabled: boolean, appendKey?: string) {
  const [prepared, setPrepared] = useState<{
    docs: ResultRows
    appendKey?: string
    info?: ReturnType<typeof cachedResultFieldInfo>
    error?: Error
  }>()
  useEffect(() => {
    if (!enabled) {
      setPrepared(undefined)
      return
    }
    const cached = cachedResultFieldInfo(docs)
    if (cached) {
      setPrepared({ docs, appendKey, info: cached })
      return
    }
    const controller = new AbortController()
    void prepareResultFieldInfo(docs, controller.signal).then(
      (info) => {
        if (!controller.signal.aborted) setPrepared({ docs, appendKey, info })
      },
      (error: Error) => {
        if (!controller.signal.aborted) setPrepared({ docs, appendKey, error })
      }
    )
    return () => controller.abort()
  }, [docs, enabled, appendKey])
  if (!enabled) return undefined
  if (prepared?.docs === docs && prepared.error) throw prepared.error
  return (
    cachedResultFieldInfo(docs) ??
    (prepared?.docs === docs || (appendKey && prepared?.appendKey === appendKey)
      ? prepared?.info
      : undefined)
  )
}
