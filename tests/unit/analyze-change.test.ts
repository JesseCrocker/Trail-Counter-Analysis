/**
 * Season totals status (A6) and season-to-season change (A7), SPEC §6.1 and §6.2. Expected values worked out by hand.
 */
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import type { Bin, ProcessedData, ProjectConfig, ScopeAnalysis, SeasonConfig, SiteSeries } from '../../src/lib/types'

const D = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)
const ALL24 = Array.from({ length: 24 }, (_, h) => h)
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

function hourly(y: number, m: number, d: number, f: (h: number) => number, hs: number[] = ALL24): Bin[] {
  return hs.map((h) => ({ start: D(y, m, d, h), hours: 1, value: f(h) }))
}
function daily(y: number, m: number, d: number, value: number): Bin {
  return { start: D(y, m, d), hours: 24, value }
}
/** Full hourly days for June days a..b of year y at a constant value. */
function fullDays(y: number, m: number, a: number, b: number, v = 1): Bin[] {
  return range(a, b).flatMap((d) => hourly(y, m, d, () => v))
}
function site(name: string, bins: Bin[]): SiteSeries {
  const sorted = [...bins].sort((a, b) => a.start - b.start)
  return {
    site: name,
    rawNames: [name],
    devices: ['AB12CD'],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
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
const custom = (sm: number, sd: number, em: number, ed: number): SeasonConfig => ({
  preset: 'custom',
  startMonth: sm,
  startDay: sd,
  endMonth: em,
  endDay: ed,
  weekStart: 'season',
})
function only(bins: Bin[], season: SeasonConfig): ScopeAnalysis {
  const r = analyze(data(site('Ridge Loop', bins)), config(season))
  return r.scopes.find((s) => s.scope === 'Ridge Loop')!
}

describe('A6 season status', () => {
  const JUN1_10 = custom(6, 1, 6, 10)
  const s = only([...fullDays(2022, 6, 1, 9), ...fullDays(2023, 6, 1, 8), ...fullDays(2024, 6, 1, 10), ...fullDays(2025, 6, 1, 5)], JUN1_10)

  it('complete at exactly 90% coverage, partial below, in progress while the window is still open', () => {
    expect(s.seasonTotals.map((t) => [t.seasonKey, t.status, t.total, t.coverage, t.completeDays, t.daysInWindow, t.partial])).toEqual([
      [2022, 'complete', 216, 0.9, 9, 10, true],
      [2023, 'partial', 192, 0.8, 8, 10, true],
      [2024, 'complete', 240, 1, 10, 10, false],
      [2025, 'in-progress', 120, 0.5, 5, 10, true],
    ])
  })

  it('a season whose data reaches the last window day is finished, not in progress', () => {
    const a = only(fullDays(2025, 6, 1, 10), JUN1_10)
    expect(a.seasonTotals[0].status).toBe('complete')
    const b = only([...fullDays(2025, 6, 1, 4), ...fullDays(2025, 6, 6, 10)], JUN1_10)
    expect(b.seasonTotals[0]).toMatchObject({ status: 'complete', coverage: 0.9 })
    const c = only([...fullDays(2025, 6, 1, 3), ...fullDays(2025, 6, 6, 10)], JUN1_10)
    expect(c.seasonTotals[0]).toMatchObject({ status: 'partial', coverage: 0.8 })
    const d = only(fullDays(2025, 6, 1, 9), JUN1_10)
    expect(d.seasonTotals[0]).toMatchObject({ status: 'in-progress', coverage: 0.9 })
  })

  it('pairs consecutive seasons with raw and like-for-like change', () => {
    expect(s.seasonChange.map((c) => [c.prevSeasonKey, c.seasonKey, c.prevTotal, c.total, c.change, c.prevCoverage, c.coverage, c.rawComparable])).toEqual([
      [2022, 2023, 216, 192, -24, 0.9, 0.8, false],
      [2023, 2024, 192, 240, 48, 0.8, 1, false],
      [2024, 2025, 240, 120, -120, 1, 0.5, false],
    ])
    expect(s.seasonChange[0].changePct).toBeCloseTo(-24 / 216, 12)
    expect(s.seasonChange.map((c) => [c.lflDays, c.lflFullDayEquivalents, c.lflPrevTotal, c.lflTotal, c.lflChange, c.lflChangePct, c.lflSufficient])).toEqual([
      [8, 8, 192, 192, 0, 0, false],
      [8, 8, 192, 192, 0, 0, false],
      [5, 5, 120, 120, 0, 0, false],
    ])
    expect(s.seasonChange[0].lflSitesWithoutOverlap).toBeUndefined()
  })
})

describe('A7 pairs need consecutive keys', () => {
  it('a missing season leaves its neighbours unpaired', () => {
    const w = custom(6, 1, 6, 10)
    expect(only([...fullDays(2020, 6, 1, 3), ...fullDays(2022, 6, 1, 3)], w).seasonChange).toEqual([])
    const s = only([...fullDays(2020, 6, 1, 3), ...fullDays(2022, 6, 1, 3), ...fullDays(2023, 6, 1, 3)], w)
    expect(s.seasonChange.map((c) => [c.prevSeasonKey, c.seasonKey])).toEqual([[2022, 2023]])
  })
})

describe('A7 raw comparability', () => {
  // 20-day window: 480 hours. 19 days = 95%, 18 days = 90%, 17 days = 85%.
  const w = custom(6, 1, 6, 20)
  const s = only(
    [
      ...fullDays(2020, 6, 1, 20),
      ...fullDays(2021, 6, 1, 19),
      ...fullDays(2022, 6, 1, 18),
      ...fullDays(2023, 6, 1, 17),
      ...fullDays(2024, 6, 1, 20, 0),
      ...fullDays(2025, 6, 1, 20, 1),
    ],
    w,
  )

  it('needs both seasons at 90%+ coverage and within 5 points of each other', () => {
    expect(s.seasonChange.map((c) => [c.prevSeasonKey, c.rawComparable])).toEqual([
      [2020, true], // 100% vs 95%
      [2021, true], // 95% vs 90%
      [2022, false], // 85% is below 90%
      [2023, false], // 85% vs 100%
      [2024, true], // 100% vs 100%
    ])
  })

  it('percent change is null when the base is 0', () => {
    const c = s.seasonChange[4]
    expect(c).toMatchObject({ prevTotal: 0, total: 480, change: 480, changePct: null, lflPrevTotal: 0, lflTotal: 480, lflChangePct: null })
    expect(c.lflFullDayEquivalents).toBe(20)
  })
})

describe('A7 like-for-like slots', () => {
  it('uses hour slots where both seasons have hourly bins and day slots where either has a daily bin', () => {
    const w = custom(6, 1, 6, 10)
    const s = only(
      [
        // 2024
        ...hourly(2024, 6, 1, () => 1), // 24
        ...hourly(2024, 6, 2, () => 2, range(0, 11)), // 24
        daily(2024, 6, 3, 50),
        daily(2024, 6, 5, 30),
        // 2025
        ...hourly(2025, 6, 1, () => 3, range(6, 17)), // 36
        ...hourly(2025, 6, 2, () => 1), // 24
        ...hourly(2025, 6, 3, () => 2), // 48
        ...hourly(2025, 6, 4, () => 1), // 24 (no 2024 data that day)
        ...hourly(2025, 6, 5, () => 1, range(0, 22)), // 23 h: not complete, so no day slot against the daily bin
      ],
      w,
    )
    const c = s.seasonChange[0]
    // Jun 1: hours 6-17 -> 12 x 1 vs 12 x 3. Jun 2: hours 0-11 -> 12 x 2 vs 12 x 1. Jun 3: day slot 50 vs 48.
    expect(c).toMatchObject({
      prevSeasonKey: 2024,
      seasonKey: 2025,
      prevTotal: 128,
      total: 155,
      change: 27,
      prevCoverage: 84 / 240,
      coverage: 107 / 240,
      rawComparable: false,
      lflDays: 3,
      lflFullDayEquivalents: 2, // (12 + 12 + 24) / 24
      lflPrevTotal: 86,
      lflTotal: 96,
      lflChange: 10,
      lflSufficient: false,
    })
    expect(c.changePct).toBeCloseTo(27 / 128, 12)
    expect(c.lflChangePct).toBeCloseTo(10 / 86, 12)
  })

  it('a day mixing hourly and multi-hour bins is compared as a whole day', () => {
    const w = custom(6, 1, 6, 10)
    const s = only(
      [
        ...hourly(2024, 6, 6, () => 1, range(0, 17)),
        { start: D(2024, 6, 6, 18), hours: 6, value: 12 }, // complete day: 18 + 12 = 30
        ...hourly(2025, 6, 6, () => 2), // 48
        ...hourly(2024, 6, 7, () => 1, range(0, 17)),
        { start: D(2024, 6, 7, 18), hours: 6, value: 12 },
        ...hourly(2025, 6, 7, () => 2, range(0, 22)), // incomplete: no slot at all, not even hours 0-17
      ],
      w,
    )
    expect(s.seasonChange[0]).toMatchObject({ lflDays: 1, lflFullDayEquivalents: 1, lflPrevTotal: 30, lflTotal: 48 })
  })

  it('excludes Feb 29 (no misalignment onto Mar 1)', () => {
    const w = custom(2, 20, 3, 10)
    const s = only(
      [
        ...hourly(2024, 2, 29, () => 1),
        ...hourly(2024, 3, 2, () => 1),
        ...hourly(2025, 3, 1, () => 5),
        ...hourly(2025, 3, 2, () => 2),
      ],
      w,
    )
    expect(s.seasonChange[0]).toMatchObject({ lflDays: 1, lflFullDayEquivalents: 1, lflPrevTotal: 24, lflTotal: 48 })
  })

  it('Feb 29 in the later season has no counterpart', () => {
    const w = custom(2, 20, 3, 10)
    const s = only([...hourly(2023, 2, 28, () => 1), ...hourly(2024, 2, 28, () => 2), ...hourly(2024, 2, 29, () => 9)], w)
    expect(s.seasonChange[0]).toMatchObject({ total: 264, prevTotal: 24, lflDays: 1, lflPrevTotal: 24, lflTotal: 48 })
  })

  it('winter seasons align Nov..Dec of one year with Nov..Dec of the next', () => {
    const W: SeasonConfig = { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' }
    const s = only([...hourly(2023, 12, 25, () => 1), ...hourly(2024, 1, 5, () => 1), ...hourly(2024, 12, 25, () => 3), ...hourly(2025, 1, 5, () => 2)], W)
    expect(s.seasonChange[0]).toMatchObject({ prevSeasonKey: 2023, seasonKey: 2024, lflDays: 2, lflPrevTotal: 48, lflTotal: 120 })
  })
})

describe('A7 like-for-like threshold', () => {
  const w = custom(6, 1, 7, 31)

  it('28 full-day equivalents are enough', () => {
    const s = only([...fullDays(2024, 6, 1, 28), ...fullDays(2025, 6, 1, 28, 2)], w)
    expect(s.seasonChange[0]).toMatchObject({ lflDays: 28, lflFullDayEquivalents: 28, lflSufficient: true, lflPrevTotal: 672, lflTotal: 1344, lflChangePct: 1 })
  })

  it('one hour short is not enough', () => {
    const s = only([...fullDays(2024, 6, 1, 28), ...fullDays(2025, 6, 1, 27), ...hourly(2025, 6, 28, () => 1, range(0, 22))], w)
    expect(s.seasonChange[0].lflDays).toBe(28)
    expect(s.seasonChange[0].lflFullDayEquivalents).toBeCloseTo(671 / 24, 12)
    expect(s.seasonChange[0].lflSufficient).toBe(false)
  })

  it('no overlap at all', () => {
    const s = only([...fullDays(2024, 6, 1, 5), ...fullDays(2025, 7, 1, 5)], w)
    expect(s.seasonChange[0]).toMatchObject({
      lflDays: 0,
      lflFullDayEquivalents: 0,
      lflPrevTotal: 0,
      lflTotal: 0,
      lflChange: 0,
      lflChangePct: null,
      lflSufficient: false,
      prevTotal: 120,
      total: 120,
      changePct: 0,
    })
  })
})
