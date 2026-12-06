/**
 * Season window arithmetic (SPEC §4 Season, §6.1). OWNER: season/analysis implementer.
 * All inputs/outputs are naive ms day starts (00:00) unless stated.
 *
 * Rules implemented here:
 * - A window is an inclusive (month, day) range. It lies in one calendar year when start <= end (by month, day),
 *   otherwise it spans New Year and is keyed by its start year.
 * - Each boundary is clamped using the leap status of the calendar year it falls in (Feb 29 -> Feb 28 in non-leap
 *   years; any other day beyond the month's length is clamped the same way, defensively).
 * - Membership is a (month, day) comparison against the clamped boundaries of the day's own year.
 * - Edge case: a New-Year-spanning window that starts on Feb 29 and ends on Feb 28 would, after clamping, give the
 *   same day (Feb 28 of a non-leap year) to two seasons. The later season (the one starting that day) wins, and the
 *   earlier window is shortened by one day, so windows never overlap.
 */
import { DAY_MS, type DayPosition, type Ms, type SeasonConfig, type SeasonInfo } from './types'
import { dayStart, daysInMonth, formatMonthDay, makeMs, parts, weekdayMon0 } from './time'

function md(month: number, day: number): number {
  return month * 100 + day
}

function clampDay(year: number, month: number, day: number): number {
  const dim = daysInMonth(year, month)
  return day > dim ? dim : day
}

/** True when the window crosses New Year (start (month,day) > end (month,day)). */
export function spansNewYear(s: SeasonConfig): boolean {
  return md(s.startMonth, s.startDay) > md(s.endMonth, s.endDay)
}

function startOf(key: number, s: SeasonConfig): Ms {
  return makeMs(key, s.startMonth, clampDay(key, s.startMonth, s.startDay))
}

/**
 * Clamped window for a season key: start = (key, startMonth, startDay clamped for key's leap status);
 * end = last day in (spans ? key + 1 : key) clamped for THAT year; endExclusive = end + 1 day.
 */
export function seasonWindow(key: number, s: SeasonConfig): { start: Ms; endExclusive: Ms; days: number } {
  const spans = spansNewYear(s)
  const start = startOf(key, s)
  const endYear = spans ? key + 1 : key
  let endExclusive = makeMs(endYear, s.endMonth, clampDay(endYear, s.endMonth, s.endDay)) + DAY_MS
  if (spans) {
    // Only reachable for a Feb 29 start with a Feb 28 end: never overlap the next season.
    const nextStart = startOf(key + 1, s)
    if (endExclusive > nextStart) endExclusive = nextStart
  }
  return { start, endExclusive, days: Math.round((endExclusive - start) / DAY_MS) }
}

/** Season key whose window contains the day (by clamped (month, day) comparison), or null if outside. */
export function seasonKeyOf(day: Ms, s: SeasonConfig): number | null {
  const p = parts(day)
  const y = p.year
  const v = md(p.month, p.day)
  const start = md(s.startMonth, clampDay(y, s.startMonth, s.startDay))
  const end = md(s.endMonth, clampDay(y, s.endMonth, s.endDay))
  if (!spansNewYear(s)) return v >= start && v <= end ? y : null
  if (v >= start) return y
  if (v <= end) return y - 1
  return null
}

/** "2025" or "2024–25" (en dash, two-digit end year). */
export function seasonLabel(key: number, s: SeasonConfig): string {
  if (!spansNewYear(s)) return String(key)
  const end = (((key + 1) % 100) + 100) % 100
  return `${key}–${String(end).padStart(2, '0')}`
}

/** SeasonInfo with colorSlot = ((key % 8) + 8) % 8. */
export function seasonInfo(key: number, s: SeasonConfig): SeasonInfo {
  const w = seasonWindow(key, s)
  return {
    key,
    label: seasonLabel(key, s),
    start: w.start,
    endExclusive: w.endExclusive,
    days: w.days,
    colorSlot: ((key % 8) + 8) % 8,
  }
}

/** The 366 (month, day) pairs of a leap year, Jan 1 … Dec 31, including Feb 29. */
const LEAP_TEMPLATE: { month: number; day: number }[] = (() => {
  const out: { month: number; day: number }[] = []
  for (let m = 1; m <= 12; m++) {
    const n = daysInMonth(2000, m)
    for (let d = 1; d <= n; d++) out.push({ month: m, day: d })
  }
  return out
})()

function templateIndex(month: number, day: number): number {
  let idx = 0
  for (let m = 1; m < month; m++) idx += daysInMonth(2000, m)
  return idx + Math.min(day, daysInMonth(2000, month)) - 1
}

function p2(n: number): string {
  return String(n).padStart(2, '0')
}

/** All (month, day) positions of the window in season order, including Feb 29 when it falls within it. */
export function dayPositions(s: SeasonConfig): DayPosition[] {
  const a = templateIndex(s.startMonth, s.startDay)
  const b = templateIndex(s.endMonth, s.endDay)
  const idx: number[] = []
  if (!spansNewYear(s)) {
    for (let i = a; i <= b; i++) idx.push(i)
  } else {
    for (let i = a; i < LEAP_TEMPLATE.length; i++) idx.push(i)
    for (let i = 0; i <= b; i++) idx.push(i)
  }
  return idx.map((i) => {
    const { month, day } = LEAP_TEMPLATE[i]
    return { key: `${p2(month)}-${p2(day)}`, label: formatMonthDay(month, day), month, day }
  })
}

/** "MM-DD" of a day. */
export function positionKey(day: Ms): string {
  const p = parts(day)
  return `${p2(p.month)}-${p2(p.day)}`
}

/**
 * Position key ("MM-DD", see dayPositions) of a day inside its season window. Normally the day's own month and day.
 * A season configured to start on Feb 29 starts on Feb 28 in a non-leap year (SPEC §4); that clamped first day takes
 * the "02-29" position, the window's first one, so it is plotted and tabulated at the season start. (Its own "02-28"
 * is either outside the window's positions or, for a Feb 29 – Feb 28 window, the far end of the axis.) A clamped end
 * boundary needs nothing: Feb 28 is then a real position just before Feb 29.
 */
export function seasonPositionKey(day: Ms, s: SeasonConfig): string {
  const p = parts(day)
  if (s.startMonth === 2 && s.startDay === 29 && p.month === 2 && p.day === 28 && daysInMonth(p.year, 2) === 28) return '02-29'
  return `${p2(p.month)}-${p2(p.day)}`
}

/**
 * Months intersecting the window in season order, e.g. winter → [11,12,1,2,3,4,5]. A window that starts and ends in
 * the same month but spans New Year (e.g. Jul 15 – Jul 14) lists that month twice, first and last
 * ([7,8,…,6,7]): its opening and closing parts are different periods. MonthlyRow.order indexes this list, so it is
 * the key of a month within a season (the month number alone is not unique then).
 */
export function monthOrder(s: SeasonConfig): number[] {
  const out: number[] = []
  for (const p of dayPositions(s)) if (out[out.length - 1] !== p.month) out.push(p.month)
  return out
}

/** ISO-8601 week number and week-year of a day. */
export function isoWeek(day: Ms): { week: number; year: number } {
  const d = dayStart(day)
  const thursday = d + (3 - weekdayMon0(d)) * DAY_MS
  const year = parts(thursday).year
  const week = Math.floor((thursday - makeMs(year, 1, 1)) / DAY_MS / 7) + 1
  return { week, year }
}

export interface WeekRef {
  /** 1-based season week, or ISO week number. */
  week: number
  /** ISO week-year (iso) or season key (season). */
  weekYear: number
  /** 0-based order within the season. */
  order: number
  /** First / last day of the week clipped to the window (00:00). */
  start: Ms
  end: Ms
}

/** Week of a day within its season (day must be inside seasonKey's window). */
export function weekOf(day: Ms, seasonKey: number, s: SeasonConfig): WeekRef {
  const d = dayStart(day)
  const w = seasonWindow(seasonKey, s)
  const lastDay = w.endExclusive - DAY_MS
  if (s.weekStart === 'iso') {
    const monday = d - weekdayMon0(d) * DAY_MS
    const firstMonday = w.start - weekdayMon0(w.start) * DAY_MS
    const { week, year } = isoWeek(d)
    return {
      week,
      weekYear: year,
      order: Math.round((monday - firstMonday) / (7 * DAY_MS)),
      start: Math.max(monday, w.start),
      end: Math.min(monday + 6 * DAY_MS, lastDay),
    }
  }
  const k = Math.floor(Math.round((d - w.start) / DAY_MS) / 7)
  const start = w.start + 7 * k * DAY_MS
  return { week: k + 1, weekYear: seasonKey, order: k, start, end: Math.min(start + 6 * DAY_MS, lastDay) }
}

/** "Nov 1 – May 31" */
export function describeWindow(s: SeasonConfig): string {
  return `${formatMonthDay(s.startMonth, s.startDay)} – ${formatMonthDay(s.endMonth, s.endDay)}`
}

export function periodNoun(s: SeasonConfig): 'Year' | 'Season' {
  return s.preset === 'calendar' ? 'Year' : 'Season'
}

