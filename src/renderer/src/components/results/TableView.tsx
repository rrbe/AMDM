import { toDocuments, type ResultRows } from '@renderer/lib/resultRows'
import { IS_WEB } from '@renderer/lib/platform'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent
} from 'react'
import { useTranslation } from 'react-i18next'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDown,
  ArrowUp,
  Braces,
  ChevronsUpDown,
  Copy,
  Eye,
  ListFilter,
  Pencil,
  Table2,
  TextCursorInput,
  Trash2
} from 'lucide-react'
import type { CollectionSort } from '@shared/types'
import { formatScalar, isExtended } from '@renderer/lib/ejson'
import { toInlineJsonTokens } from '@renderer/lib/format'
import {
  cellValue,
  deriveTableColumnGroups,
  isPlainObject,
  orderTableColumns,
  sortTableRows,
  type TableColumn,
  type TableSortDirection,
  type TableSortState
} from '@renderer/lib/tableShape'
import { MAX_AUTO_WIDTH, measureTableColumnWidths } from '@renderer/lib/tableColumnWidths'
import { useHorizontalReorder } from '@renderer/lib/useHorizontalReorder'
import { coerceEdit, editableText } from '@renderer/lib/cellEdit'
import { confirmDeleteDoc, docHasId, type DocActionContext } from '@renderer/lib/docActions'
import {
  allDocumentIndexes,
  computeVisibleSelection,
  selectedIndexesInOrder
} from '@renderer/lib/selection'
import { handleSelectAllShortcut } from '@renderer/lib/keyboardShortcuts'
import { getActiveResult, getActiveTab, useAppStore } from '@renderer/store/useAppStore'
import { ContextMenu, type ContextMenuEntry } from '@renderer/components/ContextMenu'
import {
  copyText,
  formatJsonPreview,
  plainScalarText,
  tableCellCopyText,
  toCsv,
  toPlainJson,
  toPlainKeyValue,
  toTsv
} from '@renderer/lib/resultCopy'
import { claimCopyFocus, useCopyHotkey } from '@renderer/lib/useCopyHotkey'
import i18n from '@renderer/i18n'
import { CellInput } from './CellInput'
import { DocEditor } from './DocEditor'
import { JsonPreviewModal, type JsonPreviewSource } from './JsonPreviewModal'
import { CellTooltip, Tooltip } from '@renderer/components/ui/Tooltip'
import { resourcePreview } from '@renderer/lib/resourcePreview'
import { ResourcePreview, useResourcePreviewSettings } from './ResourcePreview'
import { AdvancedJsonCopyModal } from './AdvancedJsonCopyModal'
import {
  jsonCopyMenuItems,
  resultExportMenuItem,
  type ExportDocuments
} from './documentFormatMenus'
import { useResultTimeZone } from './ResultTimeZone'

/**
 * Virtualized table.
 *
 * VIRTUALIZATION APPROACH:
 *  - ROWS are virtualized with `useVirtualizer`; only visible rows (+ overscan)
 *    exist in the DOM, so a 100k-doc result renders the same handful of rows.
 *  - Body columns are virtualized horizontally; the identity and focused column
 *    stay mounted. Headers remain mounted for keyboard navigation and dragging.
 *  - Loaded pages share cached field indexes in first-seen order. We
 *    show nested values inline by default; grouped mode gives object fields
 *    a second header row and independent child columns.
 *    EJSON wrappers ({$oid} etc.) are treated as scalar leaves.
 *  - The header sticks vertically; row handles and _id stay visible horizontally.
 *    Columns can fit sampled values or use a fixed width, and are resizable — drag the handle on a
 *    header cell's right edge; header and body share the per-column width.
 */

interface TableViewProps {
  docs: ResultRows
  displayDocs?: ResultRows
  fields?: string[]
  loading?: boolean
  onSelectFields: () => void
  fontSize: number
  selectedDocIndexes: Set<number>
  onSelectedDocIndexesChange: (selection: Set<number>) => void
  onDocumentOrderChange: (sourceIndexes: number[] | null) => void
  onExport: ExportDocuments
  /** When set, rows whose doc has an _id get Edit/Delete actions. */
  docCtx?: DocActionContext | null
}

const COL_WIDTH = 200
const MIN_COL_WIDTH = 60
const INDEX_COL_WIDTH = 56
const COLUMN_REORDER = {
  itemSelector: '.tbl-column-group[data-column]:not(.tbl-pinned-id)',
  idAttribute: 'data-column',
  ignoreSelector: '.tbl-col-resizer, .tbl-group-children',
  sortingClass: 'table-columns-sorting',
  draggingClass: 'tbl-column-dragging'
}

function columnStyle(width: number, index: number): CSSProperties {
  return {
    width,
    transform: `var(--reorder-offset-${index})`,
    zIndex: `var(--reorder-z-${index})`,
    transitionDuration: `var(--reorder-duration-${index}, 0ms)`
  }
}

export function TableView({
  docs,
  displayDocs = docs,
  fields,
  loading = false,
  onSelectFields,
  fontSize,
  selectedDocIndexes,
  onSelectedDocIndexesChange,
  onDocumentOrderChange,
  onExport,
  docCtx
}: TableViewProps): React.JSX.Element {
  const { t, i18n: tableI18n } = useTranslation()
  const parentRef = useRef<HTMLDivElement>(null)
  const setDocumentField = useAppStore((s) => s.setDocumentField)
  const fieldSort = useAppStore((s) => s.settings.resultFieldSort)
  const idFirst = useAppStore((s) => s.settings.resultIdFirst)
  const nestedDisplay = useAppStore((s) => s.settings.tableNestedDisplay)
  const columnOrder = useAppStore((s) => getActiveTab(s).tableColumnOrder)
  const setColumnOrder = useAppStore((s) => s.setTableColumnOrder)
  // Document open in the full-document modal editor (null = none).
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [preview, setPreview] = useState<{
    title: string
    value: unknown
    documentView?: boolean
    documentId?: unknown
    source?: JsonPreviewSource
  } | null>(null)
  // Inline edit: which cell, and whether the last commit failed validation.
  const [editing, setEditing] = useState<{ row: number; col: TableColumn } | null>(null)
  const editingFromMenu = useRef(false)
  const [editError, setEditError] = useState<string | null>(null)
  const autoWidth = useAppStore((s) => s.settings.tableAutoWidth)
  const timeZone = useResultTimeZone()
  const [colWidths, setColWidths] = useState(
    () => getActiveResult(useAppStore.getState())?.tableColumnWidths ?? {}
  )
  const [tableSort, setTableSort] = useState<TableSortState | null>(null)
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null)
  const endColumnDrag = useCallback(() => setDraggingGroup(null), [])
  // Selection: a set of whole rows, plus the one "focused" cell that gets an
  // extra overlay highlight on top of its (already selected) row. A single click
  // on any cell selects that whole row and focuses the cell; the # handle selects
  // a row without focusing a cell. Shift extends a row range, ⌘/Ctrl toggles —
  // but no modifier is needed: a plain click already selects the row.
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: TableColumn } | null>(null)
  const selectedRows = selectedDocIndexes
  const [anchorRow, setAnchorRow] = useState<number | null>(null)
  const [advancedCopy, setAdvancedCopy] = useState<unknown[] | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuEntry[] } | null>(null)

  const derivedGroups = useMemo(
    () => deriveTableColumnGroups(displayDocs, nestedDisplay, fieldSort, idFirst, fields),
    [displayDocs, nestedDisplay, fieldSort, idFirst, fields]
  )
  const groups = useMemo(() => {
    const byKey = new Map(derivedGroups.map((group) => [group.key, group]))
    return orderTableColumns([...byKey.keys()], columnOrder, idFirst).map((key) => byKey.get(key)!)
  }, [derivedGroups, columnOrder, idFirst])
  const columns = useMemo(() => groups.flatMap((group) => group.columns), [groups])
  const measuredWidths = useMemo(
    () => (autoWidth ? measureTableColumnWidths(columns, displayDocs, fontSize, timeZone) : null),
    [autoWidth, columns, displayDocs, fontSize, timeZone]
  )
  const [widthLimit, setWidthLimit] = useState(MAX_AUTO_WIDTH)
  const showTable = !loading && docs.length > 0
  useLayoutEffect(() => {
    const element = parentRef.current
    if (!autoWidth || !showTable || !element) return
    const resize = (): void =>
      setWidthLimit(Math.min(MAX_AUTO_WIDTH, Math.floor(element.clientWidth * 0.3)))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [autoWidth, showTable])
  const widthOf = useCallback(
    (column: TableColumn): number => {
      if (colWidths[column.id] !== undefined) return colWidths[column.id]
      if (measuredWidths)
        return Math.max(MIN_COL_WIDTH, Math.min(widthLimit, measuredWidths.get(column.id)!))
      return column.path[0] === '_id'
        ? Math.max(COL_WIDTH, Math.ceil(fontSize * 0.61 * 24) + 28)
        : COL_WIDTH
    },
    [colWidths, measuredWidths, widthLimit, fontSize]
  )

  // Drag a header cell's right-edge handle to resize that column.
  const startColResize = (col: TableColumn, e: MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = widthOf(col)
    const resultId = getActiveResult(useAppStore.getState())?.id
    let widths = colWidths
    const onMove = (ev: globalThis.MouseEvent): void => {
      const w = Math.max(MIN_COL_WIDTH, startW + ev.clientX - startX)
      widths = { ...colWidths, [col.id]: w }
      setColWidths(widths)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (resultId && widths !== colWidths)
        useAppStore.getState().setTableColumnWidths(resultId, widths)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    setSelectedCell((cell) =>
      cell && columns.some((column) => column.id === cell.col.id) ? cell : null
    )
    setEditing((cell) =>
      cell && columns.some((column) => column.id === cell.col.id) ? cell : null
    )
  }, [columns])
  const hasPinnedId = idFirst && groups[0]?.key === '_id'
  const groupStyle = (width: number, groupIndex: number): CSSProperties =>
    hasPinnedId && groupIndex === 0
      ? { width, left: INDEX_COL_WIDTH }
      : columnStyle(width, groupIndex - Number(hasPinnedId))
  const headerHeight =
    (fontSize + 11) * (groups.some((group) => group.columns[0].path.length > 1) ? 2 : 1)
  const groupLayout = useMemo(() => {
    let left = INDEX_COL_WIDTH
    return groups.map((group) => {
      const width = group.columns.reduce((sum, column) => sum + widthOf(column), 0)
      const item = { id: group.key, left, width }
      left += width
      return item
    })
  }, [groups, widthOf])
  const reorderLayout = useMemo(
    () => groupLayout.slice(Number(hasPinnedId)),
    [groupLayout, hasPinnedId]
  )
  const moveColumn = useCallback(
    (source: string, target: string) => {
      if (source === target) return
      const next = groups.map((group) => group.key)
      const sourceIndex = next.indexOf(source)
      const targetIndex = next.indexOf(target)
      next.splice(sourceIndex, 1)
      next.splice(targetIndex, 0, source)
      setColumnOrder(next)
    },
    [groups, setColumnOrder]
  )
  useHorizontalReorder(
    parentRef,
    JSON.stringify(groups),
    COLUMN_REORDER,
    moveColumn,
    setDraggingGroup,
    endColumnDrag,
    reorderLayout
  )
  const sortColumnId = columns.find((column) => column.id === tableSort?.column)?.id
  const order = useMemo(() => {
    const sort =
      tableSort && sortColumnId
        ? { ...tableSort, column: JSON.parse(sortColumnId) as string[] }
        : null
    return sort
      ? sortTableRows(docs, sort, tableI18n.resolvedLanguage ?? tableI18n.language).map(
          (row) => row.sourceIndex
        )
      : null
  }, [docs, sortColumnId, tableSort, tableI18n.resolvedLanguage, tableI18n.language])

  useEffect(() => {
    onDocumentOrderChange(order)
  }, [onDocumentOrderChange, order])

  // Keep the uncontrolled editor mounted when its row scrolls out of view.
  const editingRow = useMemo(
    () => (editing ? (order?.indexOf(editing.row) ?? editing.row) : -1),
    [editing, order]
  )
  const rowVirtualizer = useVirtualizer({
    count: docs.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => fontSize + 11,
    overscan: 5,
    rangeExtractor: useCallback(
      (range) => {
        const rows = defaultRangeExtractor(range)
        if (editingRow >= 0 && editingRow < range.count && !rows.includes(editingRow)) {
          rows.push(editingRow)
          rows.sort((a, b) => a - b)
        }
        return rows
      },
      [editingRow]
    )
  })

  const columnLayout = useMemo(
    () =>
      groups.flatMap((group, groupIndex) =>
        group.columns.map((column) => ({ column, groupIndex, width: widthOf(column) }))
      ),
    [groups, widthOf]
  )
  const draggingColumnIndex = columnLayout.findIndex(
    (entry) => groups[entry.groupIndex].key === draggingGroup
  )
  const focusedColumnIndex = columns.findIndex(
    (column) => column.id === (editing?.col.id ?? selectedCell?.col.id)
  )
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => columnLayout[index].width,
    getItemKey: (index) => columns[index].id,
    paddingStart: INDEX_COL_WIDTH,
    overscan: 1,
    rangeExtractor: useCallback(
      (range) => {
        const indexes = new Set(defaultRangeExtractor(range))
        if (hasPinnedId) indexes.add(0)
        if (focusedColumnIndex >= 0) indexes.add(focusedColumnIndex)
        if (draggingColumnIndex >= 0) indexes.add(draggingColumnIndex)
        return [...indexes].sort((a, b) => a - b)
      },
      [hasPinnedId, focusedColumnIndex, draggingColumnIndex]
    )
  })
  const visibleColumns = columnVirtualizer.getVirtualItems()
  const visibleGroups = new Map<number, typeof visibleColumns>()
  for (const item of visibleColumns) {
    const groupIndex = columnLayout[item.index].groupIndex
    const items = visibleGroups.get(groupIndex) ?? []
    items.push(item)
    visibleGroups.set(groupIndex, items)
  }

  useEffect(() => columnVirtualizer.measure(), [columnLayout, columnVirtualizer])

  useEffect(() => rowVirtualizer.measure(), [fontSize, headerHeight, rowVirtualizer])

  useEffect(() => {
    setSelectedCell(null)
    setEditing(null)
    setEditError(null)
    setTableSort(null)
    setMenu(null)
  }, [nestedDisplay])

  const selectedInDisplayOrder = () =>
    order ? selectedIndexesInOrder(selectedRows, order) : [...selectedRows].sort((a, b) => a - b)

  // Match the context menu: a multi-row selection takes precedence over a cell.
  useCopyHotkey(() => {
    if (preview) return null
    if (selectedRows.size > 1 || (!selectedCell && selectedRows.size === 1)) {
      const picked =
        !order && selectedRows.size === docs.length
          ? toDocuments(docs)
          : selectedInDisplayOrder().map((index) => docs.at(index))
      return toPlainJson(picked.length === 1 ? picked[0] : picked)
    }
    return tableCellCopyText(
      docs,
      selectedCell ? { row: selectedCell.row, col: selectedCell.col.path } : null
    )
  })

  // Core row-selection logic shared by cell clicks and the # handle: plain = just
  // this row, Shift = range from the anchor, ⌘/Ctrl = toggle (see selection.ts).
  const applyRowSelection = (visibleRow: number, e: MouseEvent): void => {
    const { selection, anchor } = computeVisibleSelection(
      selectedRows,
      visibleRow,
      anchorRow,
      order,
      {
        shift: e.shiftKey,
        meta: e.metaKey,
        ctrl: e.ctrlKey
      }
    )
    onSelectedDocIndexesChange(selection)
    setAnchorRow(anchor)
  }
  // Single-click a cell: select its whole row AND focus that cell (cell overlay).
  const clickCell = (
    visibleRow: number,
    sourceRow: number,
    col: TableColumn,
    e: MouseEvent
  ): void => {
    setSelectedCell({ row: sourceRow, col })
    applyRowSelection(visibleRow, e)
  }
  // The # column selects the row without focusing any cell.
  const clickHandle = (visibleRow: number, e: MouseEvent): void => {
    setSelectedCell(null)
    applyRowSelection(visibleRow, e)
  }
  // A cell is inline-editable when we know the collection, the row's doc has an
  // _id, the column isn't _id, and the value is a supported scalar.
  const canEditCell = (row: number, col: TableColumn): boolean => {
    if (!docCtx || col.path[0] === '_id') return false
    const doc = docs.at(row)
    if (!docHasId(doc)) return false
    // A literal dotted key is readable/copyable, but Mongo's ordinary update
    // path syntax would target a nested field instead.
    if (col.path.some((key) => key.includes('.') || key.startsWith('$'))) return false
    const { present, value } = cellValue(doc, col.path)
    return present && editableText(value) != null
  }
  const startEditCell = (row: number, col: TableColumn): void => {
    editingFromMenu.current = true
    setEditError(null)
    setEditing({ row, col })
  }
  const commitCell = async (row: number, col: TableColumn, text: string): Promise<void> => {
    const doc = docs.at(row)
    if (!docCtx || !docHasId(doc)) return
    const { present, value } = cellValue(doc, col.path)
    if (!present) return
    const coerced = coerceEdit(value, text)
    if ('error' in coerced) {
      setEditError(coerced.error)
      return
    }
    const res = await setDocumentField({
      connectionId: docCtx.connectionId,
      database: docCtx.database,
      collection: docCtx.collection,
      id: doc._id,
      path: col.path.join('.'),
      valueEjson: JSON.stringify(coerced.value)
    })
    if (res.ok) {
      setEditing(null)
      setEditError(null)
    } else {
      setEditError(res.error ?? t('table.saveFailed'))
    }
  }

  const openMenu = (e: MouseEvent, row: number, col: TableColumn | null): void => {
    e.preventDefault()
    editingFromMenu.current = false
    // Right-clicking inside a multi-selection keeps it; otherwise focus this row
    // (and the cell under the cursor, if any).
    const selectedIndexes = selectedRows.has(row) ? selectedInDisplayOrder() : [row]
    if (!selectedRows.has(row)) {
      onSelectedDocIndexesChange(new Set([row]))
      setAnchorRow(row)
    }
    const copyCol =
      selectedRows.has(row) && (selectedRows.size > 1 || selectedCell === null) ? null : col
    setSelectedCell(copyCol ? { row, col: copyCol } : null)
    const doc = docs.at(row)
    const source: JsonPreviewSource | undefined = docCtx
      ? { ...docCtx, ...(docHasId(doc) ? { id: doc._id } : {}) }
      : undefined
    const items: ContextMenuEntry[] = [
      {
        label: t('result.dataMenu.view'),
        icon: <Eye size={16} strokeWidth={1.8} aria-hidden="true" />,
        onClick: () =>
          setPreview({
            title: t('result.documentPreviewTitle'),
            value: doc,
            documentView: true,
            source
          })
      },
      {
        label: t('result.selectFields'),
        icon: <ListFilter size={16} strokeWidth={1.8} aria-hidden="true" />,
        onClick: onSelectFields
      }
    ]
    if (docCtx && docHasId(doc)) {
      items.push({
        label: t('result.dataMenu.edit'),
        icon: <Pencil size={16} strokeWidth={1.8} aria-hidden="true" />,
        children: [
          {
            label: t('table.editDoc'),
            icon: <Pencil size={16} strokeWidth={1.8} aria-hidden="true" />,
            onClick: () => setEditIndex(row)
          },
          {
            label: t('table.editCell'),
            icon: <Pencil size={16} strokeWidth={1.8} aria-hidden="true" />,
            disabled: col == null || !canEditCell(row, col),
            onClick: () => {
              if (col != null) startEditCell(row, col)
            }
          }
        ]
      })
    }
    items.push({
      label: t('result.dataMenu.copy'),
      icon: <Copy size={16} strokeWidth={1.8} aria-hidden="true" />,
      children: tableCopyMenuItems(selectedIndexes, row, copyCol, docs, fieldSort, setAdvancedCopy)
    })
    if (!IS_WEB) items.push(resultExportMenuItem(() => onExport(selectedIndexes)))
    if (docCtx && docHasId(doc)) {
      items.push('separator')
      items.push({
        label: t('table.deleteDoc'),
        icon: <Trash2 size={16} strokeWidth={1.8} aria-hidden="true" />,
        danger: true,
        onClick: () => void confirmDeleteDoc(docCtx, doc._id)
      })
    }
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  if (docs.length === 0) {
    return <div className="center-msg muted">{t('table.noDocuments')}</div>
  }

  const openPreviewHint = t('table.doubleClickForFullInfo')
  const selectRowTip = t('table.selectRowTip')
  const bodyColumns = visibleColumns.map((item) => {
    const { column, groupIndex } = columnLayout[item.index]
    const style = groupStyle(item.size, groupIndex)
    if (!hasPinnedId || item.index !== 0) {
      style.position = 'absolute'
      style.left = item.start
    }
    return { column, style, colIndex: item.index + 2 }
  })
  const totalWidth = INDEX_COL_WIDTH + columns.reduce((sum, c) => sum + widthOf(c), 0)

  const editDoc = editIndex !== null ? docs.at(editIndex) : undefined

  const renderColumnHeader = (index: number, left?: number): React.JSX.Element => {
    const col = columns[index]
    return (
      <TableColumnHeader
        colIndex={index + 2}
        key={col.id}
        column={col}
        width={widthOf(col)}
        left={left}
        direction={tableSort?.column === col.id ? tableSort.direction : undefined}
        onResize={(event) => startColResize(col, event)}
        onSort={() =>
          setTableSort((current) => {
            if (current?.column !== col.id) return { column: col.id, direction: 'asc' }
            return current.direction === 'asc' ? { column: col.id, direction: 'desc' } : null
          })
        }
      />
    )
  }

  if (loading)
    return (
      <div className="center-msg muted" aria-busy="true">
        {t('common.loading')}
      </div>
    )

  return (
    <div
      ref={parentRef}
      className={`table-scroller${hasPinnedId ? ' has-pinned-id' : ''}`}
      // Focusable so a grid click claims the ⌘C hotkey: claimCopyFocus moves
      // focus off the query editor AND clears a selection lingering there
      // (user-select:none rows don't collapse it natively — useCopyHotkey would
      // defer to native copy, which copies nothing). Skip when the mousedown
      // lands in the inline cell editor so editing keeps focus.
      tabIndex={-1}
      onMouseDown={(e) => {
        if (!e.currentTarget.contains(e.target as Node)) return
        if (!(e.target as HTMLElement).closest('input, textarea, .cm-editor'))
          claimCopyFocus(parentRef.current)
      }}
      onKeyDown={(event) => {
        if (!docs.length || !handleSelectAllShortcut(event)) return
        setSelectedCell(null)
        onSelectedDocIndexesChange(allDocumentIndexes(docs.length))
      }}
    >
      <div
        className="tbl"
        role="table"
        aria-rowcount={docs.length + 1}
        aria-colcount={columns.length + 1}
        style={{ width: totalWidth, height: rowVirtualizer.getTotalSize() + headerHeight }}
      >
        {/* Sticky header */}
        <div
          className="tbl-head"
          role="row"
          aria-rowindex={1}
          style={{ width: totalWidth, height: headerHeight }}
        >
          <div
            className="tbl-th idx"
            role="columnheader"
            aria-colindex={1}
            style={{ width: INDEX_COL_WIDTH }}
          >
            #
          </div>
          {[...visibleGroups].map(([groupIndex, items]) => {
            const group = groups[groupIndex]
            const layout = groupLayout[groupIndex]
            return (
              <div
                key={group.key}
                className={`tbl-column-group${idFirst && group.key === '_id' ? ' tbl-pinned-id' : ''}`}
                data-column={group.key}
                style={
                  hasPinnedId && groupIndex === 0
                    ? groupStyle(layout.width, groupIndex)
                    : {
                        ...groupStyle(layout.width, groupIndex),
                        position: 'absolute',
                        left: layout.left
                      }
                }
              >
                {group.columns[0].path.length > 1 ? (
                  <>
                    <div className="tbl-group-title" aria-hidden="true">
                      <Tooltip content={group.key}>
                        <span className="tbl-col-label">{group.key}</span>
                      </Tooltip>
                    </div>
                    <div className="tbl-group-children" style={{ position: 'relative' }}>
                      {items.map((item) =>
                        renderColumnHeader(item.index, item.start - layout.left)
                      )}
                    </div>
                  </>
                ) : (
                  renderColumnHeader(items[0].index)
                )}
              </div>
            )
          })}
        </div>

        {/* Virtualized rows */}
        {rowVirtualizer.getVirtualItems().map((vi) => {
          const sourceIndex = order?.[vi.index] ?? vi.index
          const doc = docs.at(sourceIndex)
          return (
            <div
              key={sourceIndex}
              role="row"
              aria-rowindex={vi.index + 2}
              className={`tbl-row${selectedRows.has(sourceIndex) ? ' selected' : ''}`}
              style={{ transform: `translateY(${vi.start + headerHeight}px)`, width: totalWidth }}
            >
              <Tooltip content={selectRowTip}>
                <div
                  className="tbl-td idx idx-select"
                  role="rowheader"
                  aria-colindex={1}
                  style={{ width: INDEX_COL_WIDTH }}
                  onClick={(e) => clickHandle(vi.index, e)}
                  onContextMenu={(e) => openMenu(e, sourceIndex, null)}
                >
                  {vi.index + 1}
                </div>
              </Tooltip>
              {bodyColumns.map(({ column: col, style, colIndex }) => (
                <Cell
                  key={col.id}
                  colIndex={colIndex}
                  doc={doc}
                  column={col}
                  style={style}
                  selected={selectedCell?.row === sourceIndex && selectedCell?.col.id === col.id}
                  editing={editing?.row === sourceIndex && editing?.col.id === col.id}
                  editError={editError}
                  openPreviewHint={openPreviewHint}
                  onClick={(e) => clickCell(vi.index, sourceIndex, col, e)}
                  onOpen={(value) =>
                    setPreview({
                      title: col.path.join('.'),
                      value,
                      documentId: docHasId(doc) ? doc._id : undefined,
                      source: docCtx
                        ? { ...docCtx, ...(docHasId(doc) ? { id: doc._id } : {}), field: col.path }
                        : undefined
                    })
                  }
                  onCommit={(text) => void commitCell(sourceIndex, col, text)}
                  onCancel={() => {
                    setEditing(null)
                    setEditError(null)
                  }}
                  onContextMenu={(e) => openMenu(e, sourceIndex, col)}
                />
              ))}
            </div>
          )
        })}
      </div>

      {docCtx && editIndex !== null && docHasId(editDoc) && (
        <DocEditor
          connectionId={docCtx.connectionId}
          database={docCtx.database}
          collection={docCtx.collection}
          id={editDoc._id}
          onClose={() => setEditIndex(null)}
        />
      )}

      {preview && (
        <JsonPreviewModal
          title={preview.title}
          value={preview.value}
          fontSize={fontSize}
          documentView={preview.documentView}
          documentId={preview.documentId}
          source={preview.source}
          onValueChange={(value) =>
            setPreview((current) => (current ? { ...current, value } : current))
          }
          onClose={() => setPreview(null)}
        />
      )}

      {advancedCopy && (
        <AdvancedJsonCopyModal documents={advancedCopy} onClose={() => setAdvancedCopy(null)} />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onClose={() => setMenu(null)}
          finalFocus={() => !editingFromMenu.current}
        />
      )}
    </div>
  )
}

function TableColumnHeader({
  column,
  colIndex,
  width,
  left,
  direction,
  onSort,
  onResize
}: {
  column: TableColumn
  colIndex: number
  width: number
  left?: number
  direction?: TableSortDirection
  onSort: () => void
  onResize: (event: MouseEvent) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const label = t(
    direction === undefined
      ? 'table.sortAscending'
      : direction === 'asc'
        ? 'table.sortDescending'
        : 'table.clearSort',
    {
      column: column.path.join('.')
    }
  )
  return (
    <div
      className="tbl-th"
      data-column-path={column.id}
      style={{ width, ...(left === undefined ? {} : { position: 'absolute', left }) }}
      role="columnheader"
      aria-colindex={colIndex}
      aria-label={column.path.join('.')}
      aria-sort={
        direction === undefined ? 'none' : direction === 'asc' ? 'ascending' : 'descending'
      }
    >
      <Tooltip content={label}>
        <button
          type="button"
          className={`tbl-sort-trigger${direction ? ' active' : ''}`}
          aria-label={label}
          onClick={onSort}
        >
          <span className="tbl-col-label">{column.label}</span>
          {direction === 'asc' ? (
            <ArrowUp size={13} aria-hidden="true" />
          ) : direction === 'desc' ? (
            <ArrowDown size={13} aria-hidden="true" />
          ) : (
            <ChevronsUpDown size={13} className="tbl-sort-idle" aria-hidden="true" />
          )}
        </button>
      </Tooltip>
      <span className="tbl-col-resizer" onMouseDown={onResize} />
    </div>
  )
}

/** Right-click copy menu for a table cell / row(s). */
function tableCopyMenuItems(
  rows: number[],
  row: number,
  col: TableColumn | null,
  docs: ResultRows,
  fieldSort: CollectionSort,
  openAdvanced: (documents: unknown[]) => void
): ContextMenuEntry[] {
  if (col === null) {
    const selected = rows.map((index) => docs.at(index))
    return [
      ...jsonCopyMenuItems(selected, (text) => void copyText(text), openAdvanced),
      {
        label: i18n.t('result.copy.csv'),
        icon: <Table2 size={16} strokeWidth={1.8} aria-hidden="true" />,
        onClick: () => void copyText(toCsv(selected, fieldSort))
      },
      {
        label: i18n.t('result.copy.tsv'),
        icon: <Table2 size={16} strokeWidth={1.8} aria-hidden="true" />,
        onClick: () => void copyText(toTsv(selected, fieldSort))
      }
    ]
  }
  const cell = cellValue(docs.at(row), col.path)
  return [
    {
      label: i18n.t('result.dataMenu.copyKey'),
      icon: <TextCursorInput size={16} strokeWidth={1.8} aria-hidden="true" />,
      onClick: () => void copyText(col.path.join('.'))
    },
    {
      label: i18n.t('result.dataMenu.copyValue'),
      icon: <Copy size={16} strokeWidth={1.8} aria-hidden="true" />,
      disabled: !cell.present,
      onClick: () => void copyText(plainScalarText(cell.value))
    },
    {
      label: i18n.t('result.dataMenu.copyKeyValue'),
      icon: <Braces size={16} strokeWidth={1.8} aria-hidden="true" />,
      disabled: !cell.present,
      onClick: () => void copyText(toPlainKeyValue(col.path.join('.'), cell.value))
    }
  ]
}

function Cell({
  doc,
  column,
  colIndex,
  style,
  selected,
  editing,
  editError,
  openPreviewHint,
  onClick,
  onOpen,
  onCommit,
  onCancel,
  onContextMenu
}: {
  doc: unknown
  column: TableColumn
  colIndex: number
  style: CSSProperties
  selected: boolean
  editing: boolean
  editError: string | null
  openPreviewHint: string
  onClick: (e: MouseEvent) => void
  onOpen: (value: unknown) => void
  onCommit: (text: string) => void
  onCancel: () => void
  onContextMenu: (e: MouseEvent) => void
}): React.JSX.Element {
  const timeZone = useResultTimeZone()
  const previewSettings = useResourcePreviewSettings()
  const [hovered, setHovered] = useState(false)
  const { present, value } = cellValue(doc, column.path)
  const cellCls = `tbl-td${column.path[0] === '_id' ? ' tbl-pinned-id' : ''}${selected ? ' selected' : ''}`

  if (editing) {
    return (
      <div className={cellCls} role="cell" aria-colindex={colIndex} style={style}>
        <CellInput
          initial={editableText(value) ?? ''}
          error={editError}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      </div>
    )
  }

  if (!present) {
    return (
      <div
        className={cellCls}
        role="cell"
        aria-colindex={colIndex}
        style={style}
        onClick={onClick}
        onContextMenu={onContextMenu}
      >
        <span className="empty">—</span>
      </div>
    )
  }
  const expandable = Array.isArray(value) || (isPlainObject(value) && !isExtended(value))
  const tokens = expandable ? toInlineJsonTokens(value, timeZone) : null
  const scalar = tokens ? null : formatScalar(value, timeZone)
  const resource = resourcePreview(value, previewSettings)
  const scalarContent = scalar && (
    <span className={`v-${scalar.type}`}>
      {column.path[0] === '_id' && scalar.type === 'objectId'
        ? plainScalarText(value)
        : scalar.text}
    </span>
  )
  // Keep the cell mounted across pointer entry. Only the hovered scalar needs
  // a tooltip trigger; keyboard-focusable values keep their focus trigger.
  if (scalar && !resource) {
    return (
      <div
        className={cellCls}
        role="cell"
        aria-colindex={colIndex}
        style={style}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setHovered(true)
        }}
        onClick={onClick}
        onContextMenu={onContextMenu}
      >
        {scalarContent}
        {hovered && scalar.text.trim() && <CellTooltip text={scalar.text} />}
      </div>
    )
  }
  return (
    <Tooltip
      content={
        resource
          ? () => <ResourcePreview key={resource.url} resource={resource} />
          : () => formatJsonPreview(value, { timeZone }).text
      }
      footer={expandable ? openPreviewHint : undefined}
      variant={resource ? 'image' : 'code'}
    >
      <div
        className={cellCls}
        role="cell"
        aria-colindex={colIndex}
        style={{ ...style, cursor: expandable ? 'pointer' : undefined }}
        onClick={onClick}
        onDoubleClick={expandable ? () => onOpen(value) : undefined}
        onContextMenu={onContextMenu}
      >
        {tokens ? (
          <span
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onOpen(value)
              }
            }}
          >
            {tokens.map((token, index) => (
              <span key={index} className={token.cls}>
                {token.text}
              </span>
            ))}
          </span>
        ) : (
          scalarContent
        )}
      </div>
    </Tooltip>
  )
}
