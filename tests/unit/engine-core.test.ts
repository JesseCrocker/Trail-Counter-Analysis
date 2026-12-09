/**
 * Engine (src/engine/Engine.ts): file handling (add / duplicate / reject / remove / clear), canonical order
 * (SPEC §5: config.files order, then load order), layered memoisation, Snapshot contents and exports.
 *
 * Expected numbers are derived by hand from the generator ranges documented in src/lib/sample.ts (arithmetic in
 * comments) or from small synthetic fixtures built here; nothing comes from manufacturer software.
 */
import { unzipSync, strFromU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildCounterFile, dailyLog, hourlyLog, ms, utf8Bytes } from '../fixtures/counterText'
import { Engine } from '../../src/engine/Engine'
import type { EngineFileInput } from '../../src/engine/protocol'
import {
  addExclusion,
  defaultConfig,
  dismissSuggestion,
  exclusionFromDays,
  SEASON_PRESETS,
  setSeason,
  setSiteSettings,
  undismissSuggestions,
  updateExclusion,
} from '../../src/lib/config'
import { sha256Hex } from '../../src/lib/hash'
import { formatDate } from '../../src/lib/time'
import { dayStart, parseIsoLocal } from '../../src/lib/time'
import { generateSampleFiles } from '../../src/lib/sample'
import type { ProjectConfig, ProjectFileEntry } from '../../src/lib/types'

const enc = new TextEncoder()
const ADDED_AT = '2026-12-01T09:00:00'

function sampleInputs(): EngineFileInput[] {
  return generateSampleFiles().map((f) => ({ name: f.name, bytes: enc.encode(f.text), addedAt: ADDED_AT }))
}

/** Hours per counter in the two sample files and their re-downloaded overlap (see integration-engine.test.ts). */
const HOURS_FILE1 = 13_929 // Nov 1 2022 – Jun 3 2024 08:00: 580 d × 24 + 9
const HOURS_FILE2 = 10_257 // Apr 1 2024 – Jun 2 2025 08:00: 427 d × 24 + 9
const OVERLAP = 1_521 // Apr 1 – Jun 3 2024 08:00: 63 d × 24 + 9
const GAP_HOURS = 336 // Valley Path skips Aug 5–18 2023 in file 1

async function entry(input: EngineFileInput): Promise<ProjectFileEntry> {
  return {
    path: `data/${input.name}`,
    originalName: input.name,
    sha256: await sha256Hex(input.bytes),
    size: input.bytes.length,
    addedAt: ADDED_AT,
  }
}

async function loaded(): Promise<{ engine: Engine; inputs: EngineFileInput[]; ids: string[] }> {
  const engine = new Engine()
  const inputs = sampleInputs()
  const res = await engine.addFiles(inputs)
  return { engine, inputs, ids: res.added.map((f) => f.id) }
}

describe('Engine files', () => {
  it('adds recognised files with per-log summaries (no stats before compute)', async () => {
    const engine = new Engine()
    const res = await engine.addFiles(sampleInputs())
    expect(res.duplicates).toEqual([])
    expect(res.rejected).toEqual([])
    expect(res.added.map((f) => f.name)).toEqual(['demo-download-2024-06.TXT', 'demo-download-2025-06.TXT'])
    const [f1, f2] = res.added
    expect(f1.id).toMatch(/^[0-9a-f]{64}$/)
    expect(f1).toMatchObject({ recognised: true, addedAt: ADDED_AT, stats: null, inProject: false })
    expect(f1.logs.map((l) => [l.rawName, l.serial, l.bins])).toEqual([
      ['Nordic Loop', 'DEMO01', HOURS_FILE1],
      ['Ridge Trail', 'DEMO02', HOURS_FILE1],
      ['Valley Path', 'DEMO03', HOURS_FILE1 - GAP_HOURS],
    ])
    expect(f2.logs.map((l) => l.rawName)).toEqual(['Nordic Loop', 'Ridge Trial', 'Valley Path'])
    expect(f1.logs[0]).toMatchObject({ period: 1, binHours: 1, first: ms(2022, 11, 1), last: ms(2024, 6, 3, 8), quarantined: 0 })
    expect(f1.logs[0].total).toBeGreaterThan(0)
  })

  it('defaults addedAt to the current local wall-clock time', async () => {
    const engine = new Engine()
    const [f] = generateSampleFiles()
    const res = await engine.addFiles([{ name: f.name, bytes: enc.encode(f.text) }])
    expect(res.added[0].addedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
  })

  it('skips files identical to a loaded one (also within one call) and names the loaded file', async () => {
    const { engine, inputs } = await loaded()
    const again = await engine.addFiles([
      { name: 'copy of file 1.TXT', bytes: inputs[0].bytes.slice() },
      { name: 'renamed.TXT', bytes: inputs[1].bytes.slice() },
    ])
    expect(again.added).toEqual([])
    expect(again.duplicates).toEqual([
      { name: 'copy of file 1.TXT', existingName: 'demo-download-2024-06.TXT' },
      { name: 'renamed.TXT', existingName: 'demo-download-2025-06.TXT' },
    ])
    const fresh = new Engine()
    const one = sampleInputs()[0]
    const res = await fresh.addFiles([one, { ...one, name: 'twin.TXT' }])
    expect(res.added).toHaveLength(1)
    expect(res.duplicates).toEqual([{ name: 'twin.TXT', existingName: one.name }])
  })

  it('rejects files that are not counter files without keeping them', async () => {
    const { engine } = await loaded()
    const res = await engine.addFiles([
      { name: 'notes.txt', bytes: enc.encode('Shopping list\r\nmilk\r\neggs\r\n') },
      { name: 'empty.txt', bytes: new Uint8Array(0) },
    ])
    expect(res.added).toEqual([])
    expect(res.rejected.map((r) => r.name)).toEqual(['notes.txt', 'empty.txt'])
    for (const r of res.rejected) expect(r.reason).toMatch(/^Not a recognised counter file/)
    const snap = await engine.compute(defaultConfig())
    expect(snap.files).toHaveLength(2)
    // A rejected file is not remembered: the same bytes are rejected again, not reported as a duplicate.
    const again = await engine.addFiles([{ name: 'notes.txt', bytes: enc.encode('Shopping list\r\nmilk\r\neggs\r\n') }])
    expect(again.rejected).toHaveLength(1)
    expect(again.duplicates).toEqual([])
  })

  it('removes a file and clears everything', async () => {
    const { engine, ids } = await loaded()
    const s1 = await engine.compute(defaultConfig())
    expect(s1.files.map((f) => f.id)).toEqual(ids)
    await engine.removeFile(ids[0])
    await engine.removeFile('not-a-loaded-id')
    const s2 = await engine.compute(defaultConfig())
    expect(s2.rev).toBe(s1.rev + 1)
    expect(s2.files.map((f) => f.id)).toEqual([ids[1]])
    // Only file 2 is left: Ridge Trail exists only through the overlap hours file 2 doesn't name that way.
    expect(s2.sites.map((s) => s.site)).toEqual(['Nordic Loop', 'Ridge Trial', 'Valley Path'])
    expect(s2.sites[0].bins).toBe(HOURS_FILE2)

    await engine.clear()
    const s3 = await engine.compute(defaultConfig())
    expect(s3.rev).toBe(s2.rev + 1)
    expect(s3.files).toEqual([])
    expect(s3.sites).toEqual([])
    expect(s3.analysis.scopes).toEqual([])
    expect(s3.hourlyRows).toBe(0)
    // Removed files can be added again.
    const back = await engine.addFiles(sampleInputs())
    expect(back.added).toHaveLength(2)
  })

  it('runs calls in order: a compute sent right after addFiles sees the files', async () => {
    const engine = new Engine()
    const adding = engine.addFiles(sampleInputs())
    const computing = engine.compute(defaultConfig())
    const [res, snap] = await Promise.all([adding, computing])
    expect(res.added).toHaveLength(2)
    expect(snap.files).toHaveLength(2)
  })

  it('lists parse issues per file with the log index, and in snapshot.issues as kind "parse"', async () => {
    const text = buildCounterFile({
      logs: [
        hourlyLog({ serial: 'TS0001', name: 'Test Trail', from: ms(2025, 3, 1), hours: 48, endOfData: false }),
      ],
    })
    const engine = new Engine()
    const res = await engine.addFiles([{ name: 'cut.TXT', bytes: utf8Bytes(text), addedAt: ADDED_AT }])
    const issue = res.added[0].issues.find((i) => i.kind === 'possibly-truncated')
    expect(issue).toBeDefined()
    expect(issue?.logIndex).toBe(0)
    const snap = await engine.compute(defaultConfig())
    expect(snap.files[0].issues).toEqual(res.added[0].issues)
    expect(snap.issues.some((q) => q.kind === 'parse' && q.fileName === 'cut.TXT')).toBe(true)
  })
})

describe('Engine canonical order', () => {
  it('puts files listed in config.files first (in that order), then the rest by load order', async () => {
    const engine = new Engine()
    const inputs = sampleInputs()
    const extra: EngineFileInput = {
      name: 'extra.TXT',
      bytes: utf8Bytes(buildCounterFile({ logs: [hourlyLog({ serial: 'EX0001', name: 'Extra Trail', from: ms(2025, 1, 1), hours: 24 })] })),
      addedAt: ADDED_AT,
    }
    await engine.addFiles([inputs[0], extra, inputs[1]])
    const [e1, e2] = await Promise.all([entry(inputs[0]), entry(inputs[1])])

    const unlisted = await engine.compute(defaultConfig())
    expect(unlisted.files.map((f) => f.name)).toEqual(['demo-download-2024-06.TXT', 'extra.TXT', 'demo-download-2025-06.TXT'])
    expect(unlisted.files.every((f) => !f.inProject)).toBe(true)
    // Load order: file 1 first, so file 2's re-downloaded overlap is "already loaded" (3 counters × 1,521 h).
    expect(unlisted.files[2].stats).toMatchObject({ duplicateBins: 3 * OVERLAP, newBins: 3 * (HOURS_FILE2 - OVERLAP) })
    expect(unlisted.files[0].stats).toMatchObject({ duplicateBins: 0 })

    const listed: ProjectConfig = { ...defaultConfig(), files: [e2, e1, { ...e2 }] }
    const snap = await engine.compute(listed)
    expect(snap.files.map((f) => f.name)).toEqual(['demo-download-2025-06.TXT', 'demo-download-2024-06.TXT', 'extra.TXT'])
    expect(snap.files.map((f) => f.inProject)).toEqual([true, true, false])
    // File 2 now comes first, so file 1's overlap hours are the duplicates.
    expect(snap.files[1].stats).toMatchObject({ duplicateBins: 3 * OVERLAP })
    expect(snap.files[0].stats).toMatchObject({ duplicateBins: 0, newBins: 3 * HOURS_FILE2 })
    expect(engine.runs.process).toBe(2)
  })

  it('ignores config.files entries that are not loaded', async () => {
    const { engine } = await loaded()
    const ghost: ProjectFileEntry = { path: 'data/x.TXT', originalName: 'x.TXT', sha256: 'f'.repeat(64), size: 1, addedAt: ADDED_AT }
    const snap = await engine.compute({ ...defaultConfig(), files: [ghost] })
    expect(snap.files.map((f) => f.name)).toEqual(['demo-download-2024-06.TXT', 'demo-download-2025-06.TXT'])
  })
})

describe('Engine memoisation', () => {
  it('returns the same snapshot object for an identical config and file set', async () => {
    const { engine } = await loaded()
    const config = defaultConfig()
    const a = await engine.compute(config)
    const b = await engine.compute(structuredClone(config))
    expect(b).toBe(a)
    expect(engine.runs).toMatchObject({ process: 1, analyze: 1, snapshots: 1 })
  })

  it('re-runs only the layers whose inputs changed', async () => {
    const { engine } = await loaded()
    let config = defaultConfig()
    const s0 = await engine.compute(config)
    expect(engine.runs).toMatchObject({ process: 1, analyze: 1, mergeSuggestions: 1, exclusionSuggestions: 1, seasonSuggestion: 1 })

    // Season only: analysis re-runs, processing does not.
    config = setSeason(config, { ...config.season, preset: 'winter', ...SEASON_PRESETS.winter })
    const s1 = await engine.compute(config)
    expect(s1.rev).toBe(s0.rev + 1)
    expect(s1.analysis.periodNoun).toBe('Season')
    expect(engine.runs).toMatchObject({ process: 1, analyze: 2, mergeSuggestions: 1, exclusionSuggestions: 1, seasonSuggestion: 2 })
    expect(s1.rawNames).toBe(s0.rawNames)

    // Project name only: a new snapshot, nothing recomputed.
    config = { ...config, projectName: 'Renamed' }
    const s2 = await engine.compute(config)
    expect(s2.rev).toBe(s1.rev + 1)
    expect(s2.config.projectName).toBe('Renamed')
    expect(s2.analysis).toBe(s1.analysis)
    expect(engine.runs).toMatchObject({ process: 1, analyze: 2 })

    // Site notes only (SPEC §9: no recompute), but the snapshot shows the new note.
    config = setSiteSettings(config, 'Valley Path', { notes: 'Gate counter' })
    const s3 = await engine.compute(config)
    expect(s3.sites.find((s) => s.site === 'Valley Path')?.settings.notes).toBe('Gate counter')
    expect(engine.runs).toMatchObject({ process: 1, analyze: 2 })

    // Halving changes processing.
    config = setSiteSettings(config, 'Valley Path', { halve: true })
    const s4 = await engine.compute(config)
    const valley = (s: typeof s3) => s.sites.find((x) => x.site === 'Valley Path')!
    expect(valley(s4).total).toBeCloseTo(valley(s3).total / 2, 6)
    expect(engine.runs).toMatchObject({ process: 2, analyze: 3 })

    // Exclusion added: processing re-runs; then only its reason changes: nothing re-runs.
    config = addExclusion(config, exclusionFromDays({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14', '2024-01-14', 'Spike'))
    const s5 = await engine.compute(config)
    expect(valley(s5)).toBeDefined()
    expect(s5.sites.find((x) => x.site === 'Nordic Loop')?.excludedBins).toBe(24)
    expect(engine.runs.process).toBe(3)
    config = updateExclusion(config, config.exclusions[0].id, { reason: 'Malfunction' })
    const s6 = await engine.compute(config)
    expect(s6.rev).toBe(s5.rev + 1)
    expect(s6.analysis).toBe(s5.analysis)
    expect(engine.runs).toMatchObject({ process: 3, analyze: 4 })

    // Dismissing a suggestion re-runs the merge suggestions only: exclusion suggestions are found without reading
    // the dismissed ids (they are only split again into the lists to review and ignored).
    const merges = s6.mergeSuggestions
    expect(merges.length).toBeGreaterThan(0)
    config = dismissSuggestion(config, merges[0].id)
    const s7 = await engine.compute(config)
    expect(s7.mergeSuggestions.map((m) => m.id)).not.toContain(merges[0].id)
    expect(s7.analysis).toBe(s6.analysis)
    expect(engine.runs).toMatchObject({ process: 3, analyze: 4, mergeSuggestions: 4, exclusionSuggestions: 3 })
  })

  it('moves an ignored exclusion suggestion to ignoredExclusionSuggestions and back without re-detecting', async () => {
    const { engine } = await loaded()
    let config = defaultConfig()
    const s0 = await engine.compute(config)
    expect(s0.exclusionSuggestions.length).toBeGreaterThan(0)
    expect(s0.ignoredExclusionSuggestions).toEqual([])
    const target = s0.exclusionSuggestions[0]
    const runs = engine.runs.exclusionSuggestions

    config = dismissSuggestion(config, target.id)
    const s1 = await engine.compute(config)
    expect(s1.exclusionSuggestions.map((s) => s.id)).toEqual(s0.exclusionSuggestions.slice(1).map((s) => s.id))
    expect(s1.ignoredExclusionSuggestions).toEqual([target])
    expect(engine.runs.exclusionSuggestions).toBe(runs)
    // The ignored suggestion keeps its hourly profile (the same profiles, not recomputed), so its chart still shows.
    expect(['high-day', 'spike-hour']).toContain(target.kind)
    expect(s1.suggestionDays).toBe(s0.suggestionDays)
    expect(s1.suggestionDays.some((p) => p.site === target.site && formatDate(p.date) === target.start.slice(0, 10))).toBe(true)

    config = undismissSuggestions(config, [target.id])
    const s2 = await engine.compute(config)
    expect(s2.exclusionSuggestions).toEqual(s0.exclusionSuggestions)
    expect(s2.ignoredExclusionSuggestions).toEqual([])
    expect(engine.runs.exclusionSuggestions).toBe(runs)

    // An exclusion covering an ignored suggestion takes it out of the ignored list too.
    config = dismissSuggestion(config, target.id)
    config = addExclusion(config, { appliesTo: { kind: 'site', name: target.site }, start: target.start, end: target.end, reason: 'Spike' })
    const s3 = await engine.compute(config)
    expect(s3.ignoredExclusionSuggestions).toEqual([])
    expect(s3.exclusionSuggestions.map((s) => s.id)).not.toContain(target.id)
    expect(engine.runs.exclusionSuggestions).toBe(runs + 1)
  })

  it('recomputes after files are added or removed even when the config is unchanged', async () => {
    const engine = new Engine()
    const [i1, i2] = sampleInputs()
    await engine.addFiles([i1])
    const config = defaultConfig()
    const a = await engine.compute(config)
    await engine.addFiles([i2])
    const b = await engine.compute(config)
    expect(b).not.toBe(a)
    expect(b.files).toHaveLength(2)
    expect(engine.runs.process).toBe(2)
  })
})

describe('Engine snapshot contents', () => {
  it('profiles hour by hour the days of the high-day and spike-hour suggestions', async () => {
    const { engine } = await loaded()
    const snap = await engine.compute(defaultConfig())
    const key = (site: string, date: number) => `${site}|${date}`
    const expected = new Set(
      snap.exclusionSuggestions.filter((s) => s.kind !== 'zero-run').map((s) => key(s.site, dayStart(parseIsoLocal(s.start) as number))),
    )
    expect(expected.size).toBeGreaterThan(0)
    expect(new Set(snap.suggestionDays.map((p) => key(p.site, p.date)))).toEqual(expected)

    // The sample's malfunction adds 300–699 users to each hour from 02:00 to 06:00 on Jan 14, 2024 (src/lib/sample.ts).
    const jan14 = snap.suggestionDays.find((p) => p.site === 'Nordic Loop' && p.date === ms(2024, 1, 14))
    expect(jan14).toBeDefined()
    for (const h of [2, 3, 4, 5]) expect(jan14!.hours[h]).toBeGreaterThanOrEqual(300)
    expect(jan14!.hours.every((v) => v !== null)).toBe(true)
    expect(jan14!.typical).not.toBeNull()
    expect(jan14!.typicalDays).toBeGreaterThanOrEqual(7)
    for (const h of [2, 3, 4, 5]) expect(jan14!.typical![h]).toBeLessThan(300)

    // Excluding the day removes its suggestions and so its profile.
    const config = addExclusion(defaultConfig(), exclusionFromDays({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14', '2024-01-14'))
    const after = await engine.compute(config)
    expect(after.suggestionDays.some((p) => p.site === 'Nordic Loop' && p.date === ms(2024, 1, 14))).toBe(false)
  })

  it('summarises sites from the processed series and settings from the config', async () => {
    const { engine } = await loaded()
    const config = setSiteSettings(defaultConfig(), 'Valley Path', { halve: true, includeInAll: false })
    const snap = await engine.compute(config)
    expect(snap.config).toBe(config)
    expect(snap.sites.map((s) => s.site)).toEqual(['Nordic Loop', 'Ridge Trail', 'Ridge Trial', 'Valley Path'])
    const valley = snap.sites[3]
    expect(valley.settings).toMatchObject({ halve: true, includeInAll: false, deviceOverlap: 'one' })
    // Unique Valley Path hours: file 1 (minus the gap) + file 2 − overlap.
    expect(valley.bins).toBe(HOURS_FILE1 - GAP_HOURS + HOURS_FILE2 - OVERLAP)
    expect(valley.first).toBe(ms(2022, 11, 1))
    expect(valley.last).toBe(ms(2025, 6, 2, 8))
    const rawTotal = snap.rawNames.find((r) => r.rawName === 'Valley Path')!.rawTotal
    expect(valley.total).toBeCloseTo(rawTotal / 2, 6)
    expect(snap.hourlyRows).toBe(snap.sites.reduce((a, s) => a + s.bins, 0))
    expect(snap.computeMs).toBeGreaterThanOrEqual(0)
    expect(snap.analysis.scopes[0].sites).toEqual(['Nordic Loop', 'Ridge Trail', 'Ridge Trial'])
    expect(snap.mergeSuggestions.some((m) => m.a === 'Ridge Trail' && m.b === 'Ridge Trial')).toBe(true)
  })

  it('reports an excluded-only site with its whole-record range', async () => {
    const text = buildCounterFile({ logs: [dailyLog({ serial: 'DY0001', name: 'Daily Trail', from: ms(2025, 3, 1), days: 10, count: () => 12 })] })
    const engine = new Engine()
    await engine.addFiles([{ name: 'daily.TXT', bytes: utf8Bytes(text), addedAt: ADDED_AT }])
    const config = addExclusion(defaultConfig(), exclusionFromDays({ kind: 'all' }, '2025-03-01', '2025-03-10'))
    const snap = await engine.compute(config)
    expect(snap.sites).toHaveLength(1)
    expect(snap.sites[0]).toMatchObject({ bins: 0, total: 0, excludedBins: 10, excludedValue: 120, first: ms(2025, 3, 1), last: ms(2025, 3, 10), hasCoarse: true })
  })
})

describe('Engine exports', () => {
  it('refuses to export before anything was computed', async () => {
    const engine = new Engine()
    await expect(engine.buildWorkbook({ includeHourly: false, generatedAt: '2026-12-06T10:00:00' })).rejects.toThrow(/Nothing has been calculated/)
    await expect(engine.buildHourlyCsv()).rejects.toThrow(/Nothing has been calculated/)
    await expect(engine.buildProjectZip({ savedAt: '2026-12-06T10:00:00' })).rejects.toThrow(/Nothing has been calculated/)
    // The queue keeps working after a failed call.
    await engine.addFiles(sampleInputs())
    expect((await engine.compute(defaultConfig())).files).toHaveLength(2)
  })

  it('builds the project zip from the canonical files, byte for byte, with every counter name', async () => {
    const { engine, inputs } = await loaded()
    const e2 = await entry(inputs[1])
    await engine.compute({ ...defaultConfig(), files: [e2] })
    const { zip, config } = await engine.buildProjectZip({ savedAt: '2026-12-06T10:15:30' })
    expect(config.savedAt).toBe('2026-12-06T10:15:30')
    expect(config.appVersion).toBe('0.1.0')
    expect(config.files.map((f) => f.originalName)).toEqual(['demo-download-2025-06.TXT', 'demo-download-2024-06.TXT'])
    expect(config.knownCounterNames).toEqual(['Nordic Loop', 'Ridge Trail', 'Ridge Trial', 'Valley Path'])
    const files = unzipSync(zip)
    expect(JSON.parse(strFromU8(files['config.json']))).toEqual(config)
    expect(files['data/demo-download-2024-06.TXT']).toEqual(inputs[0].bytes)
    expect(files['data/demo-download-2025-06.TXT']).toEqual(inputs[1].bytes)
    expect(strFromU8(files['README.txt'])).toContain('Independent open-source tool')
  })

  it('exports from the latest config, catching up with files added since the last compute', async () => {
    const engine = new Engine()
    const [i1, i2] = sampleInputs()
    await engine.addFiles([i1])
    await engine.compute(defaultConfig())
    await engine.addFiles([i2])
    const csv = await engine.buildHourlyCsv()
    const lines = csv.split('\r\n').filter(Boolean)
    // 4 sites: unique hours of every counter (Ridge Trail / Ridge Trial split at the end of file 1's hours).
    const expected = 3 * (HOURS_FILE1 + HOURS_FILE2 - OVERLAP) - GAP_HOURS
    expect(lines.length).toBe(1 + expected)
    expect(lines[0]).toBe('﻿Site,Start,Hours,Users')
    const wb = await engine.buildWorkbook({ includeHourly: false, generatedAt: '2026-12-06T10:00:00' })
    expect(Object.keys(unzipSync(wb))).toContain('xl/workbook.xml')
  })
})
