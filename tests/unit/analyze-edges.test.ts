/**
 * Edge cases of season periods and All-sites averages:
 * - All-sites averages are estimated only when the sites really cover different periods (SPEC §6.3), not for a short
 *   first/last week or a short dataset where every site has full data on the same days.
 * - A custom season that starts on Feb 29 keeps its clamped first day (Feb 28 in a non-leap year) at the season's
 *   first position (SPEC §4, A3).
 * - A custom season that starts and ends in the same month keeps the opening and closing parts of that month apart
 *   (SPEC A5: months in season order).
 */
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import { ALL_SITES, DAY_MS, type Bin, type ProcessedData, type ProjectConfig, type ScopeAnalysis, type SeasonConfig, type SiteSeries } from '../../src/lib/types'

const D = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)

/** Hourly bins over [from, to] (inclusive days), value 1 at hours 0–11 and 2 at hours 12–23 (36 per day). */
function hoursOver(from: number, to: number, skip: (ms: number) => boolean = () => false): Bin[] {
  const out: Bin[] = []
  for (let day = from; day <= to; day += DAY_MS) {
    for (let h = 0; h < 24; h++) {
      const start = day + h * 3_600_000
      if (!skip(start)) out.push({ start, hours: 1, value: h < 12 ? 1 : 2 })
    }
  }
  return out
}
function site(name: string, bins: Bin[]): SiteSeries {
  return {
    site: name,
    rawNames: [name],
    devices: [`${name.slice(0, 2).toUpperCase()}12CD`],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins,
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: true,
    hasCoarse: false,
  }
}
function data(...sites: SiteSeries[]): ProcessedData {
  return { sites, rawNames: [], fileStats: [], issues: [] }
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
const CAL: SeasonConfig = { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' }
const WINTER: SeasonConfig = { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' }
const custom = (sm: number, sd: number, em: number, ed: number): SeasonConfig => ({ preset: 'custom', startMonth: sm, startDay: sd, endMonth: em, endDay: ed, weekStart: 'season' })
const allOf = (r: ReturnType<typeof analyze>): ScopeAnalysis => r.scopes.find((s) => s.scope === ALL_SITES)!
const estimatedNote = (a: ScopeAnalysis) => a.notes.some((n) => n.includes('estimated'))

describe('All sites: no estimate when every site has full data on the same days', () => {
  it('calendar year: the 1-day last week (Dec 31) uses the common day, and no note claims different periods', () => {
    const bins = () => hoursOver(D(2025, 1, 1), D(2025, 12, 31))
    const a = allOf(analyze(data(site('Ridge Loop', bins()), site('Example Trail', bins())), config(CAL)))
    const last = a.weekly[a.weekly.length - 1]
    expect([last.order, last.daysInWindow, last.completeDays]).toEqual([52, 1, 1])
    expect(last.avgMethod).toBe('common-days')
    expect(last.avgPerCompleteDay).toBe(72)
    expect(a.weekly.every((w) => w.avgMethod === 'common-days')).toBe(true)
    expect(a.seasonTotals[0]).toMatchObject({ status: 'complete', coverage: 1, avgMethod: 'common-days', avgPerCompleteDay: 72 })
    expect(estimatedNote(a)).toBe(false)
  })

  it('winter: the 2-day last week (May 30–31) uses the common days', () => {
    const bins = () => hoursOver(D(2024, 11, 1), D(2025, 5, 31))
    const a = allOf(analyze(data(site('Ridge Loop', bins()), site('Example Trail', bins())), config(WINTER)))
    const last = a.weekly[a.weekly.length - 1]
    expect([last.daysInWindow, last.completeDays, last.avgMethod, last.avgPerCompleteDay]).toEqual([2, 2, 'common-days', 72])
    expect(estimatedNote(a)).toBe(false)
  })

  it('winter: the last week IS estimated when one site has a full day there that the other lacks', () => {
    const ridge = site('Ridge Loop', hoursOver(D(2024, 11, 1), D(2025, 5, 31)))
    // Example Trail misses the last hour of May 31: one common complete day (May 30), Ridge Loop has two.
    const trail = site('Example Trail', hoursOver(D(2024, 11, 1), D(2025, 5, 31), (ms) => ms === D(2025, 5, 31, 23)))
    const a = allOf(analyze(data(ridge, trail), config(WINTER)))
    const last = a.weekly[a.weekly.length - 1]
    expect([last.daysInWindow, last.completeDays, last.avgMethod, last.avgPerCompleteDay]).toEqual([2, 1, 'sum-of-site-averages', 72])
    expect(a.notes.some((n) => n.includes('estimated: sites cover different periods'))).toBe(true)
  })

  it('a 14-day dataset (n = 2 per weekday): A2 keeps its medians, A2/A8 are not estimated', () => {
    const bins = () => hoursOver(D(2025, 6, 2), D(2025, 6, 15))
    const r = analyze(data(site('Ridge Loop', bins()), site('Example Trail', bins())), config(CAL))
    const a = allOf(r)
    expect(a.dayOfWeek.all.method).toBe('common-days')
    expect(a.dayOfWeek.all.rows.map((x) => [x.avg, x.median, x.n, x.estimated])).toEqual(Array.from({ length: 7 }, () => [72, 72, 2, undefined]))
    expect(a.heatmap.all.method).toBe('common-days')
    expect(a.heatmap.all.cells.some((c) => c.estimated)).toBe(false)
    expect(a.hourOfDay.all.method).toBe('common-days')
    expect(estimatedNote(a)).toBe(false)
  })
})

describe('Custom season starting Feb 29: the clamped first day keeps the first position', () => {
  it('Feb 29 – Jun 30: Feb 28, 2025 is the first day of season 2025 and takes position "02-29"', () => {
    const r = analyze(data(site('Ridge Loop', hoursOver(D(2025, 2, 28), D(2025, 3, 9)))), config(custom(2, 29, 6, 30)))
    expect(r.seasons[0]).toMatchObject({ key: 2025, start: D(2025, 2, 28), days: 123 })
    expect(r.positions[0].key).toBe('02-29')
    const s = r.scopes.find((x) => x.scope === 'Ridge Loop')!
    expect(s.daily).toHaveLength(10)
    expect(s.daily[0]).toMatchObject({ date: D(2025, 2, 28), position: '02-29', value: 36 })
    const keys = new Set(r.positions.map((p) => p.key))
    expect(s.daily.every((d) => keys.has(d.position))).toBe(true)
    // Positions are unique within the season.
    expect(new Set(s.daily.map((d) => d.position)).size).toBe(s.daily.length)
  })

  it('Feb 29 – Feb 28 (spans New Year): Feb 28, 2025 is at the start of the axis, not its far end', () => {
    const r = analyze(data(site('Ridge Loop', hoursOver(D(2025, 2, 27), D(2025, 3, 2)))), config(custom(2, 29, 2, 28)))
    const s = r.scopes.find((x) => x.scope === 'Ridge Loop')!
    const index = new Map(r.positions.map((p, i) => [p.key, i]))
    const feb27 = s.daily.find((d) => d.date === D(2025, 2, 27))!
    const feb28 = s.daily.find((d) => d.date === D(2025, 2, 28))!
    // Feb 27, 2025 is the last day of season 2024 (Feb 29, 2024 – Feb 27, 2025); Feb 28 starts season 2025.
    expect([feb27.seasonKey, feb27.position]).toEqual([2024, '02-27'])
    expect([feb28.seasonKey, feb28.position, index.get(feb28.position)]).toEqual([2025, '02-29', 0])
    expect(s.daily.filter((d) => d.seasonKey === 2025).map((d) => index.get(d.position))).toEqual([0, 1, 2])
  })

  it('a leap-year season keeps its real Feb 29, and an end clamped to Feb 28 stays on Feb 28', () => {
    const r = analyze(data(site('Ridge Loop', hoursOver(D(2024, 2, 28), D(2024, 3, 1)))), config(custom(2, 29, 6, 30)))
    const s = r.scopes.find((x) => x.scope === 'Ridge Loop')!
    expect(s.daily.map((d) => [d.date, d.position])).toEqual([
      [D(2024, 2, 29), '02-29'],
      [D(2024, 3, 1), '03-01'],
    ])
    const end = analyze(data(site('Ridge Loop', hoursOver(D(2025, 2, 27), D(2025, 2, 28)))), config(custom(11, 1, 2, 29)))
    expect(end.scopes.find((x) => x.scope === 'Ridge Loop')!.daily.map((d) => d.position)).toEqual(['02-27', '02-28'])
  })
})

describe('Custom season starting and ending in the same month', () => {
  it('Jul 15 – Jul 14: the opening and closing parts of July are separate month rows, in season order', () => {
    const r = analyze(data(site('Ridge Loop', hoursOver(D(2024, 7, 15), D(2025, 7, 14)))), config(custom(7, 15, 7, 14)))
    expect(r.monthOrder).toEqual([7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7])
    const m = r.scopes.find((x) => x.scope === 'Ridge Loop')!.monthly
    expect(m.map((x) => [x.month, x.order])).toEqual(r.monthOrder.map((month, order) => [month, order]))
    expect(m[0]).toMatchObject({ seasonKey: 2024, month: 7, order: 0, daysInWindow: 17, value: 17 * 36, partial: false })
    expect(m[12]).toMatchObject({ seasonKey: 2024, month: 7, order: 12, daysInWindow: 14, value: 14 * 36, partial: false })
    // Every day is counted once.
    expect(m.reduce((s, x) => s + x.daysInWindow, 0)).toBe(365)
    expect(m.reduce((s, x) => s + x.value, 0)).toBe(365 * 36)
  })

  it('Feb 29 – Feb 28 lists February first and last', () => {
    const r = analyze(data(site('Ridge Loop', hoursOver(D(2025, 2, 28), D(2026, 2, 27)))), config(custom(2, 29, 2, 28)))
    const m = r.scopes.find((x) => x.scope === 'Ridge Loop')!.monthly.filter((x) => x.seasonKey === 2025)
    expect(r.monthOrder[0]).toBe(2)
    expect(r.monthOrder[r.monthOrder.length - 1]).toBe(2)
    expect([m[0].month, m[0].order, m[0].daysInWindow]).toEqual([2, 0, 1])
    expect([m[m.length - 1].month, m[m.length - 1].order, m[m.length - 1].daysInWindow]).toEqual([2, 12, 27])
  })
})
