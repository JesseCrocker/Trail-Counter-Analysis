/**
 * Pure decision and text helpers for the app store (src/state/store.tsx) and the shell/data/season UI.
 * No React, no DOM, no engine calls: everything here is unit-tested (tests/unit/state-*.test.ts).
 */
import type { FileSummary, LogSummary, SiteSummary } from '../engine/protocol'
import { describeWindow } from '../lib/season'
import { formatPct, formatTotal } from '../lib/format'
import type { IngestPlan } from '../lib/ingest'
import { compareNames, normalizeName } from '../lib/names'
import { dayStart, formatDateHuman, formatDateTime, parseIsoLocal } from '../lib/time'
import {
  DAY_MS,
  HOUR_MS,
  type AnalysisResult,
  type FileStats,
  type IssueLevel,
  type Ms,
  type QualityIssue,
  type QualityKind,
  type SeasonConfig,
  type SeasonPreset,
} from '../lib/types'
import type { Notice, NoticeKind, Theme } from './api'

/* ================================================================== */
/* Small text helpers                                                  */
/* ================================================================== */

/** "1 file" / "1,234 files". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatTotal(n)} ${Math.round(n) === 1 ? one : many}`
}

/** "812 B", "45.2 KB", "1.3 MB" (1 KB = 1024 B). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '–'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** "Nov 1, 2022 – Jun 2, 2025" from two naive instants (day precision). */
export function formatDayRange(first: Ms, last: Ms): string {
  const a = formatDateHuman(dayStart(first))
  const b = formatDateHuman(dayStart(last))
  return a === b ? a : `${a} – ${b}`
}

/* ================================================================== */
/* Loading rules (SPEC §7.2)                                           */
/* ================================================================== */

export type PlanKind =
  /** More than one project in one selection: reject the whole selection. */
  | 'multiple-projects'
  /** One config.json that can't be used: show the error, offer "Load the data files only". */
  | 'invalid-project'
  /** A usable project (its own data files plus any loose counter candidates). */
  | 'project'
  /** No project: just counter candidates. */
  | 'files'
  /** Nothing usable (everything rejected, or only junk). */
  | 'nothing'

/** Which branch of the loading rules applies to an ingest plan. */
export function classifyPlan(plan: Pick<IngestPlan, 'project' | 'projectError' | 'projectErrorKind' | 'counterCandidates'>): PlanKind {
  if (plan.projectErrorKind === 'multiple') return 'multiple-projects'
  if (plan.projectErrorKind === 'invalid' || (plan.projectError && !plan.project)) return 'invalid-project'
  if (plan.project) return 'project'
  if (plan.counterCandidates.length > 0) return 'files'
  return 'nothing'
}

/**
 * Restore with nothing loaded, or when the current config is still all defaults → adopt the project config
 * (merging already-loaded files). Otherwise ask ("Open this project" / "Add its data files only").
 */
export function restoreDecision(s: { hasFiles: boolean; configIsDefault: boolean }): 'adopt' | 'ask' {
  return !s.hasFiles || s.configIsDefault ? 'adopt' : 'ask'
}

/** Engine inputs for a project's resolved files (missing files skipped), in config.files order. */
export function projectFileInputs(
  files: { entry: { path: string; originalName: string; addedAt: string }; bytes: Uint8Array | null }[],
): { name: string; bytes: Uint8Array; addedAt?: string }[] {
  const out: { name: string; bytes: Uint8Array; addedAt?: string }[] = []
  for (const f of files) {
    if (!f.bytes) continue
    const fromPath = typeof f.entry.path === 'string' ? f.entry.path.split(/[\\/]/).pop() : ''
    const name = f.entry.originalName || fromPath || 'file'
    const input: { name: string; bytes: Uint8Array; addedAt?: string } = { name, bytes: f.bytes }
    if (typeof f.entry.addedAt === 'string' && f.entry.addedAt) input.addedAt = f.entry.addedAt
    out.push(input)
  }
  return out
}

/**
 * config.files without the given files (by sha256), or null when none of them is listed. Used for the per-add
 * summary: canonical order puts listed files first, so a listed file that is added again (it was missing from the
 * project, or removed and added back) is measured against the files loaded before it by leaving it out of the list.
 */
export function withoutListedFiles<T extends { sha256?: unknown }>(files: readonly T[] | undefined, ids: ReadonlySet<string>): T[] | null {
  const list = files ?? []
  const isAdded = (e: T) => !!e && typeof e.sha256 === 'string' && ids.has(e.sha256)
  return list.some(isAdded) ? list.filter((e) => !isAdded(e)) : null
}

/**
 * Warning line of each project file that wasn't found, keyed by its sha256. The ingest step lists the validation
 * warnings first, then one line per problem file (missing or changed) in config.files order; a line is only mapped
 * when it reads as a "wasn't found" line, so an unexpected layout just leaves the warning in place.
 */
export function missingFileLines(
  files: { entry: { sha256?: unknown }; problem?: 'missing' | 'checksum-mismatch' }[],
  warnings: string[],
): Map<string, string> {
  const out = new Map<string, string>()
  const problems = files.filter((f) => f.problem)
  const offset = warnings.length - problems.length
  if (offset < 0) return out
  problems.forEach((f, i) => {
    const line = warnings[offset + i]
    if (f.problem === 'missing' && typeof f.entry.sha256 === 'string' && /wasn't found/.test(line)) out.set(f.entry.sha256.toLowerCase(), line)
  })
  return out
}

/** Remove one occurrence of each line (identical lines for two files are removed one at a time). */
export function removeLines(lines: string[], remove: string[]): string[] {
  const out = lines.slice()
  for (const r of remove) {
    const i = out.indexOf(r)
    if (i >= 0) out.splice(i, 1)
  }
  return out
}

/** Deepest nesting a project config may have; real ones stay under 10 levels. */
export const MAX_CONFIG_DEPTH = 128

/** Nesting depth of a JSON-like value, counted without recursion (stops once past `limit`). */
export function jsonDepth(value: unknown, limit = Infinity): number {
  let max = 0
  const stack: [unknown, number][] = [[value, 1]]
  while (stack.length) {
    const [v, d] = stack.pop() as [unknown, number]
    if (v === null || typeof v !== 'object') continue
    if (d > max) max = d
    if (max > limit) return max
    for (const child of Array.isArray(v) ? v : Object.values(v)) if (child !== null && typeof child === 'object') stack.push([child, d + 1])
  }
  return max
}

/**
 * Why a validated project config still can't be used, or null. A config.json nested thousands of levels deep (only a
 * damaged or hand-made file) parses, but can't be passed to the calculator or saved again, so it is refused up front
 * with the usual "Load the data files only" offer instead of half-restoring (SPEC §4).
 */
export function unusableConfigReason(config: unknown): string | null {
  if (jsonDepth(config, MAX_CONFIG_DEPTH) > MAX_CONFIG_DEPTH) {
    return 'Part of its settings file (config.json) is nested far too deeply to read. The file may be damaged or may have been changed by another program.'
  }
  return null
}

/**
 * Plain-language text for an unexpected technical error (SPEC §4: readable errors). Browser messages about passing
 * data to the background calculator or running out of stack become a sentence a person can act on; anything else
 * is shown as it is.
 */
export function plainErrorMessage(message: string): string {
  if (/maximum call stack|too much recursion|postMessage|could not be cloned|DataCloneError/i.test(message)) {
    return 'The settings or data are too complex for the app to work with, so nothing was calculated. If you opened a project file, it may be damaged: use Start over, or open a different project file.'
  }
  if (/out of memory|allocation failed/i.test(message)) {
    return 'The browser ran out of memory. Try closing other tabs, or load fewer files at a time.'
  }
  return message
}

/** Merge newly rejected inputs into the list (same name + reason shown once; newest last). */
export function mergeRejected(
  prev: { name: string; reason: string }[],
  more: { name: string; reason: string }[],
): { name: string; reason: string }[] {
  if (more.length === 0) return prev
  const key = (r: { name: string; reason: string }) => `${r.name}\u0000${r.reason}`
  const incoming = new Set(more.map(key))
  return [...prev.filter((r) => !incoming.has(key(r))), ...more.filter((r, i, a) => a.findIndex((x) => key(x) === key(r)) === i)]
}

/* ================================================================== */
/* Dirty tracking (SPEC §7.2)                                          */
/* ================================================================== */

export type DirtyEvent =
  | { type: 'files-added' }
  | { type: 'file-removed' }
  | { type: 'config-changed' }
  /**
   * A project was opened; `unsavedFiles` = files loaded that the project doesn't list (merged or added with it);
   * `configChangedSince` = the config was edited after it was adopted, while the project's files were still loading.
   */
  | { type: 'restored'; unsavedFiles: boolean; configChangedSince?: boolean }
  /** A save finished; `changedDuringSave` = the config was edited while the zip was being built. */
  | { type: 'saved'; changedDuringSave: boolean }
  | { type: 'theme-changed' }
  | { type: 'start-over' }

/** Dirty = any file added or removed, or any config change, since the last save or restore (theme excluded). */
export function nextDirty(prev: boolean, e: DirtyEvent): boolean {
  switch (e.type) {
    case 'files-added':
    case 'file-removed':
    case 'config-changed':
      return true
    case 'restored':
      return e.unsavedFiles || !!e.configChangedSince
    case 'saved':
      return e.changedDuringSave ? prev : false
    case 'start-over':
      return false
    case 'theme-changed':
      return prev
  }
}

/**
 * "This app doesn't store your data…" is shown after the first files load, and after files are added to a
 * restored (or already saved) project. It is not re-shown for later additions in an unsaved session where the user
 * already dismissed it.
 */
export function shouldShowSaveReminder(s: { hadFilesBefore: boolean; restored: boolean; hasSaved: boolean }): boolean {
  return !s.hadFilesBefore || s.restored || s.hasSaved
}

export const SAVE_REMINDER_TEXT = "This app doesn't store your data. Save the project file to continue next time."

/* ================================================================== */
/* New counter names (SPEC §7.2)                                       */
/* ================================================================== */

/** Raw names not in knownCounterNames (normalised comparison); empty when nothing is known yet. Sorted, unique. */
export function findNewCounterNames(rawNames: string[], knownCounterNames: string[]): string[] {
  if (!knownCounterNames || knownCounterNames.length === 0) return []
  const known = new Set(knownCounterNames.map(normalizeName))
  const out = new Set<string>()
  for (const n of rawNames) if (!known.has(normalizeName(n))) out.add(n)
  return [...out].sort(compareNames)
}

/** Names the 'new-counters' notice should mention (not yet dismissed). */
export function undismissedNames(names: string[], dismissed: ReadonlySet<string>): string[] {
  return names.filter((n) => !dismissed.has(n))
}

/* ================================================================== */
/* Per-file summary (SPEC §7.2)                                        */
/* ================================================================== */

export type BinUnit = 'hour' | 'day' | 'reading'

/**
 * Shown for a recognised file with no counter logs: it only held factory-default logs with no rows, which are
 * ignored (SPEC §2.7). Calm wording, not a problem.
 */
export const NO_COUNTER_DATA_TEXT = 'No counter data in this file'

/** A loaded (recognised) file that holds no counter logs. */
export function hasNoCounters(file: Pick<FileSummary, 'logs'>): boolean {
  return file.logs.length === 0
}

/** Unit for a file's bins: hours when every log with data is hourly, days when every one is daily. */
export function binUnit(logs: Pick<LogSummary, 'binHours' | 'bins'>[]): BinUnit {
  const widths = new Set(logs.filter((l) => l.bins > 0).map((l) => l.binHours))
  if (widths.size === 0 || (widths.size === 1 && widths.has(1))) return 'hour'
  if (widths.size === 1 && widths.has(24)) return 'day'
  return 'reading'
}

/** "N new hours, M already loaded (identical), K conflicting (newer download kept)". */
export function fileStatsLine(stats: Pick<FileStats, 'newBins' | 'duplicateBins' | 'conflictBins' | 'quarantinedBins'>, unit: BinUnit = 'hour'): string {
  const parts = [
    plural(stats.newBins, `new ${unit}`),
    `${formatTotal(stats.duplicateBins)} already loaded (identical)`,
    `${formatTotal(stats.conflictBins)} conflicting (newer download kept)`,
  ]
  if (stats.quarantinedBins > 0) parts.push(`${formatTotal(stats.quarantinedBins)} set aside (dates look wrong)`)
  return parts.join(', ')
}

type SiteRange = Pick<SiteSummary, 'site' | 'first' | 'last'>

/** How each site's date range grew between two snapshots (new sites included). */
export function siteRangeChanges(prev: SiteRange[], next: SiteRange[]): string[] {
  const before = new Map(prev.map((s) => [s.site, s]))
  const lines: string[] = []
  for (const s of next) {
    if (s.first === null || s.last === null) continue
    const p = before.get(s.site)
    if (!p || p.first === null || p.last === null) {
      lines.push(`New site ${s.site}: ${formatDayRange(s.first, s.last)}`)
      continue
    }
    const grewEnd = dayStart(s.last) > dayStart(p.last)
    const grewStart = dayStart(s.first) < dayStart(p.first)
    if (grewEnd && grewStart) {
      lines.push(`${s.site}: now ${formatDayRange(s.first, s.last)} (was ${formatDayRange(p.first, p.last)})`)
    } else if (grewEnd) {
      lines.push(`${s.site}: data now runs to ${formatDateHuman(dayStart(s.last))} (was ${formatDateHuman(dayStart(p.last))})`)
    } else if (grewStart) {
      lines.push(`${s.site}: data now starts ${formatDateHuman(dayStart(s.first))} (was ${formatDateHuman(dayStart(p.first))})`)
    }
  }
  return lines
}

/** Title + detail lines of the 'files-added' notice. `prevSites` is null when nothing was loaded before. */
export function filesAddedNotice(
  added: Pick<FileSummary, 'name' | 'stats' | 'logs'>[],
  prevSites: SiteRange[] | null,
  nextSites: SiteRange[],
): { title: string; details: string[] } {
  const title = added.length === 1 ? `Added ${added[0].name}` : `Added ${plural(added.length, 'file')}`
  const details = added.map((f) => {
    if (hasNoCounters(f)) return `${f.name}: ${NO_COUNTER_DATA_TEXT.toLowerCase()}`
    return `${f.name}: ${f.stats ? fileStatsLine(f.stats, binUnit(f.logs)) : 'no usable data'}`
  })
  if (prevSites) {
    const growth = siteRangeChanges(prevSites, nextSites)
    details.push(...(growth.length ? growth : ["No site's date range changed."]))
  }
  return { title, details }
}

/** Duplicate-file feedback lines. */
export function duplicateLines(duplicates: { name: string; existingName: string }[]): string[] {
  return duplicates.map((d) =>
    d.name === d.existingName
      ? `${d.name} is already loaded, so it was skipped.`
      : `${d.name} has the same contents as ${d.existingName}, which is already loaded, so it was skipped.`,
  )
}

/* ================================================================== */
/* Restore banner (SPEC §7.2)                                          */
/* ================================================================== */

/** Latest data day (00:00) across sites, or null. */
export function dataThrough(sites: Pick<SiteSummary, 'last'>[]): Ms | null {
  let max: Ms | null = null
  for (const s of sites) if (s.last !== null && (max === null || s.last > max)) max = s.last
  return max === null ? null : dayStart(max)
}

/** Earliest data day (00:00) across sites, or null. */
export function dataFrom(sites: Pick<SiteSummary, 'first'>[]): Ms | null {
  let min: Ms | null = null
  for (const s of sites) if (s.first !== null && (min === null || s.first < min)) min = s.first
  return min === null ? null : dayStart(min)
}

/** "Project restored (saved Apr 3, 2025)" + "4 files, 3 sites, data through Apr 1, 2025. Next: …". */
export function restoredNoticeText(i: { savedAt?: string; fileCount: number; siteCount: number; dataThrough: Ms | null }): {
  title: string
  body: string
} {
  const saved = i.savedAt ? parseIsoLocal(i.savedAt) : null
  const title = saved !== null ? `Project restored (saved ${formatDateHuman(saved)})` : 'Project restored'
  const parts = [plural(i.fileCount, 'file'), plural(i.siteCount, 'site')]
  if (i.dataThrough !== null) parts.push(`data through ${formatDateHuman(i.dataThrough)}`)
  return { title, body: `${parts.join(', ')}. Next: add the new files from your counters.` }
}

/** "saved Apr 3, 2025" style date of a config savedAt string, or null. */
export function savedAtLabel(savedAt: string | undefined): string | null {
  const ms = savedAt ? parseIsoLocal(savedAt) : null
  return ms === null ? null : formatDateHuman(ms)
}

/* ================================================================== */
/* Notices                                                             */
/* ================================================================== */

/** Notice kinds of which at most one is shown at a time (a new one replaces the old one in place). */
const SINGLETON_KINDS: ReadonlySet<NoticeKind> = new Set(['save-reminder', 'restored', 'new-counters', 'files-added', 'saved'])

/** Same visible content (kind, level, title, body, detail lines and action labels). */
function sameNoticeContent(a: Notice, b: Notice): boolean {
  const labels = (n: Notice) => (n.actions ?? []).map((x) => x.label).join('\u0000')
  return (
    a.kind === b.kind &&
    a.level === b.level &&
    a.title === b.title &&
    (a.body ?? '') === (b.body ?? '') &&
    (a.details ?? []).join('\u0000') === (b.details ?? []).join('\u0000') &&
    labels(a) === labels(b)
  )
}

/**
 * Add a notice. Singleton kinds replace the existing one of their kind in place; any other notice replaces an
 * identical one in place (e.g. dropping the same already-loaded file twice shows one "already loaded" message, not
 * two), otherwise it is appended.
 */
export function upsertNotice(notices: Notice[], notice: Notice): Notice[] {
  const i = SINGLETON_KINDS.has(notice.kind)
    ? notices.findIndex((n) => n.kind === notice.kind)
    : notices.findIndex((n) => sameNoticeContent(n, notice))
  if (i >= 0) {
    const out = notices.slice()
    out[i] = notice
    return out
  }
  return [...notices, notice]
}

export function removeNoticeKind(notices: Notice[], kind: NoticeKind): Notice[] {
  return notices.some((n) => n.kind === kind) ? notices.filter((n) => n.kind !== kind) : notices
}

/* ================================================================== */
/* Theme                                                               */
/* ================================================================== */

export function parseTheme(v: unknown): Theme {
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

/* ================================================================== */
/* Sample data                                                         */
/* ================================================================== */

/** Files produced by src/lib/sample.ts ("demo-download-2024-06.TXT") get a "Synthetic example data" badge. */
export function isSampleFileName(name: string): boolean {
  return /^demo-download-\d{4}-\d{2}\.txt$/i.test(name)
}

/* ================================================================== */
/* Data card / quality panel                                           */
/* ================================================================== */

export const LEVEL_LABEL: Record<IssueLevel, string> = { error: 'Problem', warning: 'Warning', info: 'Note' }
const LEVEL_RANK: Record<IssueLevel, number> = { info: 0, warning: 1, error: 2 }

export interface IssueCounts {
  error: number
  warning: number
  info: number
}

export function countIssues(issues: { level: IssueLevel }[]): IssueCounts {
  const c: IssueCounts = { error: 0, warning: 0, info: 0 }
  for (const i of issues) c[i.level]++
  return c
}

/** Highest level present, or null. */
export function topLevel(c: IssueCounts): IssueLevel | null {
  return c.error ? 'error' : c.warning ? 'warning' : c.info ? 'info' : null
}

/** "1 problem · 3 warnings · 5 notes", or "No problems found". */
export function issueCountsText(c: IssueCounts): string {
  const parts: string[] = []
  if (c.error) parts.push(plural(c.error, 'problem'))
  if (c.warning) parts.push(plural(c.warning, 'warning'))
  if (c.info) parts.push(plural(c.info, 'note'))
  return parts.length ? parts.join(' · ') : 'No problems found'
}

export const QUALITY_KIND_LABEL: Record<QualityKind, string> = {
  parse: 'Reading the counter file',
  'duplicate-file': 'Files loaded twice',
  'dedupe-conflict': 'Downloads that disagree',
  'device-overlap': 'Two counters recording at the same time',
  'device-overlap-gap': 'Overlapping counters with missing hours',
  'no-serial': 'No serial number',
  quarantined: 'Dates that look wrong (set aside)',
  gap: 'Gaps in the record',
  'empty-log': 'Empty counter logs',
  'rejected-file': 'Files not used',
  'removed-site': 'Removed from the results',
  other: 'Other notes',
}

/** Group label for issues tied to a file but to no site. */
export const FILES_GROUP_LABEL = 'Files (not tied to one site)'

/**
 * Issue kinds whose `to` is an EXCLUSIVE end (half-open [from, to): gaps end when data resumes). Every other kind's
 * `to` is the start of the last affected reading (inclusive), as the parser and the dedupe step report them.
 */
const HALF_OPEN_KINDS: ReadonlySet<QualityKind> = new Set(['gap', 'device-overlap-gap'])

/**
 * The time span an issue covers, as text: "Aug 5, 2023 – Aug 18, 2023" for whole days, otherwise with times
 * ("2023-08-05 14:00 – 2023-08-06 08:00"). Both ends are inclusive (the first and last affected day or hour), so it
 * reads the same as the issue message. Null when the issue has no time span.
 */
export function issueSpanText(issue: Pick<QualityIssue, 'kind' | 'from' | 'to'>): string | null {
  const from = issue.from
  if (from === undefined) return null
  const isDay = (ms: Ms) => ms === dayStart(ms)
  let to = issue.to
  let wholeDays = isDay(from) && (to === undefined || isDay(to))
  if (to !== undefined && HALF_OPEN_KINDS.has(issue.kind) && to > from) {
    if (wholeDays) to -= DAY_MS
    else {
      to -= HOUR_MS
      wholeDays = false
    }
  }
  const one = (ms: Ms) => (wholeDays ? formatDateHuman(ms) : formatDateTime(ms))
  if (to === undefined || to <= from) return one(from)
  return `${one(from)} – ${one(to)}`
}

export interface IssueKindGroup {
  kind: QualityKind
  label: string
  level: IssueLevel
  issues: QualityIssue[]
}

export interface IssueGroup {
  /** Stable key ("site:<name>", "files", "general"). */
  key: string
  label: string
  scope: 'site' | 'files' | 'general'
  counts: IssueCounts
  level: IssueLevel
  kinds: IssueKindGroup[]
}

/**
 * Group quality issues by site (alphabetical), then issues tied to a file but no site, then the rest; within a group
 * by kind (most severe kind first, then label).
 */
export function groupIssues(issues: QualityIssue[]): IssueGroup[] {
  const groups = new Map<string, { label: string; scope: IssueGroup['scope']; issues: QualityIssue[] }>()
  for (const issue of issues) {
    const scope: IssueGroup['scope'] = issue.site ? 'site' : issue.fileName || issue.fileId ? 'files' : 'general'
    const key = scope === 'site' ? `site:${issue.site}` : scope
    let g = groups.get(key)
    if (!g) {
      g = { label: scope === 'site' ? (issue.site as string) : scope === 'files' ? FILES_GROUP_LABEL : 'General', scope, issues: [] }
      groups.set(key, g)
    }
    g.issues.push(issue)
  }
  const scopeRank = { site: 0, files: 1, general: 2 }
  return [...groups.entries()]
    .sort(([, a], [, b]) => scopeRank[a.scope] - scopeRank[b.scope] || compareNames(a.label, b.label))
    .map(([key, g]) => {
      const byKind = new Map<QualityKind, QualityIssue[]>()
      for (const i of g.issues) byKind.set(i.kind, [...(byKind.get(i.kind) ?? []), i])
      const kinds: IssueKindGroup[] = [...byKind.entries()].map(([kind, list]) => ({
        kind,
        label: QUALITY_KIND_LABEL[kind] ?? QUALITY_KIND_LABEL.other,
        level: list.reduce<IssueLevel>((m, i) => (LEVEL_RANK[i.level] > LEVEL_RANK[m] ? i.level : m), 'info'),
        issues: list,
      }))
      kinds.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || a.label.localeCompare(b.label))
      const counts = countIssues(g.issues)
      return { key, label: g.label, scope: g.scope, counts, level: topLevel(counts) ?? 'info', kinds }
    })
}

/* ================================================================== */
/* Season summary (SPEC §7.5)                                          */
/* ================================================================== */

/**
 * "Season 2024–25 runs Nov 1, 2024 – May 31, 2025." for the latest season, and the users outside the season
 * ("1,234 users outside the season are not analysed."). Null parts when there is no season / nothing outside.
 */
export function seasonSummary(analysis: Pick<AnalysisResult, 'periodNoun' | 'seasons' | 'outsideSeason'>): {
  window: string | null
  outside: string
  outsideTotal: number
  outsideBySite: { site: string; value: number }[]
} {
  const latest = analysis.seasons.length ? analysis.seasons[analysis.seasons.length - 1] : null
  const noun = analysis.periodNoun
  const window = latest
    ? `${noun} ${latest.label} runs ${formatDateHuman(latest.start)} – ${formatDateHuman(latest.endExclusive - DAY_MS)}.`
    : null
  const outsideBySite = analysis.outsideSeason
    .filter((o) => o.value > 0 || o.bins > 0)
    .map((o) => ({ site: o.site, value: o.value }))
    .sort((a, b) => b.value - a.value || compareNames(a.site, b.site))
  const outsideTotal = outsideBySite.reduce((s, o) => s + o.value, 0)
  const lower = noun.toLowerCase()
  const outside =
    outsideBySite.length === 0
      ? `All your data falls inside the ${lower}.`
      : `${plural(outsideTotal, 'user')} outside the ${lower} ${Math.round(outsideTotal) === 1 ? 'is' : 'are'} not analysed.`
  return { window, outside, outsideTotal, outsideBySite }
}

/**
 * "Your data covers 3 seasons: 2022–23, 2023–24, 2024–25 (in progress, 45%)." The status of a season that isn't
 * complete is shown next to its label (SPEC §6.1), taken from the All-sites totals (or the only site's totals when
 * there is no All-sites scope). Null when there is only one season or none.
 */
export function seasonListText(analysis: Pick<AnalysisResult, 'periodNoun' | 'seasons' | 'scopes'>): string | null {
  const n = analysis.seasons.length
  if (n < 2) return null
  const scope = analysis.scopes.find((s) => s.isAll && s.seasonTotals.length > 0) ?? (analysis.scopes.length === 1 ? analysis.scopes[0] : undefined)
  const rows = new Map((scope?.seasonTotals ?? []).map((r) => [r.seasonKey, r]))
  const labels = analysis.seasons.map((s) => {
    const r = rows.get(s.key)
    if (!r || r.status === 'complete') return s.label
    return `${s.label} (${r.status === 'in-progress' ? 'in progress' : 'partial'}, ${formatPct(r.coverage)})`
  })
  return `Your data covers ${n} ${analysis.periodNoun === 'Year' ? 'years' : 'seasons'}: ${labels.join(', ')}.`
}

const PRESET_NAME: Record<SeasonPreset, string> = {
  calendar: 'Calendar year',
  winter: 'Winter',
  summer: 'Summer',
  custom: 'Custom season',
}

/** One-line summary for the collapsed Season card: "Winter (Nov 1 – May 31) · weeks from season start". */
export function seasonCardSummary(s: SeasonConfig): string {
  const week = s.weekStart === 'iso' ? 'ISO weeks' : 'weeks from season start'
  return `${PRESET_NAME[s.preset] ?? PRESET_NAME.custom} (${describeWindow(s)}) · ${week}`
}
