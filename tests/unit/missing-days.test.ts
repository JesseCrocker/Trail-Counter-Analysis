/**
 * Missing days per site and season (SPEC §6.5): day statuses, ranges, the "before / after the record" notes, days
 * after the latest data, and that the days add up to the coverage the report shows. Hand-made series with values
 * worked out by hand, plus the synthetic sample through the real pipeline.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import { defaultConfig, SEASON_PRESETS, setSeason } from '../../src/lib/config'
import { dayRangeText, missingSummary, rangeWhat, rangeWhere, siteSeasonDays, siteSeasons, sitesWithSeasons } from '../../src/lib/missing'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { generateSampleFiles } from '../../src/lib/sample'
import type { AnalysisResult, Bin, ProcessedData, ProjectConfig, SeasonConfig, SiteSeries } from '../../src/lib/types'

const D = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)
const hours = (y: number, m: number, d: number, from = 0, to = 24, v = 1): Bin[] =>
  Array.from({ length: to - from }, (_, i) => ({ start: D(y, m, d, from + i), hours: 1, value: v }))
const days = (y: number, m: number, a: number, b: number): Bin[] => Array.from({ length: b - a + 1 }, (_, i) => hours(y, m, a + i)).flat()

function site(name: string, bins: Bin[], excluded: Bin[] = []): SiteSeries {
  const sorted = [...bins].sort((a, b) => a.start - b.start)
  return {
    site: name,
    rawNames: [name],
    devices: ['AB12CD'],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins: sorted,
    excluded: [...excluded].sort((a, b) => a.start - b.start),
    deviceOverlapHours: 0,
    hasHourly: sorted.some((b) => b.hours === 1),
    hasCoarse: sorted.some((b) => b.hours !== 1),
  }
}
const data = (...sites: SiteSeries[]): ProcessedData => ({ sites, rawNames: [], fileStats: [], issues: [] })
const MARCH: SeasonConfig = { preset: 'custom', startMonth: 3, startDay: 1, endMonth: 3, endDay: 31, weekStart: 'season' }
const config = (season: SeasonConfig): ProjectConfig => ({ ...defaultConfig(), season })

describe('siteSeasonDays on a hand-made site', () => {
  // March 2025 (31 days). Example Trail: Mar 3 full; Mar 4 12 h; Mar 5–7 nothing; Mar 8 excluded whole; Mar 9
  // 18 h recorded + 6 h excluded; Mar 10 a daily record; Mar 11 full. Ridge Loop runs to Mar 20, so the latest date in
  // the data is Mar 20 and Mar 21–31 are "later". A previous season (2024) holds one day of Example Trail.
  const example = site(
    'Example Trail',
    [...hours(2024, 3, 15), ...hours(2025, 3, 3), ...hours(2025, 3, 4, 0, 12), ...hours(2025, 3, 9, 0, 18), { start: D(2025, 3, 10), hours: 24, value: 40 }, ...hours(2025, 3, 11)],
    [...hours(2025, 3, 8), ...hours(2025, 3, 9, 18, 24)],
  )
  const ridge = site('Ridge Loop', days(2025, 3, 1, 20))
  const a = analyze(data(example, ridge), config(MARCH))
  const d = siteSeasonDays(a, 'Example Trail', 2025)!

  it('classifies every day of the window', () => {
    expect(d.days).toHaveLength(31)
    const byDay = (n: number) => d.days[n - 1]
    expect(byDay(1)).toEqual({ date: D(2025, 3, 1), status: 'none', hoursCovered: 0, excludedHours: 0 })
    expect(byDay(3).status).toBe('complete')
    expect(byDay(4)).toMatchObject({ status: 'partial', hoursCovered: 12, excludedHours: 0 })
    expect(byDay(6).status).toBe('none')
    expect(byDay(8)).toMatchObject({ status: 'excluded', hoursCovered: 0, excludedHours: 24 })
    expect(byDay(9)).toMatchObject({ status: 'partial', hoursCovered: 18, excludedHours: 6 })
    expect(byDay(10)).toMatchObject({ status: 'complete', hoursCovered: 24 })
    expect(byDay(20).status).toBe('none')
    expect(byDay(21).status).toBe('later')
    expect(d.counts).toEqual({ complete: 3, partial: 2, none: 14, excluded: 1, later: 11 }) // none: Mar 1–2, 5–7, 12–20
    expect(d.laterFrom).toBe(D(2025, 3, 21))
  })

  it('groups missing days into ranges, a partial day on its own, with notes outside the record', () => {
    expect(d.ranges).toEqual([
      { kind: 'none', start: D(2025, 3, 1), end: D(2025, 3, 2), days: 2, hoursCovered: 0, excludedHours: 0 },
      { kind: 'partial', start: D(2025, 3, 4), end: D(2025, 3, 4), days: 1, hoursCovered: 12, excludedHours: 0 },
      { kind: 'none', start: D(2025, 3, 5), end: D(2025, 3, 7), days: 3, hoursCovered: 0, excludedHours: 0 },
      { kind: 'excluded', start: D(2025, 3, 8), end: D(2025, 3, 8), days: 1, hoursCovered: 0, excludedHours: 24 },
      { kind: 'partial', start: D(2025, 3, 9), end: D(2025, 3, 9), days: 1, hoursCovered: 18, excludedHours: 6 },
      { kind: 'none', start: D(2025, 3, 12), end: D(2025, 3, 20), days: 9, hoursCovered: 0, excludedHours: 0, where: 'after-last' },
    ])
    // Mar 1–2 is not "before the first record": the site has a record in March 2024.
    expect(d.firstRecord).toBe(D(2024, 3, 15))
    expect(d.lastRecord).toBe(D(2025, 3, 11))
    expect(rangeWhere(d.ranges[5], d)).toBe("after this site's last record (Mar 11, 2025)")
    expect(rangeWhere(d.ranges[0], d)).toBeNull()
  })

  it('adds up to the coverage the report shows', () => {
    // 24 + 12 + 18 + 24 + 24 = 102 hours over 31 × 24.
    expect(d.hoursCovered).toBe(102)
    expect(d.coverage).toBeCloseTo(102 / (31 * 24), 12)
    const scope = a.scopes.find((s) => s.scope === 'Example Trail')!
    expect(scope.coverage.find((c) => c.seasonKey === 2025)!.coverage).toBeCloseTo(d.coverage, 12)
  })

  it('describes ranges and the whole season in words', () => {
    expect(d.ranges.map(rangeWhat)).toEqual(['No data', '12 of 24 hours recorded', 'No data', 'Excluded by you', '18 of 24 hours recorded, 6 excluded by you', 'No data'])
    expect(missingSummary(d)).toBe(
      'Of 20 days so far, 14 days have no data, 2 are partial days and 1 is excluded by you. The 11 days from Mar 21, 2025 are after the latest date in your data, so they are not listed.',
    )
  })

  it('lists only seasons with a record for the site, and returns null otherwise', () => {
    expect(siteSeasons(a, 'Example Trail').map((s) => s.key)).toEqual([2024, 2025])
    expect(siteSeasons(a, 'Ridge Loop').map((s) => s.key)).toEqual([2025])
    expect(siteSeasonDays(a, 'Ridge Loop', 2024)).toBeNull()
    expect(siteSeasonDays(a, 'Nowhere', 2025)).toBeNull()
    expect(siteSeasonDays(a, 'Example Trail', 1999)).toBeNull()
    expect(siteSeasons(a, 'Nowhere')).toEqual([])
  })

  it('marks a gap before the first record, and says when every day is complete', () => {
    const late = site('Late Start', days(2025, 3, 10, 31))
    const full = site('Full', days(2025, 3, 1, 31))
    const b = analyze(data(late, full), config(MARCH))
    const l = siteSeasonDays(b, 'Late Start', 2025)!
    expect(l.ranges).toEqual([{ kind: 'none', start: D(2025, 3, 1), end: D(2025, 3, 9), days: 9, hoursCovered: 0, excludedHours: 0, where: 'before-first' }])
    expect(rangeWhere(l.ranges[0], l)).toBe("before this site's first record (Mar 10, 2025)")
    expect(missingSummary(l)).toBe('Of 31 days, 9 days have no data.')
    const f = siteSeasonDays(b, 'Full', 2025)!
    expect(f.ranges).toEqual([])
    expect(f.counts.complete).toBe(31)
    expect(f.coverage).toBe(1)
    expect(missingSummary(f)).toBe('Every day has all 24 hours recorded.')
  })

  it('treats excluded days after the latest data as excluded, not later', () => {
    // The last kept record is Mar 10; Mar 11–12 were recorded but excluded.
    const s = site('Example Trail', days(2025, 3, 1, 10), days(2025, 3, 11, 12))
    const b = analyze(data(s), config(MARCH))
    const x = siteSeasonDays(b, 'Example Trail', 2025)!
    expect(b.lastDataDay).toBe(D(2025, 3, 10))
    expect(x.ranges).toEqual([{ kind: 'excluded', start: D(2025, 3, 11), end: D(2025, 3, 12), days: 2, hoursCovered: 0, excludedHours: 48 }])
    expect(x.counts.later).toBe(19)
    expect(missingSummary(x)).toBe(
      'Of 12 days so far, 2 are excluded by you. The 19 days from Mar 13, 2025 are after the latest date in your data, so they are not listed.',
    )
  })
})

describe('days after the latest record (review regressions)', () => {
  const statuses = (d: NonNullable<ReturnType<typeof siteSeasonDays>>) => d.days.map((x) => x.status[0]).join('')

  it('counts a gap at the end of a season as missing when records continue after the season', () => {
    // March window; the counter recorded Mar 1–20, was down, and recorded again Apr 5–10 (outside the season).
    const s = site('Example Trail', [...days(2025, 3, 1, 20), ...days(2025, 4, 5, 10)])
    const a = analyze(data(s), config(MARCH))
    const d = siteSeasonDays(a, 'Example Trail', 2025)!
    expect(d.laterFrom).toBeNull()
    expect(d.counts).toEqual({ complete: 20, partial: 0, none: 11, excluded: 0, later: 0 })
    // Not "after this site's last record": the site recorded again in April.
    expect(d.ranges).toEqual([{ kind: 'none', start: D(2025, 3, 21), end: D(2025, 3, 31), days: 11, hoursCovered: 0, excludedHours: 0 }])
    expect(d.lastRecord).toBe(D(2025, 4, 10))
    expect(missingSummary(d)).toBe('Of 31 days, 11 days have no data.')
  })

  it('counts days before a later excluded record as missing, so "later" days are one run at the end', () => {
    const s = site('Example Trail', days(2025, 3, 1, 10), hours(2025, 3, 16))
    const d = siteSeasonDays(analyze(data(s), config(MARCH)), 'Example Trail', 2025)!
    expect(statuses(d)).toBe('cccccccccc' + 'nnnnn' + 'e' + 'l'.repeat(15))
    expect(d.laterFrom).toBe(D(2025, 3, 17))
    expect(d.laterFrom! + (d.counts.later - 1) * 86_400_000).toBe(D(2025, 3, 31))
    expect(missingSummary(d)).toBe(
      'Of 16 days so far, 5 days have no data and 1 is excluded by you. The 15 days from Mar 17, 2025 are after the latest date in your data, so they are not listed.',
    )
  })

  it('uses the latest record at any site, kept or excluded', () => {
    // A: kept Mar 1–10. B: kept Mar 1–8, excluded Mar 12–20 and Mar 31. B has no "later" days at all.
    const a = site('Alder Path', days(2025, 3, 1, 10))
    const b = site('Birch Loop', days(2025, 3, 1, 8), [...days(2025, 3, 12, 20), ...hours(2025, 3, 31, 0, 1)])
    const r = analyze(data(a, b), config(MARCH))
    expect(statuses(siteSeasonDays(r, 'Birch Loop', 2025)!)).toBe('cccccccc' + 'nnn' + 'eeeeeeeee' + 'nnnnnnnnnn' + 'e')
    // A's own tail is missing too: B has records until Mar 31.
    expect(siteSeasonDays(r, 'Alder Path', 2025)!.ranges).toEqual([
      { kind: 'none', start: D(2025, 3, 11), end: D(2025, 3, 31), days: 21, hoursCovered: 0, excludedHours: 0, where: 'after-last' },
    ])
  })

  it('takes the first and last record from kept records, like the Coverage sheet', () => {
    const s = site('Example Trail', days(2025, 3, 7, 31), days(2025, 3, 5, 6))
    const d = siteSeasonDays(analyze(data(s), config(MARCH)), 'Example Trail', 2025)!
    expect(d.firstRecord).toBe(D(2025, 3, 7))
    expect(d.ranges[0]).toMatchObject({ kind: 'none', start: D(2025, 3, 1), end: D(2025, 3, 4), where: 'before-first' })
    expect(rangeWhere(d.ranges[0], d)).toBe("before this site's first record (Mar 7, 2025)")
    expect(d.ranges[1]).toMatchObject({ kind: 'excluded', start: D(2025, 3, 5), end: D(2025, 3, 6) })
    // A site whose every record is excluded has no first or last record, and no notes.
    const gone = site('Gone', [], days(2025, 3, 10, 12))
    const g = siteSeasonDays(analyze(data(s, gone), config(MARCH)), 'Gone', 2025)!
    expect(g.firstRecord).toBeNull()
    expect(g.ranges.filter((r) => r.where !== undefined)).toEqual([])
    expect(g.ranges.map((r) => r.kind)).toEqual(['none', 'excluded', 'none'])
  })

  it('offers only sites with a season to show', () => {
    // Alder Path only recorded in June, outside the March window.
    const r = analyze(data(site('Alder Path', days(2025, 6, 1, 5)), site('Birch Loop', days(2025, 3, 1, 31))), config(MARCH))
    expect(r.timelines.map((t) => t.site)).toEqual(['Alder Path', 'Birch Loop'])
    expect(siteSeasons(r, 'Alder Path')).toEqual([])
    expect(sitesWithSeasons(r)).toEqual(['Birch Loop'])
  })

  it('keeps "later" days one trailing run with no records after them, for random inputs', () => {
    let seed = 11
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let t = 0; t < 60; t++) {
      const sites = ['A', 'B', 'C'].slice(0, 1 + Math.floor(rand() * 3)).map((name) => {
        const kept: Bin[] = []
        const excluded: Bin[] = []
        for (let day = 1; day <= 31; day++) {
          const x = rand()
          if (x < 0.4) kept.push(...hours(2025, 3, day))
          else if (x < 0.5) kept.push(...hours(2025, 3, day, 0, 1 + Math.floor(rand() * 23)))
          else if (x < 0.6) excluded.push(...hours(2025, 3, day))
        }
        if (kept.length === 0) kept.push(...hours(2025, 3, 1))
        return site(name, kept, excluded)
      })
      const r = analyze(data(...sites), config(MARCH))
      const latest = Math.max(...r.timelines.map((tl) => tl.days[tl.days.length - 1].date))
      for (const s of sitesWithSeasons(r)) {
        const d = siteSeasonDays(r, s, 2025)!
        const st = statuses(d)
        expect(st).toMatch(/^[cpne]*l*$/)
        for (const day of d.days) expect(day.status === 'later').toBe(day.date > latest)
        if (d.laterFrom !== null) expect(d.laterFrom + (d.counts.later - 1) * 86_400_000).toBe(D(2025, 3, 31))
      }
    }
  })
})

describe('dayRangeText', () => {
  it('formats inclusive day ranges compactly', () => {
    expect(dayRangeText(D(2025, 2, 1), D(2025, 2, 1))).toBe('Feb 1, 2025')
    expect(dayRangeText(D(2025, 2, 1), D(2025, 2, 3))).toBe('Feb 1–3, 2025')
    expect(dayRangeText(D(2025, 2, 28), D(2025, 3, 2))).toBe('Feb 28 – Mar 2, 2025')
    expect(dayRangeText(D(2024, 12, 30), D(2025, 1, 2))).toBe('Dec 30, 2024 – Jan 2, 2025')
  })
})

describe('synthetic sample through the pipeline', () => {
  let calendar: AnalysisResult
  let winter: AnalysisResult
  beforeAll(async () => {
    const enc = new TextEncoder()
    const files = await Promise.all(generateSampleFiles().map((f) => parseFile({ name: f.name, bytes: enc.encode(f.text), addedAt: '2026-12-06T10:00:00' })))
    const run = (preset: 'calendar' | 'winter') => {
      const cfg = setSeason(defaultConfig(), { preset, ...SEASON_PRESETS[preset], weekStart: 'season' })
      return analyze(processData(files, cfg), cfg)
    }
    calendar = run('calendar')
    winter = run('winter')
  })

  it('agrees with every coverage figure in the report, per site and in All sites', () => {
    for (const a of [calendar, winter]) {
      let checked = 0
      for (const scope of a.scopes) {
        for (const c of scope.coverage) {
          const d = siteSeasonDays(a, c.site, c.seasonKey)
          if (c.daysWithData === 0) {
            expect(d?.hoursCovered ?? 0).toBe(0)
            continue
          }
          expect(d, `${c.site} ${c.seasonKey}`).not.toBeNull()
          expect(d!.coverage).toBeCloseTo(c.coverage, 12)
          expect(d!.counts.complete).toBe(c.completeDays)
          expect(d!.counts.complete + d!.counts.partial).toBe(c.daysWithData)
          expect(Object.values(d!.counts).reduce((x, y) => x + y, 0)).toBe(d!.season.days)
          checked++
        }
      }
      expect(checked).toBeGreaterThan(10)
    }
  })

  it('finds the logging gap in Valley Path (Aug 5–18, 2023)', () => {
    const d = siteSeasonDays(calendar, 'Valley Path', 2023)!
    const gap = d.ranges.find((r) => r.kind === 'none' && r.start === D(2023, 8, 5))
    expect(gap).toMatchObject({ end: D(2023, 8, 18), days: 14 })
    expect(dayRangeText(gap!.start, gap!.end)).toBe('Aug 5–18, 2023')
  })

  it('lists the months before the first record and the days after the latest data', () => {
    const first = siteSeasonDays(calendar, 'Nordic Loop', 2022)!
    expect(first.ranges[0]).toMatchObject({ kind: 'none', start: D(2022, 1, 1), end: D(2022, 10, 31), days: 304, where: 'before-first' })
    const last = siteSeasonDays(calendar, 'Nordic Loop', 2025)!
    // The last download ends Jun 2, 2025 at 09:00: Jun 2 is a partial day, and Jun 3 onwards is after the latest data.
    expect(last.ranges[last.ranges.length - 1]).toMatchObject({ kind: 'partial', start: D(2025, 6, 2), hoursCovered: 9 })
    expect(last.laterFrom).toBe(D(2025, 6, 3))
  })
})
