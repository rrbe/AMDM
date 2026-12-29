import { type ResultRows } from '@renderer/lib/resultRows'
import { useEffect, useMemo, useRef, useState, type FocusEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeftRight,
  BookOpen,
  ChartNoAxesColumn,
  ChartPie,
  Download,
  Plus,
  TrendingUp,
  X
} from 'lucide-react'
import { init, use, type EChartsType } from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { ShellResult } from '@shared/types'
import { Button } from '@renderer/components/common/Button'
import { FieldSelect } from '@renderer/components/ui/FieldSelect'
import { Select } from '@renderer/components/ui/Select'
import { Tooltip } from '@renderer/components/ui/Tooltip'
import {
  chartFieldAggregation,
  chartHasCompleteResult,
  prepareChart,
  type ChartAggregation,
  type ChartMetric,
  type ResultChartConfig
} from '@renderer/lib/resultChart'
import { formatEjsonDate } from '@renderer/lib/ejson'
import { ChartExamplesDialog } from './ChartExamplesDialog'
import { useResultTimeZone } from './ResultTimeZone'

use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer
])

type TooltipItem = {
  name: string
  seriesName: string
  data: { rawValue: string }
  percent?: number
}

type ChartLink = 'xAxis' | 'yAxis' | { field: ChartMetric }

export interface ChartViewProps {
  docs: ResultRows
  fields: string[] | undefined
  result: ShellResult
  config: ResultChartConfig
  onChange: (config: ResultChartConfig) => void
  sample?: boolean
}

export function ChartView({
  docs,
  fields,
  result,
  config,
  onChange,
  sample = false
}: ChartViewProps): React.JSX.Element {
  const { t } = useTranslation()
  const timeZone = useResultTimeZone()
  const host = useRef<HTMLDivElement>(null)
  const dimensionField = useRef<HTMLDivElement>(null)
  const metricFields = useRef<HTMLDivElement>(null)
  const chart = useRef<EChartsType | null>(null)
  const [themeVersion, setThemeVersion] = useState(0)
  const [showExamples, setShowExamples] = useState(false)
  const [hoveredLink, setHoveredLink] = useState<ChartLink | null>(null)
  const [focusedLink, setFocusedLink] = useState<ChartLink | null>(null)
  const data = useMemo(() => prepareChart(docs, config, timeZone), [docs, config, timeZone])
  const hasDimension = fields !== undefined && fields.includes(config.dimension)
  const ready = hasDimension && data.metrics.length > 0
  const dimensionPreview =
    config.type === 'bar' && hasDimension && data.metrics.length === 0 && data.points.length > 0
  const error = ready ? data.error : null
  const linkedControl = config.type === 'bar' ? (hoveredLink ?? focusedLink) : null
  const linkedAxis = typeof linkedControl === 'string' ? linkedControl : null
  const linkedSeries =
    linkedControl && typeof linkedControl === 'object'
      ? data.metrics.indexOf(linkedControl.field)
      : -1
  const selectSingleMetric = (metric: ChartMetric): void => {
    onChange(
      config.type === 'pie' ? { ...config, pieMetric: metric } : { ...config, metrics: [metric] }
    )
  }
  const dimensionAction = t(config.dimension ? 'chart.changeDimension' : 'chart.addDimension')
  const singleMetric = sample || config.type === 'pie'
  const metricAction = t(
    singleMetric && data.metrics.length > 0 ? 'chart.changeMetric' : 'chart.addMetric'
  )
  const metricLabels = useMemo(
    () =>
      data.metrics.map((field) => {
        if (field === null) return t('chart.recordCount')
        const aggregation = chartFieldAggregation(config, field)
        return aggregation === 'raw' ? field : `${field} · ${t(`chart.aggregation.${aggregation}`)}`
      }),
    [config, data.metrics, t]
  )

  useEffect(() => {
    const element = host.current!
    const instance = init(element, undefined, { renderer: 'canvas' })
    chart.current = instance
    let frame = 0
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => instance.resize())
    })
    resize.observe(element)
    const theme = new MutationObserver(() => setThemeVersion((value) => value + 1))
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style']
    })
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      theme.disconnect()
      chart.current = null
      instance.dispose()
    }
  }, [])

  useEffect(() => {
    const instance = chart.current!
    if ((!ready && !dimensionPreview) || error) {
      instance.clear()
      return
    }
    const style = getComputedStyle(host.current!)
    const token = (name: string) => style.getPropertyValue(name).trim()
    const colors = ['--t-number', '--t-string', '--t-boolean', '--t-objectId', '--t-null'].map(
      token
    )
    const axis = config.type === 'line' ? data.axis : 'category'
    const series = metricLabels.map((label, index) => ({
      name: label,
      type: config.type,
      data: data.points.map((point) => ({
        name: point.label,
        value:
          config.type === 'pie' || axis === 'category'
            ? point.values[index].value
            : [point.x, point.values[index].value],
        rawValue: point.values[index].raw
      })),
      ...(config.type === 'pie'
        ? { radius: '60%', center: ['50%', '53%'], label: { show: false } }
        : { connectNulls: false, showSymbol: data.points.length <= 100, barMaxWidth: 60 })
    }))
    const dimensionName = t('chart.dimensionName', { field: config.dimension })
    const metricName =
      metricLabels.length === 1
        ? t('chart.metricName', { field: metricLabels[0] })
        : t('chart.metrics')
    const nameTextStyle = { color: token('--text-primary'), fontSize: 12 }
    const axisStyle = {
      axisLabel: { color: token('--text-secondary') },
      axisLine: { lineStyle: { color: token('--separator-strong') } },
      splitLine: { lineStyle: { color: token('--separator') } }
    }
    instance.setOption(
      {
        animation: false,
        color: colors,
        textStyle: { color: token('--text-primary'), fontFamily: style.fontFamily },
        tooltip: {
          trigger: config.type === 'line' ? 'axis' : 'item',
          renderMode: 'richText',
          confine: true,
          backgroundColor: token('--surface-elevated'),
          borderColor: token('--separator-strong'),
          textStyle: { color: token('--text-primary') },
          formatter: (params: TooltipItem | TooltipItem[]) => {
            const items = Array.isArray(params) ? params : [params]
            if (!items.length) return ''
            return [
              items[0].name,
              ...items.map((item) => {
                const percent = item.percent === undefined ? '' : ` (${item.percent}%)`
                return `${item.seriesName}: ${item.data.rawValue || '–'}${percent}`
              })
            ].join('\n')
          }
        },
        series,
        ...(config.type === 'pie'
          ? {
              title: {
                text: metricName,
                subtext: dimensionName,
                left: 16,
                top: 12,
                textStyle: { ...nameTextStyle, fontSize: 14, fontWeight: 500 },
                subtextStyle: { color: token('--text-secondary'), fontSize: 12 }
              },
              legend: {
                type: 'scroll',
                selectedMode: false,
                bottom: 4,
                textStyle: { color: token('--text-secondary') }
              }
            }
          : {
              legend: {
                show: data.metrics.length > 1,
                type: 'scroll',
                selectedMode: false,
                bottom: 4,
                textStyle: { color: token('--text-secondary') }
              },
              grid: {
                top: 48,
                left: 24,
                right: 32,
                bottom: data.metrics.length > 1 ? 92 : 64,
                containLabel: true
              },
              xAxis: {
                ...axisStyle,
                type: axis,
                scale: axis !== 'category',
                name: dimensionName,
                nameLocation: 'middle',
                nameGap: axis === 'time' ? 52 : 34,
                nameTextStyle,
                ...(axis === 'category'
                  ? {
                      data: data.points.map((point) => point.label),
                      axisLabel: {
                        ...axisStyle.axisLabel,
                        hideOverlap: true,
                        width: 100,
                        overflow: 'truncate'
                      }
                    }
                  : {}),
                ...(axis === 'time'
                  ? {
                      axisLabel: {
                        ...axisStyle.axisLabel,
                        hideOverlap: true,
                        formatter: (value: number) =>
                          formatEjsonDate({ $numberLong: String(value) }, timeZone)
                            .slice(0, 19)
                            .replace('T', '\n')
                      }
                    }
                  : {})
              },
              yAxis: {
                ...axisStyle,
                show: !dimensionPreview,
                type: 'value',
                scale: config.type === 'line',
                name: metricName,
                nameLocation: 'end',
                nameGap: 20,
                nameTextStyle: { ...nameTextStyle, align: 'left' }
              }
            })
      },
      { notMerge: true }
    )
  }, [config, data, metricLabels, ready, dimensionPreview, error, timeZone, themeVersion, t])

  useEffect(() => {
    const instance = chart.current!
    if ((!ready && !dimensionPreview) || error) return
    if (linkedAxis === 'xAxis' || (linkedAxis === 'yAxis' && ready)) {
      const style = getComputedStyle(host.current!)
      const accent = style.getPropertyValue('--t-number').trim()
      instance.setOption({
        [linkedAxis]: {
          axisLabel: { color: accent },
          nameTextStyle: { color: accent },
          axisLine: { lineStyle: { color: accent, width: 2 } }
        }
      })
      return () => {
        if (instance.isDisposed()) return
        instance.setOption({
          [linkedAxis]: {
            axisLabel: { color: style.getPropertyValue('--text-secondary').trim() },
            nameTextStyle: { color: style.getPropertyValue('--text-primary').trim() },
            axisLine: {
              lineStyle: { color: style.getPropertyValue('--separator-strong').trim(), width: 1 }
            }
          }
        })
      }
    }
    if (linkedSeries < 0 || !ready) return
    instance.dispatchAction({ type: 'highlight', seriesIndex: linkedSeries })
    return () => {
      if (!instance.isDisposed())
        instance.dispatchAction({ type: 'downplay', seriesIndex: linkedSeries })
    }
  }, [
    config,
    data,
    metricLabels,
    ready,
    dimensionPreview,
    error,
    timeZone,
    themeVersion,
    t,
    linkedAxis,
    linkedSeries
  ])

  const linkControl = (link: ChartLink) =>
    config.type === 'bar'
      ? {
          onPointerEnter: () => setHoveredLink(link),
          onPointerLeave: () => setHoveredLink(null),
          onFocus: (event: FocusEvent<HTMLElement>) => {
            if (event.target.matches(':focus-visible')) setFocusedLink(link)
          },
          onBlur: (event: FocusEvent<HTMLElement>) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedLink(null)
          }
        }
      : undefined

  const exportPng = (): void => {
    const link = document.createElement('a')
    link.download = `chart-${config.type}.png`
    link.href = chart.current!.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: getComputedStyle(host.current!).getPropertyValue('--surface-content').trim(),
      excludeComponents: ['tooltip']
    })
    link.click()
  }

  const message = !fields
    ? t('chart.loading')
    : error
      ? t(`chart.${error}`)
      : !ready && !dimensionPreview
        ? t('chart.chooseFields')
        : null
  return (
    <>
      <div
        className="@container/chart flex h-full min-h-0 [font-family:var(--font-ui)]"
        data-chart-view=""
      >
        <div
          className={`flex w-36 shrink-0 flex-col overflow-y-auto border-r border-[var(--separator)] px-2 @min-[720px]/chart:w-40 ${sample ? 'gap-3 py-3' : 'gap-5 py-4'}`}
        >
          {!sample && (
            <div
              className="flex shrink-0 items-center gap-1"
              role="group"
              aria-label={t('chart.type')}
            >
              {(['bar', 'line', 'pie'] as const).map((type) => {
                const Icon =
                  type === 'bar' ? ChartNoAxesColumn : type === 'line' ? TrendingUp : ChartPie
                return (
                  <Tooltip key={type} content={t(`chart.${type}`)}>
                    <button
                      className={`explorer-nav-item text-xs outline-none focus-visible:shadow-[0_0_0_3px_var(--focus-soft)] ${config.type === type ? 'is-active' : ''}`}
                      aria-label={t(`chart.${type}`)}
                      aria-pressed={config.type === type}
                      onClick={() => onChange({ ...config, type })}
                    >
                      <Icon size={16} strokeWidth={2.5} className="shrink-0" aria-hidden="true" />
                      <span
                        className="explorer-nav-label hidden @min-[720px]/chart:block"
                        aria-hidden="true"
                      >
                        <span>{t(`chart.${type}`)}</span>
                      </span>
                    </button>
                  </Tooltip>
                )
              })}
            </div>
          )}
          {!sample && (
            <Button
              type="button"
              size="sm"
              className="h-8 w-full shrink-0"
              aria-haspopup="dialog"
              onClick={() => setShowExamples(true)}
            >
              <BookOpen size={14} aria-hidden="true" />
              {t('chart.examples.open')}
            </Button>
          )}
          <div
            ref={dimensionField}
            className="flex shrink-0 flex-col gap-2"
            {...linkControl('xAxis')}
          >
            <span className="text-xs text-muted-foreground">{t('chart.dimension')}</span>
            <FieldSelect
              value={config.dimension}
              fields={fields}
              onChange={(dimension) => onChange({ ...config, dimension })}
              label={t('chart.dimension')}
              side="right"
              trigger={
                <Button size="sm" className="h-8 w-full" aria-label={dimensionAction}>
                  {config.dimension ? (
                    <ArrowLeftRight size={14} aria-hidden="true" />
                  ) : (
                    <Plus size={14} aria-hidden="true" />
                  )}
                  {dimensionAction}
                </Button>
              }
            />
            <ChartFieldTags
              fields={config.dimension ? [config.dimension] : []}
              kind="dimension"
              config={config}
              onRemove={() => {
                onChange({ ...config, dimension: '' })
                dimensionField.current?.querySelector('button')?.focus()
              }}
            />
          </div>
          <div ref={metricFields} className="flex shrink-0 flex-col gap-2">
            <div className="flex flex-col gap-2" {...linkControl('yAxis')}>
              <span className="text-xs text-muted-foreground">
                {t(singleMetric ? 'chart.metric' : 'chart.metrics')}
              </span>
              {singleMetric ? (
                <FieldSelect
                  key="pie"
                  value={data.metrics[0] ?? ''}
                  fields={fields}
                  onChange={selectSingleMetric}
                  action={{
                    label: t('chart.recordCount'),
                    selected: data.metrics.includes(null),
                    onSelect: () => selectSingleMetric(null)
                  }}
                  label={t('chart.metric')}
                  side="right"
                  trigger={
                    <Button size="sm" className="h-8 w-full" aria-label={metricAction}>
                      {data.metrics.length > 0 ? (
                        <ArrowLeftRight size={14} aria-hidden="true" />
                      ) : (
                        <Plus size={14} aria-hidden="true" />
                      )}
                      {metricAction}
                    </Button>
                  }
                />
              ) : (
                <FieldSelect
                  key="metrics"
                  multiple
                  value={config.metrics.filter((field) => field !== null)}
                  fields={fields}
                  onChange={(selected) => {
                    const next = new Set(selected)
                    const metrics = config.metrics.filter(
                      (field) => field === null || next.has(field)
                    )
                    for (const field of metrics) if (field !== null) next.delete(field)
                    onChange({ ...config, metrics: [...metrics, ...next] })
                  }}
                  action={{
                    label: t('chart.recordCount'),
                    selected: config.metrics.includes(null),
                    onSelect: () =>
                      onChange({
                        ...config,
                        metrics: config.metrics.includes(null)
                          ? config.metrics.filter((field) => field !== null)
                          : [...config.metrics, null]
                      })
                  }}
                  label={t('chart.metrics')}
                  side="right"
                  trigger={
                    <Button size="sm" className="h-8 w-full" aria-label={metricAction}>
                      <Plus size={14} aria-hidden="true" />
                      {metricAction}
                    </Button>
                  }
                />
              )}
            </div>
            <ChartFieldTags
              fields={data.metrics.filter((field) => field !== '')}
              kind="metric"
              config={config}
              linkControl={(field) => linkControl({ field })}
              onAggregationChange={(field, aggregation) =>
                onChange({
                  ...config,
                  aggregations: { ...config.aggregations, [field]: aggregation }
                })
              }
              onRemove={(field) => {
                onChange(
                  config.type === 'pie'
                    ? { ...config, pieMetric: '' }
                    : { ...config, metrics: config.metrics.filter((metric) => metric !== field) }
                )
                metricFields.current?.querySelector('button')?.focus()
              }}
            />
          </div>
          {!sample && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-auto shrink-0"
              disabled={!ready || !!error}
              onClick={exportPng}
            >
              <Download size={14} aria-hidden="true" />
              {t('chart.exportPng')}
            </Button>
          )}
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 px-4 py-2 text-xs text-muted-foreground"
            aria-live="polite"
          >
            <span data-chart-scope="">
              {t(
                sample
                  ? 'chart.examples.sampleScope'
                  : chartHasCompleteResult(result)
                    ? 'chart.complete'
                    : 'chart.page',
                { count: docs.length }
              )}
            </span>
            {ready && data.invalid > 0 && (
              <span>{t('chart.invalid', { count: data.invalid })}</span>
            )}
            {ready && data.approximate > 0 && <span>{t('chart.approximate')}</span>}
          </div>
          <div className="relative min-h-0 flex-1">
            <div
              ref={host}
              className="h-full w-full"
              role="img"
              aria-label={t('chart.description', {
                type: t(`chart.${config.type}`),
                x: config.dimension,
                y: metricLabels.join(', ')
              })}
              data-chart-type={config.type}
              data-chart-points={ready && !error ? data.points.length : 0}
            />
            {message && (
              <div
                className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted-foreground"
                role="status"
              >
                {message}
              </div>
            )}
          </div>
        </div>
      </div>
      {!sample && showExamples && (
        <ChartExamplesDialog
          docs={docs}
          fields={fields}
          result={result}
          Preview={ChartView}
          onClose={() => setShowExamples(false)}
          onApply={(nextConfig) => {
            onChange(nextConfig)
            setShowExamples(false)
          }}
        />
      )}
    </>
  )
}

function ChartFieldTags({
  fields,
  kind,
  config,
  linkControl,
  onRemove,
  onAggregationChange
}: {
  fields: ChartMetric[]
  kind: 'dimension' | 'metric'
  config: ResultChartConfig
  linkControl?: (field: ChartMetric) => React.HTMLAttributes<HTMLSpanElement> | undefined
  onRemove: (field: ChartMetric) => void
  onAggregationChange?: (field: string, aggregation: ChartAggregation) => void
}): React.JSX.Element | null {
  const { t } = useTranslation()
  if (fields.length === 0) return null
  return (
    <div
      className="mt-1 flex flex-wrap gap-2"
      role="list"
      aria-label={t(kind === 'dimension' ? 'chart.dimension' : 'chart.metrics')}
    >
      {fields.map((field) => (
        <span
          key={field === null ? 'count' : `field:${field}`}
          role="listitem"
          className="inline-flex max-w-full items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--t-number)_14%,transparent)] py-1 pl-2 pr-1 text-xs font-medium text-[var(--t-number)]"
          {...linkControl?.(field)}
        >
          <span className="min-w-0 truncate" title={field ?? t('chart.recordCount')}>
            {field ?? t('chart.recordCount')}
          </span>
          {kind === 'metric' && field !== null && onAggregationChange && (
            <Select<ChartAggregation>
              value={chartFieldAggregation(config, field)}
              onChange={(aggregation) => onAggregationChange(field, aggregation)}
              options={(['raw', 'sum', 'average'] as const).map((value) => ({
                value,
                label: t(`chart.aggregation.${value}`)
              }))}
              aria-label={t('chart.aggregateField', { field })}
              className="h-5 w-auto shrink-0 gap-0.5 rounded-sm border-0 bg-transparent px-0.5 text-xs text-inherit hover:bg-[color-mix(in_srgb,var(--t-number)_18%,transparent)] data-[popup-open]:bg-transparent data-[popup-open]:shadow-none [&_svg]:size-3 [&>span:last-child]:text-inherit [&>span:last-child]:opacity-60"
              popupClassName="min-w-24 rounded-md p-0.5 shadow-none [&_[role=option]]:h-7 [&_[role=option]]:py-0 [&_[role=option]]:text-xs"
            />
          )}
          <button
            type="button"
            aria-label={t(kind === 'dimension' ? 'chart.removeDimension' : 'chart.removeMetric', {
              field: field ?? t('chart.recordCount')
            })}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit outline-none hover:bg-[color-mix(in_srgb,var(--t-number)_18%,transparent)] focus-visible:shadow-[0_0_0_3px_var(--focus-soft)]"
            onClick={() => onRemove(field)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  )
}
