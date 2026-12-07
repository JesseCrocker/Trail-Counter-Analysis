/**
 * Pipeline tests for SPEC §5 steps 5–7: exclusions (overlap rule, all/site/counter), combining distinct devices in
 * one site ('one' / 'sum' with the coverage rule), halving, and 'gap' issues.
 * Expected values are worked out by hand from the inputs (see the comments).
 */
import { describe, expect, it } from 'vitest'
import { processData } from '../../src/lib/process'
import type { Exclusion, ProjectConfig, QualityIssue, SiteSettings } from '../../src/lib/types'
import { H, cfg, file, hours, log, series, t, total } from './process-fixtures'

const FEB1 = t(2025, 2, 1)
const JAN1 = t(2025, 1, 1)
const byKind = (issues: QualityIssue[], kind: QualityIssue['kind']) => issues.filter((i) => i.kind === kind)
let exSeq = 0
const ex = (appliesTo: Exclusion['appliesTo'], start: string, end: string): Exclusion => ({ id: `ex_${exSeq++}`, appliesTo, start, end })
const settings = (o: Partial<SiteSettings>): SiteSettings => ({ halve: false, includeInAll: true, deviceOverlap: 'one', ...o })

describe('exclusions', () => {
  // "Example Trail": hourly Feb 1 00:00 … Feb 3 23:00 (72 bins), value = hour index (0..71).
  const trail = () => file('f1', [log(0, { bins: hours(FEB1, 72, (i) => i) })])
  const run = (exclusions: Exclusion[], extra: Partial<ProjectConfig> = {}) => processData([trail()], cfg({ exclusions, ...extra }))

  it('removes overlapping bins, keeps them in `excluded`, and respects the half-open end', () => {
    const out = run([ex({ kind: 'all' }, '2025-02-02T00:00', '2025-02-02T06:00')])
    const s = out.sites[0]
    // Hours 24..29 are excluded; hour 23 (ends exactly at the start) and hour 30 (starts exactly at the end) are kept.
    expect(s.excluded.map((b) => b.value)).toEqual([24, 25, 26, 27, 28, 29])
    expect(s.excluded.map((b) => b.start)).toEqual([0, 1, 2, 3, 4, 5].map((i) => t(2025, 2, 2, i)))
    expect(s.bins).toHaveLength(66)
    expect(s.bins.find((b) => b.start === t(2025, 2, 1, 23))?.value).toBe(23)
    expect(s.bins.find((b) => b.start === t(2025, 2, 2, 6))?.value).toBe(30)
    expect(total(s.bins) + total(s.excluded)).toBe((71 * 72) / 2)
    expect(out.issues).toEqual([]) // an excluded span is not a "gap"
  })

  it('applies site exclusions only to that site', () => {
    expect(run([ex({ kind: 'site', name: 'Ridge Loop' }, '2025-02-01T00:00', '2025-02-04T00:00')]).sites[0].excluded).toEqual([])
    const out = run([ex({ kind: 'site', name: 'Example Trail' }, '2025-02-03T22:00', '2025-02-05T00:00')])
    expect(out.sites[0].excluded.map((b) => b.value)).toEqual([70, 71])
  })

  it('applies site exclusions by final site name after aliasing', () => {
    const out = run([ex({ kind: 'site', name: 'Main Trail' }, '2025-02-01T00:00', '2025-02-01T02:00')], { siteAliases: { 'Example Trail': 'Main Trail' } })
    expect(out.sites[0].site).toBe('Main Trail')
    expect(out.sites[0].excluded.map((b) => b.value)).toEqual([0, 1])
  })

  it('merges overlapping exclusions without double removal', () => {
    const out = run([
      ex({ kind: 'all' }, '2025-02-01T00:00', '2025-02-01T05:00'),
      ex({ kind: 'site', name: 'Example Trail' }, '2025-02-01T03:00', '2025-02-01T08:00'),
      ex({ kind: 'counter', name: 'Example Trail' }, '2025-02-01T08:00', '2025-02-01T09:00'),
    ])
    expect(out.sites[0].excluded.map((b) => b.value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(out.sites[0].bins).toHaveLength(63)
  })

  it('ignores an exclusion with invalid dates and says so', () => {
    const out = run([{ id: 'bad', appliesTo: { kind: 'all' }, start: '2025-02-02T00:30', end: '2025-02-03T00:00', reason: 'Typo' }])
    expect(out.sites[0].excluded).toEqual([])
    const o = byKind(out.issues, 'other')
    expect(o).toHaveLength(1)
    expect(o[0].message).toMatch(/"Typo".*ignored/)
  })

  it('a site whose data is all excluded still appears, with every bin in `excluded`', () => {
    const out = run([ex({ kind: 'all' }, '2025-01-01T00:00', '2025-03-01T00:00')])
    expect(out.sites).toHaveLength(1)
    expect(out.sites[0].bins).toEqual([])
    expect(out.sites[0].excluded).toHaveLength(72)
    expect(out.sites[0].hasHourly).toBe(true)
  })

  describe('daily bins', () => {
    // "Valley Path": daily Mar 1..Mar 5 = 10, 20, 30, 40, 50.
    const valley = () => file('v', [log(0, { rawName: 'Valley Path', binHours: 24, bins: series(t(2025, 3, 1), [10, 20, 30, 40, 50], 24) })])
    const excludedValues = (start: string, end: string) =>
      processData([valley()], cfg({ exclusions: [ex({ kind: 'site', name: 'Valley Path' }, start, end)] })).sites[0].excluded.map((b) => b.value)

    it('excludes a whole daily bin when one hour of it is excluded', () => {
      expect(excludedValues('2025-03-03T12:00', '2025-03-03T13:00')).toEqual([30])
    })
    it('excludes both days for a range crossing midnight', () => {
      expect(excludedValues('2025-03-02T23:00', '2025-03-03T01:00')).toEqual([20, 30])
    })
    it('does not touch the next day when the range ends at midnight', () => {
      expect(excludedValues('2025-03-03T23:00', '2025-03-04T00:00')).toEqual([30])
    })
    it('does not touch the previous day when the range starts at midnight', () => {
      expect(excludedValues('2025-03-05T00:00', '2025-03-05T01:00')).toEqual([50])
      expect(excludedValues('2025-03-04T00:00', '2025-03-06T00:00')).toEqual([40, 50])
    })
  })

  describe('counter exclusions in a combined site', () => {
    // "Example Trail" (AB12CD): Jan 1 00:00–09:00 = 10 each. "Exmple Trail" (CD34EF): Jan 1 10:00–19:00 = 1 each.
    const files = () => [
      file('f1', [
        log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 10, 10) }),
        log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', bins: hours(JAN1 + 10 * H, 10, 1) }),
      ]),
    ]
    const aliases = { 'Exmple Trail': 'Example Trail' }

    it('removes only that counter’s bins', () => {
      const out = processData(files(), cfg({ siteAliases: aliases, exclusions: [ex({ kind: 'counter', name: 'Exmple Trail' }, '2025-01-01T00:00', '2025-01-02T00:00')] }))
      expect(out.sites[0].bins).toHaveLength(10)
      expect(total(out.sites[0].bins)).toBe(100)
      expect(out.sites[0].excluded).toHaveLength(10)
      expect(total(out.sites[0].excluded)).toBe(10)
    })

    it('a site exclusion removes both counters’ bins', () => {
      const out = processData(files(), cfg({ siteAliases: aliases, exclusions: [ex({ kind: 'site', name: 'Example Trail' }, '2025-01-01T08:00', '2025-01-01T12:00')] }))
      expect(out.sites[0].excluded.map((b) => b.value)).toEqual([10, 10, 1, 1])
    })
  })
})

describe('combining distinct counters in one site', () => {
  // AB12CD ("Example Trail"): hours 0..9 = 10 each. CD34EF ("Exmple Trail"): hours 5, 7, 8 = 1 each (hole at 6).
  // Spans: AB12CD [00:00, 10:00), CD34EF [05:00, 09:00). Both have bins at hours 5, 7, 8 → 3 overlap hours.
  const files = () => [
    file('f1', [log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 10, 10) })]),
    file('f2', [log(0, { rawName: 'Exmple Trail', serial: 'CD34EF', bins: [5, 7, 8].map((h) => ({ start: JAN1 + h * H, count: 1, line: 1 })) })]),
  ]
  const config = (o: Partial<SiteSettings>, extra: Partial<ProjectConfig> = {}) =>
    cfg({ siteAliases: { 'Exmple Trail': 'Example Trail' }, sites: { 'Example Trail': settings(o) }, ...extra })

  it("'one' uses the counter with the most bins", () => {
    const out = processData(files(), config({ deviceOverlap: 'one' }))
    const s = out.sites[0]
    expect(s.devices).toEqual(['AB12CD', 'CD34EF'])
    expect(s.rawNames).toEqual(['Example Trail', 'Exmple Trail'])
    expect(s.bins).toEqual(hours(JAN1, 10, 10).map((b) => ({ start: b.start, hours: 1, value: 10 })))
    expect(s.deviceOverlapHours).toBe(3)
    const o = byKind(out.issues, 'device-overlap')
    expect(o).toHaveLength(1)
    expect(o[0]).toMatchObject({ level: 'warning', site: 'Example Trail', count: 3 })
    expect(o[0].message).toMatch(/^3 hours where two counters overlap at site "Example Trail"/)
    expect(o[0].message).toMatch(/AB12CD/)
    expect(byKind(out.issues, 'device-overlap-gap')).toEqual([])
  })

  it("'sum' adds counts where every active counter has data and drops partial hours", () => {
    const out = processData(files(), config({ deviceOverlap: 'sum' }))
    const s = out.sites[0]
    // Hours 0–4: only AB12CD's span → 10. Hour 5: 11. Hour 6: inside CD34EF's span with no bin → dropped.
    // Hours 7, 8: 11. Hour 9: outside CD34EF's span (it ends at 09:00) → 10.
    expect(s.bins.map((b) => [(b.start - JAN1) / H, b.value])).toEqual([
      [0, 10],
      [1, 10],
      [2, 10],
      [3, 10],
      [4, 10],
      [5, 11],
      [7, 11],
      [8, 11],
      [9, 10],
    ])
    expect(total(s.bins)).toBe(93)
    expect(s.deviceOverlapHours).toBe(3)
    expect(byKind(out.issues, 'device-overlap')[0]).toMatchObject({ level: 'info', count: 3 })
    const gap = byKind(out.issues, 'device-overlap-gap')
    expect(gap).toHaveLength(1)
    expect(gap[0]).toMatchObject({ level: 'warning', site: 'Example Trail', count: 1, from: JAN1 + 6 * H, to: JAN1 + 7 * H })
    expect(gap[0].message).toMatch(/treated as missing, not zero/)
  })

  it('halves after summing, keeping fractions', () => {
    const out = processData(files(), config({ deviceOverlap: 'sum', halve: true }))
    expect(out.sites[0].bins.find((b) => b.start === JAN1 + 5 * H)?.value).toBe(5.5)
    expect(total(out.sites[0].bins)).toBe(46.5)
  })

  it("'one' breaks a tie in bin count by the smaller device key", () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'ZZ99XX', bins: hours(JAN1, 3, 5) }),
      log(1, { rawName: 'Exmple Trail', serial: 'AB12CD', bins: hours(JAN1, 3, 7) }),
    ])
    const out = processData([f], config({ deviceOverlap: 'one' }))
    expect(out.sites[0].bins.map((b) => b.value)).toEqual([7, 7, 7])
    expect(out.sites[0].devices).toEqual(['AB12CD', 'ZZ99XX'])
  })

  it("'one' fills hours the main counter lacks from the other counter", () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 10, 10) }),
      log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', bins: hours(JAN1 + 8 * H, 7, 1) }),
    ])
    const out = processData([f], config({ deviceOverlap: 'one' }))
    // Hours 0–9 from AB12CD (10), hours 10–14 from CD34EF (1).
    expect(out.sites[0].bins.map((b) => b.value)).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 1, 1, 1, 1, 1])
    expect(out.sites[0].deviceOverlapHours).toBe(2)
  })

  describe('with a counter exclusion on the main counter', () => {
    // AB12CD: hours 0..9 = 10. CD34EF: hours 0..4 = 1. AB12CD's hours 0–1 are excluded.
    const f = () =>
      file('f1', [
        log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 10, 10) }),
        log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', bins: hours(JAN1, 5, 1) }),
      ])
    const exclusions = [ex({ kind: 'counter', name: 'Example Trail' }, '2025-01-01T00:00', '2025-01-01T02:00')]

    it("'one' lets the other counter stand in for the excluded hours", () => {
      const out = processData([f()], config({ deviceOverlap: 'one' }, { exclusions }))
      const s = out.sites[0]
      expect(s.bins.map((b) => b.value)).toEqual([1, 1, 10, 10, 10, 10, 10, 10, 10, 10])
      expect(total(s.bins)).toBe(82)
      expect(s.excluded).toEqual([
        { start: JAN1, hours: 1, value: 10 },
        { start: JAN1 + H, hours: 1, value: 10 },
      ])
      expect(s.deviceOverlapHours).toBe(5) // measured before exclusions
    })

    it("'sum' treats the excluded hours as missing (spans are measured before exclusions)", () => {
      const out = processData([f()], config({ deviceOverlap: 'sum' }, { exclusions }))
      const s = out.sites[0]
      // Hours 0–1: only CD34EF kept, but AB12CD's span covers them → dropped. Hours 2–4: 11. Hours 5–9: 10.
      expect(s.bins.map((b) => [(b.start - JAN1) / H, b.value])).toEqual([
        [2, 11],
        [3, 11],
        [4, 11],
        [5, 10],
        [6, 10],
        [7, 10],
        [8, 10],
        [9, 10],
      ])
      expect(total(s.bins)).toBe(83)
      expect(s.excluded.map((b) => b.value)).toEqual([10, 10])
      expect(byKind(out.issues, 'device-overlap-gap')[0]).toMatchObject({ count: 2, from: JAN1, to: JAN1 + 2 * H })
    })
  })

  it("'sum' with a site exclusion combines the excluded bins too", () => {
    const out = processData(files(), config({ deviceOverlap: 'sum' }, { exclusions: [ex({ kind: 'site', name: 'Example Trail' }, '2025-01-01T05:00', '2025-01-01T06:00')] }))
    expect(out.sites[0].excluded).toEqual([{ start: JAN1 + 5 * H, hours: 1, value: 11 }])
    expect(out.sites[0].bins.some((b) => b.start === JAN1 + 5 * H)).toBe(false)
  })

  it('serial-less and serial counters in the same site are distinct devices', () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: null, bins: hours(JAN1, 4, 2) }),
      log(1, { rawName: 'Exmple Trail', serial: 'AB12CD', bins: hours(JAN1, 2, 3) }),
    ])
    const out = processData([f], config({ deviceOverlap: 'sum' }))
    expect(out.sites[0].devices).toEqual(['AB12CD', 'name:Example Trail'])
    // AB12CD's span is hours 0–1, so hours 2–3 are the serial-less counter alone.
    expect(out.sites[0].bins.map((b) => b.value)).toEqual([5, 5, 2, 2])
  })

  it('no overlap means no overlap issue, whatever the policy', () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 5, 1) }),
      log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', bins: hours(JAN1 + 5 * H, 5, 1) }),
    ])
    for (const deviceOverlap of ['one', 'sum'] as const) {
      const out = processData([f], config({ deviceOverlap }))
      expect(out.sites[0].bins).toHaveLength(10)
      expect(out.sites[0].deviceOverlapHours).toBe(0)
      expect(out.issues).toEqual([])
    }
  })

  describe('mixed bin widths across counters', () => {
    // AB12CD hourly: Jan 5 00:00–23:00 and Jan 6 00:00–11:00, 2 each (36 bins). CD34EF daily: Jan 5 = 100, Jan 6 = 50.
    const JAN5 = t(2025, 1, 5)
    const JAN6 = t(2025, 1, 6)
    const mixed = (hourly = hours(JAN5, 36, 2)) => [
      file('f1', [
        log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hourly }),
        log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', binHours: 24, bins: series(JAN5, [100, 50], 24) }),
      ]),
    ]

    it("'sum' combines a daily bin with the other counter's hourly bins into one daily bin", () => {
      const out = processData(mixed(), config({ deviceOverlap: 'sum' }))
      // Jan 5: 24 × 2 + 100 = 148. Jan 6: AB12CD's span ends at 12:00, and it has all 12 of those hours → 24 + 50 = 74.
      expect(out.sites[0].bins).toEqual([
        { start: JAN5, hours: 24, value: 148 },
        { start: JAN6, hours: 24, value: 74 },
      ])
      expect(out.sites[0].deviceOverlapHours).toBe(36)
      expect([out.sites[0].hasHourly, out.sites[0].hasCoarse]).toEqual([false, true])
    })

    it("'sum' drops a day when the hourly counter is missing an hour of it", () => {
      const hourly = hours(JAN5, 36, 2).filter((b) => b.start !== JAN5 + 10 * H)
      const out = processData(mixed(hourly), config({ deviceOverlap: 'sum' }))
      expect(out.sites[0].bins).toEqual([{ start: JAN6, hours: 24, value: 74 }])
      expect(byKind(out.issues, 'device-overlap-gap')[0]).toMatchObject({ count: 24, from: JAN5, to: JAN6 })
    })

    it("'one' keeps the main counter's hourly bins and drops the overlapping daily bins", () => {
      const out = processData(mixed(), config({ deviceOverlap: 'one' }))
      // AB12CD has 36 bins vs 2 → main counter. Both daily bins overlap its hours → dropped.
      expect(out.sites[0].bins).toHaveLength(36)
      expect(total(out.sites[0].bins)).toBe(72)
      expect([out.sites[0].hasHourly, out.sites[0].hasCoarse]).toEqual([true, false])
    })

    it("'one' with the daily counter as main counter keeps its days and the hourly bins outside them", () => {
      // CD34EF now has more bins: daily Jan 1–Jan 10 (10 bins). AB12CD: 6 hourly bins on Jan 5 and 3 on Jan 11.
      const f = file('f1', [
        log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: [...hours(JAN5, 6, 2), ...hours(t(2025, 1, 11), 3, 2)] }),
        log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', binHours: 24, bins: series(JAN1, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5], 24) }),
      ])
      const out = processData([f], config({ deviceOverlap: 'one' }))
      expect(out.sites[0].bins).toHaveLength(13) // 10 daily + 3 hourly on Jan 11
      expect(total(out.sites[0].bins)).toBe(56) // 50 + 6
      expect(out.sites[0].deviceOverlapHours).toBe(6)
    })
  })
})

describe('halving', () => {
  it('multiplies kept and excluded values by 0.5 and keeps fractions', () => {
    const f = file('f1', [log(0, { bins: series(JAN1, [3, 5, 1, 0]) })])
    const out = processData(
      [f],
      cfg({
        sites: { 'Example Trail': settings({ halve: true }) },
        exclusions: [ex({ kind: 'all' }, '2025-01-01T01:00', '2025-01-01T02:00')],
      }),
    )
    expect(out.sites[0].settings.halve).toBe(true)
    expect(out.sites[0].bins.map((b) => b.value)).toEqual([1.5, 0.5, 0])
    expect(out.sites[0].excluded.map((b) => b.value)).toEqual([2.5])
    // RawNameInfo totals are raw counts, before halving and exclusions.
    expect(out.rawNames[0].rawTotal).toBe(9)
  })

  it('does not halve other sites', () => {
    const f = file('f1', [log(0, { bins: series(JAN1, [3]) }), log(1, { rawName: 'Ridge Loop', serial: 'S2', bins: series(JAN1, [3]) })])
    const out = processData([f], cfg({ sites: { 'Ridge Loop': settings({ halve: true }) } }))
    expect(out.sites.map((s) => [s.site, s.bins[0].value])).toEqual([
      ['Example Trail', 3],
      ['Ridge Loop', 1.5],
    ])
  })
})

describe('gap issues', () => {
  it('reports hourly gaps longer than one day, not those of exactly one day', () => {
    // Bins: Jan 1 00–09 (ends 10:00); Jan 2 11:00–12:00 (gap 25 h); then Jan 3 13:00 (gap exactly 24 h after 13:00).
    const bins = [...hours(JAN1, 10), ...hours(t(2025, 1, 2, 11), 2), ...hours(t(2025, 1, 3, 13), 1)]
    const out = processData([file('f1', [log(0, { bins })])], cfg())
    const gaps = byKind(out.issues, 'gap')
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ level: 'info', site: 'Example Trail', from: t(2025, 1, 1, 10), to: t(2025, 1, 2, 11), count: 25 })
    expect(gaps[0].message).toBe('No data at "Example Trail" from Jan 1, 2025 10:00 to Jan 2, 2025 11:00 (1 day 1 hour) — treated as missing, not zero.')
  })

  it('reports daily gaps of two or more missing days', () => {
    // Mar 1, 2, (3 missing), 4, (5, 6 missing), 7.
    const bins = [1, 2, 4, 7].map((d) => ({ start: t(2025, 3, d), count: 5, line: d }))
    const out = processData([file('f1', [log(0, { binHours: 24, bins })])], cfg())
    const gaps = byKind(out.issues, 'gap')
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ from: t(2025, 3, 5), to: t(2025, 3, 7), count: 48 })
    // Missing days are named inclusively: Mar 5 and Mar 6.
    expect(gaps[0].message).toBe('No data at "Example Trail" from Mar 5, 2025 to Mar 6, 2025 (2 days) — treated as missing, not zero.')
  })

  it('looks at every counter of a site together', () => {
    // AB12CD covers Jan 1–2 and Jan 6–7 (a 3-day hole on its own); CD34EF covers Jan 3–5. Together: no gap.
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: [...hours(JAN1, 48), ...hours(t(2025, 1, 6), 48)] }),
      log(1, { rawName: 'Exmple Trail', serial: 'CD34EF', bins: hours(t(2025, 1, 3), 72) }),
    ])
    expect(byKind(processData([f], cfg({ siteAliases: { 'Exmple Trail': 'Example Trail' } })).issues, 'gap')).toEqual([])
    // Without the alias they are two sites and AB12CD's site has the 3-day gap.
    const gaps = byKind(processData([f], cfg()).issues, 'gap')
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ site: 'Example Trail', from: t(2025, 1, 3), to: t(2025, 1, 6), count: 72 })
  })
})
