/**
 * Merge suggestions and factory-derived names (SPEC §6.4 exception, §2.7). "FRESH FROM FACTORY" and
 * "FRESH FROM FACTORY (<serial>)" say nothing about where a counter stood, so rules 1–2 (spelling) never involve
 * them; only rule 3 (same serial under two names) may. Names and serials are invented.
 */
import { describe, expect, it } from 'vitest'
import { defaultConfig } from '../../src/lib/config'
import { FACTORY_NAME } from '../../src/lib/names'
import { parseCounterText } from '../../src/lib/parse/counterFile'
import { processData } from '../../src/lib/process'
import { suggestMerges } from '../../src/lib/suggest'
import type { ParsedFile, ProcessedData, ProjectConfig, RawNameInfo } from '../../src/lib/types'
import { buildCounterFile, emptyLog, hourlyLog, ms, type LogSpec } from '../fixtures/counterText'

const d = (y: number, m: number, day: number) => Date.UTC(y, m - 1, day)

function rn(rawName: string, over: Partial<RawNameInfo> = {}): RawNameInfo {
  return {
    rawName,
    site: rawName,
    serials: [],
    fileIds: ['file-1'],
    first: null,
    last: null,
    binCount: 100,
    rawTotal: 1000,
    binHours: [1],
    ...over,
  }
}

function data(rawNames: RawNameInfo[]): ProcessedData {
  return { sites: [], rawNames, fileStats: [], issues: [] }
}

const cfg = (): ProjectConfig => defaultConfig()

describe('suggestMerges: factory-derived names and rules 1–2', () => {
  it('control: the same pair without the factory name IS a spelling suggestion', () => {
    const out = suggestMerges(
      data([
        rn('Meadow Path (AB12CD)', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 1, 31) }),
        rn('Meadow Path (AB12CE)', { serials: ['AB12CE'], first: d(2025, 3, 1), last: d(2025, 3, 31) }),
      ]),
      cfg(),
    )
    expect(out.map((s) => s.reason)).toEqual(['similar-spelling'])
  })

  it('two factory counters whose serials differ by one character are not spelling variants', () => {
    const out = suggestMerges(
      data([
        rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 1, 31) }),
        rn('FRESH FROM FACTORY (AB12CE)', { serials: ['AB12CE'], first: d(2025, 3, 1), last: d(2025, 3, 31) }),
      ]),
      cfg(),
    )
    expect(out).toEqual([])
  })

  it('two factory counters with unrelated serials: nothing', () => {
    const out = suggestMerges(
      data([
        rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 1, 31) }),
        rn('FRESH FROM FACTORY (ZX99QW)', { serials: ['ZX99QW'], first: d(2025, 1, 1), last: d(2025, 1, 31) }),
      ]),
      cfg(),
    )
    expect(out).toEqual([])
  })

  it('a factory-derived name is never normalised-equal to or a misspelling of another name', () => {
    // [name, other name, the rule that would apply without the exception]
    const pairs: [RawNameInfo, RawNameInfo, string][] = [
      [rn('FRESH FROM FACTORY'), rn('fresh-from-factory'), 'normalised-equal'],
      [rn('FRESH FROM FACTORY'), rn('FRESH FROM FACTOR'), 'similar-spelling'],
      [rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'] }), rn('Fresh From Factory (AB12CD)!', { serials: ['QR56ST'] }), 'normalised-equal'],
      [rn('FRESH FROM FACTORY (AB12CD)'), rn('FRESH FROM FACTORY (AB12C)'), 'similar-spelling'],
    ]
    // Control: the same pair with the factory words replaced IS suggested under that rule.
    const swap = (x: RawNameInfo): RawNameInfo => {
      const name = x.rawName.replace(/fresh(.)from(.)factor/i, (_m, s1: string, s2: string) => `Meadow${s1}Path${s2}Trai`)
      return { ...x, rawName: name, site: name }
    }
    for (const [a, b, wouldBe] of pairs) {
      expect(suggestMerges(data([a, b]), cfg()), `${a.rawName} / ${b.rawName}`).toEqual([])
      const control = suggestMerges(data([swap(a), swap(b)]), cfg())
      expect(control.map((s) => s.reason), `control for ${a.rawName} / ${b.rawName}`).toEqual([wouldBe])
    }
  })
})

describe('suggestMerges: factory-derived names and rule 3', () => {
  it('links "FRESH FROM FACTORY (<serial>)" to the later real name of the same counter', () => {
    const out = suggestMerges(
      data([
        rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 1, 31), binCount: 744 }),
        rn('North Trail', { serials: ['AB12CD'], first: d(2025, 2, 1), last: d(2025, 4, 30), binCount: 2136 }),
      ]),
      cfg(),
    )
    expect(out).toEqual([
      {
        id: 'merge:FRESH FROM FACTORY (AB12CD)|North Trail',
        a: 'FRESH FROM FACTORY (AB12CD)',
        b: 'North Trail',
        reason: 'same-serial',
        message:
          'Same device used under two names: combine only if it stayed at the same location. Counter AB12CD recorded ' +
          'data as "FRESH FROM FACTORY (AB12CD)" and as "North Trail".',
        into: 'North Trail',
      },
    ])
  })

  it('targets the real name even when the factory-named data is larger', () => {
    const out = suggestMerges(
      data([
        rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'], first: d(2024, 6, 1), last: d(2025, 1, 31), binCount: 5880 }),
        rn('North Trail', { serials: ['AB12CD'], first: d(2025, 2, 1), last: d(2025, 2, 28), binCount: 672 }),
      ]),
      cfg(),
    )
    expect(out).toHaveLength(1)
    expect(out[0].reason).toBe('same-serial')
    expect(out[0].into).toBe('North Trail')
  })

  it('a shared serial is reported as rule 3 even when the names would also match rule 1', () => {
    const out = suggestMerges(
      data([rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'] }), rn('Fresh From Factory (AB12CD)!', { serials: ['AB12CD'] })]),
      cfg(),
    )
    expect(out.map((s) => s.reason)).toEqual(['same-serial'])
  })

  it('respects "Not the same" (dismissed) and pairs already in one site', () => {
    const names = [rn('FRESH FROM FACTORY (AB12CD)', { serials: ['AB12CD'] }), rn('North Trail', { serials: ['AB12CD'] })]
    const dismissed = { ...cfg(), dismissedSuggestions: ['merge:FRESH FROM FACTORY (AB12CD)|North Trail'] }
    expect(suggestMerges(data(names), dismissed)).toEqual([])
    const combined = { ...cfg(), siteAliases: { 'FRESH FROM FACTORY (AB12CD)': 'North Trail' } }
    expect(suggestMerges(data([{ ...names[0], site: 'North Trail' }, names[1]]), combined)).toEqual([])
  })
})

describe('end to end: parse → process → suggestMerges', () => {
  const parsed = (id: string, logs: LogSpec[]): ParsedFile => {
    const r = parseCounterText(buildCounterFile({ logs, dockTrailer: true }), `${id}.TXT`)
    return { id, name: `${id}.TXT`, size: 0, addedAt: '2026-12-06T10:00:00', ...r }
  }
  const factoryWithRows = (serial: string, from: number, hours = 48): LogSpec =>
    hourlyLog({ serial, name: FACTORY_NAME, from, hours, count: (_t, i) => (i % 5) + 1 })

  it('two factory counters with rows (different serials, overlapping in time): two sites, no suggestion', () => {
    const file = parsed('jan', [factoryWithRows('AB12CD', ms(2025, 1, 10)), factoryWithRows('AB12CE', ms(2025, 1, 10))])
    const processed = processData([file], cfg())
    expect(processed.sites.map((s) => [s.site, s.devices])).toEqual([
      ['FRESH FROM FACTORY (AB12CD)', ['AB12CD']],
      ['FRESH FROM FACTORY (AB12CE)', ['AB12CE']],
    ])
    expect(suggestMerges(processed, cfg())).toEqual([])
  })

  it('empty factory logs never reach the suggestions; the same serial under a later real name is linked', () => {
    const jan = parsed('jan', [
      emptyLog({ serial: 'ZX99QW', name: FACTORY_NAME }),
      factoryWithRows('AB12CD', ms(2025, 1, 10)),
      hourlyLog({ serial: 'EF34GH', name: 'Ridge Loop', from: ms(2025, 1, 10), hours: 48, count: () => 3 }),
    ])
    const mar = parsed('mar', [
      hourlyLog({ serial: 'AB12CD', name: 'North Trail', from: ms(2025, 3, 1), hours: 48, count: () => 2 }),
      emptyLog({ serial: 'QR56ST', name: 'Fresh From Factory' }),
    ])
    const processed = processData([jan, mar], cfg())
    expect(processed.rawNames.map((r) => r.rawName).sort()).toEqual(['FRESH FROM FACTORY (AB12CD)', 'North Trail', 'Ridge Loop'])
    const out = suggestMerges(processed, cfg())
    expect(out.map((s) => [s.a, s.b, s.reason])).toEqual([['FRESH FROM FACTORY (AB12CD)', 'North Trail', 'same-serial']])
  })
})
