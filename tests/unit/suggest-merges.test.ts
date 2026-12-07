import { describe, expect, it } from 'vitest'
import { differOnlyInLabels, levenshtein, mergeSuggestionId, suggestMerges } from '../../src/lib/suggest'
import { CONFIG_FORMAT, type ProcessedData, type ProjectConfig, type RawNameInfo } from '../../src/lib/types'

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

const d = (y: number, m: number, day: number) => Date.UTC(y, m - 1, day)

describe('levenshtein', () => {
  it('computes classic distances', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3)
    expect(levenshtein('flaw', 'lawn')).toBe(2)
    expect(levenshtein('', 'abc')).toBe(3)
    expect(levenshtein('same', 'same')).toBe(0)
  })
  it('stops early above the maximum', () => {
    expect(levenshtein('abcdef', 'ghijkl', 2)).toBe(3)
    expect(levenshtein('ab', 'abcdef', 2)).toBe(3)
  })
})

describe('differOnlyInLabels', () => {
  it('recognises numbers, roman numerals, single letters and directional/ordinal words', () => {
    expect(differOnlyInLabels('Trail 1', 'Trail 2')).toBe(true)
    expect(differOnlyInLabels('Loop1', 'Loop 2')).toBe(true)
    expect(differOnlyInLabels('Ridge Trail', 'Ridge Trail 2')).toBe(true)
    expect(differOnlyInLabels('Lake Path I', 'Lake Path II')).toBe(true)
    expect(differOnlyInLabels('Loop A', 'Loop B')).toBe(true)
    expect(differOnlyInLabels('East Loop', 'West Loop')).toBe(true)
    expect(differOnlyInLabels('North Rim', 'South Rim')).toBe(true)
    expect(differOnlyInLabels('Trail One', 'Trail Nine')).toBe(true)
    expect(differOnlyInLabels('1st Meadow', '2nd Meadow')).toBe(true)
  })
  it('does not treat typos as labels', () => {
    expect(differOnlyInLabels('Upper Meadow', 'Uper Meadow')).toBe(false)
    expect(differOnlyInLabels('Example Trail', 'Exmple Trail')).toBe(false)
    expect(differOnlyInLabels('Back Loop', 'Black Loop')).toBe(false)
    expect(differOnlyInLabels('Mix Trail', 'Max Trail')).toBe(false)
  })
  it('is false for names with the same tokens', () => {
    expect(differOnlyInLabels('Ridge-Trail', 'ridge trail')).toBe(false)
  })
})

describe('suggestMerges: rule 1 (normalised equal)', () => {
  it('suggests names that differ only in case, spaces or punctuation', () => {
    const out = suggestMerges(data([rn('Example Trail', { binCount: 300 }), rn('example-trail')]), cfg())
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      id: 'merge:Example Trail|example-trail',
      a: 'Example Trail',
      b: 'example-trail',
      reason: 'normalised-equal',
      into: 'Example Trail',
    })
    expect(out[0].message).toContain('Combine')
  })

  it('applies to short names too (no length limit)', () => {
    const out = suggestMerges(data([rn('Gap'), rn('GAP')]), cfg())
    expect(out.map((s) => s.reason)).toEqual(['normalised-equal'])
  })

  it('is not blocked by the digit exception or time overlap with different serials', () => {
    const out = suggestMerges(
      data([
        rn('Trail-1', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 3, 1) }),
        rn('trail 1', { serials: ['ZX98YW'], first: d(2025, 2, 1), last: d(2025, 4, 1) }),
      ]),
      cfg(),
    )
    expect(out.map((s) => s.reason)).toEqual(['normalised-equal'])
  })
})

describe('suggestMerges: rule 2 (similar spelling)', () => {
  it('suggests distance 1 and 2, not 3', () => {
    expect(suggestMerges(data([rn('Example Trail'), rn('Exmple Trail')]), cfg()).map((s) => s.reason)).toEqual([
      'similar-spelling',
    ])
    // "nordic loop" -> "nordc lop": two deletions
    expect(suggestMerges(data([rn('Nordic Loop'), rn('Nordc Lop')]), cfg())).toHaveLength(1)
    // "nordic loop" -> "nrdc lop": three deletions
    expect(suggestMerges(data([rn('Nordic Loop'), rn('Nrdc Lop')]), cfg())).toHaveLength(0)
  })

  it('needs both names to be at least 5 characters', () => {
    expect(suggestMerges(data([rn('Lake'), rn('Lane')]), cfg())).toHaveLength(0)
    expect(suggestMerges(data([rn('Lakes'), rn('Lanes')]), cfg())).toHaveLength(1)
  })

  it('ignores case when measuring the distance', () => {
    // "RIDGE LOOP" vs "ridge lopp": distance 1 once lower-cased
    expect(suggestMerges(data([rn('RIDGE LOOP'), rn('ridge lopp')]), cfg()).map((s) => s.reason)).toEqual([
      'similar-spelling',
    ])
  })

  it('excludes names that differ only in digits or a whole directional/ordinal word', () => {
    const names = [
      ['Trail 1', 'Trail 2'],
      ['Ridge Trail', 'Ridge Trail 2'],
      ['East Loop', 'West Loop'],
      ['North Rim', 'South Rim'],
      ['Lake Path I', 'Lake Path II'],
      ['Meadow A', 'Meadow B'],
      ['Trail One', 'Trail Nine'],
    ]
    for (const [a, b] of names) {
      expect(suggestMerges(data([rn(a), rn(b)]), cfg()), `${a} / ${b}`).toEqual([])
    }
  })

  it('still suggests a typo inside a directional word', () => {
    expect(suggestMerges(data([rn('Upper Meadow'), rn('Uper Meadow')]), cfg())).toHaveLength(1)
  })

  it('is suppressed when the names overlap in time with different serials', () => {
    const a = rn('Ridge Loop', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 3, 1) })
    const b = rn('Ridge Lopp', { serials: ['ZX98YW'], first: d(2025, 2, 1), last: d(2025, 4, 1) })
    expect(suggestMerges(data([a, b]), cfg())).toEqual([])
  })

  it('counts touching ranges (same last/first hour) as overlapping', () => {
    const a = rn('Ridge Loop', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 2, 1) })
    const b = rn('Ridge Lopp', { serials: ['ZX98YW'], first: d(2025, 2, 1), last: d(2025, 4, 1) })
    expect(suggestMerges(data([a, b]), cfg())).toEqual([])
  })

  it('is not suppressed for different serials that do not overlap (replacement counter)', () => {
    const a = rn('Ridge Loop', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 1, 31) })
    const b = rn('Ridge Lopp', { serials: ['ZX98YW'], first: d(2025, 2, 1), last: d(2025, 4, 1) })
    expect(suggestMerges(data([a, b]), cfg()).map((s) => s.reason)).toEqual(['similar-spelling'])
  })

  it('is not suppressed for overlapping names with the same serial set, and mentions the serial', () => {
    const a = rn('Ridge Loop', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 3, 1) })
    const b = rn('Ridge Lopp', { serials: ['AB12CD'], first: d(2025, 2, 1), last: d(2025, 4, 1) })
    const out = suggestMerges(data([a, b]), cfg())
    expect(out.map((s) => s.reason)).toEqual(['similar-spelling'])
    expect(out[0].message).toContain('AB12CD')
  })

  it('falls back to rule 3 when rule 2 is suppressed but a serial is shared', () => {
    const a = rn('Ridge Loop', { serials: ['AB12CD'], first: d(2025, 1, 1), last: d(2025, 3, 1) })
    const b = rn('Ridge Lopp', { serials: ['AB12CD', 'ZX98YW'], first: d(2025, 2, 1), last: d(2025, 4, 1) })
    expect(suggestMerges(data([a, b]), cfg()).map((s) => s.reason)).toEqual(['same-serial'])
  })
})

describe('suggestMerges: rule 3 (same serial)', () => {
  it('suggests unrelated names recorded by one device, with the location caution', () => {
    const out = suggestMerges(data([rn('Valley Path', { serials: ['AB12CD'] }), rn('Hill Top', { serials: ['AB12CD'] })]), cfg())
    expect(out).toHaveLength(1)
    expect(out[0].reason).toBe('same-serial')
    expect(out[0].id).toBe('merge:Hill Top|Valley Path')
    expect(out[0].message).toContain('Same device used under two names: combine only if it stayed at the same location')
    expect(out[0].message).toContain('AB12CD')
  })

  it('applies even when the names differ only in digits', () => {
    const out = suggestMerges(data([rn('Trail 1', { serials: ['AB12CD'] }), rn('Trail 2', { serials: ['AB12CD'] })]), cfg())
    expect(out.map((s) => s.reason)).toEqual(['same-serial'])
  })

  it('does not fire for different serials', () => {
    expect(suggestMerges(data([rn('Valley Path', { serials: ['AB12CD'] }), rn('Hill Top', { serials: ['ZX98YW'] })]), cfg())).toEqual([])
  })
})

describe('suggestMerges: filtering, ids and into', () => {
  it('skips pairs already mapped to the same site (from data or from config aliases)', () => {
    expect(suggestMerges(data([rn('Example Trail'), rn('Exmple Trail', { site: 'Example Trail' })]), cfg())).toEqual([])
    const aliased = cfg({ siteAliases: { 'Exmple Trail': 'Example Trail' } })
    expect(suggestMerges(data([rn('Example Trail'), rn('Exmple Trail')]), aliased)).toEqual([])
  })

  it('skips dismissed suggestions', () => {
    const c = cfg({ dismissedSuggestions: ['merge:Example Trail|Exmple Trail'] })
    expect(suggestMerges(data([rn('Example Trail'), rn('Exmple Trail')]), c)).toEqual([])
  })

  it('skips raw names with no surviving data', () => {
    expect(suggestMerges(data([rn('Example Trail'), rn('Exmple Trail', { binCount: 0, rawTotal: 0 })]), cfg())).toEqual([])
  })

  it('orders a < b in the id regardless of input order', () => {
    expect(mergeSuggestionId('Ridge Trail', 'Ridge')).toBe('merge:Ridge|Ridge Trail')
    const out = suggestMerges(data([rn('Ridge Lopp'), rn('Ridge Loop')]), cfg())
    expect(out[0]).toMatchObject({ id: 'merge:Ridge Loop|Ridge Lopp', a: 'Ridge Loop', b: 'Ridge Lopp' })
  })

  it('picks into = the site with more bins, then larger total, then alphabetical', () => {
    expect(suggestMerges(data([rn('Summit Path', { binCount: 100 }), rn('Sumit Path', { binCount: 150 })]), cfg())[0].into).toBe(
      'Sumit Path',
    )
    expect(
      suggestMerges(data([rn('Summit Path', { rawTotal: 900 }), rn('Sumit Path', { rawTotal: 1000 })]), cfg())[0].into,
    ).toBe('Sumit Path')
    expect(suggestMerges(data([rn('Summit Path'), rn('Sumit Path')]), cfg())[0].into).toBe('Sumit Path')
  })

  it('counts all raw names of an aliased site when choosing into, and returns the site name', () => {
    const out = suggestMerges(
      data([
        rn('Summit Path', { site: 'Summit', binCount: 100 }),
        rn('Summit Trailhead', { site: 'Summit', binCount: 80 }),
        rn('Sumit Path', { binCount: 150 }),
      ]),
      cfg({ siteAliases: { 'Summit Path': 'Summit', 'Summit Trailhead': 'Summit' } }),
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ a: 'Sumit Path', b: 'Summit Path', into: 'Summit' })
  })

  it('returns suggestions sorted by id', () => {
    const out = suggestMerges(
      data([rn('Ridge Loop'), rn('Ridge Lopp'), rn('Example Trail'), rn('Exmple Trail'), rn('Alpha Gate'), rn('alpha-gate')]),
      cfg(),
    )
    expect(out.map((s) => s.id)).toEqual([
      'merge:Alpha Gate|alpha-gate',
      'merge:Example Trail|Exmple Trail',
      'merge:Ridge Loop|Ridge Lopp',
    ])
  })
})
