/**
 * Performance budget (SPEC §9): analysing 1,000,000 hourly bins across 10 sites must take < 4 s in Node.
 */
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import type { Bin, ProcessedData, ProjectConfig, SeasonConfig, SiteSeries } from '../../src/lib/types'

const HOUR = 3_600_000

function makeSite(index: number, count: number): SiteSeries {
  // Deterministic pseudo-random counts (LCG) with a one-week gap so some days/weeks are partial.
  let seed = 12345 + index * 7919
  const bins: Bin[] = new Array(count)
  const t0 = Date.UTC(2014, 0, 1) + index * 24 * HOUR
  const gapStart = 50_000
  for (let k = 0; k < count; k++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const offset = k < gapStart ? k : k + 7 * 24 + 5
    bins[k] = { start: t0 + offset * HOUR, hours: 1, value: seed % 40 }
  }
  return {
    site: `Site ${index + 1}`,
    rawNames: [`Site ${index + 1}`],
    devices: [`AB12C${index}`],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins,
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: true,
    hasCoarse: false,
  }
}

function config(season: SeasonConfig): ProjectConfig {
  return {
    format: 'trail-counter-analysis-project',
    formatVersion: 1,
    projectName: 'Perf',
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season,
    dismissedSuggestions: [],
  }
}

describe('analyze performance', () => {
  const sites = Array.from({ length: 10 }, (_, i) => makeSite(i, 100_000))
  const data: ProcessedData = { sites, rawNames: [], fileStats: [], issues: [] }
  let expectedTotal = 0
  for (const s of sites) for (const b of s.bins) expectedTotal += b.value

  it('analyses 1,000,000 hourly bins across 10 sites in under 4 s (calendar, season weeks)', () => {
    const t = performance.now()
    const r = analyze(data, config({ preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' }))
    const elapsed = performance.now() - t
    expect(elapsed).toBeLessThan(4000)
    expect(r.scopes).toHaveLength(11)
    const all = r.scopes[0]
    expect(all.sites).toHaveLength(10)
    // Every bin is in season for a calendar window: season totals add up to the sum of all values.
    expect(all.seasonTotals.reduce((a, t) => a + t.total, 0)).toBe(expectedTotal)
    expect(all.seasonChange.length).toBeGreaterThan(5)
  }, 60_000)

  it('analyses the same data in under 4 s with a winter window and ISO weeks', () => {
    const t = performance.now()
    const r = analyze(data, config({ preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'iso' }))
    const elapsed = performance.now() - t
    expect(elapsed).toBeLessThan(4000)
    const inSeason = r.scopes[0].seasonTotals.reduce((a, t) => a + t.total, 0)
    const outside = r.outsideSeason.reduce((a, o) => a + o.value, 0)
    expect(inSeason + outside).toBe(expectedTotal)
    expect(r.outsideSeason.reduce((a, o) => a + o.bins, 0)).toBeGreaterThan(0)
  }, 60_000)
})
