/**
 * "All sites" rules (SPEC §6.3). Expected values worked out by hand.
 * Window for most tests: custom Jun 1 – Jun 30 (30 days, 720 hours). Jun 2 2025 is a Monday.
 */
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import { ALL_SITES, type Bin, type ProcessedData, type ProjectConfig, type ScopeAnalysis, type SeasonConfig, type SiteSeries } from '../../src/lib/types'

const D = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)
const ALL24 = Array.from({ length: 24 }, (_, h) => h)
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

function hourly(y: number, m: number, d: number, f: (h: number) => number, hs: number[] = ALL24): Bin[] {
  return hs.map((h) => ({ start: D(y, m, d, h), hours: 1, value: f(h) }))
}
function daily(y: number, m: number, d: number, value: number): Bin {
  return { start: D(y, m, d), hours: 24, value }
}
function site(name: string, bins: Bin[], opts: { includeInAll?: boolean; halve?: boolean } = {}): SiteSeries {
  const sorted = [...bins].sort((a, b) => a.start - b.start)
  return {
    site: name,
    rawNames: [name],
    devices: ['AB12CD'],
    settings: { halve: opts.halve ?? false, includeInAll: opts.includeInAll ?? true, deviceOverlap: 'one' },
    bins: sorted,
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: sorted.some((b) => b.hours === 1),
    hasCoarse: sorted.some((b) => b.hours !== 1),
  }
}
function data(...sites: SiteSeries[]): ProcessedData {
  return { sites, rawNames: [], fileStats: [], issues: [] }
}
const JUNE: SeasonConfig = { preset: 'custom', startMonth: 6, startDay: 1, endMonth: 6, endDay: 30, weekStart: 'season' }
function config(season: SeasonConfig = JUNE): ProjectConfig {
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
function allOf(r: ReturnType<typeof analyze>): ScopeAnalysis {
  const a = r.scopes[0]
  expect(a.scope).toBe(ALL_SITES)
  return a
}

describe('All sites: averages over common complete days', () => {
  const r = analyze(
    data(
      site('Ridge Loop', [...hourly(2025, 6, 2, () => 1), ...hourly(2025, 6, 3, () => 1), ...hourly(2025, 6, 4, () => 1)]),
      site('Example Trail', [...hourly(2025, 6, 2, () => 2), ...hourly(2025, 6, 3, () => 2), ...hourly(2025, 6, 4, () => 2)]),
    ),
    config(),
  )
  const a = allOf(r)

  it('lists included sites in name order', () => {
    expect(a.sites).toEqual(['Example Trail', 'Ridge Loop'])
    expect(a.label).toBe('All sites')
    expect(a.isAll).toBe(true)
    expect(a.sitesWithoutHourly).toEqual([])
  })

  it('season totals: sums, active/complete sites, coverage per active site', () => {
    expect(a.seasonTotals).toEqual([
      {
        seasonKey: 2025,
        label: '2025',
        status: 'in-progress',
        total: 216,
        hoursCovered: 144,
        coverage: 0.1, // 144 / (2 sites x 720 h)
        avgPerCompleteDay: 72,
        avgMethod: 'common-days',
        daysInWindow: 30,
        daysWithData: 3,
        completeDays: 3,
        partial: true,
        sitesActive: 2,
        sitesComplete: 0,
      },
    ])
  })

  it('A1 uses common complete days; A2/A8 decide per weekday, and nothing is estimated when the sites have full data on the same days', () => {
    // A1: 3 common complete hourly days (one table-level decision) -> combined values.
    expect(a.hourOfDay.all.method).toBe('common-days')
    for (const row of a.hourOfDay.all.rows) expect(row).toEqual({ hour: row.hour, avg: 3, n: 3, total: 9, bins: 6 })
    // A2: Mon/Tue/Wed each have 1 common complete day (< 3), but neither site has a complete day on that weekday that
    // is not a common one, so the sum of site averages would equal the common-day mean: the exact figure is reported,
    // not estimated, and the median is kept (24 + 48 = 72).
    expect(a.dayOfWeek.all.method).toBe('common-days')
    expect(a.dayOfWeek.all.rows.slice(0, 3)).toEqual([0, 1, 2].map((w) => ({ weekday: w, avg: 72, median: 72, n: 1, total: 72, daysWithData: 1 })))
    // Thursday: no site has a complete Thursday -> null, and not marked estimated (nothing was estimated).
    expect(a.dayOfWeek.all.rows[3]).toEqual({ weekday: 3, avg: null, median: null, n: 0, total: 0, daysWithData: 0 })
    // A8: per weekday as well. Monday 09:00 = 1 + 2.
    expect(a.heatmap.all.method).toBe('common-days')
    expect(a.heatmap.all.cells.find((c) => c.weekday === 0 && c.hour === 9)).toEqual({ weekday: 0, hour: 9, avg: 3, n: 1 })
    expect(a.heatmap.all.cells.find((c) => c.weekday === 4 && c.hour === 9)).toEqual({ weekday: 4, hour: 9, avg: null, n: 0 })
    expect(a.hourOfDay['2025']).toEqual(a.hourOfDay.all)
  })

  it('daily, weekly, monthly rows carry site counts', () => {
    expect(a.daily).toEqual([2, 3, 4].map((d) => ({ date: D(2025, 6, d), seasonKey: 2025, position: `06-0${d}`, value: 72, hoursCovered: 48, complete: true, sitesActive: 2, sitesComplete: 2 })))
    expect(a.weekly).toEqual([
      {
        seasonKey: 2025,
        week: 1,
        weekYear: 2025,
        start: D(2025, 6, 1),
        end: D(2025, 6, 7),
        order: 0,
        value: 216,
        avgPerCompleteDay: 72,
        avgMethod: 'common-days',
        daysInWindow: 7,
        daysWithData: 3,
        completeDays: 3,
        partial: true,
        sitesActive: 2,
        sitesComplete: 0,
      },
    ])
    expect(a.monthly).toEqual([
      { seasonKey: 2025, month: 6, order: 0, value: 216, avgPerCompleteDay: 72, avgMethod: 'common-days', daysInWindow: 30, daysWithData: 3, completeDays: 3, partial: true, sitesActive: 2, sitesComplete: 0 },
    ])
  })

  it('coverage table has every included site x season', () => {
    expect(a.coverage).toEqual([
      { site: 'Example Trail', seasonKey: 2025, coverage: 0.1, completeDays: 3, daysWithData: 3 },
      { site: 'Ridge Loop', seasonKey: 2025, coverage: 0.1, completeDays: 3, daysWithData: 3 },
    ])
  })

  it('notes the sum caveat, but no estimate and no blank averages (the sites have full data on the same days)', () => {
    expect(a.notes).toContain('All sites is the sum across counters, not unique visitors.')
    expect(a.notes.some((n) => n.includes('estimated'))).toBe(false)
    expect(a.notes.some((n) => n.includes('left blank'))).toBe(false)
  })

  it('site scopes keep the direct method and omit All-sites fields', () => {
    const s = r.scopes.find((x) => x.scope === 'Ridge Loop')!
    expect(s.hourOfDay.all.method).toBe('direct')
    expect(s.seasonTotals[0].avgMethod).toBe('direct')
    expect(s.seasonTotals[0].sitesActive).toBeUndefined()
    expect('sitesActive' in s.daily[0]).toBe(false)
  })
})

describe('All sites: median over common complete days', () => {
  it('uses the combined totals of each common day', () => {
    const r = analyze(
      data(
        site('Ridge Loop', [...hourly(2025, 6, 2, () => 1), ...hourly(2025, 6, 9, () => 3), ...hourly(2025, 6, 16, () => 0.5)]),
        site('Example Trail', [...hourly(2025, 6, 2, () => 2), ...hourly(2025, 6, 9, () => 1), ...hourly(2025, 6, 16, () => 0.75)]),
      ),
      config(),
    )
    // Mondays: 24 + 48 = 72, 72 + 24 = 96, 12 + 18 = 30
    expect(allOf(r).dayOfWeek.all.rows[0]).toEqual({ weekday: 0, avg: 66, median: 72, n: 3, total: 198, daysWithData: 3 })
  })
})

describe('All sites: fallback to the sum of site averages', () => {
  const ridge = site('Ridge Loop', [...hourly(2025, 6, 2, () => 1), ...hourly(2025, 6, 9, () => 2)])
  const trail = site('Example Trail', [...hourly(2025, 6, 2, () => 1, range(0, 11)), ...hourly(2025, 6, 16, () => 3)])

  it('is used, and flagged, when there are fewer than 3 common complete days', () => {
    const a = allOf(analyze(data(ridge, trail), config()))
    // Ridge Loop Monday average (24 + 48) / 2 = 36, Example Trail Monday average 72
    expect(a.dayOfWeek.all.method).toBe('sum-of-site-averages')
    // n is the number of common complete days (0 here), not a per-site count.
    expect(a.dayOfWeek.all.rows[0]).toEqual({ weekday: 0, avg: 108, median: null, n: 0, total: 156, daysWithData: 3, estimated: true })
    // Tuesday: no site has a complete Tuesday, so there is nothing to estimate from: null, not flagged.
    expect(a.dayOfWeek.all.rows[1]).toEqual({ weekday: 1, avg: null, median: null, n: 0, total: 0, daysWithData: 0 })
    // Hourly: Ridge Loop (1 + 2) / 2 = 1.5, Example Trail 3
    expect(a.hourOfDay.all.method).toBe('sum-of-site-averages')
    for (const row of a.hourOfDay.all.rows) {
      expect(row).toEqual({ hour: row.hour, avg: 4.5, n: 0, total: 6 + (row.hour < 12 ? 1 : 0), bins: 3 + (row.hour < 12 ? 1 : 0), estimated: true })
    }
    expect(a.heatmap.all.method).toBe('sum-of-site-averages')
    expect(a.heatmap.all.cells.find((c) => c.weekday === 0 && c.hour === 20)).toEqual({ weekday: 0, hour: 20, avg: 4.5, n: 0, estimated: true })
    expect(a.heatmap.all.cells.find((c) => c.weekday === 1 && c.hour === 20)).toEqual({ weekday: 1, hour: 20, avg: null, n: 0 })
    expect(a.seasonTotals[0]).toMatchObject({ total: 156, hoursCovered: 84, coverage: 84 / 1440, completeDays: 0, avgPerCompleteDay: 108, avgMethod: 'sum-of-site-averages', sitesActive: 2, sitesComplete: 0 })
    expect(a.daily.map((d) => [d.date, d.value, d.hoursCovered, d.sitesActive, d.sitesComplete, d.complete])).toEqual([
      [D(2025, 6, 2), 36, 36, 2, 1, false],
      [D(2025, 6, 9), 48, 24, 1, 1, true],
      [D(2025, 6, 16), 72, 24, 1, 1, true],
    ])
    // Week 1: the estimate is needed (Ridge Loop has a complete day there that is not common) but Example Trail has
    // no complete day -> blank, and not marked estimated (no value was estimated).
    // Weeks 2 and 3: one active site each, so nothing is combined and nothing is estimated.
    expect(a.weekly.map((w) => [w.week, w.value, w.sitesActive, w.sitesComplete, w.completeDays, w.avgPerCompleteDay, w.avgMethod, w.partial])).toEqual([
      [1, 36, 2, 0, 0, null, 'common-days', true],
      [2, 48, 1, 0, 1, 48, 'common-days', true],
      [3, 72, 1, 0, 1, 72, 'common-days', true],
    ])
    expect(a.notes.some((n) => n.includes('estimated: sites cover different periods'))).toBe(true)
    expect(a.notes.some((n) => n.includes('left blank'))).toBe(true)
  })

  it('is null when an active site has no complete day', () => {
    const creek = site('Creek Path', hourly(2025, 6, 3, () => 1, range(0, 5)))
    const a = allOf(analyze(data(ridge, trail, creek), config()))
    expect(a.dayOfWeek.all.rows.every((x) => x.avg === null && x.median === null)).toBe(true)
    expect(a.dayOfWeek.all.rows[0].n).toBe(0)
    expect(a.hourOfDay.all.rows.every((x) => x.avg === null && x.n === 0)).toBe(true)
    expect(a.heatmap.all.cells.every((x) => x.avg === null)).toBe(true)
    // A blank average is not an estimate: no row, cell or table is marked estimated (SPEC §6.3), so no chart or table
    // shows the "estimated" caution for it; the "left blank" note explains it instead.
    expect(a.dayOfWeek.all.rows.some((x) => x.estimated)).toBe(false)
    expect(a.hourOfDay.all.rows.some((x) => x.estimated)).toBe(false)
    expect(a.heatmap.all.cells.some((x) => x.estimated)).toBe(false)
    expect([a.dayOfWeek.all.method, a.hourOfDay.all.method, a.heatmap.all.method]).toEqual(['common-days', 'common-days', 'common-days'])
    expect(a.seasonTotals[0]).toMatchObject({ avgPerCompleteDay: null, avgMethod: 'common-days', sitesActive: 3, total: 162 })
    expect(a.notes.some((n) => n.includes('estimated'))).toBe(false)
    expect(a.notes.some((n) => n.includes('left blank'))).toBe(true)
  })
})

describe('All sites: sites without hourly data', () => {
  it('are left out of the A1/A8 completeness test but count everywhere else', () => {
    const r = analyze(
      data(
        site('Ridge Loop', [...hourly(2025, 6, 2, () => 1), ...hourly(2025, 6, 3, () => 1), ...hourly(2025, 6, 4, () => 1)]),
        site('Creek Path', [daily(2025, 6, 2, 100), daily(2025, 6, 3, 100), daily(2025, 6, 4, 100)]),
      ),
      config(),
    )
    const a = allOf(r)
    expect(a.sitesWithoutHourly).toEqual(['Creek Path'])
    expect(a.hasHourly).toBe(true)
    expect(a.hourOfDay.all.method).toBe('common-days')
    for (const row of a.hourOfDay.all.rows) expect(row).toEqual({ hour: row.hour, avg: 1, n: 3, total: 3, bins: 3 })
    expect(a.heatmap.all.cells.find((c) => c.weekday === 0 && c.hour === 0)).toEqual({ weekday: 0, hour: 0, avg: 1, n: 1 })
    // A2 combines both sites (the daily-only site counts here); 1 common Monday (< 3), the only complete Monday at
    // either site, so the common-day figure is exact: 24 + 100, with its median.
    expect(a.dayOfWeek.all.method).toBe('common-days')
    expect(a.dayOfWeek.all.rows[0]).toEqual({ weekday: 0, avg: 124, median: 124, n: 1, total: 124, daysWithData: 1 })
    expect(a.seasonTotals[0]).toMatchObject({ total: 372, completeDays: 3, avgPerCompleteDay: 124, sitesActive: 2 })
    expect(a.notes.some((n) => n.includes('Creek Path records only daily') && n.includes('hour-of-day'))).toBe(true)
  })
})

describe('All sites: includeInAll', () => {
  it('leaves out sites that are not included and says so', () => {
    const r = analyze(
      data(site('Ridge Loop', hourly(2025, 6, 2, () => 1)), site('Example Trail', [...hourly(2025, 6, 2, () => 5), ...hourly(2025, 6, 20, () => 1)], { includeInAll: false })),
      config(),
    )
    const a = allOf(r)
    expect(a.sites).toEqual(['Ridge Loop'])
    expect(a.daily.map((d) => d.value)).toEqual([24])
    expect(a.seasonTotals[0].total).toBe(24)
    expect(a.lastDay).toBe(D(2025, 6, 2))
    expect(a.notes).toContain('Not included in All sites (by your choice in Sites): Example Trail.')
    expect(r.scopes.map((s) => s.scope)).toEqual([ALL_SITES, 'Example Trail', 'Ridge Loop'])
    expect(r.scopes[1].seasonTotals[0].total).toBe(144)
    expect(r.lastDataDay).toBe(D(2025, 6, 20))
  })

  it('still emits an empty All-sites scope with a note when no site is included', () => {
    const r = analyze(data(site('Example Trail', hourly(2025, 6, 2, () => 5), { includeInAll: false })), config())
    const a = allOf(r)
    expect(a.sites).toEqual([])
    expect(a.seasonKeys).toEqual([])
    expect(a.daily).toEqual([])
    expect(a.weekly).toEqual([])
    expect(a.seasonTotals).toEqual([])
    expect(a.coverage).toEqual([])
    expect(a.firstDay).toBeNull()
    expect(a.hourOfDay.all.rows).toHaveLength(24)
    expect(a.hourOfDay.all.rows.every((x) => x.avg === null && x.total === 0)).toBe(true)
    expect(a.dayOfWeek.all.rows.every((x) => x.avg === null && x.n === 0)).toBe(true)
    expect(a.notes.some((n) => n.startsWith('No sites are included in the All-sites totals'))).toBe(true)
    expect(r.seasons.map((s) => s.key)).toEqual([2025])
  })
})

describe('All sites: coverage table and like-for-like across seasons', () => {
  const r = analyze(
    data(
      site('Ridge Loop', [...hourly(2024, 6, 1, () => 1, range(0, 11)), ...hourly(2025, 6, 1, () => 2, range(0, 11)), ...hourly(2025, 6, 2, () => 1)]),
      site('Example Trail', [...hourly(2024, 6, 1, () => 3, range(6, 17)), ...hourly(2025, 6, 1, () => 1, range(6, 17))]),
      site('Creek Path', [...hourly(2024, 6, 10, () => 1), ...hourly(2025, 6, 11, () => 1)]),
      site('Upper Meadow', hourly(2025, 6, 5, () => 1)),
    ),
    config(),
  )
  const a = allOf(r)

  it('coverage table: every included site x every season, zeros where a site had no data', () => {
    expect(a.coverage).toEqual([
      { site: 'Creek Path', seasonKey: 2024, coverage: 24 / 720, completeDays: 1, daysWithData: 1 },
      { site: 'Creek Path', seasonKey: 2025, coverage: 24 / 720, completeDays: 1, daysWithData: 1 },
      { site: 'Example Trail', seasonKey: 2024, coverage: 12 / 720, completeDays: 0, daysWithData: 1 },
      { site: 'Example Trail', seasonKey: 2025, coverage: 12 / 720, completeDays: 0, daysWithData: 1 },
      { site: 'Ridge Loop', seasonKey: 2024, coverage: 12 / 720, completeDays: 0, daysWithData: 1 },
      { site: 'Ridge Loop', seasonKey: 2025, coverage: 36 / 720, completeDays: 1, daysWithData: 2 },
      { site: 'Upper Meadow', seasonKey: 2024, coverage: 0, completeDays: 0, daysWithData: 0 },
      { site: 'Upper Meadow', seasonKey: 2025, coverage: 24 / 720, completeDays: 1, daysWithData: 1 },
    ])
  })

  it('season coverage divides by active sites only', () => {
    expect(a.seasonTotals.map((t) => [t.seasonKey, t.total, t.hoursCovered, t.sitesActive, t.status])).toEqual([
      [2024, 72, 48, 3, 'partial'],
      [2025, 108, 96, 4, 'in-progress'],
    ])
    expect(a.seasonTotals[0].coverage).toBeCloseTo(48 / 2160, 12)
    expect(a.seasonTotals[1].coverage).toBeCloseTo(96 / 2880, 12)
  })

  it('like-for-like sums per-site totals, counts overlapping calendar slots once, lists sites without overlap', () => {
    const c = a.seasonChange[0]
    expect(c).toMatchObject({
      prevSeasonKey: 2024,
      seasonKey: 2025,
      prevTotal: 72,
      total: 108,
      change: 36,
      changePct: 0.5,
      lflPrevTotal: 48, // 12 x 1 + 12 x 3
      lflTotal: 36, // 12 x 2 + 12 x 1
      lflChange: -12,
      lflChangePct: -0.25,
      lflDays: 1,
      lflFullDayEquivalents: 0.75, // hours 0-17 of Jun 1
      lflSufficient: false,
      lflSitesWithoutOverlap: ['Creek Path', 'Upper Meadow'],
    })
    const ridge = r.scopes.find((s) => s.scope === 'Ridge Loop')!.seasonChange[0]
    expect(ridge).toMatchObject({ lflDays: 1, lflFullDayEquivalents: 0.5, lflPrevTotal: 12, lflTotal: 24 })
    expect(ridge.lflSitesWithoutOverlap).toBeUndefined()
  })
})

describe('All sites: active sites are counted per period', () => {
  const r = analyze(
    data(
      site('Ridge Loop', range(1, 30).flatMap((d) => hourly(2024, 6, d, () => 1))),
      site('Example Trail', range(1, 30).flatMap((d) => hourly(2025, 6, d, () => 2))),
    ),
    config(),
  )
  const a = allOf(r)

  it('a season with one fully covered active site is complete', () => {
    expect(a.seasonTotals.map((t) => [t.seasonKey, t.total, t.coverage, t.sitesActive, t.sitesComplete, t.partial, t.status, t.avgPerCompleteDay, t.avgMethod])).toEqual([
      [2024, 720, 1, 1, 1, false, 'complete', 24, 'common-days'],
      [2025, 1440, 1, 1, 1, false, 'complete', 48, 'common-days'],
    ])
    expect(a.weekly.filter((w) => w.seasonKey === 2024).map((w) => [w.week, w.daysInWindow, w.partial, w.sitesActive, w.sitesComplete])).toEqual([
      [1, 7, false, 1, 1],
      [2, 7, false, 1, 1],
      [3, 7, false, 1, 1],
      [4, 7, false, 1, 1],
      [5, 2, false, 1, 1],
    ])
  })

  it('raw change is comparable; like-for-like has no overlap and lists both sites', () => {
    expect(a.seasonChange[0]).toMatchObject({
      change: 720,
      changePct: 1,
      rawComparable: true,
      lflDays: 0,
      lflFullDayEquivalents: 0,
      lflChangePct: null,
      lflSufficient: false,
      lflSitesWithoutOverlap: ['Example Trail', 'Ridge Loop'],
    })
  })

  it('"all seasons" averages need days complete for every site active in any season', () => {
    // No day is complete for both sites -> estimated from each site's own average (24 + 48)
    expect(a.dayOfWeek.all.method).toBe('sum-of-site-averages')
    expect(a.dayOfWeek.all.rows[0].avg).toBe(72)
    expect(a.hourOfDay.all.rows[0].avg).toBe(3)
    // Per season, one active site: common days
    expect(a.dayOfWeek['2024'].method).toBe('common-days')
    expect(a.dayOfWeek['2024'].rows[0].avg).toBe(24)
    expect(a.hourOfDay['2025'].rows[0]).toMatchObject({ avg: 2, n: 30 })
  })
})
