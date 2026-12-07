/**
 * Engine integration (SPEC §2, §4–§7, §8.4): synthetic demo data (src/lib/sample.ts) → parseFile → processData
 * (canonical order) → analyze → suggestions → project zip → planIngest (real validateConfig) → parse again.
 *
 * Expected values are either derived by hand from the generator's documented ranges (arithmetic in comments) or
 * computed in this file by `referenceRows`, a minimal reader of the generated text that shares no code with the
 * parser or the pipeline (regexes on "*Serial Number", "*Counter name" and data rows, then a (serial, hour) dedupe
 * where the earlier download's name wins). No value comes from any manufacturer software.
 *
 * The last block runs only when a real counter file exists in sample-data/ (never committed, SPEC §1.3). It finds
 * the file at runtime and asserts aggregate invariants only: no site names or serials appear in this file.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildCounterFile, dailyLog, detectionRows, hourlyLog, regularRows, utf8Bytes } from '../fixtures/counterText'
import { analyze } from '../../src/lib/analyze'
import {
  addExclusion,
  assignCounter,
  combineSites,
  defaultConfig,
  dismissSuggestion,
  exclusionFromDays,
  exclusionFromMs,
  SEASON_PRESETS,
  setSeason,
  setSiteSettings,
  siteOf,
} from '../../src/lib/config'
import { sha256Hex } from '../../src/lib/hash'
import { planIngest, type InputItem } from '../../src/lib/ingest'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { buildProjectZip } from '../../src/lib/project'
import { generateSampleFiles } from '../../src/lib/sample'
import { seasonSuggestionId, suggestExclusions, suggestMerges, suggestSeasonPreset } from '../../src/lib/suggest'
import { makeMs, parseIsoLocal } from '../../src/lib/time'
import {
  ALL_SITES,
  HOUR_MS,
  type AnalysisResult,
  type Bin,
  type ExclusionSuggestion,
  type ParsedFile,
  type ProcessedData,
  type ProjectConfig,
  type ScopeAnalysis,
} from '../../src/lib/types'

/* ================================================================== */
/* Hand-derived facts about the generator (src/lib/sample.ts)          */
/* ================================================================== */

const t = (y: number, m: number, d: number, h = 0): number => makeMs(y, m, d, h)

/** Half-open ranges exactly as written in generateSampleFiles(). */
const FILE1 = { from: t(2022, 11, 1), to: t(2024, 6, 3, 9) }
const FILE2 = { from: t(2024, 4, 1), to: t(2025, 6, 2, 9) }
const SPIKE = { from: t(2024, 1, 14, 2), to: t(2024, 1, 14, 6) }
const GAP = { from: t(2023, 8, 5), to: t(2023, 8, 19) }

// File 1: Nov–Dec 2022 = 61 d, 2023 = 365 d, Jan–May 2024 = 31+29+31+30+31 = 152 d, Jun 1–2 = 2 d
//         → 580 d × 24 h + 9 h (Jun 3 00:00–08:00) = 13,929 hourly rows per counter.
const HOURS_FILE1 = 13_929
// Valley Path in file 1 skips Aug 5–18 2023: 14 d × 24 h = 336 h → 13,929 − 336 = 13,593.
const GAP_HOURS = 336
const HOURS_FILE1_VALLEY = HOURS_FILE1 - GAP_HOURS
// File 2: Apr–Dec 2024 = 30+31+30+31+31+30+31+30+31 = 275 d, Jan–May 2025 = 31+28+31+30+31 = 151 d, Jun 1 = 1 d
//         → 427 d × 24 h + 9 h = 10,257 hourly rows per counter.
const HOURS_FILE2 = 10_257
// Re-downloaded overlap Apr 1 2024 00:00 – Jun 3 2024 09:00: (30 + 31 + 2) d × 24 h + 9 h = 1,521 h per counter.
const OVERLAP = 1_521

const NORDIC = 'Nordic Loop'
const RIDGE = 'Ridge Trail'
const RIDGE_TYPO = 'Ridge Trial'
const VALLEY = 'Valley Path'
const SERIAL = { [NORDIC]: 'DEMO01', [RIDGE]: 'DEMO02', [VALLEY]: 'DEMO03' } as const

/* ================================================================== */
/* Independent reference reader                                        */
/* ================================================================== */

interface RefRow {
  file: number
  serial: string
  name: string
  start: number
  count: number
}

/** Minimal reader for the generated text (hourly rows "yy-mm-dd,hh:00,count,field4"). */
function referenceRows(text: string, file: number): RefRow[] {
  const out: RefRow[] = []
  let serial = ''
  let name = ''
  for (const line of text.split(/\r\n|\r|\n/)) {
    const s = /^\s*\*Serial Number\s*:\s*(\S+)/.exec(line)
    if (s) {
      serial = s[1]
      continue
    }
    const n = /^\s*\*Counter name\s*:(.*)$/.exec(line)
    if (n) {
      name = n[1].replace(/\s+/g, ' ').trim()
      continue
    }
    const r = /^(\d{2})-(\d{2})-(\d{2}),(\d{2}):00,(\d+),\d+$/.exec(line)
    if (r) out.push({ file, serial, name, start: Date.UTC(2000 + Number(r[1]), Number(r[2]) - 1, Number(r[3]), Number(r[4])), count: Number(r[5]) })
  }
  return out
}

/**
 * (serial, hour) dedupe in file order. File 1 was downloaded first, so the first occurrence also carries the name in
 * force when the hour was recorded (SPEC §5 step 3 name rule). Re-downloaded rows must be identical.
 */
function referenceUnique(rows: RefRow[]): RefRow[] {
  const seen = new Map<string, RefRow>()
  for (const r of rows) {
    const key = `${r.serial}|${r.start}`
    const prev = seen.get(key)
    if (prev) expect(prev.count).toBe(r.count)
    else seen.set(key, r)
  }
  return [...seen.values()]
}

const sumRows = (rows: RefRow[], keep: (r: RefRow) => boolean = () => true): number =>
  rows.reduce((a, r) => (keep(r) ? a + r.count : a), 0)

/* ================================================================== */
/* Pipeline helpers                                                     */
/* ================================================================== */

const enc = new TextEncoder()
const ADDED_AT = '2026-12-01T09:00:00'
const SAVED_AT = '2026-12-06T10:15:30'

interface RawInput {
  name: string
  bytes: Uint8Array
}

function parseAll(inputs: RawInput[]): Promise<ParsedFile[]> {
  return Promise.all(inputs.map((f) => parseFile({ name: f.name, bytes: f.bytes, addedAt: ADDED_AT })))
}

function run(files: ParsedFile[], config: ProjectConfig): { data: ProcessedData; analysis: AnalysisResult } {
  const data = processData(files, config)
  return { data, analysis: analyze(data, config) }
}

const sumBins = (bins: Bin[]): number => bins.reduce((a, b) => a + b.value, 0)

function site(data: ProcessedData, name: string) {
  const s = data.sites.find((x) => x.site === name)
  if (!s) throw new Error(`no site ${name}`)
  return s
}

function scope(a: AnalysisResult, id: string): ScopeAnalysis {
  const s = a.scopes.find((x) => x.scope === id)
  if (!s) throw new Error(`no scope ${id}`)
  return s
}

/** A6 totals of one scope by season key. */
function a6(a: AnalysisResult, id: string): Map<number, number> {
  return new Map(scope(a, id).seasonTotals.map((r) => [r.seasonKey, r.total]))
}

/** Sum of site bins overlapping a suggestion's half-open range. */
function valueInRange(data: ProcessedData, s: ExclusionSuggestion): number {
  const from = parseIsoLocal(s.start)!
  const to = parseIsoLocal(s.end)!
  return sumBins(site(data, s.site).bins.filter((b) => b.start < to && b.start + b.hours * HOUR_MS > from))
}

const winterIso = (c: ProjectConfig): ProjectConfig => setSeason(c, { preset: 'winter', ...SEASON_PRESETS.winter, weekStart: 'iso' })
const SEASONS: [string, (c: ProjectConfig) => ProjectConfig][] = [
  ['calendar', (c) => c],
  ['winter', winterIso],
]

/**
 * Invariants that must hold for any dataset and config:
 * - every site scope: Σ A6 + users outside the season = Σ kept bins (nothing lost, nothing counted twice);
 * - every scope: Σ A3 daily = Σ A4 weekly = Σ A5 monthly = Σ A6;
 * - All sites: A6 per season = Σ of the included sites' A6 for that season (SPEC §6.3 totals);
 * - A9 timelines: Σ value = Σ kept bins and Σ excluded value = Σ excluded bins, per site.
 * Values are integers or halves, so every sum is exact in floating point and compared with toBe.
 */
function checkInvariants(data: ProcessedData, a: AnalysisResult): void {
  const outside = new Map(a.outsideSeason.map((o) => [o.site, o.value]))
  for (const sc of a.scopes) {
    const seasonSum = sc.seasonTotals.reduce((x, r) => x + r.total, 0)
    expect(sc.daily.reduce((x, r) => x + r.value, 0)).toBe(seasonSum)
    expect(sc.weekly.reduce((x, r) => x + r.value, 0)).toBe(seasonSum)
    expect(sc.monthly.reduce((x, r) => x + r.value, 0)).toBe(seasonSum)
    if (!sc.isAll) expect(seasonSum + (outside.get(sc.scope) ?? 0)).toBe(sumBins(site(data, sc.scope).bins))
  }
  const all = scope(a, ALL_SITES)
  const included = data.sites.filter((s) => s.settings.includeInAll && s.bins.length > 0).map((s) => s.site)
  expect([...all.sites].sort()).toEqual([...included].sort())
  const keys = new Set<number>()
  for (const name of included) for (const k of a6(a, name).keys()) keys.add(k)
  expect(all.seasonTotals.map((r) => r.seasonKey)).toEqual([...keys].sort((x, y) => x - y))
  for (const row of all.seasonTotals) {
    const expected = included.reduce((x, name) => x + (a6(a, name).get(row.seasonKey) ?? 0), 0)
    expect(row.total).toBe(expected)
  }
  for (const tl of a.timelines) {
    const s = site(data, tl.site)
    expect(tl.days.reduce((x, d) => x + d.value, 0)).toBe(sumBins(s.bins))
    expect(tl.days.reduce((x, d) => x + d.excludedValue, 0)).toBe(sumBins(s.excluded))
  }
}

/* ================================================================== */
/* Shared fixtures (computed once)                                     */
/* ================================================================== */

const SAMPLE = generateSampleFiles()
const RAW: RawInput[] = SAMPLE.map((f) => ({ name: f.name, bytes: enc.encode(f.text) }))
const REF_ALL = SAMPLE.flatMap((f, i) => referenceRows(f.text, i))
const REF = referenceUnique(REF_ALL)
const refSerial = (serial: string) => (r: RefRow) => r.serial === serial
const inRange = (from: number, to: number) => (r: RefRow) => r.start >= from && r.start < to

let parsedPromise: Promise<ParsedFile[]> | null = null
const parsed = (): Promise<ParsedFile[]> => (parsedPromise ??= parseAll(RAW))

/** Config with "Ridge Trial" combined into "Ridge Trail" the way the UI does it from the merge suggestion. */
function combineFromSuggestion(data: ProcessedData, config: ProjectConfig): ProjectConfig {
  const [m] = suggestMerges(data, config)
  const other = siteOf(config, m.a) === m.into ? m.b : m.a
  const from = siteOf(config, other)
  const rawNamesOfFrom = data.rawNames.filter((r) => r.site === from).map((r) => r.rawName)
  return combineSites(config, from, m.into, rawNamesOfFrom).config
}

/* ================================================================== */
/* Synthetic demo data                                                 */
/* ================================================================== */

describe('engine integration on the synthetic demo data', () => {
  it('parses both demo files cleanly, matching the independent reader row for row', async () => {
    const files = await parsed()
    expect(files.map((f) => f.recognised)).toEqual([true, true])
    expect(files.map((f) => f.issues)).toEqual([[], []])
    expect(files.map((f) => f.logs.map((l) => l.rawName))).toEqual([
      [NORDIC, RIDGE, VALLEY],
      [NORDIC, RIDGE_TYPO, VALLEY],
    ])
    expect(files.map((f) => f.logs.map((l) => l.bins.length))).toEqual([
      [HOURS_FILE1, HOURS_FILE1, HOURS_FILE1_VALLEY],
      [HOURS_FILE2, HOURS_FILE2, HOURS_FILE2],
    ])
    files.forEach((f, fi) => {
      for (const l of f.logs) {
        expect(l.issues).toEqual([])
        expect(l.quarantined).toEqual([])
        expect(l.binHours).toBe(1)
        expect(l.rejected).toBe(false)
        const ref = REF_ALL.filter((r) => r.file === fi && r.serial === l.serial)
        expect(l.bins.map((b) => [b.start, b.count])).toEqual(ref.map((r) => [r.start, r.count]))
      }
    })
    // Every log covers the generator's range (Valley Path minus its gap).
    expect(files[0].logs[0].bins[0].start).toBe(FILE1.from)
    expect(files[0].logs[0].bins.at(-1)!.start).toBe(FILE1.to - HOUR_MS)
    expect(files[1].logs[0].bins[0].start).toBe(FILE2.from)
    expect(files[1].logs[0].bins.at(-1)!.start).toBe(FILE2.to - HOUR_MS)
  })

  it('counts the overlapping second download once: duplicates equal the overlap hours of each counter', async () => {
    const files = await parsed()
    const { data } = run(files, defaultConfig())

    // Reference: the overlap per counter is the set of hours present in both files.
    for (const serial of Object.values(SERIAL)) {
      const inFile1 = new Set(REF_ALL.filter((r) => r.file === 0 && r.serial === serial).map((r) => r.start))
      expect(REF_ALL.filter((r) => r.file === 1 && r.serial === serial && inFile1.has(r.start))).toHaveLength(OVERLAP)
    }

    expect(data.fileStats).toHaveLength(2)
    expect(data.fileStats[0]).toMatchObject({
      fileId: files[0].id,
      bins: 2 * HOURS_FILE1 + HOURS_FILE1_VALLEY,
      newBins: 2 * HOURS_FILE1 + HOURS_FILE1_VALLEY,
      duplicateBins: 0,
      conflictBins: 0,
      quarantinedBins: 0,
    })
    expect(data.fileStats[1]).toMatchObject({
      fileId: files[1].id,
      bins: 3 * HOURS_FILE2,
      newBins: 3 * (HOURS_FILE2 - OVERLAP),
      duplicateBins: 3 * OVERLAP,
      conflictBins: 0,
      quarantinedBins: 0,
    })

    // Per counter: the same two files reduced to one counter's logs.
    for (const serial of Object.values(SERIAL)) {
      const only = files.map((f) => ({ ...f, logs: f.logs.filter((l) => l.serial === serial) }))
      const stats = processData(only, defaultConfig()).fileStats
      expect(stats[1]).toMatchObject({ bins: HOURS_FILE2, duplicateBins: OVERLAP, newBins: HOURS_FILE2 - OVERLAP, conflictBins: 0 })
    }

    // Unique hours and users per site (the typo'd name only keeps hours first recorded under it).
    expect(data.sites.map((s) => [s.site, s.bins.length])).toEqual([
      [NORDIC, HOURS_FILE1 + HOURS_FILE2 - OVERLAP],
      [RIDGE, HOURS_FILE1],
      [RIDGE_TYPO, HOURS_FILE2 - OVERLAP],
      [VALLEY, HOURS_FILE1_VALLEY + HOURS_FILE2 - OVERLAP],
    ])
    for (const s of data.sites) {
      expect(sumBins(s.bins)).toBe(sumRows(REF, (r) => r.name === s.site))
      expect(s.excluded).toEqual([])
      expect(s.deviceOverlapHours).toBe(0)
    }
    const total = data.sites.reduce((a, s) => a + sumBins(s.bins), 0)
    expect(total).toBe(sumRows(REF))
    // The raw rows of both files double count the overlap.
    expect(sumRows(REF_ALL)).toBeGreaterThan(total)
    for (const info of data.rawNames) expect(info.rawTotal).toBe(sumRows(REF, (r) => r.name === info.rawName))

    const kinds = data.issues.map((i) => i.kind)
    for (const k of ['dedupe-conflict', 'device-overlap', 'device-overlap-gap', 'quarantined', 'no-serial', 'parse'] as const) {
      expect(kinds).not.toContain(k)
    }
  })

  it('loading the same file twice adds nothing (SPEC §5 step 1)', async () => {
    const files = await parsed()
    const again = await parseAll([RAW[0]])
    const base = run(files, defaultConfig())
    const twice = run([files[0], ...again, files[1]], defaultConfig())
    expect(twice.data.issues.filter((i) => i.kind === 'duplicate-file')).toHaveLength(1)
    expect(twice.data.sites).toEqual(base.data.sites)
    expect(twice.analysis).toEqual(base.analysis)
  })

  it('suggests combining the misspelled "Ridge Trial" with "Ridge Trail" (same serial); combining preserves totals', async () => {
    const files = await parsed()
    const cfg = defaultConfig()
    const { data } = run(files, cfg)

    const merges = suggestMerges(data, cfg)
    expect(merges).toHaveLength(1)
    const [m] = merges
    expect(m.id).toBe(`merge:${RIDGE}|${RIDGE_TYPO}`)
    expect([m.a, m.b]).toEqual([RIDGE, RIDGE_TYPO])
    // Rule 2 (edit distance 2, both ≥ 5 chars) and rule 3 (shared serial) both apply; the shared serial is named.
    expect(['similar-spelling', 'same-serial']).toContain(m.reason)
    expect(m.message).toContain(SERIAL[RIDGE])
    // "Ridge Trail" holds more bins (13,929 vs 8,736).
    expect(m.into).toBe(RIDGE)
    expect(suggestMerges(data, winterIso(cfg))).toEqual(merges)

    const combined = combineFromSuggestion(data, cfg)
    expect(combined.siteAliases).toEqual({ [RIDGE_TYPO]: RIDGE })
    for (const [, season] of SEASONS) {
      const before = run(files, season(cfg))
      const after = run(files, season(combined))
      expect(after.data.sites).toHaveLength(before.data.sites.length - 1)
      const ridge = site(after.data, RIDGE)
      expect(ridge.rawNames).toEqual([RIDGE, RIDGE_TYPO])
      expect(ridge.devices).toEqual([SERIAL[RIDGE]])
      expect(ridge.deviceOverlapHours).toBe(0)
      expect(ridge.bins).toHaveLength(HOURS_FILE1 + HOURS_FILE2 - OVERLAP)
      expect(sumBins(ridge.bins)).toBe(sumBins(site(before.data, RIDGE).bins) + sumBins(site(before.data, RIDGE_TYPO).bins))
      expect(sumBins(ridge.bins)).toBe(sumRows(REF, refSerial(SERIAL[RIDGE])))
      for (const name of [NORDIC, VALLEY]) expect(site(after.data, name)).toEqual(site(before.data, name))
      expect(after.data.fileStats).toEqual(before.data.fileStats)
      expect(after.data.issues.map((i) => i.kind)).not.toContain('device-overlap')

      // A6 of the combined site = sum of the two former sites; All-sites A6 unchanged.
      const was = [a6(before.analysis, RIDGE), a6(before.analysis, RIDGE_TYPO)]
      const now = a6(after.analysis, RIDGE)
      for (const [k, v] of now) expect(v).toBe((was[0].get(k) ?? 0) + (was[1].get(k) ?? 0))
      expect(a6(after.analysis, ALL_SITES)).toEqual(a6(before.analysis, ALL_SITES))
      expect(suggestMerges(after.data, season(combined))).toEqual([])
      checkInvariants(after.data, after.analysis)
    }
  })

  it('flags the January 2024 malfunction spike at "Nordic Loop" (and nothing else); excluding it removes exactly its users', async () => {
    const files = await parsed()
    const cfg = defaultConfig()
    const { data } = run(files, cfg)

    const sugg = suggestExclusions(data, cfg)
    expect(sugg.length).toBeGreaterThan(0)
    for (const s of sugg) {
      expect(s.site).toBe(NORDIC)
      const from = parseIsoLocal(s.start)!
      const to = parseIsoLocal(s.end)!
      expect(from < SPIKE.to && to > SPIKE.from).toBe(true)
      expect(s.id).toBe(`anomaly:${NORDIC}:${s.kind}:${s.start}`)
      expect(s.value).toBe(sumRows(REF, (r) => refSerial(SERIAL[NORDIC])(r) && inRange(from, to)(r)))
      expect(s.reason).toMatch(/missing, not zero/)
    }
    const covering = sugg.filter((s) => parseIsoLocal(s.start)! <= SPIKE.from && parseIsoLocal(s.end)! >= SPIKE.to)
    expect(covering.length).toBeGreaterThan(0)
    // Suggestions don't depend on the season definition.
    expect(suggestExclusions(data, winterIso(cfg))).toEqual(sugg)

    // Ignore → gone.
    expect(suggestExclusions(data, dismissSuggestion(cfg, covering[0].id)).map((s) => s.id)).not.toContain(covering[0].id)

    // Exclude → gone, and exactly its users are removed (whole record, A6 and All sites).
    const s = covering[0]
    const excluded = addExclusion(cfg, { appliesTo: { kind: 'site', name: s.site }, start: s.start, end: s.end, reason: s.reason, source: 'suggestion' })
    for (const [, season] of SEASONS) {
      const before = run(files, season(cfg))
      const after = run(files, season(excluded))
      expect(suggestExclusions(after.data, season(excluded))).toEqual([])
      const nordic = site(after.data, NORDIC)
      expect(sumBins(nordic.excluded)).toBe(s.value)
      expect(sumBins(nordic.bins)).toBe(sumBins(site(before.data, NORDIC).bins) - s.value)
      const key = season === winterIso ? 2023 : 2024 // Jan 14 2024 is in winter 2023–24 / calendar 2024
      expect(a6(after.analysis, NORDIC).get(key)).toBe(a6(before.analysis, NORDIC).get(key)! - s.value)
      expect(a6(after.analysis, ALL_SITES).get(key)).toBe(a6(before.analysis, ALL_SITES).get(key)! - s.value)
      checkInvariants(after.data, after.analysis)
    }
  })

  it("reports the Valley Path logging gap as a 'gap' issue, and leaves those days missing rather than zero", async () => {
    const files = await parsed()
    const { data, analysis } = run(files, defaultConfig())
    const gaps = data.issues.filter((i) => i.kind === 'gap')
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ site: VALLEY, from: GAP.from, to: GAP.to })
    expect(gaps[0].message).toMatch(/missing, not zero/)

    const valley = scope(analysis, VALLEY)
    expect(valley.daily.filter((d) => d.date >= GAP.from && d.date < GAP.to)).toEqual([])
    const y2023 = valley.seasonTotals.find((r) => r.seasonKey === 2023)!
    // 365 − 14 days with data, all of them complete.
    expect(y2023).toMatchObject({ daysInWindow: 365, daysWithData: 351, completeDays: 351, partial: true, status: 'complete' })
    expect(y2023.coverage).toBeCloseTo(351 / 365, 12)
    expect(y2023.total).toBe(sumRows(REF, (r) => r.name === VALLEY && inRange(t(2023, 1, 1), t(2024, 1, 1))(r)))
  })

  it('A6 totals match the independent reader for every site and season (calendar and winter)', async () => {
    const files = await parsed()
    const windows = {
      calendar: (k: number) => inRange(t(k, 1, 1), t(k + 1, 1, 1)),
      winter: (k: number) => inRange(t(k, 11, 1), t(k + 1, 6, 1)),
    }
    for (const [label, season] of SEASONS) {
      const { data, analysis } = run(files, season(defaultConfig()))
      const win = windows[label as keyof typeof windows]
      for (const sc of analysis.scopes.filter((x) => !x.isAll)) {
        expect(sc.seasonTotals.length).toBeGreaterThan(0)
        for (const row of sc.seasonTotals) expect(row.total).toBe(sumRows(REF, (r) => r.name === sc.scope && win(row.seasonKey)(r)))
      }
      checkInvariants(data, analysis)
    }
    // Winter: every season is fully covered (data runs Nov 1 2022 – Jun 2 2025) and labelled with an en dash.
    const { analysis } = run(files, winterIso(defaultConfig()))
    expect(analysis.seasons.map((s) => s.label)).toEqual(['2022–23', '2023–24', '2024–25'])
    expect(scope(analysis, ALL_SITES).seasonTotals.map((r) => [r.status, r.coverage])).toEqual([
      ['complete', 1],
      ['complete', 1],
      ['complete', 1],
    ])
  })

  it('winter like-for-like change after combining matches the hand derivation (Feb 29 left out)', async () => {
    const files = await parsed()
    const base = defaultConfig()
    const combined = winterIso(combineFromSuggestion(run(files, base).data, base))
    const { analysis } = run(files, combined)
    const feb29 = inRange(t(2024, 2, 29), t(2024, 3, 1))
    for (const name of [NORDIC, RIDGE, VALLEY] as const) {
      const sc = scope(analysis, name)
      const tot = a6(analysis, name)
      const leap = sumRows(REF, (r) => r.serial === SERIAL[name] && feb29(r))
      expect(sc.seasonChange.map((r) => [r.prevSeasonKey, r.seasonKey])).toEqual([
        [2022, 2023],
        [2023, 2024],
      ])
      const [c1, c2] = sc.seasonChange
      // Every hour of both windows is covered, so like-for-like = A6 without Feb 29 2024 (212 shared days).
      expect(c1).toMatchObject({ lflDays: 212, lflFullDayEquivalents: 212, lflSufficient: true, rawComparable: true })
      expect(c1.lflPrevTotal).toBe(tot.get(2022))
      expect(c1.lflTotal).toBe(tot.get(2023)! - leap)
      expect(c2).toMatchObject({ lflDays: 212, lflFullDayEquivalents: 212, lflSufficient: true, rawComparable: true })
      expect(c2.lflPrevTotal).toBe(tot.get(2023)! - leap)
      expect(c2.lflTotal).toBe(tot.get(2024))
      expect(c1.total).toBe(tot.get(2023))
      expect(c1.prevTotal).toBe(tot.get(2022))
      expect(c1.changePct).toBeCloseTo((tot.get(2023)! - tot.get(2022)!) / tot.get(2022)!, 12)
    }
    const all = scope(analysis, ALL_SITES).seasonChange
    all.forEach((row, i) => {
      const sites = [NORDIC, RIDGE, VALLEY].map((n) => scope(analysis, n).seasonChange[i])
      expect(row.lflTotal).toBe(sites.reduce((a, r) => a + r.lflTotal, 0))
      expect(row.lflPrevTotal).toBe(sites.reduce((a, r) => a + r.lflPrevTotal, 0))
      expect(row.lflSitesWithoutOverlap).toEqual([])
    })
  })

  it('halving a site halves its A6 totals exactly', async () => {
    const files = await parsed()
    for (const [, season] of SEASONS) {
      const cfg = season(defaultConfig())
      const halved = setSiteSettings(cfg, VALLEY, { halve: true })
      const before = run(files, cfg)
      const after = run(files, halved)
      const was = scope(before.analysis, VALLEY)
      const now = scope(after.analysis, VALLEY)
      expect(now.seasonTotals.map((r) => r.seasonKey)).toEqual(was.seasonTotals.map((r) => r.seasonKey))
      now.seasonTotals.forEach((r, i) => {
        expect(r.total).toBe(was.seasonTotals[i].total / 2)
        expect(r.coverage).toBe(was.seasonTotals[i].coverage)
      })
      now.daily.forEach((d, i) => expect(d.value).toBe(was.daily[i].value / 2))
      expect(sumBins(site(after.data, VALLEY).bins)).toBe(sumBins(site(before.data, VALLEY).bins) / 2)
      // Other sites untouched; All sites moves by exactly the removed half.
      expect(a6(after.analysis, NORDIC)).toEqual(a6(before.analysis, NORDIC))
      for (const [k, v] of a6(after.analysis, ALL_SITES)) {
        expect(v).toBe(a6(before.analysis, ALL_SITES).get(k)! - (a6(before.analysis, VALLEY).get(k) ?? 0) / 2)
      }
      expect(now.notes).toContain('Counts for this site are divided by 2.')
      checkInvariants(after.data, after.analysis)
    }
  })

  it("an exclusion removes exactly the excluded hours' users", async () => {
    const files = await parsed()
    const base = defaultConfig()

    // Site-scoped, whole days Jul 1–10 2023 → [Jul 1 00:00, Jul 11 00:00) = 240 hours of Ridge Trail.
    const range = { from: t(2023, 7, 1), to: t(2023, 7, 11) }
    const removed = sumRows(REF, (r) => r.name === RIDGE && inRange(range.from, range.to)(r))
    const ex = addExclusion(base, exclusionFromDays({ kind: 'site', name: RIDGE }, '2023-07-01', '2023-07-10', 'Counter knocked over'))
    for (const [label, season] of SEASONS) {
      const before = run(files, season(base))
      const after = run(files, season(ex))
      const ridge = site(after.data, RIDGE)
      expect(ridge.excluded).toHaveLength(240)
      expect(sumBins(ridge.excluded)).toBe(removed)
      expect(sumBins(ridge.bins)).toBe(sumBins(site(before.data, RIDGE).bins) - removed)
      const tl = after.analysis.timelines.find((x) => x.site === RIDGE)!
      expect(tl.days.reduce((a, d) => a + d.excludedHours, 0)).toBe(240)
      if (label === 'calendar') {
        expect(a6(after.analysis, RIDGE).get(2023)).toBe(a6(before.analysis, RIDGE).get(2023)! - removed)
        expect(a6(after.analysis, ALL_SITES).get(2023)).toBe(a6(before.analysis, ALL_SITES).get(2023)! - removed)
      } else {
        // July is outside the winter window: A6 unchanged, the users left outside the season shrink instead.
        expect(a6(after.analysis, RIDGE)).toEqual(a6(before.analysis, RIDGE))
        const out = (a: AnalysisResult) => a.outsideSeason.find((o) => o.site === RIDGE)!.value
        expect(out(after.analysis)).toBe(out(before.analysis) - removed)
      }
      for (const name of [NORDIC, RIDGE_TYPO, VALLEY]) expect(site(after.data, name).bins).toEqual(site(before.data, name).bins)
      checkInvariants(after.data, after.analysis)
    }

    // Counter-scoped inside the combined site: only hours attributed to "Ridge Trial" go. The re-downloaded hours
    // (Apr 1 – Jun 3 08:00) keep the earlier download's name "Ridge Trail" (SPEC §5 name rule), so excluding
    // "Ridge Trial" over Apr 1 – Jul 1 2024 removes Jun 3 09:00 – Jul 1 00:00: 15 h + 27 d × 24 h = 663 hours.
    const combined = combineFromSuggestion(run(files, base).data, base)
    const counterEx = addExclusion(combined, exclusionFromMs({ kind: 'counter', name: RIDGE_TYPO }, t(2024, 4, 1), t(2024, 7, 1)))
    const ridge = site(run(files, counterEx).data, RIDGE)
    expect(ridge.excluded).toHaveLength(663)
    expect(sumBins(ridge.excluded)).toBe(sumRows(REF, (r) => r.serial === SERIAL[RIDGE] && inRange(FILE1.to, t(2024, 7, 1))(r)))

    // Combining converts the typo site's own site-scoped exclusion into a counter-scoped one: same users removed.
    const typoEx = addExclusion(base, exclusionFromDays({ kind: 'site', name: RIDGE_TYPO }, '2024-12-01', '2024-12-31'))
    const typoRemoved = sumBins(site(run(files, typoEx).data, RIDGE_TYPO).excluded)
    expect(typoRemoved).toBe(sumRows(REF, (r) => r.name === RIDGE_TYPO && inRange(t(2024, 12, 1), t(2025, 1, 1))(r)))
    const combinedTypoEx = combineFromSuggestion(run(files, typoEx).data, typoEx)
    expect(combinedTypoEx.exclusions.map((e) => e.appliesTo)).toEqual([{ kind: 'counter', name: RIDGE_TYPO }])
    expect(sumBins(site(run(files, combinedTypoEx).data, RIDGE).excluded)).toBe(typoRemoved)
  })

  it('suggests the Winter preset under the calendar preset, as SPEC §7.5 requires for this data', async () => {
    const files = await parsed()
    // SPEC §7.5: calendar preset, ≥ 80% of the data in Nov–May, and the data spans Jan 1. Share of users, from the
    // independent reader: two winter-peaking sites and three Nov–May runs vs two Jun–Oct runs (about 85%).
    const novToMay = (r: RefRow) => {
      const m = new Date(r.start).getUTCMonth() + 1
      return m >= 11 || m <= 5
    }
    const share = sumRows(REF, novToMay) / sumRows(REF)
    expect(share).toBeGreaterThanOrEqual(0.8)
    expect(REF.some((r) => r.start >= t(2022, 12, 1) && r.start < t(2023, 1, 1))).toBe(true)
    expect(REF.some((r) => r.start >= t(2023, 1, 1) && r.start < t(2023, 2, 1))).toBe(true)

    const cfg = defaultConfig()
    const { data } = run(files, cfg)
    const s = suggestSeasonPreset(data, cfg)
    expect(s?.preset).toBe('winter')
    // The message rounds the share down, so it never overstates it.
    expect(s?.message).toContain(`(${Math.floor(share * 100)}%)`)
    expect(suggestSeasonPreset(data, winterIso(cfg))).toBeNull()
    expect(suggestSeasonPreset(data, dismissSuggestion(cfg, seasonSuggestionId('winter')))).toBeNull()
  })

  it('All-sites A6 equals the sum of the site A6 totals under every combination of settings', async () => {
    const files = await parsed()
    const base = defaultConfig()
    const combined = combineFromSuggestion(run(files, base).data, base)
    const variants: ProjectConfig[] = [
      base,
      combined,
      setSiteSettings(combined, VALLEY, { halve: true }),
      setSiteSettings(combined, NORDIC, { includeInAll: false }),
      addExclusion(combined, exclusionFromDays({ kind: 'all' }, '2024-02-01', '2024-02-29')),
    ]
    for (const v of variants) {
      for (const [, season] of SEASONS) {
        const { data, analysis } = run(files, season(v))
        checkInvariants(data, analysis)
      }
    }
    // includeInAll = false leaves the site out of the sum but keeps its own scope.
    const { analysis } = run(files, setSiteSettings(combined, NORDIC, { includeInAll: false }))
    expect(scope(analysis, ALL_SITES).sites).toEqual([RIDGE, VALLEY])
    expect(scope(analysis, NORDIC).seasonTotals.length).toBeGreaterThan(0)
  })

  it('project zip round trip (buildProjectZip → planIngest with the real validateConfig → parse) gives identical results', async () => {
    const files = await parsed()
    const base = defaultConfig()
    let cfg = combineFromSuggestion(run(files, base).data, base)
    const spike = suggestExclusions(run(files, cfg).data, cfg)[0]
    cfg = addExclusion(cfg, { appliesTo: { kind: 'site', name: spike.site }, start: spike.start, end: spike.end, reason: spike.reason, source: 'suggestion' })
    cfg = setSiteSettings(cfg, VALLEY, { halve: true, notes: 'Out-and-back' })
    cfg = winterIso({ ...cfg, projectName: 'Demo trails', customKeyFromTheFuture: { kept: true } })
    const original = run(files, cfg)

    const inputs = await Promise.all(RAW.map(async (f) => ({ ...f, sha256: await sha256Hex(f.bytes), addedAt: ADDED_AT })))
    const counterNames = original.data.rawNames.map((r) => r.rawName)
    const built = buildProjectZip(inputs, cfg, { savedAt: SAVED_AT, appVersion: '0.1.0', counterNames })
    expect(built.config.knownCounterNames).toEqual([NORDIC, RIDGE, RIDGE_TYPO, VALLEY])

    const restore = async (items: InputItem[]) => {
      const plan = await planIngest(items)
      expect(plan.projectError).toBeNull()
      expect(plan.projectErrorKind).toBeUndefined()
      expect(plan.rejected).toEqual([])
      expect(plan.counterCandidates).toEqual([])
      expect(plan.project).not.toBeNull()
      const project = plan.project!
      expect(project.warnings).toEqual([])
      expect(project.config).toEqual(built.config)
      expect(project.files.map((f) => f.problem)).toEqual([undefined, undefined])
      project.files.forEach((f, i) => expect(f.bytes).toEqual(RAW[i].bytes))
      const reparsed = await Promise.all(
        project.files.map((f) => parseFile({ name: f.entry.originalName, bytes: f.bytes!, addedAt: f.entry.addedAt })),
      )
      return { config: project.config, files: reparsed }
    }

    // 1. The zip itself.
    const fromZip = await restore([{ path: 'demo-trails-project-2026-12-06.zip', bytes: built.zip }])
    const again = run(fromZip.files, fromZip.config)
    expect(again.data).toEqual(original.data)
    expect(again.analysis).toEqual(original.analysis)
    expect(suggestMerges(again.data, fromZip.config)).toEqual(suggestMerges(original.data, cfg))
    expect(suggestExclusions(again.data, fromZip.config)).toEqual([])
    expect(suggestSeasonPreset(again.data, fromZip.config)).toBeNull()

    // 2. The same project after the browser unzipped it (folder drop).
    const unzipped = unzipSync(built.zip)
    const folder = Object.entries(unzipped).map(([path, bytes]) => ({ path: `demo-trails-project/${path}`, bytes }))
    const fromFolder = await restore(folder)
    expect(run(fromFolder.files, fromFolder.config).analysis).toEqual(original.analysis)

    // 3. A project saved with the first download only, restored, then the newer download added (SPEC §9 E2E flow).
    const first = buildProjectZip(inputs.slice(0, 1), cfg, { savedAt: SAVED_AT, appVersion: '0.1.0', counterNames })
    const plan = await planIngest([{ path: 'old.zip', bytes: first.zip }, { path: RAW[1].name, bytes: RAW[1].bytes }])
    expect(plan.projectError).toBeNull()
    expect(plan.counterCandidates.map((c) => c.name)).toEqual([RAW[1].name])
    const restoredFiles = await Promise.all(
      plan.project!.files.map((f) => parseFile({ name: f.entry.originalName, bytes: f.bytes!, addedAt: f.entry.addedAt })),
    )
    const added = await parseAll(plan.counterCandidates)
    const incremental = run([...restoredFiles, ...added], plan.project!.config)
    expect(incremental.analysis).toEqual(original.analysis)
    expect(incremental.data.sites).toEqual(original.data.sites)
  })

  it('gives the same analysis however the files are named or when they were added', async () => {
    const files = await parsed()
    const renamed = await Promise.all(
      RAW.map((f, i) => parseFile({ name: `renamed-${i}.txt`, bytes: f.bytes, addedAt: '2030-01-01T00:00:00' })),
    )
    for (const [, season] of SEASONS) {
      const cfg = season(defaultConfig())
      expect(run(renamed, cfg).analysis).toEqual(run(files, cfg).analysis)
    }
  })
})

/* ================================================================== */
/* Mixed bin widths, timestamp mode and the "sum" policy               */
/* ================================================================== */

describe('engine integration across bin widths, timestamp mode and device policies', () => {
  // Invented names and serials. Constant counts so every total is hand-derivable:
  //  Example Trail   hourly,  Nov 1 2024 + 120 d, 3/h      → 120 × 24 × 3 = 8,640
  //  Upper Meadow    daily,   Nov 1 2024 + 120 d, 50/day   → 6,000
  //  Lake Shore      6-hour,  Nov 1 2024 + 480 bins, 10    → 4,800
  //  East Gate       hourly,  Dec 1 2024 + 60 d, 1/h       → 1,440   (serial GH78JK)
  //  East Gate South hourly,  Dec 15 2024 + 30 d, 2/h      → 1,440   (serial JK90LM, assigned to East Gate)
  //  Creek Bridge    timestamps, 3 detections in each of 48 hours from Jan 10 2025 → 144 (window ends at the
  //                  counter clock, which the fixture sets to 00:32 on Jan 12, i.e. right after the last hour)
  const HOUR = HOUR_MS
  const detections: number[] = []
  for (let h = 0; h < 48; h++) for (const m of [5, 25, 45]) detections.push(t(2025, 1, 10) + h * HOUR + m * 60_000)
  const texts = [
    buildCounterFile({
      logs: [
        hourlyLog({ serial: 'AB12CD', name: 'Example Trail', from: t(2024, 11, 1), hours: 120 * 24, count: () => 3 }),
        dailyLog({ serial: 'CD34EF', name: 'Upper Meadow', from: t(2024, 11, 1), days: 120, count: () => 50 }),
        { serial: 'EF56GH', name: 'Lake Shore', period: 6, rows: regularRows(t(2024, 11, 1), 480, 6, () => 10) },
        hourlyLog({ serial: 'GH78JK', name: 'East Gate', from: t(2024, 12, 1), hours: 60 * 24, count: () => 1 }),
        hourlyLog({ serial: 'JK90LM', name: 'East Gate South', from: t(2024, 12, 15), hours: 30 * 24, count: () => 2 }),
      ],
    }),
    buildCounterFile({ logs: [{ serial: 'LM12NP', name: 'Creek Bridge', period: 0, rows: detectionRows(detections) }] }),
  ]
  const raw: RawInput[] = texts.map((text, i) => ({ name: `mixed-${i + 1}.txt`, bytes: utf8Bytes(text) }))

  /** East Gate South assigned to East Gate (summed), plus two exclusions that partly overlap coarse bins. */
  function mixedConfig(policy: 'one' | 'sum'): ProjectConfig {
    let c = assignCounter(defaultConfig(), 'East Gate South', 'East Gate')
    c = setSiteSettings(c, 'East Gate', { deviceOverlap: policy })
    // Overlaps the Dec 10 daily bin only → removes 50.
    c = addExclusion(c, { appliesTo: { kind: 'site', name: 'Upper Meadow' }, start: '2024-12-10T12:00', end: '2024-12-11T00:00' })
    // Overlaps the 00–06 and 06–12 bins of Dec 10 → removes 2 × 10 = 20.
    c = addExclusion(c, { appliesTo: { kind: 'site', name: 'Lake Shore' }, start: '2024-12-10T05:00', end: '2024-12-10T07:00' })
    return c
  }

  it('reconciles every total by hand under the calendar and winter seasons', async () => {
    const files = await parseAll(raw)
    expect(files.map((f) => f.logs.map((l) => [l.rawName, l.binHours, l.timestampMode, l.bins.length]))).toEqual([
      [
        ['Example Trail', 1, false, 2880],
        ['Upper Meadow', 24, false, 120],
        ['Lake Shore', 6, false, 480],
        ['East Gate', 1, false, 1440],
        ['East Gate South', 1, false, 720],
      ],
      [['Creek Bridge', 1, true, 48]],
    ])
    const cfg = mixedConfig('sum')
    const { data } = run(files, cfg)
    expect(data.sites.map((s) => [s.site, sumBins(s.bins), sumBins(s.excluded), s.excluded.length, s.deviceOverlapHours, s.hasHourly, s.hasCoarse])).toEqual([
      ['Creek Bridge', 144, 0, 0, 0, true, false],
      ['East Gate', 2880, 0, 0, 720, true, false], // 30 d × 24 h of overlap, summed
      ['Example Trail', 8640, 0, 0, 0, true, false],
      ['Lake Shore', 4780, 20, 2, 0, false, true],
      ['Upper Meadow', 5950, 50, 1, 0, false, true],
    ])
    expect(data.issues.filter((i) => i.kind === 'device-overlap').map((i) => [i.site, i.level])).toEqual([['East Gate', 'info']])
    expect(data.issues.some((i) => i.kind === 'parse' && /Timestamp files: support is new, check results/.test(i.message))).toBe(true)
    expect(suggestMerges(data, cfg)).toEqual([])
    expect(suggestExclusions(data, cfg)).toEqual([])
    expect(suggestSeasonPreset(data, cfg)?.preset).toBe('winter') // all users in Nov–Feb, spanning New Year

    // Calendar: 2024 = Nov 1 – Dec 31 (61 d), 2025 = Jan 1 – Feb 28 (59 d).
    const cal = analyze(data, cfg)
    const expected: Record<string, [number, number][]> = {
      'Creek Bridge': [[2025, 144]],
      'East Gate': [
        [2024, 31 * 24 + 17 * 48], // 1,560: GH78JK 1/h for Dec 1–31, plus JK90LM 2/h for Dec 15–31
        [2025, 29 * 24 + 13 * 48], // 1,320: GH78JK 1/h for Jan 1–29, plus JK90LM 2/h for Jan 1–13
      ],
      'Example Trail': [
        [2024, 61 * 72],
        [2025, 59 * 72],
      ],
      'Lake Shore': [
        [2024, 61 * 40 - 20],
        [2025, 59 * 40],
      ],
      'Upper Meadow': [
        [2024, 60 * 50],
        [2025, 59 * 50],
      ],
    }
    for (const [name, rows] of Object.entries(expected)) expect([...a6(cal, name)]).toEqual(rows)
    expect([...a6(cal, ALL_SITES)]).toEqual([
      [2024, 4392 + 1560 + 2420 + 3000],
      [2025, 144 + 1320 + 4248 + 2360 + 2950],
    ])
    const all2024 = scope(cal, ALL_SITES).seasonTotals[0]
    // Common complete days: Dec 1–31 without Dec 10 (excluded at two sites) = 30. East Gate over them: 13 days at
    // 24 and 17 at 72 → 51.2/day; plus 72 + 50 + 40 → 213.2.
    expect(all2024).toMatchObject({ completeDays: 30, avgMethod: 'common-days' })
    expect(all2024.avgPerCompleteDay).toBeCloseTo(213.2, 10)
    // Coverage: (1464 + 1440 + 1452 + 744) covered site-hours ÷ (4 active sites × 366 d × 24 h).
    expect(all2024.coverage).toBeCloseTo(5100 / (4 * 366 * 24), 12)
    expect(scope(cal, ALL_SITES).sitesWithoutHourly).toEqual(['Lake Shore', 'Upper Meadow'])
    expect(scope(cal, 'Upper Meadow').notes.some((n) => n.startsWith('Hour-of-day needs hourly data'))).toBe(true)
    checkInvariants(data, cal)

    // Winter 2024–25: one in-progress season holding everything.
    const w = winterIso(cfg)
    const win = analyze(processData(files, w), w)
    expect(scope(win, ALL_SITES).seasonTotals.map((r) => [r.seasonKey, r.total, r.status])).toEqual([[2024, 22394, 'in-progress']])
    // Fewer than 3 common complete days (Creek Bridge has 2) → Σ site averages: 72 + 50 + 40 + 2880/60 + 72 = 282.
    expect(scope(win, ALL_SITES).seasonTotals[0]).toMatchObject({ avgMethod: 'sum-of-site-averages', avgPerCompleteDay: 282 })
    checkInvariants(processData(files, w), win)
  })

  it('"one" keeps the counter with more bins; halving a summed site halves it exactly', async () => {
    const files = await parseAll(raw)
    const one = run(files, mixedConfig('one'))
    // GH78JK has 1,440 bins vs 720, so its values (1/h) win every overlapping hour.
    expect(sumBins(site(one.data, 'East Gate').bins)).toBe(1440)
    expect(one.data.issues.filter((i) => i.kind === 'device-overlap').map((i) => i.level)).toEqual(['warning'])
    checkInvariants(one.data, one.analysis)

    const halved = setSiteSettings(mixedConfig('sum'), 'East Gate', { halve: true })
    const h = run(files, halved)
    expect(sumBins(site(h.data, 'East Gate').bins)).toBe(1440)
    expect([...a6(h.analysis, 'East Gate')]).toEqual([
      [2024, 1560 / 2],
      [2025, 1320 / 2],
    ])
    checkInvariants(h.data, h.analysis)
  })

  it('survives a project zip round trip', async () => {
    const files = await parseAll(raw)
    const cfg = winterIso(mixedConfig('sum'))
    const original = run(files, cfg)
    const inputs = await Promise.all(raw.map(async (f) => ({ ...f, sha256: await sha256Hex(f.bytes), addedAt: ADDED_AT })))
    const built = buildProjectZip(inputs, cfg, { savedAt: SAVED_AT, appVersion: '0.1.0', counterNames: original.data.rawNames.map((r) => r.rawName) })
    const plan = await planIngest([{ path: 'mixed.zip', bytes: built.zip }])
    expect(plan.projectError).toBeNull()
    expect(plan.project!.warnings).toEqual([])
    const reparsed = await Promise.all(
      plan.project!.files.map((f) => parseFile({ name: f.entry.originalName, bytes: f.bytes!, addedAt: f.entry.addedAt })),
    )
    const again = run(reparsed, plan.project!.config)
    expect(again.data).toEqual(original.data)
    expect(again.analysis).toEqual(original.analysis)
  })
})

/* ================================================================== */
/* Local real sample (never committed)                                 */
/* ================================================================== */

const SAMPLE_DIR = fileURLToPath(new URL('../../sample-data/', import.meta.url))
const REAL_FILES = existsSync(SAMPLE_DIR) ? readdirSync(SAMPLE_DIR).filter((n) => /\.txt$/i.test(n)).sort() : []

describe.skipIf(REAL_FILES.length === 0)('engine integration on the local real sample (aggregates only)', () => {
  const load = (): RawInput[] => REAL_FILES.map((n, i) => ({ name: `real-${i}.TXT`, bytes: new Uint8Array(readFileSync(SAMPLE_DIR + n)) }))

  it('runs end to end and every aggregate reconciles', async () => {
    const raw = load()
    const files = await parseAll(raw)
    expect(files.every((f) => f.recognised)).toBe(true)
    const cfg = defaultConfig()
    const { data } = run(files, cfg)
    expect(data.sites.length).toBeGreaterThan(0)

    // Independent cross-check of the unique total: (serial, hour) dedupe of the raw rows read with a minimal reader.
    // Only valid while every log is hourly with a serial and nothing is quarantined or conflicting. That holds for
    // the known local sample; other files someone drops into sample-data/ still get every invariant below.
    const logs = files.flatMap((f) => f.logs)
    const simple =
      logs.every((l) => l.binHours === 1 && l.serial !== null && l.quarantined.length === 0) &&
      !data.issues.some((i) => i.kind === 'dedupe-conflict')
    if (simple) {
      const ref = new Map<string, number>()
      for (const f of raw) {
        let serial = ''
        for (const line of new TextDecoder().decode(f.bytes).split(/\r\n|\r|\n/)) {
          const s = /^\s*\*Serial Number\s*:\s*(\S.*?)\s*$/i.exec(line)
          if (s) serial = s[1]
          const r = /^\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*,\s*(\d+)/.exec(line)
          if (!r) continue
          const key = `${serial}|${Date.UTC(2000 + Number(r[1]), Number(r[2]) - 1, Number(r[3]), Number(r[4]))}`
          if (!ref.has(key)) ref.set(key, Number(r[6]))
        }
      }
      expect(data.sites.reduce((a, s) => a + s.bins.length, 0)).toBe(ref.size)
      expect(data.sites.reduce((a, s) => a + sumBins(s.bins), 0)).toBe([...ref.values()].reduce((a, b) => a + b, 0))
    }

    for (const [, season] of SEASONS) {
      const c = season(cfg)
      const a = analyze(data, c)
      checkInvariants(data, a)
      expect(suggestExclusions(data, c)).toEqual(suggestExclusions(data, cfg))
      expect(suggestMerges(data, c)).toEqual(suggestMerges(data, cfg))
    }

    // Each exclusion suggestion's value is the users in its range; excluding it removes exactly that.
    const rawNames = new Set(data.rawNames.map((r) => r.rawName))
    for (const m of suggestMerges(data, cfg)) expect(rawNames.has(m.a) && rawNames.has(m.b)).toBe(true)
    const sugg = suggestExclusions(data, cfg)
    for (const s of sugg) expect(s.value).toBe(valueInRange(data, s))
    if (sugg.length > 0) {
      const s = sugg[0]
      const ex = addExclusion(cfg, { appliesTo: { kind: 'site', name: s.site }, start: s.start, end: s.end, source: 'suggestion' })
      const after = run(files, ex)
      expect(sumBins(site(after.data, s.site).excluded)).toBe(s.value)
      expect(suggestExclusions(after.data, ex).map((x) => x.id)).not.toContain(s.id)
      checkInvariants(after.data, after.analysis)
    }

    // Loading every file a second time (fresh copies) adds nothing.
    const twice = run([...files, ...(await parseAll(raw))], cfg)
    expect(twice.data.sites).toEqual(data.sites)
  })

  it('survives a project zip round trip with identical analysis', async () => {
    const raw = load()
    const files = await parseAll(raw)
    const cfg = winterIso(defaultConfig())
    const original = run(files, cfg)
    const inputs = await Promise.all(raw.map(async (f) => ({ ...f, sha256: await sha256Hex(f.bytes), addedAt: ADDED_AT })))
    const built = buildProjectZip(inputs, cfg, { savedAt: SAVED_AT, appVersion: '0.1.0', counterNames: original.data.rawNames.map((r) => r.rawName) })
    const plan = await planIngest([{ path: 'project.zip', bytes: built.zip }])
    expect(plan.projectError).toBeNull()
    expect(plan.project!.warnings).toEqual([])
    const reparsed = await Promise.all(
      plan.project!.files.map((f) => parseFile({ name: f.entry.originalName, bytes: f.bytes!, addedAt: f.entry.addedAt })),
    )
    const again = run(reparsed, plan.project!.config)
    expect(again.data).toEqual(original.data)
    expect(again.analysis).toEqual(original.analysis)
  })
})
