/**
 * Pipeline tests for SPEC §5 steps 1–4 and 8: canonical input, device keys, device-level dedupe (value and name
 * rules), FileStats, quarantine/empty/parse issue reporting, RawNameInfo and output ordering.
 * Expected values are worked out by hand from the inputs (see the comments).
 */
import { describe, expect, it } from 'vitest'
import { processData } from '../../src/lib/process'
import type { ParseIssue, QualityIssue } from '../../src/lib/types'
import { D, H, cfg, file, hours, log, series, t, total } from './process-fixtures'

const JAN1 = t(2025, 1, 1)
const FEB1 = t(2025, 2, 1)
const MAR1 = t(2025, 3, 1)

const byKind = (issues: QualityIssue[], kind: QualityIssue['kind']) => issues.filter((i) => i.kind === kind)

describe('processData: single log', () => {
  it('passes one hourly log through unchanged', () => {
    const f = file('f1', [log(0, { bins: series(JAN1, [1, 2, 3, 4, 5, 6]), downloadedAt: t(2025, 1, 2) })])
    const out = processData([f], cfg())
    expect(out.issues).toEqual([])
    expect(out.sites).toEqual([
      {
        site: 'Example Trail',
        rawNames: ['Example Trail'],
        devices: ['AB12CD'],
        settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
        bins: [1, 2, 3, 4, 5, 6].map((v, i) => ({ start: JAN1 + i * H, hours: 1, value: v })),
        excluded: [],
        deviceOverlapHours: 0,
        hasHourly: true,
        hasCoarse: false,
      },
    ])
    expect(out.rawNames).toEqual([
      {
        rawName: 'Example Trail',
        site: 'Example Trail',
        serials: ['AB12CD'],
        fileIds: ['f1'],
        first: JAN1,
        last: JAN1 + 5 * H,
        binCount: 6,
        rawTotal: 21,
        binHours: [1],
      },
    ])
    expect(out.fileStats).toEqual([
      {
        fileId: 'f1',
        bins: 6,
        newBins: 6,
        duplicateBins: 0,
        conflictBins: 0,
        quarantinedBins: 0,
        counters: [{ rawName: 'Example Trail', serial: 'AB12CD', first: JAN1, last: JAN1 + 5 * H, bins: 6 }],
      },
    ])
  })

  it('returns empty output for no files', () => {
    expect(processData([], cfg())).toEqual({ sites: [], rawNames: [], fileStats: [], issues: [] })
  })
})

describe('processData: re-downloads and conflicts', () => {
  it('counts identical overlapping bins from a re-download as already loaded, not twice', () => {
    // f1: hours 0..9 = 1..10. f2: hours 0..14 = 1..15 → hours 0..9 identical.
    const f1 = file('f1', [log(0, { bins: series(JAN1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { bins: series(JAN1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    expect(out.sites).toHaveLength(1)
    expect(out.sites[0].bins).toHaveLength(15)
    expect(total(out.sites[0].bins)).toBe(120) // 1 + … + 15
    expect(out.fileStats.map((s) => [s.bins, s.newBins, s.duplicateBins, s.conflictBins])).toEqual([
      [10, 10, 0, 0],
      [15, 5, 10, 0],
    ])
    expect(out.issues).toEqual([])
    expect(out.rawNames[0]).toMatchObject({ binCount: 15, rawTotal: 120, fileIds: ['f1', 'f2'] })
  })

  it('keeps the value from the latest download, whatever the file order', () => {
    // f1 (downloaded Mar 1): hours 0..9 = 10. f2 (downloaded Feb 1): hours 0..14 = 10, except hour 3 = 99, hour 12 = 7.
    const counts2 = Array.from({ length: 15 }, (_, i) => (i === 3 ? 99 : i === 12 ? 7 : 10))
    const f1 = file('f1', [log(0, { bins: hours(JAN1, 10, 10), downloadedAt: MAR1 })])
    const f2 = file('f2', [log(0, { bins: series(JAN1, counts2), downloadedAt: FEB1 })])
    const out = processData([f1, f2], cfg())
    const bins = out.sites[0].bins
    expect(bins).toHaveLength(15)
    expect(bins[3].value).toBe(10) // f1 is the newer download
    expect(bins[12].value).toBe(7) // only in f2
    expect(total(bins)).toBe(147) // 14 × 10 + 7
    expect(out.fileStats[1]).toMatchObject({ bins: 15, newBins: 5, duplicateBins: 9, conflictBins: 1 })
    const conflicts = byKind(out.issues, 'dedupe-conflict')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ level: 'warning', count: 1, from: JAN1 + 3 * H, to: JAN1 + 3 * H, site: 'Example Trail', rawName: 'Example Trail' })
    expect(conflicts[0].message).toMatch(/1 hour /)
    expect(conflicts[0].message).toMatch(/most recent download/)
    expect(conflicts[0].message).toMatch(/AB12CD/)

    // Swap the download times: now f2's 99 wins.
    const g1 = file('f1', [log(0, { bins: hours(JAN1, 10, 10), downloadedAt: FEB1 })])
    const g2 = file('f2', [log(0, { bins: series(JAN1, counts2), downloadedAt: MAR1 })])
    const out2 = processData([g1, g2], cfg())
    expect(out2.sites[0].bins[3].value).toBe(99)
    expect(total(out2.sites[0].bins)).toBe(236) // 147 - 10 + 99
  })

  it('breaks download-time ties by later file in canonical order, then higher log index', () => {
    const a = file('a', [log(0, { bins: series(JAN1, [1]), downloadedAt: FEB1 })])
    const b = file('b', [log(0, { bins: series(JAN1, [2]), downloadedAt: FEB1 })])
    expect(processData([a, b], cfg()).sites[0].bins[0].value).toBe(2)
    expect(processData([b, a], cfg()).sites[0].bins[0].value).toBe(1)
    // Same file, two logs of the same counter with the same download time: higher log index wins.
    const same = file('s', [log(0, { bins: series(JAN1, [5]), downloadedAt: FEB1 }), log(1, { bins: series(JAN1, [6]), downloadedAt: FEB1 })])
    expect(processData([same], cfg()).sites[0].bins[0].value).toBe(6)
    // Logs given out of index order inside the file are still ranked by index.
    const shuffled = file('s', [log(1, { bins: series(JAN1, [6]), downloadedAt: FEB1 }), log(0, { bins: series(JAN1, [5]), downloadedAt: FEB1 })])
    expect(processData([shuffled], cfg()).sites[0].bins[0].value).toBe(6)
  })

  it('treats a missing download time as the least trusted for values', () => {
    const sane = file('sane', [log(0, { bins: series(JAN1, [1]), downloadedAt: FEB1 })])
    const unknown = file('unknown', [log(0, { bins: series(JAN1, [2]), downloadedAt: null })])
    // The unknown-time file comes later in canonical order but must not override a sane download.
    expect(processData([sane, unknown], cfg()).sites[0].bins[0].value).toBe(1)
    expect(processData([unknown, sane], cfg()).sites[0].bins[0].value).toBe(1)
    // A pre-2005 (not sane) time counts as unknown too.
    const insane = file('insane', [log(0, { bins: series(JAN1, [3]), downloadedAt: t(2000, 1, 1) })])
    expect(processData([sane, insane], cfg()).sites[0].bins[0].value).toBe(1)
    // Both unknown: later file wins.
    const u1 = file('u1', [log(0, { bins: series(JAN1, [7]), downloadedAt: null })])
    const u2 = file('u2', [log(0, { bins: series(JAN1, [8]), downloadedAt: null })])
    expect(processData([u1, u2], cfg()).sites[0].bins[0].value).toBe(8)
  })

  it('classifies a bin as duplicate when it matches any earlier value', () => {
    // Values 5 (Jan), 6 (Feb), 6 (Mar) for the same hour: f2 conflicts, f3 duplicates f2. Latest (6) is kept.
    const f1 = file('f1', [log(0, { bins: series(JAN1, [5]), downloadedAt: t(2025, 1, 15) })])
    const f2 = file('f2', [log(0, { bins: series(JAN1, [6]), downloadedAt: FEB1 })])
    const f3 = file('f3', [log(0, { bins: series(JAN1, [6]), downloadedAt: MAR1 })])
    const out = processData([f1, f2, f3], cfg())
    expect(out.fileStats.map((s) => [s.newBins, s.duplicateBins, s.conflictBins])).toEqual([
      [1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ])
    expect(out.sites[0].bins).toEqual([{ start: JAN1, hours: 1, value: 6 }])
    expect(byKind(out.issues, 'dedupe-conflict')[0].count).toBe(1)
  })

  it('groups conflicts per device', () => {
    const mk = (serial: string, name: string, v: number, dl: number) =>
      log(0, { rawName: name, serial, bins: series(JAN1, [v, v, v]), downloadedAt: dl })
    const f1 = file('f1', [mk('AB12CD', 'Example Trail', 1, FEB1), { ...mk('CD34EF', 'Ridge Loop', 1, FEB1), index: 1 }])
    const f2 = file('f2', [mk('AB12CD', 'Example Trail', 2, MAR1), { ...mk('CD34EF', 'Ridge Loop', 3, MAR1), index: 1 }])
    const conflicts = byKind(processData([f1, f2], cfg()).issues, 'dedupe-conflict')
    expect(conflicts.map((c) => [c.rawName, c.count])).toEqual([
      ['Example Trail', 3],
      ['Ridge Loop', 3],
    ])
  })

  it('processes a file with the same id only once', () => {
    const f1 = file('same', [log(0, { bins: hours(JAN1, 5, 2), issues: [issue('clock-offset', 0)] })], { name: 'first.TXT' })
    const copy = file('same', [log(0, { bins: hours(JAN1, 5, 2), issues: [issue('clock-offset', 0)] })], { name: 'copy of first.TXT' })
    const out = processData([f1, copy], cfg())
    expect(out.fileStats).toHaveLength(1)
    expect(out.fileStats[0]).toMatchObject({ fileId: 'same', newBins: 5, duplicateBins: 0 })
    expect(total(out.sites[0].bins)).toBe(10)
    const dup = byKind(out.issues, 'duplicate-file')
    expect(dup).toHaveLength(1)
    expect(dup[0]).toMatchObject({ level: 'info', fileId: 'same', fileName: 'copy of first.TXT' })
    expect(dup[0].message).toMatch(/"copy of first\.TXT".*"first\.TXT".*only used once/)
    expect(byKind(out.issues, 'parse')).toHaveLength(1)
  })

  it('skips unrecognised files with a plain-language issue', () => {
    const junk = file('junk', [], { name: 'notes.txt', recognised: false, issues: [issue('not-recognised', undefined, 'error')] })
    const good = file('good', [log(0, { bins: hours(JAN1, 2) })])
    const out = processData([junk, good], cfg())
    expect(out.fileStats.map((s) => s.fileId)).toEqual(['good'])
    expect(out.issues).toEqual([{ kind: 'rejected-file', level: 'error', message: `"notes.txt" isn't a recognised counter file, so it was not used.`, fileId: 'junk', fileName: 'notes.txt' }])
  })
})

describe('processData: name rule (renamed counters)', () => {
  // Same serial, renamed between two downloads that were not erased:
  // f1 "Ridge" downloaded Feb 1 holds hours 0..47; f2 "Ridge Loop" downloaded Mar 1 holds hours 0..71.
  const f1 = (dl: number | null = FEB1) => file('f1', [log(0, { rawName: 'Ridge', serial: 'CD34EF', bins: hours(JAN1, 48, 2), downloadedAt: dl })])
  const f2 = (dl: number | null = MAR1) => file('f2', [log(0, { rawName: 'Ridge Loop', serial: 'CD34EF', bins: hours(JAN1, 72, 2), downloadedAt: dl })])

  it('names each bin after the earliest download that contains it, so nothing is double counted', () => {
    const out = processData([f1(), f2()], cfg())
    expect(out.sites.map((s) => [s.site, s.bins.length, total(s.bins)])).toEqual([
      ['Ridge', 48, 96],
      ['Ridge Loop', 24, 48],
    ])
    expect(out.sites[1].bins[0].start).toBe(JAN1 + 48 * H)
    expect(out.rawNames.map((r) => [r.rawName, r.binCount, r.first, r.last, r.serials])).toEqual([
      ['Ridge', 48, JAN1, JAN1 + 47 * H, ['CD34EF']],
      ['Ridge Loop', 24, JAN1 + 48 * H, JAN1 + 71 * H, ['CD34EF']],
    ])
    expect(out.fileStats[1]).toMatchObject({ newBins: 24, duplicateBins: 48, conflictBins: 0 })
    expect(out.issues).toEqual([])
  })

  it('is independent of canonical file order', () => {
    const out = processData([f2(), f1()], cfg())
    expect(out.sites.map((s) => [s.site, s.bins.length])).toEqual([
      ['Ridge', 48],
      ['Ridge Loop', 24],
    ])
  })

  it('combined with an alias gives one site with every hour once', () => {
    const out = processData([f1(), f2()], cfg({ siteAliases: { 'Ridge Loop': 'Ridge' } }))
    expect(out.sites).toHaveLength(1)
    expect(out.sites[0]).toMatchObject({ site: 'Ridge', rawNames: ['Ridge', 'Ridge Loop'], devices: ['CD34EF'], deviceOverlapHours: 0 })
    expect(out.sites[0].bins).toHaveLength(72)
    expect(total(out.sites[0].bins)).toBe(144)
  })

  it('a log without a sane download time never names a bin another log holds', () => {
    const out = processData([f1(null), f2()], cfg())
    expect(out.sites.map((s) => [s.site, s.bins.length])).toEqual([['Ridge Loop', 72]])
    const ridge = out.rawNames.find((r) => r.rawName === 'Ridge')!
    expect(ridge).toMatchObject({ binCount: 0, first: null, last: null, fileIds: ['f1'] })
  })

  it('breaks name ties by earlier file', () => {
    const out = processData([f2(FEB1), f1(FEB1)], cfg())
    // Equal download times: f2 is earlier in canonical order, so its name wins all 72 hours; values tie-break to f1 (later).
    expect(out.sites.map((s) => [s.site, s.bins.length])).toEqual([['Ridge Loop', 72]])
  })
})

describe('processData: device keys without serial numbers', () => {
  it('deduplicates by site name and warns once per raw name', () => {
    const f1 = file('f1', [log(0, { rawName: 'North Gate', serial: null, bins: hours(JAN1, 10, 1), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { rawName: 'North Gate', serial: null, bins: hours(JAN1 + 5 * H, 10, 1), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    expect(out.sites[0]).toMatchObject({ site: 'North Gate', devices: ['name:North Gate'] })
    expect(out.sites[0].bins).toHaveLength(15) // hours 0..14
    expect(out.fileStats[1]).toMatchObject({ newBins: 5, duplicateBins: 5 })
    const warn = byKind(out.issues, 'no-serial')
    expect(warn).toHaveLength(1)
    expect(warn[0]).toMatchObject({ level: 'warning', rawName: 'North Gate', site: 'North Gate' })
    expect(warn[0].message).toMatch(/no serial number/)
    expect(out.rawNames[0].serials).toEqual([])
  })

  it('does not warn about a missing serial for an empty log', () => {
    const f = file('f1', [log(0, { rawName: 'North Gate', serial: null, noDataCollected: true })])
    expect(byKind(processData([f], cfg()).issues, 'no-serial')).toEqual([])
  })

  it('uses the aliased site, so serial-less names combined into one site dedupe together', () => {
    const f1 = file('f1', [log(0, { rawName: 'North Gate', serial: null, bins: hours(JAN1, 10, 1), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { rawName: 'Nrth  Gate', serial: '', bins: hours(JAN1, 12, 1), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg({ siteAliases: { 'Nrth Gate': 'North Gate' } }))
    expect(out.sites).toHaveLength(1)
    expect(out.sites[0].devices).toEqual(['name:North Gate'])
    expect(out.sites[0].bins).toHaveLength(12)
    expect(out.sites[0].rawNames).toEqual(['North Gate', 'Nrth Gate'])
    expect(byKind(out.issues, 'no-serial').map((i) => i.rawName)).toEqual(['North Gate', 'Nrth Gate'])
    // Earliest download names the 10 shared hours; the 2 extra hours keep the later name.
    expect(out.rawNames.map((r) => [r.rawName, r.binCount])).toEqual([
      ['North Gate', 10],
      ['Nrth Gate', 2],
    ])
  })
})

function issue(kind: ParseIssue['kind'], logIndex: number | undefined, level: ParseIssue['level'] = 'warning', extra: Partial<ParseIssue> = {}): ParseIssue {
  return { kind, level, message: `parser says ${kind}`, logIndex, count: 1, ...extra }
}

describe('processData: quarantine, empty logs, parser issues', () => {
  it('reports quarantined rows once and keeps them out of the data', () => {
    const q = series(t(2000, 1, 1), [9, 9, 9, 9], 1, 50) // lines 50..53
    const f = file('f1', [
      log(0, {
        bins: hours(JAN1, 3, 1),
        quarantined: q,
        issues: [issue('quarantined', 0, 'warning', { count: 4 }), issue('clock-reset', 0, 'info', { firstLine: 7, lastLine: 7 })],
      }),
    ])
    const out = processData([f], cfg())
    expect(out.sites[0].bins).toHaveLength(3)
    expect(out.fileStats[0]).toMatchObject({ bins: 3, newBins: 3, quarantinedBins: 4 })
    const qi = byKind(out.issues, 'quarantined')
    expect(qi).toHaveLength(1)
    expect(qi[0]).toMatchObject({
      level: 'warning',
      count: 4,
      from: t(2000, 1, 1, 0),
      to: t(2000, 1, 1, 3),
      firstLine: 50,
      lastLine: 53,
      site: 'Example Trail',
      rawName: 'Example Trail',
      fileId: 'f1',
      logIndex: 0,
    })
    expect(qi[0].message).toMatch(/4 readings/)
    expect(qi[0].message).toMatch(/left out of all results/)
    expect(byKind(out.issues, 'parse')).toEqual([
      {
        kind: 'parse',
        level: 'info',
        message: 'parser says clock-reset',
        site: 'Example Trail',
        rawName: 'Example Trail',
        fileId: 'f1',
        fileName: 'f1.TXT',
        logIndex: 0,
        firstLine: 7,
        lastLine: 7,
        count: 1,
      },
    ])
  })

  it('reports empty logs as info; their names are listed but create no site', () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'AB12CD', noDataCollected: true, issues: [issue('empty-log', 0, 'info')] }),
      log(1, { rawName: 'Ridge Loop', serial: 'CD34EF', bins: hours(JAN1, 2) }),
    ])
    const out = processData([f], cfg())
    expect(out.sites.map((s) => s.site)).toEqual(['Ridge Loop'])
    const e = byKind(out.issues, 'empty-log')
    expect(e).toHaveLength(1)
    expect(e[0]).toMatchObject({ level: 'info', rawName: 'Example Trail', site: 'Example Trail', logIndex: 0 })
    expect(e[0].message).toMatch(/no data/)
    expect(e[0].message).toMatch(/not collected any/)
    expect(out.rawNames.map((r) => [r.rawName, r.binCount, r.first, r.binHours])).toEqual([
      ['Example Trail', 0, null, []],
      ['Ridge Loop', 2, JAN1, [1]],
    ])
    expect(out.fileStats[0].counters).toEqual([
      { rawName: 'Example Trail', serial: 'AB12CD', first: null, last: null, bins: 0 },
      { rawName: 'Ridge Loop', serial: 'CD34EF', first: JAN1, last: JAN1 + H, bins: 2 },
    ])
    expect(byKind(out.issues, 'parse')).toEqual([])
  })

  it('does not call a log with only quarantined rows empty', () => {
    const f = file('f1', [log(0, { quarantined: series(t(2001, 5, 5), [1]) })])
    const out = processData([f], cfg())
    expect(byKind(out.issues, 'empty-log')).toEqual([])
    expect(byKind(out.issues, 'quarantined')).toHaveLength(1)
    expect(out.sites).toEqual([])
  })

  it('skips rejected logs but passes their parser issues through', () => {
    const f = file('f1', [
      log(0, { rawName: 'Odd Period', serial: 'EF56GH', rejected: true, binHours: 5, issues: [issue('unsupported-period', 0, 'error')] }),
      log(1, { bins: hours(JAN1, 2) }),
    ])
    const out = processData([f], cfg())
    expect(out.sites.map((s) => s.site)).toEqual(['Example Trail'])
    expect(out.rawNames.map((r) => r.rawName)).toEqual(['Example Trail'])
    expect(out.fileStats[0].bins).toBe(2)
    expect(byKind(out.issues, 'parse')).toEqual([
      expect.objectContaining({ level: 'error', message: 'parser says unsupported-period', rawName: 'Odd Period', site: 'Odd Period', logIndex: 0 }),
    ])
  })

  it('passes file-level parser issues through and replaces missing-serial with no-serial', () => {
    const f = file('f1', [log(0, { serial: null, bins: hours(JAN1, 1), issues: [issue('missing-serial', 0)] })], {
      issues: [issue('decode-fallback', undefined, 'info')],
    })
    const out = processData([f], cfg())
    expect(out.issues.map((i) => i.kind)).toEqual(['parse', 'no-serial'])
    expect(out.issues[0]).toEqual({ kind: 'parse', level: 'info', message: 'parser says decode-fallback', fileId: 'f1', fileName: 'f1.TXT', count: 1 })
  })
})

describe('processData: output shape', () => {
  it('sorts sites by name (case-insensitive, numeric) and bins by time', () => {
    const f1 = file('f1', [
      log(0, { rawName: 'Ridge 10', serial: 'S10', bins: hours(FEB1, 2) }),
      log(1, { rawName: 'Ridge 2', serial: 'S2', bins: hours(FEB1, 2) }),
      log(2, { rawName: 'alpine', serial: 'S3', bins: hours(FEB1, 2) }),
    ])
    const f2 = file('f2', [log(0, { rawName: 'alpine', serial: 'S3', bins: hours(JAN1, 2) })]) // earlier data in a later file
    const out = processData([f1, f2], cfg())
    expect(out.sites.map((s) => s.site)).toEqual(['alpine', 'Ridge 2', 'Ridge 10'])
    expect(out.rawNames.map((s) => s.rawName)).toEqual(['alpine', 'Ridge 2', 'Ridge 10'])
    expect(out.sites[0].bins.map((b) => b.start)).toEqual([JAN1, JAN1 + H, FEB1, FEB1 + H])
  })

  it('reports bin widths and hourly/coarse flags', () => {
    const f = file('f1', [
      log(0, { rawName: 'Hourly', serial: 'S1', bins: hours(JAN1, 3) }),
      log(1, { rawName: 'Daily', serial: 'S2', binHours: 24, bins: series(JAN1, [5, 6], 24) }),
      log(2, { rawName: 'Six', serial: 'S3', binHours: 6, bins: series(JAN1, [1, 2, 3, 4], 6) }),
    ])
    const out = processData([f], cfg())
    expect(out.sites.map((s) => [s.site, s.hasHourly, s.hasCoarse, s.bins.map((b) => b.hours)])).toEqual([
      ['Daily', false, true, [24, 24]],
      ['Hourly', true, false, [1, 1, 1]],
      ['Six', false, true, [6, 6, 6, 6]],
    ])
    expect(out.rawNames.map((r) => [r.rawName, r.binHours])).toEqual([
      ['Daily', [24]],
      ['Hourly', [1]],
      ['Six', [6]],
    ])
  })

  it('maps raw names through aliases, including chains in an unvalidated config', () => {
    const f = file('f1', [
      log(0, { rawName: 'Exmple Trail', serial: 'S1', bins: hours(JAN1, 2) }),
      log(1, { rawName: 'Example  Trial', serial: 'S2', bins: hours(FEB1, 2) }),
    ])
    const out = processData([f], cfg({ siteAliases: { 'Exmple Trail': 'Example Trial', 'Example Trial': 'Example Trail' } }))
    expect(out.sites.map((s) => [s.site, s.rawNames, s.devices])).toEqual([['Example Trail', ['Example Trial', 'Exmple Trail'], ['S1', 'S2']]])
    expect(out.rawNames.map((r) => r.site)).toEqual(['Example Trail', 'Example Trail'])
  })

  it('summarises each counter per file', () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'S1', bins: hours(JAN1, 3) }),
      log(1, { rawName: 'Ridge Loop', serial: 'S2', bins: hours(FEB1, 5), quarantined: series(t(2001, 1, 1), [1, 1]) }),
      log(2, { rawName: 'Example Trail', serial: 'S1', bins: hours(MAR1, 2) }),
    ])
    const out = processData([f], cfg())
    expect(out.fileStats[0]).toEqual({
      fileId: 'f1',
      bins: 10,
      newBins: 10,
      duplicateBins: 0,
      conflictBins: 0,
      quarantinedBins: 2,
      counters: [
        { rawName: 'Example Trail', serial: 'S1', first: JAN1, last: MAR1 + H, bins: 5 },
        { rawName: 'Ridge Loop', serial: 'S2', first: FEB1, last: FEB1 + 4 * H, bins: 5 },
      ],
    })
  })

  it('does not mutate its inputs', () => {
    const f = file('f1', [log(0, { bins: series(JAN1, [3, 1, 2]) }), log(1, { serial: 'S9', rawName: 'Ridge Loop', bins: hours(JAN1, 2) })])
    const c = cfg({ sites: { 'Example Trail': { halve: true, includeInAll: true, deviceOverlap: 'one' } } })
    const snapshot = JSON.stringify([f, c])
    processData([f], c)
    expect(JSON.stringify([f, c])).toBe(snapshot)
  })
})

describe('processData: mixed bin widths for one device', () => {
  it('a newer daily bin replaces the older hourly bins of that day; the day keeps the earlier name', () => {
    // f1 (older, "Valley Path"): hourly Jan 10–11, 1 each. f2 (newer, renamed "Valley Trail"): daily Jan 11 = 30, Jan 12 = 40.
    const f1 = file('f1', [log(0, { rawName: 'Valley Path', serial: 'VP0001', bins: hours(t(2025, 1, 10), 48, 1), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { rawName: 'Valley Trail', serial: 'VP0001', binHours: 24, bins: series(t(2025, 1, 11), [30, 40], 24), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    expect(out.sites.map((s) => [s.site, s.bins.length, total(s.bins)])).toEqual([
      ['Valley Path', 25, 54], // 24 hourly bins of Jan 10 + daily Jan 11 (30)
      ['Valley Trail', 1, 40],
    ])
    const vp = out.sites[0]
    expect(vp.bins[24]).toEqual({ start: t(2025, 1, 11), hours: 24, value: 30 })
    expect([vp.hasHourly, vp.hasCoarse]).toEqual([true, true])
    expect(out.fileStats.map((s) => [s.bins, s.newBins, s.duplicateBins, s.conflictBins])).toEqual([
      [48, 48, 0, 0],
      [2, 1, 0, 1], // Jan 11 daily overlaps earlier hourly bins; Jan 12 is new
    ])
    const c = byKind(out.issues, 'dedupe-conflict')
    expect(c).toHaveLength(1)
    expect(c[0].count).toBe(24) // the 24 hourly bins that lost to the daily bin
    expect(out.rawNames.map((r) => [r.rawName, r.binCount, r.binHours])).toEqual([
      ['Valley Path', 25, [1]],
      ['Valley Trail', 1, [24]],
    ])
  })

  it('newer hourly bins replace an older daily bin', () => {
    // f1 (older): daily Jan 10 = 50, Jan 11 = 30. f2 (newer): hourly Jan 11–12, 1 each.
    const f1 = file('f1', [log(0, { serial: 'VP0001', binHours: 24, bins: series(t(2025, 1, 10), [50, 30], 24), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { serial: 'VP0001', bins: hours(t(2025, 1, 11), 48, 1), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    const bins = out.sites[0].bins
    expect(bins).toHaveLength(49)
    expect(bins[0]).toEqual({ start: t(2025, 1, 10), hours: 24, value: 50 })
    expect(total(bins)).toBe(98) // 50 + 48
    expect(out.fileStats[1]).toMatchObject({ bins: 48, newBins: 24, duplicateBins: 0, conflictBins: 24 })
    const c = byKind(out.issues, 'dedupe-conflict')[0]
    expect(c.count).toBe(1) // the daily bin of Jan 11
    expect(c.message).toMatch(/1 time period /)
  })

  it('newer hourly bins covering part of a day still win that day (the older daily bin is dropped)', () => {
    const f1 = file('f1', [log(0, { serial: 'VP0001', binHours: 24, bins: series(t(2025, 1, 11), [30], 24), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { serial: 'VP0001', bins: hours(t(2025, 1, 11, 12), 12, 2), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    expect(out.sites[0].bins).toHaveLength(12)
    expect(total(out.sites[0].bins)).toBe(24)
  })

  it('6-hour bins on different start hours are resolved without double counting', () => {
    // f1 (older): 00:00/06:00/12:00/18:00 = 10 each. f2 (newer): 03:00, 09:00 = 7 each.
    // Newer bins win the time they cover: 03–09 and 09–15 keep f2; f1's 00:00, 06:00 and 12:00 bins overlap → dropped;
    // f1's 18:00 bin does not overlap → kept.
    const f1 = file('f1', [log(0, { serial: 'SX0001', binHours: 6, bins: series(JAN1, [10, 10, 10, 10], 6), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { serial: 'SX0001', binHours: 6, bins: series(JAN1 + 3 * H, [7, 7], 6), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    expect(out.sites[0].bins).toEqual([
      { start: JAN1 + 3 * H, hours: 6, value: 7 },
      { start: JAN1 + 9 * H, hours: 6, value: 7 },
      { start: JAN1 + 18 * H, hours: 6, value: 10 },
    ])
    expect(byKind(out.issues, 'dedupe-conflict')[0].count).toBe(3)
    expect(out.fileStats[1]).toMatchObject({ newBins: 0, conflictBins: 2 })
  })

  it('identical daily re-downloads are plain duplicates', () => {
    const f1 = file('f1', [log(0, { binHours: 24, bins: series(JAN1, [5, 6, 7], 24), downloadedAt: FEB1 })])
    const f2 = file('f2', [log(0, { binHours: 24, bins: series(JAN1, [5, 6, 7, 8], 24), downloadedAt: MAR1 })])
    const out = processData([f1, f2], cfg())
    expect(out.sites[0].bins.map((b) => b.value)).toEqual([5, 6, 7, 8])
    expect(out.fileStats[1]).toMatchObject({ newBins: 1, duplicateBins: 3, conflictBins: 0 })
    expect(out.sites[0].bins[3].start).toBe(JAN1 + 3 * D)
  })
})
