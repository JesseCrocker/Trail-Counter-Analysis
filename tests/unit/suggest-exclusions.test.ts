import { describe, expect, it } from 'vitest'
import {
  compareExclusionSuggestions,
  findExclusionSuggestions,
  medianAndMad,
  percentileSorted,
  splitExclusionSuggestions,
  suggestExclusions,
} from '../../src/lib/suggest'
import {
  CONFIG_FORMAT,
  DAY_MS,
  DEFAULT_SITE_SETTINGS,
  HOUR_MS,
  type Bin,
  type Exclusion,
  type ProcessedData,
  type ProjectConfig,
  type SiteSeries,
} from '../../src/lib/types'

const SITE = 'Example Trail'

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
    season: { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' },
    dismissedSuggestions: [],
    ...over,
  }
}

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

/** 24 hourly bins for a day; `v` is one value for every hour, or a function of the hour. */
function hourlyDay(dayMs: number, v: number | ((h: number) => number)): Bin[] {
  return Array.from({ length: 24 }, (_, h) => ({ start: dayMs + h * HOUR_MS, hours: 1, value: typeof v === 'number' ? v : v(h) }))
}

/** Hourly bins for consecutive days starting at `first`; `v(dayIndex)` gives the per-hour value (or a function). */
function hourlyDays(first: number, n: number, v: (i: number) => number | ((h: number) => number)): Bin[] {
  const out: Bin[] = []
  for (let i = 0; i < n; i++) out.push(...hourlyDay(first + i * DAY_MS, v(i)))
  return out
}

function site(name: string, bins: Bin[], rawNames: string[] = [name]): SiteSeries {
  const sorted = bins.slice().sort((a, b) => a.start - b.start)
  return {
    site: name,
    rawNames,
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

function ex(appliesTo: Exclusion['appliesTo'], start: string, end: string): Exclusion {
  return { id: `ex_${start}`, appliesTo, start, end, source: 'manual' }
}

describe('statistics helpers', () => {
  it('median and MAD', () => {
    expect(medianAndMad([1, 2, 3, 4, 100])).toEqual({ median: 3, mad: 1 })
    expect(medianAndMad([0, 0, 48, 48])).toEqual({ median: 24, mad: 24 })
  })
  it('percentile with linear interpolation', () => {
    expect(percentileSorted([1, 2, 3, 4, 5], 0.5)).toBe(3)
    expect(percentileSorted([0, 10], 0.99)).toBeCloseTo(9.9, 10)
    const hundredAndOne = Array.from({ length: 101 }, (_, i) => i + 1)
    expect(percentileSorted(hundredAndOne, 0.99)).toBe(100)
  })
})

describe('unusual high days', () => {
  // Jan 1–31 2025: every hour 1 (day total 24), except Jan 16 where every hour is 10 (total 240).
  // Baseline for Jan 16 = 30 other days of 24 -> median 24, MAD 0 -> threshold max(120, 24, 44) = 120 -> flagged.
  // Hourly P99 = 10 (744 values, the top 24 are 10) -> spike threshold 100 -> no spikes.
  const bins = hourlyDays(day(2025, 1, 1), 31, (i) => (i === 15 ? 10 : 1))

  it('flags a complete day above max(5×median, median+10×MAD, median+20)', () => {
    const out = suggestExclusions(data(site(SITE, bins)), cfg())
    expect(out).toEqual([
      expect.objectContaining({
        id: 'anomaly:Example Trail:high-day:2025-01-16T00:00',
        site: SITE,
        kind: 'high-day',
        start: '2025-01-16T00:00',
        end: '2025-01-17T00:00',
        value: 240,
      }),
    ])
    expect(out[0].reason).toContain('240')
    expect(out[0].reason).toContain('treated as missing, not zero')
  })

  it('needs at least 14 other complete days in the baseline', () => {
    // 14 days (13 others) -> no; 15 days (14 others) -> yes.
    const thirteen = hourlyDays(day(2025, 1, 1), 14, (i) => (i === 6 ? 10 : 1))
    expect(suggestExclusions(data(site(SITE, thirteen)), cfg())).toEqual([])
    const fourteen = hourlyDays(day(2025, 1, 1), 15, (i) => (i === 6 ? 10 : 1))
    expect(suggestExclusions(data(site(SITE, fourteen)), cfg()).map((s) => s.start)).toEqual(['2025-01-07T00:00'])
  })

  it('uses only days within ±45 days (inclusive)', () => {
    // High day Mar 1 2025; 13 baseline days Mar 2–14; one more day 45 days away (Jan 15 or Apr 15) makes 14.
    const high = hourlyDay(day(2025, 3, 1), 10)
    const near = hourlyDays(day(2025, 3, 2), 13, () => 1)
    const at45Before = hourlyDay(day(2025, 1, 15), 1)
    const at46Before = hourlyDay(day(2025, 1, 14), 1)
    const at45After = hourlyDay(day(2025, 4, 15), 1)
    const at46After = hourlyDay(day(2025, 4, 16), 1)
    const starts = (b: Bin[]) => suggestExclusions(data(site(SITE, b)), cfg()).map((s) => s.start)
    expect(starts([...high, ...near, ...at45Before])).toEqual(['2025-03-01T00:00'])
    expect(starts([...high, ...near, ...at45After])).toEqual(['2025-03-01T00:00'])
    expect(starts([...high, ...near, ...at46Before])).toEqual([])
    expect(starts([...high, ...near, ...at46After])).toEqual([])
  })

  it('ignores incomplete days, both as candidates and in the baseline', () => {
    // Jan 16 has only 23 hours (each 10) -> not complete, so not a candidate.
    const partial = bins.filter((b) => b.start !== day(2025, 1, 16) + 5 * HOUR_MS)
    expect(suggestExclusions(data(site(SITE, partial)), cfg())).toEqual([])
    // 15 days where 2 of the 14 others are incomplete -> only 12 complete others -> no suggestion.
    const base = hourlyDays(day(2025, 1, 1), 15, (i) => (i === 6 ? 10 : 1))
    const twoPartial = base.filter((b) => b.start !== day(2025, 1, 1) && b.start !== day(2025, 1, 2))
    expect(suggestExclusions(data(site(SITE, twoPartial)), cfg())).toEqual([])
  })

  it('uses median + 10×MAD when the baseline is spread out', () => {
    // 14 baseline days alternating 0 and 48 (no 3 zeros in a row): median 24, MAD 24 -> threshold
    // max(120, 264, 44) = 264. Test day: 264 -> not flagged; 265 (23 hours of 11 + one of 12) -> flagged.
    const baseline = hourlyDays(day(2025, 1, 1), 14, (i) => (i % 2 === 0 ? 0 : 2))
    const at264 = hourlyDay(day(2025, 1, 15), 11)
    const at265 = hourlyDay(day(2025, 1, 15), (h) => (h === 0 ? 12 : 11))
    expect(suggestExclusions(data(site(SITE, [...baseline, ...at264])), cfg())).toEqual([])
    const out = suggestExclusions(data(site(SITE, [...baseline, ...at265])), cfg())
    expect(out.map((s) => [s.kind, s.start, s.value])).toEqual([['high-day', '2025-01-15T00:00', 265]])
  })

  it('uses median + 20 for quiet sites', () => {
    // Baseline days total 2 (one hour of 2): median 2, MAD 0 -> threshold max(10, 2, 22) = 22.
    const baseline = hourlyDays(day(2025, 1, 1), 14, () => (h: number) => (h === 12 ? 2 : 0))
    const at22 = hourlyDay(day(2025, 1, 15), (h) => (h < 22 ? 1 : 0))
    const at23 = hourlyDay(day(2025, 1, 15), (h) => (h < 23 ? 1 : 0))
    expect(suggestExclusions(data(site(SITE, [...baseline, ...at22])), cfg())).toEqual([])
    expect(suggestExclusions(data(site(SITE, [...baseline, ...at23])), cfg()).map((s) => s.value)).toEqual([23])
  })

  it('works on daily bins, with the range following the bin (start 09:00)', () => {
    // 20 daily bins of 24 starting 09:00, Jan 1–20; Jan 10 holds 240.
    const daily: Bin[] = Array.from({ length: 20 }, (_, i) => ({
      start: day(2025, 1, 1) + i * DAY_MS + 9 * HOUR_MS,
      hours: 24,
      value: i === 9 ? 240 : 24,
    }))
    const out = suggestExclusions(data(site(SITE, daily)), cfg())
    expect(out.map((s) => [s.kind, s.start, s.end, s.value])).toEqual([['high-day', '2025-01-10T09:00', '2025-01-11T09:00', 240]])
  })
})

describe('spike hours', () => {
  it('flags hours above the floor of 20 when the 99th percentile is tiny', () => {
    // 5 days = 120 hours of 0 except one hour on day 3. P99 position 119×0.99 = 117.81 -> both neighbours 0 -> P99 0.
    // Threshold max(0, 20) = 20: 20 -> no, 20.5 (a halved 41) -> yes.
    const mk = (v: number) => hourlyDays(day(2025, 1, 1), 5, (i) => (h: number) => (i === 2 && h === 9 ? v : 0))
    expect(suggestExclusions(data(site(SITE, mk(20))), cfg())).toEqual([])
    const out = suggestExclusions(data(site(SITE, mk(20.5))), cfg())
    expect(out).toEqual([
      expect.objectContaining({
        id: 'anomaly:Example Trail:spike-hour:2025-01-03T09:00',
        kind: 'spike-hour',
        start: '2025-01-03T09:00',
        end: '2025-01-03T10:00',
        value: 20.5,
      }),
    ])
    expect(out[0].reason).toContain('20.5')
    expect(out[0].reason).toContain('09:00–10:00')
    expect(out[0].reason).toContain('almost every hour has no users')
    expect(out[0].reason).toContain('treated as missing, not zero')
  })

  it('uses 10 × the 99th percentile when that is larger', () => {
    // 120 hours of 3 with one replaced: P99 = 3 -> threshold 30. 30 -> no, 31 -> yes.
    const mk = (v: number) => hourlyDays(day(2025, 1, 1), 5, (i) => (h: number) => (i === 1 && h === 17 ? v : 3))
    expect(suggestExclusions(data(site(SITE, mk(30))), cfg())).toEqual([])
    expect(suggestExclusions(data(site(SITE, mk(31))), cfg()).map((s) => s.start)).toEqual(['2025-01-02T17:00'])
  })

  it('reports only the spike when it explains a high day', () => {
    // Jan 1–31 every hour 1; Jan 16 hour 14 = 500 (day total 523). P99 = 1 -> spike threshold 20 -> spike.
    // High-day threshold 120; 523 − 500 = 23 ≤ 120 -> the day is not reported separately.
    const bins = hourlyDays(day(2025, 1, 1), 31, (i) => (h: number) => (i === 15 && h === 14 ? 500 : 1))
    const out = suggestExclusions(data(site(SITE, bins)), cfg())
    expect(out.map((s) => [s.kind, s.start, s.value])).toEqual([['spike-hour', '2025-01-16T14:00', 500]])
  })

  it('reports both when the day stays high without the spike', () => {
    // Jan 16: 23 hours of 10 + hour 14 = 500 (total 730). P99 = 10 -> spike threshold 100 -> spike.
    // 730 − 500 = 230 > 120 -> the day is reported too.
    const bins = hourlyDays(day(2025, 1, 1), 31, (i) => (h: number) => (i === 15 ? (h === 14 ? 500 : 10) : 1))
    const out = suggestExclusions(data(site(SITE, bins)), cfg())
    expect(out.map((s) => [s.kind, s.start, s.value])).toEqual([
      ['high-day', '2025-01-16T00:00', 730],
      ['spike-hour', '2025-01-16T14:00', 500],
    ])
  })

  it('does not re-raise the day when the explaining spike was dismissed', () => {
    const bins = hourlyDays(day(2025, 1, 1), 31, (i) => (h: number) => (i === 15 && h === 14 ? 500 : 1))
    const c = cfg({ dismissedSuggestions: ['anomaly:Example Trail:spike-hour:2025-01-16T14:00'] })
    expect(suggestExclusions(data(site(SITE, bins)), c)).toEqual([])
  })

  it('ignores non-hourly bins', () => {
    const daily: Bin[] = Array.from({ length: 5 }, (_, i) => ({ start: day(2025, 1, 1) + i * DAY_MS, hours: 24, value: i === 2 ? 900 : 0 }))
    expect(suggestExclusions(data(site(SITE, daily)), cfg()).filter((s) => s.kind === 'spike-hour')).toEqual([])
  })
})

describe('zero runs', () => {
  // Jan 1–31 2025 every hour 1 (24/day) except a zero run. Surrounding complete days all 24 -> median 24 ≥ 5.
  const withZeros = (zeroDays: number[]) => hourlyDays(day(2025, 1, 1), 31, (i) => (zeroDays.includes(i + 1) ? 0 : 1))

  it('flags 3 consecutive complete zero days', () => {
    const out = suggestExclusions(data(site(SITE, withZeros([10, 11, 12]))), cfg())
    expect(out).toEqual([
      expect.objectContaining({
        id: 'anomaly:Example Trail:zero-run:2025-01-10T00:00',
        kind: 'zero-run',
        start: '2025-01-10T00:00',
        end: '2025-01-13T00:00',
        value: 0,
      }),
    ])
    expect(out[0].reason).toContain('3 days in a row')
    expect(out[0].reason).toContain('treated as missing, not zero')
  })

  it('does not flag 2 zero days, and reports a long run once', () => {
    expect(suggestExclusions(data(site(SITE, withZeros([10, 11]))), cfg())).toEqual([])
    const long = suggestExclusions(data(site(SITE, withZeros([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]))), cfg())
    expect(long.map((s) => [s.start, s.end])).toEqual([['2025-01-10T00:00', '2025-01-21T00:00']])
  })

  it('needs complete, consecutive days', () => {
    // Jan 11 has only 12 hours -> breaks the run.
    const broken = withZeros([10, 11, 12, 13]).filter((b) => !(b.start >= day(2025, 1, 11) + 12 * HOUR_MS && b.start < day(2025, 1, 12)))
    expect(suggestExclusions(data(site(SITE, broken)), cfg())).toEqual([])
    // Jan 12 missing entirely -> Jan 10–11 and Jan 13 are separate runs.
    const gap = withZeros([10, 11, 13]).filter((b) => b.start < day(2025, 1, 12) || b.start >= day(2025, 1, 13))
    expect(suggestExclusions(data(site(SITE, gap)), cfg())).toEqual([])
  })

  it('needs a surrounding median of at least 5', () => {
    // Surrounding days have total 5 (one hour of 5) -> flagged; total 4 -> not.
    const mk = (v: number) =>
      hourlyDays(day(2025, 1, 1), 31, (i) => (h: number) => ([10, 11, 12].includes(i + 1) ? 0 : h === 12 ? v : 0))
    expect(suggestExclusions(data(site(SITE, mk(5))), cfg()).map((s) => s.kind)).toEqual(['zero-run'])
    expect(suggestExclusions(data(site(SITE, mk(4))), cfg())).toEqual([])
  })

  it('works on daily bins', () => {
    // 20 daily bins at 00:00: 24 users, except Jan 5–7 with 0.
    const daily: Bin[] = Array.from({ length: 20 }, (_, i) => ({ start: day(2025, 1, 1) + i * DAY_MS, hours: 24, value: i >= 4 && i <= 6 ? 0 : 24 }))
    const out = suggestExclusions(data(site(SITE, daily)), cfg())
    expect(out.map((s) => [s.kind, s.start, s.end])).toEqual([['zero-run', '2025-01-05T00:00', '2025-01-08T00:00']])
  })

  it('looks only 30 days either side of the run', () => {
    const run = hourlyDays(day(2025, 1, 10), 3, () => 0)
    const early = hourlyDays(day(2024, 12, 1), 9, () => 1) // Dec 1–9: 32–40 days before
    const at30 = hourlyDay(day(2024, 12, 11), 1) // 30 days before Jan 10
    const at31 = hourlyDay(day(2024, 12, 10), 1)
    const after30 = hourlyDay(day(2025, 2, 11), 1) // 30 days after Jan 12
    const after31 = hourlyDay(day(2025, 2, 12), 1)
    const kinds = (b: Bin[]) => suggestExclusions(data(site(SITE, b)), cfg()).map((s) => s.kind)
    expect(kinds([...early, ...run])).toEqual([])
    expect(kinds([...early, ...at31, ...run])).toEqual([])
    expect(kinds([...early, ...at30, ...run])).toEqual(['zero-run'])
    expect(kinds([...run, ...after31])).toEqual([])
    expect(kinds([...run, ...after30])).toEqual(['zero-run'])
  })
})

describe('filtering and ordering', () => {
  const highDayBins = hourlyDays(day(2025, 1, 1), 31, (i) => (i === 15 ? 10 : 1))
  const range = (start: string, end: string) => ({ start, end })

  it('omits dismissed suggestions', () => {
    const c = cfg({ dismissedSuggestions: ['anomaly:Example Trail:high-day:2025-01-16T00:00'] })
    expect(suggestExclusions(data(site(SITE, highDayBins)), c)).toEqual([])
  })

  it('keeps dismissed suggestions available as ignored ones (findExclusionSuggestions + splitExclusionSuggestions)', () => {
    // Two sites with one high day each; the Ridge Loop one is dismissed.
    const d = data(site(SITE, highDayBins), site('Ridge Loop', withHighDay(20)))
    const ridge = 'anomaly:Ridge Loop:high-day:2025-01-20T00:00'
    const example = 'anomaly:Example Trail:high-day:2025-01-16T00:00'
    const c = cfg({ dismissedSuggestions: [ridge, 'merge:A|B'] })
    const all = findExclusionSuggestions(d, c)
    // Dismissed ids aren't read: the same list with or without them.
    expect(all).toEqual(findExclusionSuggestions(d, cfg()))
    expect(all.map((s) => s.id)).toEqual([example, ridge])
    const split = splitExclusionSuggestions(all, c)
    expect(split.active.map((s) => s.id)).toEqual([example])
    expect(split.ignored.map((s) => s.id)).toEqual([ridge])
    expect(suggestExclusions(d, c)).toEqual(split.active)
    expect(splitExclusionSuggestions(all, cfg())).toEqual({ active: all, ignored: [] })
  })

  it('omits a dismissed suggestion from the ignored ones too once an exclusion covers it', () => {
    const exclusions = [ex({ kind: 'site', name: SITE }, '2025-01-16T00:00', '2025-01-17T00:00')]
    const c = cfg({ exclusions, dismissedSuggestions: ['anomaly:Example Trail:high-day:2025-01-16T00:00'] })
    expect(findExclusionSuggestions(data(site(SITE, highDayBins)), c)).toEqual([])
  })

  it('orders by site name, then start, then kind (spike hour, high day, zero run)', () => {
    const s = (siteName: string, kind: 'spike-hour' | 'high-day' | 'zero-run', start: string) => ({
      id: `anomaly:${siteName}:${kind}:${start}`,
      site: siteName,
      kind,
      start,
      end: start,
      reason: '',
      value: 0,
    })
    const list = [
      s('Ridge Loop', 'high-day', '2025-01-01T00:00'),
      s('alpine gate', 'zero-run', '2025-01-16T00:00'),
      s('alpine gate', 'high-day', '2025-01-16T00:00'),
      s('alpine gate', 'spike-hour', '2025-01-16T00:00'),
      s('alpine gate', 'spike-hour', '2025-01-02T05:00'),
    ]
    expect(list.slice().sort(compareExclusionSuggestions).map((x) => `${x.site} ${x.start} ${x.kind}`)).toEqual([
      'alpine gate 2025-01-02T05:00 spike-hour',
      'alpine gate 2025-01-16T00:00 spike-hour',
      'alpine gate 2025-01-16T00:00 high-day',
      'alpine gate 2025-01-16T00:00 zero-run',
      'Ridge Loop 2025-01-01T00:00 high-day',
    ])
  })

  it('omits suggestions fully covered by exclusions for the site, every site, or the single counter', () => {
    const cases: Exclusion[][] = [
      [ex({ kind: 'site', name: SITE }, '2025-01-16T00:00', '2025-01-17T00:00')],
      [ex({ kind: 'all' }, '2025-01-01T00:00', '2025-02-01T00:00')],
      [ex({ kind: 'all' }, '2025-01-16T00:00', '2025-01-16T12:00'), ex({ kind: 'site', name: SITE }, '2025-01-16T12:00', '2025-01-17T00:00')],
      [ex({ kind: 'counter', name: SITE }, '2025-01-16T00:00', '2025-01-17T00:00')],
    ]
    for (const exclusions of cases) {
      expect(suggestExclusions(data(site(SITE, highDayBins)), cfg({ exclusions }))).toEqual([])
    }
  })

  it('keeps suggestions that are only partly covered or covered for something else', () => {
    const cases: Exclusion[][] = [
      [ex({ kind: 'site', name: SITE }, '2025-01-16T00:00', '2025-01-16T12:00')],
      [ex({ kind: 'site', name: 'Ridge Loop' }, '2025-01-16T00:00', '2025-01-17T00:00')],
      [ex({ kind: 'site', name: SITE }, 'not a date', '2025-01-17T00:00')],
      [ex({ kind: 'site', name: SITE }, '2025-01-16T00:00', '2025-01-16T12:00'), ex({ kind: 'site', name: SITE }, '2025-01-16T13:00', '2025-01-17T00:00')],
    ]
    for (const exclusions of cases) {
      expect(suggestExclusions(data(site(SITE, highDayBins)), cfg({ exclusions })).map((s) => range(s.start, s.end))).toEqual([
        range('2025-01-16T00:00', '2025-01-17T00:00'),
      ])
    }
  })

  it('does not treat a counter exclusion as covering a combined site', () => {
    const combined = site(SITE, highDayBins, [SITE, 'Exmple Trail'])
    const exclusions = [ex({ kind: 'counter', name: SITE }, '2025-01-16T00:00', '2025-01-17T00:00')]
    expect(suggestExclusions(data(combined), cfg({ exclusions }))).toHaveLength(1)
  })

  it('sorts by site name, then start', () => {
    const a = site('Ridge Loop', withHighDay(20))
    const b = site('Alpine Gate', withHighDay(5))
    const out = suggestExclusions(data(a, b), cfg())
    expect(out.map((s) => s.id)).toEqual([
      'anomaly:Alpine Gate:high-day:2025-01-05T00:00',
      'anomaly:Ridge Loop:high-day:2025-01-20T00:00',
    ])
  })

  it('returns nothing for empty sites', () => {
    expect(suggestExclusions(data(site(SITE, [])), cfg())).toEqual([])
  })
})

function withHighDay(dayOfMonth: number): Bin[] {
  return hourlyDays(day(2025, 1, 1), 31, (i) => (i + 1 === dayOfMonth ? 10 : 1))
}
