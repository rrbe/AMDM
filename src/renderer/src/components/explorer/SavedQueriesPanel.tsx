/** Both lists load the query into the Shell. Running remains an explicit action. */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, Folder, Layers, ListChecks, Server, Trash2, X } from 'lucide-react'
import type { QueryDeletion, QuerySource, SavedQuery } from '@shared/types'
import { useAppStore } from '@renderer/store/useAppStore'
import { ActionToast } from '@renderer/components/common/ActionToast'
import { Button } from '@renderer/components/common/Button'
import { Modal } from '@renderer/components/common/Modal'
import { ContextMenu, type ContextMenuEntry } from '@renderer/components/ContextMenu'
import { Tooltip } from '@renderer/components/ui/Tooltip'
import { searchId } from '@renderer/lib/quickSearch/types'
import {
  groupStoredQueries,
  storedQueryRows,
  type QueryGrouping,
  type StoredQuery
} from '@renderer/lib/storedQueryRows'
import { ExplorerSearchHeader } from './ExplorerSearchHeader'
import { QueryCheckbox, StoredQueryList } from './StoredQueryList'

export interface StoredQuerySelection {
  visitId?: string
  code: string
  connectionId?: string
  connectionName?: string
  database?: string
}

interface ViewProps {
  grouping: QueryGrouping
  onGroupChange: (grouping: QueryGrouping) => void
  onLoad: (query: StoredQuerySelection) => void
}

export function SavedQueriesView(props: ViewProps): React.JSX.Element {
  return <QueryLibrary {...props} view="saved" />
}

export function HistoryView(props: ViewProps): React.JSX.Element {
  return <QueryLibrary {...props} view="history" />
}

function QueryLibrary({
  view,
  onLoad,
  grouping,
  onGroupChange
}: ViewProps & { view: QuerySource }): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const queries = useAppStore((s) => (view === 'saved' ? s.savedQueries : s.history))
  const connections = useAppStore((s) => s.connections)
  const deleteQueries = useAppStore((s) => s.deleteQueries)
  const saveQuery = useAppStore((s) => s.saveQuery)
  const undo = useAppStore((s) => s.undoQueryDeletion)
  const undoSeconds = useAppStore((s) => s.settings.undoToastSeconds)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const originalScroll = useRef(0)
  const [toggled, setToggled] = useState(new Set<string>())
  const [searchToggled, setSearchToggled] = useState(new Set<string>())
  const [menu, setMenu] = useState<{ x: number; y: number; q?: SavedQuery } | null>(null)
  const [selected, setSelected] = useState<Set<string> | null>(null)
  const [pending, setPending] = useState<string[] | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleted, setDeleted] = useState<QueryDeletion | null>(null)
  const manageRef = useRef<HTMLDivElement>(null)
  const groupRef = useRef<HTMLButtonElement>(null)
  const searching = !!search.trim()
  const library = useMemo(
    () => groupStoredQueries(queries, connections, i18n.language),
    [queries, connections, i18n.language]
  )
  const { rows, ids, terms } = useMemo(
    () => storedQueryRows(library, search, searching ? searchToggled : toggled, grouping),
    [library, search, searching, searchToggled, toggled, grouping]
  )
  const checked = selected ? ids.filter((id) => selected.has(id)) : []

  const changeSearch = (value: string): void => {
    if (!searching && value.trim()) originalScroll.current = bodyRef.current?.scrollTop ?? 0
    setSearch(value)
    setSearchToggled(new Set())
  }
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = searching ? 0 : originalScroll.current
  }, [searching, search, grouping])
  const managing = selected !== null
  useLayoutEffect(() => {
    if (managing) manageRef.current?.focus({ preventScroll: true })
  }, [managing])

  const toggle = (key: string): void => {
    const update = searching ? setSearchToggled : setToggled
    update((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const onSelect = (keys: string[], value: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const id of keys) {
        if (value) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  const remove = async (keys: string[]): Promise<void> => {
    setDeleting(true)
    const batch = await deleteQueries(view, keys)
    setDeleting(false)
    setPending(null)
    if (batch) {
      setSelected(null)
      if (batch.count) setDeleted(batch)
    }
  }

  const load = (query: StoredQuery): void => {
    onLoad({
      visitId: searchId(view, query.id),
      code: query.code,
      connectionId: query.connectionId,
      connectionName:
        connections.find((item) => item.id === query.connectionId)?.name ?? query.connectionId,
      database: query.database
    })
  }

  const buildMenu = (q: SavedQuery): ContextMenuEntry[] => {
    const move = (folder?: string): void => {
      const { id, name, code, connectionId, database } = q
      void saveQuery({ id, name, code, connectionId, database, folder })
    }
    const targets = library.folderNames.filter((f) => f !== q.folder)
    const items: ContextMenuEntry[] = [
      { label: t('savedQueries.menuLoad'), onClick: () => load(q) }
    ]
    if (targets.length || q.folder) items.push('separator')
    for (const folder of targets) {
      items.push({ label: t('savedQueries.menuMoveTo', { folder }), onClick: () => move(folder) })
    }
    if (q.folder) items.push({ label: t('savedQueries.menuMoveOut'), onClick: () => move() })
    items.push('separator', {
      label: t('savedQueries.menuDelete'),
      danger: true,
      onClick: () => setPending([q.id])
    })
    return items
  }

  const groupOptions: QueryGrouping[] =
    view === 'saved' ? ['folder', 'date', 'connection'] : ['date', 'connection']
  const groupMenu = (): ContextMenuEntry[] =>
    groupOptions.map((option) => {
      const Icon = { folder: Folder, date: CalendarDays, connection: Server }[option]
      return {
        label: t(`savedQueries.${option}`),
        icon: <Icon size={15} />,
        shortcut: grouping === option ? '✓' : undefined,
        onClick: () => {
          if (grouping === option) return
          originalScroll.current = 0
          setToggled(new Set())
          onGroupChange(option)
        }
      }
    })

  const groupingLabel = t('savedQueries.groupBy', { name: t(`savedQueries.${grouping}`) })
  const manage = (
    <Tooltip content={t('savedQueries.manage')}>
      <button
        className="side-head-action"
        aria-label={t('savedQueries.manage')}
        disabled={!ids.length}
        onClick={() => setSelected(new Set())}
      >
        <ListChecks size={16} />
      </button>
    </Tooltip>
  )

  return (
    <section
      className="library-view"
      onKeyDown={(event) => {
        if (
          (managing || searchOpen) &&
          !pending &&
          !menu &&
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault()
          event.stopPropagation()
          if (managing) setSelected(null)
          else {
            changeSearch('')
            setSearchOpen(false)
          }
        }
      }}
    >
      {selected ? (
        <div className="side-section-head sq-manage" ref={manageRef} tabIndex={-1}>
          <QueryCheckbox
            ids={ids}
            selected={selected}
            onSelect={onSelect}
            label={
              checked.length
                ? t('savedQueries.selected', { count: checked.length })
                : t('savedQueries.selectAll', { count: ids.length })
            }
          />
          <div className="sq-actions">
            <Tooltip content={t('savedQueries.deleteSelected')}>
              <button
                className="side-head-action sq-delete"
                aria-label={t('savedQueries.deleteSelected')}
                disabled={!checked.length}
                onClick={() => setPending(checked)}
              >
                <Trash2 size={16} />
              </button>
            </Tooltip>
            <Tooltip content={t('savedQueries.exit')}>
              <button
                className="side-head-action"
                aria-label={t('savedQueries.exit')}
                onClick={() => setSelected(null)}
              >
                <X size={16} />
              </button>
            </Tooltip>
          </div>
        </div>
      ) : (
        <ExplorerSearchHeader
          title={
            <>
              <span className="sq-long">
                {t(view === 'saved' ? 'savedQueries.title' : 'savedQueries.tabHistory')}
              </span>
              <span className="sq-short">
                {t(view === 'saved' ? 'navigation.saved' : 'navigation.history')}
              </span>
            </>
          }
          count={queries.length}
          placeholder={t('savedQueries.search')}
          search={search}
          searchOpen={searchOpen}
          inputRef={inputRef}
          onSearch={changeSearch}
          onOpenChange={setSearchOpen}
        >
          <div className="sq-actions">
            <Tooltip content={groupingLabel}>
              <button
                ref={groupRef}
                className={
                  grouping === 'connection' ? 'side-head-action is-active' : 'side-head-action'
                }
                aria-label={groupingLabel}
                aria-haspopup="menu"
                aria-expanded={!!menu && !menu.q}
                onClick={(e) => {
                  const { left, bottom } = e.currentTarget.getBoundingClientRect()
                  setMenu({ x: left, y: bottom + 4 })
                }}
              >
                <Layers size={16} />
              </button>
            </Tooltip>
            {!searching && manage}
          </div>
        </ExplorerSearchHeader>
      )}
      {searching && (
        <div className="sq-filter">
          <span>
            {managing
              ? t('savedQueries.filter', { search, count: ids.length })
              : t('savedQueries.matches', { count: ids.length })}
          </span>
          {!managing && manage}
        </div>
      )}
      <StoredQueryList
        bodyRef={bodyRef}
        view={view}
        rows={rows}
        terms={terms}
        selection={selected ? { selected, onSelect } : undefined}
        onToggle={toggle}
        onLoad={({ query }) => load(query)}
        onMenu={setMenu}
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.q ? buildMenu(menu.q) : groupMenu()}
          finalFocus={menu.q ? undefined : groupRef}
          onClose={() => setMenu(null)}
        />
      )}
      {pending && (
        <Modal
          small
          title={t(view === 'saved' ? 'savedQueries.confirmSaved' : 'savedQueries.confirmHistory', {
            count: pending.length
          })}
          onClose={() => {
            if (!deleting) setPending(null)
          }}
          footer={
            <>
              <Button disabled={deleting} onClick={() => setPending(null)}>
                {t('common.cancel')}
              </Button>
              <Button variant="danger" busy={deleting} onClick={() => void remove(pending)}>
                {t('savedQueries.delete')}
              </Button>
            </>
          }
        >
          {t('savedQueries.undoHint')}
        </Modal>
      )}
      {deleted && (
        <ActionToast
          key={deleted.token}
          message={t('savedQueries.deleted', { count: deleted.count })}
          actionLabel={t('shell.menu.undo')}
          durationMs={undoSeconds * 1000}
          onAction={() => {
            if (searchOpen) inputRef.current?.focus({ preventScroll: true })
            void undo(view, deleted.token)
          }}
          onDismiss={() => setDeleted(null)}
        />
      )}
    </section>
  )
}
