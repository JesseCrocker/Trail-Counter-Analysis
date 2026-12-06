/**
 * Performance budget (SPEC §9): 1,000,000 hourly bins across 10 sites processed in < 4 s.
 * Sites 0–8: one counter each, downloaded twice with a 10,000-hour overlap (re-download).
 * Site 9: two counters combined with 'sum' (overlapping in time), so the device-combine path is exercised.
 * Plus three exclusions (every site / one site / one counter).
 */
import { describe, expect, it } from 'vitest'
import { processData } from '../../src/lib/process'
import type { ParsedFile, RawBin } from '../../src/lib/types'
import { H, cfg, file, log, t } from './process-fixtures'

function bins(start: number, from: number, to: number): RawBin[] {
  const out: RawBin[] = new Array(to - from)
  for (let i = from; i < to; i++) out[i - from] = { start: start + i * H, count: (i * 7) % 23, line: i + 20 }
  return out
}

describe('processData performance', () => {
  it('processes 1,000,000 hourly bins across 10 sites in under 4 s', { timeout: 60_000 }, () => {
    const START = t(2015, 1, 1)
    const filesA: ParsedFile['logs'] = []
    const filesB: ParsedFile['logs'] = []
    let inputBins = 0
    for (let s = 0; s < 9; s++) {
      const name = `Perf Site ${s}`
      const serial = `PF${String(s).padStart(4, '0')}`
      const a = bins(START, 0, 55_000)
      const b = bins(START, 45_000, 90_000)
      inputBins += a.length + b.length
      filesA.push(log(s, { rawName: name, serial, bins: a, downloadedAt: t(2021, 4, 1) }))
      filesB.push(log(s, { rawName: name, serial, bins: b, downloadedAt: t(2025, 4, 1) }))
    }
    // Site 9: two counters at different spots, 50,000 bins each, overlapping for 40,000 hours.
    const c1 = bins(START, 0, 50_000)
    const c2 = bins(START, 10_000, 60_000)
    inputBins += c1.length + c2.length
    filesA.push(log(9, { rawName: 'Perf Site 9', serial: 'PF0009', bins: c1, downloadedAt: t(2021, 4, 1) }))
    filesB.push(log(9, { rawName: 'Perf Site 9 East', serial: 'PF0010', bins: c2, downloadedAt: t(2025, 4, 1) }))
    expect(inputBins).toBe(1_000_000)

    const files = [file('perfA', filesA), file('perfB', filesB)]
    const config = cfg({
      siteAliases: { 'Perf Site 9 East': 'Perf Site 9' },
      sites: { 'Perf Site 9': { halve: true, includeInAll: true, deviceOverlap: 'sum' } },
      exclusions: [
        { id: 'e1', appliesTo: { kind: 'all' }, start: '2016-01-01T00:00', end: '2016-01-08T00:00' },
        { id: 'e2', appliesTo: { kind: 'site', name: 'Perf Site 3' }, start: '2017-06-01T00:00', end: '2017-07-01T00:00' },
        { id: 'e3', appliesTo: { kind: 'counter', name: 'Perf Site 9 East' }, start: '2018-01-01T00:00', end: '2018-01-02T00:00' },
      ],
    })

    const t0 = performance.now()
    const out = processData(files, config)
    const elapsed = performance.now() - t0

    expect(out.sites).toHaveLength(10)
    // Sites 0–8: 90,000 unique hours each, minus the 168 hours of the "every site" exclusion (site 3 also loses June 2017 = 720 h).
    for (let s = 0; s < 9; s++) {
      const site = out.sites.find((x) => x.site === `Perf Site ${s}`)!
      expect(site.bins.length + site.excluded.length).toBe(90_000)
      expect(site.excluded.length).toBe(s === 3 ? 168 + 720 : 168)
    }
    expect(out.fileStats[1]).toMatchObject({ bins: 9 * 45_000 + 50_000, duplicateBins: 9 * 10_000, newBins: 9 * 35_000 + 50_000, conflictBins: 0 })
    const combined = out.sites.find((x) => x.site === 'Perf Site 9')!
    expect(combined.devices).toEqual(['PF0009', 'PF0010'])
    expect(combined.deviceOverlapHours).toBe(40_000)
    expect(elapsed).toBeLessThan(4000)
  })
})
