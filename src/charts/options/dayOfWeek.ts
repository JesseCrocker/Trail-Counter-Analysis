/** A2 Users per day of week (SPEC §6.2): 7 columns Mon–Sun, mean daily total over complete days. */
import { formatAvg, formatTotal } from '../../lib/format'
import { WEEKDAY_LONG, WEEKDAY_SHORT } from '../../lib/time'
import type { DayOfWeekRow } from '../../lib/types'
import type { ChartTheme } from '../theme'
import { asParams, barItemStyle, barSeries, baseOption, categoryAxis, gridFor, tooltip, tooltipHtml, valueAxis } from './common'
import { maxIndex, selColor } from './hourOfDay'
import { scopeSeasons, seasonSelText } from './seasons'
import { chartDefinition, chartTitle, ESTIMATED_CAUTION, ESTIMATED_MARKER, NO_COMPLETE_DAYS, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame, LegendItem } from './types'

/** Means from fewer than this many complete days get a caution (SPEC §6.2 A2). */
export const MIN_RELIABLE_DAYS = 4

/** A row whose mean rests on fewer than 4 complete days (estimated All-sites rows are flagged separately). */
export function fewDays(r: DayOfWeekRow): boolean {
  return !r.estimated && r.avg !== null && r.n < MIN_RELIABLE_DAYS
}

export function dayOfWeekOption(rows: DayOfWeekRow[], theme: ChartTheme, frame: Frame, color: string, estimated: boolean): Record<string, unknown> {
  const peak = maxIndex(rows.map((r) => r.avg))
  const data = rows.map((r, i) => ({
    value: r.avg,
    itemStyle: barItemStyle(color, { partial: fewDays(r) }),
    ...(i === peak
      ? { label: { show: true, position: 'top', color: theme.textSecondary, fontSize: frame.font, formatter: () => formatAvg(r.avg) } }
      : {}),
  }))
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame),
    xAxis: categoryAxis(theme, frame, rows.map((r) => WEEKDAY_SHORT[r.weekday]), { interval: 0 }),
    yAxis: valueAxis(theme, frame, 'Average users per day'),
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const r = rows[asParams(p)[0]?.dataIndex ?? 0]
        if (!r) return ''
        const days = estimated || r.estimated ? 'sum of each site’s own average' : `${formatTotal(r.n)} complete ${r.n === 1 ? 'day' : 'days'}`
        const detail = r.median !== null ? `median ${formatAvg(r.median)} · ${days}` : days
        const footer = [`Total ${formatTotal(r.total)} users on ${formatTotal(r.daysWithData)} days with data`]
        if (fewDays(r)) footer.push('n < 4: fewer than 4 complete days, treat with caution')
        if (estimated || r.estimated) footer.push(ESTIMATED_MARKER)
        return tooltipHtml(theme, WEEKDAY_LONG[r.weekday], [{ color, value: formatAvg(r.avg), label: 'average users per day', detail }], footer)
      },
      'shadow',
    ),
    series: [barSeries('Average users per day', data, color)],
  }
}

export function buildDayOfWeek(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, season, theme } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope)
  const base = {
    id: 'A2' as const,
    title: chartTitle('A2', noun),
    definition: chartDefinition('A2', noun, input.metric, analysis.season.weekStart),
    seasonText: seasonSelText(season, seasons, noun),
    height: 320,
  }
  const table = scope.dayOfWeek[season]
  const rows = table?.rows ?? []
  const empty = scopeEmpty(scope, noun) ?? (rows.some((r) => r.avg !== null) ? null : NO_COMPLETE_DAYS)
  if (empty) return { ...base, empty, option: null, legend: [], notes: [], cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const color = selColor(theme, season)
  const estimated = table.method === 'sum-of-site-averages' || rows.some((r) => r.estimated)
  const few = rows.filter(fewDays)
  const cautions: string[] = []
  if (estimated) cautions.push(ESTIMATED_CAUTION)
  if (few.length) {
    const names = few.map((r) => WEEKDAY_SHORT[r.weekday]).join(', ')
    cautions.push(`n < 4: ${names} ${few.length === 1 ? 'has' : 'have'} fewer than 4 complete days. Treat ${few.length === 1 ? 'it' : 'them'} with caution.`)
  }
  const legend: LegendItem[] = few.length ? [{ name: 'Fewer than 4 complete days (uncertain)', color, mark: 'hatched' }] : []
  const peak = rows[maxIndex(rows.map((r) => r.avg))]
  return {
    ...base,
    empty: null,
    option: dayOfWeekOption(rows, theme, frame, color, estimated),
    legend,
    notes: [],
    cautions,
    ariaLabel: `${base.title}, ${base.seasonText}. Busiest day is ${WEEKDAY_LONG[peak.weekday]} with ${formatAvg(peak.avg)} users on average. Use the table view for every value.`,
  }
}
