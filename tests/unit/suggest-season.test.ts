import { describe, expect, it } from 'vitest'
import { seasonSuggestionId, suggestSeasonPreset } from '../../src/lib/suggest'
import {
  CONFIG_FORMAT,
  DAY_MS,
  DEFAULT_SITE_SETTINGS,
  type Bin,
  type ProcessedData,
  type ProjectConfig,
  type SeasonConfig,
  type SiteSeries,
} from '../../src/lib/types'

const CALENDAR: SeasonConfig = { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' }
const WINTER: SeasonConfig = { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' }

function cfg(over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    format: CONFIG_FORMAT,
    formatVersion: 1,
    projectName: 'Test project',
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season: CALENDAR,
    dismissedSuggestions: [],
    ...over,
  }
}

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

/** A daily bin of `value` users on the 15th of a month. */
const mid = (y: number, m: number, value: number): Bin => ({ start: day(y, m, 15), hours: 24, value })

/** Daily bins for every day from `from` to `to` inclusive; value(dayMs) gives each value. */
function everyDay(from: number, to: number, value: (ms: number) => number): Bin[] {
  const out: Bin[] = []
  for (let t = from; t <= to; t += DAY_MS) out.push({ start: t, hours: 24, value: value(t) })
  return out
}

function site(name: string, bins: Bin[]): SiteSeries {
  return {
    site: name,
    rawNames: [name],
    devices: ['AB12CD'],
    settings: { ...DEFAULT_SITE_SETTINGS },
    bins: bins.slice().sort((a, b) => a.start - b.start),
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: false,
    hasCoarse: true,
  }
}

const data = (...sites: SiteSeries[]): ProcessedData => ({ sites, rawNames: [], fileStats: [], issues: [] })

describe('suggestSeasonPreset: winter', () => {
  it('suggests winter when ≥ 80% of users fall in Nov–May and the data crosses New Year', () => {
    // 500 of 510 users in Nov–Mar (98%); Dec 2024 and Jan 2025 both have data.
    const bins = [mid(2024, 11, 100), mid(2024, 12, 100), mid(2025, 1, 100), mid(2025, 2, 100), mid(2025, 3, 100), mid(2025, 7, 10)]
    const s = suggestSeasonPreset(data(site('Example Trail', bins)), cfg())
    expect(s?.preset).toBe('winter')
    expect(s?.message).toContain('98%')
    expect(s?.message).toContain('Nov 1 – May 31')
  })

  it('accepts exactly 80% and rejects 79%', () => {
    const at80 = [mid(2024, 12, 40), mid(2025, 1, 40), mid(2025, 7, 20)]
    expect(suggestSeasonPreset(data(site('Example Trail', at80)), cfg())?.preset).toBe('winter')
    const at79 = [mid(2024, 12, 39), mid(2025, 1, 40), mid(2025, 7, 21)]
    expect(suggestSeasonPreset(data(site('Example Trail', at79)), cfg())).toBeNull()
  })

  it('combines all sites', () => {
    // Site A: Dec 2024 only; site B: Jan 2025 only -> together they cross New Year; 100% in winter months.
    const s = suggestSeasonPreset(data(site('Ridge Loop', [mid(2024, 12, 50)]), site('Example Trail', [mid(2025, 1, 50)])), cfg())
    expect(s?.preset).toBe('winter')
  })

  it('needs data in December and the following January', () => {
    // Jan–Apr only: 100% winter months but no New Year crossing, and too little May–Oct for summer.
    expect(suggestSeasonPreset(data(site('Example Trail', [mid(2025, 1, 50), mid(2025, 2, 50), mid(2025, 4, 50)])), cfg())).toBeNull()
    // Dec 2024 and Jan 2026: not consecutive.
    expect(suggestSeasonPreset(data(site('Example Trail', [mid(2024, 12, 50), mid(2026, 1, 50)])), cfg())).toBeNull()
  })

  it('counts zero-valued bins as data for the New Year test', () => {
    const bins = [mid(2024, 12, 0), mid(2025, 1, 90), mid(2025, 8, 10)]
    expect(suggestSeasonPreset(data(site('Example Trail', bins)), cfg())?.preset).toBe('winter')
  })
})

describe('suggestSeasonPreset: summer', () => {
  it('suggests summer when ≥ 80% of users are in May–Oct and there is little Nov–Apr data', () => {
    const bins = everyDay(day(2025, 5, 1), day(2025, 10, 31), () => 30)
    const s = suggestSeasonPreset(data(site('Valley Path', bins)), cfg())
    expect(s?.preset).toBe('summer')
    expect(s?.message).toContain('100%')
    expect(s?.message).toContain('May 1 – Oct 31')
  })

  it('does not suggest summer for a year-round counter (a calendar year is already complete)', () => {
    // Every day of 2025: 9 per day May–Oct (184 days), 1 per day otherwise (181 days).
    // Summer share 1656 / 1837 = 90%, but 181 / 365 = 50% of days are Nov–Apr.
    const bins = everyDay(day(2025, 1, 1), day(2025, 12, 31), (t) => {
      const m = new Date(t).getUTCMonth() + 1
      return m >= 5 && m <= 10 ? 9 : 1
    })
    expect(suggestSeasonPreset(data(site('Valley Path', bins)), cfg())).toBeNull()
  })

  it('needs fewer than 20% of days with data in Nov–Apr', () => {
    // 80 summer days (Jun 1 – Aug 19) of 10 users plus April days with 0 users.
    const summer = everyDay(day(2025, 6, 1), day(2025, 8, 19), () => 10)
    const april20 = everyDay(day(2025, 4, 1), day(2025, 4, 20), () => 0) // 20 / 100 = 20% -> no
    const april19 = everyDay(day(2025, 4, 1), day(2025, 4, 19), () => 0) // 19 / 99 < 20% -> yes
    expect(summer).toHaveLength(80)
    expect(suggestSeasonPreset(data(site('Valley Path', [...summer, ...april20])), cfg())).toBeNull()
    expect(suggestSeasonPreset(data(site('Valley Path', [...summer, ...april19])), cfg())?.preset).toBe('summer')
  })
})

describe('suggestSeasonPreset: when not to suggest', () => {
  const winterBins = [mid(2024, 12, 100), mid(2025, 1, 100)]

  it('only applies to the calendar preset', () => {
    expect(suggestSeasonPreset(data(site('Example Trail', winterBins)), cfg({ season: WINTER }))).toBeNull()
  })

  it('respects a dismissed suggestion', () => {
    expect(seasonSuggestionId('winter')).toBe('season:winter')
    expect(suggestSeasonPreset(data(site('Example Trail', winterBins)), cfg({ dismissedSuggestions: ['season:winter'] }))).toBeNull()
    const summer = everyDay(day(2025, 6, 1), day(2025, 8, 31), () => 10)
    expect(suggestSeasonPreset(data(site('Valley Path', summer)), cfg({ dismissedSuggestions: ['season:summer'] }))).toBeNull()
  })

  it('returns null with no data or no users', () => {
    expect(suggestSeasonPreset(data(), cfg())).toBeNull()
    expect(suggestSeasonPreset(data(site('Example Trail', [mid(2024, 12, 0), mid(2025, 1, 0)])), cfg())).toBeNull()
  })
})
