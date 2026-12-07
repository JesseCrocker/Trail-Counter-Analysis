/**
 * Synthetic counter-file builder for tests (SPEC §2.1 layout).
 *
 * Everything written here is invented: placeholder banner/maker lines, placeholder opaque
 * dock/config strings, invented counter names and serials. Never put real counter data,
 * real serials, real site names or manufacturer text in this file (SPEC §1.1, §1.3).
 *
 * Typical use:
 *
 *   const text = buildCounterFile({
 *     logs: [hourlyLog({ serial: 'AB12CD', name: 'Example Trail', from: ms(2025, 1, 27, 14), hours: 48 })],
 *     dockTrailer: true,
 *   })
 *
 * Defaults produce a complete, well-formed log: wrappers, dock time before "Counter log start",
 * placeholder banner, full header, PERIOD 1, rows, END OF DATA, closing dock time, "Counter log end".
 * Every element can be switched off or replaced to exercise a parser rule.
 */
import { HOUR_MS, type Ms } from '../../src/lib/types'

/* ------------------------------------------------------------------ */
/* Placeholder lines (never real banner text)                          */
/* ------------------------------------------------------------------ */

export const WRAP_OPEN = '>>>>>>~~~~~~~~~~~~~~~~~~~~~~~~~~~~~'
export const WRAP_CLOSE = '~~~~~~~~~~~~~~~~~~~~~~~~~~~~~<<<<<<'
export const SEPARATOR_OPEN = '~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~'
export const SEPARATOR_CLOSE = '~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~'
/** Placeholder firmware banner. Its S/N must never be used as the serial. */
export const BANNER_LINE = '*****V0.0 S/N000000*****'
/** The serial number embedded in BANNER_LINE (for "not used as serial" assertions). */
export const BANNER_SERIAL = '000000'
export const MAKER_LINE = 'Example Banner Ltd.'
/** Placeholder opaque dock string (contains "Dock:" but not at line start, so it is not a trailer line). */
export const DOCK_STRING = 'X0 Dock:_B0.00_C0.00_F0000'
export const FX_LINE = 'Fx:PLACEHOLDER'
export const SETS_LINE = 'Sets:PLACEHOLDER'

export const DEFAULT_SERIAL = 'AB12CD'
export const DEFAULT_NAME = 'Example Trail'

/* ------------------------------------------------------------------ */
/* Time formatting (UTC accessors only — naive wall clock)             */
/* ------------------------------------------------------------------ */

/** Naive wall-clock ms (month 1-12). */
export function ms(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Ms {
  return Date.UTC(y, mo - 1, d, h, mi, s)
}

function p2(n: number): string {
  return String(n).padStart(2, '0')
}

function ymd(t: Ms): string {
  const d = new Date(t)
  return `${p2(d.getUTCFullYear() % 100)}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`
}

function hm(t: Ms): string {
  const d = new Date(t)
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
}

function hms(t: Ms): string {
  return `${hm(t)}:${p2(new Date(t).getUTCSeconds())}`
}

/**
 * Data-row time "yy-mm-dd,hh:mm" (or "yy-mm-dd,hh:mm:ss"). Years are written as two digits, like the
 * device does, so only 2000–2099 round-trips (the parser reads "yy" as 2000 + yy).
 */
export function rowTime(t: Ms, seconds = false): string {
  return `${ymd(t)},${seconds ? hms(t) : hm(t)}`
}

/** Dock time value "yy-mm-dd hh:mm:ss". */
export function dockTime(t: Ms): string {
  return `${ymd(t)} ${hms(t)}`
}

/** Counter clock (=TIME) value "yy-mm-dd,hh:mm:ss". */
export function clockTime(t: Ms): string {
  return `${ymd(t)},${hms(t)}`
}

/** =START value "yy-mm-dd,hh:mm". */
export function startTime(t: Ms): string {
  return `${ymd(t)},${hm(t)}`
}

/** Full "=DOCK TIME" line. `value` is ms (formatted) or a raw string such as "00-00-00 00:00:00". */
export function dockTimeLine(value: Ms | string): string {
  return `=DOCK TIME (yy-mm-dd hh:mm):${typeof value === 'number' ? dockTime(value) : value}`
}

/* ------------------------------------------------------------------ */
/* Rows                                                                */
/* ------------------------------------------------------------------ */

export interface RowSpec {
  /** Row time, naive ms. Minutes (and seconds when `seconds`) are written as given. */
  at: Ms
  /** Count field. null omits the count and the 4th field. Default 0. */
  count?: number | null
  /** 4th field. null omits it. Default 0. */
  field4?: number | null
  /** Write "hh:mm:ss". */
  seconds?: boolean
  /** Digits for zero-padding count/field4 (default 5, like "00027"). */
  width?: number
}

/** A row is either a RowSpec or a raw line written verbatim (e.g. a malformed row). */
export type Row = RowSpec | string

export function formatRow(r: Row): string {
  if (typeof r === 'string') return r
  const w = r.width ?? 5
  let line = rowTime(r.at, r.seconds ?? false)
  const count = r.count === undefined ? 0 : r.count
  if (count === null) return line
  line += `,${String(count).padStart(w, '0')}`
  const f4 = r.field4 === undefined ? 0 : r.field4
  if (f4 !== null) line += `,${String(f4).padStart(w, '0')}`
  return line
}

/** `n` consecutive rows `stepHours` apart starting at `from`, counts from `count(start, i)` (default 0). */
export function regularRows(
  from: Ms,
  n: number,
  stepHours: number,
  count: (start: Ms, i: number) => number = () => 0,
): RowSpec[] {
  const out: RowSpec[] = []
  for (let i = 0; i < n; i++) {
    const at = from + i * stepHours * HOUR_MS
    out.push({ at, count: count(at, i) })
  }
  return out
}

/** `hours` consecutive hourly rows. */
export function hourlyRows(from: Ms, hours: number, count?: (start: Ms, i: number) => number): RowSpec[] {
  return regularRows(from, hours, 1, count)
}

/** `days` consecutive daily rows (normally from midnight). */
export function dailyRows(from: Ms, days: number, count?: (start: Ms, i: number) => number): RowSpec[] {
  return regularRows(from, days, 24, count)
}

/**
 * Timestamp-mode rows (PERIOD 0): one row per detection "yy-mm-dd,hh:mm:ss" with no count field.
 * Pass `count` to append a trailing numeric field (e.g. 1, or 3 to trigger the count-field warning).
 */
export function detectionRows(times: Ms[], count: number | null = null): RowSpec[] {
  return times.map((at) => ({ at, seconds: true, count, field4: null }))
}

/** Sum of counts of RowSpec rows (raw string rows are ignored). */
export function sumCounts(rows: Row[]): number {
  let s = 0
  for (const r of rows) if (typeof r !== 'string' && typeof r.count === 'number') s += r.count
  return s
}

/* ------------------------------------------------------------------ */
/* Logs                                                                */
/* ------------------------------------------------------------------ */

export interface LogSpec {
  /** "*Serial Number". Default DEFAULT_SERIAL. null omits the line; "" writes an empty value. */
  serial?: string | null
  /** "*Counter name". Default DEFAULT_NAME. null omits the line; "" writes an empty (padded) value. */
  name?: string | null
  /** Right-pad the name to this width, like the device does (default 20). */
  namePad?: number
  /** "*Mode". Default "Test mode". null omits the line. */
  mode?: string | null
  /** "*Batt. voltage" (ignored by the parser). Default "4.4". null omits. */
  battery?: string | null
  /** "*Stored records". 'auto' (default) = rows + 2, or 0 for a no-data log. null omits the line. */
  storedRecords?: number | 'auto' | null
  /**
   * When the dock read this log (naive ms). Drives the defaults for dockStart / dockEnd / counterClock.
   * Default: one period (at least an hour) after the last row's hour, plus 34 minutes; or
   * 2025-01-27 13:35 for a log without rows.
   */
  download?: Ms
  /** "=DOCK TIME" before "Counter log start" (downloadStartedAt). Default `download`. null omits. */
  dockStart?: Ms | string | null
  /** "=DOCK TIME" after the data (downloadedAt). Default `download` + 40 s. null omits. */
  dockEnd?: Ms | string | null
  /** "=TIME" counter clock. Default `download` − 2 min. String = raw value (e.g. "00-00-00,00:00:03"). null omits. */
  counterClock?: Ms | string | null
  /** "=START". Default: first row's hour, or `download` + 2 days for a no-data log. String = raw. null omits. */
  start?: Ms | string | null
  /** PERIOD value. Default 1. Numbers are written 3-digit padded ("001"). String = raw text after ":". null omits. */
  period?: number | string | null
  rows?: Row[]
  /** Write "Did not reach START" / "-no data collected" instead of rows and END OF DATA. */
  noDataCollected?: boolean
  /** Write "END OF DATA" after the rows. Default true (false for no-data logs). */
  endOfData?: boolean
  /** Placeholder banner, maker, Fx: and Sets: lines. Default true. */
  banner?: boolean
  /** "System check..." line. Default true. */
  systemCheck?: boolean
  /** "Counter log start" line. Default true. */
  logStart?: boolean
  /** "Counter log end" line. Default true. */
  logEnd?: boolean
  /** Per-log override of FileSpec.wrappers. */
  wrappers?: boolean
  /**
   * Simulate a download cut off after this many rows: the log's remaining rows, END OF DATA, closing
   * dock time, "Counter log end" and wrapper close are not written. Later logs / the trailer still are.
   */
  truncateAfterRows?: number
  /** Raw text appended to a truncated log (e.g. a half-written row "25-04-01,13:0"). */
  truncatedTail?: string
  /** Raw lines inserted after the header block, before the rows. */
  extraHeaderLines?: string[]
}

function defaultDownload(log: LogSpec): Ms {
  const rows = (log.rows ?? []).filter((r): r is RowSpec => typeof r !== 'string')
  if (rows.length === 0) return ms(2025, 1, 27, 13, 35)
  let last = -Infinity
  for (const r of rows) if (r.at > last) last = r.at // no spread: fixtures may hold a million rows
  const p = typeof log.period === 'number' && log.period > 0 ? log.period : 1
  return Math.floor(last / HOUR_MS) * HOUR_MS + p * HOUR_MS + 34 * 60_000
}

function timeOrRaw(v: Ms | string, fmt: (t: Ms) => string): string {
  return typeof v === 'number' ? fmt(v) : v
}

/** Lines for one log (without line endings). */
export function buildLogLines(log: LogSpec, fileWrappers = true): string[] {
  const wrappers = log.wrappers ?? fileWrappers
  const rows = log.rows ?? []
  const noData = log.noDataCollected ?? false
  const download = log.download ?? defaultDownload(log)
  const dockStart = log.dockStart === undefined ? download : log.dockStart
  const dockEnd = log.dockEnd === undefined ? download + 40_000 : log.dockEnd
  const clock = log.counterClock === undefined ? download - 120_000 : log.counterClock
  const firstRow = rows.find((r): r is RowSpec => typeof r !== 'string')
  const start =
    log.start !== undefined
      ? log.start
      : firstRow
        ? Math.floor(firstRow.at / HOUR_MS) * HOUR_MS
        : download + 2 * 24 * HOUR_MS
  const stored = log.storedRecords === undefined || log.storedRecords === 'auto' ? (noData ? 0 : rows.length + 2) : log.storedRecords
  const period = log.period === undefined ? 1 : log.period
  const serial = log.serial === undefined ? DEFAULT_SERIAL : log.serial
  const name = log.name === undefined ? DEFAULT_NAME : log.name
  const mode = log.mode === undefined ? 'Test mode' : log.mode
  const battery = log.battery === undefined ? '4.4' : log.battery
  const banner = log.banner ?? true

  const L: string[] = []
  if (wrappers) L.push(WRAP_OPEN)
  L.push(DOCK_STRING)
  if (dockStart !== null) L.push(dockTimeLine(dockStart))
  if (log.logStart ?? true) L.push('Counter log start')
  L.push(SEPARATOR_OPEN, '', '')
  if (log.systemCheck ?? true) L.push('System check...')
  if (banner) L.push(BANNER_LINE, MAKER_LINE, FX_LINE, '', SETS_LINE, '')
  if (serial !== null) L.push(`  *Serial Number  :${serial}`)
  if (name !== null) L.push(`  *Counter name   :${name.padEnd(log.namePad ?? 20, ' ')}`)
  if (mode !== null) L.push(`  *Mode           :${mode}`)
  if (battery !== null) L.push(`  *Batt. voltage  :${battery}`)
  if (stored !== null) L.push(`  *Stored records :${String(stored).padStart(5, '0')}`)
  L.push('')
  if (clock !== null) L.push(`=TIME (yy-mm-dd hh:mm):${timeOrRaw(clock, clockTime)}`)
  if (start !== null) L.push(`=START(yy-mm-dd hh:mm):${timeOrRaw(start, startTime)}`)
  if (period !== null) {
    L.push(`PERIOD (1/24/0=Timestamps) :${typeof period === 'number' ? String(period).padStart(3, '0') : period}`)
  }
  L.push('DELAY :030', '')
  if (log.extraHeaderLines) L.push(...log.extraHeaderLines)

  if (noData) {
    L.push('', 'Did not reach START', '  -no data collected')
  } else {
    const limit = log.truncateAfterRows
    const written = limit === undefined ? rows : rows.slice(0, limit)
    for (const r of written) L.push(formatRow(r))
    if (limit !== undefined) {
      if (log.truncatedTail !== undefined) L.push(log.truncatedTail)
      return L
    }
    L.push('')
    if (log.endOfData ?? true) L.push('END OF DATA', '  -placeholder line', '  -placeholder line')
  }
  L.push(SEPARATOR_CLOSE, DOCK_STRING)
  if (dockEnd !== null) L.push(dockTimeLine(dockEnd))
  if (log.logEnd ?? true) L.push('Counter log end')
  if (wrappers) L.push(WRAP_CLOSE)
  return L
}

/** An hourly log of `hours` rows from `from`; any other LogSpec field may be given too. */
export function hourlyLog(
  o: Omit<LogSpec, 'rows'> & { from: Ms; hours: number; count?: (start: Ms, i: number) => number },
): LogSpec {
  const { from, hours, count, ...rest } = o
  return { ...rest, period: rest.period ?? 1, rows: hourlyRows(from, hours, count) }
}

/** A daily (PERIOD 24) log of `days` rows from `from`. */
export function dailyLog(
  o: Omit<LogSpec, 'rows'> & { from: Ms; days: number; count?: (start: Ms, i: number) => number },
): LogSpec {
  const { from, days, count, ...rest } = o
  return { ...rest, period: rest.period ?? 24, rows: dailyRows(from, days, count) }
}

/** An empty log: the counter had not reached its START, "no data collected". */
export function emptyLog(o: Omit<LogSpec, 'rows' | 'noDataCollected'> = {}): LogSpec {
  return { ...o, noDataCollected: true }
}

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

export type Eol = 'crlf' | 'lf' | 'cr' | 'mixed'

export interface DockTrailerSpec {
  /** The trailer's own "=DOCK TIME" (must be ignored by the parser). Default 2025-04-03 08:28:54. */
  dockTime?: Ms | string
  /** "Stored counter logs" value. Default: number of logs. */
  storedLogs?: number
  /** Include the "Dock:" first line (default true). Without it, "Stored counter logs" is the first trailer marker. */
  dockLine?: boolean
}

export interface FileSpec {
  logs: LogSpec[]
  /** ">>>>>>" / "<<<<<<" wrapper lines around each log. Default true. */
  wrappers?: boolean
  /** Line endings. 'mixed' cycles CRLF, LF, CR. Default 'crlf'. */
  eol?: Eol
  /** Dock trailer after the logs. Default false. */
  dockTrailer?: boolean | DockTrailerSpec
  /** Raw lines before the first log (e.g. a stray "D"). */
  leadingLines?: string[]
  /** Blank lines between logs. Default 1. */
  blankLinesBetweenLogs?: number
  /** End the file with a line ending. Default false. */
  finalNewline?: boolean
}

export function dockTrailerLines(spec: DockTrailerSpec, logCount: number): string[] {
  const L: string[] = ['', '']
  if (spec.dockLine ?? true) L.push('Dock: EXAMPLE MODE')
  L.push('V0.0 S/N000000', MAKER_LINE, DOCK_STRING, '')
  L.push(`Stored counter logs   :${spec.storedLogs ?? logCount}`)
  L.push('Dock memory used (%)  :2', 'Dock battery voltage  :4.0', '')
  L.push(dockTimeLine(spec.dockTime ?? ms(2025, 4, 3, 8, 28, 54)), '')
  L.push('====================================', 'Menu placeholder', '====================================')
  L.push('++ ENTER COMMAND ++>>')
  return L
}

/** All lines of a file (without line endings). */
export function buildCounterLines(spec: FileSpec): string[] {
  const wrappers = spec.wrappers ?? true
  const L: string[] = [...(spec.leadingLines ?? [])]
  const gap = spec.blankLinesBetweenLogs ?? 1
  spec.logs.forEach((log, i) => {
    if (i > 0) for (let k = 0; k < gap; k++) L.push('')
    for (const line of buildLogLines(log, wrappers)) L.push(line) // no spread: a log may have ~1M rows
  })
  if (spec.dockTrailer) {
    L.push(...dockTrailerLines(spec.dockTrailer === true ? {} : spec.dockTrailer, spec.logs.length))
  }
  return L
}

const EOL_CHARS: Record<Exclude<Eol, 'mixed'>, string> = { crlf: '\r\n', lf: '\n', cr: '\r' }
/** CRLF, LF, CR in rotation. A CR is always followed by a CRLF, so no CR+LF pair is formed by accident. */
const MIXED = ['\r\n', '\n', '\r']

export function joinLines(lines: string[], eol: Eol = 'crlf', finalNewline = false): string {
  const tail = finalNewline && lines.length > 0 ? (eol === 'mixed' ? MIXED[(lines.length - 1) % 3] : EOL_CHARS[eol]) : ''
  if (eol !== 'mixed') return lines.join(EOL_CHARS[eol]) + tail
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    out += lines[i]
    if (i < lines.length - 1) out += MIXED[i % 3]
  }
  return out + tail
}

/** Build the text of a counter download file. */
export function buildCounterFile(spec: FileSpec): string {
  return joinLines(buildCounterLines(spec), spec.eol ?? 'crlf', spec.finalNewline ?? false)
}

/** UTF-8 bytes of the text (optionally with a BOM). */
export function utf8Bytes(text: string, bom = false): Uint8Array {
  const body = new TextEncoder().encode(text)
  if (!bom) return body
  const out = new Uint8Array(body.length + 3)
  out.set([0xef, 0xbb, 0xbf])
  out.set(body, 3)
  return out
}

/** Latin-1 bytes of the text (every char must be ≤ U+00FF). */
export function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c > 0xff) throw new Error(`not latin1: U+${c.toString(16)}`)
    out[i] = c
  }
  return out
}

/** 1-based number of the first line (split like the parser) for which `match` is true / that contains `match`. */
export function lineNumberOf(text: string, match: string | ((line: string) => boolean), nth = 1): number {
  const lines = text.split(/\r\n|\r|\n/)
  let seen = 0
  for (let i = 0; i < lines.length; i++) {
    const ok = typeof match === 'string' ? lines[i].includes(match) : match(lines[i])
    if (ok && ++seen === nth) return i + 1
  }
  return -1
}
