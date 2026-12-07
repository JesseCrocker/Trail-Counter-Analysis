/**
 * Charts and tables for unusual custom season windows (SPEC A3, A5):
 * - A window that starts and ends in the same month (Jul 15 – Jul 14) lists that month twice; the A5 chart and table
 *   keep the opening and closing parts apart (keyed by MonthlyRow.order, as the spreadsheet does).
 * - A window that starts on Feb 29 clamps to Feb 28 in a non-leap year; the A3 chart draws that day at "Feb 29".
 */
import { describe, expect, it } from 'vitest'
import { dailyLines, positionInSeason } from '../../src/charts/options/daily'
import { buildChart } from '../../src/charts/options/index'
import { scopeSeasons } from '../../src/charts/options/seasons'
import { buildTable } from '../../src/charts/tableData'
import { CHART_THEMES } from '../../src/charts/theme'
import { analyze } from '../../src/lib/analyze'
import { seasonInfo } from '../../src/lib/season'
import { DAY_MS, type Bin, type ProcessedData, type ProjectConfig, type SeasonConfig, type SiteSeries } from '../../src/lib/types'

type Obj = Record<string, unknown>
const light = CHART_THEMES.light
const D = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

/** Hourly bins over [from, to] (inclusive days), 36 users per day. */
function hoursOver(from: number, to: number): Bin[] {
  const out: Bin[] = []
  for (let day = from; day <= to; day += DAY_MS) {
    for (let h = 0; h < 24; h++) out.push({ start: day + h * 3_600_000, hours: 1, value: h < 12 ? 1 : 2 })
  }
  return out
}
function data(name: string, bins: Bin[]): ProcessedData {
  const site: SiteSeries = {
    site: name,
    rawNames: [name],
    devices: ['RL12CD'],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins,
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: true,
    hasCoarse: false,
  }
  return { sites: [site], rawNames: [], fileStats: [], issues: [] }
}
function config(season: SeasonConfig): ProjectConfig {
  return {
    format: 'trail-counter-analysis-project',
    formatVersion: 1,
    projectName: 'Test',
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season,
    dismissedSuggestions: [],
  }
}
const custom = (sm: number, sd: number, em: number, ed: number): SeasonConfig => ({ preset: 'custom', startMonth: sm, startDay: sd, endMonth: em, endDay: ed, weekStart: 'season' })

describe('A5 with a window that starts and ends in the same month', () => {
  const analysis = analyze(data('Ridge Loop', hoursOver(D(2024, 7, 15), D(2025, 7, 14))), config(custom(7, 15, 7, 14)))
  const scope = analysis.scopes.find((s) => s.scope === 'Ridge Loop')!

  it('draws the opening and closing parts of July as separate bars', () => {
    const model = buildChart('A5', { analysis, scope, season: 'all', metric: 'total', theme: light })
    const option = model.option as Obj
    const series = option.series as Obj[]
    expect(series).toHaveLength(1)
    const values = (series[0].data as ({ value: number } | null)[]).map((d) => d?.value ?? null)
    expect(values).toHaveLength(13)
    expect(values[0]).toBe(17 * 36)
    expect(values[12]).toBe(14 * 36)
    expect(values.reduce((s: number, v) => s + (v ?? 0), 0)).toBe(365 * 36)
    // The tooltip names which part of July a bar is.
    const fmt = (option.tooltip as Obj).formatter as (p: unknown) => string
    expect(fmt([{ dataIndex: 0 }])).toContain('July (from Jul 15)')
    expect(fmt([{ dataIndex: 12 }])).toContain('July (to Jul 14)')
  })

  it('lists both parts of July in the table, labelled like the spreadsheet', () => {
    const table = buildTable('A5', { analysis, scope, season: 'all', metric: 'total' })
    expect(table.rows.map((r) => r[0])).toEqual([
      'July (from Jul 15)',
      'August',
      'September',
      'October',
      'November',
      'December',
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July (to Jul 14)',
    ])
    expect(table.rows[0][1]).toBe(17 * 36)
    expect(table.rows[12][1]).toBe(14 * 36)
  })
})

describe('A3 with a window that starts on Feb 29', () => {
  it('draws the clamped first day (Feb 28 of a non-leap year) at the "Feb 29" position', () => {
    const season = custom(2, 29, 6, 30)
    const analysis = analyze(data('Ridge Loop', hoursOver(D(2025, 2, 28), D(2025, 3, 9))), config(season))
    const scope = analysis.scopes.find((s) => s.scope === 'Ridge Loop')!
    const feb29 = { month: 2, day: 29 }
    expect(positionInSeason(feb29, seasonInfo(2025, season), season)).toBe(true)
    // Not for a season whose start is not Feb 29.
    expect(positionInSeason(feb29, seasonInfo(2025, custom(2, 28, 6, 30)), custom(2, 28, 6, 30))).toBe(false)
    const [line] = dailyLines(light, analysis.positions, scope.daily, scopeSeasons(analysis, scope), season)
    const first = line.data[0] as unknown[] | Obj
    const value = Array.isArray(first) ? first : (first.value as unknown[])
    expect(value).toEqual([0, 36])
    // Every day of the window is a point: Feb 28 (clamped) through Jun 30, 2025.
    expect(line.data).toHaveLength(123)
  })
})
