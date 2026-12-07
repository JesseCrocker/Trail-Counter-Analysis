/**
 * Removing a site from the results (SPEC §5 step 4a, §7.3): the config flag and its validation, the pipeline (removed
 * after device dedupe, so no other site changes), issues, merge suggestions, the All-sites note, the engine's
 * memoisation key and the spreadsheet's About sheet. Synthetic data only (process fixtures and src/lib/sample.ts).
 */
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Engine } from '../../src/engine/Engine'
import { analyze } from '../../src/lib/analyze'
import {
  addExclusion,
  assignCounter,
  combineSites,
  defaultConfig,
  exclusionFromDays,
  isDefaultConfig,
  isSiteRemoved,
  removedSitesOf,
  renameSite,
  resetSiteSettings,
  setSiteRemoved,
  setSiteSettings,
  siteOf,
  siteSettings,
  validateConfig,
} from '../../src/lib/config'
import { processData } from '../../src/lib/process'
import { generateSampleFiles } from '../../src/lib/sample'
import { suggestMerges } from '../../src/lib/suggest'
import { ALL_SITES, type QualityIssue } from '../../src/lib/types'
import { D, cfg, file, hours, log, t } from './process-fixtures'

const JAN1 = t(2025, 1, 1)
const byKind = (issues: QualityIssue[], kind: QualityIssue['kind']) => issues.filter((i) => i.kind === kind)

/* ================================================================== */
/* Config                                                              */
/* ================================================================== */

describe('config: removing a site', () => {
  it('sets and clears the flag without touching the other settings', () => {
    let c = setSiteSettings(defaultConfig(), 'Ridge Loop', { halve: true, notes: 'Out and back' })
    c = setSiteRemoved(c, 'Ridge Loop', true)
    expect(isSiteRemoved(c, 'Ridge Loop')).toBe(true)
    expect(isSiteRemoved(c, ' Ridge  Loop ')).toBe(true) // normalised lookup
    expect(isSiteRemoved(c, 'Example Trail')).toBe(false)
    expect(c.sites['Ridge Loop']).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'one', notes: 'Out and back', removed: true })

    c = setSiteRemoved(c, 'Ridge Loop', false)
    expect(isSiteRemoved(c, 'Ridge Loop')).toBe(false)
    // Restoring brings back exactly the settings the site had; the flag is not stored as `false`.
    expect(c.sites['Ridge Loop']).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'one', notes: 'Out and back' })
  })

  it('does not change the input config', () => {
    const c = defaultConfig()
    setSiteRemoved(c, 'Ridge Loop', true)
    expect(c.sites).toEqual({})
  })

  it('counts as a user setting (isDefaultConfig) until restored', () => {
    const removed = setSiteRemoved(defaultConfig(), 'Ridge Loop', true)
    expect(isDefaultConfig(removed)).toBe(false)
    expect(isDefaultConfig(setSiteRemoved(removed, 'Ridge Loop', false))).toBe(true)
  })

  it('travels with the site on a rename', () => {
    const c = renameSite(setSiteRemoved(defaultConfig(), 'Ridge Loop', true), 'Ridge Loop', 'Ridge Trail', [], ['Ridge Loop'])
    expect(isSiteRemoved(c, 'Ridge Trail')).toBe(true)
    expect(siteOf(c, 'Ridge Loop')).toBe('Ridge Trail') // the counter now belongs to the renamed, still removed site
    expect(c.sites).toEqual({ 'Ridge Trail': { halve: false, includeInAll: true, deviceOverlap: 'one', removed: true } })
  })

  it('is dropped when the removed site is combined into another (the target keeps its settings)', () => {
    const c = combineSites(setSiteRemoved(defaultConfig(), 'Ridge Lop', true), 'Ridge Lop', 'Ridge Loop', ['Ridge Lop']).config
    expect(isSiteRemoved(c, 'Ridge Loop')).toBe(false)
    expect(c.siteAliases).toEqual({ 'Ridge Lop': 'Ridge Loop' })
  })

  it('round-trips through validateConfig and warns about an unreadable value', () => {
    const saved = JSON.parse(JSON.stringify(setSiteRemoved(defaultConfig(), 'Ridge Loop', true)))
    const ok = validateConfig(saved)
    expect(ok.ok && ok.warnings).toEqual([])
    expect(ok.ok && isSiteRemoved(ok.config, 'Ridge Loop')).toBe(true)

    const explicitFalse = validateConfig({ ...saved, sites: { 'Ridge Loop': { removed: false } } })
    expect(explicitFalse.ok && explicitFalse.warnings).toEqual([])
    expect(explicitFalse.ok && explicitFalse.config.sites['Ridge Loop']).toEqual({ halve: false, includeInAll: true, deviceOverlap: 'one' })

    const bad = validateConfig({ ...saved, sites: { 'Ridge Loop': { halve: true, removed: 'yes' } } })
    expect(bad.ok).toBe(true)
    if (!bad.ok) return
    expect(bad.warnings).toEqual(['Whether site "Ridge Loop" is removed from the results was unreadable; it is included.'])
    expect(siteSettings(bad.config, 'Ridge Loop')).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'one' })
  })
})

/* ================================================================== */
/* Pipeline                                                            */
/* ================================================================== */

describe('processData: removed sites', () => {
  // "Example Trail" (AB12CD): 48 hours from Jan 1. "Ridge Loop" (CD34EF): 24 hours Jan 1, a 2-day gap, 24 hours Jan 4.
  const files = () => [
    file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 48, 2) }),
      log(1, { rawName: 'Ridge Loop', serial: 'CD34EF', bins: [...hours(JAN1, 24, 1), ...hours(JAN1 + 3 * D, 24, 3)] }),
    ]),
  ]

  it('leaves the removed site out and every other site exactly as it was', () => {
    const before = processData(files(), cfg())
    const after = processData(files(), setSiteRemoved(cfg(), 'Ridge Loop', true))
    expect(before.sites.map((s) => s.site)).toEqual(['Example Trail', 'Ridge Loop'])
    expect(after.sites.map((s) => s.site)).toEqual(['Example Trail'])
    expect(after.sites[0]).toEqual(before.sites[0])
  })

  it('keeps the counters listed with their data amounts (so the site can be restored)', () => {
    const out = processData(files(), setSiteRemoved(cfg(), 'Ridge Loop', true))
    const ridge = out.rawNames.find((r) => r.rawName === 'Ridge Loop')
    expect(ridge).toMatchObject({ site: 'Ridge Loop', binCount: 48, rawTotal: 24 + 72, serials: ['CD34EF'] })
    expect(out.fileStats[0].bins).toBe(96)
  })

  it("replaces the site's own issues with one note saying how much data is left out", () => {
    const before = processData(files(), cfg())
    expect(byKind(before.issues, 'gap').map((i) => i.site)).toEqual(['Ridge Loop'])

    const out = processData(files(), setSiteRemoved(cfg(), 'Ridge Loop', true))
    expect(byKind(out.issues, 'gap')).toEqual([])
    expect(out.issues).toEqual([
      {
        kind: 'removed-site',
        level: 'info',
        message:
          'Site "Ridge Loop" is removed (your choice in Sites), so its 48 hours of data (Jan 1, 2025 – Jan 4, 2025) are left out ' +
          'of every result. The counter files are unchanged: restore the site in Sites to use this data again.',
        site: 'Ridge Loop',
        from: JAN1,
        to: JAN1 + 4 * D,
        count: 48,
      },
    ])
  })

  it('removes every counter of a combined site', () => {
    const f = file('f1', [
      log(0, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 24, 2) }),
      log(1, { rawName: 'Ridge Loop', serial: 'CD34EF', bins: hours(JAN1, 24, 1) }),
      log(2, { rawName: 'Ridge Lop', serial: 'EF56GH', bins: hours(JAN1 + D, 24, 1) }),
    ])
    let c = combineSites(cfg(), 'Ridge Lop', 'Ridge Loop', ['Ridge Lop']).config
    c = setSiteRemoved(c, 'Ridge Loop', true)
    const out = processData([f], c)
    expect(out.sites.map((s) => s.site)).toEqual(['Example Trail'])
    expect(removedSitesOf(out.rawNames, c)).toEqual([{ site: 'Ridge Loop', rawNames: ['Ridge Loop', 'Ridge Lop'], binCount: 48 }])
    expect(byKind(out.issues, 'removed-site').map((i) => i.count)).toEqual([48])
  })

  it('drops bins after device dedupe, so a counter renamed between downloads keeps its other name intact', () => {
    // One device (AB12CD) downloaded twice: first as "Test Name" (Jan 1–2), then renamed "Example Trail" with memory
    // not cleared (Jan 1–3). The overlap is named by the earliest download, so Jan 1–2 belongs to "Test Name".
    const f1 = file('f1', [log(0, { rawName: 'Test Name', bins: hours(JAN1, 48, 1), downloadedAt: t(2025, 1, 3) })])
    const f2 = file('f2', [log(0, { rawName: 'Example Trail', bins: hours(JAN1, 72, 1), downloadedAt: t(2025, 1, 4) })])
    const before = processData([f1, f2], cfg())
    const after = processData([f1, f2], setSiteRemoved(cfg(), 'Test Name', true))
    expect(before.sites.map((s) => [s.site, s.bins.length])).toEqual([
      ['Example Trail', 24],
      ['Test Name', 48],
    ])
    expect(after.sites).toEqual([before.sites[0]])
  })

  it('removes data for the site in files added later too (the flag belongs to the site name)', () => {
    const c = setSiteRemoved(cfg(), 'Ridge Loop', true)
    // Written with extra spaces in the later file: names are normalised before the site is looked up.
    const later = file('f2', [log(0, { rawName: ' Ridge  Loop ', serial: 'CD34EF', bins: hours(JAN1 + 10 * D, 5, 1) })])
    const out = processData([...files(), later], c)
    expect(out.sites.map((s) => s.site)).toEqual(['Example Trail'])
    expect(out.rawNames.find((r) => r.rawName === 'Ridge Loop')?.binCount).toBe(53)
  })

  it('reports nothing for a removed site that has no data, and keeps file-level issues', () => {
    const f = file('f1', [log(0, { rawName: 'Ridge Loop', serial: 'CD34EF', bins: [], noDataCollected: true })], {
      issues: [{ kind: 'other', level: 'warning', message: 'File-level note', count: 1 }],
    })
    const out = processData([f], setSiteRemoved(cfg(), 'Ridge Loop', true))
    expect(out.sites).toEqual([])
    expect(out.issues.map((i) => i.kind)).toEqual(['parse']) // the file-level note; no empty-log, no removed-site note
  })

  it('keeps exclusions for the removed site in the config (they apply again once restored)', () => {
    let c = addExclusion(cfg(), exclusionFromDays({ kind: 'site', name: 'Ridge Loop' }, '2025-01-01', '2025-01-01'))
    c = setSiteRemoved(c, 'Ridge Loop', true)
    expect(c.exclusions).toHaveLength(1)
    const restored = processData(files(), setSiteRemoved(c, 'Ridge Loop', false))
    expect(restored.sites.find((s) => s.site === 'Ridge Loop')?.excluded).toHaveLength(24)
  })
})

describe('removedSitesOf', () => {
  it('lists removed sites with data under the given config, sorted, and skips ones without data', () => {
    const rawNames = [
      { rawName: 'Example Trail', binCount: 10 },
      { rawName: 'Ridge Loop', binCount: 5 },
      { rawName: 'Valley Path', binCount: 0 },
      { rawName: 'Alpine Way', binCount: 2 },
    ]
    let c = setSiteRemoved(cfg(), 'Ridge Loop', true)
    c = setSiteRemoved(c, 'Valley Path', true)
    c = setSiteRemoved(c, 'Alpine Way', true)
    expect(removedSitesOf(rawNames, c)).toEqual([
      { site: 'Alpine Way', rawNames: ['Alpine Way'], binCount: 2 },
      { site: 'Ridge Loop', rawNames: ['Ridge Loop'], binCount: 5 },
    ])
    expect(removedSitesOf(rawNames, cfg())).toEqual([])
  })
})

/* ================================================================== */
/* Suggestions, analysis, engine, report                               */
/* ================================================================== */

describe('merge suggestions and analysis', () => {
  const pair = () => [
    file('f1', [
      log(0, { rawName: 'Ridge Loop', serial: 'CD34EF', bins: hours(JAN1, 72, 2) }),
      log(1, { rawName: 'Ridge Lopp', serial: 'EF56GH', bins: hours(JAN1 + 5 * D, 72, 2) }),
      log(2, { rawName: 'Example Trail', serial: 'AB12CD', bins: hours(JAN1, 72, 1) }),
    ]),
  ]

  it('does not suggest combining a name in a removed site', () => {
    expect(suggestMerges(processData(pair(), cfg()), cfg()).map((s) => s.id)).toEqual(['merge:Ridge Loop|Ridge Lopp'])
    const c = setSiteRemoved(cfg(), 'Ridge Lopp', true)
    expect(suggestMerges(processData(pair(), c), c)).toEqual([])
  })

  it('has no scope for a removed site and says so in the All-sites notes', () => {
    const c = setSiteRemoved(cfg(), 'Ridge Lopp', true)
    const a = analyze(processData(pair(), c), c)
    expect(a.scopes.map((s) => s.scope)).toEqual([ALL_SITES, 'Example Trail', 'Ridge Loop'])
    expect(a.scopes[0].notes).toContain('Removed from every result (by your choice in Sites): Ridge Lopp.')
    expect(a.scopes[1].notes.join(' ')).not.toContain('Removed')
  })

  it('has no scopes at all when every site is removed', () => {
    let c = setSiteRemoved(cfg(), 'Ridge Loop', true)
    c = setSiteRemoved(c, 'Ridge Lopp', true)
    c = setSiteRemoved(c, 'Example Trail', true)
    const a = analyze(processData(pair(), c), c)
    expect(a.scopes).toEqual([])
    expect(a.seasons).toEqual([])
  })
})

describe('engine and report', () => {
  const enc = new TextEncoder()
  const inputs = () => generateSampleFiles().map((f) => ({ name: f.name, bytes: enc.encode(f.text), addedAt: '2026-12-01T09:00:00' }))

  it('recomputes when a site is removed or restored, and other sites keep their numbers', async () => {
    const engine = new Engine()
    await engine.addFiles(inputs())
    const base = await engine.compute(defaultConfig())
    expect(base.sites.map((s) => s.site)).toEqual(['Nordic Loop', 'Ridge Trail', 'Ridge Trial', 'Valley Path'])
    expect(base.mergeSuggestions.map((s) => s.id)).toEqual(['merge:Ridge Trail|Ridge Trial'])

    // "Ridge Trial" shares a serial with "Ridge Trail": removing it must not move any bins to "Ridge Trail".
    const removed = await engine.compute(setSiteRemoved(defaultConfig(), 'Ridge Trial', true))
    expect(removed.sites.map((s) => s.site)).toEqual(['Nordic Loop', 'Ridge Trail', 'Valley Path'])
    for (const s of removed.sites) {
      const b = base.sites.find((x) => x.site === s.site)
      expect([s.bins, s.total]).toEqual([b?.bins, b?.total])
    }
    expect(removed.mergeSuggestions).toEqual([])
    expect(removed.rawNames.map((r) => r.rawName)).toEqual(base.rawNames.map((r) => r.rawName))
    expect(removed.analysis.scopes.map((s) => s.scope)).not.toContain('Ridge Trial')

    const restored = await engine.compute(setSiteRemoved(setSiteRemoved(defaultConfig(), 'Ridge Trial', true), 'Ridge Trial', false))
    expect(restored.sites.map((s) => [s.site, s.bins, s.total])).toEqual(base.sites.map((s) => [s.site, s.bins, s.total]))
  })

  it('names removed sites in the About sheet and leaves them out of the data sheets', async () => {
    const engine = new Engine()
    await engine.addFiles(inputs())
    await engine.compute(setSiteRemoved(defaultConfig(), 'Valley Path', true))
    const wb = await engine.buildWorkbook({ includeHourly: true, generatedAt: '2026-12-06T10:15:30' })
    const strings = strFromU8(unzipSync(wb)['xl/sharedStrings.xml'])
    expect(strings).toContain('Removed in Sites and left out of this whole report: Valley Path.')
    // The Quality sheet carries the removed-site note. Valley Path's hours (see engine-core.test.ts): file 1 has
    // 13,929 − 336 (gap) = 13,593, file 2 has 10,257, and 1,521 overlap: 13,593 + 10,257 − 1,521 = 22,329.
    expect(strings).toContain('<t xml:space="preserve">Removed site</t>')
    expect(strings).toContain('Site &quot;Valley Path&quot; is removed (your choice in Sites), so its 22,329 hours of data')
    const csv = await engine.buildHourlyCsv()
    expect(csv).not.toContain('Valley Path')
  })
})


describe('resetSiteSettings', () => {
  it('drops a leftover entry so a brand-new site name starts with default settings', () => {
    // Site "Old Ridge" (the counter "Ridge Lop" renamed) is removed; then its only counter gets a new site, "Ridge Lop
    // 2". The removed entry for "Old Ridge" is left behind with no counters.
    let c = assignCounter(cfg(), 'Ridge Lop', 'Old Ridge')
    c = setSiteRemoved(c, 'Old Ridge', true)
    c = resetSiteSettings(assignCounter(c, 'Ridge Lop', 'Ridge Lop 2'), 'Ridge Lop 2')
    expect(isSiteRemoved(c, siteOf(c, 'Ridge Lop'))).toBe(false)
    expect(isSiteRemoved(c, 'Old Ridge')).toBe(true)
    // Giving another counter a new site called "Old Ridge" must not silently remove it.
    const next = resetSiteSettings(assignCounter(c, 'Ridge Loop', 'Old Ridge'), 'Old Ridge')
    expect(siteOf(next, 'Ridge Loop')).toBe('Old Ridge')
    expect(isSiteRemoved(next, 'Old Ridge')).toBe(false)
    expect(next.sites).toEqual({})
    expect(isSiteRemoved(c, 'Old Ridge')).toBe(true) // input unchanged
  })
})
