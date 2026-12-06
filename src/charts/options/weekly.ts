/**
 * A4 Users per week (SPEC §6.2): one line per season. Season weeks are aligned by their order in the season and
 * labelled by the start date in the first season shown ("Wk of Nov 8"); ISO weeks are aligned by week number ("W45"),
 * keyed by (ISO week-year − season key, week) so a W52 at the start of a calendar year never collides with the W52 at
 * its end (the tooltip and table call the lesser one "W52 (previous year)"; the axis keeps "W52"). Weeks with no data
 * are gaps (null). Partial weeks get hollow markers (complete weeks need none; an isolated one gets a filled marker).
 * Total or average per complete day.
 */
import { formatAvg, formatTotal } from '../../lib/format'
import { isoWeek } from '../../lib/season'
import { formatMonthDay, parts } from '../../lib/time'
import { DAY_MS, type WeekStart, type WeeklyRow } from '../../lib/types'
import { seasonColor, type ChartTheme } from '../theme'
import { asParams, baseOption, categoryAxis, filledPoint, gridFor, hollowPoint, lineSeries, tooltip, tooltipHtml, valueAxis, type TipRow } from './common'
import { capNote, capSeasons, scopeSeasons, seasonRangeText, type ScopeSeason } from './seasons'
import { chartDefinition, chartTitle, ESTIMATED_CAUTION, ESTIMATED_MARKER, NO_COMPLETE_DAYS, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame, LegendItem, Metric } from './types'

export interface WeekSlot {
  key: string
  /** Unique row label (table, CSV, tooltip): "W52", or "W52 (previous year)" for a second W52 in the same window. */
  label: string
  /** Short x-axis label: "W52" or "Wk of Nov 8". */
  axis: string
}

function md(ms: number): string {
  const p = parts(ms)
  return formatMonthDay(p.month, p.day)
}

/** Category key of a week row within its season. */
export function weekKey(r: Pick<WeeklyRow, 'order' | 'week' | 'weekYear' | 'seasonKey'>, weekStart: WeekStart): string {
  return weekStart === 'iso' ? `${r.weekYear - r.seasonKey}:${r.week}` : `s${r.order}`
}

/** Week keys that exist in a season's window (so a W53 that a season lacks is skipped, not a gap). */
export function seasonWeekKeys(s: Pick<ScopeSeason, 'key' | 'info'>, weekStart: WeekStart): Set<string> {
  const out = new Set<string>()
  if (weekStart === 'iso') {
    for (let d = s.info.start; d < s.info.endExclusive; d += DAY_MS) {
      const w = isoWeek(d)
      out.add(`${w.year - s.key}:${w.week}`)
    }
  } else {
    for (let o = 0; o * 7 < s.info.days; o++) out.add(`s${o}`)
  }
  return out
}

/**
 * The x-axis categories for the shown seasons, in season order. A window close to a year long can hold the same ISO
 * week number twice (Jan 1 in W52 of the year before and late December in W52; or W1 at both ends). Each slot keeps
 * its own key, and the row label tells the two apart the way the spreadsheet does (SPEC §8.2, §8.3): the week with
 * more days in the window keeps "W52", the other becomes "W52 (previous year)" or "W1 (next year)".
 */
export function weekSlots(shown: ScopeSeason[], weekStart: WeekStart): WeekSlot[] {
  if (shown.length === 0) return []
  if (weekStart === 'iso') {
    const days = new Map<string, number>()
    for (const s of shown) {
      for (let d = s.info.start; d < s.info.endExclusive; d += DAY_MS) {
        const w = isoWeek(d)
        const k = `${w.year - s.key}:${w.week}`
        days.set(k, (days.get(k) ?? 0) + 1)
      }
    }
    const list = [...days.keys()]
      .map((k) => {
        const [dy, w] = k.split(':').map(Number)
        return { k, dy, w, n: days.get(k) ?? 0 }
      })
      .sort((a, b) => a.dy - b.dy || a.w - b.w)
    // The main slot of each week number: most days in the window, then the week-year closest to the season key.
    const main = new Map<number, (typeof list)[number]>()
    for (const x of list) {
      const m = main.get(x.w)
      if (!m || x.n > m.n || (x.n === m.n && Math.abs(x.dy) < Math.abs(m.dy))) main.set(x.w, x)
    }
    return list.map(({ k, dy, w }) => {
      const m = main.get(w)!
      const axis = `W${w}`
      return { key: k, axis, label: m.k === k ? axis : `${axis} (${dy < m.dy ? 'previous' : 'next'} year)` }
    })
  }
  const first = shown[0]
  const weeks = Math.max(...shown.map((s) => Math.ceil(s.info.days / 7)))
  return Array.from({ length: weeks }, (_, o) => {
    const label = `Wk of ${md(first.info.start + 7 * o * DAY_MS)}`
    return { key: `s${o}`, label, axis: label }
  })
}

export function weekValue(r: WeeklyRow, metric: Metric): number | null {
  return metric === 'avg' ? r.avgPerCompleteDay : r.value
}

/** Partial detail for a period row: "partial: 5 of 7 days complete" or "2 of 3 sites with full data". */
export function periodCoverageText(r: { completeDays: number; daysInWindow: number; sitesActive?: number; sitesComplete?: number }): string {
  if (r.sitesActive !== undefined) return `${r.sitesComplete ?? 0} of ${r.sitesActive} sites with full data`
  return `partial: ${r.completeDays} of ${r.daysInWindow} days complete`
}

interface WeekLine {
  season: ScopeSeason
  rows: Map<number, WeeklyRow>
  data: unknown[]
}

export function weeklyLines(theme: ChartTheme, weekly: WeeklyRow[], shown: ScopeSeason[], slots: WeekSlot[], weekStart: WeekStart, metric: Metric): WeekLine[] {
  const slotIndex = new Map(slots.map((s, i) => [s.key, i]))
  return shown.map((s) => {
    const color = seasonColor(theme, s.key)
    const rows = new Map<number, WeeklyRow>()
    for (const r of weekly) {
      if (r.seasonKey !== s.key) continue
      const i = slotIndex.get(weekKey(r, weekStart))
      if (i !== undefined) rows.set(i, r)
    }
    const exists = seasonWeekKeys(s, weekStart)
    // Weeks of this season in order, with their value (null = no data: a gap).
    const pts: { i: number; r: WeeklyRow | undefined; v: number | null }[] = []
    slots.forEach((slot, i) => {
      if (!exists.has(slot.key)) return
      const r = rows.get(i)
      pts.push({ i, r, v: r ? weekValue(r, metric) : null })
    })
    // Partial weeks get hollow markers; an isolated complete week gets a filled one so it stays visible.
    const data = pts.map((pt, k) => {
      if (!pt.r || pt.v === null) return [pt.i, null]
      if (pt.r.partial) return { value: [pt.i, pt.v], ...hollowPoint(theme, color) }
      const isolated = (pts[k - 1]?.v ?? null) === null && (pts[k + 1]?.v ?? null) === null
      return isolated ? { value: [pt.i, pt.v], ...filledPoint(theme, color) } : { value: [pt.i, pt.v], symbol: 'none' }
    })
    return { season: s, rows, data }
  })
}

export function weeklyOption(theme: ChartTheme, frame: Frame, slots: WeekSlot[], lines: WeekLine[], metric: Metric): Record<string, unknown> {
  const labelIndex = new Map<string, number>()
  slots.forEach((s, i) => {
    if (!labelIndex.has(s.axis)) labelIndex.set(s.axis, i)
  })
  const fmt = metric === 'avg' ? formatAvg : formatTotal
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame),
    xAxis: categoryAxis(
      theme,
      frame,
      slots.map((s) => s.axis),
      { boundaryGap: false },
    ),
    yAxis: valueAxis(theme, frame, metric === 'avg' ? 'Average users per complete day' : 'Users per week'),
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const first = asParams(p)[0] as { dataIndex?: number; axisValue?: string; value?: unknown } | undefined
        const v = first?.value
        const i = Array.isArray(v) && typeof v[0] === 'number' ? v[0] : (labelIndex.get(String(first?.axisValue ?? '')) ?? -1)
        const slot = slots[i]
        if (!slot) return ''
        const rows: TipRow[] = []
        let est = false
        for (const l of [...lines].reverse()) {
          const r = l.rows.get(i)
          if (!r) continue
          const val = weekValue(r, metric)
          const range = r.start === r.end ? md(r.start) : `${md(r.start)} – ${md(r.end)}`
          const details = [range]
          if (r.partial) details.push(periodCoverageText(r))
          if (metric === 'avg' && r.avgMethod === 'sum-of-site-averages') {
            details.push('estimated')
            est = true
          }
          rows.push({ color: seasonColor(theme, l.season.key), value: val === null ? 'no complete days' : fmt(val), label: l.season.label, detail: details.join(' · ') })
        }
        if (rows.length === 0) rows.push({ value: 'No data', label: 'in this week' })
        return tooltipHtml(theme, slot.label, rows, est ? [ESTIMATED_MARKER] : [])
      },
      'line',
    ),
    series: lines.map((l, k) => lineSeries(theme, l.season.display, l.data, seasonColor(theme, l.season.key), { faded: l.season.faded, z: 2 + k })),
  }
}

export function buildWeekly(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, theme, metric } = input
  const noun = analysis.periodNoun
  const weekStart = analysis.season.weekStart
  const seasons = scopeSeasons(analysis, scope)
  const { shown, capped, total } = capSeasons(seasons)
  const base = {
    id: 'A4' as const,
    title: chartTitle('A4', noun),
    definition: chartDefinition('A4', noun, metric, weekStart),
    seasonText: seasonRangeText(shown),
    height: 320,
  }
  const shownKeys = new Set(shown.map((s) => s.key))
  const rowsShown = scope.weekly.filter((r) => shownKeys.has(r.seasonKey))
  const empty =
    scopeEmpty(scope, noun) ??
    (rowsShown.length === 0
      ? { title: `No weeks with data in the ${noun.toLowerCase()}` }
      : metric === 'avg' && !rowsShown.some((r) => r.avgPerCompleteDay !== null)
        ? NO_COMPLETE_DAYS
        : null)
  if (empty) return { ...base, empty, option: null, legend: [], notes: [], cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const slots = weekSlots(shown, weekStart)
  const lines = weeklyLines(theme, scope.weekly, shown, slots, weekStart, metric)
  const legend: LegendItem[] = shown.map((s) => ({ name: s.display, color: seasonColor(theme, s.key), mark: 'line', faded: s.faded }))
  if (rowsShown.some((r) => r.partial)) {
    legend.push({
      name: scope.isAll ? 'Partial week (a site is missing data)' : 'Partial week (not every day complete)',
      color: theme.textSecondary,
      mark: 'hollow',
    })
  }
  const estimated = metric === 'avg' && rowsShown.some((r) => r.avgMethod === 'sum-of-site-averages')
  const notes: string[] = []
  if (metric === 'total' && rowsShown.some((r) => r.daysInWindow < 7)) {
    notes.push(
      `Weeks at the start or end of a ${noun.toLowerCase()} can be shorter than 7 days, so their totals are lower. Choose "Avg per complete day" to compare them fairly.`,
    )
  }
  if (capped) notes.push(capNote(noun, total))
  return {
    ...base,
    empty: null,
    option: weeklyOption(theme, frame, slots, lines, metric),
    legend,
    notes,
    cautions: estimated ? [ESTIMATED_CAUTION] : [],
    ariaLabel: `${base.title}: weekly ${metric === 'avg' ? 'average per complete day' : 'totals'} for ${base.seasonText}. Use the table view for every value.`,
  }
}
