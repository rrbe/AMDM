import { useRef, useState } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '@renderer/store/useAppStore'
import { resultTabLabel, type ResultTab } from '@renderer/lib/tabs'
import { formatRelativeQueryTime } from '@renderer/lib/queryTime'
import {
  isAppShortcutEnabled,
  isMacPlatform,
  tabShortcutLabel
} from '@renderer/lib/keyboardShortcuts'
import { ContextMenu } from '@renderer/components/ContextMenu'
import { DocumentTabStrip } from '@renderer/components/common/DocumentTabStrip'
import { DocumentTab } from '@renderer/components/common/DocumentTab'
import { useTabReorder } from '@renderer/lib/useTabReorder'

/**
 * The result-tab strip: one chip per kept run (newest last), click to focus,
 * ✕ / middle-click to close. New runs always land in a fresh tab (the store
 * caps unpinned results — see lib/tabs MAX_RESULT_TABS).
 */
export function ResultTabStrip({
  results,
  activeId,
  showShortcutHints
}: {
  results: ResultTab[]
  activeId: string | null
  showShortcutHints: boolean
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const setActiveResultTab = useAppStore((s) => s.setActiveResultTab)
  const closeResultTab = useAppStore((s) => s.closeResultTab)
  const setResultTabPinned = useAppStore((s) => s.setResultTabPinned)
  const tabShortcutsEnabled = useAppStore((s) =>
    isAppShortcutEnabled(
      s.settings.keyboardShortcutsEnabled,
      s.settings.disabledKeyboardShortcuts,
      'contextualTabs'
    )
  )
  const stripRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string } | null>(null)
  const menuIndex = menu ? results.findIndex((result) => result.id === menu.tabId) : -1
  const moveResultTab = useAppStore((s) => s.moveResultTab)
  useTabReorder(stripRef, results, setActiveResultTab, moveResultTab)

  return (
    <DocumentTabStrip stripRef={stripRef} count={results.length} activeId={activeId} kind="result">
      {results.map((r, index) => {
        const query = r.query
        return (
          <DocumentTab
            key={r.id}
            active={r.id === activeId}
            contextMenuOpen={menu?.tabId === r.id}
            className="rtab"
            dataTabId={r.id}
            label={
              <>
                <span className="result-tab-full-label">{resultTabLabel(r)}</span>
                <span className="result-tab-compact-label">{r.seq}</span>
              </>
            }
            tooltip={
              query ? () => <span data-result-tab-query="">{query.code}</span> : resultTabLabel(r)
            }
            tooltipFooter={() => (
              <div className="flex flex-col gap-1">
                <span data-result-tab-time="">
                  {t('context.queryTime')} · {formatRelativeQueryTime(r.executedAt, i18n.language)}
                </span>
              </div>
            )}
            tooltipVariant="code"
            closeLabel={t('result.closeTab')}
            onSelect={() => setActiveResultTab(r.id)}
            onClose={r.pinned ? undefined : () => closeResultTab(r.id)}
            status={r.pinned ? <Pin size={12} /> : undefined}
            statusAction={
              r.pinned
                ? {
                    label: t('result.unpinTab'),
                    onClick: () => setResultTabPinned(r.id, false)
                  }
                : undefined
            }
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu({ x: event.clientX, y: event.clientY, tabId: r.id })
            }}
            shortcut={
              tabShortcutsEnabled
                ? tabShortcutLabel(index, results.length, true, isMacPlatform())
                : undefined
            }
            showShortcutHint={showShortcutHints}
          />
        )
      })}
      {menu && menuIndex >= 0 && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: t(results[menuIndex].pinned ? 'result.unpinTab' : 'result.pinTab'),
              icon: results[menuIndex].pinned ? <PinOff size={14} /> : <Pin size={14} />,
              onClick: () => setResultTabPinned(menu.tabId, !results[menuIndex].pinned)
            },
            'separator',
            {
              label: t('result.closeTab'),
              disabled: results[menuIndex].pinned,
              onClick: () => closeResultTab(menu.tabId)
            },
            {
              label: t('shell.closeTabsToRight'),
              disabled: !results.slice(menuIndex + 1).some((result) => !result.pinned),
              onClick: () =>
                results.slice(menuIndex + 1).forEach((result) => closeResultTab(result.id))
            },
            {
              label: t('shell.closeAllTabs'),
              disabled: results.every((result) => result.pinned),
              onClick: () => results.forEach((result) => closeResultTab(result.id))
            }
          ]}
        />
      )}
    </DocumentTabStrip>
  )
}
