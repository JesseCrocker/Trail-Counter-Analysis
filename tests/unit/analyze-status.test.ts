/**
 * Season status (SPEC §6.1): "in progress" is decided against the dataset's latest data day,
 * so a site that stopped recording mid-season is "partial", not "in progress" forever.
 */
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import type { Bin, ProcessedData, ProjectConfig, SiteSeries } from '../../src/lib/types'

const D = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)

function days(from: number, toInclusive: number, value = 10): Bin[] {
  const out: Bin[] = []
  for (let t = from; t <= toInclusive; t += 86_400_000) out.push({ start: t, hours: 24, value })
  return out
}
function site(name: string, bins: Bin[]): SiteSeries {
  return {
    site: name,
    rawNames: [name],
    devices: [name],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins,
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: false,
    hasCoarse: true,
  }
}
const config: ProjectConfig = {
  format: 'trail-counter-analysis-project',
  formatVersion: 1,
  projectName: 'Test',
  files: [],
  knownCounterNames: [],
  siteAliases: {},
  sites: {},
  exclusions: [],
  season: { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' },
  dismissedSuggestions: [],
}

describe('season status', () => {
  // Season 2023–24 (Nov 1 2023 – May 31 2024) fully covered by "Long Trail"; "Short Trail" stopped in February.
  // Season 2024–25 is still being collected (data through Dec 31 2024).
  const data: ProcessedData = {
    sites: [
      site('Long Trail', [...days(D(2023, 11, 1), D(2024, 5, 31)), ...days(D(2024, 11, 1), D(2024, 12, 31))]),
      site('Short Trail', days(D(2023, 11, 1), D(2024, 2, 15))),
    ],
    rawNames: [],
    fileStats: [],
    issues: [],
  }
  const r = analyze(data, config)
  const scope = (name: string) => r.scopes.find((s) => s.scope === name)!

  it('a fully covered past season is complete', () => {
    expect(scope('Long Trail').seasonTotals.find((t) => t.seasonKey === 2023)!.status).toBe('complete')
  })
  it('a site that stopped mid-season is partial (not in progress)', () => {
    expect(scope('Short Trail').seasonTotals.find((t) => t.seasonKey === 2023)!.status).toBe('partial')
  })
  it('the season still being collected is in progress for every scope that has it', () => {
    expect(scope('Long Trail').seasonTotals.find((t) => t.seasonKey === 2024)!.status).toBe('in-progress')
    expect(scope('__ALL__').seasonTotals.find((t) => t.seasonKey === 2024)!.status).toBe('in-progress')
  })
})
