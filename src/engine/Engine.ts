/**
 * In-process engine (SPEC §9): keeps the loaded files, runs the pure pipeline (processData → analyze → suggestions)
 * with layered memoisation, and builds the exports. The Web Worker (worker.ts) wraps one instance; tests use it
 * directly. Every public method runs in a serial queue, so calls never interleave (addFiles awaits hashing).
 *
 * Memoisation layers (each re-runs only when its key changes):
 * - processData: canonical file id list + siteAliases + site settings (halve / includeInAll / deviceOverlap / removed) +
 *   exclusion ranges and targets. Site notes and exclusion reasons/sources are left out of the key, so editing them
 *   doesn't recompute (SPEC §9). The one place processData uses a reason (the message for an exclusion with invalid
 *   dates) keeps the reason in the key.
 * - analyze: process key + season.
 * - merge / season suggestions: process key + dismissedSuggestions (+ season preset for the season suggestion).
 * - exclusion suggestions and the hourly profiles of their days: found on the process key only (dismissals aren't
 *   read), then split into to-review / ignored on dismissedSuggestions, so ignoring or restoring one only re-splits.
 * - snapshot: the whole config (JSON) + the file set. Identical inputs return the very same Snapshot object; any
 *   change gives a new Snapshot with rev + 1 that reuses every unchanged layer.
 *
 * Snapshot details decided here:
 * - SiteSummary.settings come from the current config (so note edits show without recomputing); first / last are the
 *   first and last bin start over kept AND excluded bins (the whole record); bins / total are kept bins only.
 * - AddFilesResult.added[].stats is null: dedupe statistics need a compute(). Read them from the next snapshot.
 * - Canonical order (SPEC §5): files listed in config.files (by sha256, in that order), then the rest by load order,
 *   using the config of the latest compute().
 */
import { exclusionRangeMs, siteSettings } from '../lib/config'
import { normalizeName } from '../lib/names'
import { buildHourlyCsv, buildReportWorkbook, hourlyRowCount } from '../lib/export/report'
import { sha256Hex } from '../lib/hash'
import { analyze } from '../lib/analyze'
import { parseFile } from '../lib/parse'
import { processData } from '../lib/process'
import { buildProjectZip } from '../lib/project'
import { findExclusionSuggestions, splitExclusionSuggestions, suggestionDayProfiles, suggestMerges, suggestSeasonPreset } from '../lib/suggest'
import { nowIsoLocal } from '../lib/time'
import { DEFAULT_SITE_SETTINGS } from '../lib/types'
import type {
  AnalysisResult,
  CounterLog,
  ExclusionSuggestion,
  FileStats,
  MergeSuggestion,
  ParsedFile,
  ParseIssue,
  ProcessedData,
  ProjectConfig,
  SeasonSuggestion,
  SiteSeries,
  SuggestionDayProfile,
} from '../lib/types'
import { APP_VERSION } from '../lib/version'
import type {
  AddFilesResult,
  EngineApi,
  EngineFileInput,
  FileSummary,
  LogSummary,
  SiteSummary,
  Snapshot,
  WorkbookOptions,
} from './protocol'

interface StoredFile {
  parsed: ParsedFile
  bytes: Uint8Array
  /** Monotonic load order. */
  seq: number
  logs: LogSummary[]
  /** File-level issues followed by every log's issues (logIndex set). */
  issues: ParseIssue[]
}

/** How many times each layer actually ran (diagnostics and tests). */
export interface EngineRunCounts {
  parse: number
  process: number
  analyze: number
  mergeSuggestions: number
  exclusionSuggestions: number
  seasonSuggestion: number
  snapshots: number
}

type SiteBase = Omit<SiteSummary, 'settings'>

interface Memo {
  processKey?: string
  processed?: ProcessedData
  siteBase?: SiteBase[]
  hourlyRows?: number
  analyzeKey?: string
  analysis?: AnalysisResult
  mergeKey?: string
  merges?: MergeSuggestion[]
  /** Every exclusion suggestion, dismissed or not (depends on the processed data and exclusions only). */
  exclAllKey?: string
  exclAll?: ExclusionSuggestion[]
  /** Hourly profiles of the days in `exclAll` (same key), so ignored and restored suggestions have theirs. */
  exclDays?: SuggestionDayProfile[]
  exclKey?: string
  excl?: ExclusionSuggestion[]
  exclIgnored?: ExclusionSuggestion[]
  seasonKey?: string
  season?: SeasonSuggestion | null
}

const NOT_RECOGNISED = 'Not a recognised counter file.'

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function logSummary(log: CounterLog): LogSummary {
  let total = 0
  for (const x of log.bins) total += x.count
  const n = log.bins.length
  return {
    index: log.index,
    rawName: log.rawName,
    nameFromFile: log.nameFromFile,
    serial: log.serial,
    mode: log.mode,
    period: log.period,
    periodInferred: log.periodInferred,
    binHours: log.binHours,
    timestampMode: log.timestampMode,
    first: n > 0 ? log.bins[0].start : null,
    last: n > 0 ? log.bins[n - 1].start : null,
    bins: n,
    quarantined: log.quarantined.length,
    noDataCollected: log.noDataCollected,
    rejected: log.rejected,
    total,
  }
}

function fileIssues(parsed: ParsedFile): ParseIssue[] {
  const out = parsed.issues.slice()
  for (const log of parsed.logs) {
    for (const issue of log.issues) out.push(issue.logIndex === undefined ? { ...issue, logIndex: log.index } : issue)
  }
  return out
}

function siteBase(s: SiteSeries): SiteBase {
  let total = 0
  for (const x of s.bins) total += x.value
  let excludedValue = 0
  for (const x of s.excluded) excludedValue += x.value
  let first: number | null = null
  let last: number | null = null
  for (const list of [s.bins, s.excluded]) {
    if (list.length === 0) continue
    const lo = list[0].start
    const hi = list[list.length - 1].start
    if (first === null || lo < first) first = lo
    if (last === null || hi > last) last = hi
  }
  return {
    site: s.site,
    rawNames: s.rawNames,
    devices: s.devices,
    hasHourly: s.hasHourly,
    hasCoarse: s.hasCoarse,
    first,
    last,
    bins: s.bins.length,
    total,
    excludedBins: s.excluded.length,
    excludedValue,
    deviceOverlapHours: s.deviceOverlapHours,
  }
}

/** Key of exactly the config parts processData depends on (see the module comment). */
function processKey(fileIds: string[], config: ProjectConfig): string {
  const aliases = Object.entries(config.siteAliases ?? {})
  // Effective settings as processData reads them, with all-default entries left out, so adding a note to a site
  // (which creates its sites entry) doesn't change the key.
  const d = DEFAULT_SITE_SETTINGS
  const sites: string[] = []
  for (const k of Object.keys(config.sites ?? {})) {
    const s = siteSettings(config, k)
    const removed = s.removed === true
    if (s.halve === d.halve && s.includeInAll === d.includeInAll && s.deviceOverlap === d.deviceOverlap && !removed) continue
    sites.push(JSON.stringify([normalizeName(k), s.halve, s.includeInAll, s.deviceOverlap, removed]))
  }
  sites.sort()
  const exclusions = (config.exclusions ?? []).map((ex) => {
    const r = ex ? exclusionRangeMs(ex) : null
    if (!r || !ex.appliesTo) return ['invalid', ex?.reason ?? null]
    const t = ex.appliesTo
    return [t.kind, t.kind === 'all' ? '' : t.name, r.start, r.end]
  })
  return JSON.stringify([fileIds, aliases, sites, exclusions])
}

export class Engine implements EngineApi {
  /** Loaded files by sha256, in load order (Map keeps insertion order). */
  private readonly files = new Map<string, StoredFile>()
  private seq = 0
  /** Bumped on every add/remove/clear (part of the snapshot key). */
  private filesVersion = 0
  private rev = 0
  /** Config of the latest compute(). */
  private config: ProjectConfig | null = null
  private snapshotKey: string | null = null
  private snapshot: Snapshot | null = null
  private memo: Memo = {}
  private queue: Promise<unknown> = Promise.resolve()

  /** Test/diagnostic hook: how often each layer actually ran. */
  readonly runs: EngineRunCounts = {
    parse: 0,
    process: 0,
    analyze: 0,
    mergeSuggestions: 0,
    exclusionSuggestions: 0,
    seasonSuggestion: 0,
    snapshots: 0,
  }

  /** Run `fn` after every earlier call has finished (calls never interleave). */
  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const p = this.queue.then(fn)
    this.queue = p.catch(() => undefined)
    return p
  }

  /* ---------------------------------------------------------------- */
  /* Files                                                            */
  /* ---------------------------------------------------------------- */

  /**
   * Hash and parse files and keep the recognised ones (does not compute). A file identical (same SHA-256) to one
   * already loaded, or to an earlier one in the same call, is skipped and reported with the loaded file's name.
   * Files that are not recognised counter files are not kept. `bytes` are kept by reference (the project zip stores
   * them byte-for-byte), so callers must not modify them afterwards.
   */
  addFiles(inputs: EngineFileInput[]): Promise<AddFilesResult> {
    return this.serial(async () => {
      const result: AddFilesResult = { added: [], duplicates: [], rejected: [] }
      const inProject = this.inProjectSet()
      for (const input of inputs) {
        const id = await sha256Hex(input.bytes)
        const existing = this.files.get(id)
        if (existing) {
          result.duplicates.push({ name: input.name, existingName: existing.parsed.name })
          continue
        }
        const parsed = await parseFile({ name: input.name, bytes: input.bytes, addedAt: input.addedAt ?? nowIsoLocal() })
        this.runs.parse++
        if (!parsed.recognised) {
          const issue = parsed.issues.find((i) => i.kind === 'not-recognised')
          result.rejected.push({ name: input.name, reason: issue?.message ?? NOT_RECOGNISED })
          continue
        }
        const stored: StoredFile = {
          parsed,
          bytes: input.bytes,
          seq: this.seq++,
          logs: parsed.logs.map(logSummary),
          issues: fileIssues(parsed),
        }
        this.files.set(parsed.id, stored)
        this.filesVersion++
        result.added.push(this.fileSummary(stored, null, inProject))
      }
      return result
    })
  }

  removeFile(id: string): Promise<void> {
    return this.serial(() => {
      if (this.files.delete(id)) this.filesVersion++
    })
  }

  clear(): Promise<void> {
    return this.serial(() => {
      this.files.clear()
      this.filesVersion++
      this.memo = {}
      this.snapshot = null
      this.snapshotKey = null
    })
  }

  private inProjectSet(): Set<string> {
    const set = new Set<string>()
    for (const e of this.config?.files ?? []) if (e && typeof e.sha256 === 'string') set.add(e.sha256)
    return set
  }

  /** Canonical order (SPEC §5): config.files order (by sha256), then the rest by load order. */
  private canonical(config: ProjectConfig): StoredFile[] {
    const out: StoredFile[] = []
    const seen = new Set<string>()
    for (const e of config.files ?? []) {
      const f = e && typeof e.sha256 === 'string' ? this.files.get(e.sha256) : undefined
      if (f && !seen.has(f.parsed.id)) {
        seen.add(f.parsed.id)
        out.push(f)
      }
    }
    const rest = [...this.files.values()].filter((f) => !seen.has(f.parsed.id)).sort((a, b) => a.seq - b.seq)
    return out.concat(rest)
  }

  private fileSummary(f: StoredFile, stats: FileStats | null, inProject: Set<string>): FileSummary {
    const p = f.parsed
    return {
      id: p.id,
      name: p.name,
      size: p.size,
      addedAt: p.addedAt,
      recognised: p.recognised,
      logs: f.logs,
      issues: f.issues,
      stats,
      inProject: inProject.has(p.id),
    }
  }

  /* ---------------------------------------------------------------- */
  /* Compute                                                          */
  /* ---------------------------------------------------------------- */

  compute(config: ProjectConfig): Promise<Snapshot> {
    return this.serial(() => this.computeNow(config))
  }

  private computeNow(config: ProjectConfig): Snapshot {
    const t0 = now()
    const snapKey = `${this.filesVersion}\u0000${JSON.stringify(config)}`
    this.config = config
    if (this.snapshot && this.snapshotKey === snapKey) return this.snapshot

    const m = this.memo
    const files = this.canonical(config)
    const pKey = processKey(
      files.map((f) => f.parsed.id),
      config,
    )
    if (m.processKey !== pKey || !m.processed) {
      m.processed = processData(
        files.map((f) => f.parsed),
        config,
      )
      m.processKey = pKey
      m.siteBase = m.processed.sites.map(siteBase)
      m.hourlyRows = hourlyRowCount(m.processed)
      this.runs.process++
    }
    const processed = m.processed

    const aKey = `${pKey}\u0000${JSON.stringify(config.season ?? null)}`
    if (m.analyzeKey !== aKey || !m.analysis) {
      m.analysis = analyze(processed, config)
      m.analyzeKey = aKey
      this.runs.analyze++
    }

    const dismissed = JSON.stringify(config.dismissedSuggestions ?? [])
    const sKey = `${pKey}\u0000${dismissed}`
    if (m.mergeKey !== sKey || !m.merges) {
      m.merges = suggestMerges(processed, config)
      m.mergeKey = sKey
      this.runs.mergeSuggestions++
    }
    // Anomaly detection doesn't read dismissedSuggestions, so ignoring or restoring a suggestion only re-splits.
    if (m.exclAllKey !== pKey || !m.exclAll || !m.exclDays) {
      m.exclAll = findExclusionSuggestions(processed, config)
      m.exclDays = suggestionDayProfiles(processed, m.exclAll)
      m.exclAllKey = pKey
      this.runs.exclusionSuggestions++
    }
    if (m.exclKey !== sKey || !m.excl || !m.exclIgnored) {
      const split = splitExclusionSuggestions(m.exclAll, config)
      m.excl = split.active
      m.exclIgnored = split.ignored
      m.exclKey = sKey
    }
    const seasonKey = `${sKey}\u0000${config.season?.preset ?? ''}`
    if (m.seasonKey !== seasonKey || m.season === undefined) {
      m.season = suggestSeasonPreset(processed, config)
      m.seasonKey = seasonKey
      this.runs.seasonSuggestion++
    }

    const inProject = this.inProjectSet()
    const stats = new Map(processed.fileStats.map((s) => [s.fileId, s]))
    const snapshot: Snapshot = {
      rev: ++this.rev,
      config,
      files: files.map((f) => this.fileSummary(f, stats.get(f.parsed.id) ?? null, inProject)),
      rawNames: processed.rawNames,
      sites: (m.siteBase ?? []).map((s) => ({ ...s, settings: siteSettings(config, s.site) })),
      issues: processed.issues,
      analysis: m.analysis,
      mergeSuggestions: m.merges,
      exclusionSuggestions: m.excl,
      ignoredExclusionSuggestions: m.exclIgnored,
      suggestionDays: m.exclDays,
      seasonSuggestion: m.season,
      hourlyRows: m.hourlyRows ?? 0,
      computeMs: 0,
    }
    snapshot.computeMs = now() - t0
    this.snapshot = snapshot
    this.snapshotKey = snapKey
    this.runs.snapshots++
    return snapshot
  }

  /** State of the latest compute(), recomputed (cheaply, memoised) if files changed since. */
  private current(): { config: ProjectConfig; processed: ProcessedData; analysis: AnalysisResult } {
    if (!this.config) throw new Error('Nothing has been calculated yet. Load some counter files first.')
    const snap = this.computeNow(this.config)
    const { processed } = this.memo
    if (!processed) throw new Error('Nothing has been calculated yet. Load some counter files first.')
    return { config: snap.config, processed, analysis: snap.analysis }
  }

  /* ---------------------------------------------------------------- */
  /* Exports                                                          */
  /* ---------------------------------------------------------------- */

  buildWorkbook(opts: WorkbookOptions): Promise<Uint8Array> {
    return this.serial(() => {
      const { config, processed, analysis } = this.current()
      return buildReportWorkbook(analysis, processed, config, {
        includeHourly: opts.includeHourly,
        generatedAt: opts.generatedAt,
        appVersion: APP_VERSION,
      })
    })
  }

  buildHourlyCsv(): Promise<string> {
    return this.serial(() => buildHourlyCsv(this.current().processed))
  }

  buildProjectZip(opts: { savedAt: string }): Promise<{ zip: Uint8Array; config: ProjectConfig }> {
    return this.serial(() => {
      const { config, processed } = this.current()
      const files = this.canonical(config)
      const names = new Set<string>(processed.rawNames.map((r) => r.rawName))
      for (const f of files) for (const log of f.parsed.logs) names.add(log.rawName)
      return buildProjectZip(
        files.map((f) => ({ name: f.parsed.name, bytes: f.bytes, sha256: f.parsed.id, addedAt: f.parsed.addedAt })),
        config,
        { savedAt: opts.savedAt, appVersion: APP_VERSION, counterNames: [...names] },
      )
    })
  }
}
