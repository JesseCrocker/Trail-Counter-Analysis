/**
 * Spreadsheet report (SPEC §8.2) and hourly CSV. Pure + synchronous; runs inside the engine worker.
 *
 * Workbook layout (sheet names follow the preset wording, SPEC §6.1: "Year" for the calendar preset, else "Season"):
 *   About                    project, generated-at, app version, season definition and wording, week numbering, sites,
 *                            exclusions, methodology (SPEC §5–6 in plain language), hourly-data note, disclaimer.
 *   Season totals            wide: one row per scope, per season Total | Coverage | Status (| Change, like-for-like),
 *                            then a site × season coverage block.
 *   Share by site            wide (A10): one row per site in the All-sites totals, for all seasons combined and each
 *                            season: Users | Share | Coverage, then Average per complete day | Share | Complete days.
 *   Monthly / Weekly         wide: one block per scope (bold scope title row, header row, rows in season order, one
 *                            column per season, Notes column with partial markers), blank row between blocks.
 *   Day of week / Hour of day  wide, like Monthly but with an "All seasons" column first; estimated markers.
 *   Data – …                 tidy long sheets with a Scope column, frozen bold header and auto-filter.
 *   Coverage, Missing days, Quality   long sheets (Missing days: SPEC §6.5, src/lib/missing.ts).
 *   Hourly data              optional (opts.includeHourly and at most HOURLY_MAX_ROWS rows).
 *
 * Values are written unrounded; display formats are '#,##0' (totals), '#,##0.0' (averages) and '0.0%' (coverage, Δ%).
 * Dates are real date cells built from naive wall-clock ms (UTC accessors only). Sheet names are ≤ 31 characters.
 *
 * Notes:
 * - Season columns in the wide sheets are the same for every block (all seasons in the data, chronological), so a
 *   column always means the same season. A block's season heading carries that scope's status, e.g.
 *   "2024–25 (in progress, 45%)"; complete seasons show the plain label.
 * - Site settings (incl. notes) are read from `config`, not from `data.sites[].settings`, because the engine does
 *   not recompute processed data when only a note changes (SPEC §9).
 */
import { exclusionRangeMs, removedSitesOf, siteOf, siteSettings } from '../config'
import { formatPct, formatTotal, pctDecimals } from '../format'
import { rangeWhere, siteSeasonDays, siteSeasons, sitesWithSeasons, type MissingKind } from '../missing'
import { siteShares, type SiteSharePeriod } from '../siteShare'
import { describeWindow, seasonWindow } from '../season'
import { formatDateHuman, formatDateTime, formatMonthDay, localDateOfStamp, MONTH_LONG, MONTH_SHORT, parseIsoLocal, parts, WEEKDAY_LONG, weekdayMon0 } from '../time'
import {
  DAY_MS,
  HOUR_MS,
  type AnalysisResult,
  type AvgMethod,
  type Exclusion,
  type IssueLevel,
  type Ms,
  type ProcessedData,
  type ProjectConfig,
  type QualityIssue,
  type QualityKind,
  type ScopeAnalysis,
  type SeasonChangeRow,
  type SeasonInfo,
  type SeasonStatus,
  type SeasonTotalRow,
  type WeeklyRow,
} from '../types'
import { APP_NAME, COMPAT_SENTENCE, DISCLAIMER } from '../version'
import { toCsv, type CsvValue } from './csv'
import { buildXlsx, type Cell, type CellFormat, type CellInput, type SheetSpec } from './xlsx'

export interface ReportOptions {
  includeHourly: boolean
  /** Local wall clock "YYYY-MM-DDTHH:mm:ss". */
  generatedAt: string
  appVersion: string
}

export const HOURLY_DEFAULT_LIMIT = 300_000
export const HOURLY_MAX_ROWS = 1_000_000

/** Marker shown wherever an All-sites average is the sum of per-site averages (SPEC §6.3). */
export const ESTIMATED_NOTE = 'estimated: sites cover different periods'

/** Number of rows the Hourly data sheet would have (all kept bins of all sites, all widths). */
export function hourlyRowCount(data: ProcessedData): number {
  let n = 0
  for (const s of data.sites) n += s.bins.length
  return n
}

/** Site, Start (YYYY-MM-DD HH:mm), Hours, Users (after halving/exclusions). */
export function buildHourlyCsv(data: ProcessedData): string {
  const rows: CsvValue[][] = [['Site', 'Start', 'Hours', 'Users']]
  for (const s of data.sites) {
    for (const b of s.bins) rows.push([s.site, formatDateTime(b.start), b.hours, b.value])
  }
  return toCsv(rows)
}

/* ================================================================== */
/* Cell helpers                                                        */
/* ================================================================== */

const int = (v: number | null | undefined): Cell => ({ v: v ?? null, f: 'integer' })
const dec = (v: number | null | undefined): Cell => ({ v: v ?? null, f: 'decimal1' })
const pct = (v: number | null | undefined): Cell => ({ v: v ?? null, f: 'percent1' })
const PCT_FORMATS: CellFormat[] = ['percent1', 'percent2', 'percent3']
/**
 * Coverage cell: '0.0%', or a finer format where rounding to one decimal would show a partial coverage as 90.0% or
 * 100.0%, or a tiny one as 0.0% (the formatPct rule; the value itself stays unrounded).
 */
const covPct = (v: number | null | undefined): Cell => ({ v: v ?? null, f: PCT_FORMATS[pctDecimals(v, 1, 2) - 1] })
const date = (ms: Ms | null | undefined): Cell => ({ v: ms ?? null, f: 'date' })
const datetime = (ms: Ms | null | undefined): Cell => ({ v: ms ?? null, f: 'datetime' })
const b = (v: string | null): Cell => ({ v, bold: true })
const yesNo = (x: boolean): string => (x ? 'Yes' : 'No')

function p2(n: number): string {
  return String(n).padStart(2, '0')
}

function plural(n: number, one: string, many: string): string {
  return `${formatTotal(n)} ${n === 1 ? one : many}`
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Word-wrap a paragraph into lines of at most `width` characters (long words are kept whole). */
function wrap(text: string, width = 110): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) out.push(line)
  return out
}

function statusText(s: SeasonStatus): string {
  return s === 'in-progress' ? 'in progress' : s
}

/** "2024–25" or "2024–25 (in progress, 45%)" (SPEC §6.1: the status is shown wherever the label appears). */
function seasonHeading(label: string, row: SeasonTotalRow | undefined): string {
  if (!row || row.status === 'complete') return label
  return `${label} (${statusText(row.status)}, ${formatPct(row.coverage)})`
}

function avgBasis(method: AvgMethod, isAll: boolean): string {
  if (method === 'sum-of-site-averages') return ESTIMATED_NOTE
  if (method === 'common-days' || isAll) return 'days complete at every active site'
  return 'complete days'
}

function durationText(hours: number): string {
  const d = Math.floor(hours / 24)
  const h = hours % 24
  const out: string[] = []
  if (d > 0) out.push(plural(d, 'day', 'days'))
  if (h > 0) out.push(plural(h, 'hour', 'hours'))
  return out.join(' ') || '0 hours'
}

/** Inclusive "Nov 1, 2022 – May 31, 2023". */
function spanText(first: Ms, lastDay: Ms): string {
  return first === lastDay ? formatDateHuman(first) : `${formatDateHuman(first)} – ${formatDateHuman(lastDay)}`
}

/* ================================================================== */
/* Context                                                             */
/* ================================================================== */

interface Ctx {
  analysis: AnalysisResult
  data: ProcessedData
  config: ProjectConfig
  /** "Season" or "Year". */
  noun: string
  /** "season" or "year". */
  nounLower: string
  seasons: SeasonInfo[]
  seasonKeys: Set<number>
  labelOf: (key: number) => string
}

function makeCtx(analysis: AnalysisResult, data: ProcessedData, config: ProjectConfig): Ctx {
  const noun = analysis.periodNoun
  const labels = new Map(analysis.seasons.map((s) => [s.key, s.label]))
  return {
    analysis,
    data,
    config,
    noun,
    nounLower: noun.toLowerCase(),
    seasons: analysis.seasons,
    seasonKeys: new Set(analysis.seasons.map((s) => s.key)),
    labelOf: (key) => labels.get(key) ?? String(key),
  }
}

function totalsRow(scope: ScopeAnalysis, key: number): SeasonTotalRow | undefined {
  return scope.seasonTotals.find((r) => r.seasonKey === key)
}

/** Message used instead of an empty block. */
function emptyScopeMessage(c: Ctx, scope: ScopeAnalysis): string {
  if (scope.isAll && scope.sites.length === 0) return 'No sites are included in the All-sites totals.'
  return scope.isAll
    ? `None of the included sites has data inside the ${c.nounLower}.`
    : `All data for this site is excluded or outside the ${c.nounLower}.`
}

/** Partial-period note for a wide-sheet Notes cell. */
function partialNote(label: string, r: { partial: boolean; completeDays: number; daysInWindow: number; sitesActive?: number; sitesComplete?: number }, isAll: boolean): string | null {
  if (!r.partial) return null
  if (isAll && r.sitesActive !== undefined) return `${label}: partial (${r.sitesComplete ?? 0} of ${r.sitesActive} sites with full data)`
  return `${label}: partial (${r.completeDays} of ${r.daysInWindow} days complete)`
}

/* ================================================================== */
/* About                                                               */
/* ================================================================== */

const PRESET_NAMES: Record<string, string> = {
  calendar: 'Calendar year',
  winter: 'Winter',
  summer: 'Summer',
  custom: 'Custom',
}

function exclusionTarget(config: ProjectConfig, ex: Exclusion): string {
  const t = ex.appliesTo
  if (!t) return ''
  if (t.kind === 'all') return 'Every site'
  if (t.kind === 'site') return `Site: ${t.name}`
  return `Counter: ${t.name} (in ${siteOf(config, t.name)})`
}

function hourlyNote(rows: number, included: boolean): string {
  if (included) return `Included in the sheet "Hourly data" (${plural(rows, 'row', 'rows')}).`
  if (rows === 0) return 'There are no records to list.'
  if (rows > HOURLY_MAX_ROWS) {
    return `Not included: ${plural(rows, 'row', 'rows')} is more than one sheet can hold (limit ${formatTotal(HOURLY_MAX_ROWS)}). Use "Hourly data (.csv)" in the app to download it.`
  }
  return `Not included in this workbook (${plural(rows, 'row', 'rows')}). Use "Hourly data (.csv)" in the app to download it.`
}

function methodology(c: Ctx): string[] {
  const s = c.config.season
  const n = c.nounLower
  const window = describeWindow(s)
  const weeks =
    s.weekStart === 'iso'
      ? `Weeks are ISO weeks (Monday to Sunday), numbered W1 to W53, and are compared across ${n}s by number.`
      : `Weeks are counted from the start of the ${n}: week 1 is its first 7 days, week 2 the next 7, and so on. The last week may be shorter.`
  return [
    'What is counted. Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing laps, is counted each time. "All sites" is the sum across counters, not unique visitors.',
    "Counter clock. Every time is the counter's own clock, exactly as recorded. That clock is set when the counter is configured and does not change for daylight saving time, so for part of the year the hours can be one hour off local time. When a counter's clock looked reset or far from the download time, the Quality sheet says so.",
    'Files and re-downloads. Each counter (identified by its serial number) is counted once per hour, even when the same hours appear in several downloaded files. If two downloads disagree, the most recent download is used and the conflict is listed under Quality. An hour keeps the counter name in use when it was recorded. Records dated before 2005, or after the time of the download, are set aside and not analysed.',
    'Sites. A site is one or more names in counter files combined together (see the Sites table above). When two different counters at one site recorded the same hour, either one counter is used ("Use one counter": the one with the most data) or the counts are added ("Add counters together": an hour then counts only if every counter running at the time recorded it). "Divide counts by 2" halves every count of the site.',
    'Missing data. Hours with no record, and excluded ranges, are treated as missing, not zero. Nothing is estimated or filled in, so totals cover only the hours that were recorded. Weeks and months with no data at all have no row.',
    'Coverage. A covered hour is an hour inside a record (a daily record covers all 24 hours of its date). A complete day has all 24 hours covered, or a daily record. Days with data have at least one covered hour. Coverage = covered hours ÷ (24 × days in the ' + n + ').',
    `Missing days. For each site and ${n}, the Missing days sheet lists the days without all 24 hours recorded: days with no data (noting when they are before the site's first record or after its last, as in the Coverage sheet), days excluded by you, and partial days with the hours recorded. Days after the latest record in your data (kept or excluded, at any site) are listed once as "After your latest data": they are not missing yet, but the coverage still counts them as not covered.`,
    `${c.noun}s. The ${n} runs ${window} (${PRESET_NAMES[s.preset] ?? s.preset}). Each record belongs to the ${n} that contains the date it starts on; records outside every ${n} are not analysed. A ${n} is "in progress" when it ends after the latest date in your data, "partial" when its coverage is below 90%, and complete otherwise.`,
    'Daily and multi-hour records. A record covering a whole day (or several hours) counts toward the date it starts on. Such records are included in daily, weekly, monthly and ' + n + ' totals, but left out of the hour-of-day and hour × weekday figures.',
    'Averages. Hour of day: average users in each hour (by hour starting), over complete days with hourly data, so the 24 hourly averages add up to the average day. Day of week: the mean daily total over complete days on that weekday, with the median and the number of days (n); results from fewer than 4 days are uncertain. Average per complete day (weeks, months, ' + n + 's): the mean daily total over the complete days in that period.',
    `Weeks and months. ${weeks} A week or month is partial when not all of its days inside the ${n} are complete days (for example, 30 of 31 days complete).`,
    `Change between ${n}s. Each ${n} is compared with the one before it. Like-for-like (the main figure) compares only the hours covered in both ${n}s on the same calendar dates (days, when either has daily records; Feb 29 is left out). It is shown only when the overlap adds up to at least 28 full days. The raw change compares the ${n} totals; it is only fair when both have at least 90% coverage, within 5 points of each other, and is otherwise marked "not comparable: partial ${n}".`,
    `All sites. Adds up the sites set to "Include in All-sites totals". A period is partial when any of those sites is missing data in it ("2 of 3 sites with full data"). Averages use days that are complete at every active site. When there are fewer than 3 such days in a period and some sites have full data on other days, the average is instead the sum of each site's own average over its complete days, and is marked "${ESTIMATED_NOTE}". All-sites coverage = covered site-hours ÷ (active sites × hours in the ${n}).`,
    'Numbers. Values in this workbook are not rounded; only the display format rounds them (#,##0 for totals, #,##0.0 for averages, 0.0% for coverage and change). Dates and times are spreadsheet dates in the counter clock.',
  ]
}

function aboutSheet(c: Ctx, opts: ReportOptions, hourlyRows: number, hourlyIncluded: boolean): SheetSpec {
  const { config, data, analysis } = c
  const rows: CellInput[][] = []
  const section = (title: string) => {
    rows.push([])
    rows.push([b(title)])
  }
  const kv = (k: string, v: CellInput) => rows.push([k, v])

  rows.push([b(`${APP_NAME} report`)])
  rows.push([])
  kv('Project', config.projectName || '(no name)')
  const gen = parseIsoLocal(opts.generatedAt)
  kv('Generated', gen === null ? opts.generatedAt : datetime(gen))
  kv('App version', opts.appVersion)

  let first: Ms | null = null
  let last: Ms | null = null
  for (const s of data.sites) {
    for (const list of [s.bins, s.excluded]) {
      if (list.length === 0) continue
      const lo = list[0].start
      const hi = list[list.length - 1].start + list[list.length - 1].hours * HOUR_MS
      if (first === null || lo < first) first = lo
      if (last === null || hi > last) last = hi
    }
  }
  kv('Data in the files', first === null || last === null ? 'No data' : spanText(Math.floor(first / DAY_MS) * DAY_MS, Math.floor((last - 1) / DAY_MS) * DAY_MS))

  /* Season */
  section(c.noun)
  const s = config.season
  const spans = s.startMonth * 100 + s.startDay > s.endMonth * 100 + s.endDay
  kv(`${c.noun} definition`, `${PRESET_NAMES[s.preset] ?? s.preset}: ${describeWindow(s)}`)
  kv(
    'Labels',
    spans
      ? `Each season is labelled by the years it spans (for example 2024–25) and starts on ${formatMonthDay(s.startMonth, s.startDay)}.`
      : s.preset === 'calendar'
        ? 'Each year is a calendar year, labelled by its year (for example 2025).'
        : 'Each season lies within one calendar year and is labelled by that year (for example 2025).',
  )
  kv(
    'Wording',
    c.noun === 'Year'
      ? 'This report says "year" (for example "Total user days per year"), because the Calendar year setting is used.'
      : 'This report says "season" (for example "Total user days per season").',
  )
  kv('Week numbering', s.weekStart === 'iso' ? 'ISO weeks (Mon–Sun)' : `Weeks from ${c.nounLower} start`)
  const all = analysis.scopes.find((x) => x.isAll)
  if (c.seasons.length > 0) {
    kv(
      `${c.noun}s in the data`,
      c.seasons.map((si) => seasonHeading(si.label, all ? totalsRow(all, si.key) : undefined)).join(', '),
    )
  } else {
    kv(`${c.noun}s in the data`, `None (no data inside the ${c.nounLower})`)
  }
  const outside = analysis.outsideSeason.filter((o) => o.bins > 0)
  if (outside.length > 0) {
    const total = outside.reduce((a, o) => a + o.value, 0)
    kv(
      `Outside the ${c.nounLower}`,
      `${formatTotal(total)} users are outside the ${c.nounLower} and not analysed (${outside.map((o) => `${o.site}: ${formatTotal(o.value)}`).join('; ')}).`,
    )
  }

  /* Sites */
  section('Sites')
  if (data.sites.length === 0) {
    rows.push(['No sites with data.'])
  } else {
    rows.push([
      b('Site'),
      b('Names in counter files'),
      b('Serial numbers'),
      b('Divide counts by 2'),
      b('Include in All-sites totals'),
      b('When counters overlap'),
      b('Users removed by exclusions'),
      b('Notes'),
    ])
    for (const site of data.sites) {
      const set = siteSettings(config, site.site)
      const serials = [...new Set(data.rawNames.filter((r) => r.site === site.site).flatMap((r) => r.serials))].sort()
      let removed = 0
      for (const x of site.excluded) removed += x.value
      rows.push([
        site.site,
        site.rawNames.join(', '),
        serials.join(', ') || '(none)',
        yesNo(set.halve),
        yesNo(set.includeInAll),
        site.deviceOverlapHours > 0
          ? `${set.deviceOverlap === 'sum' ? 'Add counters together' : 'Use one counter'} (${plural(site.deviceOverlapHours, 'hour', 'hours')} overlap)`
          : 'No overlapping counters',
        int(removed),
        set.notes ?? null,
      ])
    }
  }
  const removedSites = removedSitesOf(data.rawNames, config)
  if (removedSites.length > 0) {
    const names = removedSites.map((r) =>
      r.rawNames.length === 1 && r.rawNames[0] === r.site ? r.site : `${r.site} (${r.rawNames.join(', ')})`,
    )
    rows.push([])
    rows.push([`Removed in Sites and left out of this whole report: ${names.join('; ')}.`])
  }

  /* Exclusions */
  section('Excluded ranges')
  const exclusions = config.exclusions ?? []
  if (exclusions.length === 0) {
    rows.push(['No excluded ranges.'])
  } else {
    rows.push([b('Applies to'), b('From'), b('Until (not included)'), b('Length'), b('Reason'), b('Added from')])
    for (const ex of exclusions) {
      const r = exclusionRangeMs(ex)
      rows.push([
        exclusionTarget(config, ex),
        r ? datetime(r.start) : String(ex.start ?? ''),
        r ? datetime(r.end) : String(ex.end ?? ''),
        r ? durationText(Math.round((r.end - r.start) / HOUR_MS)) : 'invalid dates (ignored)',
        ex.reason ?? null,
        ex.source === 'suggestion' ? 'Suggestion' : 'Manual',
      ])
    }
    rows.push(['Excluded hours are treated as missing, not zero. "Until" is the first hour that is not excluded.'])
  }

  /* Hourly data */
  section('Hourly data')
  rows.push([hourlyNote(hourlyRows, hourlyIncluded)])

  /* Methodology */
  section('How the figures are calculated')
  for (const para of methodology(c)) {
    for (const line of wrap(para)) rows.push([line])
    rows.push([])
  }
  rows.pop()

  /* Disclaimer */
  section('About this tool')
  for (const line of wrap(COMPAT_SENTENCE)) rows.push([line])
  for (const line of wrap(DISCLAIMER)) rows.push([line])

  return { name: 'About', rows, header: false, widths: [26, 34, 18, 18, 24, 34, 16, 30] }
}

/* ================================================================== */
/* Wide sheets                                                         */
/* ================================================================== */

function widthFor(texts: string[], min: number, max: number): number {
  let w = min
  for (const t of texts) w = Math.max(w, t.length + 2)
  return Math.min(w, max)
}

function lflCell(ch: SeasonChangeRow | undefined): CellInput {
  if (!ch) return null
  if (!(ch.lflFullDayEquivalents > 0)) return 'No overlapping period to compare'
  if (!ch.lflSufficient) return `Not enough overlap (${Math.floor(ch.lflFullDayEquivalents)} days)`
  if (ch.lflChangePct === null) return 'n/a (nothing to compare with)'
  return pct(ch.lflChangePct)
}

function seasonTotalsSheet(c: Ctx): SheetSpec {
  const rows: CellInput[][] = []
  rows.push([b(`Total user days per ${c.nounLower}`)])
  rows.push(['Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing laps, is counted each time.'])
  rows.push([])
  const h1: CellInput[] = [b('Scope')]
  const h2: CellInput[] = [b(null)]
  const widths = [widthFor(c.analysis.scopes.map((x) => x.label), 14, 40)]
  for (const si of c.seasons) {
    const hasPrev = c.seasonKeys.has(si.key - 1)
    h1.push(b(si.label), b(null), b(null))
    h2.push(b('Total'), b('Coverage'), b('Status'))
    widths.push(12, 11, 13)
    if (hasPrev) {
      h1.push(b(null))
      h2.push(b(`Change vs ${c.labelOf(si.key - 1)} (like-for-like)`))
      widths.push(24)
    }
  }
  rows.push(h1, h2)
  if (c.analysis.scopes.length === 0) rows.push(['No data.'])
  for (const scope of c.analysis.scopes) {
    const row: CellInput[] = [scope.label]
    for (const si of c.seasons) {
      const t = totalsRow(scope, si.key)
      row.push(t ? int(t.total) : null, t ? covPct(t.coverage) : null, t ? statusText(t.status) : null)
      if (c.seasonKeys.has(si.key - 1)) row.push(lflCell(scope.seasonChange.find((x) => x.seasonKey === si.key)))
    }
    rows.push(row)
  }
  rows.push([])
  rows.push([`Coverage = covered hours ÷ (24 × days in the ${c.nounLower}); for All sites, covered site-hours ÷ (active sites × hours).`])
  rows.push([`Status: "in progress" = the ${c.nounLower} ends after the latest date in your data; "partial" = coverage below 90%.`])
  rows.push([`Change (like-for-like) compares only the hours covered in both ${c.nounLower}s; it needs at least 28 full days of overlap.`])

  /* Site × season coverage */
  const sites = c.analysis.scopes.filter((x) => !x.isAll)
  if (sites.length > 0 && c.seasons.length > 0) {
    rows.push([])
    rows.push([b(`Coverage by site and ${c.nounLower}`)])
    rows.push([b('Site'), ...c.seasons.map((si) => b(si.label)), b('In All sites')])
    for (const scope of sites) {
      const cov = new Map(scope.coverage.filter((x) => x.site === scope.scope).map((x) => [x.seasonKey, x.coverage]))
      rows.push([
        scope.label,
        ...c.seasons.map((si) => (cov.has(si.key) ? covPct(cov.get(si.key)) : null)),
        yesNo(siteSettings(c.config, scope.scope).includeInAll),
      ])
    }
  }
  return { name: `${c.noun} totals`, rows, header: false, widths }
}

/** A10 (SPEC §6.3): how the All-sites figures split between the sites in them, combined and per season. */
function siteShareSheet(c: Ctx): SheetSpec {
  const name = 'Share by site'
  const rows: CellInput[][] = []
  rows.push([b('Share of users by site')])
  rows.push([`Each site's share of the All-sites figures, for all ${c.nounLower}s combined and for each ${c.nounLower}. Only the sites included in the All-sites totals are listed.`])
  rows.push(['Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing laps, is counted each time.'])
  rows.push([])
  const all = c.analysis.scopes.find((x) => x.isAll)
  if (!all || all.sites.length === 0) {
    rows.push(['No sites are included in the All-sites totals.'])
    return { name, rows, header: false, widths: [60] }
  }
  const shares = siteShares(c.analysis, all)
  const titleOf = (p: SiteSharePeriod) =>
    p.seasonKey === null ? `All ${c.nounLower}s combined` : seasonHeading(p.label ?? c.labelOf(p.seasonKey), totalsRow(all, p.seasonKey))
  const widths = [widthFor(shares.sites, 14, 40)]
  for (let i = 0; i < shares.periods.length; i++) widths.push(16, 10, 13)

  const block = (title: string, heads: [string, string, string], cells: (p: SiteSharePeriod, i: number) => CellInput[], whole: [string, (p: SiteSharePeriod) => CellInput[]]) => {
    rows.push([b(title)])
    const h1: CellInput[] = [b('Site')]
    const h2: CellInput[] = [b(null)]
    for (const p of shares.periods) {
      h1.push(b(titleOf(p)), b(null), b(null))
      h2.push(...heads.map(b))
    }
    rows.push(h1, h2)
    shares.sites.forEach((site, i) => rows.push([site, ...shares.periods.flatMap((p) => cells(p, i))]))
    rows.push([whole[0], ...shares.periods.flatMap(whole[1])])
    rows.push([])
  }
  block(
    'Total users',
    ['Users', 'Share', 'Coverage'],
    (p, i) => {
      const x = p.cells[i]
      return x ? [int(x.total), covPct(x.totalShare), covPct(x.coverage)] : [null, null, null]
    },
    ['All sites', (p) => [int(p.total), p.total > 0 ? covPct(1) : null, covPct(p.coverage)]],
  )
  block(
    'Average users per complete day',
    ['Average per complete day', 'Share', 'Complete days'],
    (p, i) => {
      const x = p.cells[i]
      return x && x.avg !== null ? [dec(x.avg), covPct(x.avgShare), int(x.completeDays)] : [null, null, x ? int(x.completeDays) : null]
    },
    ['Site averages added together', (p) => [dec(p.avgSum), p.avgSum !== null && p.avgSum > 0 ? covPct(1) : null, null]],
  )
  rows.push([`Share of total users = the site's users ÷ the All-sites total. Coverage = the site's recorded hours ÷ all hours in the ${c.nounLower}; for all ${c.nounLower}s combined, ÷ all hours of every ${c.nounLower}, so a site that started later has lower coverage. The All sites row counts each site only in the ${c.nounLower}s it recorded, as in the ${c.noun} totals sheet.`])
  rows.push(['When coverage differs between sites, their totals are not like-for-like: a site with fewer hours recorded has a smaller share. The average per complete day compares the sites on days with full data.'])
  rows.push([`Share of the average = the site's average users per complete day ÷ the site averages added together. All ${c.nounLower}s combined: the average over all of the site's complete days. Blank where a site has no complete day.`])
  const included = new Set(all.sites)
  const outside = c.analysis.scopes.filter((x) => !x.isAll && x.seasonKeys.length > 0 && !included.has(x.scope)).map((x) => x.label)
  if (outside.length > 0) rows.push([`Not in the All-sites totals, so not listed: ${listNames(outside)}.`])
  return { name, rows, header: false, widths }
}

interface Block {
  /** Header of the label column ("Month", "Weekday", …). */
  labelHeader: string
  /** Value-column headings (after the label column). */
  headings: string[]
  /** Rows: label, cells, notes. */
  rows: { label: string; cells: CellInput[]; notes?: string }[]
  /** Extra rows after the main rows (already complete rows). */
  extra?: CellInput[][]
  /** Message instead of rows. */
  empty?: string
}

/** One sheet of scope blocks (SPEC §8.2): bold scope title row, header row, rows, blank row. */
function blockSheet(name: string, title: string, description: string[], blocks: { scope: ScopeAnalysis; block: Block }[], withNotes: boolean): SheetSpec {
  const rows: CellInput[][] = [[b(title)]]
  for (const d of description) rows.push([d])
  rows.push([])
  const labelTexts: string[] = []
  const colTexts: string[][] = []
  for (const { scope, block } of blocks) {
    rows.push([b(scope.label)])
    const header: CellInput[] = [b(block.labelHeader), ...block.headings.map((h) => b(h))]
    if (withNotes) header.push(b('Notes'))
    rows.push(header)
    labelTexts.push(block.labelHeader)
    block.headings.forEach((h, i) => (colTexts[i] ??= []).push(h))
    if (block.empty) {
      rows.push([block.empty])
    } else {
      for (const r of block.rows) {
        const row: CellInput[] = [r.label, ...r.cells]
        if (withNotes && r.notes) {
          while (row.length < block.headings.length + 1) row.push(null)
          row.push(r.notes)
        }
        rows.push(row)
        labelTexts.push(r.label)
      }
      for (const e of block.extra ?? []) rows.push(e)
    }
    rows.push([])
  }
  if (blocks.length === 0) rows.push(['No data.'])
  const widths = [widthFor(labelTexts, 12, 34), ...colTexts.map((t) => widthFor(t, 11, 30))]
  if (withNotes) widths.push(60)
  return { name, rows, header: false, widths }
}

function seasonHeadings(c: Ctx, scope: ScopeAnalysis): string[] {
  return c.seasons.map((si) => seasonHeading(si.label, totalsRow(scope, si.key)))
}

/**
 * "July", or for a month that opens and closes the season (a window such as Jul 15 – Jul 14 lists it twice)
 * "July (from Jul 15)" / "July (to Jul 14)".
 */
function monthRowLabel(c: Ctx, order: number): string {
  const months = c.analysis.monthOrder
  const month = months[order]
  const name = MONTH_LONG[month - 1]
  if (months.indexOf(month) === months.lastIndexOf(month)) return name
  const s = c.config.season
  return order === 0 ? `${name} (from ${formatMonthDay(s.startMonth, s.startDay)})` : `${name} (to ${formatMonthDay(s.endMonth, s.endDay)})`
}

function monthlySheet(c: Ctx): SheetSpec {
  const blocks = c.analysis.scopes.map((scope) => {
    const block: Block = { labelHeader: 'Month', headings: seasonHeadings(c, scope), rows: [] }
    if (scope.monthly.length === 0) {
      block.empty = emptyScopeMessage(c, scope)
      return { scope, block }
    }
    // Keyed by order (the index in monthOrder): a month can appear twice in a season (e.g. Jul 15 – Jul 14).
    const byKey = new Map(scope.monthly.map((r) => [`${r.seasonKey}:${r.order}`, r]))
    c.analysis.monthOrder.forEach((_month, order) => {
      const notes: string[] = []
      const cells = c.seasons.map((si) => {
        const r = byKey.get(`${si.key}:${order}`)
        if (!r) return null
        const note = partialNote(si.label, r, scope.isAll)
        if (note) notes.push(note)
        return int(r.value)
      })
      block.rows.push({ label: monthRowLabel(c, order), cells, notes: notes.join('; ') })
    })
    return { scope, block }
  })
  return blockSheet(
    'Monthly',
    'Users per month',
    [
      'Total users in each month, one column per ' + c.nounLower + '. Blank = no data (missing, not zero).',
      'Average per complete day and day counts are in "Data – Monthly".',
    ],
    blocks,
    true,
  )
}

/**
 * Row key and label for a weekly row (SPEC A4): season weeks by order (labelled by the start date in the first
 * season), ISO weeks by number. An ISO key also carries the week-year offset from the season key, so the same number
 * from two different ISO years inside one season (e.g. W52 on Jan 1 and W52 in late December of a calendar year)
 * gets two rows; such duplicates are labelled "(previous year)" / "(next year)" relative to the more common one.
 */
function weekRows(c: Ctx, weekly: WeeklyRow[]): { keys: { key: number; label: string }[]; keyOf: (r: WeeklyRow) => number } {
  if (c.config.season.weekStart !== 'iso') {
    const first = c.seasons[0]?.key ?? weekly[0]?.seasonKey ?? 0
    const base = seasonWindow(first, c.config.season).start
    const orders = [...new Set(weekly.map((r) => r.order))].sort((x, y) => x - y)
    return {
      keys: orders.map((o) => {
        const p = parts(base + o * 7 * DAY_MS)
        return { key: o, label: `Wk of ${MONTH_SHORT[p.month - 1]} ${p.day}` }
      }),
      keyOf: (r) => r.order,
    }
  }
  const keyOf = (r: WeeklyRow) => (r.weekYear - r.seasonKey) * 100 + r.week
  // Days of the season window covered by each slot (summed over seasons). The slot with the most days keeps the plain
  // "W52" label, ties go to the week-year closest to the season — the same rule as the chart table/CSV (weekSlots).
  const counts = new Map<number, number>()
  for (const r of weekly) counts.set(keyOf(r), (counts.get(keyOf(r)) ?? 0) + r.daysInWindow)
  const sorted = [...counts.keys()].sort((x, y) => x - y)
  const byWeek = new Map<number, number[]>()
  for (const k of sorted) {
    const w = ((k % 100) + 100) % 100
    const list = byWeek.get(w) ?? []
    list.push(k)
    byWeek.set(w, list)
  }
  const keys = sorted.map((k) => {
    const w = ((k % 100) + 100) % 100
    const same = byWeek.get(w) ?? [k]
    if (same.length < 2) return { key: k, label: `W${w}` }
    const yearOffset = (x: number) => Math.abs((x - w) / 100)
    const main = same.reduce((best, x) => {
      const nx = counts.get(x) ?? 0
      const nb = counts.get(best) ?? 0
      return nx > nb || (nx === nb && yearOffset(x) < yearOffset(best)) ? x : best
    }, same[0])
    if (k === main) return { key: k, label: `W${w}` }
    return { key: k, label: `W${w} (${k < main ? 'previous' : 'next'} year)` }
  })
  return { keys, keyOf }
}

function weeklySheet(c: Ctx): SheetSpec {
  const iso = c.config.season.weekStart === 'iso'
  const blocks = c.analysis.scopes.map((scope) => {
    const block: Block = { labelHeader: 'Week', headings: seasonHeadings(c, scope), rows: [] }
    if (scope.weekly.length === 0) {
      block.empty = emptyScopeMessage(c, scope)
      return { scope, block }
    }
    const { keys, keyOf } = weekRows(c, scope.weekly)
    const byKey = new Map(scope.weekly.map((r) => [`${r.seasonKey}:${keyOf(r)}`, r]))
    for (const { key, label } of keys) {
      const notes: string[] = []
      const cells = c.seasons.map((si) => {
        const r = byKey.get(`${si.key}:${key}`)
        if (!r) return null
        const note = partialNote(si.label, r, scope.isAll)
        if (note) notes.push(note)
        return int(r.value)
      })
      block.rows.push({ label, cells, notes: notes.join('; ') })
    }
    return { scope, block }
  })
  const first = c.seasons[0]
  return blockSheet(
    'Weekly',
    'Users per week',
    [
      iso
        ? 'Total users in each ISO week (Monday to Sunday), aligned across ' + c.nounLower + 's by week number. Blank = no data.'
        : `Total users in each week counted from the ${c.nounLower} start; weeks are labelled by their start date in ${first ? first.label : 'the first ' + c.nounLower}. Blank = no data.`,
      'Start and end dates, averages and day counts are in "Data – Weekly".',
    ],
    blocks,
    true,
  )
}

function dayOfWeekSheet(c: Ctx): SheetSpec {
  const blocks = c.analysis.scopes.map((scope) => {
    const sels = ['all', ...c.seasons.map((si) => String(si.key))]
    const headings = [selLabel(c, 'all'), ...seasonHeadings(c, scope)]
    const block: Block = { labelHeader: 'Weekday', headings, rows: [] }
    if (scope.seasonKeys.length === 0) {
      block.empty = emptyScopeMessage(c, scope)
      return { scope, block }
    }
    for (let wd = 0; wd < 7; wd++) {
      const estimated: string[] = []
      const few: string[] = []
      const cells = sels.map((sel, i) => {
        const r = scope.dayOfWeek[sel]?.rows.find((x) => x.weekday === wd)
        if (!r) return null
        const name = i === 0 ? headings[0] : c.labelOf(Number(sel))
        if (r.estimated && r.avg !== null) estimated.push(name)
        else if (r.avg !== null && r.n > 0 && r.n < 4) few.push(`${name} (n = ${r.n})`)
        return dec(r.avg)
      })
      const notes: string[] = []
      if (estimated.length > 0) notes.push(`${ESTIMATED_NOTE}: ${estimated.join(', ')}`)
      if (few.length > 0) notes.push(`fewer than 4 complete days: ${few.join(', ')}`)
      block.rows.push({ label: WEEKDAY_LONG[wd], cells, notes: notes.join('; ') })
    }
    return { scope, block }
  })
  return blockSheet(
    'Day of week',
    'Average users per day of week',
    [
      'Mean daily total over complete days with that weekday. Blank = no complete days.',
      'Medians, number of days (n) and totals are in "Data – Day of week".',
    ],
    blocks,
    true,
  )
}

function hourOfDaySheet(c: Ctx): SheetSpec {
  const blocks = c.analysis.scopes.map((scope) => {
    const sels = ['all', ...c.seasons.map((si) => String(si.key))]
    const headings = [selLabel(c, 'all'), ...seasonHeadings(c, scope)]
    const block: Block = { labelHeader: 'Hour starting', headings, rows: [] }
    if (scope.seasonKeys.length === 0) {
      block.empty = emptyScopeMessage(c, scope)
      return { scope, block }
    }
    if (!scope.hasHourly) {
      block.empty = scope.isAll
        ? 'Hour-of-day needs hourly data; none of the included sites has hourly data.'
        : 'Hour-of-day needs hourly data; this site records daily (or multi-hour) totals.'
      return { scope, block }
    }
    for (let h = 0; h < 24; h++) {
      const cells = sels.map((sel) => {
        const r = scope.hourOfDay[sel]?.rows.find((x) => x.hour === h)
        return r ? dec(r.avg) : null
      })
      block.rows.push({ label: `${p2(h)}:00`, cells })
    }
    const extra: CellInput[][] = []
    extra.push([
      'Complete days (n)',
      ...sels.map((sel) => {
        const t = scope.hourOfDay[sel]
        if (!t || t.rows.length === 0) return null
        return int(Math.max(...t.rows.map((r) => r.n)))
      }),
    ])
    const est = sels.map((sel) => {
      const t = scope.hourOfDay[sel]
      return !!t && (t.method === 'sum-of-site-averages' || t.rows.some((r) => r.estimated && r.avg !== null))
    })
    if (est.some(Boolean)) extra.push([`Estimated (${ESTIMATED_NOTE.replace('estimated: ', '')})`, ...est.map((e) => (e ? 'estimated' : null))])
    if (scope.isAll && scope.sitesWithoutHourly.length > 0) {
      extra.push([`Not included (no hourly data): ${listNames(scope.sitesWithoutHourly)}`])
    }
    block.extra = extra
    return { scope, block }
  })
  return blockSheet(
    'Hour of day',
    'Average users per hour of day',
    [
      'Average users in each hour (by hour starting) over complete days with hourly data; the 24 values add up to the average day.',
      'Totals over all hourly records are in "Data – Hour of day".',
    ],
    blocks,
    false,
  )
}

/* ================================================================== */
/* Tidy long sheets                                                    */
/* ================================================================== */

function seasonTotalsData(c: Ctx): SheetSpec {
  const n = c.nounLower
  const rows: CellInput[][] = [
    [
      'Scope',
      c.noun,
      `${c.noun} start`,
      `${c.noun} end`,
      'Status',
      'Total users',
      'Hours covered',
      'Days with data',
      'Complete days',
      `Days in ${n}`,
      'Coverage',
      'Average per complete day',
      'Average based on',
      'Partial',
      'Sites active',
      'Sites with full data',
    ],
  ]
  const info = new Map(c.seasons.map((s) => [s.key, s]))
  for (const scope of c.analysis.scopes) {
    for (const r of scope.seasonTotals) {
      const si = info.get(r.seasonKey)
      rows.push([
        scope.label,
        r.label,
        date(si?.start),
        date(si ? si.endExclusive - DAY_MS : null),
        statusText(r.status),
        int(r.total),
        int(r.hoursCovered),
        int(r.daysWithData),
        int(r.completeDays),
        int(r.daysInWindow),
        covPct(r.coverage),
        dec(r.avgPerCompleteDay),
        avgBasis(r.avgMethod, scope.isAll),
        yesNo(r.partial),
        int(r.sitesActive),
        int(r.sitesComplete),
      ])
    }
  }
  return { name: `Data – ${c.noun} totals`, rows }
}

function seasonChangeData(c: Ctx): SheetSpec {
  const n = c.nounLower
  const rows: CellInput[][] = [
    [
      'Scope',
      c.noun,
      `Previous ${n}`,
      'Like-for-like result',
      'Like-for-like users',
      'Like-for-like users, previous',
      'Like-for-like change',
      'Like-for-like change %',
      'Overlapping days',
      'Overlapping full days',
      'Total users',
      'Total users, previous',
      'Raw change',
      'Raw change %',
      'Coverage',
      'Coverage, previous',
      'Raw change comparable',
      'Sites without overlap',
    ],
  ]
  for (const scope of c.analysis.scopes) {
    for (const r of scope.seasonChange) {
      let result: string
      if (!(r.lflFullDayEquivalents > 0)) result = 'No overlapping period to compare'
      else if (!r.lflSufficient) result = `Not enough overlap (${Math.floor(r.lflFullDayEquivalents)} days)`
      else result = 'Shown'
      rows.push([
        scope.label,
        c.labelOf(r.seasonKey),
        c.labelOf(r.prevSeasonKey),
        result,
        int(r.lflTotal),
        int(r.lflPrevTotal),
        int(r.lflChange),
        pct(r.lflChangePct),
        int(r.lflDays),
        dec(r.lflFullDayEquivalents),
        int(r.total),
        int(r.prevTotal),
        int(r.change),
        pct(r.changePct),
        covPct(r.coverage),
        covPct(r.prevCoverage),
        r.rawComparable ? 'Yes' : `not comparable: partial ${n}`,
        r.lflSitesWithoutOverlap && r.lflSitesWithoutOverlap.length > 0 ? r.lflSitesWithoutOverlap.join(', ') : null,
      ])
    }
  }
  return { name: `Data – ${c.noun} change`, rows }
}

/** First day of the month at `order` (its index in monthOrder) inside the season window `key`. */
function monthFirstDay(c: Ctx, key: number, month: number, order: number): Ms | null {
  const w = seasonWindow(key, c.config.season)
  const startP = parts(w.start)
  if (order === 0) return w.start
  // Later months fall after the start month in the start year, or in the next year (a month equal to the start month
  // at a later order is the closing part of a window such as Jul 15 – Jul 14).
  const year = month > startP.month ? startP.year : startP.year + 1
  const ms = Date.UTC(year, month - 1, 1)
  return ms >= w.start && ms < w.endExclusive ? ms : null
}

function monthlyData(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [
    [
      'Scope',
      c.noun,
      'Month',
      'Month number',
      'First day',
      'Total users',
      'Average per complete day',
      'Average based on',
      `Days in month (in ${c.nounLower})`,
      'Days with data',
      'Complete days',
      'Partial',
      'Sites active',
      'Sites with full data',
    ],
  ]
  for (const scope of c.analysis.scopes) {
    for (const r of scope.monthly) {
      rows.push([
        scope.label,
        c.labelOf(r.seasonKey),
        MONTH_LONG[r.month - 1],
        r.month,
        date(monthFirstDay(c, r.seasonKey, r.month, r.order)),
        int(r.value),
        dec(r.avgPerCompleteDay),
        avgBasis(r.avgMethod, scope.isAll),
        int(r.daysInWindow),
        int(r.daysWithData),
        int(r.completeDays),
        yesNo(r.partial),
        int(r.sitesActive),
        int(r.sitesComplete),
      ])
    }
  }
  return { name: 'Data – Monthly', rows }
}

function weeklyData(c: Ctx): SheetSpec {
  const iso = c.config.season.weekStart === 'iso'
  const rows: CellInput[][] = [
    [
      'Scope',
      c.noun,
      'Week',
      iso ? 'ISO week' : 'Week number',
      ...(iso ? ['ISO week-year'] : []),
      'Start',
      'End',
      'Total users',
      'Average per complete day',
      'Average based on',
      `Days in week (in ${c.nounLower})`,
      'Days with data',
      'Complete days',
      'Partial',
      'Sites active',
      'Sites with full data',
    ],
  ]
  for (const scope of c.analysis.scopes) {
    for (const r of scope.weekly) {
      rows.push([
        scope.label,
        c.labelOf(r.seasonKey),
        iso ? `W${r.week}` : `Week ${r.week}`,
        r.week,
        ...(iso ? [r.weekYear] : []),
        date(r.start),
        date(r.end),
        int(r.value),
        dec(r.avgPerCompleteDay),
        avgBasis(r.avgMethod, scope.isAll),
        int(r.daysInWindow),
        int(r.daysWithData),
        int(r.completeDays),
        yesNo(r.partial),
        int(r.sitesActive),
        int(r.sitesComplete),
      ])
    }
  }
  return { name: 'Data – Weekly', rows }
}

function dailyData(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [
    ['Scope', c.noun, 'Date', 'Weekday', 'Total users', 'Hours covered (site-hours for All sites)', 'Complete day', 'Sites active', 'Sites with full data'],
  ]
  for (const scope of c.analysis.scopes) {
    for (const r of scope.daily) {
      rows.push([
        scope.label,
        c.labelOf(r.seasonKey),
        date(r.date),
        WEEKDAY_LONG[weekdayMon0(r.date)],
        int(r.value),
        int(r.hoursCovered),
        yesNo(r.complete),
        int(r.sitesActive),
        int(r.sitesComplete),
      ])
    }
  }
  return { name: 'Data – Daily', rows }
}

function selLabel(c: Ctx, sel: string): string {
  return sel === 'all' ? (c.noun === 'Year' ? 'All years' : 'All seasons') : c.labelOf(Number(sel))
}

function selsOf(scope: ScopeAnalysis): string[] {
  return ['all', ...scope.seasonKeys.map(String)]
}

function dayOfWeekData(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [
    [
      'Scope',
      c.noun,
      'Weekday',
      'Weekday number (Mon = 1)',
      'Mean users per day',
      'Median users per day',
      'Complete days (n)',
      'Total users (all days)',
      'Days with data',
      'Note',
    ],
  ]
  for (const scope of c.analysis.scopes) {
    if (scope.seasonKeys.length === 0) continue
    for (const sel of selsOf(scope)) {
      const t = scope.dayOfWeek[sel]
      if (!t) continue
      for (const r of t.rows) {
        const note = r.estimated && r.avg !== null ? ESTIMATED_NOTE : r.avg !== null && r.n > 0 && r.n < 4 ? 'fewer than 4 complete days' : null
        rows.push([
          scope.label,
          selLabel(c, sel),
          WEEKDAY_LONG[r.weekday],
          r.weekday + 1,
          dec(r.avg),
          dec(r.median),
          int(r.n),
          int(r.total),
          int(r.daysWithData),
          note,
        ])
      }
    }
  }
  return { name: 'Data – Day of week', rows }
}

function hourOfDayData(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [
    ['Scope', c.noun, 'Hour starting', 'Hour', 'Average users', 'Complete days (n)', 'Total users (all hourly records)', 'Hourly records', 'Note'],
  ]
  for (const scope of c.analysis.scopes) {
    if (scope.seasonKeys.length === 0 || !scope.hasHourly) continue
    for (const sel of selsOf(scope)) {
      const t = scope.hourOfDay[sel]
      if (!t) continue
      for (const r of t.rows) {
        rows.push([
          scope.label,
          selLabel(c, sel),
          `${p2(r.hour)}:00`,
          r.hour,
          dec(r.avg),
          int(r.n),
          int(r.total),
          int(r.bins),
          r.estimated && r.avg !== null ? ESTIMATED_NOTE : null,
        ])
      }
    }
  }
  return { name: 'Data – Hour of day', rows }
}

function heatmapData(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [
    ['Scope', c.noun, 'Weekday', 'Weekday number (Mon = 1)', 'Hour starting', 'Hour', 'Average users', 'Complete days (n)', 'Note'],
  ]
  for (const scope of c.analysis.scopes) {
    if (scope.seasonKeys.length === 0 || !scope.hasHourly) continue
    for (const sel of selsOf(scope)) {
      const t = scope.heatmap[sel]
      if (!t) continue
      const cells = t.cells.slice().sort((x, y) => x.weekday - y.weekday || x.hour - y.hour)
      for (const r of cells) {
        rows.push([
          scope.label,
          selLabel(c, sel),
          WEEKDAY_LONG[r.weekday],
          r.weekday + 1,
          `${p2(r.hour)}:00`,
          r.hour,
          dec(r.avg),
          int(r.n),
          r.estimated && r.avg !== null ? ESTIMATED_NOTE : null,
        ])
      }
    }
  }
  return { name: 'Data – Hour x weekday', rows }
}

function coverageSheet(c: Ctx): SheetSpec {
  const n = c.nounLower
  const rows: CellInput[][] = [
    ['Site', c.noun, 'First record', 'Last record', 'Hours covered', 'Days with data', 'Complete days', `Days in ${n}`, 'Coverage', 'Hours excluded', 'In All sites'],
  ]
  const timelines = new Map(c.analysis.timelines.map((t) => [t.site, t]))
  const scopes = new Map(c.analysis.scopes.filter((s) => !s.isAll).map((s) => [s.scope, s]))
  const info = new Map(c.seasons.map((s) => [s.key, s]))
  for (const site of c.data.sites) {
    const inAll = yesNo(siteSettings(c.config, site.site).includeInAll)
    let hours = 0
    for (const x of site.bins) hours += x.hours
    let exHours = 0
    for (const x of site.excluded) exHours += x.hours
    const tl = timelines.get(site.site)
    let withData = 0
    let complete = 0
    for (const d of tl?.days ?? []) {
      if (d.hoursCovered > 0) withData++
      if (d.hoursCovered >= 24) complete++
    }
    rows.push([
      site.site,
      'Whole record',
      datetime(site.bins[0]?.start),
      datetime(site.bins[site.bins.length - 1]?.start),
      int(hours),
      int(withData),
      int(complete),
      null,
      null,
      int(exHours),
      inAll,
    ])
    const scope = scopes.get(site.site)
    if (!scope) continue
    for (const cov of scope.coverage) {
      if (cov.site !== site.site) continue
      let lo: Ms | null = null
      let hi: Ms | null = null
      let h = 0
      for (const d of scope.daily) {
        if (d.seasonKey !== cov.seasonKey) continue
        if (lo === null) lo = d.date
        hi = d.date
        h += d.hoursCovered
      }
      rows.push([
        site.site,
        c.labelOf(cov.seasonKey),
        date(lo),
        date(hi),
        int(h),
        int(cov.daysWithData),
        int(cov.completeDays),
        int(info.get(cov.seasonKey)?.days),
        covPct(cov.coverage),
        null,
        inAll,
      ])
    }
  }
  return { name: 'Coverage', rows }
}

const MISSING_LABEL: Record<MissingKind, string> = { none: 'No data', excluded: 'Excluded by you', partial: 'Partial day' }

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Missing days (SPEC §6.5): per site and season, every range of days without all 24 hours recorded. */
function missingDaysSheet(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [['Site', c.noun, 'From', 'To', 'Days', 'Missing', 'Hours recorded', 'Hours excluded', 'Note']]
  for (const site of sitesWithSeasons(c.analysis)) {
    for (const season of siteSeasons(c.analysis, site)) {
      const d = siteSeasonDays(c.analysis, site, season.key)
      if (!d) continue
      const last = season.endExclusive - DAY_MS
      for (const r of d.ranges) {
        const where = rangeWhere(r, d)
        rows.push([
          site,
          season.label,
          date(r.start),
          date(r.end),
          int(r.days),
          MISSING_LABEL[r.kind],
          r.kind === 'partial' ? int(r.hoursCovered) : null,
          r.excludedHours > 0 ? int(r.excludedHours) : null,
          where ? upperFirst(where) : null,
        ])
      }
      if (d.laterFrom !== null) {
        rows.push([site, season.label, date(d.laterFrom), date(last), int(d.counts.later), 'After your latest data', null, null, `Not missing yet; still counted as not covered in the ${c.nounLower} coverage`])
      } else if (d.ranges.length === 0) {
        rows.push([site, season.label, date(season.start), date(last), int(0), 'None', null, null, 'Every day has all 24 hours recorded'])
      }
    }
  }
  return { name: 'Missing days', rows }
}

const KIND_LABEL: Record<QualityKind, string> = {
  parse: 'Reading the file',
  'duplicate-file': 'Duplicate file',
  'dedupe-conflict': 'Downloads disagree',
  'device-overlap': 'Counters overlap',
  'device-overlap-gap': 'Overlap with missing hours',
  'no-serial': 'No serial number',
  quarantined: 'Records set aside',
  gap: 'Gap in the data',
  'empty-log': 'Empty counter log',
  'rejected-file': 'File not loaded',
  'removed-site': 'Removed site',
  other: 'Other',
}

const LEVEL_LABEL: Record<IssueLevel, string> = { error: 'Problem', warning: 'Warning', info: 'Note' }

/**
 * Issue kinds whose `to` is an exclusive end (half-open [from, to): a gap ends when data resumes). Other kinds report
 * the start of the last affected reading.
 */
const HALF_OPEN_KINDS: ReadonlySet<QualityKind> = new Set(['gap', 'device-overlap-gap'])

/** The Quality sheet's "To": the start of the last affected hour for every kind (inclusive, like "From"). */
function issueLastHour(q: QualityIssue): number | undefined {
  if (q.to === undefined || !HALF_OPEN_KINDS.has(q.kind)) return q.to
  return q.from !== undefined && q.to - HOUR_MS < q.from ? q.from : q.to - HOUR_MS
}

function qualitySheet(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [['Level', 'Kind', 'Site', 'Name in counter file', 'File', 'First line', 'Last line', 'From', 'To', 'Count', 'Details']]
  for (const q of c.data.issues) {
    rows.push([
      LEVEL_LABEL[q.level] ?? q.level,
      KIND_LABEL[q.kind] ?? q.kind,
      q.site ?? null,
      q.rawName ?? null,
      q.fileName ?? null,
      q.firstLine ?? null,
      q.lastLine ?? null,
      datetime(q.from),
      datetime(issueLastHour(q)),
      int(q.count),
      q.message,
    ])
  }
  if (c.data.issues.length === 0) rows.push([null, null, null, null, null, null, null, null, null, null, 'No data quality issues found.'])
  return { name: 'Quality', rows, widths: [9, 22, 18, 20, 26, 9, 9, 16, 16, 8, 100] }
}

function hourlySheet(c: Ctx): SheetSpec {
  const rows: CellInput[][] = [['Site', 'Start', 'Hours', 'Users']]
  for (const s of c.data.sites) {
    for (const x of s.bins) rows.push([s.site, { v: x.start, f: 'datetime' }, x.hours, x.value])
  }
  return { name: 'Hourly data', rows }
}

/* ================================================================== */
/* Entry point                                                         */
/* ================================================================== */

/**
 * Build the report workbook (SPEC §8.2). `config` must be the config `analysis` and `data` were computed from.
 * The Hourly data sheet is included only when opts.includeHourly and hourlyRowCount(data) ≤ HOURLY_MAX_ROWS; the
 * About sheet says when it is left out. The docProps "created" stamp is opts.generatedAt converted to UTC in this
 * machine's zone, and the zip entry times show opts.generatedAt as wall-clock time, so on one machine the same inputs
 * give the same workbook bytes.
 */
export function buildReportWorkbook(analysis: AnalysisResult, data: ProcessedData, config: ProjectConfig, opts: ReportOptions): Uint8Array {
  const c = makeCtx(analysis, data, config)
  const hourlyRows = hourlyRowCount(data)
  const includeHourly = opts.includeHourly && hourlyRows <= HOURLY_MAX_ROWS
  const sheets: SheetSpec[] = [
    aboutSheet(c, opts, hourlyRows, includeHourly),
    seasonTotalsSheet(c),
    siteShareSheet(c),
    monthlySheet(c),
    weeklySheet(c),
    dayOfWeekSheet(c),
    hourOfDaySheet(c),
    seasonTotalsData(c),
    seasonChangeData(c),
    monthlyData(c),
    weeklyData(c),
    dailyData(c),
    dayOfWeekData(c),
    hourOfDayData(c),
    heatmapData(c),
    coverageSheet(c),
    missingDaysSheet(c),
    qualitySheet(c),
  ]
  if (includeHourly) sheets.push(hourlySheet(c))
  return buildXlsx(sheets, {
    title: `${config.projectName || APP_NAME} report`,
    creator: APP_NAME,
    // A real local Date for the wall-clock stamp: "created" is then the true UTC instant, and the zip entry times
    // (read with local getters) show the generation time itself. A naive-ms Date would be off by the zone offset.
    created: localDateOfStamp(opts.generatedAt) ?? undefined,
  })
}
