/**
 * Real local file check (SPEC §1.3): runs only when the user's private sample exists locally (it is git-ignored).
 * The expected numbers were computed independently from the raw file with a separate script (data rows grouped by
 * log, summed per day/hour), never from this implementation or any manufacturer software. Only aggregate numbers
 * are asserted; site names and serials are not read. Sites are called "Site 1..3" in file order.
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import { ALL_SITES, type Bin, type ProcessedData, type ProjectConfig, type SiteSeries } from '../../src/lib/types'

const path = fileURLToPath(new URL('../../sample-data/ShuttleFile  250403-082744.TXT', import.meta.url))

/** Minimal independent reader: a new log at each serial header line; data rows per SPEC §2.4. */
function readHourlyLogs(text: string): Bin[][] {
  const logs: Bin[][] = []
  let cur: Bin[] | null = null
  const row = /^\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:,\s*(\d+))?\s*(?:,\s*(\d+))?\s*$/
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (/^\s*\*Serial Number\s*:/i.test(line)) {
      cur = []
      logs.push(cur)
      continue
    }
    const m = row.exec(line)
    if (m && cur && m[7] !== undefined) {
      cur.push({ start: Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4])), hours: 1, value: Number(m[7]) })
    }
  }
  return logs.filter((l) => l.length > 0)
}

// Vitest still runs the body of a skipped describe to collect its tests, so the read is guarded too.
const present = existsSync(path)

describe.skipIf(!present)('analyze on the real local sample (aggregates only)', () => {
  const logs = present ? readHourlyLogs(readFileSync(path).toString('latin1')) : []
  const sites: SiteSeries[] = logs.map((bins, i) => ({
    site: `Site ${i + 1}`,
    rawNames: [`Site ${i + 1}`],
    devices: [`dev${i}`],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins: [...bins].sort((a, b) => a.start - b.start),
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: true,
    hasCoarse: false,
  }))
  const data: ProcessedData = { sites, rawNames: [], fileStats: [], issues: [] }
  const config: ProjectConfig = {
    format: 'trail-counter-analysis-project',
    formatVersion: 1,
    projectName: 'Real',
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season: { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' },
    dismissedSuggestions: [],
  }
  const r = analyze(data, config)
  const scope = (name: string) => r.scopes.find((s) => s.scope === name)!

  it('finds three hourly sites in one winter season', () => {
    expect(sites).toHaveLength(3)
    expect(r.seasons.map((s) => s.label)).toEqual(['2024–25'])
    expect(r.outsideSeason.every((o) => o.value === 0 && o.bins === 0)).toBe(true)
    expect(r.lastDataDay).toBe(Date.UTC(2025, 3, 1))
  })

  it('per-site season totals', () => {
    const rows = [1, 2, 3].map((i) => scope(`Site ${i}`).seasonTotals[0])
    expect(rows.map((t) => [t.status, t.total, t.hoursCovered, t.daysWithData, t.completeDays, t.daysInWindow])).toEqual([
      ['in-progress', 4126, 1536, 65, 63, 212],
      ['in-progress', 3309, 2278, 96, 94, 212],
      ['in-progress', 3993, 2279, 96, 94, 212],
    ])
    expect(rows[0].avgPerCompleteDay).toBeCloseTo(63.74603174603175, 9)
    expect(rows[1].avgPerCompleteDay).toBeCloseTo(35.04255319148936, 9)
    expect(rows[2].avgPerCompleteDay).toBeCloseTo(42.1063829787234, 9)
    expect(rows[1].coverage).toBeCloseTo(0.44772012578616355, 12)
  })

  it('per-site day of week and hour of day', () => {
    const s1 = scope('Site 1')
    expect(s1.dayOfWeek.all.rows[5]).toMatchObject({ n: 9, median: 118, total: 1093 })
    expect(s1.dayOfWeek.all.rows[5].avg).toBeCloseTo(121.44444444444444, 9)
    expect(s1.dayOfWeek.all.rows[0]).toMatchObject({ n: 9, median: 28, total: 405 })
    expect(s1.hourOfDay.all.rows[12].n).toBe(63)
    expect(s1.hourOfDay.all.rows[12].avg).toBeCloseTo(12.11111111111111, 9)
    const s2 = scope('Site 2')
    expect(s2.dayOfWeek.all.rows[0]).toMatchObject({ n: 14, median: 9 })
    expect(s2.dayOfWeek.all.rows[0].avg).toBeCloseTo(21.928571428571427, 9)
    expect(s2.hourOfDay.all.rows[12].avg).toBeCloseTo(5.776595744680851, 9)
    const s3 = scope('Site 3')
    expect(s3.dayOfWeek.all.rows[3]).toMatchObject({ n: 13, median: 45 })
    expect(s3.dayOfWeek.all.rows[3].avg).toBeCloseTo(67.84615384615384, 9)
    expect(s3.dayOfWeek.all.rows[6]).toMatchObject({ n: 14, median: 76 })
    // Σh A1 = A2 overall mean over the same complete days
    const sumA1 = s3.hourOfDay.all.rows.reduce((a, x) => a + (x.avg ?? 0), 0)
    expect(sumA1).toBeCloseTo(42.1063829787234, 9)
  })

  it('per-site months', () => {
    const jan = scope('Site 2').monthly.find((m) => m.month === 1)!
    expect(jan).toMatchObject({ value: 1420, daysWithData: 31, completeDays: 31, daysInWindow: 31, partial: false })
    const apr = scope('Site 1').monthly.find((m) => m.month === 4)!
    expect(apr).toMatchObject({ value: 33, daysWithData: 1, completeDays: 0, daysInWindow: 30, partial: true, avgPerCompleteDay: null })
    expect(scope('Site 1').monthly.find((m) => m.month === 12)).toBeUndefined()
  })

  it('All sites', () => {
    const a = scope(ALL_SITES)
    const t = a.seasonTotals[0]
    expect(t).toMatchObject({ total: 11428, hoursCovered: 6093, completeDays: 63, daysWithData: 96, sitesActive: 3, sitesComplete: 0, avgMethod: 'common-days' })
    expect(t.coverage).toBeCloseTo(0.39917452830188677, 12)
    expect(t.avgPerCompleteDay).toBeCloseTo(132.66666666666666, 9)
    expect(a.dayOfWeek.all.method).toBe('common-days')
    expect(a.dayOfWeek.all.rows[5]).toMatchObject({ n: 9, median: 221 })
    expect(a.dayOfWeek.all.rows[5].avg).toBeCloseTo(242.11111111111111, 9)
    expect(a.dayOfWeek.all.rows[0]).toMatchObject({ n: 9, median: 45 })
    expect(a.dayOfWeek.all.rows[0].avg).toBeCloseTo(59.333333333333336, 9)
    expect(a.hourOfDay.all.rows[12]).toMatchObject({ n: 63 })
    expect(a.hourOfDay.all.rows[12].avg).toBeCloseTo(24.365079365079364, 9)
  })
})
