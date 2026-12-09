/**
 * Engine snapshot with factory-default logs (SPEC §2.7): an empty "FRESH FROM FACTORY" log leaves no trace anywhere
 * (files, counter names, sites, data quality, suggestions, saved project), a factory log with rows is kept as
 * "FRESH FROM FACTORY (<serial>)" with one note, and a file holding only empty factory logs loads as a recognised file
 * with no counters. Names, serials and counts are invented; expected numbers are worked out by hand in comments.
 */
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Engine } from '../../src/engine/Engine'
import type { EngineFileInput, Snapshot } from '../../src/engine/protocol'
import { defaultConfig } from '../../src/lib/config'
import { planIngest } from '../../src/lib/ingest'
import { FACTORY_NAME } from '../../src/lib/names'
import { buildCounterFile, emptyLog, hourlyLog, ms, utf8Bytes, type LogSpec } from '../fixtures/counterText'

const ADDED_AT = '2026-12-01T09:00:00'
const KEPT = 'FRESH FROM FACTORY (AB12CD)'
const FACTORY_NOTE =
  'This counter still has its factory name ("FRESH FROM FACTORY"), so its data is listed as ' +
  '"FRESH FROM FACTORY (AB12CD)" using its serial number. In Sites, rename it or combine it with the trail it was ' +
  'installed on.'

const input = (name: string, logs: LogSpec[]): EngineFileInput => ({
  name,
  bytes: utf8Bytes(buildCounterFile({ logs, dockTrailer: true })),
  addedAt: ADDED_AT,
})

/** Empty factory logs use serials that appear nowhere else, so "no trace" can be checked on the whole snapshot. */
const emptyFactoryNoData = emptyLog({ serial: 'ZX99QW', name: FACTORY_NAME, counterClock: '00-00-00,00:00:03' })
const emptyFactoryNoRows: LogSpec = { serial: 'QR56ST', name: 'Fresh From Factory   ', rows: [] }
const EMPTY_SERIALS = /ZX99QW|QR56ST|MN78OP/

/**
 * jan.TXT: empty factory log, factory counter AB12CD with 48 hourly rows (counts 2 → 96), real counter Ridge Loop.
 * mar.TXT: the same counter AB12CD, now configured as "North Trail" (24 rows of 5 → 120), and an empty factory log.
 * factory-only.TXT: nothing but empty factory logs.
 */
function inputs(): EngineFileInput[] {
  return [
    input('jan.TXT', [
      emptyFactoryNoData,
      hourlyLog({ serial: 'AB12CD', name: FACTORY_NAME, from: ms(2025, 1, 10), hours: 48, count: () => 2 }),
      hourlyLog({ serial: 'EF34GH', name: 'Ridge Loop', from: ms(2025, 1, 10), hours: 48, count: () => 3 }),
    ]),
    input('mar.TXT', [
      hourlyLog({ serial: 'AB12CD', name: 'North Trail', from: ms(2025, 3, 1), hours: 24, count: () => 5 }),
      emptyFactoryNoRows,
    ]),
    input('factory-only.TXT', [emptyFactoryNoData, emptyFactoryNoRows, emptyLog({ serial: 'MN78OP', name: FACTORY_NAME })]),
  ]
}

/** The parts of a snapshot that depend only on the data and config (not on rev, timing or project membership). */
function dataOf(s: Snapshot) {
  return {
    files: s.files.map(({ inProject: _p, ...f }) => f),
    rawNames: s.rawNames,
    sites: s.sites,
    issues: s.issues,
    analysis: s.analysis,
    mergeSuggestions: s.mergeSuggestions,
    exclusionSuggestions: s.exclusionSuggestions,
    ignoredExclusionSuggestions: s.ignoredExclusionSuggestions,
  }
}

describe('Engine: factory-default logs', () => {
  it('drops empty factory logs without a trace and keeps the factory counter with rows', async () => {
    const engine = new Engine()
    const added = await engine.addFiles(inputs())
    expect(added.rejected).toEqual([])
    expect(added.duplicates).toEqual([])
    expect(added.added.map((f) => [f.name, f.recognised, f.logs.map((l) => [l.index, l.rawName])])).toEqual([
      ['jan.TXT', true, [[0, KEPT], [1, 'Ridge Loop']]],
      ['mar.TXT', true, [[0, 'North Trail']]],
      ['factory-only.TXT', true, []],
    ])

    const snap = await engine.compute(defaultConfig())

    // No trace of the empty factory logs anywhere in the snapshot.
    expect(JSON.stringify(snap)).not.toMatch(EMPTY_SERIALS)
    expect(snap.issues.filter((i) => i.kind === 'empty-log')).toEqual([])
    expect(snap.issues.filter((i) => i.fileName === 'factory-only.TXT')).toEqual([])
    for (const f of snap.files) for (const i of f.issues) expect(i.kind).toBe('factory-name')

    // Files: the factory-only file is recognised, with no counters and nothing loaded from it.
    const byName = new Map(snap.files.map((f) => [f.name, f]))
    expect(byName.get('factory-only.TXT')).toMatchObject({ recognised: true, logs: [], issues: [] })
    expect(byName.get('factory-only.TXT')!.stats).toMatchObject({ bins: 0, newBins: 0, quarantinedBins: 0, counters: [] })
    expect(byName.get('jan.TXT')!.logs.map((l) => [l.rawName, l.serial, l.bins, l.total])).toEqual([
      [KEPT, 'AB12CD', 48, 96],
      ['Ridge Loop', 'EF34GH', 48, 144],
    ])
    expect(byName.get('jan.TXT')!.issues).toEqual([expect.objectContaining({ kind: 'factory-name', logIndex: 0, message: FACTORY_NOTE })])
    expect(byName.get('mar.TXT')!.issues).toEqual([])

    // Counter names and sites: three counters, three sites; the factory counter keeps its own data.
    expect(snap.rawNames.map((r) => [r.rawName, r.site, r.serials, r.binCount, r.rawTotal])).toEqual([
      [KEPT, KEPT, ['AB12CD'], 48, 96],
      ['North Trail', 'North Trail', ['AB12CD'], 24, 120],
      ['Ridge Loop', 'Ridge Loop', ['EF34GH'], 48, 144],
    ])
    expect(snap.sites.map((s) => [s.site, s.rawNames, s.bins, s.total])).toEqual([
      [KEPT, [KEPT], 48, 96],
      ['North Trail', ['North Trail'], 24, 120],
      ['Ridge Loop', ['Ridge Loop'], 48, 144],
    ])

    // Data quality: exactly one note about the factory name, tied to its site and counter.
    expect(snap.issues.filter((i) => /factory/i.test(i.message))).toEqual([
      {
        kind: 'parse',
        level: 'info',
        message: FACTORY_NOTE,
        site: KEPT,
        rawName: KEPT,
        fileId: byName.get('jan.TXT')!.id,
        fileName: 'jan.TXT',
        logIndex: 0,
        firstLine: expect.any(Number),
        lastLine: expect.any(Number),
        count: 1,
      },
    ])

    // Suggestions: only the same-serial link from the factory name to the counter's later real name.
    // The factory name is a placeholder, so the suggested target is the real trail name (SPEC §2.7).
    expect(snap.mergeSuggestions.map((s) => [s.a, s.b, s.reason, s.into])).toEqual([[KEPT, 'North Trail', 'same-serial', 'North Trail']])
  })

  it('shows the factory note in the spreadsheet Quality sheet', async () => {
    const engine = new Engine()
    await engine.addFiles(inputs())
    await engine.compute(defaultConfig())
    const wb = unzipSync(await engine.buildWorkbook({ includeHourly: false, generatedAt: '2026-12-06T10:00:00' }))
    const strings = strFromU8(wb['xl/sharedStrings.xml']).replace(/&quot;/g, '"')
    expect(strings).toContain(FACTORY_NOTE)
    expect(strings).not.toMatch(EMPTY_SERIALS)
  })

  it('a file of only empty factory logs loads on its own as a recognised file with no counters', async () => {
    const engine = new Engine()
    const [, , only] = inputs()
    const added = await engine.addFiles([only])
    expect(added.rejected).toEqual([])
    expect(added.added).toEqual([expect.objectContaining({ name: 'factory-only.TXT', recognised: true, logs: [], issues: [] })])
    const snap = await engine.compute(defaultConfig())
    expect(snap.files).toHaveLength(1)
    expect(snap.rawNames).toEqual([])
    expect(snap.sites).toEqual([])
    expect(snap.issues).toEqual([])
    expect(snap.mergeSuggestions).toEqual([])
  })

  it('two factory counters with rows and different serials: two sites, both kept in full, no suggestion', async () => {
    const engine = new Engine()
    // Same 48 hours, so with one shared name the default overlap policy would have kept only one counter's values.
    await engine.addFiles([
      input('pair.TXT', [
        hourlyLog({ serial: 'CD34EF', name: FACTORY_NAME, from: ms(2025, 1, 10), hours: 48, count: () => 1 }),
        hourlyLog({ serial: 'GH56JK', name: FACTORY_NAME, from: ms(2025, 1, 10), hours: 48, count: () => 4 }),
      ]),
    ])
    const snap = await engine.compute(defaultConfig())
    expect(snap.sites.map((s) => [s.site, s.devices, s.total, s.deviceOverlapHours])).toEqual([
      ['FRESH FROM FACTORY (CD34EF)', ['CD34EF'], 48, 0],
      ['FRESH FROM FACTORY (GH56JK)', ['GH56JK'], 192, 0],
    ])
    expect(snap.mergeSuggestions).toEqual([])
    expect(snap.issues.filter((i) => i.kind === 'parse').map((i) => i.rawName)).toEqual([
      'FRESH FROM FACTORY (CD34EF)',
      'FRESH FROM FACTORY (GH56JK)',
    ])
  })

  it('save and restore: knownCounterNames leaves out dropped logs, and the restored project gives the same results', async () => {
    const engine = new Engine()
    const files = inputs()
    await engine.addFiles(files)
    const before = await engine.compute(defaultConfig())
    const { zip, config } = await engine.buildProjectZip({ savedAt: '2026-12-06T10:15:30' })

    expect(config.knownCounterNames).toEqual([KEPT, 'North Trail', 'Ridge Loop'])
    // Every file is kept byte for byte, including the one with no counters.
    expect(config.files.map((f) => f.originalName)).toEqual(['jan.TXT', 'mar.TXT', 'factory-only.TXT'])
    const unzipped = unzipSync(zip)
    files.forEach((f) => expect(unzipped[`data/${f.name}`]).toEqual(f.bytes))

    const plan = await planIngest([{ path: 'project.zip', bytes: zip }])
    expect(plan.projectError).toBeNull()
    expect(plan.rejected).toEqual([])
    const project = plan.project!
    expect(project.warnings).toEqual([])
    const restored = new Engine()
    const res = await restored.addFiles(project.files.map((f) => ({ name: f.entry.originalName, bytes: f.bytes!, addedAt: f.entry.addedAt })))
    expect(res.rejected).toEqual([])
    const after = await restored.compute(project.config)

    expect(dataOf(after)).toEqual(dataOf(before))
    expect(after.files.every((f) => f.inProject)).toBe(true)
    // Nothing is "new" after the restore: every counter name present is a known one.
    const known = new Set(project.config.knownCounterNames)
    expect(after.rawNames.filter((r) => !known.has(r.rawName))).toEqual([])
    expect(JSON.stringify(after)).not.toMatch(EMPTY_SERIALS)
  })
})
