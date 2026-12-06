/**
 * A3 Users per day of year/season (SPEC §6.2): one 2px line per season, aligned on the season's (month, day)
 * positions. Missing days are null (gaps, never 0). A position that does not exist in a season (Feb 29 in a non-leap
 * year, or a clamped boundary) is skipped, so the line runs straight through it instead of breaking. Partial days get
 * hollow markers; an isolated complete day gets a filled marker so it stays visible.
 */
import { formatTotal } from '../../lib/format'
import { isValidDate, makeMs, MONTH_SHORT } from '../../lib/time'
import type { DailyRow, DayPosition, SeasonConfig, SeasonInfo } from '../../lib/types'
import { seasonColor, type ChartTheme } from '../theme'
import { asParams, baseOption, categoryAxis, filledPoint, gridFor, hollowPoint, lineSeries, tooltip, tooltipHtml, valueAxis, type TipRow } from './common'
import { capNote, capSeasons, scopeSeasons, seasonRangeText, type ScopeSeason } from './seasons'
import { chartDefinition, chartTitle, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame, LegendItem } from './types'

/** Whether a (month, day) position is a real day inside this season's window. */
export function positionInSeason(pos: Pick<DayPosition, 'month' | 'day'>, info: Pick<SeasonInfo, 'key' | 'start' | 'endExclusive'>, season: Pick<SeasonConfig, 'startMonth' | 'startDay'>): boolean {
  const md = pos.month * 100 + pos.day
  const startMd = season.startMonth * 100 + season.startDay
  const year = md >= startMd ? info.key : info.key + 1
  if (!isValidDate(year, pos.month, pos.day)) {
    // A Feb 29 start clamps to Feb 28 in a non-leap year; that first day sits at the "Feb 29" position (SPEC A3).
    return pos.month === 2 && pos.day === 29 && season.startMonth === 2 && season.startDay === 29 && makeMs(year, 2, 28) === info.start
  }
  const t = makeMs(year, pos.month, pos.day)
  return t >= info.start && t < info.endExclusive
}

/** "partial: 18 of 24 h" (site) or "2 of 3 sites with full data" (All sites). */
export function dayCoverageText(r: DailyRow): string {
  if (r.sitesActive !== undefined) return `${r.sitesComplete ?? 0} of ${r.sitesActive} sites with full data`
  return `partial: ${r.hoursCovered} of 24 h`
}

interface SeasonLine {
  season: ScopeSeason
  /** Row per position index. */
  rows: Map<number, DailyRow>
  data: unknown[]
}

export function dailyLines(theme: ChartTheme, positions: DayPosition[], daily: DailyRow[], shown: ScopeSeason[], season: SeasonConfig): SeasonLine[] {
  const posIndex = new Map(positions.map((p, i) => [p.key, i]))
  return shown.map((s) => {
    const color = seasonColor(theme, s.key)
    const rows = new Map<number, DailyRow>()
    for (const r of daily) {
      if (r.seasonKey !== s.key) continue
      const i = posIndex.get(r.position)
      if (i !== undefined) rows.set(i, r)
    }
    // Real days of this season in order: [index, value | null].
    const pts: { i: number; r: DailyRow | undefined }[] = []
    positions.forEach((p, i) => {
      if (positionInSeason(p, s.info, season)) pts.push({ i, r: rows.get(i) })
    })
    const data = pts.map((pt, k) => {
      if (!pt.r) return [pt.i, null]
      if (!pt.r.complete) return { value: [pt.i, pt.r.value], ...hollowPoint(theme, color) }
      const isolated = !pts[k - 1]?.r && !pts[k + 1]?.r
      return isolated ? { value: [pt.i, pt.r.value], ...filledPoint(theme, color) } : { value: [pt.i, pt.r.value], symbol: 'none' }
    })
    return { season: s, rows, data }
  })
}

export function dailyOption(theme: ChartTheme, frame: Frame, positions: DayPosition[], lines: SeasonLine[]): Record<string, unknown> {
  const labelIndex = new Map(positions.map((p, i) => [p.label, i]))
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame),
    xAxis: categoryAxis(
      theme,
      frame,
      positions.map((p) => p.label),
      {
        boundaryGap: false,
        interval: (i: number) => positions[i]?.day === 1 || i === 0,
        formatter: (v: string, i: number) => (positions[i]?.day === 1 ? MONTH_SHORT[positions[i].month - 1] : v),
      },
    ),
    yAxis: valueAxis(theme, frame, 'Users per day'),
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const first = asParams(p)[0] as { axisValue?: string } | undefined
        const i = labelIndex.get(String(first?.axisValue ?? '')) ?? -1
        if (i < 0) return ''
        const rows: TipRow[] = []
        for (const l of [...lines].reverse()) {
          const r = l.rows.get(i)
          if (!r) continue
          rows.push({ color: seasonColor(theme, l.season.key), value: formatTotal(r.value), label: l.season.label, detail: r.complete ? undefined : dayCoverageText(r) })
        }
        if (rows.length === 0) rows.push({ value: 'No data', label: 'on this day' })
        return tooltipHtml(theme, positions[i].label, rows)
      },
      'line',
    ),
    series: lines.map((l, k) => lineSeries(theme, l.season.display, l.data, seasonColor(theme, l.season.key), { faded: l.season.faded, z: 2 + k })),
  }
}

export function buildDaily(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, theme } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope)
  const { shown, capped, total } = capSeasons(seasons)
  const base = {
    id: 'A3' as const,
    title: chartTitle('A3', noun),
    definition: chartDefinition('A3', noun, input.metric, analysis.season.weekStart),
    seasonText: seasonRangeText(shown),
    height: 340,
  }
  const empty = scopeEmpty(scope, noun) ?? (scope.daily.length === 0 ? { title: `No days with data in the ${noun.toLowerCase()}` } : null)
  if (empty) return { ...base, empty, option: null, legend: [], notes: [], cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const lines = dailyLines(theme, analysis.positions, scope.daily, shown, analysis.season)
  const legend: LegendItem[] = shown.map((s) => ({ name: s.display, color: seasonColor(theme, s.key), mark: 'line', faded: s.faded }))
  const anyPartial = lines.some((l) => [...l.rows.values()].some((r) => !r.complete))
  if (anyPartial) {
    legend.push({
      name: scope.isAll ? 'Partial day (not every site recorded all 24 hours)' : 'Partial day (fewer than 24 hours recorded)',
      color: theme.textSecondary,
      mark: 'hollow',
    })
  }
  return {
    ...base,
    empty: null,
    option: dailyOption(theme, frame, analysis.positions, lines),
    legend,
    notes: capped ? [capNote(noun, total)] : [],
    cautions: [],
    ariaLabel: `${base.title}: daily totals for ${shown.length === 1 ? shown[0].label : `${shown.length} ${noun.toLowerCase()}s (${base.seasonText})`}, lined up by date. Use the table view for every value.`,
  }
}
