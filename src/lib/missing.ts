/**
 * Missing days per site and season (SPEC §6.5): what each day of a season window holds for one site, and the days
 * without full data grouped into ranges. Pure; used by the report's "Missing days" panel and the spreadsheet.
 *
 * Built from the analysis result's per-site timelines, whose covered hours per day are the ones the coverage % is
 * computed from (SPEC §5 "Coverage terms"), so the days listed always add up to the coverage shown elsewhere:
 * coverage = Σ hours recorded over the window ÷ (24 × days in the window).
 */
import { formatDateHuman, MONTH_SHORT, parts } from './time'
import { DAY_MS, type AnalysisResult, type Ms, type SeasonInfo, type TimelineDay } from './types'

/**
 * - complete: 24 hours recorded (or a daily record).
 * - partial: some hours recorded, the rest missing or excluded.
 * - none: no records at all.
 * - excluded: the only records that day were removed by the user's exclusions.
 * - later: no record, and after the latest record in the data: the last day with any record, kept or excluded, at any
 *   site, in or out of season. Not missing yet, so not listed, but the coverage % still counts these days as
 *   uncovered. Every day after that last record is "later", so "later" days are always one run at the window's end;
 *   a day without records before it is a real gap ("none"), even when the season itself ended earlier.
 */
export type DayStatus = 'complete' | 'partial' | 'none' | 'excluded' | 'later'

export interface SeasonDay {
  /** 00:00 of the day. */
  date: Ms
  status: DayStatus
  hoursCovered: number
  excludedHours: number
}

export type MissingKind = 'none' | 'excluded' | 'partial'

export interface MissingRange {
  kind: MissingKind
  /** First and last day of the range (00:00, inclusive). A partial day is a range of its own. */
  start: Ms
  end: Ms
  days: number
  /** Hours recorded / excluded over the range (0 for "none"). */
  hoursCovered: number
  excludedHours: number
  /** A "none" range wholly before the site's first kept record, or wholly after its last one (whole record). */
  where?: 'before-first' | 'after-last'
}

export interface SiteSeasonDays {
  site: string
  season: SeasonInfo
  /** Every day of the season window, in order. */
  days: SeasonDay[]
  /** Days without full data (statuses none, excluded, partial), chronological. */
  ranges: MissingRange[]
  counts: Record<DayStatus, number>
  hoursCovered: number
  /** Hours recorded ÷ hours in the whole window: the coverage % shown in the report and spreadsheet. */
  coverage: number
  /** First "later" day (the "later" days run from here to the window's end), or null when there are none. */
  laterFrom: Ms | null
  /**
   * The site's first and last kept record over its whole record, 00:00 (null when every record is excluded): the same
   * dates as "Data from … to …" in the report and the Coverage sheet's First / Last record.
   */
  firstRecord: Ms | null
  lastRecord: Ms | null
}

function timelineOf(analysis: Pick<AnalysisResult, 'timelines'>, site: string): TimelineDay[] {
  return analysis.timelines.find((t) => t.site === site)?.days ?? []
}

/** First index in `days` (sorted by date) whose date is ≥ `t`. */
function lowerBound(days: TimelineDay[], t: Ms): number {
  let lo = 0
  let hi = days.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (days[mid].date < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Seasons of the analysis (chronological) in which the site has any record, kept or excluded. A season with no kept
 * data at any site is not part of the analysis, so it is not listed here either.
 */
export function siteSeasons(analysis: Pick<AnalysisResult, 'timelines' | 'seasons'>, site: string): SeasonInfo[] {
  const days = timelineOf(analysis, site)
  return analysis.seasons.filter((s) => {
    const i = lowerBound(days, s.start)
    return i < days.length && days[i].date < s.endExclusive
  })
}

/** Sites (in analysis order) with at least one season to show: the choices for the Missing days panel and sheet. */
export function sitesWithSeasons(analysis: Pick<AnalysisResult, 'timelines' | 'seasons'>): string[] {
  return analysis.timelines.filter((t) => siteSeasons(analysis, t.site).length > 0).map((t) => t.site)
}

/**
 * Day-by-day picture of one site in one season, or null when the site has no record in that season (or the season
 * is not in the analysis).
 */
export function siteSeasonDays(
  analysis: Pick<AnalysisResult, 'timelines' | 'seasons'>,
  site: string,
  seasonKey: number,
): SiteSeasonDays | null {
  const season = analysis.seasons.find((s) => s.key === seasonKey)
  const timeline = timelineOf(analysis, site)
  if (!season || timeline.length === 0) return null
  let i = lowerBound(timeline, season.start)
  if (i >= timeline.length || timeline[i].date >= season.endExclusive) return null

  // The latest record of any kind over the whole dataset.
  let latest = -Infinity
  for (const t of analysis.timelines) if (t.days.length > 0 && t.days[t.days.length - 1].date > latest) latest = t.days[t.days.length - 1].date
  const counts: Record<DayStatus, number> = { complete: 0, partial: 0, none: 0, excluded: 0, later: 0 }
  const days: SeasonDay[] = []
  let hoursCovered = 0
  let laterFrom: Ms | null = null
  for (let k = 0; k < season.days; k++) {
    const date = season.start + k * DAY_MS
    let covered = 0
    let excluded = 0
    if (i < timeline.length && timeline[i].date === date) {
      covered = timeline[i].hoursCovered
      excluded = timeline[i].excludedHours
      i++
    }
    const status: DayStatus =
      covered >= 24
        ? 'complete'
        : covered > 0
          ? 'partial'
          : excluded > 0
            ? 'excluded'
            : date > latest
              ? 'later'
              : 'none'
    if (status === 'later' && laterFrom === null) laterFrom = date
    counts[status]++
    hoursCovered += covered
    days.push({ date, status, hoursCovered: covered, excludedHours: excluded })
  }

  const kept = timeline.filter((t) => t.hoursCovered > 0)
  const firstRecord = kept.length > 0 ? kept[0].date : null
  const lastRecord = kept.length > 0 ? kept[kept.length - 1].date : null
  const ranges: MissingRange[] = []
  for (const d of days) {
    if (d.status === 'complete' || d.status === 'later') continue
    const prev = ranges[ranges.length - 1]
    if (d.status !== 'partial' && prev && prev.kind === d.status && prev.end + DAY_MS === d.date) {
      prev.end = d.date
      prev.days++
      prev.excludedHours += d.excludedHours
      continue
    }
    ranges.push({ kind: d.status, start: d.date, end: d.date, days: 1, hoursCovered: d.hoursCovered, excludedHours: d.excludedHours })
  }
  if (firstRecord !== null && lastRecord !== null) {
    for (const r of ranges) {
      if (r.kind !== 'none') continue
      if (r.end < firstRecord) r.where = 'before-first'
      else if (r.start > lastRecord) r.where = 'after-last'
    }
  }

  return {
    site,
    season,
    days,
    ranges,
    counts,
    hoursCovered,
    coverage: season.days > 0 ? hoursCovered / (24 * season.days) : 0,
    laterFrom,
    firstRecord,
    lastRecord,
  }
}

/** Inclusive day range: "Feb 1, 2025", "Feb 1–3, 2025", "Feb 28 – Mar 2, 2025", "Dec 30, 2024 – Jan 2, 2025". */
export function dayRangeText(start: Ms, end: Ms): string {
  if (end <= start) return formatDateHuman(start)
  const a = parts(start)
  const b = parts(end)
  if (a.year === b.year && a.month === b.month) return `${MONTH_SHORT[a.month - 1]} ${a.day}–${b.day}, ${a.year}`
  if (a.year === b.year) return `${MONTH_SHORT[a.month - 1]} ${a.day} – ${MONTH_SHORT[b.month - 1]} ${b.day}, ${a.year}`
  return `${formatDateHuman(start)} – ${formatDateHuman(end)}`
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** What a range is, in words: "No data", "Excluded by you", "14 of 24 hours recorded, 10 excluded by you". */
export function rangeWhat(r: MissingRange): string {
  if (r.kind === 'none') return 'No data'
  if (r.kind === 'excluded') return 'Excluded by you'
  const ex = r.excludedHours > 0 ? `, ${r.excludedHours} excluded by you` : ''
  return `${r.hoursCovered} of 24 hours recorded${ex}`
}

/** Why a "no data" range is there, when it lies outside the site's record: "before this site's first record (…)". */
export function rangeWhere(r: MissingRange, d: Pick<SiteSeasonDays, 'firstRecord' | 'lastRecord'>): string | null {
  if (r.where === 'before-first' && d.firstRecord !== null) return `before this site's first record (${formatDateHuman(d.firstRecord)})`
  if (r.where === 'after-last' && d.lastRecord !== null) return `after this site's last record (${formatDateHuman(d.lastRecord)})`
  return null
}

/**
 * One-sentence summary: "Of 212 days, 32 days have no data, 6 are partial days and 3 are excluded by you." or
 * "Every day has all 24 hours recorded." Days after the latest date in the data are mentioned separately.
 */
export function missingSummary(d: SiteSeasonDays): string {
  const { none, partial, excluded, later } = d.counts
  const counted = d.season.days - later
  const items: string[] = []
  if (none > 0) items.push(`${count(none, 'day has', 'days have')} no data`)
  if (partial > 0) items.push(count(partial, 'is a partial day', 'are partial days'))
  if (excluded > 0) items.push(`${count(excluded, 'is', 'are')} excluded by you`)
  let text: string
  if (items.length === 0) text = later > 0 ? 'Every day so far has all 24 hours recorded.' : 'Every day has all 24 hours recorded.'
  else {
    const list = items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
    text = `Of ${count(counted, 'day', 'days')}${later > 0 ? ' so far' : ''}, ${list}.`
  }
  if (later > 0 && d.laterFrom !== null) {
    text += ` The ${count(later, 'day', 'days')} from ${formatDateHuman(d.laterFrom)} ${later === 1 ? 'is' : 'are'} after the latest date in your data, so ${later === 1 ? 'it is' : 'they are'} not listed.`
  }
  return text
}
