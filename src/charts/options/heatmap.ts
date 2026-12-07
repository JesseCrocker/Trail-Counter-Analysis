/**
 * A8 Hour × weekday heatmap (SPEC §6.2): average users per (weekday, hour) over hourly bins on complete days, on the
 * sequential ramp (near zero recedes toward the surface, more is darker in light mode / brighter in dark mode).
 * Cells with no complete day are left empty. A continuous visualMap maps the colours; it is drawn as the scale legend
 * in exports, while the screen shows the same scale in HTML (ChartModel.scale) so it fits narrow screens.
 */
import { formatAvg, formatAxis, formatTotal } from '../../lib/format'
import { WEEKDAY_LONG, WEEKDAY_SHORT } from '../../lib/time'
import type { HeatCell } from '../../lib/types'
import type { ChartTheme } from '../theme'
import { baseOption, categoryAxis, gridFor, tooltip, tooltipHtml } from './common'
import { hourLabel, hourRange } from './hourOfDay'
import { scopeSeasons, seasonSelText } from './seasons'
import { chartDefinition, chartTitle, ESTIMATED_CAUTION, ESTIMATED_MARKER, NO_COMPLETE_DAYS, noHourlyEmpty, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame } from './types'

/** A "nice" upper bound for the colour scale (1, 2, 2.5, 5 × 10^k). */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p
  return 10 * p
}

function scaleMaxText(top: number): string {
  return top >= 10 ? formatAxis(top) : formatAvg(top)
}

export function heatmapOption(cells: HeatCell[], theme: ChartTheme, frame: Frame, estimated: boolean): Record<string, unknown> {
  const byKey = new Map(cells.map((c) => [`${c.weekday}:${c.hour}`, c]))
  let max = 0
  for (const c of cells) if (c.avg !== null && c.avg > max) max = c.avg
  const top = niceMax(max)
  const scaleH = 16
  const scaleBand = frame.export ? scaleH + frame.font + 12 : 0
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame, { bottom: scaleBand }),
    xAxis: categoryAxis(
      theme,
      frame,
      Array.from({ length: 24 }, (_, h) => hourLabel(h)),
      { name: 'Hour starting', interval: frame.export ? 1 : 2 },
    ),
    yAxis: categoryAxis(theme, frame, WEEKDAY_SHORT, { inverse: true, interval: 0, vertical: true }),
    visualMap: {
      show: frame.export,
      type: 'continuous',
      dimension: 2,
      min: 0,
      max: top,
      calculable: false,
      realtime: false,
      orient: 'horizontal',
      left: 'center',
      bottom: frame.bottom + 2,
      itemWidth: scaleH,
      itemHeight: 360,
      inRange: { color: theme.sequential },
      text: [`${scaleMaxText(top)} users per hour`, '0'],
      textGap: 8,
      textStyle: { color: theme.textSecondary, fontSize: frame.font },
      hoverLink: true,
    },
    tooltip: tooltip(theme, 'item', (p) => {
      const v = (p as { value?: unknown }).value
      if (!Array.isArray(v)) return ''
      const c = byKey.get(`${v[1]}:${v[0]}`)
      if (!c) return ''
      const detail =
        estimated || c.estimated ? 'sum of each site’s own average' : c.n > 0 ? `over ${formatTotal(c.n)} complete ${c.n === 1 ? 'day' : 'days'}` : undefined
      return tooltipHtml(
        theme,
        `${WEEKDAY_LONG[c.weekday]} ${hourRange(c.hour)}`,
        [{ value: formatAvg(c.avg), label: 'average users', detail }],
        estimated || c.estimated ? [ESTIMATED_MARKER] : [],
      )
    }),
    series: [
      {
        type: 'heatmap',
        name: 'Average users per hour',
        data: cells.map((c) => [c.hour, c.weekday, c.avg === null ? '-' : c.avg]),
        itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 2 },
        emphasis: { itemStyle: { borderColor: theme.textPrimary, borderWidth: 1 } },
        progressive: 0,
      },
    ],
  }
}

export function buildHeatmap(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, season, theme } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope)
  const base = {
    id: 'A8' as const,
    title: chartTitle('A8', noun),
    definition: chartDefinition('A8', noun, input.metric, analysis.season.weekStart).replace(
      'Darker means busier',
      theme.mode === 'dark' ? 'Brighter means busier' : 'Darker means busier',
    ),
    seasonText: seasonSelText(season, seasons, noun),
    legend: [],
    height: 330,
  }
  const notes: string[] = []
  if (scope.isAll && scope.sitesWithoutHourly.length > 0) {
    notes.push(`Left out because they record only daily (or multi-hour) totals: ${scope.sitesWithoutHourly.join(', ')}.`)
  }
  const table = scope.heatmap[season]
  const cells = table?.cells ?? []
  const empty =
    scopeEmpty(scope, noun) ?? (!scope.hasHourly ? noHourlyEmpty(scope) : cells.some((c) => c.avg !== null) ? null : NO_COMPLETE_DAYS)
  if (empty) return { ...base, empty, option: null, notes, cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const estimated = table.method === 'sum-of-site-averages' || cells.some((c) => c.estimated)
  let peak = cells[0]
  for (const c of cells) if (c.avg !== null && (peak.avg === null || c.avg > peak.avg)) peak = c
  let max = 0
  for (const c of cells) if (c.avg !== null && c.avg > max) max = c.avg
  return {
    ...base,
    empty: null,
    option: heatmapOption(cells, theme, frame, estimated),
    scale: { colors: theme.sequential, min: '0', max: scaleMaxText(niceMax(max)), label: 'Average users per hour' },
    notes,
    cautions: estimated ? [ESTIMATED_CAUTION] : [],
    ariaLabel: `${base.title}, ${base.seasonText}. Busiest: ${WEEKDAY_LONG[peak.weekday]} at ${hourLabel(peak.hour)} with ${formatAvg(peak.avg)} users on average. Use the table view for every value.`,
  }
}
