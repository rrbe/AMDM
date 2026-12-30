import { SelectionIndicator } from '@renderer/components/common/SelectionIndicator'
import { resultRows, type ResultRows } from '@renderer/lib/resultRows'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import {
  Braces,
  ChartColumn,
  Check,
  Copy,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Network,
  Table,
  Table2
} from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import { RESULT_VIEWS, type ShellResult } from '@shared/types'
import { useAppStore, getActiveTab, getActiveResult } from '@renderer/store/useAppStore'
import type { ResultChartConfig } from '@renderer/lib/resultChart'
import { RESULT_VIEW_LABELS, type ResultFoldView } from '@renderer/lib/tabs'
import { resolveResultTimeZone } from '@renderer/lib/dateTimeZone'
import { docActionContext } from '@renderer/lib/docActions'
import { copyText, toCsv, toTsv } from '@renderer/lib/resultCopy'
import { IS_WEB } from '@renderer/lib/platform'
import { selectDisplayFields } from '@renderer/lib/resultFields'
import { useResultFieldInfo } from '@renderer/lib/useResultFieldInfo'
import { isPlainObject } from '@renderer/lib/tableShape'
import { isExtended } from '@renderer/lib/ejson'
import { ResultFieldSelect } from './ResultFieldSelect'
import { Modal } from '@renderer/components/common/Modal'
import { consoleText } from '@renderer/lib/consoleOutput'
import { allDocumentIndexes, selectedIndexesInOrder } from '@renderer/lib/selection'
import { ContextMenu } from '@renderer/components/ContextMenu'
import { Radio, RadioGroup } from '@renderer/components/ui/RadioGroup'
import { Tooltip } from '@renderer/components/ui/Tooltip'
import type { ResultExportSource } from '@renderer/components/io/ExportModal'
import {
  hasOpenShortcutLayer,
  isAppShortcutEnabled,
  isMacPlatform,
  primaryDigitIndex
} from '@renderer/lib/keyboardShortcuts'
import { ResultTabStrip } from './ResultTabStrip'
import { ResultMeta, ResultPager, PageSizeControl } from './ResultPaging'
import { ResultDisplayOptions } from './ResultDisplayOptions'
import { TreeView } from './TreeView'
import { JsonView } from './JsonView'
import { TableView } from './TableView'
import { GridView } from './GridView'
import { ExplainView } from './ExplainView'
import { ConsoleView } from './ConsoleView'
import { AdvancedJsonCopyModal } from './AdvancedJsonCopyModal'
import { jsonCopyMenuItems, resultExportMenuItem } from './documentFormatMenus'
import { ResultTimeZoneContext } from './ResultTimeZone'
import { ResourcePreviewContext } from './ResourcePreview'

const DEFAULT_CHART_CONFIG: ResultChartConfig = { type: 'bar', dimension: '', metrics: [] }
const ChartView = lazy(async () => ({ default: (await import('./ChartView')).ChartView }))

const EMPTY_FOLDED_LINES: number[] = []
function ViewShortcutHint({ number }: { number: number }): React.JSX.Element {
  return (
    <span
      className="result-view-shortcut absolute inset-y-0 right-0 my-auto inline-flex h-fit"
      data-view-shortcut-number={number}
      aria-hidden="true"
    >
      <span className="document-tab-shortcut bg-muted!">
        {isMacPlatform() ? '⌘' : 'Ctrl'}
        {number}
      </span>
    </span>
  )
}

interface ResultPanelProps {
  expanded: boolean
  onExport: (source: ResultExportSource) => void
  onExpandedChange: (expanded: boolean) => void
  showViewShortcutHints: boolean
  showTabShortcutHints: boolean
}

/**
 * Result-tab strip (one tab per run) + view switcher (Tree | JSON | Table | Grid | Chart, plus
 * Console when the run printed output) + metadata bar for the focused result.
 * Handles every ShellResult.kind: 'documents', 'value', 'ack', 'explain',
 * 'error'. A run whose only product is its output (final value null/undefined)
 * lands on Console automatically; a run with a real result keeps the data view
 * and offers Console alongside.
 */
export function ResultPanel(props: ResultPanelProps): React.JSX.Element {
  const dateTimeZone = useAppStore((s) => s.settings.dateTimeZone)
  const previewSettings = useAppStore((s) => {
    const connectionId = getActiveResult(s)?.query?.connectionId ?? getActiveTab(s).connectionId
    return s.connections.find((connection) => connection.id === connectionId)
  })
  const timeZone = resolveResultTimeZone(dateTimeZone)
  return (
    <ResultTimeZoneContext value={timeZone}>
      <ResourcePreviewContext value={previewSettings}>
        <ResultPanelContent {...props} />
      </ResourcePreviewContext>
    </ResultTimeZoneContext>
  )
}

function ResultPanelContent({
  expanded,
  onExport,
  onExpandedChange,
  showViewShortcutHints,
  showTabShortcutHints
}: ResultPanelProps): React.JSX.Element {
  const { t } = useTranslation()
  const results = useAppStore((s) => getActiveTab(s).results)
  const active = useAppStore((s) => getActiveResult(s))
  const result = active?.result ?? null
  const loadMoreResult = useAppStore((s) => s.loadMoreResult)
  const appendKey =
    active?.pageMode && result?.resultId ? `${result.resultId}:${active.pageMode}` : undefined
  const visibleFields = useAppStore((s) => getActiveTab(s).visibleFields)
  const setVisibleFields = useAppStore((s) => s.setVisibleFields)
  // Normalize to a documents array for the result views. 'value' / 'ack' get
  // wrapped in a single-element array so the same renderers apply uniformly.
  const docs = useMemo(() => (result ? normalizeDocs(result) : []), [result])
  const gridState = active?.grid
  const enabledViews = useAppStore((s) => s.settings.enabledResultViews)
  const views = enabledViews.filter((mode) => mode !== 'chart' || result?.kind === 'documents')
  const view =
    active?.resultView && views.includes(active.resultView) ? active.resultView : views[0]
  const fieldSort = useAppStore((s) => s.settings.resultFieldSort)
  const fieldInfo = useResultFieldInfo(docs, view === 'table' || view === 'chart', appendKey)
  const displayFields = useMemo(() => {
    if (!fieldInfo) return []
    if (visibleFields === null) return fieldInfo.fields
    const selected = new Set(visibleFields)
    return fieldInfo.fields.filter((field) => selected.has(field))
  }, [fieldInfo, visibleFields])
  const noVisibleFields = useMemo(() => {
    if (visibleFields === null || docs.length === 0) return false
    if (fieldInfo) return fieldInfo.allDocuments && displayFields.length === 0
    for (const doc of docs) {
      if (
        !isPlainObject(doc) ||
        isExtended(doc) ||
        visibleFields.some((field) => Object.hasOwn(doc, field))
      )
        return false
    }
    return true
  }, [docs, visibleFields, fieldInfo, displayFields])
  const filterTableColumns = view === 'table' && fieldInfo?.allDocuments
  const displayDocs = useMemo(
    () =>
      noVisibleFields || view !== 'table' || !fieldInfo || filterTableColumns
        ? docs
        : selectDisplayFields(docs, visibleFields),
    [docs, visibleFields, noVisibleFields, filterTableColumns, view, fieldInfo]
  )
  const dataFontSize = useAppStore((s) => s.settings.dataFontSize)
  const gridHeightMode = useAppStore((s) => s.settings.gridHeightMode)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const keyboardShortcutsEnabled = useAppStore((s) => s.settings.keyboardShortcutsEnabled)
  const disabledKeyboardShortcuts = useAppStore((s) => s.settings.disabledKeyboardShortcuts)
  const primaryKey = isMacPlatform() ? '⌘' : 'Ctrl+'
  const viewShortcutEnabled = isAppShortcutEnabled(
    keyboardShortcutsEnabled,
    disabledKeyboardShortcuts,
    'resultView'
  )
  const setChartConfig = useAppStore((s) => s.setResultChartConfig)
  const setView = useAppStore((s) => s.setResultView)
  const setResultFoldedLines = useAppStore((s) => s.setResultFoldedLines)
  const foldingFor = (view: ResultFoldView) => ({
    collapsedLines: active?.foldedLines?.[view] ?? EMPTY_FOLDED_LINES,
    onChange: (lines: number[]) => setResultFoldedLines(view, lines)
  })
  const docCtx = docActionContext(result, active?.query ?? null)
  const [fieldModalOpen, setFieldModalOpen] = useState(false)
  const openFieldModal = useCallback(() => {
    window.setTimeout(() => setFieldModalOpen(true), 0)
  }, [])
  const [foldControls, setFoldControls] = useState<HTMLSpanElement | null>(null)
  // Anchor for the "copy all" format dropdown (null = closed).
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number } | null>(null)
  const [selectedDocIndexes, setSelectedDocIndexes] = useState<Set<number>>(() => new Set())
  const [tableDocumentOrder, setTableDocumentOrder] = useState<number[] | null>(null)
  const [advancedCopy, setAdvancedCopy] = useState<unknown[] | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copiedTimer = useRef<number | null>(null)
  const copyAttempt = useRef(0)

  useEffect(
    () => () => {
      copyAttempt.current += 1
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
    },
    []
  )

  const hasOutput = !!result?.output?.length
  const autoConsole = result?.preferConsole || (result?.kind === 'value' && result.data == null)
  const chooseConsole = useAppStore((s) => s.setResultConsole)
  const showConsole = hasOutput && (active?.showConsole ?? autoConsole)
  const copyFeedbackKey = `${active?.id ?? ''}:${result?.kind === 'error' ? 'error' : showConsole ? 'console' : view}`
  const copied = copiedKey === copyFeedbackKey
  const copyWithFeedback = (text: string): void => {
    const attempt = ++copyAttempt.current
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
    copiedTimer.current = null
    setCopiedKey(null)
    void copyText(text).then((ok) => {
      if (!ok || attempt !== copyAttempt.current) return
      setCopiedKey(copyFeedbackKey)
      copiedTimer.current = window.setTimeout(() => {
        setCopiedKey(null)
        copiedTimer.current = null
      }, 1500)
    })
  }
  const switchable = !!result && result.kind !== 'error' && result.kind !== 'explain'
  useLayoutEffect(() => {
    if (switchable && view && active?.resultView !== view) setView(view)
  }, [switchable, view, active?.resultView, setView])

  // Cmd+1–5 (Ctrl elsewhere) selects Tree, JSON, Table, Grid, or available Console.
  useEffect(() => {
    if (
      !switchable ||
      !isAppShortcutEnabled(keyboardShortcutsEnabled, disabledKeyboardShortcuts, 'resultView')
    )
      return
    const onKey = (e: KeyboardEvent): void => {
      if (hasOpenShortcutLayer()) return
      const index = primaryDigitIndex(e, isMacPlatform())
      if (index === 4) {
        if (!hasOutput) return
        e.preventDefault()
        e.stopPropagation()
        chooseConsole(true)
        return
      }
      const target = index == null ? undefined : RESULT_VIEWS[index]
      if (!target || !enabledViews.includes(target)) return
      e.preventDefault()
      e.stopPropagation()
      chooseConsole(false)
      setView(target)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [
    switchable,
    enabledViews,
    hasOutput,
    chooseConsole,
    setView,
    disabledKeyboardShortcuts,
    keyboardShortcutsEnabled
  ])

  useEffect(() => {
    if (!result && expanded) onExpandedChange(false)
  }, [result, expanded, onExpandedChange])

  const pagedData = appendKey ? undefined : result?.data
  useEffect(() => {
    setSelectedDocIndexes(new Set())
  }, [active?.id, appendKey, pagedData])

  useEffect(() => {
    if (view !== 'table') setTableDocumentOrder(null)
  }, [view])

  const strip =
    results.length > 0 ? (
      <ResultTabStrip
        results={results}
        activeId={active?.id ?? null}
        showShortcutHints={showTabShortcutHints}
      />
    ) : null

  if (!result) {
    return (
      <div className="result-panel">
        {strip}
        <div className="result-body">
          <div className="center-msg muted">{t('result.noResults')}</div>
        </div>
      </div>
    )
  }

  if (result.kind === 'error') {
    // The output printed before the failure is often the best clue — keep it
    // visible under the error.
    return (
      <div className="result-panel">
        {strip}
        <ErrorView
          result={result}
          compact={hasOutput}
          actions={
            <>
              {hasOutput && <ResultDisplayOptions />}
              <span className="inline-flex" ref={setFoldControls} />
            </>
          }
          copied={copied}
          onCopy={copyWithFeedback}
          expanded={expanded}
          onExpandedChange={onExpandedChange}
        />
        {hasOutput && (
          <div className="result-body">
            <ConsoleView
              folding={foldingFor('console')}
              output={result.output!}
              fontSize={dataFontSize}
              truncated={result.outputTruncated}
              controlsContainer={foldControls}
            />
          </div>
        )}
      </div>
    )
  }

  // Explain has its own dedicated visualizer; the tree/json/table switcher and
  // doc actions don't apply to it.
  if (result.kind === 'explain') {
    return (
      <div className="result-panel">
        {strip}
        <div className="result-bar">
          <span className="explain-tag">{t('result.explainTag')}</span>
          <span className="result-bar-spacer" />
          <ResultMeta result={result} executedAt={active!.executedAt} />
          <ResultDisplayOptions />
          <ResultExpandButton expanded={expanded} onExpandedChange={onExpandedChange} />
        </div>
        <div className="result-body explain-body">
          <ExplainView folding={foldingFor('explain')} plan={result.data} fontSize={dataFontSize} />
        </div>
      </div>
    )
  }

  const openResultExport = (contextIndexes?: number[]): void => {
    const selection =
      contextIndexes ??
      (view === 'table' && tableDocumentOrder
        ? selectedIndexesInOrder(selectedDocIndexes, tableDocumentOrder)
        : [...selectedDocIndexes].sort((a, b) => a - b))
    onExport({
      kind: 'result',
      documents: docs,
      resultId: result.resultId,
      sessionOwner: active?.sessionOwner,
      skip: active?.skip ?? 0,
      selectedIndexes: selection.filter((index) => index >= 0 && index < docs.length),
      initialScope: contextIndexes ? 'selection' : 'current',
      paginated: !!result.pageable && !active?.pageMode,
      connectionId: docCtx?.connectionId ?? active?.query?.connectionId,
      database: docCtx?.database ?? active?.query?.database,
      collection: docCtx?.collection ?? result.collection,
      suggestedName: result.collection ? `${result.collection}-result` : 'result'
    })
  }

  return (
    <div className="result-panel">
      {strip}
      <div className="result-bar flex-wrap">
        <div className="view-switch sliding-selection shrink-0">
          {RESULT_VIEWS.map((v, i) => {
            if (v === 'chart' || !views.includes(v)) return null
            const label = RESULT_VIEW_LABELS[v]
            const Icon =
              v === 'tree' ? Network : v === 'json' ? Braces : v === 'table' ? Table : LayoutGrid
            return (
              <Tooltip
                key={v}
                content={`${label} (${primaryKey}${i + 1})`}
                disabled={!viewShortcutEnabled}
              >
                <button
                  className={`group/result-view flex items-center justify-center ${!showConsole && view === v ? 'active is-selected' : ''}`}
                  aria-label={label}
                  aria-pressed={!showConsole && view === v}
                  onClick={() => {
                    chooseConsole(false)
                    setView(v)
                  }}
                >
                  <span className="inline-flex items-center gap-1">
                    <Icon size={12} aria-hidden="true" />
                    {label}
                  </span>
                  {showViewShortcutHints && viewShortcutEnabled && (
                    <ViewShortcutHint number={i + 1} />
                  )}
                </button>
              </Tooltip>
            )
          })}
          {views.includes('chart') && (
            <button
              className={`group/result-view flex items-center justify-center ${!showConsole && view === 'chart' ? 'active is-selected' : ''}`}
              aria-label={t('chart.title')}
              aria-pressed={!showConsole && view === 'chart'}
              onClick={() => {
                chooseConsole(false)
                setView('chart')
              }}
            >
              <span className="inline-flex items-center gap-1">
                <ChartColumn size={12} aria-hidden="true" />
                {t('chart.title')}
              </span>
            </button>
          )}
          {!view && (
            <button
              className={showConsole ? '' : 'active is-selected'}
              aria-pressed={!showConsole}
              onClick={() => chooseConsole(false)}
            >
              {t('context.result')}
            </button>
          )}
          {hasOutput && (
            <Tooltip content={`Console (${primaryKey}5)`} disabled={!viewShortcutEnabled}>
              <button
                className={`group/result-view flex items-center justify-center ${showConsole ? 'active is-selected' : ''}`}
                aria-label="Console"
                aria-pressed={showConsole}
                onClick={() => chooseConsole(true)}
              >
                Console
                {showViewShortcutHints && viewShortcutEnabled && <ViewShortcutHint number={5} />}
              </button>
            </Tooltip>
          )}
          <SelectionIndicator selected={showConsole ? 'console' : view} />
        </div>
        {!showConsole && view === 'grid' && (
          <RadioGroup
            className="view-switch sliding-selection"
            aria-label={t('result.gridHeightMode')}
            value={gridHeightMode}
            onValueChange={(value) =>
              void updateSettings({ gridHeightMode: value as typeof gridHeightMode })
            }
          >
            {(['fixed', 'expanded'] as const).map((mode) => (
              <Radio
                key={mode}
                value={mode}
                nativeButton
                render={<button type="button" />}
                className={gridHeightMode === mode ? 'active is-selected' : ''}
              >
                {t(mode === 'fixed' ? 'result.gridFixedHeight' : 'result.gridExpandedHeight')}
              </Radio>
            ))}
            <SelectionIndicator selected={gridHeightMode} />
          </RadioGroup>
        )}
        <span className="result-bar-spacer" />
        <ResultMeta result={result} executedAt={active!.executedAt} />
        {result.kind === 'documents' && (
          <div className="result-pagination">
            <span className="result-meta-separator" aria-hidden="true" />
            <span className="result-total" aria-live="polite">
              {typeof result.totalCount === 'number' ? (
                <Trans
                  i18nKey="result.totalCount"
                  values={{ value: result.totalCount.toLocaleString() }}
                  components={{ total: <strong className="font-semibold text-foreground" /> }}
                />
              ) : (
                t(
                  result.totalStatus === 'counting'
                    ? 'result.totalCounting'
                    : result.totalStatus === 'unavailable'
                      ? 'result.totalUnavailable'
                      : 'result.totalUnknown'
                )
              )}
            </span>
            <span className="result-meta-separator" aria-hidden="true" />
            <PageSizeControl pageable={!!result.pageable} />
            <span className="result-meta-separator" aria-hidden="true" />
            <ResultPager result={result} />
          </div>
        )}
        <ResultDisplayOptions
          docs={showConsole ? undefined : docs}
          table={!showConsole && view === 'table'}
        />
        <span className="inline-flex" ref={setFoldControls} />
        <button
          className="ghost result-action"
          aria-label={copied ? t('notify.copied') : t('result.copyAllTip')}
          onClick={(e) => {
            if (showConsole) {
              copyWithFeedback(consoleText(result.output!))
              return
            }
            const r = e.currentTarget.getBoundingClientRect()
            setCopyMenu({ x: r.left, y: r.bottom + 4 })
          }}
        >
          <span className={copied ? 'copy-feedback is-copied' : 'copy-feedback'} aria-hidden="true">
            <Copy size={14} />
            <Check size={14} className="text-[var(--ok)]" />
          </span>
        </button>
        <ResultExpandButton expanded={expanded} onExpandedChange={onExpandedChange} />
      </div>

      <div
        className="result-body"
        onScrollCapture={
          active?.pageMode === 'scroll' && !active.pageReadIssue && result.truncated && !showConsole
            ? (event) => {
                const target = event.target
                if (
                  target instanceof HTMLElement &&
                  event.currentTarget.contains(target) &&
                  target.matches('.virtual-scroller, .table-scroller, [data-result-scroller]') &&
                  target.scrollTop > 0 &&
                  target.scrollHeight - target.scrollTop - target.clientHeight < 32
                ) {
                  void loadMoreResult(active.id)
                }
              }
            : undefined
        }
      >
        {showConsole ? (
          <ConsoleView
            folding={foldingFor('console')}
            output={result.output!}
            fontSize={dataFontSize}
            truncated={result.outputTruncated}
            controlsContainer={foldControls}
          />
        ) : view === 'chart' && result.kind === 'documents' ? (
          <Suspense fallback={<div className="center-msg muted">{t('chart.loading')}</div>}>
            <ChartView
              key={active!.id}
              docs={docs}
              fields={fieldInfo?.fields}
              result={result}
              config={active?.chartConfig ?? DEFAULT_CHART_CONFIG}
              onChange={setChartConfig}
            />
          </Suspense>
        ) : noVisibleFields ? (
          <div className="center-msg muted">
            <span>{t('result.fieldsUnavailable')}</span>
            <button className="ghost" onClick={() => setVisibleFields(null)}>
              {t('result.showAllFields')}
            </button>
          </div>
        ) : (
          <>
            {view === 'tree' && (
              <TreeView
                key={active?.id}
                docs={docs}
                expanded={active?.treeExpandedPaths}
                visibleFields={visibleFields}
                onSelectFields={openFieldModal}
                fontSize={dataFontSize}
                selectedDocIndexes={selectedDocIndexes}
                onSelectedDocIndexesChange={setSelectedDocIndexes}
                onExport={openResultExport}
                docCtx={docCtx}
              />
            )}
            {(!view || view === 'json') && (
              <JsonView
                appendKey={appendKey}
                folding={foldingFor('json')}
                value={view ? docs : result.data}
                visibleFields={visibleFields}
                onSelectFields={openFieldModal}
                fontSize={dataFontSize}
                controlsContainer={foldControls}
                selection={{
                  allSelected: docs.length > 0 && selectedDocIndexes.size === docs.length,
                  onChange: (allSelected) => {
                    if (allSelected) setSelectedDocIndexes(allDocumentIndexes(docs.length))
                    else if (selectedDocIndexes.size) setSelectedDocIndexes(new Set())
                  }
                }}
              />
            )}
            {view === 'grid' && gridState && (
              <GridView
                key={active?.id}
                docs={docs}
                visibleFields={visibleFields}
                onSelectFields={openFieldModal}
                fontSize={dataFontSize}
                selectedDocIndexes={selectedDocIndexes}
                onSelectedDocIndexesChange={setSelectedDocIndexes}
                onExport={openResultExport}
                docCtx={docCtx}
                viewState={gridState}
                heightMode={gridHeightMode}
              />
            )}
            {view === 'table' && (
              <TableView
                key={active?.id}
                docs={docs}
                displayDocs={displayDocs}
                fields={
                  fieldInfo ? (filterTableColumns ? displayFields : undefined) : displayFields
                }
                loading={!fieldInfo}
                onSelectFields={openFieldModal}
                fontSize={dataFontSize}
                selectedDocIndexes={selectedDocIndexes}
                onSelectedDocIndexesChange={setSelectedDocIndexes}
                onDocumentOrderChange={setTableDocumentOrder}
                onExport={openResultExport}
                docCtx={docCtx}
              />
            )}
          </>
        )}
      </div>

      {fieldModalOpen && (
        <Modal title={t('result.selectFields')} size="sm" onClose={() => setFieldModalOpen(false)}>
          <ResultFieldSelect docs={docs} />
        </Modal>
      )}
      {advancedCopy && (
        <AdvancedJsonCopyModal documents={advancedCopy} onClose={() => setAdvancedCopy(null)} />
      )}
      {copyMenu && (
        <ContextMenu
          x={copyMenu.x}
          y={copyMenu.y}
          onClose={() => setCopyMenu(null)}
          items={[
            ...jsonCopyMenuItems(docs, copyWithFeedback, setAdvancedCopy),
            {
              label: t('result.copy.csv'),
              icon: <Table2 size={16} strokeWidth={1.8} aria-hidden="true" />,
              onClick: () => copyWithFeedback(toCsv(docs, fieldSort))
            },
            {
              label: t('result.copy.tsv'),
              icon: <Table2 size={16} strokeWidth={1.8} aria-hidden="true" />,
              onClick: () => copyWithFeedback(toTsv(docs, fieldSort))
            },
            ...(!IS_WEB
              ? ['separator' as const, resultExportMenuItem(() => openResultExport())]
              : [])
          ]}
        />
      )}
    </div>
  )
}

function ResultExpandButton({
  expanded,
  onExpandedChange
}: {
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const label = t(expanded ? 'result.restoreEditor' : 'result.expandResults')
  return (
    <button
      className={`ghost result-action${expanded ? ' is-active' : ''}`}
      aria-label={label}
      aria-pressed={expanded}
      onClick={() => onExpandedChange(!expanded)}
    >
      {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
    </button>
  )
}

/** Turn any non-error ShellResult into an array of values for the views. */
function normalizeDocs(result: ShellResult): ResultRows {
  if (result.kind === 'documents') {
    return resultRows(result.data)
  }
  // 'value' or 'ack': wrap the single payload (skip undefined).
  return result.data === undefined ? [] : [result.data]
}

function ErrorView({
  actions,
  result,
  compact,
  copied,
  onCopy,
  expanded,
  onExpandedChange
}: {
  result: ShellResult
  compact?: boolean
  actions?: ReactNode
  copied: boolean
  onCopy: (text: string) => void
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const name = result.errorName ?? t('result.errorName')
  const message = result.error ?? t('result.errorUnknown')
  return (
    // Compact mode: a banner above the run's console output instead of the
    // full-height body (the output printed before the failure stays visible).
    <div className={compact ? 'result-error-banner' : 'result-body'}>
      <div className="error-panel">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="error-name">{name}</div>
            <div className="error-msg">{message}</div>
          </div>
          {actions}
          <button
            className="ghost result-action shrink-0"
            aria-label={copied ? t('notify.copied') : t('result.copyErrorTip')}
            onClick={() => onCopy(`${name}: ${message}`)}
          >
            <span
              className={copied ? 'copy-feedback is-copied' : 'copy-feedback'}
              aria-hidden="true"
            >
              <Copy size={14} />
              <Check size={14} className="text-[var(--ok)]" />
            </span>
          </button>
          <ResultExpandButton expanded={expanded} onExpandedChange={onExpandedChange} />
        </div>
      </div>
    </div>
  )
}
