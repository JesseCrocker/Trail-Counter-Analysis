/** A1 Users per hour of day (SPEC §6.2): 24 columns, average users per hour over complete days. */
import { formatAvg, formatTotal } from '../../lib/format'
import type { HourOfDayRow } from '../../lib/types'
import { seasonColor, type ChartTheme } from '../theme'
import { asParams, barItemStyle, barSeries, baseOption, categoryAxis, gridFor, tooltip, tooltipHtml, valueAxis } from './common'
import { scopeSeasons, seasonSelText } from './seasons'
import { chartDefinition, chartTitle, ESTIMATED_CAUTION, ESTIMATED_MARKER, NO_COMPLETE_DAYS, noHourlyEmpty, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame } from './types'

export function hourLabel(h: number): string {
  return `${String(h).padStart(2, '0')}:00`
}

export function hourRange(h: number): string {
  return `${hourLabel(h)}–${hourLabel((h + 1) % 24)}`
}

/** Colour of a single-series chart: slot 1 for all seasons combined, the season's own colour for one season. */
export function selColor(theme: ChartTheme, sel: string): string {
  return sel === 'all' ? theme.series[0] : seasonColor(theme, Number(sel))
}

/** Index of the largest non-null value (for the one selective direct label), or -1. */
export function maxIndex(values: (number | null)[]): number {
  let best = -1
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (v !== null && (best < 0 || v > (values[best] as number))) best = i
  }
  return best
}

export function hourOfDayOption(
  rows: HourOfDayRow[],
  theme: ChartTheme,
  frame: Frame,
  color: string,
  estimated: boolean,
): Record<string, unknown> {
  const values = rows.map((r) => r.avg)
  const peak = maxIndex(values)
  const data = rows.map((r, i) => ({
    value: r.avg,
    itemStyle: barItemStyle(color),
    ...(i === peak
      ? { label: { show: true, position: 'top', color: theme.textSecondary, fontSize: frame.font, formatter: () => formatAvg(r.avg) } }
      : {}),
  }))
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame),
    xAxis: categoryAxis(
      theme,
      frame,
      rows.map((r) => hourLabel(r.hour)),
      { name: 'Hour starting', interval: frame.export ? 1 : 2 },
    ),
    yAxis: valueAxis(theme, frame, 'Average users per hour'),
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const i = asParams(p)[0]?.dataIndex ?? 0
        const r = rows[i]
        if (!r) return ''
        const detail =
          estimated || r.estimated
            ? 'sum of each site’s own average'
            : r.n > 0
              ? `over ${formatTotal(r.n)} complete ${r.n === 1 ? 'day' : 'days'}`
              : 'no complete days'
        return tooltipHtml(
          theme,
          `Hour starting ${hourRange(r.hour)}`,
          [{ color, value: formatAvg(r.avg), label: 'average users', detail }],
          [`Total ${formatTotal(r.total)} users in ${formatTotal(r.bins)} hourly records`, ...(estimated || r.estimated ? [ESTIMATED_MARKER] : [])],
        )
      },
      'shadow',
    ),
    series: [barSeries('Average users per hour', data, color)],
  }
}

export function buildHourOfDay(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, season, theme } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope)
  const base = {
    id: 'A1' as const,
    title: chartTitle('A1', noun),
    definition: chartDefinition('A1', noun, input.metric, analysis.season.weekStart),
    seasonText: seasonSelText(season, seasons, noun),
    legend: [],
    height: 320,
  }
  const notes: string[] = []
  if (scope.isAll && scope.sitesWithoutHourly.length > 0) {
    notes.push(`Left out because they record only daily (or multi-hour) totals: ${scope.sitesWithoutHourly.join(', ')}.`)
  }
  const empty = scopeEmpty(scope, noun) ?? (!scope.hasHourly ? noHourlyEmpty(scope) : null)
  const table = scope.hourOfDay[season]
  const rows = table?.rows ?? []
  const finalEmpty = empty ?? (rows.some((r) => r.avg !== null) ? null : NO_COMPLETE_DAYS)
  if (finalEmpty) {
    return { ...base, empty: finalEmpty, option: null, notes, cautions: [], ariaLabel: `${base.title}: ${finalEmpty.title}` }
  }
  const estimated = table.method === 'sum-of-site-averages' || rows.some((r) => r.estimated)
  const color = selColor(theme, season)
  const peak = rows[maxIndex(rows.map((r) => r.avg))]
  return {
    ...base,
    empty: null,
    option: hourOfDayOption(rows, theme, frame, color, estimated),
    notes,
    cautions: estimated ? [ESTIMATED_CAUTION] : [],
    ariaLabel: `${base.title}, ${base.seasonText}. Busiest hour starts at ${hourLabel(peak.hour)} with ${formatAvg(peak.avg)} users on average. Use the table view for every value.`,
  }
}
