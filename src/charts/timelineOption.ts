/**
 * ECharts option for the per-site timeline (A9, SPEC §7.4): daily totals over the whole record (not season
 * filtered) on one time axis, excluded days shaded (theme.excludedFill), suggested exclusions marked, the range
 * being added highlighted, zoom (slider + Ctrl/pinch) and a lineX brush for selecting days.
 *
 * Pure: no DOM, no echarts import (types only). Each day is drawn at its midday so the band [00:00, 24:00) of a day is
 * centred on its point and whole-day ranges line up with the points they cover. Missing days are gaps (null), never
 * 0; days with only some hours recorded get a hollow marker. Formatters use UTC accessors only (SPEC §3).
 */
import { formatAxis, formatTotal } from '../lib/format'
import { dayStart, formatDateHuman, MONTH_SHORT, parts, weekdayMon0, WEEKDAY_SHORT } from '../lib/time'
import { DAY_MS, type Ms, type TimelineDay } from '../lib/types'
import type { EChartsOption } from './echarts'
import type { ChartTheme } from './theme'

export interface TimelineRange {
  start: Ms
  end: Ms
}

export interface TimelineSuggestionMark extends TimelineRange {
  id: string
  /** Short label for the tooltip ("Spike hours"). */
  label: string
}

export interface TimelineOptionInput {
  /** Whole-record daily rows for one site, sorted by date (SiteTimeline.days). */
  days: readonly TimelineDay[]
  /** Exclusion ranges affecting this site (any precision; shaded as whole days). */
  excluded: readonly TimelineRange[]
  suggestions: readonly TimelineSuggestionMark[]
  /** Range currently being added/edited (highlighted). */
  selection: TimelineRange | null
  /** First day picked in "Select range" mode, waiting for the last day. */
  pendingPick: Ms | null
  /** Suggestion to emphasise ("Show on timeline"). */
  focusId: string | null
  theme: ChartTheme
  /** Narrow screen: fewer x-axis ticks so the year labels stay visible. */
  compact?: boolean
}

export interface TimelinePoint {
  /** Day start (00:00). */
  date: Ms
  /** Users recorded that day, or null when no hour was recorded (gap). */
  value: number | null
  day: TimelineDay | null
}

const HALF_DAY = DAY_MS / 2

/** One point per calendar day from the first to the last timeline day; days without rows are gaps. */
export function densifyDays(days: readonly TimelineDay[]): TimelinePoint[] {
  if (days.length === 0) return []
  const byDate = new Map<Ms, TimelineDay>()
  for (const d of days) byDate.set(d.date, d)
  const first = dayStart(days[0].date)
  const last = dayStart(days[days.length - 1].date)
  const out: TimelinePoint[] = []
  for (let t = first; t <= last; t += DAY_MS) {
    const d = byDate.get(t) ?? null
    out.push({ date: t, value: d && d.hoursCovered > 0 ? d.value : null, day: d })
  }
  return out
}

/** Expand ranges to whole days and merge overlapping or touching ones (sorted). */
export function dayBands(ranges: readonly TimelineRange[]): TimelineRange[] {
  const expanded = ranges
    .filter((r) => r.end > r.start)
    .map((r) => ({ start: dayStart(r.start), end: dayStart(r.end - 1) + DAY_MS }))
    .sort((a, b) => a.start - b.start)
  const out: TimelineRange[] = []
  for (const r of expanded) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}

/** "#rrggbb" → "rgba(r, g, b, a)" (other colour strings are returned unchanged). */
export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
  if (!m) return color
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

/** Axis tick label: "2024" on Jan 1, "Mar" on other month starts, else "Mar 5". */
export function timelineAxisLabel(v: number): string {
  const p = parts(v)
  if (p.day === 1) return p.month === 1 ? String(p.year) : MONTH_SHORT[p.month - 1]
  return `${MONTH_SHORT[p.month - 1]} ${p.day}`
}

function users(v: number): string {
  return `${formatTotal(v)} ${Math.round(v) === 1 ? 'user' : 'users'}`
}

/** Tooltip lines for one day (plain text; the formatter escapes and styles them). Value first. */
export function timelineTooltipLines(date: Ms, day: TimelineDay | null, suggestions: readonly TimelineSuggestionMark[]): string[] {
  const lines: string[] = []
  if (!day || day.hoursCovered === 0) lines.push(day && day.excludedHours > 0 ? 'Excluded' : 'No data')
  else lines.push(users(day.value))
  lines.push(`${WEEKDAY_SHORT[weekdayMon0(date)]}, ${formatDateHuman(date)}`)
  if (day && day.hoursCovered > 0 && day.hoursCovered < 24) lines.push(`Partial day: ${day.hoursCovered} of 24 hours recorded`)
  if (day && (day.excludedHours > 0 || day.excludedValue > 0)) {
    lines.push(`Removed by exclusions: ${users(day.excludedValue)} (${day.excludedHours} ${day.excludedHours === 1 ? 'hour' : 'hours'})`)
  }
  for (const s of suggestions) {
    if (s.start < date + DAY_MS && s.end > date) lines.push(`Suggested exclusion: ${s.label}`)
  }
  return lines
}

export function buildTimelineOption(input: TimelineOptionInput): EChartsOption {
  const { theme } = input
  const points = densifyDays(input.days)
  const byDate = new Map<Ms, TimelineDay>()
  for (const d of input.days) byDate.set(d.date, d)
  const xMin = points.length ? points[0].date : 0
  const xMax = points.length ? points[points.length - 1].date + DAY_MS : DAY_MS
  const lineColor = theme.series[0]
  const markColor = theme.series[1]

  const lineData = points.map((p) => {
    const partial = p.day !== null && p.day.hoursCovered > 0 && p.day.hoursCovered < 24
    return partial
      ? { value: [p.date + HALF_DAY, p.value], symbol: 'emptyCircle', symbolSize: 7 }
      : { value: [p.date + HALF_DAY, p.value], symbol: 'none' }
  })

  /* ---- Shaded spans (excluded days, suggestions, the range being added) ---- */
  const areas: unknown[] = []
  for (const b of dayBands(input.excluded)) {
    areas.push([{ xAxis: b.start, itemStyle: { color: theme.excludedFill } }, { xAxis: b.end }])
  }
  for (const b of dayBands(input.suggestions)) {
    areas.push([{ xAxis: b.start, itemStyle: { color: withAlpha(markColor, 0.1) } }, { xAxis: b.end }])
  }
  if (input.selection && input.selection.end > input.selection.start) {
    areas.push([
      {
        xAxis: input.selection.start,
        itemStyle: { color: withAlpha(lineColor, 0.16), borderColor: lineColor, borderWidth: 1 },
      },
      { xAxis: input.selection.end },
    ])
  }

  /* ---- Suggestion markers: at the busiest day of each suggested range ---- */
  const markers = input.suggestions.map((s) => {
    let x = dayStart(s.start)
    let y = -1
    for (let t = dayStart(s.start); t < s.end; t += DAY_MS) {
      const d = byDate.get(t)
      const v = d ? d.value + d.excludedValue : 0
      if (v > y) {
        y = v
        x = t
      }
    }
    const focused = s.id === input.focusId
    return {
      value: [x + HALF_DAY, Math.max(0, y)],
      symbolSize: focused ? 18 : 12,
      itemStyle: { color: markColor, borderColor: theme.surface, borderWidth: 2 },
    }
  })
  const pickMarker =
    input.pendingPick !== null
      ? [{ xAxis: dayStart(input.pendingPick) + HALF_DAY, lineStyle: { color: lineColor, width: 2, type: 'solid' } }]
      : []

  const tooltipFormatter = (params: unknown): string => {
    const list = Array.isArray(params) ? params : [params]
    const first = list[0] as { axisValue?: number; value?: unknown } | undefined
    const x = typeof first?.axisValue === 'number' ? first.axisValue : Array.isArray(first?.value) ? Number(first.value[0]) : NaN
    if (!Number.isFinite(x)) return ''
    const date = dayStart(x)
    const lines = timelineTooltipLines(date, byDate.get(date) ?? null, input.suggestions)
    const [head, ...rest] = lines
    return (
      `<div style="font-weight:600;font-size:14px;color:${theme.textPrimary}">${escapeHtml(head)}</div>` +
      rest.map((l, i) => `<div style="color:${i === 0 ? theme.textSecondary : theme.textPrimary}">${escapeHtml(l)}</div>`).join('')
    )
  }

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { fontFamily: theme.fontFamily, color: theme.textSecondary },
    grid: { left: 8, right: 16, top: 36, bottom: 62 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axis,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: theme.textPrimary, fontFamily: theme.fontFamily, fontSize: 13 },
      extraCssText: 'box-shadow:none;border-radius:6px;',
      axisPointer: { type: 'line', lineStyle: { color: theme.axis, width: 1, type: 'solid' } },
      formatter: tooltipFormatter,
    },
    xAxis: {
      type: 'time',
      min: xMin,
      max: xMax,
      ...(input.compact ? { splitNumber: 4 } : {}),
      axisLine: { lineStyle: { color: theme.axis } },
      axisTick: { lineStyle: { color: theme.axis } },
      splitLine: { show: false },
      axisLabel: { color: theme.textSecondary, hideOverlap: true, formatter: timelineAxisLabel },
    },
    yAxis: {
      type: 'value',
      min: 0,
      name: 'Users per day',
      nameLocation: 'end',
      nameGap: 14,
      nameTextStyle: { color: theme.textSecondary, align: 'left' },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: theme.grid, width: 1, type: 'solid' } },
      axisLabel: { color: theme.textSecondary, formatter: (v: number) => formatAxis(v) },
    },
    dataZoom: [
      {
        type: 'inside',
        xAxisIndex: 0,
        filterMode: 'none',
        zoomOnMouseWheel: 'ctrl',
        moveOnMouseWheel: false,
        moveOnMouseMove: true,
        minValueSpan: 14 * DAY_MS,
      },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        height: 22,
        bottom: 10,
        minValueSpan: 14 * DAY_MS,
        brushSelect: false,
        borderColor: theme.grid,
        backgroundColor: 'transparent',
        fillerColor: withAlpha(lineColor, 0.12),
        dataBackground: { lineStyle: { color: theme.axis, width: 1 }, areaStyle: { color: theme.grid, opacity: 0.6 } },
        selectedDataBackground: { lineStyle: { color: lineColor, width: 1 }, areaStyle: { color: withAlpha(lineColor, 0.2) } },
        handleStyle: { color: theme.surface, borderColor: theme.axis },
        moveHandleStyle: { color: theme.axis },
        emphasis: { handleStyle: { borderColor: lineColor }, moveHandleStyle: { color: lineColor } },
        textStyle: { color: theme.textSecondary },
        labelFormatter: (v: number) => formatDateHuman(dayStart(v)),
      },
    ],
    brush: {
      xAxisIndex: 0,
      brushType: 'lineX',
      brushMode: 'single',
      transformable: false,
      removeOnClick: true,
      throttleType: 'debounce',
      throttleDelay: 0,
      brushStyle: { borderWidth: 1, color: withAlpha(lineColor, 0.16), borderColor: lineColor },
      outOfBrush: { colorAlpha: 1 },
    },
    toolbox: { show: false },
    series: [
      {
        id: 'daily',
        name: 'Daily users',
        type: 'line',
        data: lineData,
        connectNulls: false,
        showSymbol: true,
        showAllSymbol: true,
        symbolKeepAspect: true,
        lineStyle: { color: lineColor, width: 2, cap: 'round', join: 'round' },
        itemStyle: { color: lineColor, borderColor: lineColor },
        emphasis: { disabled: true },
        z: 3,
        markArea: { silent: true, data: areas, emphasis: { disabled: true }, label: { show: false } },
        markLine: { silent: true, symbol: 'none', data: pickMarker, label: { show: false }, animation: false },
      },
      {
        id: 'suggestions',
        name: 'Suggested exclusion',
        type: 'scatter',
        data: markers,
        symbol: 'triangle',
        symbolOffset: [0, -9],
        silent: true,
        z: 4,
        tooltip: { show: false },
      },
    ],
  }
}
