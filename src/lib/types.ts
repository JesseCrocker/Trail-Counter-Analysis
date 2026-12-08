/**
 * Shared contract for TrailCount. See docs/SPEC.md (v2).
 *
 * TIME MODEL: every instant is a "naive wall-clock" timestamp encoded as
 * `Date.UTC(y, m - 1, d, h, min)` milliseconds (type `Ms`). Only `getUTC*`
 * accessors may be used on these values. Never create local-time Dates from
 * counter data, never call `new Date(string)` / `Date.parse`. (SPEC §3)
 */

export type Ms = number

export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000

/** Sentinel scope id for the aggregate of all sites with includeInAll. */
export const ALL_SITES = '__ALL__'
export const ALL_SITES_LABEL = 'All sites'

/**
 * Format id written to every saved project's config.json. It predates the TrailCount name and
 * must stay as is: changing it would make every project zip saved so far fail to load.
 */
export const CONFIG_FORMAT = 'trail-counter-analysis-project' as const
export const CONFIG_FORMAT_VERSION = 1 as const

/** Earliest plausible data date; earlier rows are quarantined (SPEC §2.6). */
export const MIN_SANE_MS: Ms = Date.UTC(2005, 0, 1)

/* ================================================================== */
/* Parsing (SPEC §2)                                                   */
/* ================================================================== */

export type IssueLevel = 'info' | 'warning' | 'error'

/** Machine-readable kinds for grouped parse issues. */
export type ParseIssueKind =
  | 'not-recognised' // file has no counter logs and no rows (file-level error)
  | 'missing-name'
  | 'missing-serial'
  | 'missing-period' // PERIOD inferred
  | 'period-mismatch' // >5% of gaps disagree with declared PERIOD
  | 'unsupported-period' // 24 % n !== 0 -> log rejected
  | 'daily-start-not-midnight'
  | 'invalid-row' // malformed row / invalid calendar date / missing count
  | 'minutes-floored'
  | 'duplicate-in-log'
  | 'unsorted'
  | 'quarantined' // rows before 2005 or after downloadedAt + 1h
  | 'clock-reset' // =TIME not sane
  | 'clock-offset' // |=TIME - downloadStartedAt| > 15 min
  | 'possibly-truncated'
  | 'empty-log' // "no data collected" / no rows (info)
  | 'factory-name' // kept log still has the factory default name; listed with its serial (info, SPEC §2.7)
  | 'timestamp-mode' // experimental notice
  | 'timestamp-count-field' // trailing numeric != 1 in timestamp mode
  | 'timestamp-outside-window'
  | 'timestamp-window-too-long'
  | 'decode-fallback' // latin1 decode fallback
  | 'other'

/** A grouped parse issue (one per file+log+kind). */
export interface ParseIssue {
  kind: ParseIssueKind
  level: IssueLevel
  /** Plain-language message, may include counts/ranges. */
  message: string
  /** Index of the counter log within the file (undefined = file-level). */
  logIndex?: number
  /** Number of occurrences grouped into this issue. */
  count: number
  /** 1-based physical line numbers of first / last occurrence. */
  firstLine?: number
  lastLine?: number
  /** Optional affected time span (naive wall clock). */
  from?: Ms
  to?: Ms
}

/** One bin as read from the file (timestamp mode: already binned hourly). */
export interface RawBin {
  /** Bin start, naive wall clock, floored to the hour. */
  start: Ms
  /** Raw count from the file (integer >= 0). */
  count: number
  /** 1-based source line (first detection for timestamp mode; 0 for zero-filled hours). */
  line: number
}

export interface CounterLog {
  /** 0-based position within the file (counting only kept logs). */
  index: number
  /**
   * Counter name normalised: trimmed, internal whitespace collapsed (normalizeName). A factory-default name becomes
   * "FRESH FROM FACTORY (<serial>)" (or "FRESH FROM FACTORY" without a serial), SPEC §2.7.
   */
  rawName: string
  /** False when rawName is a fallback ("Unnamed <serial>" / "<file> #n"). */
  nameFromFile: boolean
  /** "*Serial Number" header (the only device identifier); null if absent. */
  serial: string | null
  mode: string | null
  storedRecords: number | null
  /** PERIOD as written (or inferred when missing). */
  period: number
  periodInferred: boolean
  /** Bin width in hours: 1 for hourly and timestamp mode, 24 daily, n for 24 % n === 0. */
  binHours: number
  timestampMode: boolean
  startSetting: Ms | null
  /** Sane =DOCK TIME before "Counter log start" (null if missing/not sane). */
  downloadStartedAt: Ms | null
  /** Last sane =DOCK TIME after the data phase (null if missing/not sane). */
  downloadedAt: Ms | null
  /** Sane =TIME value (null if missing/not sane). */
  counterClockAtDownload: Ms | null
  /** True when the log said "no data collected" / "Did not reach START". */
  noDataCollected: boolean
  /** Kept bins, sorted ascending by start, unique starts. Excludes quarantined rows. */
  bins: RawBin[]
  /** Quarantined rows (SPEC §2.6), reported but never analysed. */
  quarantined: RawBin[]
  /** True when the log was rejected (e.g. unsupported PERIOD); bins is then empty. */
  rejected: boolean
  issues: ParseIssue[]
}

export interface ParsedFile {
  /** SHA-256 hex of the raw bytes. Identity for de-duplication of files. */
  id: string
  name: string
  size: number
  /** Local wall-clock "YYYY-MM-DDTHH:mm:ss" when the file was first added. */
  addedAt: string
  /**
   * Kept logs. Factory-default logs with no rows are dropped without a trace (SPEC §2.7), so a recognised file can
   * have no logs at all.
   */
  logs: CounterLog[]
  /** File-level issues (log-level issues live on each log). */
  issues: ParseIssue[]
  /**
   * False when the file is not a recognised counter file (logs empty, issue 'not-recognised'). A recognised file can
   * still have no logs (see `logs`).
   */
  recognised: boolean
}

/* ================================================================== */
/* Project config — config.json (SPEC §4)                              */
/* ================================================================== */

export type SeasonPreset = 'calendar' | 'winter' | 'summer' | 'custom'
export type WeekStart = 'season' | 'iso'

export interface SeasonConfig {
  preset: SeasonPreset
  startMonth: number // 1-12
  startDay: number // 1-31 (validated against month; Feb 29 allowed)
  endMonth: number
  endDay: number
  weekStart: WeekStart
}

export type DeviceOverlapPolicy = 'one' | 'sum'

export interface SiteSettings {
  /** Divide counts by two (out-and-back trails). */
  halve: boolean
  /** Include this site in the "All sites" aggregate. */
  includeInAll: boolean
  /** How overlapping distinct devices in one site combine (SPEC §5 step 6). */
  deviceOverlap: DeviceOverlapPolicy
  notes?: string
  /**
   * Leave this site out of every result (SPEC §5 step 4a). Its counter files are kept unchanged in the project and
   * its counters stay listed, so the site can be restored. Absent = false.
   */
  removed?: boolean
}

export type ExclusionTarget =
  | { kind: 'all' }
  | { kind: 'site'; name: string }
  /** A normalised raw counter name (one counter within a combined site). */
  | { kind: 'counter'; name: string }

export interface Exclusion {
  id: string
  appliesTo: ExclusionTarget
  /** Half-open [start, end), "YYYY-MM-DDTHH:00" naive wall clock. */
  start: string
  end: string
  reason?: string
  source?: 'manual' | 'suggestion'
}

export interface ProjectFileEntry {
  /** Path inside the zip relative to config.json, e.g. "data/ShuttleFile 250403.TXT". */
  path: string
  originalName: string
  sha256: string
  size: number
  addedAt: string
}

export interface ProjectConfig {
  format: typeof CONFIG_FORMAT
  formatVersion: typeof CONFIG_FORMAT_VERSION
  projectName: string
  savedAt?: string
  appVersion?: string
  files: ProjectFileEntry[]
  /** Raw names present at last save (drives the "New" badge). */
  knownCounterNames: string[]
  /** normalised raw counter name -> final site name; single-level; missing key = identity. */
  siteAliases: Record<string, string>
  /** keyed by site name. Missing entry = DEFAULT_SITE_SETTINGS. */
  sites: Record<string, SiteSettings>
  exclusions: Exclusion[]
  season: SeasonConfig
  /** Suggestion ids the user dismissed ("merge:a|b", "anomaly:<site>:<kind>:<start>"). */
  dismissedSuggestions: string[]
  /** Unknown keys from a loaded config, preserved on save. */
  [extra: string]: unknown
}

export const DEFAULT_SITE_SETTINGS: SiteSettings = { halve: false, includeInAll: true, deviceOverlap: 'one' }

/* ================================================================== */
/* Processing output (SPEC §5)                                         */
/* ================================================================== */

/** A processed bin for one site (after dedupe, exclusions, device combine, halving). */
export interface Bin {
  start: Ms
  /** Width in hours (1, 24, or n). */
  hours: number
  /** Users (may be fractional after halving). */
  value: number
}

/** Per-file statistics from dedupe in canonical order. */
export interface FileStats {
  fileId: string
  /** Kept (non-quarantined) bins in the file. */
  bins: number
  /** Bins whose (device, start) was not seen in an earlier file. */
  newBins: number
  /** Bins identical to one from an earlier file (re-download). */
  duplicateBins: number
  /** Bins whose value conflicts with another file's bin for the same (device, start). */
  conflictBins: number
  quarantinedBins: number
  /** Per raw name in this file: date range contributed. */
  counters: { rawName: string; serial: string | null; first: Ms | null; last: Ms | null; bins: number }[]
}

export interface RawNameInfo {
  rawName: string
  site: string
  serials: string[]
  fileIds: string[]
  first: Ms | null
  last: Ms | null
  /** Surviving bins attributed to this raw name after dedupe. */
  binCount: number
  /** Sum of raw counts of surviving bins (before halving/exclusions). */
  rawTotal: number
  /** Raw bin widths seen (e.g. [1] or [1, 24]). */
  binHours: number[]
}

export interface SiteSeries {
  site: string
  rawNames: string[]
  /** Distinct device keys (serial, or "name:<site>" when serial missing). */
  devices: string[]
  settings: SiteSettings
  /** Sorted by start; NOT season filtered; excluded bins removed. Values after halving. */
  bins: Bin[]
  /** Bins removed by exclusions (values after halving), for timeline shading and stats. */
  excluded: Bin[]
  /** Hours where ≥ 2 distinct devices of this site overlapped. */
  deviceOverlapHours: number
  hasHourly: boolean
  /** Has any non-hourly bins (daily or n-hour). */
  hasCoarse: boolean
}

export type QualityKind =
  | 'parse'
  | 'duplicate-file'
  | 'dedupe-conflict'
  | 'device-overlap'
  | 'device-overlap-gap'
  | 'no-serial'
  | 'quarantined'
  | 'gap'
  | 'empty-log'
  | 'rejected-file'
  | 'removed-site'
  | 'other'

export interface QualityIssue {
  kind: QualityKind
  level: IssueLevel
  /** Plain language, including the effect ("treated as missing, not zero"). */
  message: string
  site?: string
  rawName?: string
  fileId?: string
  fileName?: string
  logIndex?: number
  firstLine?: number
  lastLine?: number
  from?: Ms
  to?: Ms
  count?: number
}

export interface ProcessedData {
  sites: SiteSeries[]
  rawNames: RawNameInfo[]
  fileStats: FileStats[]
  issues: QualityIssue[]
}

/* ================================================================== */
/* Analysis output (SPEC §6)                                           */
/* ================================================================== */

export type SeasonStatus = 'complete' | 'partial' | 'in-progress'

export interface SeasonInfo {
  /** Season key = calendar year in which the window starts. */
  key: number
  /** "2025" (single-year window) or "2024–25" (spans New Year; en dash). */
  label: string
  /** First day of the (clamped) window, 00:00. */
  start: Ms
  /** Day after the last day of the window, 00:00. */
  endExclusive: Ms
  days: number
  /** seasonKey mod 8. */
  colorSlot: number
}

/** Position of a calendar day within the season (aligns seasons on one axis). */
export interface DayPosition {
  /** "MM-DD" */
  key: string
  /** "Nov 1" */
  label: string
  month: number
  day: number
}

/** "all" or a season key as a string. */
export type SeasonSel = string

export type AvgMethod = 'direct' | 'common-days' | 'sum-of-site-averages'

export interface HourOfDayRow {
  hour: number // 0-23
  /** Avg users in this hour over complete days (null if none). */
  avg: number | null
  /** Number of complete days contributing to avg. */
  n: number
  /** Total users in this hour over all hourly bins (complete days or not). */
  total: number
  /** Hourly bins contributing to total. */
  bins: number
  /** All sites only: avg is the estimated sum of per-site averages (fewer than 3 common complete days). */
  estimated?: boolean
}

export interface DayOfWeekRow {
  weekday: number // 0 = Monday … 6 = Sunday
  /** Mean daily total over complete days (null if none). */
  avg: number | null
  median: number | null
  /** Complete days contributing. */
  n: number
  /** Sum over all bins on this weekday. */
  total: number
  daysWithData: number
  /** All sites only: avg is the estimated sum of per-site averages (fewer than 3 common complete days). */
  estimated?: boolean
}

export interface HeatCell {
  weekday: number // 0 = Monday
  hour: number
  avg: number | null
  n: number
  /** All sites only: avg is the estimated sum of per-site averages. */
  estimated?: boolean
}

/** Fields shared by period rows (day/week/month/season). */
export interface PeriodCoverage {
  daysInWindow: number
  daysWithData: number
  completeDays: number
  /** completeDays < daysInWindow (or All-sites: any active site not fully covered). */
  partial: boolean
  /** All-sites only: active included sites / sites complete for the whole period. */
  sitesActive?: number
  sitesComplete?: number
}

export interface DailyRow {
  date: Ms // 00:00
  seasonKey: number
  /**
   * "MM-DD" position key (see AnalysisResult.positions). The day's own month and day, except for a season start that
   * was clamped from Feb 29 to Feb 28 in a non-leap year: that day is the season's first day, so it takes the "02-29"
   * position (the window's first position) instead of a "02-28" slot that is outside the window or at its far end.
   */
  position: string
  value: number
  hoursCovered: number
  complete: boolean
  /** All-sites only. */
  sitesActive?: number
  sitesComplete?: number
}

export interface WeeklyRow extends PeriodCoverage {
  seasonKey: number
  /** 1-based (season weeks) or ISO week number (iso). */
  week: number
  /** For ISO weeks, the ISO week-year; otherwise equals seasonKey. */
  weekYear: number
  /** First / last calendar day of this week clipped to the season window (00:00). */
  start: Ms
  end: Ms
  /** 0-based order of this week within the season (x-axis alignment key for season weeks). */
  order: number
  value: number
  avgPerCompleteDay: number | null
  avgMethod: AvgMethod
}

export interface MonthlyRow extends PeriodCoverage {
  seasonKey: number
  month: number // 1-12
  /**
   * 0-based order of the month within the season: its index in AnalysisResult.monthOrder. This, not `month`, is the
   * key of a month within a season: a window that starts and ends in the same month (e.g. Jul 15 – Jul 14) has two
   * rows for that month (order 0 and order 12).
   */
  order: number
  value: number
  avgPerCompleteDay: number | null
  avgMethod: AvgMethod
}

export interface SeasonTotalRow extends PeriodCoverage {
  seasonKey: number
  label: string
  status: SeasonStatus
  total: number
  hoursCovered: number
  /** 0..1 — SPEC §5 / §6.3 definition. */
  coverage: number
  avgPerCompleteDay: number | null
  avgMethod: AvgMethod
}

export interface SeasonChangeRow {
  seasonKey: number
  prevSeasonKey: number
  /* Raw (A6 totals) */
  total: number
  prevTotal: number
  change: number
  /** Fraction (0.12 = +12%); null when prevTotal is 0. */
  changePct: number | null
  coverage: number
  prevCoverage: number
  /** Raw Δ% may be charted (both ≥ 90% coverage and within 5 points). */
  rawComparable: boolean
  /* Like-for-like (primary) */
  lflDays: number
  lflFullDayEquivalents: number
  lflTotal: number
  lflPrevTotal: number
  lflChange: number
  lflChangePct: number | null
  /** lflFullDayEquivalents ≥ 28. */
  lflSufficient: boolean
  /** All-sites only: sites with no overlap (contributing nothing to like-for-like). */
  lflSitesWithoutOverlap?: string[]
}

export interface SiteSeasonCoverage {
  site: string
  seasonKey: number
  coverage: number
  completeDays: number
  daysWithData: number
}

export interface ScopeAnalysis {
  /** Site name, or ALL_SITES. */
  scope: string
  label: string
  isAll: boolean
  /** Sites contributing (ALL_SITES: those with includeInAll and data). */
  sites: string[]
  /** All-sites: included sites left out of A1/A8 because they have no hourly data. */
  sitesWithoutHourly: string[]
  /** Season keys with any data for this scope, ascending. */
  seasonKeys: number[]
  hasHourly: boolean
  /** First / last data day for this scope (season-filtered), 00:00. */
  firstDay: Ms | null
  lastDay: Ms | null
  hourOfDay: Record<SeasonSel, { rows: HourOfDayRow[]; method: AvgMethod }>
  dayOfWeek: Record<SeasonSel, { rows: DayOfWeekRow[]; method: AvgMethod }>
  heatmap: Record<SeasonSel, { cells: HeatCell[]; method: AvgMethod }>
  daily: DailyRow[]
  weekly: WeeklyRow[]
  monthly: MonthlyRow[]
  seasonTotals: SeasonTotalRow[]
  seasonChange: SeasonChangeRow[]
  /** All-sites: site × season coverage table. Per-site scope: its own rows. */
  coverage: SiteSeasonCoverage[]
  /** Human-readable caveats for this scope. */
  notes: string[]
}

export interface OutsideSeasonStat {
  site: string
  value: number
  bins: number
}

export interface TimelineDay {
  date: Ms
  value: number
  hoursCovered: number
  /** Users removed by exclusions on this day (after halving). */
  excludedValue: number
  excludedHours: number
}

/** Whole-record daily series for one site (A9), not season filtered. */
export interface SiteTimeline {
  site: string
  days: TimelineDay[]
}

export interface AnalysisResult {
  season: SeasonConfig
  /** "Year" (calendar preset) or "Season". */
  periodNoun: 'Year' | 'Season'
  /** All seasons present in the dataset, chronological. */
  seasons: SeasonInfo[]
  /** Day positions in season order (includes Feb 29 when the window contains it). */
  positions: DayPosition[]
  /**
   * Months in season order (only months intersecting the window). A month appears twice, first and last, when the
   * window starts and ends in it and spans New Year (e.g. Jul 15 – Jul 14 → [7, 8, …, 6, 7]); see MonthlyRow.order.
   */
  monthOrder: number[]
  /** ALL_SITES first (when ≥ 1 site), then sites in alphabetical (locale) order. */
  scopes: ScopeAnalysis[]
  outsideSeason: OutsideSeasonStat[]
  timelines: SiteTimeline[]
  /** Latest data day across all sites (season-filtered), 00:00; null if none. */
  lastDataDay: Ms | null
}

/* ================================================================== */
/* Suggestions (SPEC §6.4)                                             */
/* ================================================================== */

export interface MergeSuggestion {
  /** "merge:<a>|<b>" with a < b lexicographically. */
  id: string
  a: string
  b: string
  reason: 'normalised-equal' | 'similar-spelling' | 'same-serial'
  message: string
  /** Suggested surviving site name (the one with more data). */
  into: string
}

export interface ExclusionSuggestion {
  /** "anomaly:<site>:<kind>:<startIso>" */
  id: string
  site: string
  kind: 'high-day' | 'zero-run' | 'spike-hour'
  /** Half-open range as config strings. */
  start: string
  end: string
  reason: string
  /** Users that excluding would remove (after halving). */
  value: number
}

/**
 * Hour-by-hour view of one day touched by a high-day or spike-hour suggestion (SPEC §6.4), drawn with the suggestion
 * so the user can judge it. Kept bins only, values after halving: excluded hours are gaps, like hours not recorded.
 */
export interface SuggestionDayProfile {
  site: string
  /** 00:00 of the day. */
  date: Ms
  /** Users in each hour 0–23 (24 entries); null when the hour has no hourly record (not recorded, or excluded). */
  hours: (number | null)[]
  /** Users recorded that day in bins longer than an hour (daily or multi-hour totals), which can't be split by hour. */
  coarseUsers: number
  /** Bins longer than an hour that start that day. */
  coarseBins: number
  /**
   * A typical day nearby: for each hour, the median users over the site's other days within ±45 days that have all
   * 24 hours recorded hourly. Null when there are fewer than 7 such days.
   */
  typical: number[] | null
  /** Days the typical day was taken over (also set when there were too few for `typical`). */
  typicalDays: number
}

export interface SeasonSuggestion {
  preset: 'winter' | 'summer'
  message: string
}
