import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip } from '@renderer/components/ui/Tooltip'
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import {
  indentFor,
  visibleJsonLineIndexes,
  type JsonLine,
  type JsonLineSource,
  type JsonToken
} from '@renderer/lib/format'
import { claimCopyFocus } from '@renderer/lib/useCopyHotkey'
import { resultSelectionText } from '@renderer/lib/resultTextSelection'
import { useJsonSelection } from '@renderer/lib/useJsonSelection'

interface FoldableLine {
  depth: number
  text: string
  tokens?: JsonToken[]
  fold?: JsonLine['fold']
}

export interface JsonFoldingState {
  collapsedLines: number[]
  onChange: (lines: number[]) => void
}

interface Props<T extends FoldableLine> {
  lines: T[] | JsonLineSource<T>
  fontSize: number
  controlsContainer: HTMLElement | null
  folding?: JsonFoldingState
  rowClassName?: (line: T) => string
  rowSpacing?: (lineIndex: number) => number
  allSelected?: boolean
  disabled?: boolean
  includeRootInCollapseAll?: boolean
  onMouseDown?: () => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
}

const EMPTY_COLLAPSED = new Set<number>()

/** Shared fold controls and line virtualization for JSON results, explain, and printjson. */
export function FoldableJsonLines<T extends FoldableLine>({
  lines,
  fontSize,
  controlsContainer,
  folding,
  rowClassName,
  rowSpacing,
  allSelected = false,
  disabled = false,
  includeRootInCollapseAll = false,
  onMouseDown,
  onContextMenu
}: Props<T>): React.JSX.Element {
  const { t } = useTranslation()
  const scrollRef = useRef<HTMLDivElement>(null)
  useJsonSelection(scrollRef)
  const [foldState, setFoldState] = useState<{
    lines: Props<T>['lines'] | null
    collapsed: Set<number>
  }>(() => ({
    lines: folding ? null : lines,
    collapsed: new Set()
  }))
  const savedCollapsed = useMemo(
    () => (folding ? new Set(folding.collapsedLines) : null),
    [folding?.collapsedLines]
  )
  const collapsed =
    savedCollapsed ?? (foldState.lines === lines ? foldState.collapsed : EMPTY_COLLAPSED)
  const foldable = useMemo(() => {
    const indexes: number[] = []
    if (!Array.isArray(lines)) return indexes
    lines.forEach((line, index) => {
      if (line.fold && (includeRootInCollapseAll || line.depth > 0)) indexes.push(index)
    })
    return indexes
  }, [lines, includeRootInCollapseAll])
  const hasFoldable = Array.isArray(lines)
    ? foldable.length > 0
    : lines.hasFoldable(includeRootInCollapseAll)
  const hasCollapsed = collapsed.size > 0
  const visible = useMemo(
    () =>
      Array.isArray(lines)
        ? visibleJsonLineIndexes(lines, collapsed)
        : lines.visibleRows(collapsed),
    [lines, collapsed]
  )
  const rowHeight = Math.max(22, fontSize + 8)
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) =>
      rowHeight + (rowSpacing?.(Array.isArray(visible) ? visible[i] : visible.at(i)) ?? 0),
    overscan: 20
  })

  const spacedRows = rowSpacing && visible
  useLayoutEffect(() => virtualizer.measure(), [fontSize, rowSpacing, spacedRows, virtualizer])

  const setCollapsed = (update: (current: Set<number>) => Set<number>): void => {
    if (folding) {
      folding.onChange([...update(collapsed)])
    } else
      setFoldState((previous) => ({
        lines,
        collapsed: update(previous.lines === lines ? previous.collapsed : new Set())
      }))
    window.getSelection()?.removeAllRanges()
  }

  return (
    <div className="foldable-json-lines" style={{ fontSize }}>
      {hasFoldable &&
        controlsContainer &&
        createPortal(
          <Tooltip content={t(hasCollapsed ? 'json.expandAll' : 'json.collapseAll')}>
            <button
              type="button"
              disabled={disabled}
              className="json-fold-action"
              aria-label={t(hasCollapsed ? 'json.expandAll' : 'json.collapseAll')}
              aria-expanded={!hasCollapsed}
              onClick={(event) => {
                event.preventDefault()
                setCollapsed(() =>
                  hasCollapsed
                    ? new Set()
                    : new Set(
                        Array.isArray(lines)
                          ? foldable
                          : lines.foldableIndexes(includeRootInCollapseAll)
                      )
                )
              }}
            >
              {hasCollapsed ? (
                <ChevronsUpDown size={14} aria-hidden="true" />
              ) : (
                <ChevronsDownUp size={14} aria-hidden="true" />
              )}
            </button>
          </Tooltip>,
          controlsContainer
        )}
      <div
        ref={scrollRef}
        className={`virtual-scroller json-body${allSelected ? ' all-selected' : ''}`}
        tabIndex={-1}
        onCopy={(event) => {
          const text = resultSelectionText(event.currentTarget)
          if (text === null) return
          event.clipboardData.setData('text/plain', text)
          event.preventDefault()
        }}
        onMouseDown={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) return
          onMouseDown?.()
          claimCopyFocus(scrollRef.current)
        }}
        onContextMenu={onContextMenu}
      >
        <div className="virtual-inner" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const index = Array.isArray(visible) ? visible[item.index] : visible.at(item.index)
            const line = Array.isArray(lines) ? lines[index] : lines.getLine(index)
            const fold = line.fold
            const isCollapsed = fold != null && collapsed.has(index)
            const toggle = (): void =>
              setCollapsed((current) => {
                const next = new Set(current)
                if (next.has(index)) next.delete(index)
                else next.add(index)
                return next
              })
            return (
              <div
                key={index}
                className={`vrow json-line${rowClassName ? ` ${rowClassName(line)}` : ''}`}
                data-spaced={item.size > rowHeight || undefined}
                style={{
                  transform: `translateY(${item.start}px)`,
                  height: item.size,
                  paddingTop: item.size - rowHeight || undefined
                }}
              >
                {line.fold && (
                  <button
                    type="button"
                    disabled={disabled}
                    className="json-fold-toggle"
                    aria-label={t(isCollapsed ? 'json.expandNode' : 'json.collapseNode')}
                    aria-expanded={!isCollapsed}
                    onClick={toggle}
                  >
                    <ChevronRight size={12} aria-hidden="true" />
                  </button>
                )}
                <pre>
                  {indentFor(line.depth)}
                  {line.tokens
                    ? line.tokens.map((token, tokenIndex) => (
                        <span
                          key={tokenIndex}
                          className={token.cls}
                          data-copy-text={token.copyText}
                        >
                          {token.text}
                        </span>
                      ))
                    : line.text}
                  {isCollapsed && fold && (
                    <>
                      <button
                        type="button"
                        disabled={disabled}
                        className="json-fold-summary"
                        aria-label={t('json.expandNode')}
                        onClick={(event) => {
                          event.currentTarget
                            .closest('.json-line')
                            ?.querySelector<HTMLButtonElement>('.json-fold-toggle')
                            ?.focus()
                          toggle()
                        }}
                      >
                        …
                      </button>
                      <span className="json-punct">{fold.closeText}</span>
                    </>
                  )}
                </pre>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
