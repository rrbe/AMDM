import { javascriptLanguage } from '@codemirror/lang-javascript'
import { highlightCode, tagHighlighter, tags as syntaxTags } from '@lezer/highlight'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import {
  memo,
  useCallback,
  useMemo,
  type CSSProperties,
  type ReactNode,
  type RefObject
} from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CircleAlert, Folder } from 'lucide-react'
import type { QuerySource, SavedQuery } from '@shared/types'
import { Checkbox } from '@renderer/components/ui/Checkbox'
import { Tooltip } from '@renderer/components/ui/Tooltip'
import { formatTextPreview } from '@renderer/lib/resultCopy'
import type { QueryItem, StoredQueryRow } from '@renderer/lib/storedQueryRows'

function codePreview(code: string, matchAt: number): string {
  const start = matchAt > 22 ? matchAt - 9 : 0
  const text = code
    .slice(start, start + 160)
    .replace(/\s+/g, ' ')
    .trim()
  return `${start ? '…' : ''}${text.slice(0, 80)}${text.length > 80 ? '…' : ''}`
}

function mark(value: string, pattern?: RegExp): ReactNode {
  if (!pattern) return value
  return value.split(pattern).map((part, index) =>
    index % 2 ? (
      <mark key={index} className="search-match">
        {part}
      </mark>
    ) : (
      part
    )
  )
}

const codePreviewHighlighter = tagHighlighter([
  {
    tag: [syntaxTags.keyword, syntaxTags.operatorKeyword, syntaxTags.modifier],
    class: 'syntax-keyword'
  },
  { tag: [syntaxTags.string, syntaxTags.special(syntaxTags.string)], class: 'syntax-string' },
  { tag: syntaxTags.number, class: 'syntax-number' },
  { tag: [syntaxTags.bool, syntaxTags.null, syntaxTags.atom], class: 'syntax-keyword' },
  {
    tag: [syntaxTags.propertyName, syntaxTags.definition(syntaxTags.propertyName)],
    class: 'syntax-property'
  },
  {
    tag: [
      syntaxTags.function(syntaxTags.propertyName),
      syntaxTags.function(syntaxTags.variableName)
    ],
    class: 'syntax-function'
  },
  {
    tag: [syntaxTags.variableName, syntaxTags.definition(syntaxTags.variableName)],
    class: 'syntax-variable'
  },
  {
    tag: [
      syntaxTags.operator,
      syntaxTags.punctuation,
      syntaxTags.separator,
      syntaxTags.bracket,
      syntaxTags.brace,
      syntaxTags.squareBracket,
      syntaxTags.paren
    ],
    class: 'syntax-punctuation'
  },
  {
    tag: [syntaxTags.comment, syntaxTags.lineComment, syntaxTags.blockComment],
    class: 'syntax-comment'
  },
  {
    tag: [syntaxTags.className, syntaxTags.typeName, syntaxTags.namespace],
    class: 'syntax-type'
  },
  { tag: syntaxTags.regexp, class: 'syntax-keyword' },
  { tag: syntaxTags.invalid, class: 'syntax-invalid' }
])

interface HighlightedCodeSegment {
  text: string
  className?: string
}

function highlightCodePreview(preview: string): HighlightedCodeSegment[] {
  const segments: HighlightedCodeSegment[] = []

  highlightCode(
    preview,
    javascriptLanguage.parser.parse(preview),
    codePreviewHighlighter,
    (text, className) => segments.push({ text, className: className || undefined }),
    () => segments.push({ text: ' ' })
  )

  return segments
}

const SyntaxCodePreview = memo(function SyntaxCodePreview({
  code,
  pattern
}: {
  code: string
  pattern?: RegExp
}): React.JSX.Element {
  const segments = useMemo(() => highlightCodePreview(code), [code])
  // An expression like "db.orders" spans several syntax tokens.
  if (pattern && pattern.test(code) && !segments.some(({ text }) => pattern.test(text))) {
    return <code className="sq-code">{mark(code, pattern)}</code>
  }

  return (
    <code className="sq-code">
      {segments.map((segment, index) => (
        <span key={index} className={segment.className}>
          {mark(segment.text, pattern)}
        </span>
      ))}
    </code>
  )
})

interface SelectionProps {
  selected: ReadonlySet<string>
  onSelect: (ids: string[], checked: boolean) => void
}

export function QueryCheckbox({
  selected,
  onSelect,
  ids,
  label,
  className
}: SelectionProps & {
  ids: string[]
  label: ReactNode
  className?: string
}): React.JSX.Element {
  const count = ids.reduce((n, id) => n + Number(selected.has(id)), 0)
  return (
    <Checkbox
      className={className}
      label={label}
      checked={count > 0 && count === ids.length}
      indeterminate={count > 0 && count < ids.length}
      disabled={!ids.length}
      onCheckedChange={(checked) => onSelect(ids, checked)}
    />
  )
}

interface ListProps {
  view: QuerySource
  rows: StoredQueryRow[]
  terms: string[]
  bodyRef: RefObject<HTMLDivElement | null>
  selection?: SelectionProps
  onToggle: (key: string) => void
  onLoad: (item: QueryItem) => void
  onMenu: (menu: { x: number; y: number; q: SavedQuery }) => void
}

const GROUP_HEIGHT = 42
const GROUP_GAP = 9

function rowHeight(row: StoredQueryRow): number {
  switch (row.kind) {
    case 'group':
      return GROUP_HEIGHT
    case 'day':
      return 30
    case 'run':
      return 36
    case 'query':
      return 'name' in row.item.query ? 60 : 32
  }
}

export function StoredQueryList({
  view,
  rows,
  terms,
  bodyRef,
  selection,
  onToggle,
  onLoad,
  onMenu
}: ListProps): React.JSX.Element {
  const { t } = useTranslation()
  const pattern = useMemo(() => {
    if (!terms.length) return undefined
    const literals = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    return new RegExp(`(${literals.join('|')})`, 'i')
  }, [terms])
  const getItemKey = useCallback((index: number) => rows[index].key, [rows])
  const virtualizer = useVirtualizer({
    count: rows.length,
    initialRect: { width: 0, height: 600 },
    getScrollElement: () => bodyRef.current,
    getItemKey,
    estimateSize: (index) => {
      const lastInGroup = rows[index].kind === 'query' && rows[index + 1]?.kind === 'group'
      return rowHeight(rows[index]) + (lastInGroup ? GROUP_GAP : 0)
    },
    overscan: 6,
    rangeExtractor: (range) => {
      const indices = defaultRangeExtractor(range)
      const first = rows[indices[0]]
      if (first.kind === 'query' && first.runIndex >= 0) indices.unshift(first.runIndex)
      if (first.groupIndex < indices[0]) indices.unshift(first.groupIndex)
      return indices
    }
  })
  const virtualItems = virtualizer.getVirtualItems()
  const total = virtualizer.getTotalSize()
  const starts = new Map(virtualItems.map((item) => [item.index, item.start]))

  const connectionName = ({ connection, query }: QueryItem): string =>
    connection?.name ??
    t(query.connectionId ? 'savedQueries.missingConnection' : 'savedQueries.unbound')

  const source = (item: QueryItem, byConnection: boolean): React.JSX.Element => (
    <span className="sq-source">
      <span className="sq-color" />
      {!byConnection && (
        <>
          <span className="sq-connection">{mark(connectionName(item), pattern)}</span>
          <span className="sq-slash">/</span>
        </>
      )}
      <span className="sq-database">
        {mark(item.query.database || t('savedQueries.noDb'), pattern)}
      </span>
    </span>
  )

  const heading = (row: Extract<StoredQueryRow, { kind: 'group' | 'day' }>): React.JSX.Element => {
    const { query, label: day, time } = row.item
    const { relative } = day
    const fullDate = `${day.date} ${day.weekday}`
    if (row.kind === 'day') {
      return (
        <div className="sq-day">
          <span>
            {relative && <span className="sq-relative">{mark(relative, pattern)} · </span>}
            {mark(fullDate, pattern)}
          </span>
        </div>
      )
    }
    let name = relative || day.date
    let detail = relative ? fullDate : day.weekday
    let icon: ReactNode
    if (row.grouping === 'connection') {
      name = connectionName(row.item)
      icon = <span className="sq-color" />
      detail = row.collapsed ? `${relative || day.short} ${time}` : ''
    } else if (row.grouping === 'folder') {
      name = ('name' in query && query.folder) || t('savedQueries.ungrouped')
      icon = <Folder size={14} />
      detail = ''
    }
    return (
      <div className="sq-heading">
        {selection && (
          <QueryCheckbox
            {...selection}
            ids={row.ids}
            label={<span className="sr-only">{t('savedQueries.selectGroup', { name })}</span>}
          />
        )}
        <button
          className="sq-group"
          aria-expanded={!row.collapsed}
          onClick={() => {
            const start = starts.get(row.groupIndex)
            if (bodyRef.current && start !== undefined && bodyRef.current.scrollTop > start) {
              bodyRef.current.scrollTop = start
            }
            onToggle(row.key)
          }}
        >
          <ChevronRight size={13} className={row.collapsed ? 'twisty-icon' : 'twisty-icon open'} />
          {icon}
          <span
            className={row.grouping === 'date' && relative ? 'sq-title sq-relative' : 'sq-title'}
          >
            {mark(name, pattern)}
          </span>
          {detail && (
            <span className={row.grouping === 'connection' ? 'sq-time' : 'sq-date'}>
              {mark(detail, pattern)}
            </span>
          )}
          <span className="sq-count">{row.ids.length}</span>
        </button>
      </div>
    )
  }

  const renderRow = (row: StoredQueryRow): React.JSX.Element => {
    if (row.kind === 'group' || row.kind === 'day') return heading(row)
    const { item } = row
    const { query, connection, time } = item
    const group = rows[row.groupIndex]
    const byConnection = group.kind === 'group' && group.grouping === 'connection'
    if (row.kind === 'run') {
      return (
        <div className="sq-run">
          {source(item, byConnection)}
          <span className="sq-count">{t('savedQueries.runCount', { count: row.count })}</span>
        </div>
      )
    }
    const saved = 'name' in query
    const summary = saved ? undefined : (query.summary ?? (query.ok ? 'ok' : 'error'))
    const content = saved ? (
      <span className="sq-saved">
        <span className="sq-name">{mark(query.name, pattern)}</span>
        <span className="sq-sub">
          {source(item, byConnection)}
          <span className="sq-time">{mark(time, pattern)}</span>
        </span>
      </span>
    ) : (
      <>
        <span className="sq-time">{mark(time, pattern)}</span>
        <SyntaxCodePreview code={codePreview(query.code, row.matchAt)} pattern={pattern} />
        {!query.ok && <CircleAlert size={13} className="sq-error" aria-label={summary} />}
      </>
    )
    const className = saved ? 'sq-row' : 'sq-row sq-event'
    if (selection) {
      return <QueryCheckbox {...selection} className={className} ids={[query.id]} label={content} />
    }
    return (
      <Tooltip
        content={() => (
          <>
            <div className="mb-2 font-sans text-xs opacity-75">
              {[
                connection?.name ?? query.connectionId ?? connectionName(item),
                query.database,
                item.day,
                time,
                summary
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {formatTextPreview(query.code).text}
          </>
        )}
        variant="code"
        side="right"
      >
        <button
          className={className}
          onClick={() => onLoad(item)}
          onContextMenu={(e) => {
            if (!saved) return
            e.preventDefault()
            onMenu({ x: e.clientX, y: e.clientY, q: query })
          }}
        >
          {content}
        </button>
      </Tooltip>
    )
  }

  return (
    <div className="library-body" ref={bodyRef}>
      {!rows.length ? (
        <div className="sq-empty muted">
          {t(
            terms.length
              ? 'quickSearch.noResults'
              : view === 'saved'
                ? 'savedQueries.emptySaved'
                : 'savedQueries.emptyHistory'
          )}
        </div>
      ) : (
        <div className="sq-list" style={{ height: total }}>
          {virtualItems.map(({ index, key, size, start }) => {
            const row = rows[index]
            // Give each sticky header its group's full height so the next one pushes it out.
            const sticky = row.kind === 'group' || row.kind === 'run'
            const end = sticky ? (starts.get(row.endIndex) ?? total) : start + rowHeight(row)
            const style = {
              top: start,
              height: end - start,
              '--sq-color': row.item.connection?.color
            } as CSSProperties
            return (
              <div key={key} className={sticky ? 'sq-span' : 'sq-item'} style={style}>
                {sticky ? (
                  <div
                    style={{
                      position: 'sticky',
                      top: row.kind === 'group' ? 0 : GROUP_HEIGHT,
                      height: size
                    }}
                  >
                    {renderRow(row)}
                  </div>
                ) : (
                  renderRow(row)
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
