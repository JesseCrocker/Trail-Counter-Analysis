/**
 * A6 Total user days per year/season (SPEC §6.2): one column per season in its season colour, with a coverage label
 * on the cap. Partial and in-progress seasons are lighter and hatched; the axis label carries the status.
 */
import { formatAvg, formatPct, formatTotal } from '../../lib/format'
import type { SeasonTotalRow } from '../../lib/types'
import { seasonColor, type ChartTheme } from '../theme'
import { asParams, barItemStyle, barSeries, baseOption, categoryAxis, gridFor, tooltip, tooltipHtml, valueAxis } from './common'
import { capNote, capSeasons, scopeSeasons, seasonRangeText, statusText, type ScopeSeason } from './seasons'
import { chartDefinition, chartTitle, COUNTER_PASSES_NOTE, ESTIMATED_MARKER, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame, LegendItem } from './types'

export function seasonTotalsOption(theme: ChartTheme, frame: Frame, shown: (ScopeSeason & { totals: SeasonTotalRow })[], noun: string): Record<string, unknown> {
  const data = shown.map((s) => ({
    value: s.totals.total,
    itemStyle: barItemStyle(seasonColor(theme, s.key), { partial: s.faded }),
    label: {
      show: true,
      position: 'top',
      color: theme.textSecondary,
      fontSize: frame.font,
      formatter: () => formatPct(s.totals.coverage),
    },
  }))
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame, { top: frame.font + 4 }),
    xAxis: categoryAxis(
      theme,
      frame,
      shown.map((s) => s.label),
      { interval: 0, formatter: (v: string, i: number) => (shown[i] && shown[i].faded ? `${v}\n${statusText(shown[i].status)}` : v) },
    ),
    yAxis: valueAxis(theme, frame, 'Total users'),
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const s = shown[asParams(p)[0]?.dataIndex ?? 0]
        if (!s) return ''
        const r = s.totals
        const footer = [
          `Coverage ${formatPct(r.coverage, 1)} (${statusText(r.status)})`,
          `${formatTotal(r.daysWithData)} days with data · ${formatTotal(r.completeDays)} complete of ${formatTotal(r.daysInWindow)} days in the ${noun}`,
          `Average per complete day: ${formatAvg(r.avgPerCompleteDay)}${r.avgMethod === 'sum-of-site-averages' ? ` (${ESTIMATED_MARKER})` : ''}`,
        ]
        if (r.sitesActive !== undefined) footer.push(`${r.sitesComplete ?? 0} of ${r.sitesActive} sites with full data`)
        return tooltipHtml(theme, s.display, [{ color: seasonColor(theme, s.key), value: formatTotal(r.total), label: 'users' }], footer)
      },
      'shadow',
    ),
    series: [barSeries('Total users', data, theme.series[0])],
  }
}

export function buildSeasonTotals(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, theme } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope).filter((s): s is ScopeSeason & { totals: SeasonTotalRow } => s.totals !== undefined)
  const { shown, capped, total } = capSeasons(seasons)
  const base = {
    id: 'A6' as const,
    title: chartTitle('A6', noun),
    definition: chartDefinition('A6', noun, input.metric, analysis.season.weekStart),
    seasonText: seasonRangeText(shown),
    height: 320,
  }
  const empty = scopeEmpty(scope, noun) ?? (shown.length === 0 ? { title: `No ${noun.toLowerCase()} totals to show` } : null)
  if (empty) return { ...base, empty, option: null, legend: [], notes: [COUNTER_PASSES_NOTE], cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const legend: LegendItem[] = []
  if (shown.some((s) => s.faded)) {
    legend.push({ name: `Partial (under 90% coverage) or in progress`, color: theme.textSecondary, mark: 'hatched' })
  }
  const notes = [COUNTER_PASSES_NOTE]
  if (capped) notes.push(capNote(noun, total))
  return {
    ...base,
    empty: null,
    option: seasonTotalsOption(theme, frame, shown, noun.toLowerCase()),
    legend,
    notes,
    cautions: [],
    ariaLabel: `${base.title}: ${shown.map((s) => `${s.display} ${formatTotal(s.totals.total)} users`).join('; ')}.`,
  }
}
