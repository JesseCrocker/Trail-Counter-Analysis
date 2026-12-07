/**
 * Per-site analyses (SPEC §5 coverage terms, §6.1, §6.2 A1–A6, A8, A9). Every expected value below is worked out by
 * hand from the bins in the test.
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
function site(name: string, bins: Bin[], opts: { halve?: boolean; includeInAll?: boolean; excluded?: Bin[] } = {}): SiteSeries {
  const sorted = [...bins].sort((a, b) => a.start - b.start)
  return {
    site: name,
    rawNames: [name],
    devices: ['AB12CD'],
    settings: { halve: opts.halve ?? false, includeInAll: opts.includeInAll ?? true, deviceOverlap: 'one' },
    bins: sorted,
    excluded: opts.excluded ?? [],
    deviceOverlapHours: 0,
    hasHourly: sorted.some((b) => b.hours === 1),
    hasCoarse: sorted.some((b) => b.hours !== 1),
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
const SUMMER: SeasonConfig = { preset: 'summer', startMonth: 5, startDay: 1, endMonth: 10, endDay: 31, weekStart: 'season' }

function scopeOf(r: ReturnType<typeof analyze>, name: string): ScopeAnalysis {
  const s = r.scopes.find((x) => x.scope === name)
  if (!s) throw new Error(`no scope ${name}`)
  return s
}

/*
 * Calendar 2025, one site:
 *   Mon Jun 2  hourly, value = hour (0..23)    total 276, complete
 *   Tue Jun 3  hourly, 2 per hour              total  48, complete
 *   Wed Jun 4  hourly, hours 0-11 at 10        total 120, 12 h (partial)
 *   Thu Jun 5  one daily bin                   total 100, complete (not hourly)
 *   Mon Jun 9  hourly, 1 per hour              total  24, complete
 */
function basicSite(): SiteSeries {
  return site('Example Trail', [
    ...hourly(2025, 6, 2, (h) => h),
    ...hourly(2025, 6, 3, () => 2),
    ...hourly(2025, 6, 4, () => 10, range(0, 11)),
    daily(2025, 6, 5, 100),
    ...hourly(2025, 6, 9, () => 1),
  ])
}

describe('analyze: one site, calendar year', () => {
  const r = analyze(data(basicSite()), config(CAL))
  const s = scopeOf(r, 'Example Trail')

  it('returns season metadata', () => {
    expect(r.periodNoun).toBe('Year')
    expect(r.seasons.map((x) => [x.key, x.label, x.days])).toEqual([[2025, '2025', 365]])
    expect(r.positions).toHaveLength(366)
    expect(r.monthOrder).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(r.lastDataDay).toBe(D(2025, 6, 9))
    expect(r.outsideSeason).toEqual([{ site: 'Example Trail', value: 0, bins: 0 }])
    expect(r.scopes.map((x) => x.scope)).toEqual([ALL_SITES, 'Example Trail'])
    expect(s.isAll).toBe(false)
    expect(s.sites).toEqual(['Example Trail'])
    expect(s.seasonKeys).toEqual([2025])
    expect(s.hasHourly).toBe(true)
    expect(s.firstDay).toBe(D(2025, 6, 2))
    expect(s.lastDay).toBe(D(2025, 6, 9))
  })

  it('A1 averages hourly bins over complete hourly days only, with totals over all hourly bins', () => {
    const t = s.hourOfDay.all
    expect(t.method).toBe('direct')
    expect(t.rows).toHaveLength(24)
    for (const row of t.rows) {
      const h = row.hour
      // complete hourly days: Jun 2 (h), Jun 3 (2), Jun 9 (1); the daily bin day and the partial day are left out
      expect(row.avg).toBeCloseTo((h + 2 + 1) / 3, 10)
      expect(row.n).toBe(3)
      expect(row.total).toBe(h + 2 + 1 + (h < 12 ? 10 : 0))
      expect(row.bins).toBe(3 + (h < 12 ? 1 : 0))
    }
    expect(s.hourOfDay['2025']).toEqual(t)
  })

  it('A1 sums to the A2 mean over the same complete days', () => {
    const sumA1 = s.hourOfDay.all.rows.reduce((a, r) => a + (r.avg ?? 0), 0)
    // mean daily total over Jun 2, 3, 9 = (276 + 48 + 24) / 3 = 116
    expect(sumA1).toBeCloseTo(116, 9)
  })

  it('A2 gives mean, median and n over complete days and totals over all bins', () => {
    const rows = s.dayOfWeek.all.rows
    expect(s.dayOfWeek.all.method).toBe('direct')
    expect(rows.map((r) => r.weekday)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(rows[0]).toEqual({ weekday: 0, avg: 150, median: 150, n: 2, total: 300, daysWithData: 2 })
    expect(rows[1]).toEqual({ weekday: 1, avg: 48, median: 48, n: 1, total: 48, daysWithData: 1 })
    expect(rows[2]).toEqual({ weekday: 2, avg: null, median: null, n: 0, total: 120, daysWithData: 1 })
    expect(rows[3]).toEqual({ weekday: 3, avg: 100, median: 100, n: 1, total: 100, daysWithData: 1 })
    for (const w of [4, 5, 6]) expect(rows[w]).toEqual({ weekday: w, avg: null, median: null, n: 0, total: 0, daysWithData: 0 })
  })

  it('A8 averages per weekday and hour over complete hourly days', () => {
    const cells = s.heatmap.all.cells
    expect(cells).toHaveLength(168)
    const cell = (w: number, h: number) => cells.find((c) => c.weekday === w && c.hour === h)!
    expect(cell(0, 5)).toEqual({ weekday: 0, hour: 5, avg: 3, n: 2 }) // (5 + 1) / 2
    expect(cell(0, 23)).toEqual({ weekday: 0, hour: 23, avg: 12, n: 2 }) // (23 + 1) / 2
    expect(cell(1, 7)).toEqual({ weekday: 1, hour: 7, avg: 2, n: 1 })
    expect(cell(2, 3)).toEqual({ weekday: 2, hour: 3, avg: null, n: 0 }) // partial day only
    expect(cell(3, 3)).toEqual({ weekday: 3, hour: 3, avg: null, n: 0 }) // daily bin only
  })

  it('A3 daily rows exist only for days with data (gaps stay gaps)', () => {
    expect(s.daily).toEqual([
      { date: D(2025, 6, 2), seasonKey: 2025, position: '06-02', value: 276, hoursCovered: 24, complete: true },
      { date: D(2025, 6, 3), seasonKey: 2025, position: '06-03', value: 48, hoursCovered: 24, complete: true },
      { date: D(2025, 6, 4), seasonKey: 2025, position: '06-04', value: 120, hoursCovered: 12, complete: false },
      { date: D(2025, 6, 5), seasonKey: 2025, position: '06-05', value: 100, hoursCovered: 24, complete: true },
      { date: D(2025, 6, 9), seasonKey: 2025, position: '06-09', value: 24, hoursCovered: 24, complete: true },
    ])
  })

  it('A4 season weeks count from Jan 1 and flag partial weeks', () => {
    // Jun 2 is day 152 of the window (0-based) -> week 22 = May 28 - Jun 3
    expect(s.weekly).toEqual([
      {
        seasonKey: 2025,
        week: 22,
        weekYear: 2025,
        start: D(2025, 5, 28),
        end: D(2025, 6, 3),
        order: 21,
        value: 324,
        avgPerCompleteDay: 162,
        avgMethod: 'direct',
        daysInWindow: 7,
        daysWithData: 2,
        completeDays: 2,
        partial: true,
      },
      {
        seasonKey: 2025,
        week: 23,
        weekYear: 2025,
        start: D(2025, 6, 4),
        end: D(2025, 6, 10),
        order: 22,
        value: 244,
        avgPerCompleteDay: 62, // (100 + 24) / 2
        avgMethod: 'direct',
        daysInWindow: 7,
        daysWithData: 3,
        completeDays: 2,
        partial: true,
      },
    ])
  })

  it('A5 months carry coverage fields and avg per complete day', () => {
    expect(s.monthly).toEqual([
      {
        seasonKey: 2025,
        month: 6,
        order: 5,
        value: 568,
        avgPerCompleteDay: 112, // (276 + 48 + 100 + 24) / 4
        avgMethod: 'direct',
        daysInWindow: 30,
        daysWithData: 5,
        completeDays: 4,
        partial: true,
      },
    ])
  })

  it('A6 season totals: coverage from covered hours, status in progress while the window is open', () => {
    expect(s.seasonTotals).toEqual([
      {
        seasonKey: 2025,
        label: '2025',
        status: 'in-progress',
        total: 568,
        hoursCovered: 108,
        coverage: 108 / (24 * 365),
        avgPerCompleteDay: 112,
        avgMethod: 'direct',
        daysInWindow: 365,
        daysWithData: 5,
        completeDays: 4,
        partial: true,
      },
    ])
    expect(s.seasonChange).toEqual([])
    expect(s.coverage).toEqual([{ site: 'Example Trail', seasonKey: 2025, coverage: 108 / (24 * 365), completeDays: 4, daysWithData: 5 }])
  })

  it('notes that daily totals are left out of hour-of-day charts', () => {
    expect(s.notes.some((n) => /left out of the hour-of-day/.test(n))).toBe(true)
  })

  it('All sites with a single included site gives the same numbers via common days', () => {
    const a = scopeOf(r, ALL_SITES)
    expect(a.isAll).toBe(true)
    expect(a.sites).toEqual(['Example Trail'])
    expect(a.dayOfWeek.all.method).toBe('common-days')
    expect(a.dayOfWeek.all.rows.map((x) => x.avg)).toEqual(s.dayOfWeek.all.rows.map((x) => x.avg))
    expect(a.dayOfWeek.all.rows[0].median).toBe(150)
    expect(a.hourOfDay.all.method).toBe('common-days')
    expect(a.hourOfDay.all.rows.map((x) => x.avg)).toEqual(s.hourOfDay.all.rows.map((x) => x.avg))
    expect(a.seasonTotals[0]).toMatchObject({ total: 568, coverage: 108 / (24 * 365), avgPerCompleteDay: 112, avgMethod: 'common-days', sitesActive: 1, sitesComplete: 0, partial: true, completeDays: 4 })
    expect(a.daily[2]).toEqual({ date: D(2025, 6, 4), seasonKey: 2025, position: '06-04', value: 120, hoursCovered: 12, complete: false, sitesActive: 1, sitesComplete: 0 })
    expect(a.notes).toContain('All sites is the sum across counters, not unique visitors.')
  })

  it('timeline (A9) lists every day with data', () => {
    expect(r.timelines).toHaveLength(1)
    expect(r.timelines[0].days.map((d) => [d.date, d.value, d.hoursCovered, d.excludedValue, d.excludedHours])).toEqual([
      [D(2025, 6, 2), 276, 24, 0, 0],
      [D(2025, 6, 3), 48, 24, 0, 0],
      [D(2025, 6, 4), 120, 12, 0, 0],
      [D(2025, 6, 5), 100, 24, 0, 0],
      [D(2025, 6, 9), 24, 24, 0, 0],
    ])
  })
})

describe('analyze: ISO weeks', () => {
  it('groups by ISO week number, Monday start', () => {
    const r = analyze(data(basicSite()), config({ ...CAL, weekStart: 'iso' }))
    const w = scopeOf(r, 'Example Trail').weekly
    // Week 23 = Mon Jun 2 - Sun Jun 8; first Monday of the window is Dec 30 2024, 154 days earlier -> order 22
    expect(w.map((x) => [x.week, x.weekYear, x.order, x.start, x.end, x.value, x.daysInWindow, x.daysWithData, x.completeDays, x.partial])).toEqual([
      [23, 2025, 22, D(2025, 6, 2), D(2025, 6, 8), 544, 7, 4, 3, true],
      [24, 2025, 23, D(2025, 6, 9), D(2025, 6, 15), 24, 7, 1, 1, true],
    ])
    expect(w[0].avgPerCompleteDay).toBeCloseTo((276 + 48 + 100) / 3, 10)
    expect(w[1].avgPerCompleteDay).toBe(24)
  })
})

describe('analyze: winter season across a leap year', () => {
  const s0 = site('Ridge Loop', [
    ...hourly(2024, 2, 28, () => 1), // Wed, 24
    ...hourly(2024, 2, 29, () => 2), // Thu, 48
    ...hourly(2024, 3, 1, () => 3), // Fri, 72
    daily(2024, 6, 1, 7), // outside
    ...hourly(2024, 10, 31, () => 5, [10, 11]), // outside, 10
    daily(2025, 2, 28, 10), // Fri
    daily(2025, 3, 1, 20), // Sat
    daily(2025, 7, 4, 3), // outside, after the last in-season day
  ])
  const r = analyze(data(s0), config(WINTER))
  const s = scopeOf(r, 'Ridge Loop')

  it('labels seasons by start year and counts Feb 29', () => {
    expect(r.periodNoun).toBe('Season')
    expect(r.seasons.map((x) => [x.key, x.label, x.days, x.start, x.endExclusive, x.colorSlot])).toEqual([
      [2023, '2023–24', 213, D(2023, 11, 1), D(2024, 6, 1), 7],
      [2024, '2024–25', 212, D(2024, 11, 1), D(2025, 6, 1), 0],
    ])
    expect(r.positions).toHaveLength(213)
    expect(r.monthOrder).toEqual([11, 12, 1, 2, 3, 4, 5])
  })

  it('aligns daily rows by (month, day) position, including Feb 29', () => {
    expect(s.daily.map((d) => [d.position, d.seasonKey, d.value])).toEqual([
      ['02-28', 2023, 24],
      ['02-29', 2023, 48],
      ['03-01', 2023, 72],
      ['02-28', 2024, 10],
      ['03-01', 2024, 20],
    ])
    const idx = (k: string) => r.positions.findIndex((p) => p.key === k)
    expect(idx('02-29')).toBe(idx('02-28') + 1)
    expect(idx('03-01')).toBe(idx('02-29') + 1)
  })

  it('leaves out bins outside every window and reports them', () => {
    expect(r.outsideSeason).toEqual([{ site: 'Ridge Loop', value: 20, bins: 4 }])
    expect(r.lastDataDay).toBe(D(2025, 3, 1))
    expect(s.lastDay).toBe(D(2025, 3, 1))
    expect(s.firstDay).toBe(D(2024, 2, 28))
    expect(s.notes).toContain('20 users from 4 records fall outside the season and are not analysed.')
    // Timeline is not season-filtered
    expect(r.timelines[0].days.map((d) => d.date)).toEqual([
      D(2024, 2, 28),
      D(2024, 2, 29),
      D(2024, 3, 1),
      D(2024, 6, 1),
      D(2024, 10, 31),
      D(2025, 2, 28),
      D(2025, 3, 1),
      D(2025, 7, 4),
    ])
    expect(r.timelines[0].days[4]).toEqual({ date: D(2024, 10, 31), value: 10, hoursCovered: 2, excludedValue: 0, excludedHours: 0 })
  })

  it('months use the days of that month inside the window (29 in a leap February)', () => {
    expect(s.monthly.map((m) => [m.seasonKey, m.month, m.order, m.daysInWindow, m.daysWithData, m.completeDays, m.value, m.avgPerCompleteDay])).toEqual([
      [2023, 2, 3, 29, 2, 2, 72, 36],
      [2023, 3, 4, 31, 1, 1, 72, 72],
      [2024, 2, 3, 28, 1, 1, 10, 10],
      [2024, 3, 4, 31, 1, 1, 20, 20],
    ])
  })

  it('A6: an earlier season ended before the latest data is partial, the latest open season is in progress', () => {
    expect(s.seasonTotals.map((t) => [t.seasonKey, t.label, t.status, t.total, t.hoursCovered, t.daysInWindow, t.completeDays, t.avgPerCompleteDay])).toEqual([
      [2023, '2023–24', 'partial', 144, 72, 213, 3, 48],
      [2024, '2024–25', 'in-progress', 30, 48, 212, 2, 15],
    ])
    expect(s.seasonTotals[0].coverage).toBeCloseTo(72 / (213 * 24), 12)
  })

  it('A1/A2 per season and for all seasons combined', () => {
    expect(Object.keys(s.dayOfWeek).sort()).toEqual(['2023', '2024', 'all'])
    const all = s.dayOfWeek.all.rows
    expect(all[2]).toMatchObject({ avg: 24, n: 1 }) // Wed Feb 28 2024
    expect(all[3]).toMatchObject({ avg: 48, n: 1 }) // Thu Feb 29 2024
    expect(all[4]).toEqual({ weekday: 4, avg: 41, median: 41, n: 2, total: 82, daysWithData: 2 }) // Fri: 72 and 10
    expect(all[5]).toMatchObject({ avg: 20, n: 1 }) // Sat Mar 1 2025
    const s2024 = s.dayOfWeek['2024'].rows
    expect(s2024[4]).toMatchObject({ avg: 10, n: 1 })
    expect(s2024[2]).toMatchObject({ avg: null, n: 0, total: 0 })
    for (const row of s.hourOfDay.all.rows) expect(row).toMatchObject({ avg: 2, n: 3, total: 6, bins: 3 })
    for (const row of s.hourOfDay['2024'].rows) expect(row).toEqual({ hour: row.hour, avg: null, n: 0, total: 0, bins: 0 })
  })
})

describe('analyze: season weeks with a short last week and ISO weeks clipped at the window', () => {
  const bins = [
    ...hourly(2024, 11, 1, () => 1),
    ...hourly(2024, 11, 2, () => 1),
    ...hourly(2024, 11, 3, () => 1),
    ...hourly(2025, 5, 30, () => 2),
    ...hourly(2025, 5, 31, () => 2),
  ]

  it('season weeks', () => {
    const r = analyze(data(site('Ridge Loop', bins)), config(WINTER))
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.weekly.map((w) => [w.week, w.order, w.start, w.end, w.daysInWindow, w.daysWithData, w.completeDays, w.partial, w.value, w.avgPerCompleteDay])).toEqual([
      [1, 0, D(2024, 11, 1), D(2024, 11, 7), 7, 3, 3, true, 72, 24],
      [31, 30, D(2025, 5, 30), D(2025, 5, 31), 2, 2, 2, false, 96, 48],
    ])
    expect(s.monthly.map((m) => [m.month, m.order, m.daysInWindow, m.value, m.partial])).toEqual([
      [11, 0, 30, 72, true],
      [5, 6, 31, 96, true],
    ])
    // Data reaches the last window day, so the season is finished: partial (coverage 120 / 5088 h)
    expect(s.seasonTotals[0].status).toBe('partial')
  })

  it('ISO weeks', () => {
    const r = analyze(data(site('Ridge Loop', bins)), config({ ...WINTER, weekStart: 'iso' }))
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.weekly.map((w) => [w.week, w.weekYear, w.order, w.start, w.end, w.daysInWindow, w.completeDays, w.partial, w.value])).toEqual([
      [44, 2024, 0, D(2024, 11, 1), D(2024, 11, 3), 3, 3, false, 72],
      [22, 2025, 30, D(2025, 5, 26), D(2025, 5, 31), 6, 2, true, 96],
    ])
  })
})

describe('analyze: daily and multi-hour bins', () => {
  const s0 = site('Creek Path', [
    daily(2025, 6, 2, 50), // Mon
    { start: D(2025, 6, 3, 0), hours: 6, value: 5 },
    { start: D(2025, 6, 3, 6), hours: 6, value: 10 },
    { start: D(2025, 6, 3, 12), hours: 6, value: 20 },
    { start: D(2025, 6, 3, 18), hours: 6, value: 5 }, // Tue: 40, complete
    { start: D(2025, 6, 4, 0), hours: 6, value: 3 },
    { start: D(2025, 6, 4, 6), hours: 6, value: 4 }, // Wed: 7, 12 h
  ])
  const r = analyze(data(s0), config(CAL))
  const s = scopeOf(r, 'Creek Path')

  it('counts 24 covered hours of multi-hour bins as a complete day', () => {
    expect(s.daily.map((d) => [d.value, d.hoursCovered, d.complete])).toEqual([
      [50, 24, true],
      [40, 24, true],
      [7, 12, false],
    ])
    expect(s.seasonTotals[0]).toMatchObject({ total: 97, hoursCovered: 60, completeDays: 2, daysWithData: 3, avgPerCompleteDay: 45 })
  })

  it('A2 uses daily totals; A1 and A8 are empty without hourly bins', () => {
    expect(s.hasHourly).toBe(false)
    expect(s.dayOfWeek.all.rows[0]).toMatchObject({ avg: 50, n: 1 })
    expect(s.dayOfWeek.all.rows[1]).toMatchObject({ avg: 40, n: 1 })
    expect(s.dayOfWeek.all.rows[2]).toMatchObject({ avg: null, n: 0, total: 7, daysWithData: 1 })
    for (const row of s.hourOfDay.all.rows) expect(row).toEqual({ hour: row.hour, avg: null, n: 0, total: 0, bins: 0 })
    expect(s.heatmap.all.cells.every((c) => c.avg === null && c.n === 0)).toBe(true)
    expect(s.notes.some((n) => n.startsWith('Hour-of-day needs hourly data'))).toBe(true)
  })

  it('All sites lists the site as having no hourly data', () => {
    const a = scopeOf(r, ALL_SITES)
    expect(a.sitesWithoutHourly).toEqual(['Creek Path'])
    expect(a.hasHourly).toBe(false)
    expect(a.notes.some((n) => n.includes('Creek Path records only daily'))).toBe(true)
    expect(a.hourOfDay.all.rows.every((x) => x.avg === null)).toBe(true)
    // only 2 complete days, but a single active site has nothing to combine: not an estimate
    expect(a.dayOfWeek.all.method).toBe('common-days')
    expect(a.dayOfWeek.all.rows[0]).toEqual({ weekday: 0, avg: 50, median: 50, n: 1, total: 50, daysWithData: 1 })
    expect(a.seasonTotals[0]).toMatchObject({ avgPerCompleteDay: 45, avgMethod: 'common-days', completeDays: 2 })
    expect(a.notes.some((n) => n.includes('estimated'))).toBe(false)
    expect(a.dayOfWeek.all.rows[2]).toEqual({ weekday: 2, avg: null, median: null, n: 0, total: 7, daysWithData: 1 })
  })
})

describe('analyze: halved sites keep fractional values', () => {
  it('sums and averages halves exactly', () => {
    const s0 = site('Ridge Loop', [...hourly(2025, 6, 2, () => 0.5), ...hourly(2025, 6, 3, () => 1.5), ...hourly(2025, 6, 4, () => 0.5, [7])], { halve: true })
    const r = analyze(data(s0), config(CAL))
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.daily.map((d) => d.value)).toEqual([12, 36, 0.5])
    expect(s.seasonTotals[0].total).toBe(48.5)
    expect(s.seasonTotals[0].avgPerCompleteDay).toBe(24)
    for (const row of s.hourOfDay.all.rows) {
      expect(row.avg).toBe(1)
      expect(row.total).toBe(row.hour === 7 ? 2.5 : 2)
    }
    expect(s.notes).toContain('Counts for this site are divided by 2.')
  })
})

describe('analyze: exclusions', () => {
  it('timeline carries excluded users and hours; analyses only see kept bins', () => {
    const s0 = site('Ridge Loop', hourly(2025, 6, 2, () => 1, range(0, 11)), {
      excluded: [...hourly(2025, 6, 2, () => 3, range(12, 23)), ...hourly(2025, 6, 3, () => 2)],
    })
    const r = analyze(data(s0), config(CAL))
    const s = scopeOf(r, 'Ridge Loop')
    expect(r.timelines[0].days).toEqual([
      { date: D(2025, 6, 2), value: 12, hoursCovered: 12, excludedValue: 36, excludedHours: 12 },
      { date: D(2025, 6, 3), value: 0, hoursCovered: 0, excludedValue: 48, excludedHours: 24 },
    ])
    expect(s.daily).toEqual([{ date: D(2025, 6, 2), seasonKey: 2025, position: '06-02', value: 12, hoursCovered: 12, complete: false }])
    expect(s.seasonTotals[0].total).toBe(12)
    expect(s.notes).toContain('36 hours removed by exclusions are treated as missing, not zero.')
  })

  it('a site whose data is all excluded still gets a tab with an explanation', () => {
    const s0 = site('Ridge Loop', [], { excluded: hourly(2025, 6, 3, () => 2) })
    const s1 = site('Example Trail', hourly(2025, 6, 3, () => 1))
    const r = analyze(data(s0, s1), config(CAL))
    expect(r.scopes.map((x) => x.scope)).toEqual([ALL_SITES, 'Example Trail', 'Ridge Loop'])
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.seasonKeys).toEqual([])
    expect(s.daily).toEqual([])
    expect(s.notes).toContain('All data for this site is excluded or outside the year.')
    expect(scopeOf(r, ALL_SITES).sites).toEqual(['Example Trail'])
    expect(r.timelines.map((t) => t.site)).toEqual(['Example Trail', 'Ridge Loop'])
  })
})

describe('analyze: edge cases', () => {
  it('empty data', () => {
    const r = analyze(data(), config(WINTER))
    expect(r.scopes).toEqual([])
    expect(r.seasons).toEqual([])
    expect(r.lastDataDay).toBeNull()
    expect(r.outsideSeason).toEqual([])
    expect(r.timelines).toEqual([])
    expect(r.positions).toHaveLength(213)
    expect(r.monthOrder).toEqual([11, 12, 1, 2, 3, 4, 5])
    expect(r.periodNoun).toBe('Season')
    expect(r.season).toEqual(WINTER)
  })

  it('a site with data only outside the season', () => {
    const r = analyze(data(site('Ridge Loop', hourly(2025, 1, 10, () => 2))), config(SUMMER))
    expect(r.seasons).toEqual([])
    expect(r.lastDataDay).toBeNull()
    expect(r.outsideSeason).toEqual([{ site: 'Ridge Loop', value: 48, bins: 24 }])
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.seasonKeys).toEqual([])
    expect(s.firstDay).toBeNull()
    expect(s.notes).toContain('All data for this site is excluded or outside the season.')
    expect(s.hourOfDay.all.rows).toHaveLength(24)
    expect(s.dayOfWeek.all.rows.every((x) => x.avg === null && x.total === 0)).toBe(true)
    const a = scopeOf(r, ALL_SITES)
    expect(a.sites).toEqual(['Ridge Loop'])
    expect(a.seasonKeys).toEqual([])
    expect(a.notes.some((n) => n.includes('None of the included sites has data inside the season'))).toBe(true)
  })

  it('orders site scopes by name (case-insensitive, numeric) after All sites', () => {
    const r = analyze(
      data(
        site('ridge Loop', hourly(2025, 6, 1, () => 1, [0])),
        site('Site 10', hourly(2025, 6, 1, () => 1, [0])),
        site('Example Trail', hourly(2025, 6, 1, () => 1, [0])),
        site('Site 2', hourly(2025, 6, 1, () => 1, [0])),
      ),
      config(CAL),
    )
    expect(r.scopes.map((x) => x.scope)).toEqual([ALL_SITES, 'Example Trail', 'ridge Loop', 'Site 2', 'Site 10'])
    expect(r.outsideSeason.map((x) => x.site)).toEqual(['Example Trail', 'ridge Loop', 'Site 2', 'Site 10'])
  })

  it('a daily bin that does not start at midnight counts toward its start date', () => {
    const r = analyze(data(site('Ridge Loop', [{ start: D(2025, 6, 2, 6), hours: 24, value: 30 }])), config(CAL))
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.daily).toEqual([{ date: D(2025, 6, 2), seasonKey: 2025, position: '06-02', value: 30, hoursCovered: 24, complete: true }])
  })

  it('a bin is assigned to a season by its start date', () => {
    // 2025-05-31 18:00 + 12 h reaches into June, but belongs to winter 2024-25
    const r = analyze(data(site('Ridge Loop', [{ start: D(2025, 5, 31, 12), hours: 12, value: 9 }])), config(WINTER))
    expect(r.outsideSeason[0]).toEqual({ site: 'Ridge Loop', value: 0, bins: 0 })
    expect(scopeOf(r, 'Ridge Loop').daily[0]).toMatchObject({ seasonKey: 2024, value: 9, hoursCovered: 12 })
  })

  it('does not depend on the input order of sites or bins', () => {
    const a = analyze(data(basicSite(), site('Ridge Loop', hourly(2025, 6, 3, () => 1))), config(CAL))
    const rev = basicSite()
    rev.bins = [...rev.bins].reverse()
    const b = analyze(data(site('Ridge Loop', hourly(2025, 6, 3, () => 1)), rev), config(CAL))
    expect(b).toEqual(a)
  })
})

describe('analyze: ISO weeks across New Year in calendar years', () => {
  it('week 53 and week 1 are split at the season boundary and keep their ISO week-year', () => {
    const s0 = site('Ridge Loop', [
      ...hourly(2020, 12, 31, () => 1), // Thu, ISO 2020-W53
      ...hourly(2021, 1, 2, () => 2), // Sat, ISO 2020-W53, but season 2021
      ...hourly(2025, 12, 29, () => 3), // Mon, ISO 2026-W01, season 2025
    ])
    const r = analyze(data(s0), config({ ...CAL, weekStart: 'iso' }))
    const w = scopeOf(r, 'Ridge Loop').weekly
    expect(w.map((x) => [x.seasonKey, x.week, x.weekYear, x.start, x.end, x.daysInWindow, x.value, x.partial])).toEqual([
      [2020, 53, 2020, D(2020, 12, 28), D(2020, 12, 31), 4, 24, true],
      [2021, 53, 2020, D(2021, 1, 1), D(2021, 1, 3), 3, 48, true],
      [2025, 1, 2026, D(2025, 12, 29), D(2025, 12, 31), 3, 72, true],
    ])
    expect(w[1].order).toBe(0)
    // Dec 28 2020 is 364 days = 52 weeks after Dec 30 2019 (the Monday of ISO 2020-W01)
    expect(w[0].order).toBe(52)
  })
})

describe('analyze: a season that ends on Feb 29', () => {
  it('clamps the end to Feb 28 in non-leap years and keeps Feb 29 in leap years', () => {
    const s0 = site('Ridge Loop', [daily(2024, 2, 29, 5), daily(2025, 2, 28, 6), daily(2025, 3, 1, 7)])
    const r = analyze(data(s0), config({ preset: 'custom', startMonth: 11, startDay: 1, endMonth: 2, endDay: 29, weekStart: 'season' }))
    expect(r.seasons.map((x) => [x.key, x.label, x.days])).toEqual([
      [2023, '2023–24', 121],
      [2024, '2024–25', 120],
    ])
    expect(r.positions[r.positions.length - 1].key).toBe('02-29')
    expect(r.outsideSeason).toEqual([{ site: 'Ridge Loop', value: 7, bins: 1 }])
    const s = scopeOf(r, 'Ridge Loop')
    expect(s.daily.map((d) => [d.seasonKey, d.position, d.value])).toEqual([
      [2023, '02-29', 5],
      [2024, '02-28', 6],
    ])
    expect(s.monthly.map((m) => [m.seasonKey, m.month, m.order, m.daysInWindow])).toEqual([
      [2023, 2, 3, 29],
      [2024, 2, 3, 28],
    ])
    // Season 2024-25 ends Feb 28 2025, the last data day: finished, and below 90% coverage
    expect(s.seasonTotals.map((t) => t.status)).toEqual(['partial', 'partial'])
  })
})
