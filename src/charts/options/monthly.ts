/**
 * A5 Users per month (SPEC §6.2): grouped columns, one series per season, months in season order. Partial months
 * are lighter and hatched, with "n of N days" in the tooltip. Total (default) or average per complete day.
 */
import { formatAvg, formatTotal } from '../../lib/format'
import { formatMonthDay, MONTH_LONG, MONTH_SHORT } from '../../lib/time'
import type { MonthlyRow, SeasonConfig } from '../../lib/types'
import { seasonColor, type ChartTheme } from '../theme'
import { asParams, barItemStyle, barSeries, baseOption, categoryAxis, gridFor, tooltip, tooltipHtml, valueAxis, type TipRow } from './common'
import { capNote, capSeasons, scopeSeasons, seasonRangeText, type ScopeSeason } from './seasons'
import { chartDefinition, chartTitle, ESTIMATED_CAUTION, ESTIMATED_MARKER, NO_COMPLETE_DAYS, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame, LegendItem, Metric } from './types'
import { periodCoverageText } from './weekly'

export function monthValue(r: MonthlyRow, metric: Metric): number | null {
  return metric === 'avg' ? r.avgPerCompleteDay : r.value
}

/** Key of a month row within a season: its order (index in monthOrder), since a month can appear twice. */
export function monthKey(seasonKey: number, order: number): string {
  return `${seasonKey}:${order}`
}

/**
 * "July", or for a month that opens and closes the season (a window such as Jul 15 – Jul 14 lists it twice)
 * "July (from Jul 15)" / "July (to Jul 14)", as in the spreadsheet.
 */
export function monthSlotLabel(monthOrder: number[], season: SeasonConfig, order: number): string {
  const month = monthOrder[order]
  const name = MONTH_LONG[month - 1]
  if (monthOrder.indexOf(month) === monthOrder.lastIndexOf(month)) return name
  return order === 0
    ? `${name} (from ${formatMonthDay(season.startMonth, season.startDay)})`
    : `${name} (to ${formatMonthDay(season.endMonth, season.endDay)})`
}

export function monthlyOption(
  theme: ChartTheme,
  frame: Frame,
  monthOrder: number[],
  monthly: MonthlyRow[],
  shown: ScopeSeason[],
  metric: Metric,
  season: SeasonConfig,
): Record<string, unknown> {
  const byKey = new Map<string, MonthlyRow>()
  for (const r of monthly) byKey.set(monthKey(r.seasonKey, r.order), r)
  const fmt = metric === 'avg' ? formatAvg : formatTotal
  const series = shown.map((s) => {
    const color = seasonColor(theme, s.key)
    const data = monthOrder.map((_m, order) => {
      const r = byKey.get(monthKey(s.key, order))
      const v = r ? monthValue(r, metric) : null
      if (!r || v === null) return null
      return { value: v, itemStyle: barItemStyle(color, { partial: r.partial }) }
    })
    return barSeries(s.display, data, color)
  })
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame),
    xAxis: categoryAxis(theme, frame, monthOrder.map((m) => MONTH_SHORT[m - 1]), { interval: 0 }),
    yAxis: valueAxis(theme, frame, metric === 'avg' ? 'Average users per complete day' : 'Users per month'),
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const i = asParams(p)[0]?.dataIndex ?? 0
        const m = monthOrder[i]
        if (m === undefined) return ''
        const rows: TipRow[] = []
        let est = false
        for (const s of [...shown].reverse()) {
          const r = byKey.get(monthKey(s.key, i))
          if (!r) continue
          const v = monthValue(r, metric)
          const details: string[] = []
          if (r.partial) details.push(periodCoverageText(r))
          if (metric === 'avg' && r.avgMethod === 'sum-of-site-averages') {
            details.push('estimated')
            est = true
          }
          rows.push({
            color: seasonColor(theme, s.key),
            value: v === null ? 'no complete days' : fmt(v),
            label: s.label,
            detail: details.length ? details.join(' · ') : undefined,
          })
        }
        if (rows.length === 0) rows.push({ value: 'No data', label: 'in this month' })
        return tooltipHtml(theme, monthSlotLabel(monthOrder, season, i), rows, est ? [ESTIMATED_MARKER] : [])
      },
      'shadow',
    ),
    series,
  }
}

export function buildMonthly(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, theme, metric } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope)
  const { shown, capped, total } = capSeasons(seasons)
  const base = {
    id: 'A5' as const,
    title: chartTitle('A5', noun),
    definition: chartDefinition('A5', noun, metric, analysis.season.weekStart),
    seasonText: seasonRangeText(shown),
    height: 320,
  }
  const shownKeys = new Set(shown.map((s) => s.key))
  const rowsShown = scope.monthly.filter((r) => shownKeys.has(r.seasonKey))
  const empty =
    scopeEmpty(scope, noun) ??
    (rowsShown.length === 0
      ? { title: `No months with data in the ${noun.toLowerCase()}` }
      : metric === 'avg' && !rowsShown.some((r) => r.avgPerCompleteDay !== null)
        ? NO_COMPLETE_DAYS
        : null)
  if (empty) return { ...base, empty, option: null, legend: [], notes: [], cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const legend: LegendItem[] = shown.map((s) => ({ name: s.display, color: seasonColor(theme, s.key), mark: 'bar' }))
  if (rowsShown.some((r) => r.partial)) {
    legend.push({
      name: scope.isAll ? 'Partial month (a site is missing data)' : 'Partial month (not every day complete)',
      color: theme.textSecondary,
      mark: 'hatched',
    })
  }
  const estimated = metric === 'avg' && rowsShown.some((r) => r.avgMethod === 'sum-of-site-averages')
  return {
    ...base,
    empty: null,
    option: monthlyOption(theme, frame, analysis.monthOrder, scope.monthly, shown, metric, analysis.season),
    legend,
    notes: capped ? [capNote(noun, total)] : [],
    cautions: estimated ? [ESTIMATED_CAUTION] : [],
    ariaLabel: `${base.title}: monthly ${metric === 'avg' ? 'average per complete day' : 'totals'} for ${base.seasonText}, months in ${noun.toLowerCase()} order. Use the table view for every value.`,
  }
}
