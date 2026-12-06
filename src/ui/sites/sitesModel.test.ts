import { describe, expect, it } from 'vitest'
import type { SiteSummary } from '../../engine/protocol'
import { addExclusion, assignCounter, combineSites, defaultConfig, setSiteSettings } from '../../lib/config'
import { mergeSuggestionId } from '../../lib/suggest'
import { DEFAULT_SITE_SETTINGS, type MergeSuggestion, type ProjectConfig, type RawNameInfo, type SiteTimeline } from '../../lib/types'
import {
  amountText,
  applyCombine,
  applyConfigOp,
  combineMessage,
  deriveCounterRows,
  deriveMergeViews,
  deriveSiteRows,
  maxDaily,
  relatedExclusions,
  separateMessage,
  settingsDifferences,
  siteScopedExclusions,
  sitesSummary,
  sparklinePaths,
} from './sitesModel'

const D = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

function raw(rawName: string, site: string, opts: Partial<RawNameInfo> = {}): RawNameInfo {
  return {
    rawName,
    site,
    serials: ['S1'],
    fileIds: ['f1'],
    first: D(2024, 1, 1),
    last: D(2024, 3, 1),
    binCount: 100,
    rawTotal: 1000,
    binHours: [1],
    ...opts,
  }
}

function siteSummary(site: string, rawNames: string[], deviceOverlapHours = 0): SiteSummary {
  return {
    site,
    rawNames,
    devices: [],
    settings: { ...DEFAULT_SITE_SETTINGS },
    hasHourly: true,
    hasCoarse: false,
    first: null,
    last: null,
    bins: 1,
    total: 1,
    excludedBins: 0,
    excludedValue: 0,
    deviceOverlapHours,
  }
}

/** Minimal stand-in for actions.updateConfig. */
function fakeActions(initial: ProjectConfig) {
  const box = { config: initial, calls: 0 }
  return {
    box,
    actions: {
      updateConfig: (fn: (c: ProjectConfig) => ProjectConfig) => {
        box.calls++
        box.config = fn(box.config)
      },
    },
  }
}

describe('deriveSiteRows', () => {
  const rawNames = [raw('A', 'A'), raw('B', 'B', { serials: ['S2'], first: D(2023, 6, 1) }), raw('Empty', 'Empty', { binCount: 0, first: null, last: null })]
  const sites = [siteSummary('A', ['A'], 5), siteSummary('B', ['B'])]

  it('lists sites with data under the current config and leaves out sites without data', () => {
    const rows = deriveSiteRows({ rawNames, sites }, defaultConfig())
    expect(rows.map((r) => r.site)).toEqual(['A', 'B'])
    expect(rows[0].deviceOverlapHours).toBe(5)
  })

  it('follows a combine at once (before the snapshot catches up)', () => {
    const config = assignCounter(defaultConfig(), 'B', 'A')
    const rows = deriveSiteRows({ rawNames, sites }, config)
    expect(rows).toHaveLength(1)
    expect(rows[0].site).toBe('A')
    expect(rows[0].rawNames).toEqual(['A', 'B'])
    expect(rows[0].serials).toEqual(['S1', 'S2'])
    expect(rows[0].first).toBe(D(2023, 6, 1))
    expect(rows[0].binCount).toBe(200)
    // The snapshot's overlap hours describe site A without B, so they are not reused.
    expect(rows[0].deviceOverlapHours).toBe(0)
  })

  it('keeps a stable key across a rename and reads settings from the current config', () => {
    const before = deriveSiteRows({ rawNames, sites }, defaultConfig())
    const config = setSiteSettings(assignCounter(defaultConfig(), 'A', 'Alpha'), 'Alpha', { halve: true })
    const after = deriveSiteRows({ rawNames, sites }, config)
    const alpha = after.find((r) => r.site === 'Alpha')
    expect(alpha?.key).toBe(before.find((r) => r.site === 'A')?.key)
    expect(alpha?.settings.halve).toBe(true)
  })
})

describe('deriveCounterRows', () => {
  it('marks new names and counters that are alone in their site', () => {
    const rawNames = [raw('A', 'A'), raw('B', 'B'), raw('C', 'C')]
    const config = assignCounter(defaultConfig(), 'B', 'A')
    const rows = deriveCounterRows({ rawNames }, config, ['C'])
    expect(rows.map((r) => [r.info.rawName, r.site, r.alone, r.isNew])).toEqual([
      ['A', 'A', false, false],
      ['B', 'A', false, false],
      ['C', 'C', true, true],
    ])
  })
})

describe('sitesSummary', () => {
  it('reads like "3 sites · 1 combined · 2 divided by 2"', () => {
    const s = (halve: boolean, includeInAll = true) => ({ ...DEFAULT_SITE_SETTINGS, halve, includeInAll })
    const rows = [
      { rawNames: ['A', 'A2'], settings: s(true) },
      { rawNames: ['B'], settings: s(true) },
      { rawNames: ['C'], settings: s(false) },
    ]
    expect(sitesSummary(rows, 0)).toBe('3 sites · 1 combined · 2 divided by 2')
    expect(sitesSummary([{ rawNames: ['A'], settings: s(false, false) }], 2)).toBe('1 site · 1 not in All sites · 2 suggestions to review')
  })
})

describe('combine helpers', () => {
  it('lists the settings that differ (the target’s are kept)', () => {
    const a = { ...DEFAULT_SITE_SETTINGS, halve: true }
    const b = { ...DEFAULT_SITE_SETTINGS, deviceOverlap: 'sum' as const }
    expect(settingsDifferences(a, b)).toEqual([
      { label: 'Divide counts by 2', from: 'On', into: 'Off' },
      { label: 'Overlapping counters', from: 'Same location: use one counter', into: 'Different locations: add counts together' },
    ])
    expect(settingsDifferences(a, a)).toEqual([])
  })

  it('counts exclusions that will be converted and ones that mention a site or counter', () => {
    let c = defaultConfig()
    c = addExclusion(c, { appliesTo: { kind: 'site', name: 'B' }, start: '2024-01-01T00:00', end: '2024-01-02T00:00' })
    c = addExclusion(c, { appliesTo: { kind: 'counter', name: 'B2' }, start: '2024-01-01T00:00', end: '2024-01-02T00:00' })
    c = addExclusion(c, { appliesTo: { kind: 'all' }, start: '2024-01-01T00:00', end: '2024-01-02T00:00' })
    expect(siteScopedExclusions(c, 'B')).toBe(1)
    expect(relatedExclusions(c, 'B', ['B', 'B2'])).toBe(2)
    expect(relatedExclusions(c, 'A', ['A'])).toBe(0)
  })

  it('applyCombine combines and reports converted exclusions, matching combineSites', () => {
    let c = defaultConfig()
    c = addExclusion(c, { appliesTo: { kind: 'site', name: 'B' }, start: '2024-01-01T00:00', end: '2024-01-02T00:00' })
    const { box, actions } = fakeActions(c)
    const res = applyCombine(actions, 'B', 'A', ['B'])
    expect(res).toEqual({ error: null, converted: 1 })
    expect(box.config).toEqual(combineSites(c, 'B', 'A', ['B']).config)
    expect(box.config.siteAliases).toEqual({ B: 'A' })
  })

  it('writes plain-language results', () => {
    expect(combineMessage('B', 'A', ['B'], 0)).toBe('Combined “B” into “A”. “A” keeps its name and settings.')
    expect(combineMessage('B', 'A', ['B', 'B2'], 2)).toContain('2 excluded date ranges for “B” now apply only to its counters (“B” and “B2”)')
    expect(separateMessage('X', 'S', 'S', 0)).toBe('“X” is now a separate site, with default settings.')
    expect(separateMessage('S', 'S', 'T', 1)).toContain('The other counters stay together as “T”')
    expect(separateMessage('S', 'S', 'T', 1)).toContain('Excluded date ranges were not changed')
  })
})

describe('applyConfigOp', () => {
  it('returns null and applies the change on success', () => {
    const { box, actions } = fakeActions(defaultConfig())
    expect(applyConfigOp(actions, (c) => setSiteSettings(c, 'A', { halve: true }))).toBeNull()
    expect(box.config.sites.A.halve).toBe(true)
  })

  it('returns the error and leaves the config untouched when the operation throws', () => {
    const start = defaultConfig()
    const { box, actions } = fakeActions(start)
    const err = applyConfigOp(actions, () => {
      throw new Error('A site named "A" already exists')
    })
    expect(err).toBe('A site named "A" already exists')
    expect(box.config).toBe(start)
  })
})

describe('deriveMergeViews', () => {
  const rawNames = [
    raw('Ridge Trail', 'Ridge Trail', { serials: ['S2'], binCount: 300 }),
    raw('Ridge Trial', 'Ridge Trial', { serials: ['S2'], first: D(2024, 3, 1), last: D(2024, 6, 1) }),
    raw('Lake', 'Lake'),
    raw('Lake Shore', 'Lake'),
    raw('Lakes', 'Lakes'),
  ]
  const timelines: SiteTimeline[] = [
    { site: 'Ridge Trail', days: [{ date: D(2024, 1, 1), value: 5, hoursCovered: 24, excludedValue: 0, excludedHours: 0 }] },
    { site: 'Ridge Trial', days: [{ date: D(2024, 3, 1), value: 9, hoursCovered: 24, excludedValue: 0, excludedHours: 0 }] },
    { site: 'Lake', days: [] },
  ]
  const sug = (a: string, b: string, into: string): MergeSuggestion => ({
    id: mergeSuggestionId(a, b),
    a: a < b ? a : b,
    b: a < b ? b : a,
    reason: 'similar-spelling',
    message: 'm',
    into,
  })
  const mergeSuggestions = [sug('Ridge Trail', 'Ridge Trial', 'Ridge Trail'), sug('Lake', 'Lakes', 'Lake')]
  const snap = { rawNames, analysis: { timelines }, mergeSuggestions }

  it('puts suggestions with new names first and works out what to combine', () => {
    const views = deriveMergeViews(snap, defaultConfig(), ['Lakes'])
    expect(views.map((v) => v.suggestion.id)).toEqual([mergeSuggestionId('Lake', 'Lakes'), mergeSuggestionId('Ridge Trail', 'Ridge Trial')])
    expect(views[0].involvesNew).toBe(true)
    expect(views[0].fromSite).toBe('Lakes')
    expect(views[0].intoSite).toBe('Lake')
    const ridge = views[1]
    expect(ridge.fromSite).toBe('Ridge Trial')
    expect(ridge.fromRawNames).toEqual(['Ridge Trial'])
    expect(ridge.domain).toEqual([D(2024, 1, 1), D(2024, 6, 1)])
  })

  it('uses a site timeline only when the raw name is alone in that site', () => {
    const views = deriveMergeViews(snap, defaultConfig(), [])
    const lake = views.find((v) => v.suggestion.a === 'Lake')
    expect(lake?.names[0].days).toBeNull() // "Lake" shares site Lake with "Lake Shore"
    const ridge = views.find((v) => v.suggestion.a === 'Ridge Trail')
    expect(ridge?.names[0].days).toHaveLength(1)
    expect(maxDaily(ridge ? ridge.names.map((n) => n.days) : [])).toBe(9)
  })

  it('skips dismissed suggestions and marks pairs that are already one site', () => {
    let c = defaultConfig()
    c = { ...c, dismissedSuggestions: [mergeSuggestionId('Lake', 'Lakes')] }
    c = assignCounter(c, 'Ridge Trial', 'Ridge Trail')
    const views = deriveMergeViews(snap, c, [])
    expect(views).toHaveLength(1)
    expect(views[0].fromSite).toBeNull()
  })
})

describe('sparklinePaths', () => {
  const day = (d: number, value: number, hoursCovered = 24) => ({ date: D(2024, 1, d), value, hoursCovered })

  it('breaks the line at missing days and spans the shared domain', () => {
    const { line, area } = sparklinePaths([day(1, 0), day(2, 10), day(5, 5), day(6, 10)], [D(2024, 1, 1), D(2024, 1, 11)], 10, 100, 20)
    expect(line.match(/M/g)).toHaveLength(2)
    expect(line.startsWith('M0 19L10 1')).toBe(true)
    expect(area.match(/Z/g)).toHaveLength(2)
  })

  it('treats days without covered hours as gaps and draws a lone day as a tick', () => {
    const { line } = sparklinePaths([day(1, 4), day(2, 0, 0), day(3, 4)], [D(2024, 1, 1), D(2024, 1, 3)], 4, 100, 20)
    expect(line.match(/M/g)).toHaveLength(2)
    expect(line).toContain('H')
  })
})

describe('amountText', () => {
  it('names the unit by the bin widths', () => {
    expect(amountText(1234, [1])).toBe('1,234 hours')
    expect(amountText(1, [24])).toBe('1 day')
    expect(amountText(3, [1, 24])).toBe('3 readings')
  })
})
