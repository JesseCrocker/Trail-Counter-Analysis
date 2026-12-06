/**
 * Naive wall-clock time helpers. All values are `Date.UTC`-based milliseconds
 * (see types.ts TIME MODEL). Only UTC accessors are used here, so results are
 * independent of the browser's timezone and DST rules.
 */
import { DAY_MS, HOUR_MS, type Ms } from './types'

export interface Parts {
  year: number
  month: number // 1-12
  day: number // 1-31
  hour: number // 0-23
  minute: number // 0-59
}

export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
/** Weekday names indexed Monday = 0 … Sunday = 6. */
export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export const WEEKDAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
}

/** Build a naive timestamp. Month is 1-12. Does not validate (use isValidDate). */
export function makeMs(year: number, month: number, day: number, hour = 0, minute = 0): Ms {
  return Date.UTC(year, month - 1, day, hour, minute)
}

export function isValidDate(year: number, month: number, day: number, hour = 0, minute = 0): boolean {
  return (
    Number.isInteger(year) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59
  )
}

export function parts(ms: Ms): Parts {
  const d = new Date(ms)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  }
}

/** Midnight at the start of the day containing ms. */
export function dayStart(ms: Ms): Ms {
  return Math.floor(ms / DAY_MS) * DAY_MS
}

/** Start of the hour containing ms. */
export function hourStart(ms: Ms): Ms {
  return Math.floor(ms / HOUR_MS) * HOUR_MS
}

/** Hour of day 0-23. */
export function hourOfDay(ms: Ms): number {
  return new Date(ms).getUTCHours()
}

/** Weekday with Monday = 0 … Sunday = 6. */
export function weekdayMon0(ms: Ms): number {
  return (new Date(ms).getUTCDay() + 6) % 7
}

/** Whole days from a to b (both truncated to day starts). */
export function daysBetween(a: Ms, b: Ms): number {
  return Math.round((dayStart(b) - dayStart(a)) / DAY_MS)
}

function p2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "YYYY-MM-DD" */
export function formatDate(ms: Ms): string {
  const p = parts(ms)
  return `${p.year}-${p2(p.month)}-${p2(p.day)}`
}

/** "YYYY-MM-DDTHH:mm" (config / exclusion format). */
export function formatIsoMinute(ms: Ms): string {
  const p = parts(ms)
  return `${p.year}-${p2(p.month)}-${p2(p.day)}T${p2(p.hour)}:${p2(p.minute)}`
}

/** "YYYY-MM-DD HH:mm" (human readable). */
export function formatDateTime(ms: Ms): string {
  return formatIsoMinute(ms).replace('T', ' ')
}

/** "Jan 5, 2025" */
export function formatDateHuman(ms: Ms): string {
  const p = parts(ms)
  return `${MONTH_SHORT[p.month - 1]} ${p.day}, ${p.year}`
}

/** "Jan 5" */
export function formatMonthDay(month: number, day: number): string {
  return `${MONTH_SHORT[month - 1]} ${day}`
}

/**
 * Parse "YYYY-MM-DD", "YYYY-MM-DDTHH:mm", "YYYY-MM-DD HH:mm" or with ":ss".
 * Returns null when malformed or not a real calendar date/time.
 */
export function parseIsoLocal(s: string): Ms | null {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?\s*$/.exec(s)
  if (!m) return null
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0'].map(Number)
  if (!isValidDate(y, mo, d, h, mi)) return null
  return makeMs(y, mo, d, h, mi)
}

/**
 * A local-time Date for a wall-clock stamp such as savedAt or generatedAt ("YYYY-MM-DDTHH:mm[:ss]"; never counter
 * data). Its local getters return the stamp's own parts, which is what zip entry times (DOS times) are read with, and
 * toISOString() gives the real UTC instant of that wall-clock time in this machine's zone (for metadata such as the
 * workbook's created date). Null when unreadable, or outside 1980–2099 (the range a zip entry time can hold).
 */
export function localDateOfStamp(stamp: string): Date | null {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(stamp)
  if (!m) return null
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number)
  if (y < 1980 || y > 2099 || sec > 59 || !isValidDate(y, mo, d, h, mi)) return null
  return new Date(y, mo - 1, d, h, mi, sec)
}

/** Current local wall-clock time as naive ms (for stamping files/configs). */
export function nowNaive(): Ms {
  const d = new Date()
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds())
}

/** Current local wall-clock time as "YYYY-MM-DDTHH:mm:ss". */
export function nowIsoLocal(): string {
  const ms = nowNaive()
  const s = new Date(ms).getUTCSeconds()
  return `${formatIsoMinute(ms)}:${p2(s)}`
}
