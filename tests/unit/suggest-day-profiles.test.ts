import { describe, expect, it } from 'vitest'
import { suggestExclusions, suggestionDayProfiles, TYPICAL_DAY_MIN_DAYS, TYPICAL_DAY_WINDOW_DAYS } from '../../src/lib/suggest'
import {
  CONFIG_FORMAT,
  DAY_MS,
  DEFAULT_SITE_SETTINGS,
  HOUR_MS,
  type Bin,
  type ExclusionSuggestion,
  type ProcessedData,
  type ProjectConfig,
  type SiteSeries,
} from '../../src/lib/types'

const SITE = 'Example Trail'

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

function hourlyDay(dayMs: number, v: number | ((h: number) => number)): Bin[] {
  return Array.from({ length: 24 }, (_, h) => ({ start: dayMs + h * HOUR_MS, hours: 1, value: typeof v === 'number' ? v : v(h) }))
}

function site(name: string, bins: Bin[]): SiteSeries {
  const sorted = bins.slice().sort((a, b) => a.start - b.start)
  return {
    site: name,
    rawNames: [name],
    devices: ['AB12CD'],
    settings: { ...DEFAULT_SITE_SETTINGS },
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

function sugg(siteName: string, kind: ExclusionSuggestion['kind'], start: string, end: string): ExclusionSuggestion {
  return { id: `anomaly:${siteName}:${kind}:${start}`, site: siteName, kind, start, end, reason: '', value: 0 }
}

function cfg(): ProjectConfig {
  return {
    format: CONFIG_FORMAT,
    formatVersion: 1,
    projectName: 'Test project',
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season: { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' },
    dismissedSuggestions: [],
  }
}

const D = day(2025, 3, 1)
const HIGH = sugg(SITE, 'high-day', '2025-03-01T00:00', '2025-03-02T00:00')

describe('suggestionDayProfiles', () => {
  it('gives the hours of the day and, per hour, the median over the other full days nearby', () => {
    // 10 days before D with h + 1 … h + 10 users in hour h, and 10 days after with h + 11 … h + 20.
    const bins: Bin[] = [...hourlyDay(D, 100)]
    for (let i = 1; i <= 10; i++) {
      bins.push(...hourlyDay(D - i * DAY_MS, (h) => h + i), ...hourlyDay(D + i * DAY_MS, (h) => h + 10 + i))
    }
    const [p] = suggestionDayProfiles(data(site(SITE, bins)), [HIGH])
    expect(p.site).toBe(SITE)
    expect(p.date).toBe(D)
    expect(p.hours).toEqual(Array(24).fill(100))
    expect(p.coarseUsers).toBe(0)
    expect(p.coarseBins).toBe(0)
    expect(p.typicalDays).toBe(20)
    // For hour h the 20 values are h+1…h+10 and h+11…h+20: the median is the mean of h+10 and h+11.
    expect(p.typical).toEqual(Array.from({ length: 24 }, (_, h) => h + 10.5))
  })

  it('leaves hours without an hourly record as gaps (null), never 0', () => {
    const today = hourlyDay(D, 5).filter((b) => b.start !== D + 5 * HOUR_MS && b.start !== D + 6 * HOUR_MS)
    const [p] = suggestionDayProfiles(data(site(SITE, today)), [HIGH])
    expect(p.hours[4]).toBe(5)
    expect(p.hours[5]).toBeNull()
    expect(p.hours[6]).toBeNull()
    expect(p.hours.filter((v) => v === null)).toHaveLength(2)
  })

  it('reports daily and multi-hour bins apart instead of splitting them by hour', () => {
    const bins: Bin[] = [{ start: D + 9 * HOUR_MS, hours: 24, value: 300 }]
    const [p] = suggestionDayProfiles(data(site(SITE, bins)), [sugg(SITE, 'high-day', '2025-03-01T09:00', '2025-03-02T09:00')])
    expect(p.hours).toEqual(Array(24).fill(null))
    expect(p.coarseUsers).toBe(300)
    expect(p.coarseBins).toBe(1)

    // A mixed day: 12 hourly bins and a 12-hour bin.
    const mixed: Bin[] = [...hourlyDay(D, 2).slice(0, 12), { start: D + 12 * HOUR_MS, hours: 12, value: 40 }]
    const [q] = suggestionDayProfiles(data(site(SITE, mixed)), [HIGH])
    expect(q.hours.slice(0, 12)).toEqual(Array(12).fill(2))
    expect(q.hours.slice(12)).toEqual(Array(12).fill(null))
    expect(q.coarseUsers).toBe(40)
    expect(q.coarseBins).toBe(1)
  })

  it(`needs at least ${TYPICAL_DAY_MIN_DAYS} other full days for a typical day`, () => {
    const withDays = (n: number) => {
      const bins = [...hourlyDay(D, 50)]
      for (let i = 1; i <= n; i++) bins.push(...hourlyDay(D - i * DAY_MS, 3))
      return suggestionDayProfiles(data(site(SITE, bins)), [HIGH])[0]
    }
    expect(withDays(TYPICAL_DAY_MIN_DAYS - 1).typical).toBeNull()
    expect(withDays(TYPICAL_DAY_MIN_DAYS - 1).typicalDays).toBe(TYPICAL_DAY_MIN_DAYS - 1)
    expect(withDays(TYPICAL_DAY_MIN_DAYS).typical).toEqual(Array(24).fill(3))
    expect(withDays(TYPICAL_DAY_MIN_DAYS).typicalDays).toBe(TYPICAL_DAY_MIN_DAYS)
  })

  it(`uses only full days within ±${TYPICAL_DAY_WINDOW_DAYS} days (inclusive), never the day itself`, () => {
    const W = TYPICAL_DAY_WINDOW_DAYS
    const bins = [...hourlyDay(D, 1000)]
    // Inside: 7 days at 4 (incl. both edges at ±45). Outside (±46): 99, which would pull the median up if counted.
    for (const off of [-W, -3, -2, -1, 1, 2, W]) bins.push(...hourlyDay(D + off * DAY_MS, 4))
    for (const off of [-(W + 1), W + 1, W + 2, W + 3, W + 4, W + 5, W + 6, W + 7]) bins.push(...hourlyDay(D + off * DAY_MS, 99))
    // An incomplete day (23 hours) at 99 inside the window doesn't count either.
    bins.push(...hourlyDay(D + 10 * DAY_MS, 99).slice(0, 23))
    const [p] = suggestionDayProfiles(data(site(SITE, bins)), [HIGH])
    expect(p.typicalDays).toBe(7)
    expect(p.typical).toEqual(Array(24).fill(4))
  })

  it('takes each suggested day’s typical day from its own ±45-day window', () => {
    // Full hourly days from D − 45 to D + 150: 1 user per hour before D + 50, 9 from then on. Suggested days D and D + 150.
    const bins: Bin[] = []
    for (let off = -45; off <= 150; off++) bins.push(...hourlyDay(D + off * DAY_MS, off === 0 || off === 150 ? 500 : off < 50 ? 1 : 9))
    const later = D + 150 * DAY_MS
    const out = suggestionDayProfiles(data(site(SITE, bins)), [HIGH, sugg(SITE, 'high-day', '2025-07-29T00:00', '2025-07-30T00:00')])
    expect(out.map((p) => p.date)).toEqual([D, later])
    // D: days −45…45 except 0 → 90 days, all at 1. D + 150: days 105…149 → 45 days, all at 9.
    expect(out.map((p) => p.typicalDays)).toEqual([90, 45])
    expect(out[0].typical).toEqual(Array(24).fill(1))
    expect(out[1].typical).toEqual(Array(24).fill(9))
  })

  it('profiles each day once per site, for high days and spike hours but not zero runs, sorted by site then date', () => {
    const next = D + DAY_MS
    const bins = [...hourlyDay(D, 1), ...hourlyDay(next, 1)]
    const list = [
      sugg('Zeta', 'spike-hour', '2025-03-01T05:00', '2025-03-01T06:00'),
      sugg(SITE, 'spike-hour', '2025-03-01T23:00', '2025-03-02T00:00'),
      sugg(SITE, 'spike-hour', '2025-03-02T00:00', '2025-03-02T01:00'),
      sugg(SITE, 'spike-hour', '2025-03-01T22:00', '2025-03-01T23:00'),
      sugg(SITE, 'zero-run', '2025-02-01T00:00', '2025-02-05T00:00'),
      sugg('No Such Site', 'high-day', '2025-03-01T00:00', '2025-03-02T00:00'),
    ]
    const out = suggestionDayProfiles(data(site('Zeta', bins), site(SITE, bins)), list)
    expect(out.map((p) => [p.site, p.date])).toEqual([
      [SITE, D],
      [SITE, next],
      ['Zeta', D],
    ])
  })

  it('returns nothing without high-day or spike-hour suggestions', () => {
    expect(suggestionDayProfiles(data(site(SITE, hourlyDay(D, 1))), [])).toEqual([])
    expect(suggestionDayProfiles(data(site(SITE, hourlyDay(D, 1))), [sugg(SITE, 'zero-run', '2025-03-01T00:00', '2025-03-04T00:00')])).toEqual([])
  })

  it('profiles the days of the suggestions the engine finds (spike hours over a quiet month)', () => {
    // 40 days at 1 user per hour; on day 20, 03:00 and 04:00 have 500.
    const first = day(2025, 1, 1)
    const spikeDay = first + 20 * DAY_MS
    const bins: Bin[] = []
    for (let i = 0; i < 40; i++) {
      const d = first + i * DAY_MS
      bins.push(...hourlyDay(d, (h) => (d === spikeDay && (h === 3 || h === 4) ? 500 : 1)))
    }
    const processed = data(site(SITE, bins))
    const suggestions = suggestExclusions(processed, cfg())
    expect(suggestions.map((s) => s.kind)).toEqual(['spike-hour', 'spike-hour'])
    const [p] = suggestionDayProfiles(processed, suggestions)
    expect(p.date).toBe(spikeDay)
    expect(p.hours[3]).toBe(500)
    expect(p.hours[4]).toBe(500)
    expect(p.hours[5]).toBe(1)
    expect(p.typicalDays).toBe(39)
    expect(p.typical).toEqual(Array(24).fill(1))
  })
})
