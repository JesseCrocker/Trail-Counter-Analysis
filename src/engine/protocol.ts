/**
 * Engine API shared by the Web Worker (src/engine/worker.ts), the in-process Engine
 * (src/engine/Engine.ts, used directly by tests) and the main-thread client
 * (src/engine/client.ts). Large per-bin data never leaves the engine; the UI
 * receives a Snapshot of summaries + analysis results.
 */
import type {
  AnalysisResult,
  ExclusionSuggestion,
  FileStats,
  MergeSuggestion,
  Ms,
  ParseIssue,
  ProjectConfig,
  QualityIssue,
  RawNameInfo,
  SeasonSuggestion,
  SiteSettings,
  SuggestionDayProfile,
} from '../lib/types'

export interface LogSummary {
  index: number
  rawName: string
  nameFromFile: boolean
  serial: string | null
  mode: string | null
  period: number
  periodInferred: boolean
  binHours: number
  timestampMode: boolean
  first: Ms | null
  last: Ms | null
  bins: number
  quarantined: number
  noDataCollected: boolean
  rejected: boolean
  /** Sum of raw counts in kept bins. */
  total: number
}

export interface FileSummary {
  id: string
  name: string
  size: number
  addedAt: string
  recognised: boolean
  logs: LogSummary[]
  /** File-level issues followed by every log's issues (logIndex set). */
  issues: ParseIssue[]
  /** Dedupe statistics in canonical order (null for unrecognised files). */
  stats: FileStats | null
  /** Listed in config.files (i.e. part of the saved/restored project). */
  inProject: boolean
}

export interface SiteSummary {
  site: string
  rawNames: string[]
  devices: string[]
  settings: SiteSettings
  hasHourly: boolean
  hasCoarse: boolean
  first: Ms | null
  last: Ms | null
  bins: number
  /** Sum of kept values (after halving and exclusions), whole record, not season filtered. */
  total: number
  excludedBins: number
  excludedValue: number
  deviceOverlapHours: number
}

export interface Snapshot {
  /** Monotonic revision; the UI ignores snapshots older than the newest it has. */
  rev: number
  /** The config this snapshot was computed from. */
  config: ProjectConfig
  /** Files in canonical order. */
  files: FileSummary[]
  rawNames: RawNameInfo[]
  sites: SiteSummary[]
  issues: QualityIssue[]
  analysis: AnalysisResult
  mergeSuggestions: MergeSuggestion[]
  /** Exclusion suggestions to review (not dismissed). */
  exclusionSuggestions: ExclusionSuggestion[]
  /** Exclusion suggestions the user ignored (dismissed) that the data still produces, in the same order. */
  ignoredExclusionSuggestions: ExclusionSuggestion[]
  /**
   * Hour-by-hour profiles of the days the high-day and spike-hour suggestions touch, in both lists above (by site,
   * then date).
   */
  suggestionDays: SuggestionDayProfile[]
  seasonSuggestion: SeasonSuggestion | null
  /** Rows the Hourly data sheet would have. */
  hourlyRows: number
  /** Milliseconds spent computing (for diagnostics). */
  computeMs: number
}

export interface EngineFileInput {
  name: string
  bytes: Uint8Array
  /** Local wall clock "YYYY-MM-DDTHH:mm:ss"; defaults to now. */
  addedAt?: string
}

export interface AddFilesResult {
  /** Newly added recognised files. */
  added: FileSummary[]
  /** Files identical (same SHA-256) to an already loaded file — skipped. */
  duplicates: { name: string; existingName: string }[]
  /** Files that are not recognised counter files (not kept). */
  rejected: { name: string; reason: string }[]
}

export interface WorkbookOptions {
  includeHourly: boolean
  /** Local wall clock "YYYY-MM-DDTHH:mm:ss". */
  generatedAt: string
}

export interface EngineApi {
  /** Parse and keep files (does not compute). Duplicates by SHA-256 are skipped. */
  addFiles(files: EngineFileInput[]): Promise<AddFilesResult>
  removeFile(id: string): Promise<void>
  /** Remove every file. */
  clear(): Promise<void>
  /** Store the config and compute a snapshot (memoised when nothing changed). */
  compute(config: ProjectConfig): Promise<Snapshot>
  /** XLSX bytes for the last computed config. */
  buildWorkbook(opts: WorkbookOptions): Promise<Uint8Array>
  /** Hourly data CSV for the last computed config. */
  buildHourlyCsv(): Promise<string>
  /**
   * Project zip for the last computed config; the returned config has files/knownCounterNames/savedAt updated
   * (the UI adopts it as the new saved state).
   */
  buildProjectZip(opts: { savedAt: string }): Promise<{ zip: Uint8Array; config: ProjectConfig }>
}

/* ---- Worker message protocol ---- */

export type EngineMethod = keyof EngineApi

export interface EngineRequest {
  id: number
  method: EngineMethod
  args: unknown[]
}

export type EngineResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string }
